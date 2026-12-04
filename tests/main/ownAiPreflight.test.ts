/**
 * Per-program preflight caching across all five OwnAiClient programs (Claude Code, Codex,
 * OpenCode, Qwen Code, Kimi Code): installed/status/version/sign-in checks run once per program
 * and are remembered until invalidated by a sign-in/binary failure, program change, or restart.
 */
import { spawn as spawnNode } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnAiClient, OwnAiEnd, OwnAiFailure } from "../../src/core/adapters";
import {
  createOwnAiPreflightCache,
  shouldRecheckOwnAiPreflight,
} from "../../src/core/agents/ownAiPreflight";
import type { AgentLaunch } from "../../src/core/api";
import { createOwnAi } from "../../src/main/ownAi";

const launch = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({
  PATH: "",
  HOME: "",
  XDG_CONFIG_HOME: "",
  XDG_DATA_HOME: "",
}));

vi.mock("../../src/main/processes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/main/processes")>();
  return {
    ...actual,
    createLoginShellProcesses: () => ({
      spawn: launch,
      environment: async () => ({
        PATH: shell.PATH,
        HOME: shell.HOME,
        XDG_CONFIG_HOME: shell.XDG_CONFIG_HOME,
        XDG_DATA_HOME: shell.XDG_DATA_HOME,
      }),
    }),
  };
});

const FAKE_OPENCODE = join(__dirname, "../../e2e/fixtures/fakeOpenCode.mjs");
const DUMMY_SERVER: AgentLaunch = {
  command: process.execPath,
  args: ["-e", ""],
  env: {
    INCARNAMIND_AGENT_SOCKET: "/tmp/dummy.sock",
    INCARNAMIND_AGENT_TOKEN: "preflight-test-token",
  },
};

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
      "unreadable",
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

describe("createOwnAi preflight once across all five programs", () => {
  let root: string;
  let bin: string;
  let conversations: string;
  let scripts: Record<"claude" | "codex" | "opencode" | "qwen" | "kimi", string>;
  let spawns: { program: string; args: string[] }[];

  beforeEach(async () => {
    launch.mockReset();
    spawns = [];
    root = await mkdtemp(join(tmpdir(), "own-ai-preflight-"));
    bin = join(root, "bin");
    conversations = join(root, "conversations");
    const home = join(root, "home");
    await mkdir(bin, { recursive: true });
    await mkdir(conversations, { recursive: true });
    await mkdir(join(root, "acp-scratch"), { recursive: true });
    await mkdir(home, { recursive: true });
    shell.PATH = bin;
    shell.HOME = home;
    shell.XDG_CONFIG_HOME = join(home, ".config");
    shell.XDG_DATA_HOME = join(home, ".local", "share");

    const ext = process.platform === "win32" ? ".cmd" : "";
    const stubs: Record<OwnAiClient, string> = {
      "claude-code": join(bin, `claude${ext}`),
      codex: join(bin, `codex${ext}`),
      opencode: join(bin, `opencode${ext}`),
      "qwen-code": join(bin, `qwen${ext}`),
      "kimi-code": join(bin, `kimi${ext}`),
    };
    for (const file of Object.values(stubs)) {
      await writeFile(file, "#!/bin/sh\n");
      await chmod(file, 0o755);
    }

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
        if (process.argv.includes("--version")) { console.log("2.1.332 (Claude Code)"); process.exit(0); }
        if (process.argv[2] === "auth" && process.argv[3] === "status") { process.exit(0); }
        const fail = process.env.FAKE_CLAUDE_FAIL || "";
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

    launch.mockImplementation(
      async (
        command: string,
        args: string[],
        options: { cwd?: string; env?: NodeJS.ProcessEnv },
      ) => {
        const lower = command.toLowerCase();
        const key = lower.includes("codex")
          ? "codex"
          : lower.includes("opencode")
            ? "opencode"
            : lower.includes("qwen")
              ? "qwen"
              : lower.includes("kimi")
                ? "kimi"
                : "claude";
        spawns.push({ program: key, args: [...args] });
        return spawnNode(process.execPath, [scripts[key], ...args], {
          cwd: options.cwd,
          env: {
            ...process.env,
            HOME: shell.HOME,
            XDG_CONFIG_HOME: shell.XDG_CONFIG_HOME,
            XDG_DATA_HOME: shell.XDG_DATA_HOME,
            ...options.env,
            INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(root, "mode"),
          },
          detached: process.platform !== "win32",
          stdio: ["pipe", "pipe", "pipe"],
        });
      },
    );
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  // protects=installed and status preflight run once per program across Claude Code, Codex, OpenCode, Qwen Code, and Kimi Code, and invalidating one program rechecks only that program; fails_when=repeated status calls spawn subprocesses or invalidation leaks across programs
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
    expect(spawns.map((s) => `${s.program}:${s.args.join(" ")}`)).toEqual([
      "claude:--version",
      "claude:auth status",
      "codex:--version",
      "codex:login status",
      "opencode:--version",
      "opencode:acp",
      "qwen:--version",
      "qwen:--acp",
      "kimi:--version",
      "kimi:acp",
    ]);

    spawns.length = 0;
    for (const client of clients) {
      await expect(own.installed(client)).resolves.toBe(true);
      await expect(own.status(client)).resolves.toEqual({ kind: "ready" });
    }
    expect(spawns).toEqual([]);

    own.invalidatePreflight?.("codex");
    for (const client of clients) {
      await expect(own.status(client)).resolves.toEqual({ kind: "ready" });
    }
    expect(spawns.map((s) => `${s.program}:${s.args.join(" ")}`)).toEqual([
      "codex:--version",
      "codex:login status",
    ]);
  });

  // protects=a run failing with a sign-in failure invalidates preflight so the next status rechecks, while a plan-limit failure keeps preflight cached; fails_when=signed-out stays cached or plan-limit triggers extra preflight subprocesses
  it("invalidates preflight after a signed-out run failure but keeps it after plan-limit", async () => {
    const own = createOwnAi({ conversations });
    await expect(own.status("claude-code")).resolves.toEqual({ kind: "ready" });
    spawns.length = 0;

    process.env.FAKE_CLAUDE_FAIL = "rate_limit";
    try {
      const limited = await own.run({
        client: "claude-code",
        server: DUMMY_SERVER,
        tools: ["read_mind"],
        instructions: "Check.",
        prompt: "Check.",
        signal: AbortSignal.timeout(10_000),
      });
      expect(limited).toEqual({ kind: "failed", reason: "plan-limit" });
      spawns.length = 0;
      await expect(own.status("claude-code")).resolves.toEqual({ kind: "ready" });
      expect(spawns).toEqual([]);

      process.env.FAKE_CLAUDE_FAIL = "authentication_failed";
      const signedOut = await own.run({
        client: "claude-code",
        server: DUMMY_SERVER,
        tools: ["read_mind"],
        instructions: "Check.",
        prompt: "Check.",
        signal: AbortSignal.timeout(10_000),
      });
      expect(signedOut).toEqual({ kind: "failed", reason: "signed-out" });
      spawns.length = 0;
      await expect(own.status("claude-code")).resolves.toEqual({ kind: "ready" });
      expect(spawns.map((s) => `${s.program}:${s.args.join(" ")}`)).toEqual([
        "claude:--version",
        "claude:auth status",
      ]);
    } finally {
      delete process.env.FAKE_CLAUDE_FAIL;
    }
  });

  // protects=OpenCode permission inspection (`debug agents --standalone`) and version verification are cached across different Notes so opening a second Note spawns zero preflight subprocesses; fails_when=a second Note re-runs `opencode --version` or `opencode debug agents --standalone`
  it("reuses OpenCode version and permission inspection across different Notes until invalidated", async () => {
    const own = createOwnAi({
      conversations,
      acpScratchRoot: join(root, "acp-scratch"),
      acpToolsReadyMs: 50,
      acpToolsSettleMs: 10,
    });
    await expect(own.status("opencode")).resolves.toEqual({ kind: "ready" });
    spawns.length = 0;

    const runNote = (key: string) =>
      own.run({
        client: "opencode",
        server: DUMMY_SERVER,
        tools: "all",
        instructions: "Reply briefly.",
        prompt: "Hello",
        conversation: { key, sessionId: `sid-${key}`, resume: false },
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(15_000),
      });

    const first = await runNote("note-one");
    expect(first.kind).toBe("finished");
    const firstArgs = spawns.map((s) => s.args.join(" "));
    expect(firstArgs).not.toContain("--version");
    expect(firstArgs.filter((a) => a === "debug agents --standalone")).toHaveLength(1);

    spawns.length = 0;
    const second = await runNote("note-two");
    expect(second.kind).toBe("finished");
    expect(spawns.map((s) => s.args.join(" "))).toEqual(["acp"]);

    own.invalidatePreflight?.("opencode");
    spawns.length = 0;
    await expect(own.status("opencode")).resolves.toEqual({ kind: "ready" });
    expect(spawns.map((s) => s.args.join(" "))).toEqual(["--version", "acp"]);
  });

  // protects=cached preflight keys to the launch environment and resolved executable stat identity so PATH precedence changes, in-place upgrades/downgrades, and removed binaries re-check immediately without spawning on unchanged calls; fails_when=stale cache hides a new PATH binary, an in-place replacement, or a removed binary
  it("rechecks automatically on PATH change, in-place replacement, or binary removal (#4088 #3)", async () => {
    const ext = process.platform === "win32" ? ".cmd" : "";
    const origClaude = join(bin, `claude${ext}`);
    const earlierBin = join(root, "earlier-bin");
    await mkdir(earlierBin, { recursive: true });
    const earlierClaude = join(earlierBin, `claude${ext}`);
    const versionByCommand = new Map<string, string>([
      [origClaude, "2.1.332 (Claude Code)"],
      [earlierClaude, "2.0.1 (Claude Code)"],
    ]);
    const launchedCommands: { command: string; args: string[] }[] = [];
    launch.mockImplementation(
      async (
        command: string,
        args: string[],
        options: { cwd?: string; env?: NodeJS.ProcessEnv },
      ) => {
        launchedCommands.push({ command, args: [...args] });
        const version = versionByCommand.get(command) ?? "2.1.332 (Claude Code)";
        const code = `
          if (process.argv.includes("--version")) { console.log(${JSON.stringify(version)}); process.exit(0); }
          if (process.argv[2] === "auth" && process.argv[3] === "status") { process.exit(0); }
          process.exit(0);
        `;
        return spawnNode(process.execPath, ["-e", code, "--", ...args], {
          cwd: options.cwd,
          env: { ...process.env, HOME: shell.HOME, ...options.env },
          detached: process.platform !== "win32",
          stdio: ["pipe", "pipe", "pipe"],
        });
      },
    );

    const own = createOwnAi({ conversations });
    await expect(own.status("claude-code")).resolves.toEqual({ kind: "ready" });
    expect(await own.preflightFresh?.("claude-code")).toBe(true);
    launchedCommands.length = 0;

    // 1. Unchanged env + unchanged binary: zero subprocesses!
    await expect(own.status("claude-code")).resolves.toEqual({ kind: "ready" });
    expect(await own.preflightFresh?.("claude-code")).toBe(true);
    expect(launchedCommands).toEqual([]);

    // 2. Place a different executable earlier on PATH while leaving original present.
    await writeFile(earlierClaude, "#!/bin/sh\n# earlier\n");
    await chmod(earlierClaude, 0o755);
    const savedPath = shell.PATH;
    shell.PATH = `${earlierBin}${process.platform === "win32" ? ";" : ":"}${savedPath}`;
    try {
      expect(await own.preflightFresh?.("claude-code")).toBe(false);
      await expect(own.status("claude-code")).resolves.toEqual({
        kind: "too-old",
        found: "2.0.1",
        lowest: expect.any(String),
      });
      expect(
        launchedCommands.some((s) => s.command === earlierClaude && s.args[0] === "--version"),
      ).toBe(true);
    } finally {
      shell.PATH = savedPath;
    }

    // Re-warm on original PATH.
    await expect(own.status("claude-code")).resolves.toEqual({ kind: "ready" });
    expect(await own.preflightFresh?.("claude-code")).toBe(true);
    launchedCommands.length = 0;

    // 3. Replace the cached binary in place with an older version (different size/mtime).
    const origBody = await readFile(origClaude, "utf8");
    versionByCommand.set(origClaude, "2.0.0 (Claude Code)");
    await writeFile(origClaude, `${origBody}# replaced in place with a different byte size\n`);
    await chmod(origClaude, 0o755);
    expect(await own.preflightFresh?.("claude-code")).toBe(false);
    await expect(own.status("claude-code")).resolves.toEqual({
      kind: "too-old",
      found: "2.0.0",
      lowest: expect.any(String),
    });

    // 4. Restore original binary, re-warm, then remove it: preflightFresh/installed/status/run report missing immediately!
    versionByCommand.set(origClaude, "2.1.332 (Claude Code)");
    await writeFile(origClaude, origBody);
    await chmod(origClaude, 0o755);
    await expect(own.status("claude-code")).resolves.toEqual({ kind: "ready" });
    launchedCommands.length = 0;
    await rm(origClaude, { force: true });
    expect(await own.preflightFresh?.("claude-code")).toBe(false);
    await expect(own.installed("claude-code")).resolves.toBe(false);
    await expect(own.status("claude-code")).resolves.toEqual({ kind: "missing" });
    expect(launchedCommands).toEqual([]);
  });
});
