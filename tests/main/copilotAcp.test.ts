import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OwnAiAsk, OwnAiProgress } from "../../src/core/adapters";
import {
  asksOutsideNote,
  clientDefinition,
  isCommandInstalled,
  isSealedCheckClient,
} from "../../src/core/agents/clients";
import type { AgentLaunch, NoteAnswer } from "../../src/core/api";
import { COPILOT_CLI_SESSIONS } from "../../src/main/conversationsFolder";
import {
  COPILOT_CLI_ACP_PROGRAM,
  COPILOT_CLI_NOTE_SERVER,
  classifyCopilotCliError,
  runCopilotCliConversation,
} from "../../src/main/copilotAcp";
import {
  copilotCliStatus,
  copilotCliVersion,
  findCopilotCli,
  LOWEST_COPILOT_CLI,
  parseCopilotCliVersion,
  probeCopilotCliAcp,
} from "../../src/main/copilotCli";
import { createOwnAi } from "../../src/main/ownAi";
import { agentSteering, type Places } from "../../src/main/ownPlaces";
import { failureProblemText } from "../../src/renderer/src/components/noteAsk/noteAskProblemText";
import { dataKindKey } from "../../src/renderer/src/dataKinds";
import { consentPurposeKey } from "../../src/renderer/src/opencodeHosted";
import { NOTE_SESSION_SERVER } from "../../src/shared/agentSocket";
import { translate } from "../../src/shared/i18n";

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
    INCARNAMIND_AGENT_TOKEN: "copilot-cli-secret-token-never-on-disk",
  },
};

describe("GitHub Copilot CLI detection, version floor, and ACP v1 probe", () => {
  it("detects copilot only, never VS Code's code or code-insiders launcher", async () => {
    const def = clientDefinition("copilot-cli");
    expect(def).not.toBeNull();
    expect(def?.noteConversation).toBe(true);
    expect(isSealedCheckClient("copilot-cli")).toBe(false);
    expect(asksOutsideNote("copilot-cli")).toBe(false);
    expect(asksOutsideNote("vscode")).toBe(true);
    expect(def?.commands).toEqual(["copilot"]);

    const places = {
      home: "/home/user",
      platform: "darwin" as const,
      commandFolders: ["/usr/local/bin"],
    };
    const lookWith = (runnable: readonly string[]) => ({
      runnable: async (path: string) => runnable.includes(path),
    });

    if (!def) return;
    expect(await isCommandInstalled(def, places, lookWith(["/usr/local/bin/code"]))).toBe(false);
    expect(await isCommandInstalled(def, places, lookWith(["/usr/local/bin/code-insiders"]))).toBe(
      false,
    );
    expect(await isCommandInstalled(def, places, lookWith(["/usr/local/bin/copilot"]))).toBe(true);
    expect(await isCommandInstalled(def, places, lookWith(["/home/user/.local/bin/copilot"]))).toBe(
      true,
    );
  });

  it("parses 'GitHub Copilot CLI 1.0.121.' output, enforces floor 1.0.121, and probes --acp --stdio", async () => {
    expect(LOWEST_COPILOT_CLI).toBe("1.0.121");
    expect(
      parseCopilotCliVersion(
        "GitHub Copilot CLI 1.0.121.\nRun 'copilot update' to check for updates.\n",
      ),
    ).toEqual({ core: "1.0.121", version: "1.0.121", prerelease: false });

    const dir = await makeTempDir("incarnamind-copilot-probe-");
    const good = await writeFakeCli(
      dir,
      "fake-copilot-good.mjs",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) {
        console.log("GitHub Copilot CLI 1.0.121.\\nRun 'copilot update' to check for updates.");
        process.exit(0);
      }
      if (!process.argv.includes("--acp") || !process.argv.includes("--stdio")) process.exit(2);
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentCapabilities: { loadSession: true, mcpCapabilities: { http: true, sse: true } },
            },
          }) + "\\n");
        }
      });
      `,
    );
    const old = await writeFakeCli(
      dir,
      "fake-copilot-old.mjs",
      'if (process.argv.includes("--version")) { console.log("GitHub Copilot CLI 1.0.120."); process.exit(0); }',
    );
    const noAcp = await writeFakeCli(
      dir,
      "fake-copilot-no-acp.mjs",
      'if (process.argv.includes("--version")) { console.log("GitHub Copilot CLI 1.0.121."); process.exit(0); } process.exit(1);',
    );

    expect(await copilotCliVersion(good)).toEqual({ kind: "ok", version: "1.0.121" });
    expect(await probeCopilotCliAcp(good, undefined, undefined, dir)).toBe(true);
    expect(await copilotCliStatus(good, undefined, undefined, dir)).toEqual({
      status: { kind: "ready" },
      version: "1.0.121",
    });

    expect(await copilotCliVersion(old)).toEqual({
      kind: "too-old",
      found: "1.0.120",
      lowest: "1.0.121",
    });
    expect(await copilotCliStatus(old, undefined, undefined, dir)).toEqual({
      status: { kind: "too-old", found: "1.0.120", lowest: "1.0.121" },
    });
    expect(await copilotCliStatus(noAcp, undefined, undefined, dir)).toEqual({
      status: { kind: "unsupported" },
    });
  });
});

describe("GitHub Copilot CLI ACP Note conversation, asks, cancel, and signed-out handling", () => {
  it("runs --acp --stdio without allow-all flags, attaches per-session MCP server, reads models, and surfaces Allow once / Deny asks", async () => {
    const dir = await makeTempDir("incarnamind-copilot-conv-");
    const cwd = join(dir, "conversation");
    await mkdir(cwd, { recursive: true });
    const recordFile = join(dir, "recorded.json");

    const cli = await writeFakeCli(
      dir,
      "fake-copilot-conv.mjs",
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const record = { argv: process.argv.slice(2), mcpServers: null, permissionOutcome: null };
      const rl = createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
          return;
        }
        if (msg.method === "session/new") {
          record.mcpServers = msg.params.mcpServers;
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              sessionId: "copilot-sess-1",
              models: {
                currentModelId: "gpt-5",
                availableModels: [
                  { modelId: "gpt-5", name: "GPT-5" },
                  { modelId: "claude-sonnet-4", name: "Claude Sonnet 4" },
                ],
              },
            },
          });
          return;
        }
        if (msg.method === "session/prompt") {
          send({
            jsonrpc: "2.0",
            id: "perm-1",
            method: "session/request_permission",
            params: {
              sessionId: "copilot-sess-1",
              toolCall: {
                toolCallId: "tc-1",
                title: "Run shell command",
                kind: "execute",
                rawInput: { command: "git status" },
              },
              options: [
                { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
                { optionId: "allow-always", name: "Allow always", kind: "allow_always" },
                { optionId: "reject-once", name: "Deny", kind: "reject_once" },
              ],
            },
          });
          record.promptId = msg.id;
          return;
        }
        if (msg.id === "perm-1" && msg.result) {
          record.permissionOutcome = msg.result.outcome;
          writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify(record));
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "copilot-sess-1",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "Answered from GitHub Copilot CLI." },
              },
            },
          });
          send({ jsonrpc: "2.0", id: record.promptId, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const asks: OwnAiAsk[] = [];
    const progress: OwnAiProgress[] = [];
    const kept: string[] = [];

    const ended = await runCopilotCliConversation({
      path: cli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "Read the Note.",
      prompt: "Summarise it.",
      session: null,
      kept: async (id) => {
        kept.push(id);
      },
      own: {
        ask: async (question): Promise<NoteAnswer> => {
          asks.push(question);
          return "once";
        },
      },
      listModels: true,
      progress: (event) => progress.push(event),
      signal: AbortSignal.timeout(10_000),
      stopSignal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
      settleMs: 2_000,
    });

    expect(ended).toEqual({ kind: "finished", reply: "Answered from GitHub Copilot CLI." });
    expect(kept).toEqual(["copilot-sess-1"]);
    expect(asks).toHaveLength(1);
    expect(asks[0]?.suggested).toEqual([]);
    expect(asks[0]?.action.kind).toBe("command");
    expect(progress).toContainEqual({
      kind: "models",
      models: [
        { value: "gpt-5", displayName: "GPT-5", resolvedModel: "gpt-5", description: "" },
        {
          value: "claude-sonnet-4",
          displayName: "Claude Sonnet 4",
          resolvedModel: "claude-sonnet-4",
          description: "",
        },
      ],
    });

    const recorded = JSON.parse(await readFile(recordFile, "utf8")) as {
      argv: string[];
      mcpServers: Array<{ name: string; command: string }>;
      permissionOutcome: { outcome: string; optionId?: string };
    };
    expect(recorded.argv).toEqual([
      "--acp",
      "--stdio",
      "--disable-mcp-server",
      "incarnamind",
      "--allow-tool",
      COPILOT_CLI_NOTE_SERVER,
    ]);
    expect(recorded.argv).not.toContain("--allow-all");
    expect(recorded.argv).not.toContain("--allow-all-tools");
    expect(recorded.argv).not.toContain("--autopilot");
    expect(recorded.argv).not.toContain("--yolo");
    expect(COPILOT_CLI_NOTE_SERVER).toBe(NOTE_SESSION_SERVER);
    expect(recorded.mcpServers[0]?.name).toBe(COPILOT_CLI_NOTE_SERVER);
    expect(recorded.permissionOutcome).toEqual({ outcome: "selected", optionId: "allow-once" });
  });

  it("stops cleanly through session/cancel when the User presses Stop", async () => {
    const dir = await makeTempDir("incarnamind-copilot-cancel-");
    const cwd = join(dir, "conversation");
    await mkdir(cwd, { recursive: true });
    const cancelledFile = join(dir, "cancelled.txt");

    const cli = await writeFakeCli(
      dir,
      "fake-copilot-cancel.mjs",
      `
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let promptId = null;
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
          return;
        }
        if (msg.method === "session/new") {
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "copilot-cancel-1" } });
          return;
        }
        if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "copilot-cancel-1",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "Working..." },
              },
            },
          });
          return;
        }
        if (msg.method === "session/cancel") {
          writeFileSync(${JSON.stringify(cancelledFile)}, msg.params.sessionId);
          send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "cancelled" } });
        }
      });
      `,
    );

    const stop = new AbortController();
    await expect(
      runCopilotCliConversation({
        path: cli,
        version: "1.0.121",
        cwd,
        server: DUMMY_SERVER,
        instructions: "Help.",
        prompt: "Long task.",
        session: null,
        kept: async () => {},
        own: { ask: async () => "deny" },
        progress: (event) => {
          if (event.kind === "said") stop.abort();
        },
        signal: stop.signal,
        stopSignal: stop.signal,
        maxBytes: 1_000_000,
        stallMs: 10_000,
        settleMs: 2_000,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(await readFile(cancelledFile, "utf8")).toBe("copilot-cancel-1");
  });

  it("maps signed-out Copilot CLI errors to signed-out with plain EN/ZH copy", async () => {
    const dir = await makeTempDir("incarnamind-copilot-auth-");
    const cwd = join(dir, "conversation");
    await mkdir(cwd, { recursive: true });

    const cli = await writeFakeCli(
      dir,
      "fake-copilot-auth.mjs",
      `
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
          return;
        }
        if (msg.method === "session/new") {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32000, message: "Authentication required. Run 'copilot login' in the terminal." },
          });
        }
      });
      `,
    );

    const ended = await runCopilotCliConversation({
      path: cli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "Help.",
      prompt: "Hello.",
      session: null,
      kept: async () => {},
      own: { ask: async () => "deny" },
      signal: AbortSignal.timeout(10_000),
      stopSignal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
      settleMs: 2_000,
    });

    expect(ended).toEqual({ kind: "failed", reason: "signed-out" });
    expect(classifyCopilotCliError({ message: "Database credentials file missing" })).toBe(
      "service",
    );
    expect(classifyCopilotCliError({ message: "Authentication required" })).toBe("signed-out");
    expect(
      failureProblemText((key, params) => translate("en", key, params), "en", {
        problem: "signed-out",
        agent: "GitHub Copilot CLI",
        versions: null,
      }),
    ).toBe("GitHub Copilot CLI isn’t signed in on this computer.");
    expect(
      failureProblemText((key, params) => translate("zh-CN", key, params), "zh-CN", {
        problem: "signed-out",
        agent: "GitHub Copilot CLI",
        versions: null,
      }),
    ).toBe("GitHub Copilot CLI 尚未在这台电脑上登录。");
  });

  it("wires createOwnAi for copilot-cli, refuses sealed Check, purges .copilot-sessions, and marks steering files", async () => {
    const dir = await makeTempDir("incarnamind-copilot-ownai-");
    const conversations = join(dir, "conversations");
    const cli = await writeFakeCli(
      dir,
      "fake-copilot-ownai.mjs",
      `
      import { createInterface } from "node:readline";
      if (process.argv.includes("--version")) { console.log("GitHub Copilot CLI 1.0.121."); process.exit(0); }
      const rl = createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
          return;
        }
        if (msg.method === "session/new") {
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "copilot-sess-own" } });
          return;
        }
        if (msg.method === "session/prompt") {
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "copilot-sess-own",
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } },
            },
          });
          send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      `,
    );

    const runner = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      copilotCliCommand: cli,
      conversations,
      acpScratchRoot: dir,
    });
    expect(await runner.installed("copilot-cli")).toBe(true);
    expect(await runner.status("copilot-cli")).toEqual({ kind: "ready" });

    expect(
      await runner.run({
        client: "copilot-cli",
        server: DUMMY_SERVER,
        tools: ["read_mind"],
        instructions: "Check.",
        prompt: "Check.",
        signal: AbortSignal.timeout(5_000),
      }),
    ).toEqual({ kind: "failed", reason: "unsupported" });

    const convKey = "conv-copilot-1";
    expect(
      await runner.run({
        client: "copilot-cli",
        server: DUMMY_SERVER,
        tools: "all",
        instructions: "Help.",
        prompt: "Hi.",
        conversation: { key: convKey, sessionId: "sess-1", resume: false },
        own: { ask: async () => "deny" },
        signal: AbortSignal.timeout(10_000),
      }),
    ).toEqual({ kind: "finished", reply: "OK" });
    const recordPath = join(conversations, COPILOT_CLI_SESSIONS, `${convKey}.json`);
    expect(existsSync(recordPath)).toBe(true);
    expect(await runner.purge(convKey)).toBe(true);
    expect(existsSync(recordPath)).toBe(false);

    const places: Places = { home: dir, folders: [], copilotHome: join(dir, ".copilot") };
    const steering = agentSteering(places);
    expect(steering.mark(join(dir, ".copilot", "mcp-config.json"), dir)).toEqual({
      steers: "copilot-cli",
    });
    expect(steering.mark(join(dir, "copilot-instructions.md"), dir)).toEqual({
      steers: "copilot-cli",
    });

    expect(
      consentPurposeKey({
        id: "hosted-agents",
        service: {
          id: "agent:copilot-cli",
          name: "GitHub Copilot CLI",
          agentClient: "copilot-cli",
        },
        sends: [],
      }),
    ).toBe("consent.flow.hosted-agents.purpose.copilotCli");
    for (const kind of ["note-requests", "own-ai-context"] as const) {
      expect(dataKindKey("hosted-agents", kind, "copilot-cli")).toBe(
        `consent.data.${kind}.copilot-cli`,
      );
    }
    for (const lang of ["en", "zh-CN"] as const) {
      expect(translate(lang, "consent.data.note-requests.copilot-cli")).toContain("~/.copilot");
      expect(translate(lang, "agents.connect.background.copilotCli")).toContain(
        "GitHub Copilot CLI",
      );
      expect(translate(lang, "agents.programs.consent.copilotCli")).toContain("GitHub Copilot CLI");
    }
    expect(COPILOT_CLI_ACP_PROGRAM.agent).toBe("GitHub Copilot CLI");
  });

  it("follows conversation mode via Copilot's allow_all permissions selector: cards in off/auto/plan, allow_once only in confirmed on", async () => {
    const dir = await makeTempDir("incarnamind-copilot-modes-");
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const makeModeCli = (
      initialAllowAll: string,
      interactionMode = "https://agentclientprotocol.com/protocol/session-modes#agent",
      refuseSet = false,
    ) => `
      import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let promptId = null;
      let allowAll = ${JSON.stringify(initialAllowAll)};
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
          return;
        }
        if (msg.method === "session/new") {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              sessionId: "cop-m",
              modes: { currentModeId: ${JSON.stringify(interactionMode)} },
              configOptions: [
                { id: "allow_all", category: "permissions", currentValue: allowAll },
              ],
            },
          });
          return;
        }
        if (msg.method === "session/set_config_option") {
          if (${JSON.stringify(refuseSet)}) {
            send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "refused" } });
            return;
          }
          allowAll = msg.params.value;
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              configOptions: [
                { id: "allow_all", category: "permissions", currentValue: allowAll },
              ],
            },
          });
          return;
        }
        if (msg.method === "session/prompt") {
          promptId = msg.id;
          send({
            jsonrpc: "2.0",
            id: 601,
            method: "session/request_permission",
            params: {
              sessionId: "cop-m",
              toolCall: {
                toolCallId: "mcp__${COPILOT_CLI_NOTE_SERVER}__read_mind__1",
                name: "mcp__${COPILOT_CLI_NOTE_SERVER}__read_mind",
                kind: "other",
                rawInput: { mindId: "m1" },
              },
              options: [
                { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
                { optionId: "reject-once", name: "Reject once", kind: "reject_once" },
              ],
            },
          });
          return;
        }
        if (msg.id === 601) {
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: { sessionId: "cop-m", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(msg.result) } } },
          });
          send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
        }
      });
    `;

    // 1. In "Asks first" (`off`), even our-shaped ask becomes a card for the User.
    const askCli = await writeFakeCli(dir, "cop-ask.mjs", makeModeCli("off"));
    const asksDefault: OwnAiAsk[] = [];
    const defaultEnd = await runCopilotCliConversation({
      path: askCli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Read.",
      session: null,
      kept: async () => {},
      own: {
        ask: async (q): Promise<NoteAnswer> => {
          asksDefault.push(q);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksDefault).toHaveLength(1);
    expect(asksDefault[0]?.action).toMatchObject({
      kind: "tool",
      server: COPILOT_CLI_NOTE_SERVER,
      value: "read_mind",
    });
    expect(defaultEnd).toEqual({
      kind: "finished",
      reply: JSON.stringify({ outcome: { outcome: "selected", optionId: "reject-once" } }),
    });

    // 2. Confirmed Acts mode switches `allow_all` to `on` and answers allow-once without a card.
    const actsCli = await writeFakeCli(dir, "cop-acts.mjs", makeModeCli("off"));
    const asksActs: OwnAiAsk[] = [];
    const actsEnd = await runCopilotCliConversation({
      path: actsCli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Act.",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (q): Promise<NoteAnswer> => {
          asksActs.push(q);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksActs).toHaveLength(0);
    expect(actsEnd).toEqual({
      kind: "finished",
      reply: JSON.stringify({ outcome: { outcome: "selected", optionId: "allow-once" } }),
    });

    // 3. Copilot Assisted (`auto`) fails closed to a card even when IncarnaMind asks for Acts.
    const assistedCli = await writeFakeCli(
      dir,
      "cop-assisted.mjs",
      makeModeCli("auto", "https://agentclientprotocol.com/protocol/session-modes#agent", true),
    );
    const asksAssisted: OwnAiAsk[] = [];
    await runCopilotCliConversation({
      path: assistedCli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Assisted.",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (q): Promise<NoteAnswer> => {
          asksAssisted.push(q);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksAssisted).toHaveLength(1);

    // 4. Plan interaction mode fails closed to a card even if `allow_all` is `on`.
    const planCli = await writeFakeCli(
      dir,
      "cop-plan.mjs",
      makeModeCli("on", "https://agentclientprotocol.com/protocol/session-modes#plan"),
    );
    const asksPlan: OwnAiAsk[] = [];
    await runCopilotCliConversation({
      path: planCli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Plan.",
      session: null,
      kept: async () => {},
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (q): Promise<NoteAnswer> => {
          asksPlan.push(q);
          return "deny";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksPlan).toHaveLength(1);

    // 5. Mode picker offers Copilot CLI ("default" / "auto"): pick Acts -> allow_all=on -> 0 cards;
    // switch back to "default" -> allow_all=off -> next shell ask is a card.
    const modeRunner = createOwnAi({ command: null, codexCommand: null });
    expect(modeRunner.choosesModes("copilot-cli")).toBe(true);
    expect(modeRunner.offeredModes?.("copilot-cli")).toEqual(["default", "auto"]);

    const switchCli = await writeFakeCli(
      dir,
      "cop-switch.mjs",
      `import { createInterface } from "node:readline";
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      let allowAll = "off";
      let promptId = null;
      let step = 0;
      const askShell = (id, callId) => send({
        jsonrpc: "2.0",
        id,
        method: "session/request_permission",
        params: {
          sessionId: "cop-sw",
          toolCall: { toolCallId: callId, name: "bash", kind: "execute", rawInput: { command: "echo " + callId } },
          options: [
            { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
            { optionId: "reject-once", name: "Reject once", kind: "reject_once" },
          ],
        },
      });
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
        } else if (msg.method === "session/new") {
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              sessionId: "cop-sw",
              modes: { currentModeId: "https://agentclientprotocol.com/protocol/session-modes#agent" },
              configOptions: [{ id: "allow_all", category: "permissions", currentValue: allowAll }],
            },
          });
        } else if (msg.method === "session/set_config_option") {
          allowAll = msg.params.value;
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: { configOptions: [{ id: "allow_all", category: "permissions", currentValue: allowAll }] },
          });
          if (step === 1 && allowAll === "off") {
            step = 2;
            askShell(902, "cop-shell-2");
          }
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          step = 1;
          askShell(901, "cop-shell-1");
        } else if (msg.id === 901) {
          send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "cop-sw", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "SWITCH_BACK" } } } });
        } else if (msg.id === 902) {
          send({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
        }
      });`,
    );
    const asksSwitch: OwnAiAsk[] = [];
    let emitMode: ((m: string) => void) | null = null;
    let switched = false;
    await runCopilotCliConversation({
      path: switchCli,
      version: "1.0.121",
      cwd,
      server: DUMMY_SERVER,
      instructions: "",
      prompt: "Switch live.",
      session: null,
      kept: async () => {},
      modes: {
        start: "auto",
        hear: (fn) => {
          emitMode = fn;
          return () => {
            emitMode = null;
          };
        },
      },
      progress: (event) => {
        if (!switched && event.kind === "said" && event.text.includes("SWITCH_BACK")) {
          switched = true;
          emitMode?.("default");
        }
      },
      own: {
        ask: async (q): Promise<NoteAnswer> => {
          asksSwitch.push(q);
          return "once";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asksSwitch.map((c) => c.step)).toEqual(["cop-shell-2"]);

    const { reportableAcpOwnMode } = await import("../../src/main/acpPermissionMode");
    const { isUnaskingMode } = await import(
      "../../src/renderer/src/components/noteAsk/ownAskModes"
    );
    expect(reportableAcpOwnMode("off", COPILOT_CLI_ACP_PROGRAM.permissionModes)).toBe("default");
    expect(reportableAcpOwnMode("on", COPILOT_CLI_ACP_PROGRAM.permissionModes)).toBe("on");
    expect(
      reportableAcpOwnMode(
        "https://agentclientprotocol.com/protocol/session-modes#plan",
        COPILOT_CLI_ACP_PROGRAM.permissionModes,
      ),
    ).toBe("plan");
    expect(isUnaskingMode("on", "copilot-cli")).toBe(true);
    expect(isUnaskingMode("on", "qwen-code")).toBe(false);
  });
});

describe("Real installed GitHub Copilot CLI wire test (initialize only, no model call)", () => {
  it("answers ACP v1 initialize in a temporary home when copilot is installed, skipped otherwise", async (ctx) => {
    const resolved = await findCopilotCli("copilot");
    if (!resolved) {
      ctx.skip();
      return;
    }
    expect(isAbsolute(resolved)).toBe(true);
    const scratch = await makeTempDir("incarnamind-copilot-real-wire-");
    const version = await copilotCliVersion(resolved, AbortSignal.timeout(10_000));
    expect(version.kind).toBe("ok");
    expect(
      await probeCopilotCliAcp(resolved, AbortSignal.timeout(15_000), undefined, scratch),
    ).toBe(true);
  }, 30_000);
});
