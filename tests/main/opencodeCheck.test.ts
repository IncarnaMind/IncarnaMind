/**
 * Sealed background Check on OpenCode v2.4.2 (#3967, ADR-0032):
 * - Sealed config (`mergeOpenCodeCheckConfig`), default model preserved (zero override)
 * - Offline preflight (`opencodeStatus` + `mcp list --standalone` + `debug agents --standalone`)
 * - Fail-closed runtime ACP guard on ANY tool outside the 6 `CHECK_RUN_TOOLS` (including `execute`,
 *   built-ins, non-check IncarnaMind tools, other MCP servers, child sessions, permission asks)
 * - Sealed `0o700` scratch dir + `0o600` `{file:...}` token indirection + `XDG_STATE_HOME`
 *   isolation + `--log-level none` + safe symlink/PID startup crash sweep
 * - The User's keys handed over by `auth export` and `auth import`, OAuth sign-ins left out, and
 *   no key in a log, an error, an argument, a variable or a file outside the run's store
 * - Killed check run (Stop, external `SIGKILL`, and simulated app crash sweep) leaving 0 bytes of
 *   Note text in `opencode.db` or `opencode.log`.
 */
import { type ChildProcess, spawn as spawnNode } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, readdirSync, readFileSync } from "node:fs";
import {
  chmod,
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
import { dirname, join } from "node:path";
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
  removeLiveOpenCodeCheckRuns,
  runOpenCodeCheck,
  sweepOpenCodeCheckRuns,
} from "../../src/main/opencodeCheck";
import { handOverOpenCodeSignIn } from "../../src/main/opencodeSignIn";
import { createOwnAi } from "../../src/main/ownAi";

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({
  PATH: "",
  HOME: "",
  XDG_CONFIG_HOME: "",
  XDG_DATA_HOME: "",
  OPENCODE_CONFIG_DIR: undefined as string | undefined,
  OPENCODE_CONFIG_CONTENT: undefined as string | undefined,
  /** More of the login shell's variables: a provider's key, say. */
  extra: {} as Record<string, string>,
}));
vi.mock("../../src/main/processes", () => ({
  createLoginShellProcesses: () => ({
    spawn: launch,
    environment: async () => {
      const env: Record<string, string> = {
        PATH: shell.PATH,
        HOME: shell.HOME,
        XDG_CONFIG_HOME: shell.XDG_CONFIG_HOME,
        XDG_DATA_HOME: shell.XDG_DATA_HOME,
        ...shell.extra,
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
  shell.extra = {};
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
          // No key of this computer's reaches the stand-in: a test gives the one it means.
          ...Object.fromEntries(
            Object.entries(process.env).filter(([name]) => !name.endsWith("_API_KEY")),
          ),
          HOME: shell.HOME,
          XDG_CONFIG_HOME: shell.XDG_CONFIG_HOME,
          XDG_DATA_HOME: shell.XDG_DATA_HOME,
          ...shell.extra,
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

/**
 * A test key: no log, error, argument, variable or file of IncarnaMind's may ever hold it (#3967).
 * Short enough that a JSON parser's message quotes the whole of it.
 */
const MARKER_KEY = "sk-mk3967";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const userStorePath = () => join(shell.XDG_DATA_HOME, "opencode", "opencode.db");
type Credential = {
  id: string;
  integrationID: string;
  label: string;
  active: boolean;
  value: Record<string, unknown>;
};
const keyFor = (integrationID: string, key = MARKER_KEY): Credential => ({
  id: `cred_${integrationID}_key`,
  integrationID,
  label: integrationID,
  active: true,
  value: { type: "key", key },
});
const oauthFor = (integrationID: string, label = integrationID): Credential => ({
  id: `cred_${integrationID}_oauth`,
  integrationID,
  label,
  active: true,
  value: {
    type: "oauth",
    methodID: "browser",
    access: `access-${MARKER_KEY}`,
    refresh: `refresh-${MARKER_KEY}`,
    expires: 0,
  },
});
/** OpenCode 2.4.2's migration that takes in the data folder's legacy `auth.json`, once. */
const LEGACY_IMPORT = "20260805200742_import_legacy_credentials";
/**
 * The User's own OpenCode store, as the stand-in keeps it: one with no migration pending, or,
 * `pending`, one an OpenCode older than its legacy import made.
 */
const seedUserStore = async (
  credentials: Credential[],
  { pending = false, path = userStorePath() } = {},
) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    JSON.stringify(pending ? { credentials } : { credentials, migrations: [LEGACY_IMPORT] }),
  );
};
const userStoreNow = async (path = userStorePath()) => {
  if (!existsSync(path)) return null;
  const info = await stat(path);
  return {
    bytes: await readFile(path, "utf8"),
    size: info.size,
    mtimeMs: info.mtimeMs,
    beside: (await readdir(dirname(path))).sort(),
  };
};
/** Every line written to the console from now on, in this test. */
const consoleLines = () => {
  const lines: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(
        args
          .map((each) =>
            each instanceof Error
              ? `${each.message} ${each.stack ?? ""}`
              : typeof each === "string"
                ? each
                : JSON.stringify(each),
          )
          .join(" "),
      );
    });
  }
  return lines;
};
/** Every file under the test's folder, the User's own store aside, that holds `secret`. */
const filesHolding = async (secret: string): Promise<string[]> => {
  const found: string[] = [];
  for (const entry of await readdir(bin, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if (path === userStorePath()) continue;
    // A run's own records, such as its running marker, can go between the listing and the read.
    const text = await readFile(path).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    });
    if (text?.includes(secret)) found.push(path);
  }
  return found;
};
const notedLines = async (name: string) => {
  const file = join(bin, name);
  if (!existsSync(file)) return [];
  return (await readFile(file, "utf8"))
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
};
const authSteps = () => notedLines("auth-steps.jsonl");
/** Each start of OpenCode that would fetch its model catalog, by its command. */
const catalogFetches = async () =>
  (await notedLines("catalog-fetches.jsonl")).map((each) => each.command);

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

type SignInCase = {
  name: string;
  store: Credential[] | null;
  extra: Record<string, string>;
  testMode: string;
  end: Record<string, string>;
  model: string | null;
  handed: Record<string, string>[];
};
const SIGN_INS: SignInCase[] = [
  {
    name: "a key in its store",
    store: [keyFor("deepseek")],
    extra: {},
    testMode: "check-needs-sign-in",
    end: { kind: "finished", reply: "Done." },
    model: "deepseek/model-1",
    handed: [{ integrationID: "deepseek", type: "key", keyHash: sha256(MARKER_KEY) }],
  },
  {
    name: "a key in its environment beside an OAuth sign-in",
    store: [oauthFor("openai")],
    extra: { OPENAI_API_KEY: "sk-test-from-the-environment" },
    testMode: "check-free-models",
    end: { kind: "finished", reply: "Done." },
    model: "openai/model-1",
    handed: [],
  },
  {
    name: "an OAuth sign-in only, where OpenCode falls back to its own free model",
    store: [oauthFor("openai", "Work account")],
    extra: {},
    testMode: "check-free-models",
    end: { kind: "failed", reason: "sign-in-oauth", provider: "OpenAI" },
    model: null,
    handed: [],
  },
  {
    name: "an OAuth sign-in only, where OpenCode has no model at all",
    store: [oauthFor("openai")],
    extra: {},
    testMode: "check-needs-sign-in",
    end: { kind: "failed", reason: "sign-in-oauth", provider: "OpenAI" },
    model: null,
    handed: [],
  },
  {
    name: "a key for one provider, and only an OAuth sign-in for the one OpenCode is set to use",
    store: [keyFor("deepseek"), oauthFor("anthropic", "someone@example.com")],
    extra: {},
    testMode: "check-chosen-oauth",
    end: { kind: "failed", reason: "sign-in-oauth", provider: "anthropic" },
    model: null,
    handed: [{ integrationID: "deepseek", type: "key", keyHash: sha256(MARKER_KEY) }],
  },
  {
    name: "no sign-in of any kind",
    store: null,
    extra: {},
    testMode: "check-needs-sign-in",
    end: { kind: "failed", reason: "signed-out" },
    model: null,
    handed: [],
  },
];

describe("OpenCode sealed background Check runner (#3967)", () => {
  // protects=a check runs on the User's own key, handed over in memory from the User's store to the run's own, with the User's store, log folder and legacy auth.json untouched and no copy of the key left anywhere after, and no start of OpenCode but the check's own asking for its model catalog (#3967); fails_when=the check reads auth.json, writes the User's store, names a provider on export, passes the key by an argument, a variable, a log or a file, or leaves it behind, or the preflight or the hand-over fetches the model catalog, which the export would cache in the User's store
  it("isolates XDG_DATA_HOME/OPENCODE_DB in 0o700 scratch, hands the User's key over in memory, leaves the User's store untouched, emits model, and cleans up", async () => {
    await seedUserStore([keyFor("deepseek")]);
    // A legacy sign-in OpenCode 2 would migrate once into a new database: never read for a check.
    await writeFile(
      join(shell.XDG_DATA_HOME, "opencode", "auth.json"),
      JSON.stringify({ openai: { type: "api", key: "sk-test-legacy-auth-json" } }),
    );
    const before = await userStoreNow();
    const lines = consoleLines();

    await mode("check-ok");
    const own = makeOwnAi();
    expect(await own.status("opencode")).toEqual({ kind: "ready" });
    starts = [];
    await rm(join(bin, "catalog-fetches.jsonl"), { force: true });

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
      ["debug", "paths", "db"],
      ["auth", "export", "--standalone"],
      ["auth", "import", "--standalone"],
      ["acp", "--log-level", "none"],
    ]);
    // Only the check's own start may fetch OpenCode's model catalog: a model newer than the one
    // OpenCode was built with is known only from a fetched one.
    expect(await catalogFetches()).toEqual(["acp"]);
    for (const each of starts.filter((start) => start.args[0] !== "acp")) {
      expect(each.env.OPENCODE_DISABLE_MODELS_FETCH).toBe("1");
    }

    // Default model used (zero session/set_config_option override).
    expect(await sentRequests("session/set_config_option")).toEqual([]);

    // Isolated XDG_DATA_HOME + OPENCODE_DB + XDG_STATE_HOME in 0o700 scratch, and 0o600
    // {file:...} token indirection with literal token absent from OPENCODE_CONFIG_CONTENT.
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
    // The run's store holds the User's key, and only it.
    expect(env.credentials).toEqual([
      { integrationID: "deepseek", type: "key", keyHash: sha256(MARKER_KEY) },
    ]);

    // The export opens the User's store as their own OpenCode would, the database it picks with
    // their own data and state folders, sealed as the check is, in the run's working folder, naming
    // no provider; the import takes the key on its standard input, in the run's own folders.
    const [exported, imported] = await authSteps();
    expect(exported).toMatchObject({
      step: "export",
      OPENCODE_DB: null,
      XDG_DATA_HOME: shell.XDG_DATA_HOME,
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
    });
    const exportStart = starts.find((each) => each.args[1] === "export");
    expect(Object.keys(exportStart?.env ?? {})).not.toContain("XDG_DATA_HOME");
    expect(Object.keys(exportStart?.env ?? {})).not.toContain("XDG_STATE_HOME");
    expect(Object.keys(exportStart?.env ?? {})).not.toContain("OPENCODE_DB");
    expect(String(exported?.XDG_STATE_HOME)).not.toContain("incarnamind-opencode-check-");
    expect(String(exported?.cwd)).toContain("incarnamind-opencode-check-");
    expect(String(exported?.configContent)).toContain('"default_agent":"incarnamind_check"');
    expect(imported).toMatchObject({ step: "import", OPENCODE_DB: env.OPENCODE_DB });
    expect(String(imported?.XDG_DATA_HOME)).toContain("incarnamind-opencode-check-");
    expect(String(imported?.XDG_STATE_HOME)).toContain("incarnamind-opencode-check-");
    expect(await jsonFile<Record<string, unknown>>("auth-imported.jsonl")).toMatchObject({
      fromFile: false,
    });
    expect(existsSync(join(bin, "legacy-auth-read.jsonl"))).toBe(false);

    const tokenCheck = await jsonFile<{ mode: number; dirMode: number; value: string }>(
      "token-check.json",
    );
    expect(tokenCheck.value).toBe(TOKEN);
    if (process.platform !== "win32") {
      expect(tokenCheck.mode).toBe(0o600);
      expect(tokenCheck.dirMode).toBe(0o700);
    }

    // Scratch folder removed in finally; the User's store and its folder exactly as they were.
    expect(await readdir(scratchRoot)).toEqual([]);
    expect(await userStoreNow()).toEqual(before);
    expect(await readLogText()).toBe("");
    // The key was nowhere but in memory and the run's store, which went with the run.
    expect(await filesHolding(MARKER_KEY)).toEqual([]);
    expect(lines.join("\n")).not.toContain(MARKER_KEY);
    expect(JSON.stringify(starts)).not.toContain(MARKER_KEY);
    expect(JSON.stringify(end)).not.toContain(MARKER_KEY);
  });

  // protects=a User whose OpenCode store was made before its legacy import gets from a check what their own next start of OpenCode would give them: their auth.json's key taken into their own store from their own data folder, and handed to the check, with nothing of the check's left in their data folder and their auth.json as it was (#3967); fails_when=the export opens the User's store with the run's data folder, so the migration is recorded as done with nothing taken in and their OpenCode then shows them signed out
  it("a store made before OpenCode's legacy import takes in the User's own auth.json, as their own OpenCode would", async () => {
    await seedUserStore([], { pending: true });
    const legacyPath = join(shell.XDG_DATA_HOME, "opencode", "auth.json");
    const legacy = JSON.stringify({ deepseek: { type: "api", key: MARKER_KEY } });
    await writeFile(legacyPath, legacy);
    const dataFolder = dirname(userStorePath());
    const besideBefore = (await readdir(dataFolder, { recursive: true })).sort();
    const lines = consoleLines();
    await mode("check-ok");

    const end = await makeOwnAi().run({
      client: "opencode",
      server: SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: INSTRUCTIONS,
      prompt: "Check note mind-1",
      signal: new AbortController().signal,
    });

    expect(end).toEqual({ kind: "finished", reply: "Checked." });
    const store = JSON.parse(await readFile(userStorePath(), "utf8")) as {
      credentials: Credential[];
      migrations: string[];
    };
    expect(store.migrations).toEqual([LEGACY_IMPORT]);
    expect(store.credentials.map(({ integrationID, value }) => ({ integrationID, value }))).toEqual(
      [{ integrationID: "deepseek", value: { type: "key", key: MARKER_KEY } }],
    );
    expect(await jsonFile<Record<string, unknown>>("legacy-auth-read.jsonl")).toEqual({
      path: legacyPath,
    });
    expect((await jsonFile<Record<string, unknown>>("env.json")).credentials).toEqual([
      { integrationID: "deepseek", type: "key", keyHash: sha256(MARKER_KEY) },
    ]);
    expect((await readdir(dataFolder, { recursive: true })).sort()).toEqual(besideBefore);
    expect(await readFile(legacyPath, "utf8")).toBe(legacy);
    expect(await readdir(scratchRoot)).toEqual([]);
    expect(await filesHolding(MARKER_KEY)).toEqual([legacyPath]);
    expect(lines.join("\n")).not.toContain(MARKER_KEY);
  });

  // protects=the hand-over opens the database the User's own OpenCode opens, as OpenCode itself picks it: a release build its opencode.db, another channel's build its own, and the User's own OPENCODE_DB where they set one; one it wouldn't open is never opened, migrated or made (#3967); fails_when=IncarnaMind picks the file and the export applies OpenCode's pending migrations to a database of another channel the User's own start never opens, or makes a new one
  it.each([
    {
      name: "a release build, beside only another channel's database",
      channel: undefined,
      named: undefined,
      store: "opencode-preview.db",
      end: { kind: "failed", reason: "signed-out" },
      handed: [],
    },
    {
      name: "a build of that channel",
      channel: "preview",
      named: undefined,
      store: "opencode-preview.db",
      end: { kind: "finished", reply: "Done." },
      handed: [{ integrationID: "deepseek", type: "key", keyHash: sha256(MARKER_KEY) }],
    },
    {
      name: "a release build the User points at their own database",
      channel: undefined,
      named: "work.db",
      store: "work.db",
      end: { kind: "finished", reply: "Done." },
      handed: [{ integrationID: "deepseek", type: "key", keyHash: sha256(MARKER_KEY) }],
    },
  ])("hands over from the database $name opens", async (each) => {
    const dataFolder = dirname(userStorePath());
    const store = join(dataFolder, each.store);
    // Made by an OpenCode older than its legacy import: opening it would apply that migration.
    await seedUserStore([keyFor("deepseek")], { pending: true, path: store });
    shell.extra = {
      ...(each.channel && { INCARNAMIND_TEST_OPENCODE_CHANNEL: each.channel }),
      ...(each.named && { OPENCODE_DB: each.named }),
    };
    const before = await userStoreNow(store);
    const besideBefore = (await readdir(dataFolder)).sort();
    const lines = consoleLines();
    await mode("check-needs-sign-in");

    const end = await makeOwnAi().run({
      client: "opencode",
      server: SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: INSTRUCTIONS,
      prompt: "Check note mind-1",
      signal: new AbortController().signal,
    });

    expect(end).toEqual(each.end);
    expect((await jsonFile<Record<string, unknown>>("env.json")).credentials).toEqual(each.handed);
    const asked = starts.find((step) => step.args[0] === "debug" && step.args[1] === "paths");
    const exported = starts.find((step) => step.args[1] === "export");
    for (const step of [asked, exported]) {
      if (step) expect(Object.keys(step.env)).not.toContain("OPENCODE_DB");
    }
    expect(asked?.args).toEqual(["debug", "paths", "db"]);
    expect(exported !== undefined).toBe(each.handed.length > 0);
    if (each.handed.length > 0) {
      expect(await userStoreNow(store)).not.toEqual(before);
    } else {
      expect(await userStoreNow(store)).toEqual(before);
    }
    expect((await readdir(dataFolder)).sort()).toEqual(besideBefore);
    expect(await readdir(scratchRoot)).toEqual([]);
    expect(lines.join("\n")).not.toContain(MARKER_KEY);
  });

  // protects=a run is given only a key's or an external sign-in's own fields, whatever else the User's store kept beside them (#3967); fails_when=an entry typed key that also carries a refresh or access token passes it on to the run's store
  it("hands each sign-in over rebuilt from its own fields only", async () => {
    await seedUserStore([
      {
        ...keyFor("deepseek"),
        stray: "kept-beside",
        value: {
          type: "key",
          key: MARKER_KEY,
          refresh: `refresh-${MARKER_KEY}`,
          access: `access-${MARKER_KEY}`,
          expires: 0,
        },
      } as Credential,
      {
        id: "cred_azure_external",
        integrationID: "azure",
        label: "Azure CLI",
        active: true,
        value: {
          type: "external",
          methodID: "azure-cli",
          metadata: { resourceName: "checks" },
          access: `access-${MARKER_KEY}`,
        },
      },
    ]);
    await mode("check-ok");

    const end = await makeOwnAi().run({
      client: "opencode",
      server: SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: INSTRUCTIONS,
      prompt: "Check note mind-1",
      signal: new AbortController().signal,
    });

    expect(end).toEqual({ kind: "finished", reply: "Checked." });
    const entry = ["active", "id", "integrationID", "label", "value"];
    expect(await jsonFile<Record<string, unknown>>("auth-imported.jsonl")).toEqual({
      fromFile: false,
      came: [
        { integrationID: "deepseek", type: "key", keyHash: sha256(MARKER_KEY) },
        { integrationID: "azure", type: "external", keyHash: null },
      ],
      fields: [
        { entry, value: ["key", "type"] },
        { entry, value: ["metadata", "methodID", "type"] },
      ],
    });
    expect(await readdir(scratchRoot)).toEqual([]);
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

  // protects=a User whose key is stored or in their environment checks as before, one signed in to the check's provider only by OAuth is told in plain words before any request, and one signed in nowhere still hears they aren't signed in; an OAuth sign-in never reaches the run (#3967); fails_when=an OAuth token is handed over, a check silently runs on OpenCode's own free model in place of the User's sign-in, or a User with a key is refused
  it.each(SIGN_INS)(
    "checks with $name as the User's OpenCode would, or says why not",
    async (each) => {
      if (each.store) await seedUserStore(each.store);
      shell.extra = each.extra;
      const before = await userStoreNow();
      const lines = consoleLines();
      await mode(each.testMode);
      const models: string[] = [];
      const end = await makeOwnAi().run({
        client: "opencode",
        server: SERVER,
        tools: CHECK_RUN_TOOLS,
        instructions: INSTRUCTIONS,
        prompt: "Check note mind-1",
        progress(step) {
          if (step.kind === "model") models.push(step.model);
        },
        signal: new AbortController().signal,
      });

      expect(end).toEqual(each.end);
      expect(models).toEqual(each.model === null ? [] : [each.model]);
      if (end.kind === "failed") expect(await sentRequests("session/prompt")).toEqual([]);
      expect((await jsonFile<Record<string, unknown>>("env.json")).credentials).toEqual(
        each.handed,
      );
      // A User with no store of OpenCode's gets none made by the check.
      expect(await userStoreNow()).toEqual(before);
      expect(starts.some((step) => step.args[1] === "export")).toBe(each.store !== null);
      expect((await catalogFetches()).filter((command) => command !== "acp")).toEqual([]);
      expect(await readdir(scratchRoot)).toEqual([]);
      expect(await filesHolding(MARKER_KEY)).toEqual([]);
      expect(lines.join("\n")).not.toContain(MARKER_KEY);
    },
  );

  // protects=a hand-over that fails ends the check before OpenCode is asked anything, in words that never say the User isn't signed in, with the run's folder gone and the key in no log, error or file, whatever OpenCode printed (#3967); fails_when=a failed export, or an OpenCode that can't name its database, reads as signed out, the check goes on without the sign-in, or what OpenCode printed reaches the log
  it.each([
    ["OpenCode can't name its database", "debug-paths-fail", [keyFor("deepseek")]],
    ["the export fails", "auth-export-fail", [keyFor("deepseek")]],
    [
      "the export prints something other than sign-ins",
      "auth-export-garbage",
      [keyFor("deepseek")],
    ],
    ["the import fails", "auth-import-fail", [keyFor("deepseek")]],
    [
      "the list of what the run can reach fails",
      "auth-list-fail",
      [keyFor("deepseek"), oauthFor("openai")],
    ],
  ] as const)("ends a check where %s", async (_what, testMode, store) => {
    await seedUserStore([...store]);
    const before = await userStoreNow();
    const lines = consoleLines();
    await mode(testMode);
    const end = await makeOwnAi().run({
      client: "opencode",
      server: SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: INSTRUCTIONS,
      prompt: "Check note mind-1",
      signal: new AbortController().signal,
    });

    expect(end).toEqual({ kind: "failed", reason: "sign-in-unshared" });
    expect(starts.some((step) => step.args[0] === "acp")).toBe(false);
    expect(await readdir(scratchRoot)).toEqual([]);
    expect(await userStoreNow()).toEqual(before);
    expect(await filesHolding(MARKER_KEY)).toEqual([]);
    expect(lines.join("\n")).not.toContain(MARKER_KEY);
    expect(JSON.stringify(starts)).not.toContain(MARKER_KEY);
  });

  // protects=an export or import that never ends is stopped at its limit, with its process gone, and reads as a failed hand-over (#3967); fails_when=a hung OpenCode holds the check, outlives it, or what it read reaches the log
  it.each([
    ["export", "auth-export-hang"],
    ["import", "auth-import-hang"],
  ] as const)("stops an %s that doesn't end in time", async (_step, testMode) => {
    await seedUserStore([keyFor("deepseek")]);
    const lines = consoleLines();
    await mode(testMode);
    const work = await mkdtemp(join(bin, "hand-over-"));
    const handOver = await handOverOpenCodeSignIn({
      path: join(bin, "opencode"),
      sealed: {},
      scratch: {
        XDG_DATA_HOME: join(work, "data"),
        XDG_STATE_HOME: join(work, "state"),
        OPENCODE_DB: join(work, "data", "opencode", "opencode.db"),
      },
      cwd: work,
      signal: new AbortController().signal,
      timeoutMs: 300,
    });

    expect(handOver).toEqual({ kind: "failed" });
    await vi.waitFor(() =>
      expect(
        spawnedChildren.every((child) => child.exitCode !== null || child.signalCode !== null),
      ).toBe(true),
    );
    expect(lines.join("\n")).not.toContain(MARKER_KEY);
  });

  // protects=Stop during the hand-over ends OpenCode's command at once, starts no check, and leaves the User's store as it was and no key anywhere (#3967); fails_when=Stop waits for the hand-over, a check starts after Stop, or the run's copy of the key outlives it
  it.each([
    ["export", "auth-export-hang"],
    ["import", "auth-import-hang"],
  ] as const)("Stop during the %s ends it and starts nothing", async (step, testMode) => {
    await seedUserStore([keyFor("deepseek")]);
    const before = await userStoreNow();
    const lines = consoleLines();
    await mode(testMode);
    const stop = new AbortController();
    const running = makeOwnAi().run({
      client: "opencode",
      server: SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: INSTRUCTIONS,
      prompt: "Check note mind-1",
      signal: stop.signal,
    });
    await vi.waitFor(() => expect(starts.some((each) => each.args[1] === step)).toBe(true));
    stop.abort();

    await expect(running).rejects.toThrow();
    expect(starts.some((each) => each.args[0] === "acp")).toBe(false);
    await vi.waitFor(() =>
      expect(
        spawnedChildren.every((child) => child.exitCode !== null || child.signalCode !== null),
      ).toBe(true),
    );
    expect(await readdir(scratchRoot)).toEqual([]);
    expect(await userStoreNow()).toEqual(before);
    expect(await filesHolding(MARKER_KEY)).toEqual([]);
    expect(lines.join("\n")).not.toContain(MARKER_KEY);
  });

  // protects=an app that exits during a check leaves no copy of the User's key on disk: the run's own removal can't finish once the app exits (#3967); fails_when=a quit mid-check leaves the run's store, holding the key, until the next start
  it("an app exiting during a check removes the run's folder and its copy of the key at once", async () => {
    await seedUserStore([keyFor("deepseek")]);
    await mode("check-hang-with-db");
    const stop = new AbortController();
    let heldKey = 0;
    let leftAtExit: string[] | null = null;
    const holdingKey = () =>
      readdirSync(scratchRoot, { recursive: true, withFileTypes: true }).filter(
        (entry) =>
          entry.isFile() && readFileSync(join(entry.parentPath, entry.name)).includes(MARKER_KEY),
      ).length;
    const running = makeOwnAi().run({
      client: "opencode",
      server: SERVER,
      tools: CHECK_RUN_TOOLS,
      instructions: INSTRUCTIONS,
      prompt: "Check note mind-1",
      progress(step) {
        if (step.kind !== "tool" || leftAtExit !== null) return;
        heldKey = holdingKey();
        removeLiveOpenCodeCheckRuns();
        leftAtExit = readdirSync(scratchRoot);
      },
      signal: stop.signal,
    });
    await vi.waitFor(() => expect(leftAtExit).not.toBeNull());

    expect(heldKey).toBe(1);
    expect(leftAtExit).toEqual([]);
    expect(await filesHolding(MARKER_KEY)).toEqual([]);
    expect(process.listeners("exit")).toContain(removeLiveOpenCodeCheckRuns);
    stop.abort();
    await expect(running).rejects.toThrow();
    expect(await readdir(scratchRoot)).toEqual([]);
  });

  // protects=a background check starts nothing of the User's OpenCode, its plugins and MCP servers included, before the check's own sealed start: its readiness is the version alone (#3967, ADR-0032); fails_when=a check's status starts OpenCode's ACP server under the User's own config
  it("a background check asks OpenCode for its version only, and a conversation still for its ACP server", async () => {
    await mode("check-ok");
    const own = makeOwnAi();
    starts = [];
    expect(await own.status("opencode", "check")).toEqual({ kind: "ready" });
    expect(starts.map((each) => each.args)).toEqual([["--version"]]);

    starts = [];
    expect(await own.status("opencode")).toEqual({ kind: "ready" });
    expect(starts.map((each) => each.args[0])).toContain("acp");

    await mode("old-version");
    const older = makeOwnAi();
    starts = [];
    expect(await older.status("opencode", "check")).toEqual({ kind: "unsupported" });
    expect(starts.map((each) => each.args)).toEqual([["--version"]]);
  });

  // protects=a check whose own end couldn't remove its folder, which holds a copy of the User's key, still has it removed as the app exits (#3967); fails_when=a failed removal stops the folder being tracked
  it.skipIf(process.platform === "win32")(
    "a run's folder its own end couldn't remove is removed as the app exits",
    async () => {
      await seedUserStore([keyFor("deepseek")]);
      await mode("check-ok");
      let end: Awaited<ReturnType<ReturnType<typeof makeOwnAi>["run"]>>;
      try {
        end = await makeOwnAi().run({
          client: "opencode",
          server: SERVER,
          tools: CHECK_RUN_TOOLS,
          instructions: INSTRUCTIONS,
          prompt: "Check note mind-1",
          started: () => chmodSync(scratchRoot, 0o500),
          signal: new AbortController().signal,
        });
      } finally {
        chmodSync(scratchRoot, 0o700);
      }

      expect(end).toEqual({ kind: "finished", reply: "Checked." });
      expect(await readdir(scratchRoot)).toHaveLength(1);
      removeLiveOpenCodeCheckRuns();
      expect(await readdir(scratchRoot)).toEqual([]);
    },
  );

  it("startup crash sweep removes dead-PID scratch dirs (including scratch opencode.db) while ignoring symlinks and live PIDs", async () => {
    // Obtain a guaranteed-dead PID by spawning a short-lived process that exits immediately.
    const dead = spawnNode(process.execPath, ["-e", "process.exit(0)"]);
    await new Promise<void>((resolve) => dead.once("close", () => resolve()));
    const deadPid = dead.pid;
    expect(deadPid).toBeTypeOf("number");
    if (deadPid === undefined) return;

    // The User's store, which the sweep may never touch, and a run that crashed with its copy of
    // the User's key in its own store (#3967).
    await seedUserStore([keyFor("deepseek")]);
    const userStoreBefore = await userStoreNow();
    const deadScratch = join(scratchRoot, `incarnamind-opencode-check-${deadPid}-dead`);
    await mkdir(join(deadScratch, "data", "opencode"), { recursive: true, mode: 0o700 });
    await writeFile(join(deadScratch, ".incarnamind-opencode-check-run"), "", { mode: 0o600 });
    await writeFile(
      join(deadScratch, "data", "opencode", "opencode.db"),
      JSON.stringify({ credentials: [keyFor("deepseek")] }),
    );
    expect(await filesHolding(MARKER_KEY)).toHaveLength(1);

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
    expect(await filesHolding(MARKER_KEY)).toEqual([]);
    expect(await userStoreNow()).toEqual(userStoreBefore);
    expect(existsSync(liveScratch)).toBe(true);
    expect(existsSync(symlinkTarget)).toBe(true);
    expect(existsSync(dirLink)).toBe(true);
    expect(existsSync(markLinkDir)).toBe(true);
  });
});
