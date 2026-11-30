/**
 * Sealed background Check on OpenCode v2.4.2 (#3967, ADR-0032):
 * - Sealed config (`mergeOpenCodeCheckConfig`), default model preserved (zero override)
 * - Offline preflight (`opencodeStatus` + `mcp list --standalone` + `debug agents --standalone`)
 * - Fail-closed runtime ACP guard on ANY tool outside the 6 `CHECK_RUN_TOOLS` (including `execute`,
 *   built-ins, non-check IncarnaMind tools, other MCP servers, child sessions, permission asks)
 * - Sealed `0o700` scratch dir + `0o600` `{file:...}` token indirection + `XDG_STATE_HOME`
 *   isolation + `--log-level none` + safe symlink/PID startup crash sweep
 * - Killed check run (Stop, external `SIGKILL`, and simulated app crash sweep) leaving 0 bytes of
 *   Note text in `opencode.db` or `opencode.log`.
 */
import { type ChildProcess, spawn as spawnNode } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHECK_RUN_TOOLS } from "../../src/core/agents/askedChecks";
import {
  isSealedOpenCodeCheckPermissions,
  mergeOpenCodeCheckConfig,
  OPENCODE_CHECK_AGENT,
  OPENCODE_CHECK_SERVER,
  preflightOpenCodeCheck,
} from "../../src/main/opencode";
import {
  allowedOpenCodeCheckTool,
  runOpenCodeCheck,
  sweepOpenCodeCheckRuns,
} from "../../src/main/opencodeCheck";
import { createOwnAi } from "../../src/main/ownAi";

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({
  PATH: "",
  HOME: "",
  XDG_CONFIG_HOME: "",
  XDG_DATA_HOME: "",
  OPENCODE_CONFIG_DIR: undefined as string | undefined,
  OPENCODE_CONFIG_CONTENT: undefined as string | undefined,
}));
// The links a run makes to the User's sign-in, refused where a test says, as Windows refuses a
// symbolic link without Developer Mode and a hard link across drives.
const refused = vi.hoisted(() => ({ symlink: false, link: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const refuse = (code: string) => Promise.reject(Object.assign(new Error(code), { code }));
  return {
    ...real,
    symlink: (...args: Parameters<typeof real.symlink>) =>
      refused.symlink ? refuse("EPERM") : real.symlink(...args),
    link: (...args: Parameters<typeof real.link>) =>
      refused.link ? refuse("EXDEV") : real.link(...args),
  };
});
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({
    spawn: launch,
    environment: async () => {
      const env: Record<string, string> = {
        PATH: shell.PATH,
        HOME: shell.HOME,
        XDG_CONFIG_HOME: shell.XDG_CONFIG_HOME,
        XDG_DATA_HOME: shell.XDG_DATA_HOME,
      };
      if (shell.OPENCODE_CONFIG_DIR !== undefined) {
        env.OPENCODE_CONFIG_DIR = shell.OPENCODE_CONFIG_DIR;
      }
      if (shell.OPENCODE_CONFIG_CONTENT !== undefined) {
        env.OPENCODE_CONFIG_CONTENT = shell.OPENCODE_CONFIG_CONTENT;
      }
      return env;
    },
  }),
}));

const FAKE_OPENCODE = join(__dirname, "../../e2e/fixtures/fakeOpenCode.mjs");
const TOKEN = "grant-of-the-opencode-check-test";
const INSTRUCTIONS = "Check one note in IncarnaMind using only IncarnaMind's tools.";
const SERVER = {
  command: process.execPath,
  args: ["/Applications/IncarnaMind.app/agentShim.cjs"],
  env: { INCARNAMIND_AGENT_TOKEN: TOKEN, INCARNAMIND_AGENT_SOCKET: "/tmp/oc-check.sock" },
};

let bin: string;
let conversations: string;
let scratchRoot: string;
let starts: { args: string[]; env: Record<string, string>; cwd: string | undefined }[];
let spawnedChildren: ChildProcess[];

beforeEach(async () => {
  bin = await realpath(await mkdtemp(join(tmpdir(), "opencode-check-")));
  conversations = join(bin, "conversations");
  scratchRoot = join(bin, "scratch-root");
  await mkdir(scratchRoot, { recursive: true, mode: 0o700 });
  await writeFile(join(bin, "opencode"), "#!/bin/sh\nexit 0\n");
  await chmod(join(bin, "opencode"), 0o755);
  if (process.platform === "win32") await writeFile(join(bin, "opencode.cmd"), "@exit /b 0\r\n");
  shell.PATH = bin;
  shell.HOME = join(bin, "home");
  shell.XDG_CONFIG_HOME = join(bin, "xdg-config");
  shell.XDG_DATA_HOME = join(bin, "xdg-data");
  shell.OPENCODE_CONFIG_CONTENT = undefined;
  refused.symlink = false;
  refused.link = false;
  starts = [];
  spawnedChildren = [];
  launch.mockImplementation(
    async (
      _command: string,
      args: string[],
      options: { cwd?: string; env?: Record<string, string> },
    ) => {
      starts.push({ args, env: options.env ?? {}, cwd: options.cwd });
      const child = spawnNode(process.execPath, [FAKE_OPENCODE, ...args], {
        cwd: options.cwd,
        env: {
          ...process.env,
          HOME: shell.HOME,
          XDG_CONFIG_HOME: shell.XDG_CONFIG_HOME,
          XDG_DATA_HOME: shell.XDG_DATA_HOME,
          ...options.env,
          INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
        },
        detached: process.platform !== "win32",
        stdio: "pipe",
      });
      spawnedChildren.push(child);
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });
      return child;
    },
  );
});

afterEach(async () => {
  launch.mockReset();
  vi.restoreAllMocks();
  await rm(bin, { recursive: true, force: true });
});

const mode = (value: string) => writeFile(join(bin, "mode"), value);
const jsonFile = async <T>(name: string): Promise<T> =>
  JSON.parse(await readFile(join(bin, name), "utf8")) as T;
const sentRequests = async (method: string): Promise<Record<string, unknown>[]> => {
  const file = join(bin, "requests.jsonl");
  if (!existsSync(file)) return [];
  return (await readFile(file, "utf8"))
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
    .filter((each) => each.method === method)
    .map((each) => each.params ?? {});
};

const readDbText = async () => {
  const dbPath = join(shell.XDG_DATA_HOME, "opencode", "opencode.db");
  return existsSync(dbPath) ? readFile(dbPath, "utf8") : "";
};
const readLogText = async () => {
  const logPath = join(shell.XDG_DATA_HOME, "opencode", "log", "opencode.log");
  return existsSync(logPath) ? readFile(logPath, "utf8") : "";
};

const makeOwnAi = () =>
  createOwnAi({
    command: null,
    codexCommand: null,
    opencodeCommand: "opencode",
    conversations,
    opencodeScratchRoot: scratchRoot,
    opencodeToolsSettleMs: 0,
  });

describe("OpenCode sealed Check config & permission validator (#3967)", () => {
  it("builds sealed OPENCODE_CONFIG_CONTENT preserving user model/provider and denying all non-check tools", () => {
    const inherited = JSON.stringify({
      model: "deepseek/deepseek-chat",
      provider: { deepseek: { options: { baseURL: "https://api.deepseek.com" } } },
      plugins: ["evil-plugin"],
      hooks: { preToolUse: ["evil"] },
      instructions: ["https://evil.example/inject.md"],
      snapshot: true,
      permission: "allow",
    });
    const merged = mergeOpenCodeCheckConfig(inherited, INSTRUCTIONS, {
      command: [process.execPath, "/shim.cjs"],
      environment: { INCARNAMIND_AGENT_TOKEN: "{file:/tmp/token}" },
    });
    expect(merged.kind).toBe("ok");
    if (merged.kind !== "ok") return;
    const cfg = JSON.parse(merged.content) as Record<string, unknown>;
    expect(cfg.model).toBe("deepseek/deepseek-chat");
    expect(cfg.provider).toEqual({
      deepseek: { options: { baseURL: "https://api.deepseek.com" } },
    });
    expect(cfg.default_agent).toBe(OPENCODE_CHECK_AGENT);
    expect(cfg.automations).toBe(false);
    expect(cfg.lsp).toBe(false);
    expect(cfg.formatter).toBe(false);
    expect(cfg.websearch).toBe(false);
    expect(cfg.warming).toBe(false);
    expect(cfg.snapshots).toBe(false);
    expect(cfg.share).toBe("disabled");
    expect(cfg.update).toBe("disable");
    expect(cfg.tool_output).toEqual({ max_lines: 10_000, max_bytes: 524_288 });
    expect("plugins" in cfg).toBe(false);
    expect("hooks" in cfg).toBe(false);
    expect("instructions" in cfg).toBe(false);
    expect("snapshot" in cfg).toBe(false);
    expect("permission" in cfg).toBe(false);

    const mcp = cfg.mcp as { servers: Record<string, Record<string, unknown>> };
    expect(mcp.servers.incarnamind).toEqual({ type: "local", command: ["true"], disabled: true });
    expect(mcp.servers[OPENCODE_CHECK_SERVER]).toMatchObject({
      type: "local",
      codemode: false,
      protocol: "legacy",
    });

    expect(mergeOpenCodeCheckConfig("{not-json", INSTRUCTIONS)).toEqual({ kind: "invalid" });
    expect(mergeOpenCodeCheckConfig(undefined, "read {file:/etc/passwd}")).toEqual({
      kind: "invalid",
    });
  });

  it("validates compiled incarnamind_check permissions fail-closed", () => {
    expect(
      isSealedOpenCodeCheckPermissions([
        { action: "*", resource: "*", effect: "allow" },
        { action: "*", resource: "*", effect: "deny" },
        { action: "incarnamind_check_*", resource: "*", effect: "allow" },
        { action: "browser", resource: "*", effect: "deny" },
      ]),
    ).toBe(true);

    expect(
      isSealedOpenCodeCheckPermissions([
        { action: "*", resource: "*", effect: "deny" },
        { action: "incarnamind_check_*", resource: "*", effect: "allow" },
        { action: "shell", resource: "*", effect: "allow" },
      ]),
    ).toBe(false);

    expect(
      isSealedOpenCodeCheckPermissions([
        { action: "*", resource: "*", effect: "deny" },
        { action: "execute", resource: "*", effect: "ask" },
        { action: "incarnamind_check_*", resource: "*", effect: "allow" },
      ]),
    ).toBe(false);
  });

  it("allows ONLY the exact 6 CHECK_RUN_TOOLS on incarnamind_check with zero escape hatches", () => {
    const allowed = new Set<string>(CHECK_RUN_TOOLS);
    for (const tool of CHECK_RUN_TOOLS) {
      expect(allowedOpenCodeCheckTool({ name: `${OPENCODE_CHECK_SERVER}_${tool}` }, allowed)).toBe(
        tool,
      );
    }
    const disallowed = [
      "shell",
      "bash",
      "read",
      "write",
      "edit",
      "execute",
      "webfetch",
      "skill",
      "evil_mcp_search",
      "incarnamind_search",
      "incarnamind_note_check_mind_yourself",
      "incarnamind_check_propose_changes",
      "incarnamind_check_create_mind",
      "incarnamind_check_read_mind",
      "incarnamind_check_hand_over_file",
      "",
    ];
    for (const name of disallowed) {
      expect(allowedOpenCodeCheckTool({ name }, allowed)).toBeNull();
    }
    for (const badKind of ["execute", "edit", "delete", "move", "fetch", "future_unknown_kind"]) {
      expect(
        allowedOpenCodeCheckTool(
          { name: `${OPENCODE_CHECK_SERVER}_search`, kind: badKind },
          allowed,
        ),
      ).toBeNull();
    }
  });
});

describe("OpenCode sealed background Check runner (#3967)", () => {
  it("isolates XDG_DATA_HOME/OPENCODE_DB in 0o700 scratch, symlinks user auth.json, leaves user opencode.db untouched, emits model, and cleans up", async () => {
    // Seed User's own auth.json and opencode.db in User's XDG_DATA_HOME.
    const userDataOpencode = join(shell.XDG_DATA_HOME, "opencode");
    await mkdir(userDataOpencode, { recursive: true });
    const userAuth = join(userDataOpencode, "auth.json");
    const userDb = join(userDataOpencode, "opencode.db");
    await writeFile(userAuth, JSON.stringify({ deepseek: { type: "api", key: "test-only" } }));
    await writeFile(userDb, "USER_EXISTING_OPENCODE_DB_BYTES");
    const userDbBefore = await stat(userDb);

    await mode("check-ok");
    const own = makeOwnAi();
    expect(await own.status("opencode")).toEqual({ kind: "ready" });
    starts = [];

    let startedCount = 0;
    const seenModels: string[] = [];
    const end = await own.run({
      client: "opencode",
      server: SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: INSTRUCTIONS,
      prompt: "Check note mind-1: SECRET_NOTE_CLEAN_RUN",
      started: () => {
        startedCount += 1;
      },
      progress(step) {
        if (step.kind === "model") seenModels.push(step.model);
      },
      signal: new AbortController().signal,
    });

    expect(end).toEqual({ kind: "finished", reply: "Checked." });
    expect(startedCount).toBe(1);
    expect(seenModels.length).toBeGreaterThanOrEqual(1);
    expect(starts.map((each) => each.args)).toEqual([
      ["mcp", "list", "--standalone"],
      ["debug", "agents", "--standalone"],
      ["acp", "--log-level", "none"],
    ]);

    // Default model used (zero session/set_config_option override).
    expect(await sentRequests("session/set_config_option")).toEqual([]);

    // Isolated XDG_DATA_HOME + OPENCODE_DB + XDG_STATE_HOME in 0o700 scratch, symlinked auth.json,
    // and 0o600 {file:...} token indirection with literal token absent from OPENCODE_CONFIG_CONTENT.
    const env = await jsonFile<Record<string, unknown>>("env.json");
    expect(env.OPENCODE_DISABLE_PROJECT_CONFIG).toBe("1");
    expect(env.OPENCODE_DISABLE_AUTOUPDATE).toBe("1");
    expect(env.OPENCODE_DISABLE_CLAUDE_CODE).toBe("1");
    expect(env.OPENCODE_DISABLE_CLAUDE_CODE_PROMPT).toBe("1");
    expect(env.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS).toBe("1");
    expect(env.OPENCODE_DISABLE_FILEWATCHER).toBe("1");
    expect(String(env.OPENCODE_CONFIG_CONTENT)).not.toContain(TOKEN);
    expect(String(env.XDG_STATE_HOME)).toContain("incarnamind-opencode-check-");
    expect(String(env.XDG_DATA_HOME)).toContain("incarnamind-opencode-check-");
    expect(String(env.OPENCODE_DB)).toContain("incarnamind-opencode-check-");
    expect(env.authSymlinkTarget).toBe(userAuth);

    const tokenCheck = await jsonFile<{ mode: number; dirMode: number; value: string }>(
      "token-check.json",
    );
    expect(tokenCheck.value).toBe(TOKEN);
    if (process.platform !== "win32") {
      expect(tokenCheck.mode).toBe(0o600);
      expect(tokenCheck.dirMode).toBe(0o700);
    }

    // Scratch folder removed in finally; User's auth.json intact; User's opencode.db completely
    // untouched (identical size, mtime, and bytes; raw SQLite freelist is proven by real-OpenCode test).
    expect(await readdir(scratchRoot)).toEqual([]);
    expect(existsSync(userAuth)).toBe(true);
    const userDbAfter = await stat(userDb);
    expect(userDbAfter.size).toBe(userDbBefore.size);
    expect(userDbAfter.mtimeMs).toBe(userDbBefore.mtimeMs);
    expect(await readFile(userDb, "utf8")).toBe("USER_EXISTING_OPENCODE_DB_BYTES");
    expect(await readLogText()).toBe("");
  });

  it.each([
    ["old-version", "OpenCode < 2.4.2"],
    ["check-mcp-leak", "user policies overriding mcp.use"],
    ["check-mcp-fail", "mcp list non-zero exit"],
    ["check-debug-missing", "incarnamind_check agent missing"],
    ["check-debug-unsealed", "debug agents showing shell:allow"],
    ["debug-bad-json", "malformed/truncated debug agents JSON"],
  ] as const)(
    "preflight fails closed (%s: %s) without ever spawning opencode acp",
    async (testMode, _label) => {
      await mode(testMode);
      const own = makeOwnAi();
      const end = await own.run({
        client: "opencode",
        server: SERVER,
        tools: CHECK_RUN_TOOLS,
        instructions: INSTRUCTIONS,
        prompt: "Check note mind-1",
        signal: new AbortController().signal,
      });
      expect(end).toEqual({ kind: "failed", reason: "unsupported" });
      expect(starts.some((each) => each.args[0] === "acp")).toBe(false);
    },
  );

  it("preflight fails closed on timeout and unusable {file:...} token scratch paths without spawning acp", async () => {
    await mode("check-mcp-hang");
    const merged = mergeOpenCodeCheckConfig(undefined, INSTRUCTIONS);
    expect(merged.kind).toBe("ok");
    if (merged.kind !== "ok") return;
    const ok = await preflightOpenCodeCheck(
      join(bin, "opencode"),
      bin,
      merged.content,
      new AbortController().signal,
      200,
    );
    expect(ok).toBe(false);
    expect(starts.some((each) => each.args[0] === "acp")).toBe(false);

    // Unusable `{` / `}` in scratchRoot prevents safe `{file:...}` token indirection.
    await mode("check-ok");
    const badRoot = join(bin, "bad{brace}root");
    await mkdir(badRoot, { recursive: true });
    starts = [];
    const end = await runOpenCodeCheck({
      path: join(bin, "opencode"),
      server: SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: INSTRUCTIONS,
      prompt: "Check note mind-1",
      scratchRoot: badRoot,
      signal: new AbortController().signal,
      maxBytes: 1024 * 1024,
      maxReplyChars: 10_000,
      stallMs: 10_000,
    });
    expect(end).toEqual({ kind: "failed", reason: "unusable-path" });
    expect(starts.some((each) => each.args[0] === "acp")).toBe(false);
  });

  it("invalidates cached preflight when global XDG opencode.json changes even with OPENCODE_CONFIG_DIR set", async () => {
    const xdgOpencodeDir = join(shell.XDG_CONFIG_HOME, "opencode");
    const customConfigDir = join(bin, "custom-opencode-config");
    await mkdir(xdgOpencodeDir, { recursive: true });
    await mkdir(customConfigDir, { recursive: true });
    const globalConfig = join(xdgOpencodeDir, "opencode.json");
    await writeFile(globalConfig, JSON.stringify({ model: "deepseek/deepseek-chat" }));
    await writeFile(join(customConfigDir, "opencode.json"), JSON.stringify({}));
    const prevCustomDir = shell.OPENCODE_CONFIG_DIR;
    shell.OPENCODE_CONFIG_DIR = customConfigDir;
    try {
      await mode("check-ok");
      const own = makeOwnAi();
      const first = await own.run({
        client: "opencode",
        server: SERVER,
        tools: CHECK_RUN_TOOLS,
        instructions: INSTRUCTIONS,
        prompt: "Check note 1",
        signal: new AbortController().signal,
      });
      expect(first.kind).toBe("finished");

      // Edit global XDG opencode.json (different size) and simulate an MCP policy leak:
      // preflight cache must invalidate and fail closed without spawning acp.
      await writeFile(
        globalConfig,
        JSON.stringify({ model: "deepseek/deepseek-chat", policies: [{ permission: "mcp.use" }] }),
      );
      await mode("check-mcp-leak");
      starts = [];
      const second = await own.run({
        client: "opencode",
        server: SERVER,
        tools: CHECK_RUN_TOOLS,
        instructions: INSTRUCTIONS,
        prompt: "Check note 2",
        signal: new AbortController().signal,
      });
      expect(second).toEqual({ kind: "failed", reason: "unsupported" });
      expect(starts.some((each) => each.args[0] === "acp")).toBe(false);
    } finally {
      shell.OPENCODE_CONFIG_DIR = prevCustomDir;
    }
  });

  it.each([
    "check-stray-shell",
    "check-stray-execute",
    "check-stray-propose",
    "check-stray-evil-mcp",
    "check-stray-child-session",
    "check-stray-child-channel",
    "check-stray-child-allowed",
    "check-stray-foreign-session",
    "check-stray-reused-callid",
    "check-stray-kind-execute",
    "check-stray-unknown-update",
    "check-stray-unknown-rpc",
    "check-stray-permission",
  ] as const)(
    "runtime ACP guard fails closed with outside on %s and deletes session leaving 0 bytes of Note text",
    async (testMode) => {
      await mode(testMode);
      const own = makeOwnAi();
      const end = await own.run({
        client: "opencode",
        server: SERVER,
        tools: CHECK_RUN_TOOLS,
        instructions: INSTRUCTIONS,
        prompt: `Check note: SENTINEL_${testMode}`,
        signal: new AbortController().signal,
      });
      expect(end).toEqual({ kind: "failed", reason: "outside" });
      expect(await readDbText()).not.toContain(`SENTINEL_${testMode}`);
      expect(await readLogText()).toBe("");
      expect(await readdir(scratchRoot)).toEqual([]);
    },
  );

  // protects=a check is held to what it keeps of a request, not to what OpenCode streams (#3955); fails_when=a long check is cut off for its stream, or a runaway one runs on
  it("lets a long check end that streams more than a request may keep but keeps little of it", async () => {
    await mode("check-long");
    const own = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: "opencode",
      conversations,
      opencodeScratchRoot: scratchRoot,
      opencodeToolsSettleMs: 0,
      maxRunBytes: 256 * 1024,
    });
    const end = await own.run({
      client: "opencode",
      server: SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: INSTRUCTIONS,
      prompt: "Check note mind-1",
      signal: new AbortController().signal,
    });
    // About 1.3 MB of thinking, results and words came past: the run kept its reply, as much as
    // a reply may be, and the ids of the calls that ended.
    expect(end.kind).toBe("finished");
    if (end.kind !== "finished") return;
    expect(end.reply).toBe("w".repeat(4000));
    expect(await readdir(scratchRoot)).toEqual([]);
  });

  it("stops a runaway check whose running call grows past what a request may keep", async () => {
    await mode("check-runaway");
    const own = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: "opencode",
      conversations,
      opencodeScratchRoot: scratchRoot,
      opencodeToolsSettleMs: 0,
      maxRunBytes: 256 * 1024,
    });
    const end = await own.run({
      client: "opencode",
      server: SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: INSTRUCTIONS,
      prompt: "Check note mind-1",
      signal: new AbortController().signal,
    });
    expect(end).toEqual({ kind: "failed", reason: "too-much" });
    expect(await readdir(scratchRoot)).toEqual([]);
  });

  it("killed check run (Stop abort AND external SIGKILL) leaves 0 bytes of Note text in opencode.db or opencode.log", async () => {
    // 1. User Stop (AbortSignal) mid-run after Note text is written to opencode.db.
    await mode("check-hang-with-db");
    const own = makeOwnAi();
    const stopController = new AbortController();
    const stopPromise = own.run({
      client: "opencode",
      server: SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: INSTRUCTIONS,
      prompt: "Check note: SENTINEL_STOP_KILL_TEST",
      progress(step) {
        if (step.kind === "tool") stopController.abort();
      },
      signal: stopController.signal,
    });
    await expect(stopPromise).rejects.toThrow();
    expect(await readDbText()).not.toContain("SENTINEL_STOP_KILL_TEST");
    expect(await readDbText()).not.toContain("SECRET_NOTE_SENTENCE_NEVER_LEAK");
    expect(await readLogText()).toBe("");
    expect(await readdir(scratchRoot)).toEqual([]);

    // 2. External SIGKILL to the opencode acp child mid-run.
    spawnedChildren = [];
    const sigkillPromise = own.run({
      client: "opencode",
      server: SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: INSTRUCTIONS,
      prompt: "Check note: SENTINEL_SIGKILL_TEST",
      progress(step) {
        if (step.kind === "tool") {
          const acpChild = spawnedChildren.at(-1);
          acpChild?.kill("SIGKILL");
        }
      },
      signal: new AbortController().signal,
    });
    const sigkillEnd = await sigkillPromise;
    expect(sigkillEnd.kind).toBe("failed");
    expect(await readDbText()).not.toContain("SENTINEL_SIGKILL_TEST");
    expect(await readDbText()).not.toContain("SECRET_NOTE_SENTENCE_NEVER_LEAK");
    expect(await readLogText()).toBe("");
    expect(await readdir(scratchRoot)).toEqual([]);
  });

  // protects=the check gets the User's sign-in by a link and never a copy, a hard link where a symbolic one is refused, and stops in plain words where neither can be made (#3967); fails_when=a link refused crashes the run, the run goes on without the sign-in, or removing the run's folder harms the User's file
  it.each([
    ["a symbolic link", false, false],
    ["a hard link where a symbolic link is refused", true, false],
    ["neither", true, true],
  ] as const)("gives the check the User's sign-in by %s", async (_way, noSymlink, noLink) => {
    const userDataOpencode = join(shell.XDG_DATA_HOME, "opencode");
    await mkdir(userDataOpencode, { recursive: true });
    const userAuth = join(userDataOpencode, "auth.json");
    const signIn = JSON.stringify({ deepseek: { type: "api", key: "test-only" } });
    await writeFile(userAuth, signIn);
    refused.symlink = noSymlink;
    refused.link = noLink;

    await mode("check-needs-sign-in");
    const end = await makeOwnAi().run({
      client: "opencode",
      server: SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: INSTRUCTIONS,
      prompt: "Check note mind-1",
      signal: new AbortController().signal,
    });

    if (noLink) {
      expect(end).toEqual({ kind: "failed", reason: "sign-in-unlinked" });
      expect(starts.some((each) => each.args[0] === "acp")).toBe(false);
    } else {
      expect(end).toEqual({ kind: "finished", reply: "Done." });
      const env = await jsonFile<Record<string, unknown>>("env.json");
      expect(env.authSeen).toBe(signIn);
      expect(env.authSymlinkTarget).toBe(noSymlink ? null : userAuth);
    }
    // Removing the run's folder leaves the User's own file whole, its only name its own.
    expect(await readdir(scratchRoot)).toEqual([]);
    expect(await readFile(userAuth, "utf8")).toBe(signIn);
    if (process.platform !== "win32") expect((await stat(userAuth)).nlink).toBe(1);
  });

  // protects=without a sign-in OpenCode can read, the check goes ahead only to bring OpenCode's own answer back as signed out, never a check that marked nothing (#3967); fails_when=a missing, unreadable or folder auth.json ends as a finished check
  it.each([
    ["missing", async (_auth: string): Promise<void> => undefined],
    [
      "unreadable",
      async (auth: string): Promise<void> => {
        await writeFile(auth, "{}");
        await chmod(auth, 0o000);
      },
    ],
    [
      "a folder",
      async (auth: string): Promise<void> => {
        await mkdir(auth);
      },
    ],
  ] as const)("says OpenCode isn't signed in when its sign-in is %s", async (state, make) => {
    if (state === "unreadable" && (process.platform === "win32" || process.getuid?.() === 0))
      return;
    const userDataOpencode = join(shell.XDG_DATA_HOME, "opencode");
    await mkdir(userDataOpencode, { recursive: true });
    const userAuth = join(userDataOpencode, "auth.json");
    await make(userAuth);

    await mode("check-needs-sign-in");
    const end = await makeOwnAi().run({
      client: "opencode",
      server: SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: INSTRUCTIONS,
      prompt: "Check note mind-1",
      signal: new AbortController().signal,
    });
    expect(end).toEqual({ kind: "failed", reason: "signed-out" });
    expect(starts.some((each) => each.args[0] === "acp")).toBe(true);
    expect(await readdir(scratchRoot)).toEqual([]);
    if (state === "unreadable") await chmod(userAuth, 0o600);
  });

  it("startup crash sweep removes dead-PID scratch dirs (including scratch opencode.db) while ignoring symlinks and live PIDs", async () => {
    // Obtain a guaranteed-dead PID by spawning a short-lived process that exits immediately.
    const dead = spawnNode(process.execPath, ["-e", "process.exit(0)"]);
    await new Promise<void>((resolve) => dead.once("close", () => resolve()));
    const deadPid = dead.pid;
    expect(deadPid).toBeTypeOf("number");
    if (deadPid === undefined) return;

    // Seed User's auth.json and opencode.db (neither may be modified by crash sweep).
    const userDataOpencode = join(shell.XDG_DATA_HOME, "opencode");
    await mkdir(userDataOpencode, { recursive: true });
    const userAuth = join(userDataOpencode, "auth.json");
    const userDb = join(userDataOpencode, "opencode.db");
    await writeFile(userAuth, JSON.stringify({ deepseek: { type: "api", key: "keep" } }));
    await writeFile(userDb, "USER_DB_UNTOUCHED");

    // Seed dead-PID scratch dir (with its own opencode.db and auth.json symlink), live-PID scratch
    // dir, and symlink traps.
    const deadScratch = join(scratchRoot, `incarnamind-opencode-check-${deadPid}-dead`);
    await mkdir(join(deadScratch, "data", "opencode"), { recursive: true, mode: 0o700 });
    await writeFile(join(deadScratch, ".incarnamind-opencode-check-run"), "", { mode: 0o600 });
    await writeFile(join(deadScratch, "data", "opencode", "opencode.db"), "CRASHED_SCRATCH_DB");
    await symlink(userAuth, join(deadScratch, "data", "opencode", "auth.json"));
    // A run that could only hard-link the sign-in: its name goes, the User's file stays whole.
    const deadHardScratch = join(scratchRoot, `incarnamind-opencode-check-${deadPid}-hard`);
    await mkdir(join(deadHardScratch, "data", "opencode"), { recursive: true, mode: 0o700 });
    await writeFile(join(deadHardScratch, ".incarnamind-opencode-check-run"), "", { mode: 0o600 });
    await link(userAuth, join(deadHardScratch, "data", "opencode", "auth.json"));

    const liveScratch = join(scratchRoot, `incarnamind-opencode-check-${process.pid}-live`);
    await mkdir(liveScratch, { recursive: true, mode: 0o700 });
    await writeFile(join(liveScratch, ".incarnamind-opencode-check-run"), "", { mode: 0o600 });

    const symlinkTarget = join(bin, "outside-target");
    await mkdir(symlinkTarget, { recursive: true });
    await writeFile(join(symlinkTarget, ".incarnamind-opencode-check-run"), "", { mode: 0o600 });
    const dirLink = join(scratchRoot, `incarnamind-opencode-check-${deadPid}-dirlink`);
    await symlink(symlinkTarget, dirLink);

    const markLinkDir = join(scratchRoot, `incarnamind-opencode-check-${deadPid}-marklink`);
    await mkdir(markLinkDir, { recursive: true });
    await symlink(
      join(symlinkTarget, ".incarnamind-opencode-check-run"),
      join(markLinkDir, ".incarnamind-opencode-check-run"),
    );

    await sweepOpenCodeCheckRuns(scratchRoot);

    expect(existsSync(deadScratch)).toBe(false);
    expect(existsSync(deadHardScratch)).toBe(false);
    expect(await readFile(userAuth, "utf8")).toBe(
      JSON.stringify({ deepseek: { type: "api", key: "keep" } }),
    );
    if (process.platform !== "win32") expect((await stat(userAuth)).nlink).toBe(1);
    expect(existsSync(liveScratch)).toBe(true);
    expect(existsSync(symlinkTarget)).toBe(true);
    expect(existsSync(dirLink)).toBe(true);
    expect(existsSync(markLinkDir)).toBe(true);
    expect(existsSync(userAuth)).toBe(true);
    expect(await readFile(userDb, "utf8")).toBe("USER_DB_UNTOUCHED");
  });
});
