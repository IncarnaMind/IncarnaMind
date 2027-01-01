/**
 * Per-program preflight caching across all five OwnAiClient programs (Claude Code, Codex,
 * OpenCode, Qwen Code, Kimi Code): installed/status/version/sign-in checks run once per program
 * and are remembered until invalidated by a sign-in/binary failure, executable/PATH change, or
 * restart — tested through the real login-shell process launcher with a temporary login profile.
 */
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OwnAiClient, OwnAiEnd, OwnAiFailure } from "../../src/core/adapters";
import {
  createOwnAiPreflightCache,
  shouldRecheckOwnAiPreflight,
} from "../../src/core/agents/ownAiPreflight";
import type { AgentLaunch } from "../../src/core/api";
import { resetProcesses } from "../../src/main/agentCommand";
import { createOwnAi } from "../../src/main/ownAi";
import type { LoginShellProcesses } from "../../src/main/processes";
import { programsSeen } from "../../src/main/programsSeen";

const FAKE_OPENCODE = join(__dirname, "../../e2e/fixtures/fakeOpenCode.mjs");
const DUMMY_SERVER: AgentLaunch = {
  command: process.execPath,
  args: ["-e", ""],
  env: {
    INCARNAMIND_AGENT_SOCKET: "/tmp/dummy.sock",
    INCARNAMIND_AGENT_TOKEN: "preflight-test-token",
  },
};

function loginShellPath(): string | undefined {
  if (process.platform === "win32") return undefined;
  if (existsSync("/bin/bash")) return "/bin/bash";
  if (existsSync("/bin/zsh")) return "/bin/zsh";
  return "/bin/sh";
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

describe("ownAiPreflight cache and invalidation classifier", () => {
  // protects=concurrent preflight probes for one program deduplicate, only ready status and non-null paths are remembered, and invalidation during an in-flight probe prevents stale repopulation; fails_when=duplicate probes run, non-ready status sticks, or a stale probe repopulates after invalidate
  it("deduplicates concurrent probes, caches only positive results, and fences stale probes", async () => {
    const cache = createOwnAiPreflightCache<OwnAiClient>();
    let findCalls = 0;
    const found = await Promise.all([
      cache.resolvePath("codex", async () => {
        findCalls += 1;
        return "/fake/codex";
      }),
      cache.resolvePath("codex", async () => {
        findCalls += 1;
        return "/fake/codex";
      }),
    ]);
    expect(found).toEqual(["/fake/codex", "/fake/codex"]);
    expect(findCalls).toBe(1);
    await expect(
      cache.resolvePath("codex", async () => {
        findCalls += 1;
        return "/other";
      }),
    ).resolves.toBe("/fake/codex");
    expect(findCalls).toBe(1);

    // Null paths and non-ready status are never cached.
    let missCalls = 0;
    await expect(
      cache.resolvePath("kimi-code", async () => {
        missCalls += 1;
        return null;
      }),
    ).resolves.toBeNull();
    await expect(
      cache.resolvePath("kimi-code", async () => {
        missCalls += 1;
        return "/fake/kimi";
      }),
    ).resolves.toBe("/fake/kimi");
    expect(missCalls).toBe(2);

    let statusCalls = 0;
    await expect(
      cache.checkStatus("claude-code", async () => {
        statusCalls += 1;
        return { status: { kind: "signed-out" } };
      }),
    ).resolves.toEqual({ kind: "signed-out" });
    await expect(
      cache.checkStatus("claude-code", async () => {
        statusCalls += 1;
        return { status: { kind: "ready" }, version: "2.1.332" };
      }),
    ).resolves.toEqual({ kind: "ready" });
    await expect(
      cache.checkStatus("claude-code", async () => {
        statusCalls += 1;
        return { status: { kind: "signed-out" } };
      }),
    ).resolves.toEqual({ kind: "ready" });
    expect(statusCalls).toBe(2);
    expect(cache.versionOf("claude-code")).toBe("2.1.332");

    // Generation fencing: invalidating while a probe is in flight prevents it from repopulating.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inFlight = cache.checkStatus("opencode", async () => {
      await gate;
      return { status: { kind: "ready" }, version: "2.4.2" };
    });
    cache.invalidate("opencode");
    release();
    await expect(inFlight).resolves.toEqual({ kind: "ready" });
    expect(cache.versionOf("opencode")).toBeNull();
    let afterInvalidation = 0;
    await cache.checkStatus("opencode", async () => {
      afterInvalidation += 1;
      return { status: { kind: "ready" }, version: "2.4.3" };
    });
    expect(afterInvalidation).toBe(1);
    expect(cache.versionOf("opencode")).toBe("2.4.3");
  });

  // protects=only sign-in or binary failures trigger a preflight recheck while transient/limit/scope failures keep the cache; fails_when=rate limits or timeouts wipe cached preflight or signed-out fails to recheck
  it("rechecks only on sign-in or binary failures, not transient or limit failures", () => {
    const recheckReasons: OwnAiFailure[] = [
      "signed-out",
      "billing",
      "update",
      "unsupported",
      "check-unsupported",
      "bad-config",
      "settings-invalid",
      "settings-unreadable",
      "unreadable",
      "missing",
      "other",
    ];
    for (const reason of recheckReasons) {
      expect(shouldRecheckOwnAiPreflight({ kind: "failed", reason })).toBe(true);
      expect(shouldRecheckOwnAiPreflight({ kind: "finished", reply: "hi", endedBy: reason })).toBe(
        true,
      );
    }

    const keepReasons: OwnAiFailure[] = [
      "plan-limit",
      "timeout",
      "stalled",
      "compaction",
      "too-much",
      "too-long",
      "lost-conversation",
      "folder",
      "unmoved",
      "tools-unavailable",
      "unusable-path",
      "isolation",
      "managed-settings",
      "unsafe-settings",
      "outside",
      "service",
    ];
    for (const reason of keepReasons) {
      expect(shouldRecheckOwnAiPreflight({ kind: "failed", reason })).toBe(false);
      expect(shouldRecheckOwnAiPreflight({ kind: "finished", reply: "hi", endedBy: reason })).toBe(
        false,
      );
    }
    const clean: OwnAiEnd = { kind: "finished", reply: "done" };
    expect(shouldRecheckOwnAiPreflight(clean)).toBe(false);
  });
});

interface LoggedSpawn {
  program: string;
  executable: string;
  args: string[];
}

describe("createOwnAi preflight once across all five programs (real login-shell launcher)", () => {
  let root: string;
  let home: string;
  let bin: string;
  let conversations: string;
  let logFile: string;
  let profileReadsFile: string;
  let failFile: string;
  let nowMs: number;
  let baseEnv: NodeJS.ProcessEnv;
  let launcher: LoginShellProcesses;

  const readSpawns = async (): Promise<LoggedSpawn[]> => {
    const raw = await readFile(logFile, "utf8").catch(() => "");
    return raw
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as LoggedSpawn);
  };

  const clearSpawns = async (): Promise<void> => {
    await writeFile(logFile, "");
  };

  const profileReadCount = async (): Promise<number> => {
    const raw = await readFile(profileReadsFile, "utf8").catch(() => "");
    return raw.split("\n").filter((line) => line.trim() !== "").length;
  };

  const writeLoginProfile = async (pathDirs: readonly string[]): Promise<void> => {
    const sep = process.platform === "win32" ? ";" : ":";
    const fullPath = [
      ...pathDirs,
      dirname(process.execPath),
      ...(process.platform === "win32" ? [process.env.PATH ?? ""] : ["/usr/bin", "/bin"]),
    ]
      .filter(Boolean)
      .join(sep);
    baseEnv.PATH = fullPath;
    if (process.platform === "win32") return;
    const profileBody = [
      `export PATH=${shellQuote(fullPath)}`,
      `export HOME=${shellQuote(home)}`,
      `export XDG_CONFIG_HOME=${shellQuote(join(home, ".config"))}`,
      `export XDG_DATA_HOME=${shellQuote(join(home, ".local", "share"))}`,
      `export INCARNAMIND_TEST_OWN_AI_MODE_FILE=${shellQuote(join(root, "mode"))}`,
      `printf '1\\n' >> ${shellQuote(profileReadsFile)}`,
      "",
    ].join("\n");
    for (const file of [".bash_profile", ".bashrc", ".profile", ".zprofile", ".zshrc"]) {
      await writeFile(join(home, file), profileBody);
    }
  };

  const writeExecutableStub = async (
    dir: string,
    name: string,
    scriptPath: string,
    programLabel: string,
    extraEnv: Record<string, string> = {},
  ): Promise<string> => {
    const ext = process.platform === "win32" ? ".cmd" : "";
    const target = join(dir, `${name}${ext}`);
    const wrapperScript = join(
      root,
      `wrap-${programLabel}-${Math.random().toString(36).slice(2, 8)}.mjs`,
    );
    await writeFile(
      wrapperScript,
      `
import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
appendFileSync(
  ${JSON.stringify(logFile)},
  JSON.stringify({ program: ${JSON.stringify(programLabel)}, executable: ${JSON.stringify(target)}, args: process.argv.slice(2) }) + "\\n",
);
const res = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(scriptPath)}, ...process.argv.slice(2)], {
  stdio: "inherit",
  env: { ...process.env, ...${JSON.stringify(extraEnv)} },
});
process.exit(res.status ?? 1);
`,
    );
    if (process.platform === "win32") {
      await writeFile(target, `@echo off\r\n"${process.execPath}" "${wrapperScript}" %*\r\n`);
    } else {
      await writeFile(
        target,
        `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(wrapperScript)} "$@"\n`,
      );
      await chmod(target, 0o755);
    }
    return target;
  };

  let scripts: Record<"claude" | "codex" | "opencode" | "qwen" | "kimi", string>;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "own-ai-preflight-"));
    home = join(root, "home");
    bin = join(root, "bin");
    conversations = join(root, "conversations");
    logFile = join(root, "spawns.jsonl");
    profileReadsFile = join(root, "profile-reads.log");
    failFile = join(root, "claude-fail.txt");
    nowMs = 1_000_000;
    await mkdir(bin, { recursive: true });
    await mkdir(conversations, { recursive: true });
    await mkdir(join(root, "acp-scratch"), { recursive: true });
    await mkdir(join(home, ".config"), { recursive: true });
    await mkdir(join(home, ".local", "share"), { recursive: true });

    const writeScript = async (name: string, body: string) => {
      const file = join(root, `${name}.mjs`);
      await writeFile(file, body);
      return file;
    };

    const acpStub = (versionLine: string) => `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) {
        console.log(${JSON.stringify(versionLine)});
        process.exit(0);
      }
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
        }
      });
    `;

    scripts = {
      claude: await writeScript(
        "claude",
        `
        import { readFileSync } from "node:fs";
        if (process.argv.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }
        if (process.argv[2] === "auth" && process.argv[3] === "status") { process.exit(0); }
        let fail = "";
        try { fail = readFileSync(${JSON.stringify(failFile)}, "utf8").trim(); } catch {}
        const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
        send({ type: "system", subtype: "init", session_id: "s-1", tools: [], mcp_servers: [{ name: "incarnamind", status: "connected" }] });
        if (fail) {
          send({ type: "assistant", error: fail, message: { content: [] } });
          send({ type: "result", subtype: "error_during_execution", is_error: true });
        } else {
          send({ type: "result", subtype: "success", is_error: false, result: "ok" });
        }
        process.exit(0);
      `,
      ),
      codex: await writeScript(
        "codex",
        `
        if (process.argv.includes("--version")) { console.log("codex-cli 0.170.0"); process.exit(0); }
        if (process.argv[2] === "login" && process.argv[3] === "status") { console.log("Logged in"); process.exit(0); }
        process.exit(0);
      `,
      ),
      opencode: FAKE_OPENCODE,
      qwen: await writeScript("qwen", acpStub("0.29.1")),
      kimi: await writeScript("kimi", acpStub("2.3.1")),
    };

    await writeExecutableStub(bin, "claude", scripts.claude, "claude");
    await writeExecutableStub(bin, "codex", scripts.codex, "codex");
    await writeExecutableStub(bin, "opencode", scripts.opencode, "opencode");
    await writeExecutableStub(bin, "qwen", scripts.qwen, "qwen");
    await writeExecutableStub(bin, "kimi", scripts.kimi, "kimi");

    const shell = loginShellPath();
    baseEnv = {
      ...(process.platform === "win32" ? process.env : {}),
      HOME: home,
      USERPROFILE: home,
      ZDOTDIR: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".local", "share"),
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(root, "mode"),
      ...(shell ? { SHELL: shell } : {}),
    };
    await writeLoginProfile([bin]);
    launcher = resetProcesses({
      env: baseEnv,
      ...(shell ? { shell } : {}),
      refreshIntervalMs: 60_000,
      clock: () => nowMs,
    });
  });

  afterEach(async () => {
    resetProcesses();
    await rm(root, { recursive: true, force: true });
  });

  // protects=installed and status preflight run once per program across Claude Code, Codex, OpenCode, Qwen Code, and Kimi Code using the real login-shell launcher, and invalidating one program rechecks only that program; fails_when=repeated status calls spawn subprocesses or invalidation leaks across programs
  it("runs preflight once for each of the five programs and rechecks only the invalidated one", async () => {
    const own = createOwnAi({
      conversations,
      acpScratchRoot: join(root, "acp-scratch"),
    });
    const clients: OwnAiClient[] = ["claude-code", "codex", "opencode", "qwen-code", "kimi-code"];

    for (const client of clients) {
      await expect(own.installed(client)).resolves.toBe(true);
      await expect(own.status(client)).resolves.toEqual({ kind: "ready" });
    }
    const firstPass = await readSpawns();
    expect(firstPass.filter((s) => s.program === "claude").map((s) => s.args.join(" "))).toEqual([
      "--version",
      "auth status",
    ]);
    expect(firstPass.filter((s) => s.program === "codex").map((s) => s.args.join(" "))).toEqual([
      "--version",
      "login status",
    ]);
    expect(firstPass.filter((s) => s.program === "opencode").map((s) => s.args.join(" "))).toEqual([
      "--version",
      "acp",
    ]);
    expect(firstPass.filter((s) => s.program === "qwen").map((s) => s.args.join(" "))).toEqual([
      "--version",
      "--acp",
    ]);
    expect(firstPass.filter((s) => s.program === "kimi").map((s) => s.args.join(" "))).toEqual([
      "--version",
      "acp",
    ]);

    // Repeat checks across all five programs: ZERO subprocess spawns and ZERO extra login shell reads!
    await clearSpawns();
    const readsBeforeRepeat = await profileReadCount();
    for (const client of clients) {
      await expect(own.installed(client)).resolves.toBe(true);
      await expect(own.status(client)).resolves.toEqual({ kind: "ready" });
    }
    expect(await readSpawns()).toEqual([]);
    expect(await profileReadCount()).toBe(readsBeforeRepeat);

    // Invalidating one program rechecks ONLY that program.
    own.invalidatePreflight?.("codex");
    for (const client of clients) {
      await expect(own.status(client)).resolves.toEqual({ kind: "ready" });
    }
    expect((await readSpawns()).map((s) => `${s.program}:${s.args.join(" ")}`)).toEqual([
      "codex:--version",
      "codex:login status",
    ]);
  });

  // protects=a signed-out run invalidates preflight while a plan-limit failure keeps cached preflight intact; fails_when=signed-out does not trigger recheck or plan-limit wipes preflight cache
  it("invalidates preflight after a signed-out run failure but keeps it after plan-limit", async () => {
    const own = createOwnAi({ conversations });
    await expect(own.status("claude-code")).resolves.toEqual({ kind: "ready" });
    await clearSpawns();

    const runCheck = () =>
      own.run({
        client: "claude-code",
        server: DUMMY_SERVER,
        tools: ["search"],
        instructions: "Test",
        prompt: "Hi",
        signal: new AbortController().signal,
      });

    // Rate limit (plan-limit) does NOT wipe preflight cache.
    await writeFile(failFile, "rate_limit");
    await expect(runCheck()).resolves.toEqual({ kind: "failed", reason: "plan-limit" });
    await clearSpawns();
    await expect(own.status("claude-code")).resolves.toEqual({ kind: "ready" });
    expect(await readSpawns()).toEqual([]);

    // Signed-out DOES invalidate preflight cache so the next status rechecks.
    await writeFile(failFile, "authentication_failed");
    await expect(runCheck()).resolves.toEqual({ kind: "failed", reason: "signed-out" });
    await writeFile(failFile, "");
    await clearSpawns();
    await expect(own.status("claude-code")).resolves.toEqual({ kind: "ready" });
    expect((await readSpawns()).map((s) => s.args.join(" "))).toEqual(["--version", "auth status"]);
  });

  // protects=OpenCode skips redundant --version and reuses its compiled permission inspection across Notes until invalidated; fails_when=a second Note re-runs --version or debug agents --standalone
  it("reuses OpenCode version and permission inspection across different Notes until invalidated", async () => {
    await writeFile(join(root, "mode"), "conv-read-only");
    const own = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: "opencode",
      qwenCommand: null,
      kimiCommand: null,
      conversations,
      acpScratchRoot: join(root, "acp-scratch"),
      acpToolsReadyMs: 50,
      acpToolsSettleMs: 10,
    });

    await expect(own.status("opencode")).resolves.toEqual({ kind: "ready" });
    await clearSpawns();

    const runNote = (key: string) =>
      own.run({
        client: "opencode",
        server: DUMMY_SERVER,
        tools: "all",
        instructions: "Test",
        prompt: "Hi",
        conversation: { key, sessionId: `sess-${key}`, resume: false },
        own: { ask: async () => "deny" },
        signal: new AbortController().signal,
      });

    const first = await runNote("note-one");
    expect(first.kind).toBe("finished");
    const firstArgs = (await readSpawns()).map((s) => s.args.join(" "));
    expect(firstArgs).not.toContain("--version");
    expect(firstArgs.filter((a) => a === "debug agents --standalone")).toHaveLength(1);

    await clearSpawns();
    const second = await runNote("note-two");
    expect(second.kind).toBe("finished");
    expect((await readSpawns()).map((s) => s.args.join(" "))).toEqual(["acp"]);

    own.invalidatePreflight?.("opencode");
    await clearSpawns();
    await expect(own.status("opencode")).resolves.toEqual({ kind: "ready" });
    expect((await readSpawns()).map((s) => s.args.join(" "))).toEqual(["--version", "acp"]);
  });

  // protects=the real login-shell launcher re-reads the login profile on app focus, after a launch failure, and at most once a minute otherwise, while in-place binary replacement and removal re-check immediately without spawning on unchanged calls; fails_when=a new binary placed first on login PATH is missed until restart, every ask spawns a login shell, or a replaced/removed binary stays cached
  it("rechecks on login-profile PATH refresh (focus, 60s interval, failure), in-place replacement, and removal (#4088 #2/#3)", async () => {
    const ext = process.platform === "win32" ? ".cmd" : "";
    const origClaude = join(bin, `claude${ext}`);
    const earlierBin = join(root, "earlier-bin");
    await mkdir(earlierBin, { recursive: true });
    const oldVersionScript = join(root, "claude-old.mjs");
    await writeFile(
      oldVersionScript,
      `
      if (process.argv.includes("--version")) { console.log("2.0.1 (Claude Code)"); process.exit(0); }
      if (process.argv[2] === "auth" && process.argv[3] === "status") { process.exit(0); }
      process.exit(0);
    `,
    );
    const earlierClaude = await writeExecutableStub(
      earlierBin,
      "claude",
      oldVersionScript,
      "claude-earlier",
    );

    const own = createOwnAi({ conversations });
    await expect(own.status("claude-code")).resolves.toEqual({ kind: "ready" });
    expect(await own.preflightFresh?.("claude-code")).toBe(true);
    await clearSpawns();
    const readsAfterWarm = await profileReadCount();

    nowMs += 10_000;
    await expect(own.status("claude-code")).resolves.toEqual({ kind: "ready" });
    expect(await own.preflightFresh?.("claude-code")).toBe(true);
    expect(await readSpawns()).toEqual([]);
    expect(await profileReadCount()).toBe(readsAfterWarm);

    await writeLoginProfile([earlierBin, bin]);
    await launcher.refreshEnvironment();
    expect(await own.preflightFresh?.("claude-code")).toBe(false);
    await expect(own.status("claude-code")).resolves.toEqual({
      kind: "too-old",
      found: "2.0.1",
      lowest: expect.any(String),
    });
    expect(
      (await readSpawns()).some((s) => s.executable === earlierClaude && s.args[0] === "--version"),
    ).toBe(true);

    await writeLoginProfile([bin]);
    nowMs += 61_000;
    await expect(own.status("claude-code")).resolves.toEqual({ kind: "ready" });
    expect(await own.preflightFresh?.("claude-code")).toBe(true);
    await clearSpawns();

    const origBody = await readFile(origClaude, "utf8");
    const replacedScript = join(root, "claude-replaced.mjs");
    await writeFile(
      replacedScript,
      `
      if (process.argv.includes("--version")) { console.log("2.0.0 (Claude Code)"); process.exit(0); }
      process.exit(0);
    `,
    );
    await writeExecutableStub(bin, "claude", replacedScript, "claude-replaced");
    expect(await own.preflightFresh?.("claude-code")).toBe(false);
    await expect(own.status("claude-code")).resolves.toEqual({
      kind: "too-old",
      found: "2.0.0",
      lowest: expect.any(String),
    });

    await writeFile(origClaude, origBody);
    if (process.platform !== "win32") await chmod(origClaude, 0o755);
    await expect(own.status("claude-code")).resolves.toEqual({ kind: "ready" });
    await clearSpawns();
    await rm(origClaude, { force: true });
    expect(await own.preflightFresh?.("claude-code")).toBe(false);
    await expect(own.installed("claude-code")).resolves.toBe(false);
    await expect(own.status("claude-code")).resolves.toEqual({ kind: "missing" });
    // A problem report says it as it is now, not as it was last ready (#5142).
    expect(programsSeen.get("claude-code")).toMatchObject({ state: "missing", version: null });
    expect(await readSpawns()).toEqual([]);
  });

  // protects=after a launch failure invalidates the login-shell environment, the very first retry resolves against the refreshed login-shell PATH rather than the stale cached PATH; fails_when=first retry after a launch failure still sees the old PATH and reports missing before a second retry finds the new PATH entry
  it("sees an updated login-shell PATH on the very first retry after a launch failure", async () => {
    if (process.platform === "win32") return;
    const zshBin = existsSync("/bin/zsh") ? "/bin/zsh" : loginShellPath();
    const interpDir = join(root, "interp-bin");
    const earlierBin = join(root, "earlier-retry-bin");
    await mkdir(interpDir, { recursive: true });
    await mkdir(earlierBin, { recursive: true });

    const interpCopy = join(interpDir, "node-interp");
    await symlink(process.execPath, interpCopy);

    const origClaude = join(bin, "claude");
    await writeFile(
      origClaude,
      `#!${interpCopy}\n` +
        `if (process.argv.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }\n` +
        `if (process.argv[2] === "auth" && process.argv[3] === "status") { process.exit(0); }\n` +
        `process.exit(0);\n`,
    );
    await chmod(origClaude, 0o755);

    const oldScript = join(root, "claude-retry-old.mjs");
    await writeFile(
      oldScript,
      `
      if (process.argv.includes("--version")) { console.log("2.0.1 (Claude Code)"); process.exit(0); }
      if (process.argv[2] === "auth" && process.argv[3] === "status") { process.exit(0); }
      process.exit(0);
    `,
    );
    await writeExecutableStub(earlierBin, "claude", oldScript, "claude-retry-old");

    if (zshBin === "/bin/zsh") {
      launcher = resetProcesses({
        env: { ...baseEnv, SHELL: zshBin },
        shell: zshBin,
        clock: () => nowMs,
        refreshIntervalMs: 60_000,
      });
    }
    await writeLoginProfile([bin]);
    const own = createOwnAi({ conversations });
    await expect(own.status("claude-code")).resolves.toEqual({ kind: "ready" });

    await writeLoginProfile([earlierBin, bin]);
    await rm(interpCopy, { force: true });

    const failed = await own.run({
      client: "claude-code",
      server: DUMMY_SERVER,
      tools: "all",
      instructions: "Test",
      prompt: "Hello",
      conversation: { key: "conv-retry", sessionId: "sess-retry", resume: false },
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(5_000),
    });
    expect(failed).toEqual({ kind: "failed", reason: "missing" });

    const firstRetry = await own.status("claude-code");
    expect(firstRetry).toEqual({
      kind: "too-old",
      found: "2.0.1",
      lowest: expect.any(String),
    });
  });
});
