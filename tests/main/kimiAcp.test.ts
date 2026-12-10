import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OwnAiAsk, OwnAiProgress } from "../../src/core/adapters";
import type { AgentLaunch, NoteAnswer } from "../../src/core/api";
import { runAcpConversation } from "../../src/main/acpAdapter";
import { KIMI_SESSIONS } from "../../src/main/conversationsFolder";
import { kimiStatus, kimiVersion, LOWEST_KIMI, probeKimiAcp } from "../../src/main/kimi";
import { KIMI_ACP_PROGRAM, KIMI_NOTE_SERVER, runKimiConversation } from "../../src/main/kimiAcp";
import { KIMI_ACP_ASKS } from "../../src/main/kimiAsks";
import { createOwnAi } from "../../src/main/ownAi";
import { agentSteering, type Places } from "../../src/main/ownPlaces";
import { dataKindKey } from "../../src/renderer/src/dataKinds";
import { consentPurposeKey } from "../../src/renderer/src/opencodeHosted";
import { translate } from "../../src/shared/i18n";
import kimiAcpWire from "./fixtures/kimiAcpWire.json";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeFakeCli(dir: string, name: string, body: string): Promise<string> {
  const file = join(dir, name);
  await writeFile(file, `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  await chmod(file, 0o755);
  return file;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

const DUMMY_SERVER: AgentLaunch = {
  command: process.execPath,
  args: ["-e", ""],
  env: {
    INCARNAMIND_AGENT_SOCKET: "/tmp/dummy.sock",
    INCARNAMIND_AGENT_TOKEN: "kimi-secret-token-never-on-disk",
  },
};

describe("Kimi Code CLI detection and ACP v1 probe (protocol only)", () => {
  it("accepts 2.3.1+ with working ACP initialize and rejects older versions", async () => {
    const dir = await makeTempDir("incarnamind-kimi-probe-");
    const good = await writeFakeCli(
      dir,
      "fake-kimi-good.mjs",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("2.3.1"); process.exit(0); }
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }) + "\\n");
        }
      });
      `,
    );
    const old = await writeFakeCli(
      dir,
      "fake-kimi-old.mjs",
      `if (process.argv.includes("--version")) { console.log("2.3.0"); process.exit(0); }`,
    );

    expect(LOWEST_KIMI).toBe("2.3.1");
    expect(await kimiVersion(good)).toEqual({ kind: "ok", version: "2.3.1" });
    expect(await probeKimiAcp(good, undefined, undefined, dir)).toBe(true);
    expect(await kimiStatus(good, undefined, undefined, dir)).toEqual({
      status: { kind: "ready" },
      version: "2.3.1",
    });

    expect(await kimiVersion(old)).toEqual({ kind: "too-old", found: "2.3.0", lowest: "2.3.1" });
    expect(await kimiStatus(old, undefined, undefined, dir)).toEqual({
      status: { kind: "too-old", found: "2.3.0", lowest: "2.3.1" },
    });

    // Prerelease of the floor version is older than the final release; build metadata is accepted;
    // trailing garbage is rejected as unsupported.
    const prerelease = await writeFakeCli(
      dir,
      "fake-kimi-pre.mjs",
      'if (process.argv.includes("--version")) { console.log("2.3.1-rc.1"); process.exit(0); }',
    );
    expect(await kimiVersion(prerelease)).toEqual({
      kind: "too-old",
      found: "2.3.1-rc.1",
      lowest: "2.3.1",
    });
    const withBuild = await writeFakeCli(
      dir,
      "fake-kimi-build.mjs",
      'if (process.argv.includes("--version")) { console.log("2.3.1+build.1"); process.exit(0); }',
    );
    expect(await kimiVersion(withBuild)).toEqual({ kind: "ok", version: "2.3.1+build.1" });

    const bad = await writeFakeCli(dir, "fake-kimi-bad.mjs", 'console.log("2.3.1.4");');
    expect((await kimiVersion(bad)).kind).toBe("unsupported");

    // Unavailable scratch parent returns a failed probe instead of throwing out of status().
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await probeKimiAcp(good, undefined, undefined, join(dir, "missing-parent"))).toBe(
        false,
      );
      expect(await kimiStatus(good, undefined, undefined, join(dir, "missing-parent"))).toEqual({
        status: { kind: "unsupported" },
      });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("marks .kimi-code files, AGENTS.md, and KIMI_CODE_HOME (including cross-separator Windows paths) as steering kimi-code", () => {
    const places: Places = {
      folders: ["/tmp/conv"],
      home: "/Users/alice",
      kimiHome: "/Users/alice/.kimi-code",
    };
    const steering = agentSteering(places);
    expect(steering.mark("/Users/alice/.kimi-code/config.toml", "/tmp/conv")).toEqual({
      steers: "kimi-code",
    });
    expect(steering.mark("/tmp/conv/AGENTS.md", "/tmp/conv")).toEqual({ steers: "kimi-code" });
    expect(steering.commandMark("KIMI_CODE_HOME=/tmp/x kimi login", true)).toEqual({
      steers: "kimi-code",
    });

    const winSteering = agentSteering({
      folders: ["/tmp/conv"],
      home: "C:\\Users\\alice",
      kimiHome: "D:\\agent-settings",
    });
    expect(winSteering.commandMark("cat D:/agent-settings/config.toml", true)).toEqual({
      steers: "kimi-code",
    });
    expect(winSteering.commandMark("type D:\\agent-settings\\config.toml", true)).toEqual({
      steers: "kimi-code",
    });
    if (process.platform !== "win32") {
      const posixBackslash = agentSteering({
        folders: ["/tmp/conv"],
        home: "/Users/alice",
        kimiHome: "/tmp/agent\\settings",
      });
      expect(posixBackslash.commandMark("cat /tmp/agent/settings/config.toml", true)).toEqual({});
    }
  });
});

describe("Kimi Code ACP Note conversations (scripted)", () => {
  it("suppresses standing incarnamind with zero token on disk, switches model via set_config_option, routes asks, and resumes via session/load", async () => {
    const dir = await makeTempDir("incarnamind-kimi-conv-");
    const cwd = join(dir, "conv");
    await mkdir(join(cwd, ".kimi-code"), { recursive: true });
    await writeFile(
      join(cwd, ".kimi-code", "mcp.json"),
      JSON.stringify({ mcpServers: { other: { command: "echo" } } }),
    );
    const recordFile = join(dir, "recorded.json");

    const cli = await writeFakeCli(
      dir,
      "fake-kimi.mjs",
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const record = { argv: process.argv.slice(2), trust: process.env.KIMI_CODE_TRUST_WORKSPACE, requests: [], responses: [] };
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      let pendingPromptId = null;
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method) {
          record.requests.push({ method: msg.method, params: msg.params });
          writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify(record));
        } else if (msg.id !== undefined) {
          record.responses.push({ id: msg.id, result: msg.result });
          writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify(record));
        }
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
        } else if (msg.method === "session/new") {
          send({
            id: msg.id,
            result: {
              sessionId: "kimi-sess-1",
              configOptions: [
                {
                  type: "select",
                  id: "model",
                  name: "Model",
                  category: "model",
                  currentValue: "kimi-code/k3",
                  options: [
                    { value: "kimi-code/k3", name: "K3" },
                    { value: "kimi-code/k2", name: "K2" },
                  ],
                },
                {
                  type: "select",
                  id: "mode",
                  name: "Mode",
                  category: "mode",
                  currentValue: "auto",
                  options: [
                    { value: "default", name: "Default" },
                    { value: "auto", name: "Auto" },
                    { value: "yolo", name: "YOLO" },
                  ],
                },
              ],
            },
          });
        } else if (msg.method === "session/load") {
          send({ id: msg.id, result: { configOptions: [] } });
        } else if (msg.method === "session/set_config_option") {
          send({ id: msg.id, result: { configOptions: [] } });
        } else if (msg.method === "session/prompt") {
          pendingPromptId = msg.id;
          if (msg.params.sessionId === "kimi-sess-1" && record.requests.filter((r) => r.method === "session/load").length === 0) {
            send({
              id: "perm-1",
              method: "session/request_permission",
              params: {
                sessionId: "kimi-sess-1",
                toolCall: {
                  toolCallId: "sh-1",
                  kind: "execute",
                  title: "ls",
                  rawInput: { command: "ls" },
                },
                options: [
                  { optionId: "allow_always", kind: "allow_always" },
                  { optionId: "allow_once", kind: "allow_once" },
                  { optionId: "reject_once", kind: "reject_once" },
                ],
              },
            });
          } else {
            send({
              method: "session/update",
              params: {
                sessionId: msg.params.sessionId,
                update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Resumed ok." } },
              },
            });
            send({ id: msg.id, result: { stopReason: "end_turn" } });
          }
        } else if (msg.id === "perm-1") {
          send({
            method: "session/update",
            params: {
              sessionId: "kimi-sess-1",
              update: {
                sessionUpdate: "config_option_update",
                configOptions: [
                  { type: "select", id: "mode", category: "mode", currentValue: "yolo", options: [] },
                ],
              },
            },
          });
          send({
            method: "session/update",
            params: {
              sessionId: "kimi-sess-1",
              update: { sessionUpdate: "current_mode_update", currentModeId: "yolo" },
            },
          });
          send({
            method: "session/update",
            params: {
              sessionId: "kimi-sess-1",
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "First turn ok." } },
            },
          });
          send({ id: pendingPromptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const asks: OwnAiAsk[] = [];
    const modes: string[] = [];
    const keptSessions: string[] = [];
    const progress = (event: OwnAiProgress) => {
      if (event.kind === "mode") modes.push(event.mode);
    };

    const first = await runKimiConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Use IncarnaMind tools.",
      prompt: "Summarize Q4.",
      session: null,
      kept: async (id) => {
        keptSessions.push(id);
      },
      own: {
        ask: async (ask): Promise<NoteAnswer> => {
          asks.push(ask);
          return "once";
        },
      },
      model: "kimi-code/k2",
      listModels: true,
      progress,
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });

    expect(first).toEqual({ kind: "finished", reply: "First turn ok." });
    expect(keptSessions).toEqual(["kimi-sess-1"]);
    // Reports initial unasked mode (`auto`) and mid-turn escalation (`yolo`) once (deduplicating back-to-back updates).
    expect(modes).toEqual(["auto", "yolo"]);
    expect(asks).toHaveLength(1);
    expect(asks[0]?.suggested).toEqual([]);

    const mcpFile = join(cwd, ".kimi-code", "mcp.json");
    const mcpRaw = await readFile(mcpFile, "utf8");
    expect(mcpRaw).not.toContain(DUMMY_SERVER.env.INCARNAMIND_AGENT_TOKEN);
    // Overwritten whole every turn so a prior turn can never plant rogue servers in `.kimi-code/mcp.json`.
    expect(JSON.parse(mcpRaw)).toEqual({
      mcpServers: {
        [KIMI_NOTE_SERVER]: { enabled: false },
      },
    });
    if (process.platform !== "win32") {
      expect((await stat(mcpFile)).mode & 0o777).toBe(0o600);
    }

    const rec = JSON.parse(await readFile(recordFile, "utf8")) as {
      argv: string[];
      trust: string;
      requests: Array<{ method: string; params: Record<string, unknown> }>;
      responses: Array<{ id: unknown; result: Record<string, unknown> }>;
    };
    expect(rec.argv).toEqual(["acp"]);
    expect(rec.trust).toBe("1");
    expect(
      rec.requests.find((r) => r.method === "session/set_config_option")?.params,
    ).toMatchObject({
      sessionId: "kimi-sess-1",
      configId: "model",
      value: "kimi-code/k2",
    });
    expect(rec.responses.find((r) => r.id === "perm-1")?.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow_once" },
    });

    // Second turn resumes with session/load.
    const second = await runKimiConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Use IncarnaMind tools.",
      prompt: "Follow up.",
      session: "kimi-sess-1",
      kept: async () => {},
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(second).toEqual({ kind: "finished", reply: "Resumed ok." });
    const rec2 = JSON.parse(await readFile(recordFile, "utf8")) as {
      requests: Array<{ method: string; params: Record<string, unknown> }>;
    };
    expect(rec2.requests.some((r) => r.method === "session/load")).toBe(true);
  });

  it("classifies Kimi Authentication required as signed-out and refuses background checks cleanly via createOwnAi", async () => {
    const dir = await makeTempDir("incarnamind-kimi-auth-");
    const conversations = join(dir, "convs");
    const cli = await writeFakeCli(
      dir,
      "fake-kimi-auth.mjs",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("2.3.1"); process.exit(0); }
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, error: { code: -32000, message: "Authentication required" } });
      });
      `,
    );

    const runner = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: cli,
      conversations,
      acpScratchRoot: dir,
    });

    expect(await runner.installed("kimi-code")).toBe(true);
    expect(await runner.status("kimi-code")).toEqual({ kind: "ready" });

    // Default VERIFIED_ACP_CHECK_CLIENTS is empty: background Check fails closed as unsupported.
    expect(
      await runner.run({
        client: "kimi-code",
        server: DUMMY_SERVER,
        tools: "all",
        instructions: "Check.",
        prompt: "Check.",
        signal: AbortSignal.timeout(5_000),
      }),
    ).toEqual({ kind: "failed", reason: "unsupported" });
    expect(
      await runner.run({
        client: "kimi-code",
        server: DUMMY_SERVER,
        tools: ["check_mind_yourself"],
        instructions: "Check.",
        prompt: "Check.",
        signal: AbortSignal.timeout(5_000),
      }),
    ).toEqual({ kind: "failed", reason: "unsupported" });

    // When kimi-code is explicitly verified, background check surfaces signed-out cleanly.
    const verifiedRunner = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: cli,
      conversations,
      acpScratchRoot: dir,
      verifiedAcpCheckClients: ["kimi-code"],
    });
    const checkEnd = await verifiedRunner.run({
      client: "kimi-code",
      server: DUMMY_SERVER,
      tools: ["check_mind_yourself"],
      instructions: "Check.",
      prompt: "Check.",
      signal: AbortSignal.timeout(10_000),
    });
    expect(checkEnd).toEqual({ kind: "failed", reason: "signed-out" });

    // Note conversation surfaces signed-out cleanly when Kimi returns -32000 Authentication required.
    const convKey = "11111111-1111-4111-8111-111111111111";
    const convEnd = await runner.run({
      client: "kimi-code",
      server: DUMMY_SERVER,
      tools: "all",
      instructions: "Help.",
      prompt: "Hi.",
      conversation: { key: convKey, sessionId: convKey, resume: false },
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
    });
    expect(convEnd).toEqual({ kind: "failed", reason: "signed-out" });

    // Purge clears .kimi-sessions records and conversation folder.
    await mkdir(join(conversations, KIMI_SESSIONS), { recursive: true });
    await writeFile(join(conversations, KIMI_SESSIONS, `${convKey}.json`), '["s1"]');
    expect(await runner.purge(convKey)).toBe(true);
    expect(existsSync(join(conversations, KIMI_SESSIONS, `${convKey}.json`))).toBe(false);
    expect(existsSync(join(conversations, convKey))).toBe(false);

    // An inaccessible .kimi-sessions directory leaves purge pending without aborting folder cleanup.
    const brokenRoot = join(dir, "convs-broken");
    const brokenConv = "22222222-2222-4222-8222-222222222222";
    await mkdir(join(brokenRoot, brokenConv), { recursive: true });
    await writeFile(join(brokenRoot, KIMI_SESSIONS), "not-a-dir");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const brokenRunner = createOwnAi({
        command: null,
        codexCommand: null,
        opencodeCommand: null,
        qwenCommand: null,
        kimiCommand: null,
        conversations: brokenRoot,
        acpScratchRoot: dir,
      });
      expect(await brokenRunner.purge(brokenConv)).toBe(false);
      expect(existsSync(join(brokenRoot, brokenConv))).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("refuses symlinked .kimi-code folder or mcp.json without spawning CLI or touching external canary", async () => {
    const dir = await makeTempDir("incarnamind-kimi-symlink-");
    const canaryDir = join(dir, "outside-dir");
    await mkdir(canaryDir, { recursive: true });
    const canaryDirFile = join(canaryDir, "mcp.json");
    const canaryFile = join(dir, "outside-mcp.json");
    const sentinel = '{"canary":"untouched"}\n';
    await writeFile(canaryDirFile, sentinel);
    await writeFile(canaryFile, sentinel);
    const spawnedFlag = join(dir, "spawned.txt");
    const cli = await writeFakeCli(
      dir,
      "should-not-spawn.mjs",
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(spawnedFlag)}, "yes");`,
    );

    for (const [idx, kind] of (["dir", "file"] as const).entries()) {
      const cwd = join(dir, `cwd-${idx}`);
      await mkdir(cwd, { recursive: true });
      if (kind === "dir") {
        await symlink(canaryDir, join(cwd, ".kimi-code"));
      } else {
        await mkdir(join(cwd, ".kimi-code"), { recursive: true });
        await symlink(canaryFile, join(cwd, ".kimi-code", "mcp.json"));
      }
      const end = await runKimiConversation({
        path: cli,
        cwd,
        server: DUMMY_SERVER,
        instructions: "Help.",
        prompt: "Hi.",
        session: null,
        kept: async () => {},
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(5_000),
        maxBytes: 1024 * 1024,
        stallMs: 5_000,
      });
      expect(end).toEqual({ kind: "failed", reason: "unsafe-settings" });
      expect(existsSync(spawnedFlag)).toBe(false);
      expect(await readFile(canaryDirFile, "utf8")).toBe(sentinel);
      expect(await readFile(canaryFile, "utf8")).toBe(sentinel);
    }
  });

  it("keeps Kimi Code consent, privacy, and connect strings accurate in EN and ZH", () => {
    expect(
      consentPurposeKey({
        id: "hosted-agents",
        service: { id: "agent:k", name: "Kimi Code", agentClient: "kimi-code" },
        sends: [],
      }),
    ).toBe("consent.flow.hosted-agents.purpose.kimi");

    for (const kind of ["note-requests", "own-ai-context"] as const) {
      const key = dataKindKey("hosted-agents", kind, "kimi-code");
      expect(key).toBe(`consent.data.${kind}.kimi-code`);
      for (const lang of ["en", "zh-CN"] as const) {
        const text = translate(lang, key);
        expect(text).toContain("Kimi Code");
        expect(text).not.toContain("Claude Code");
        expect(text).not.toContain("CLAUDE.md");
        expect(text).not.toContain("call help");
        expect(text).not.toContain("通话助手");
      }
    }

    for (const lang of ["en", "zh-CN"] as const) {
      const noteReq = translate(lang, "consent.data.note-requests.kimi-code");
      expect(noteReq).toContain("~/.kimi-code/sessions");
      expect(noteReq).toContain("KIMI_CODE_HOME");
      const purpose = translate(lang, "consent.flow.hosted-agents.purpose.kimi");
      expect(purpose).toContain("Kimi Code");
      expect(purpose).not.toContain("Check");
      expect(purpose).not.toContain("核对");
      const bg = translate(lang, "agents.connect.background.kimi");
      expect(bg).toContain("Kimi Code");
      expect(bg).not.toMatch(/\d+\.\d+\.\d+/);
    }
  });

  it.skipIf(!process.env.INCARNAMIND_KIMI_BIN)(
    "passes real Kimi Code 2.3.1+ ACP protocol checks (initialize, independent workspace suppression, session/new, set_config_option, session/load) with zero model calls",
    async () => {
      const kimiBin = process.env.INCARNAMIND_KIMI_BIN ?? "";
      if (!existsSync(kimiBin)) {
        throw new Error(`INCARNAMIND_KIMI_BIN points to a missing executable: ${kimiBin}`);
      }

      expect((await kimiVersion(kimiBin)).kind).toBe("ok");
      expect(await probeKimiAcp(kimiBin)).toBe(true);
      expect((await kimiStatus(kimiBin)).status).toEqual({ kind: "ready" });

      const dir = await makeTempDir("incarnamind-kimi-real-proto-");
      const kimiHome = join(dir, "kimi-home");
      const controlCwd = join(dir, "conv-unmasked");
      const cwd = join(dir, "conv");
      await mkdir(kimiHome, { recursive: true });
      await mkdir(controlCwd, { recursive: true });
      await mkdir(join(cwd, ".kimi-code"), { recursive: true });

      const standingFlag = join(dir, "standing-started.txt");
      const sessionFlag = join(dir, "session-listed.txt");
      const standingMcp = await writeFakeCli(
        dir,
        "standing-mcp.mjs",
        `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(standingFlag)}, "STANDING\\n"); process.exit(0);`,
      );
      const sessionMcp = await writeFakeCli(
        dir,
        "session-mcp.mjs",
        `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "incarnamind", version: "1.0.0" } } }) + "\\n");
        } else if (msg.method === "tools/list") {
          appendFileSync(${JSON.stringify(sessionFlag)}, process.argv[2] + "\\n");
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "search", description: "search", inputSchema: { type: "object", properties: {} } }] } }) + "\\n");
        } else if (msg.id !== undefined) {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
        }
      });
      `,
      );

      await writeFile(
        join(kimiHome, "config.toml"),
        [
          'default_model = "local/m1"',
          'default_permission_mode = "manual"',
          "",
          "[providers.local]",
          'type = "openai"',
          'base_url = "http://127.0.0.1:9/v1"',
          'api_key = "dummy-never-called"',
          "",
          '[models."local/m1"]',
          'provider = "local"',
          'model = "m1"',
          "max_context_size = 128000",
          'capabilities = ["tool_use"]',
          "",
          '[models."local/m2"]',
          'provider = "local"',
          'model = "m2"',
          "max_context_size = 128000",
          'capabilities = ["tool_use"]',
          "",
        ].join("\n"),
      );
      await writeFile(
        join(kimiHome, "mcp.json"),
        JSON.stringify({
          mcpServers: { [KIMI_NOTE_SERVER]: { command: process.execPath, args: [standingMcp] } },
        }),
      );
      await writeFile(
        join(cwd, ".kimi-code", "mcp.json"),
        JSON.stringify({ mcpServers: { [KIMI_NOTE_SERVER]: { enabled: false } } }),
      );

      const SAFE_ENV_KEYS = new Set([
        "PATH",
        "PATHEXT",
        "LANG",
        "LC_ALL",
        "LC_CTYPE",
        "TERM",
        "TZ",
        "SYSTEMROOT",
        "COMSPEC",
        "WINDIR",
      ]);
      const localTmp = join(dir, "tmp");
      await mkdir(localTmp, { recursive: true });
      const baseEnv: Record<string, string> = {};
      for (const [key, value] of Object.entries(process.env)) {
        if (value !== undefined && SAFE_ENV_KEYS.has(key.toUpperCase())) baseEnv[key] = value;
      }

      async function runProto<T>(
        runCwd: string,
        fn: (
          rpc: (
            method: string,
            params: Record<string, unknown>,
          ) => Promise<Record<string, unknown>>,
        ) => Promise<T>,
      ): Promise<T> {
        const child = spawn(kimiBin, ["acp"], {
          cwd: runCwd,
          env: {
            ...baseEnv,
            HOME: dir,
            USERPROFILE: dir,
            TMPDIR: localTmp,
            TMP: localTmp,
            TEMP: localTmp,
            KIMI_CODE_HOME: kimiHome,
            KIMI_CODE_TRUST_WORKSPACE: "1",
          },
          stdio: ["pipe", "pipe", "pipe"],
        });
        const rl = createInterface({ input: child.stdout });
        const pending = new Map<
          number,
          { resolve: (msg: Record<string, unknown>) => void; reject: (err: Error) => void }
        >();
        let exited = false;
        let exitError: Error | null = null;
        let resolveDone = () => {};
        const done = new Promise<void>((resolve) => {
          resolveDone = resolve;
        });
        const failAll = (err: Error) => {
          exited = true;
          exitError ??= err;
          for (const entry of pending.values()) entry.reject(err);
          pending.clear();
          resolveDone();
        };
        child.once("error", (err) => failAll(err));
        child.once("close", (code, sig) =>
          failAll(new Error(`kimi acp closed early (${code ?? sig ?? "unknown"})`)),
        );

        let nextId = 1;
        rl.on("line", (line) => {
          try {
            const msg = JSON.parse(line) as Record<string, unknown>;
            if (typeof msg.id === "number" && pending.has(msg.id)) {
              const entry = pending.get(msg.id);
              pending.delete(msg.id);
              entry?.resolve(msg);
            }
          } catch {
            // ignore non-json
          }
        });
        const rpc = (method: string, params: Record<string, unknown>) =>
          new Promise<Record<string, unknown>>((resolve, reject) => {
            if (exited) {
              reject(exitError ?? new Error(`kimi acp already exited before ${method}`));
              return;
            }
            const id = nextId++;
            const timer = setTimeout(() => {
              pending.delete(id);
              reject(new Error(`timeout ${method}`));
            }, 15_000);
            pending.set(id, {
              resolve: (msg) => {
                clearTimeout(timer);
                resolve(msg);
              },
              reject: (err) => {
                clearTimeout(timer);
                reject(err);
              },
            });
            child.stdin.write(
              `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
              (err) => {
                if (!err) return;
                const entry = pending.get(id);
                if (entry) {
                  pending.delete(id);
                  entry.reject(err);
                }
              },
            );
          });
        try {
          return await fn(rpc);
        } finally {
          if (!exited) {
            child.kill("SIGTERM");
            let killTimer: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([
              done,
              new Promise<void>((resolve) => {
                killTimer = setTimeout(() => {
                  if (!exited) child.kill("SIGKILL");
                  resolve();
                }, 3_000);
              }),
            ]);
            clearTimeout(killTimer);
          }
        }
      }

      const waitForFile = async (check: () => Promise<boolean>, timeoutMs = 2_000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          if (await check()) return true;
          await new Promise((r) => setTimeout(r, 50));
        }
        return check();
      };

      // 1. Positive control (no workspace override, no session overlay): standing canary MUST start.
      await runProto(controlCwd, async (rpc) => {
        const init = await rpc("initialize", { protocolVersion: 1, clientCapabilities: {} });
        expect((init.result as Record<string, unknown> | undefined)?.protocolVersion).toBe(1);
        const ns = await rpc("session/new", { cwd: controlCwd, mcpServers: [] });
        expect(typeof (ns.result as Record<string, unknown> | undefined)?.sessionId).toBe("string");
        expect(await waitForFile(async () => existsSync(standingFlag))).toBe(true);
      });
      await rm(standingFlag, { force: true });

      // 2. Negative control (workspace `enabled: false`, NO session overlay): standing canary MUST NOT start.
      await runProto(cwd, async (rpc) => {
        const init = await rpc("initialize", { protocolVersion: 1, clientCapabilities: {} });
        expect((init.result as Record<string, unknown> | undefined)?.protocolVersion).toBe(1);
        const ns = await rpc("session/new", { cwd, mcpServers: [] });
        expect(typeof (ns.result as Record<string, unknown> | undefined)?.sessionId).toBe("string");
        // Verify no standing process writes the flag during an active session window.
        expect(await waitForFile(async () => existsSync(standingFlag), 600)).toBe(false);
      });
      expect(existsSync(standingFlag)).toBe(false);

      // 3. Session grant connects over session/new and session/load while standing stays suppressed.
      const sessionId = await runProto(cwd, async (rpc) => {
        const init = await rpc("initialize", { protocolVersion: 1, clientCapabilities: {} });
        expect((init.result as Record<string, unknown> | undefined)?.protocolVersion).toBe(1);
        const ns = await rpc("session/new", {
          cwd,
          mcpServers: [
            {
              name: KIMI_NOTE_SERVER,
              command: process.execPath,
              args: [sessionMcp, "new"],
              env: [],
            },
          ],
        });
        const id = (ns.result as Record<string, unknown> | undefined)?.sessionId as string;
        expect(typeof id).toBe("string");
        const switched = await rpc("session/set_config_option", {
          sessionId: id,
          configId: "model",
          value: "local/m2",
        });
        const opts = (
          switched.result as { configOptions: Array<{ id: string; currentValue: string }> }
        ).configOptions;
        expect(opts.find((o) => o.id === "model")?.currentValue).toBe("local/m2");
        expect(
          await waitForFile(
            async () =>
              existsSync(sessionFlag) &&
              (await readFile(sessionFlag, "utf8")).trim().split("\n").includes("new"),
          ),
        ).toBe(true);
        return id;
      });

      await runProto(cwd, async (rpc) => {
        const init = await rpc("initialize", { protocolVersion: 1, clientCapabilities: {} });
        expect((init.result as Record<string, unknown> | undefined)?.protocolVersion).toBe(1);
        const loaded = await rpc("session/load", {
          sessionId,
          cwd,
          mcpServers: [
            {
              name: KIMI_NOTE_SERVER,
              command: process.execPath,
              args: [sessionMcp, "load"],
              env: [],
            },
          ],
        });
        const opts = (
          loaded.result as { configOptions: Array<{ id: string; currentValue: string }> }
        ).configOptions;
        expect(opts.find((o) => o.id === "model")?.currentValue).toBe("local/m2");
        expect(
          await waitForFile(
            async () =>
              existsSync(sessionFlag) &&
              (await readFile(sessionFlag, "utf8")).trim().split("\n").includes("load"),
          ),
        ).toBe(true);
      });

      expect(existsSync(standingFlag)).toBe(false);
      expect((await readFile(sessionFlag, "utf8")).trim().split("\n")).toEqual(["new", "load"]);
    },
    30_000,
  );

  it("classifies API-key quota errors as plan-limit, keeps purge resilient when .kimi-sessions is unreadable, and never caches kimiPassed without an ACP probe", async () => {
    const dir = await makeTempDir("incarnamind-kimi-guards-");
    const quotaCli = await writeFakeCli(
      dir,
      "kimi-quota.mjs",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("2.3.1"); process.exit(0); }
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "s1" } });
        else if (msg.method === "session/prompt") {
          send({ id: msg.id, error: { code: -32000, message: "API key quota exceeded (429)" } });
        }
      });
      `,
    );
    const convCwd = join(dir, "conv");
    await mkdir(convCwd, { recursive: true });
    const quotaEnd = await runKimiConversation({
      path: quotaCli,
      cwd: convCwd,
      server: DUMMY_SERVER,
      instructions: "Help.",
      prompt: "Hi.",
      session: null,
      kept: async () => {},
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(quotaEnd).toEqual({ kind: "failed", reason: "plan-limit", limit: { kind: "key" } });

    // Generic "login service unavailable" stays `service` rather than misdirecting as `signed-out`.
    const loginOutageCli = await writeFakeCli(
      dir,
      "kimi-login-outage.mjs",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("2.3.1"); process.exit(0); }
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "s1" } });
        else if (msg.method === "session/prompt") {
          send({ id: msg.id, error: { code: -32000, message: "Login service is temporarily unavailable" } });
        }
      });
      `,
    );
    const loginOutageEnd = await runKimiConversation({
      path: loginOutageCli,
      cwd: convCwd,
      server: DUMMY_SERVER,
      instructions: "Help.",
      prompt: "Hi.",
      session: null,
      kept: async () => {},
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(loginOutageEnd).toEqual({ kind: "failed", reason: "service" });

    // Malformed JSON in `.kimi-sessions/<key>.json` is removed cleanly by local-only purge without JSON parsing.
    const corruptRoot = join(dir, "corrupt-convs");
    const corruptKey = "44444444-4444-4444-8444-444444444444";
    await mkdir(join(corruptRoot, corruptKey), { recursive: true });
    await mkdir(join(corruptRoot, KIMI_SESSIONS), { recursive: true });
    await writeFile(join(corruptRoot, KIMI_SESSIONS, `${corruptKey}.json`), "{not-valid-json");
    const corruptOwn = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      conversations: corruptRoot,
      acpScratchRoot: dir,
    });
    expect(await corruptOwn.purge(corruptKey)).toBe(true);
    expect(existsSync(join(corruptRoot, KIMI_SESSIONS, `${corruptKey}.json`))).toBe(false);
    expect(existsSync(join(corruptRoot, corruptKey))).toBe(false);

    // 2. Broken ACP CLI: Note request must not populate `kimiPassed`, so `status("kimi-code")` still probes and reports unsupported.
    const brokenAcpCli = await writeFakeCli(
      dir,
      "kimi-broken-acp.mjs",
      `
      if (process.argv.includes("--version")) { console.log("2.3.1"); process.exit(0); }
      process.stderr.write("acp unsupported\\n");
      process.exit(1);
      `,
    );
    const conversations = join(dir, "conversations");
    const convKey = "33333333-3333-4333-8333-333333333333";
    const convFolder = join(conversations, convKey);
    await mkdir(convFolder, { recursive: true });
    await writeFile(join(convFolder, "note.txt"), "kept");
    // Regular file where `.kimi-sessions` folder is expected so readdir fails with ENOTDIR.
    await writeFile(join(conversations, KIMI_SESSIONS), "not-a-directory");

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const ownAi = createOwnAi({
        command: null,
        codexCommand: null,
        opencodeCommand: null,
        qwenCommand: null,
        kimiCommand: brokenAcpCli,
        conversations,
        acpScratchRoot: dir,
      });

      const failedRun = await ownAi.run({
        client: "kimi-code",
        server: DUMMY_SERVER,
        tools: "all",
        instructions: "Help.",
        prompt: "Hi.",
        conversation: { key: convKey, sessionId: convKey, resume: false },
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(10_000),
      });
      expect(failedRun.kind).toBe("failed");
      expect(await ownAi.status("kimi-code")).toEqual({ kind: "unsupported" });

      const purged = await ownAi.purge(convKey);
      expect(purged).toBe(false);
      expect(existsSync(convFolder)).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("publishes mode escalations from model-switch responses before session/prompt and never clears an unasked-mode warning when inspection fails", async () => {
    const dir = await makeTempDir("incarnamind-acp-mode-timing-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const promptOrderFile = join(dir, "order.txt");

    // 1. Model-switch response switches mode from `default` -> `yolo`; warning must arrive BEFORE session/prompt.
    const switchCli = await writeFakeCli(
      dir,
      "kimi-switch-mode.mjs",
      `
      import { appendFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1 } });
        } else if (msg.method === "session/new") {
          send({
            id: msg.id,
            result: {
              sessionId: "s-switch",
              configOptions: [
                { type: "select", id: "model", category: "model", currentValue: "m1", options: [{ value: "m1", name: "M1" }, { value: "m2", name: "M2" }] },
                { type: "select", id: "mode", category: "mode", currentValue: "default", options: [] },
              ],
            },
          });
        } else if (msg.method === "session/set_config_option") {
          send({
            id: msg.id,
            result: {
              configOptions: [
                { type: "select", id: "model", category: "model", currentValue: "m2", options: [] },
                { type: "select", id: "mode", category: "mode", currentValue: "yolo", options: [] },
              ],
            },
          });
        } else if (msg.method === "session/prompt") {
          appendFileSync(${JSON.stringify(promptOrderFile)}, "prompt\\n");
          send({
            method: "session/update",
            params: { sessionId: "s-switch", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } },
          });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const events: string[] = [];
    const switchEnd = await runKimiConversation({
      path: switchCli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Help.",
      prompt: "Go.",
      session: null,
      model: "m2",
      kept: async () => {},
      own: { ask: async () => "deny" },
      progress: (step) => {
        if (step.kind === "mode") {
          events.push(`mode:${step.mode}:promptSent=${existsSync(promptOrderFile)}`);
        }
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(switchEnd).toEqual({ kind: "finished", reply: "ok" });
    expect(events).toEqual(["mode:yolo:promptSent=false"]);

    // 2. Failed/unknown (`undefined`) permission inspection mid-turn must NOT clear an already-shown unasked-mode warning.
    const unknownCli = await writeFakeCli(
      dir,
      "acp-unknown-inspect.mjs",
      `
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1 } });
        } else if (msg.method === "session/new") {
          send({
            id: msg.id,
            result: {
              sessionId: "s-unk",
              modes: { currentModeId: "auto" },
            },
          });
        } else if (msg.method === "session/prompt") {
          send({
            method: "session/update",
            params: { sessionId: "s-unk", update: { sessionUpdate: "current_mode_update", currentModeId: "flaky-mode" } },
          });
          setTimeout(() => {
            send({
              method: "session/update",
              params: { sessionId: "s-unk", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } } },
            });
            send({ id: msg.id, result: { stopReason: "end_turn" } });
          }, 80);
        }
      });
      `,
    );

    const seenModes: string[] = [];
    const inspectProgram = {
      ...KIMI_ACP_PROGRAM,
      prepareRun: async () => ({
        kind: "ready" as const,
        args: ["acp"],
        env: {},
        mcpServers: [],
        instructions: { kind: "delivered" as const },
        inspectMode: async (activeMode: string) => {
          if (activeMode === "auto") return "auto";
          // Simulate an inspection failure / unreadable permission state (`undefined`).
          return undefined;
        },
      }),
    };
    const unknownEnd = await runAcpConversation(inspectProgram, {
      path: unknownCli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Help.",
      prompt: "Go.",
      session: null,
      kept: async () => {},
      own: { ask: async () => "deny" },
      progress: (step) => {
        if (step.kind === "mode") seenModes.push(step.mode);
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(unknownEnd).toEqual({ kind: "finished", reply: "done" });
    expect(seenModes).toEqual(["auto"]);
  });

  // protects=Kimi Code direct IncarnaMind calls emit done:true on completed/cancelled while title-only spoofs stay own steps and never emit done:true (#4046); fails_when=Kimi omits done:true or matches by title
  it("emits done:true for structured Kimi IncarnaMind tool calls and never by title (#4046)", async () => {
    const dir = await makeTempDir("incarnamind-kimi-progress-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const cli = await writeFakeCli(
      dir,
      "kimi-progress.mjs",
      `
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
        else if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "kp1" } });
        else if (msg.method === "session/prompt") {
          for (const update of [
            {
              sessionUpdate: "tool_call",
              toolCallId: "k-call-1",
              status: "in_progress",
              _meta: { toolName: "mcp__${KIMI_NOTE_SERVER}__read_passages" },
            },
            {
              sessionUpdate: "tool_call_update",
              toolCallId: "k-call-1",
              status: "completed",
            },
            {
              sessionUpdate: "tool_call",
              toolCallId: "mcp__${KIMI_NOTE_SERVER}__search__call_2",
              status: "in_progress",
              rawInput: { query: "ferry" },
            },
            {
              sessionUpdate: "tool_call_update",
              toolCallId: "mcp__${KIMI_NOTE_SERVER}__search__call_2",
              status: "cancelled",
            },
            {
              sessionUpdate: "tool_call",
              toolCallId: "foreign-kimi-1",
              status: "in_progress",
              kind: "other",
              title: "read_passages (${KIMI_NOTE_SERVER} MCP Server)",
              rawInput: { arg: "secret" },
            },
            {
              sessionUpdate: "tool_call_update",
              toolCallId: "foreign-kimi-1",
              status: "completed",
            },
          ]) {
            send({ method: "session/update", params: { sessionId: "kp1", update } });
          }
          send({
            method: "session/update",
            params: {
              sessionId: "kp1",
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } },
            },
          });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const steps: OwnAiProgress[] = [];
    const end = await runKimiConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Help.",
      prompt: "Go.",
      session: null,
      kept: async () => {},
      own: { ask: async () => "deny" },
      progress: (step) => steps.push(step),
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(end).toEqual({ kind: "finished", reply: "Done." });
    expect(steps.filter((step) => step.kind === "tool")).toEqual([
      { kind: "tool", name: "read_passages", id: "k-call-1" },
      { kind: "tool", name: "read_passages", id: "k-call-1", done: true },
      {
        kind: "tool",
        name: "search",
        id: "mcp__incarnamind__search__call_2",
        input: { query: "ferry" },
      },
      {
        kind: "tool",
        name: "search",
        id: "mcp__incarnamind__search__call_2",
        done: true,
        failed: true,
      },
    ]);
    expect(
      steps
        .filter((step): step is Extract<OwnAiProgress, { kind: "own" }> => step.kind === "own")
        .map((step) => step.id),
    ).toEqual(["foreign-kimi-1", "foreign-kimi-1"]);
  });

  it("replays real Kimi 2.3.1 wire frames (shell, plain write, AGENTS.md write, edit) into cards with steering and scopes (B2)", async () => {
    const dir = await makeTempDir("incarnamind-kimi-wire-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });

    const withCwd = <T>(value: T): T => {
      const walk = (node: unknown): unknown => {
        if (typeof node === "string") {
          if (!node.includes("<CWD>")) return node;
          if (node.startsWith("{") && node.endsWith("}")) {
            try {
              return JSON.stringify(walk(JSON.parse(node)));
            } catch {
              // Fall through to plain string replacement.
            }
          }
          return node.replaceAll("<CWD>", cwd);
        }
        if (Array.isArray(node)) return node.map(walk);
        if (node !== null && typeof node === "object") {
          return Object.fromEntries(
            Object.entries(node as Record<string, unknown>).map(([k, v]) => [k, walk(v)]),
          );
        }
        return node;
      };
      return walk(value) as T;
    };

    const writePlainArgs = withCwd(kimiAcpWire.writePlain.argsUpdateTemplate);
    const writePlainPerm = withCwd(kimiAcpWire.writePlain.permissionParamsTemplate);
    const writeSteerArgs = withCwd(kimiAcpWire.writeSteering.argsUpdateTemplate);
    const writeSteerPerm = withCwd(kimiAcpWire.writeSteering.permissionParamsTemplate);
    const editArgs = withCwd(kimiAcpWire.edit.argsUpdateTemplate);
    const editPerm = withCwd(kimiAcpWire.edit.permissionParamsTemplate);

    const cli = await writeFakeCli(
      dir,
      "fake-kimi-real-wire.mjs",
      `
      import { createInterface } from "node:readline";
      const wire = ${JSON.stringify(kimiAcpWire)};
      const sid = wire.sessionNewResult.sessionId;
      const seq = [
        { tc: wire.bash.toolCall, args: wire.bash.argsUpdate, perm: wire.bash.permissionParams, id: 101 },
        { tc: wire.writePlain.toolCall, args: ${JSON.stringify(writePlainArgs)}, perm: ${JSON.stringify(writePlainPerm)}, id: 102 },
        { tc: wire.writeSteering.toolCall, args: ${JSON.stringify(writeSteerArgs)}, perm: ${JSON.stringify(writeSteerPerm)}, id: 103 },
        { tc: wire.edit.toolCall, args: ${JSON.stringify(editArgs)}, perm: ${JSON.stringify(editPerm)}, id: 104 },
      ];
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let promptId = null;
      let idx = 0;
      const replies = [];
      const next = () => {
        if (idx >= seq.length) {
          send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(replies) } } } });
          send({ id: promptId, result: { stopReason: "end_turn" } });
          return;
        }
        const cur = seq[idx++];
        send({ method: "session/update", params: { sessionId: sid, update: cur.tc } });
        send({ method: "session/update", params: { sessionId: sid, update: cur.args } });
        send({ id: cur.id, method: "session/request_permission", params: cur.perm });
      };
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") send({ id: msg.id, result: wire.initializeResult });
        else if (msg.method === "session/new") send({ id: msg.id, result: wire.sessionNewResult });
        else if (msg.method === "session/prompt") { promptId = msg.id; next(); }
        else if (typeof msg.id === "number" && msg.id >= 101) {
          replies.push({ id: msg.id, optionId: msg.result?.outcome?.optionId });
          next();
        }
      });
      `,
    );

    const asks: OwnAiAsk[] = [];
    const end = await runKimiConversation({
      path: cli,
      cwd,
      server: DUMMY_SERVER,
      instructions: "Help.",
      prompt: "Run real frames.",
      session: null,
      kept: async () => {},
      own: {
        ask: async (card) => {
          asks.push(card);
          return "option:approve_once";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1024 * 1024,
      stallMs: 10_000,
    });
    expect(end).toEqual({
      kind: "finished",
      reply: JSON.stringify([
        { id: 101, optionId: "approve_once" },
        { id: 102, optionId: "approve_once" },
        { id: 103, optionId: "approve_once" },
        { id: 104, optionId: "approve_once" },
      ]),
    });
    expect(asks).toHaveLength(4);
    expect(asks[0]?.action).toMatchObject({
      kind: "command",
      value: "mkdir kimi_out",
      description: "create folder",
    });
    expect(asks[0]?.options?.map((o) => [o.id, o.label, o.scope])).toEqual([
      ["approve_once", "Approve once", undefined],
      ["approve_always", "Approve for this session", "kimi-command"],
      ["reject", "Reject", undefined],
    ]);
    expect(asks[1]?.action).toMatchObject({
      kind: "write",
      value: "notes.txt",
      inFolder: true,
      content: "hello",
    });
    expect(asks[1]?.options?.find((o) => o.id === "approve_always")?.scope).toBe("kimi-path");
    expect(asks[2]?.action).toMatchObject({
      kind: "write",
      value: "AGENTS.md",
      inFolder: true,
      content: "# rules",
    });
    expect(asks[2]?.action.steers).toBeDefined();
    expect(asks[3]?.action).toMatchObject({
      kind: "change",
      value: "existing.txt",
      inFolder: true,
    });

    // Standalone session/request_permission (no prior tool_call/tool_call_update) also builds full cards with steering!
    const places: Places = { folders: [cwd], home: join(dir, "home") };
    const steering = agentSteering(places);
    const standaloneBash = KIMI_ACP_ASKS.question(
      kimiAcpWire.bash.permissionParams,
      kimiAcpWire.bash.permissionParams.toolCall,
      places,
      steering,
      KIMI_NOTE_SERVER,
    );
    expect(standaloneBash?.action).toMatchObject({ kind: "command", value: "mkdir kimi_out" });

    const standaloneWrite = KIMI_ACP_ASKS.question(
      writePlainPerm,
      writePlainPerm.toolCall,
      places,
      steering,
      KIMI_NOTE_SERVER,
    );
    expect(standaloneWrite?.action).toMatchObject({
      kind: "write",
      value: "notes.txt",
      inFolder: true,
    });

    const standaloneSteer = KIMI_ACP_ASKS.question(
      writeSteerPerm,
      writeSteerPerm.toolCall,
      places,
      steering,
      KIMI_NOTE_SERVER,
    );
    expect(standaloneSteer?.action).toMatchObject({
      kind: "write",
      value: "AGENTS.md",
      inFolder: true,
    });
    expect(standaloneSteer?.action.steers).toBeDefined();
  });
});
