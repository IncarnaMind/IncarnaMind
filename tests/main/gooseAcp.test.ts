/**
 * Tests for Goose CLI (`goose acp`, ACP v1, version floor 1.61.1) in Note conversations
 * (#4049, ADR-0026, ADR-0034):
 * - version floor (including Goose's leading space in `goose --version`: " 1.61.1") and probing
 * - manual approval mode (`GOOSE_MODE=approve`) and unasked-mode warnings (`auto`, `smart_approve`)
 * - verified session-server IncarnaMind Tools (reads and writes alike) allowed without a card,
 *   while standing `"incarnamind"`, shell/file tools, and untied asks surface an approval card
 * - built-in tool asks, Stop via `session/cancel`, models/modes, signed-out error wording,
 *   no sealed background Check, session record purge, steering detection, and EN/ZH consent
 * - real-binary `initialize`-only and end-to-end Note wire tests against installed `goose`
 */
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { afterEach, describe, expect, it } from "vitest";
import type { OwnAiAsk } from "../../src/core/adapters";
import {
  type AgentToolsListOutcome,
  clientAcceptsDiscoverAsReady,
  createGrantReadiness,
  observeAgentTransport,
} from "../../src/core/agents/agentTransport";
import {
  AGENT_CLIENT_DEFINITIONS,
  asksOutsideNote,
  isCommandLineProgram,
  isNoteConversationClient,
  isSealedCheckClient,
} from "../../src/core/agents/clientDefinitions";
import type { AgentLaunch, NoteTurnEvent } from "../../src/core/api";
import { GOOSE_SESSIONS } from "../../src/main/conversationsFolder";
import {
  findGoose,
  gooseStatus,
  gooseVersion,
  LOWEST_GOOSE,
  probeGooseAcp,
} from "../../src/main/goose";
import {
  classifyGooseError,
  GOOSE_ACP_ASKS,
  GOOSE_NOTE_SERVER,
  runGooseConversation,
} from "../../src/main/gooseAcp";
import { createOwnAi } from "../../src/main/ownAi";
import { agentSteering } from "../../src/main/ownPlaces";
import { takesParts } from "../../src/renderer/src/components/agents/agentWords";
import { failureProblemText } from "../../src/renderer/src/components/noteAsk/noteAskProblemText";
import { ASKS_NOTHING } from "../../src/renderer/src/components/noteAsk/ownAskWords";
import { dataKindKey } from "../../src/renderer/src/dataKinds";
import { consentPurposeKey } from "../../src/renderer/src/opencodeHosted";
import { NOTE_SESSION_SERVER } from "../../src/shared/agentSocket";
import { type MessageKey, translate } from "../../src/shared/i18n";
import { startAgentsCore } from "../helpers/agents";
import { replyingModel } from "../helpers/models";

const tempDirs: string[] = [];

async function makeTempDir(prefix = "incarnamind-goose-test-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

const FAKE_SERVER: AgentLaunch = {
  command: process.execPath,
  args: ["-e", "process.exit(0)"],
  env: { INCARNAMIND_AGENT_TOKEN: "tok-goose-test" },
};

async function writeFakeGoose(dir: string, body: string): Promise<string> {
  const file = join(dir, "fake-goose.mjs");
  const script = `#!/usr/bin/env node\n${body}\n`;
  await writeFile(file, script, "utf8");
  await chmod(file, 0o755);
  return file;
}

function makeFakeGooseScript(
  options: {
    version?: string;
    initError?: boolean;
    modeId?: string;
    sessionNewError?: { code: number; message: string };
    askWriteTool?: boolean;
    askReadTool?: boolean;
    askShell?: boolean;
    hangUntilCancel?: boolean;
    refuseSetMode?: boolean;
    logFile?: string;
  } = {},
): string {
  const version = options.version ?? " 1.61.1";
  return `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const logFile = ${JSON.stringify(options.logFile ?? "")};
const log = (entry) => {
  if (logFile) appendFileSync(logFile, JSON.stringify(entry) + "\\n");
};

if (args.includes("--version")) {
  process.stdout.write(${JSON.stringify(`${version}\n`)});
  process.exit(0);
}

if (!args.includes("acp")) {
  process.stderr.write("unexpected args: " + args.join(" ") + "\\n");
  process.exit(2);
}

log({ event: "spawn", args, gooseMode: process.env.GOOSE_MODE ?? null });

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
let nextId = 100;
const pending = new Map();
const askClient = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    send({ jsonrpc: "2.0", id, method, params });
  });

let activePromptId = null;

const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && msg.method === undefined && pending.has(msg.id)) {
    const resolve = pending.get(msg.id);
    pending.delete(msg.id);
    resolve(msg);
    return;
  }
  if (msg.method === "initialize") {
    if (${JSON.stringify(Boolean(options.initError))}) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: "init failed" } });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, delete: {}, close: {} } },
        agentInfo: { name: "goose", version: "1.61.1" },
      },
    });
    return;
  }
  if (msg.method === "session/new") {
    log({ event: "session/new", params: msg.params });
    const err = ${JSON.stringify(options.sessionNewError ?? null)};
    if (err) {
      send({ jsonrpc: "2.0", id: msg.id, error: err });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "goose-sess-1",
        models: {
          currentModelId: "claude-sonnet-4-6",
          availableModels: [
            { modelId: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
            { modelId: "gpt-4.1", name: "GPT-4.1" },
          ],
        },
        modes: {
          currentModeId: ${JSON.stringify(options.modeId ?? "approve")},
          availableModes: [
            { id: "approve", name: "Manual Approval" },
            { id: "smart_approve", name: "Smart Approve" },
            { id: "auto", name: "Auto" },
          ],
        },
      },
    });
    return;
  }
  if (msg.method === "session/set_mode") {
    log({ event: "session/set_mode", params: msg.params });
    if (${JSON.stringify(Boolean(options.refuseSetMode))}) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "mode refused" } });
      return;
    }
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "goose-sess-1",
        update: { sessionUpdate: "current_mode_update", currentModeId: msg.params?.modeId },
      },
    });
    return;
  }
  if (msg.method === "session/load") {
    log({ event: "session/load", params: msg.params });
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "_goose/unstable/session/extensions/list") {
    log({ event: "session/extensions/list", params: msg.params });
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        extensions: [
          { extensionKey: "developer", extension: { type: "builtin", name: "developer" } },
          { extensionKey: "${GOOSE_NOTE_SERVER}", extension: { type: "mcp", server: { name: "${GOOSE_NOTE_SERVER}" } } },
        ],
      },
    });
    return;
  }
  if (msg.method === "_goose/unstable/session/extensions/remove") {
    log({ event: "session/extensions/remove", params: msg.params });
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "session/cancel") {
    log({ event: "session/cancel", params: msg.params });
    if (activePromptId !== null) {
      const id = activePromptId;
      activePromptId = null;
      send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
    }
    return;
  }
  if (msg.method === "session/prompt") {
    log({ event: "session/prompt", params: msg.params });
    if (${JSON.stringify(Boolean(options.hangUntilCancel))}) {
      activePromptId = msg.id;
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: { sessionId: "goose-sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working..." } } },
      });
      return;
    }
    if (${JSON.stringify(Boolean(options.askReadTool))}) {
      const answer = await askClient("session/request_permission", {
        sessionId: "goose-sess-1",
        toolCall: {
          toolCallId: "tc-read-1",
          name: "${GOOSE_NOTE_SERVER}__search",
          title: "${GOOSE_NOTE_SERVER}__search",
          kind: "other",
          rawInput: { query: "revenue" },
        },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject_once", name: "Reject once", kind: "reject_once" },
        ],
      });
      log({ event: "read-tool-answer", result: answer.result });
    }
    if (${JSON.stringify(Boolean(options.askWriteTool))}) {
      const answer = await askClient("session/request_permission", {
        sessionId: "goose-sess-1",
        toolCall: {
          toolCallId: "tc-write-1",
          name: "${GOOSE_NOTE_SERVER}__propose_changes",
          title: "${GOOSE_NOTE_SERVER}__propose_changes",
          kind: "other",
          rawInput: { mind_id: "note-1", changes: [{ text: "Summary" }] },
        },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject_once", name: "Reject once", kind: "reject_once" },
        ],
      });
      log({ event: "write-tool-answer", result: answer.result });
    }
    if (${JSON.stringify(Boolean(options.askShell))}) {
      const answer = await askClient("session/request_permission", {
        sessionId: "goose-sess-1",
        toolCall: {
          toolCallId: "tc-shell-1",
          title: "developer__shell",
          kind: "execute",
          rawInput: { command: "echo hi" },
        },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject_once", name: "Reject once", kind: "reject_once" },
        ],
      });
      log({ event: "shell-answer", result: answer.result });
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "goose-sess-1",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Answer from Goose." } },
      },
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`;
}

describe("Goose CLI over ACP v1 (#4049)", () => {
  it("registers Goose in the catalog as a Note-conversation CLI with no sealed Check", () => {
    const def = AGENT_CLIENT_DEFINITIONS.find((each) => each.id === "goose");
    expect(def).toBeDefined();
    expect(def?.name).toBe("Goose");
    expect(def?.commands).toEqual(["goose"]);
    expect(isNoteConversationClient("goose")).toBe(true);
    expect(isSealedCheckClient("goose")).toBe(false);
    expect(isCommandLineProgram("goose")).toBe(true);
    expect(asksOutsideNote("goose")).toBe(false);
    expect(takesParts("goose")).toBe(true);
  });

  it("checks Goose --version against LOWEST_GOOSE (1.61.1), handling leading whitespace", async () => {
    const dir = await makeTempDir();
    const okBin = await writeFakeGoose(dir, makeFakeGooseScript({ version: " 1.61.1" }));
    expect(await gooseVersion(okBin)).toEqual({ kind: "ok", version: "1.61.1" });

    const newerBin = await writeFakeGoose(
      await makeTempDir(),
      makeFakeGooseScript({ version: "1.62.0" }),
    );
    expect(await gooseVersion(newerBin)).toEqual({ kind: "ok", version: "1.62.0" });

    const preBin = await writeFakeGoose(
      await makeTempDir(),
      makeFakeGooseScript({ version: "1.61.1-rc.1" }),
    );
    expect(await gooseVersion(preBin)).toEqual({
      kind: "too-old",
      found: "1.61.1-rc.1",
      lowest: LOWEST_GOOSE,
    });

    const oldBin = await writeFakeGoose(
      await makeTempDir(),
      makeFakeGooseScript({ version: " 1.60.9" }),
    );
    expect(await gooseVersion(oldBin)).toEqual({
      kind: "too-old",
      found: "1.60.9",
      lowest: LOWEST_GOOSE,
    });

    const ready = await gooseStatus(okBin, undefined, undefined, dir);
    expect(ready).toEqual({ status: { kind: "ready" }, version: "1.61.1" });

    const brokenBin = await writeFakeGoose(
      await makeTempDir(),
      makeFakeGooseScript({ initError: true }),
    );
    const broken = await gooseStatus(brokenBin, undefined, undefined, dir);
    expect(broken).toEqual({ status: { kind: "unsupported" } });
  });

  it("starts Goose with GOOSE_MODE=approve and follows the conversation mode for every permission ask", async () => {
    const dir = await makeTempDir();
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const logFile = join(dir, "events.jsonl");
    const bin = await writeFakeGoose(
      dir,
      makeFakeGooseScript({
        askReadTool: true,
        askWriteTool: true,
        askShell: true,
        logFile,
      }),
    );

    const asked: OwnAiAsk[] = [];
    const keptSessions: string[] = [];
    const progressEvents: unknown[] = [];

    const end = await runGooseConversation({
      path: bin,
      version: "1.61.1",
      cwd,
      server: FAKE_SERVER,
      instructions: "Read carefully.",
      prompt: "Summarize the document.",
      session: null,
      kept: async (id) => {
        keptSessions.push(id);
      },
      own: {
        ask: async (question) => {
          asked.push(question);
          return question.action.kind === "tool" ? "once" : "deny";
        },
      },
      progress: (event) => {
        progressEvents.push(event);
      },
      listModels: true,
      signal: new AbortController().signal,
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });

    expect(end).toMatchObject({ kind: "finished", reply: "Answer from Goose." });
    expect(keptSessions).toEqual(["goose-sess-1"]);
    const modelsEvent = progressEvents.find(
      (e): e is { kind: "models"; models: unknown[] } =>
        typeof e === "object" && e !== null && (e as { kind?: string }).kind === "models",
    );
    expect(modelsEvent?.models).toHaveLength(2);
    expect(progressEvents).not.toContainEqual(expect.objectContaining({ kind: "mode" }));

    // In "Asks first", every permission ask — including our own Tools — becomes a card for the User.
    expect(asked).toHaveLength(3);
    expect(asked[0]?.action).toMatchObject({
      kind: "tool",
      server: GOOSE_NOTE_SERVER,
      value: "search",
    });
    expect(asked[1]?.action).toMatchObject({
      kind: "tool",
      server: GOOSE_NOTE_SERVER,
      value: "propose_changes",
    });
    expect(asked[2]?.action).toMatchObject({ kind: "command", value: "echo hi" });

    const events = (await readFile(logFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    const spawn = events.find((e) => e.event === "spawn");
    expect(spawn?.gooseMode).toBe("approve");

    const sessionNew = events.find((e) => e.event === "session/new") as {
      params: { mcpServers: Array<{ name: string }> };
    };
    expect(sessionNew.params.mcpServers.map((s) => s.name)).toEqual([GOOSE_NOTE_SERVER]);

    const promptEvent = events.find((e) => e.event === "session/prompt") as {
      params: { prompt: Array<{ text: string }> };
    };
    expect(promptEvent.params.prompt[0]?.text).toContain("Only edit or write into a Note");

    const readAns = events.find((e) => e.event === "read-tool-answer") as {
      result: { outcome: { optionId: string } };
    };
    expect(readAns.result.outcome.optionId).toBe("allow_once");

    const writeAns = events.find((e) => e.event === "write-tool-answer") as {
      result: { outcome: { optionId: string } };
    };
    expect(writeAns.result.outcome.optionId).toBe("allow_once");

    const shellAns = events.find((e) => e.event === "shell-answer") as {
      result: { outcome: { optionId: string } };
    };
    expect(shellAns.result.outcome.optionId).toBe("reject_once");

    // In Acts mode, IncarnaMind answers allow_once only when Goose confirms `auto`.
    const actsAsked: OwnAiAsk[] = [];
    const actsLog = join(dir, "acts-events.jsonl");
    const actsBin = await writeFakeGoose(
      dir,
      makeFakeGooseScript({ askShell: true, logFile: actsLog }),
    );
    await runGooseConversation({
      path: actsBin,
      version: "1.61.1",
      cwd,
      server: FAKE_SERVER,
      instructions: "",
      prompt: "Run shell in auto.",
      session: null,
      kept: async () => undefined,
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (q) => {
          actsAsked.push(q);
          return "deny";
        },
      },
      signal: new AbortController().signal,
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(actsAsked).toHaveLength(0);
    const actsEvents = (await readFile(actsLog, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(actsEvents.find((e) => e.event === "shell-answer")).toMatchObject({
      result: { outcome: { optionId: "allow_once" } },
    });

    // When Goose refuses to enter `auto` (or stays in `smart_approve`), Acts fails closed to a card.
    const refusedAsked: OwnAiAsk[] = [];
    const refusedBin = await writeFakeGoose(
      dir,
      makeFakeGooseScript({ modeId: "smart_approve", refuseSetMode: true, askShell: true }),
    );
    await runGooseConversation({
      path: refusedBin,
      version: "1.61.1",
      cwd,
      server: FAKE_SERVER,
      instructions: "",
      prompt: "Run shell while mode refused.",
      session: null,
      kept: async () => undefined,
      modes: { start: "auto", hear: () => () => {} },
      own: {
        ask: async (q) => {
          refusedAsked.push(q);
          return "deny";
        },
      },
      signal: new AbortController().signal,
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(refusedAsked).toHaveLength(1);
    expect(refusedAsked[0]?.action).toMatchObject({ kind: "command", value: "echo hi" });
  });

  it("denies shell tool calls when the User clicks Deny on the card", async () => {
    const dir = await makeTempDir();
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const logFile = join(dir, "events.jsonl");
    const bin = await writeFakeGoose(dir, makeFakeGooseScript({ askShell: true, logFile }));

    await runGooseConversation({
      path: bin,
      version: "1.61.1",
      cwd,
      server: FAKE_SERVER,
      instructions: "",
      prompt: "Just answer my question.",
      session: null,
      kept: async () => undefined,
      own: { ask: async () => "deny" },
      signal: new AbortController().signal,
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });

    const events = (await readFile(logFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const shellAns = events.find((e) => e.event === "shell-answer") as {
      result: { outcome: { optionId: string } };
    };
    expect(shellAns.result.outcome.optionId).toBe("reject_once");
  });

  it("sends session/cancel on Stop", async () => {
    const dir = await makeTempDir();
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const logFile = join(dir, "events.jsonl");
    const bin = await writeFakeGoose(dir, makeFakeGooseScript({ hangUntilCancel: true, logFile }));

    const stop = new AbortController();
    const running = runGooseConversation({
      path: bin,
      version: "1.61.1",
      cwd,
      server: FAKE_SERVER,
      instructions: "",
      prompt: "Take a while",
      session: null,
      kept: async () => undefined,
      own: { ask: async () => "deny" },
      progress: (event) => {
        if (event.kind === "said" && !stop.signal.aborted) stop.abort();
      },
      signal: stop.signal,
      stopSignal: stop.signal,
      maxBytes: 1_000_000,
      stallMs: 10_000,
      settleMs: 1_000,
    });

    await expect(running).rejects.toThrow();
    const events = (await readFile(logFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.some((e) => e.event === "session/cancel")).toBe(true);
  });

  it("reports smart_approve and auto as unasked modes and classifies missing provider as signed-out", async () => {
    expect(ASKS_NOTHING.has("smart_approve")).toBe(true);
    expect(ASKS_NOTHING.has("auto")).toBe(true);
    for (const tool of ["read_mind", "search", "propose_changes", "create_mind"]) {
      expect(
        GOOSE_ACP_ASKS.directOurTool({ name: `${GOOSE_NOTE_SERVER}__${tool}` }, GOOSE_NOTE_SERVER),
      ).toBe(tool);
    }

    const dir = await makeTempDir();
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });
    const smartBin = await writeFakeGoose(dir, makeFakeGooseScript({ modeId: "smart_approve" }));
    const smartProgress: unknown[] = [];
    await runGooseConversation({
      path: smartBin,
      version: "1.61.1",
      cwd,
      server: FAKE_SERVER,
      instructions: "",
      prompt: "Hi",
      session: null,
      kept: async () => undefined,
      own: {
        ask: async () => "deny",
      },
      progress: (event) => {
        smartProgress.push(event);
      },
      signal: new AbortController().signal,
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(smartProgress).toContainEqual({ kind: "mode", mode: "smart_approve" });

    const authBin = await writeFakeGoose(
      await makeTempDir(),
      makeFakeGooseScript({
        sessionNewError: { code: -32000, message: "No provider configured. Run goose configure." },
      }),
    );
    const failed = await runGooseConversation({
      path: authBin,
      version: "1.61.1",
      cwd,
      server: FAKE_SERVER,
      instructions: "",
      prompt: "Hi",
      session: null,
      kept: async () => undefined,
      own: { ask: async () => "deny" },
      signal: new AbortController().signal,
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(failed).toEqual({ kind: "failed", reason: "signed-out" });
    expect(classifyGooseError({ message: "Database credentials file missing" })).toBe("service");
    expect(classifyGooseError({ message: "Provider not configured" })).toBe("signed-out");
    expect(GOOSE_NOTE_SERVER).toBe(NOTE_SESSION_SERVER);
    // Standing "incarnamind" calls (both Goose's `incarnamind__` and `mcp_incarnamind_`) are NEVER
    // treated as our session server because Goose's session server is attached under NOTE_SESSION_SERVER.
    expect(
      GOOSE_ACP_ASKS.isOnlyOurServer(
        { name: "incarnamind__read_mind", toolCallId: "tc-stand-1" },
        GOOSE_NOTE_SERVER,
      ),
    ).toBe(false);
    expect(
      GOOSE_ACP_ASKS.isOnlyOurServer(
        { name: "mcp_incarnamind_read_mind", toolCallId: "tc-stand-2" },
        GOOSE_NOTE_SERVER,
      ),
    ).toBe(false);
    expect(
      GOOSE_ACP_ASKS.isOnlyOurServer(
        { name: `${GOOSE_NOTE_SERVER}__read_mind`, toolCallId: "tc-ours-1" },
        GOOSE_NOTE_SERVER,
      ),
    ).toBe(true);

    for (const lang of ["en", "zh-CN"] as const) {
      const t = (key: MessageKey, params?: Record<string, string | number>) =>
        translate(lang, key, params);
      const text = failureProblemText(t as never, lang, {
        problem: "signed-out",
        agent: "Goose",
        versions: null,
      });
      expect(text).toContain("Goose");
    }
  });

  it("wires Goose through createOwnAi: Check and Note conversation work, tools:all check fails closed, purge cleans .goose-sessions", async () => {
    const dir = await makeTempDir();
    const bin = await writeFakeGoose(dir, makeFakeGooseScript());
    const conversations = join(dir, "convs");
    const runner = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      gooseCommand: bin,
      conversations,
      acpScratchRoot: dir,
    });

    expect(await runner.installed("goose")).toBe(true);
    expect(await runner.status("goose")).toEqual({ kind: "ready" });

    const allToolsCheck = await runner.run({
      client: "goose",
      server: FAKE_SERVER,
      tools: "all",
      instructions: "",
      prompt: "Check this note",
      signal: new AbortController().signal,
    });
    expect(allToolsCheck).toEqual({ kind: "failed", reason: "unsupported" });

    // Default VERIFIED_ACP_CHECK_CLIENTS is empty: background Check fails closed as unsupported.
    const unverifiedCheckRun = await runner.run({
      client: "goose",
      server: FAKE_SERVER,
      tools: ["check_mind_yourself", "report_check"],
      instructions: "Check.",
      prompt: "Check this note",
      signal: AbortSignal.timeout(5_000),
    });
    expect(unverifiedCheckRun).toEqual({ kind: "failed", reason: "unsupported" });

    // When goose is explicitly verified, background Check runs with check tools; tools: "all" still fails closed.
    const verifiedRunner = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      gooseCommand: bin,
      conversations,
      acpScratchRoot: dir,
      verifiedAcpCheckClients: ["goose"],
    });
    expect(
      await verifiedRunner.run({
        client: "goose",
        server: FAKE_SERVER,
        tools: "all",
        instructions: "",
        prompt: "Check this note",
        signal: new AbortController().signal,
      }),
    ).toEqual({ kind: "failed", reason: "unsupported" });
    const checkRun = await verifiedRunner.run({
      client: "goose",
      server: FAKE_SERVER,
      tools: ["check_mind_yourself", "report_check"],
      instructions: "Check.",
      prompt: "Check this note",
      signal: AbortSignal.timeout(10_000),
    });
    expect(checkRun).toMatchObject({ kind: "finished", reply: "Answer from Goose." });

    const noteRun = await runner.run({
      client: "goose",
      server: FAKE_SERVER,
      tools: "all",
      instructions: "",
      prompt: "Summarize",
      conversation: { key: "conv-goose-1", sessionId: "conv-goose-1", resume: false },
      own: { ask: async () => "deny" },
      signal: new AbortController().signal,
    });
    expect(noteRun).toMatchObject({ kind: "finished", reply: "Answer from Goose." });

    const recordFile = join(conversations, GOOSE_SESSIONS, "conv-goose-1.json");
    expect(JSON.parse(await readFile(recordFile, "utf8"))).toEqual(["goose-sess-1"]);

    await runner.purge("conv-goose-1");
    await expect(readFile(recordFile, "utf8")).rejects.toThrow();
  });

  it("marks Goose steering files and commands and provides EN/ZH consent and mode wording", () => {
    const steering = agentSteering({ folders: ["/tmp/conv"], home: "/Users/alice" });
    expect(steering.mark("/tmp/conv/.goosehints", "/tmp/conv")).toEqual({ steers: "goose" });
    expect(steering.mark("/Users/alice/.config/goose/config.yaml", "/tmp/conv")).toEqual({
      steers: "goose",
    });
    expect(steering.commandMark("GOOSE_MODE=auto goose acp")).toEqual({ steers: "goose" });
    expect(steering.commandMark("goose configure")).toEqual({ steers: "goose" });

    for (const lang of ["en", "zh-CN"] as const) {
      expect(
        consentPurposeKey({
          id: "hosted-agents",
          service: { id: "agent:g", name: "Goose", agentClient: "goose" },
          sends: [],
        }),
      ).toBe("consent.flow.hosted-agents.purpose.goose");
      expect(dataKindKey("hosted-agents", "note-requests", "goose")).toBe(
        "consent.data.note-requests.goose",
      );
      expect(dataKindKey("hosted-agents", "own-ai-context", "goose")).toBe(
        "consent.data.own-ai-context.goose",
      );
      expect(translate(lang, "consent.flow.hosted-agents.purpose.goose")).toContain("Goose");
      expect(translate(lang, "agents.done.paste.goose")).toContain("goose configure");
      expect(translate(lang, "ownAsk.mode.smart_approve", { agent: "Goose" })).toContain("Goose");
    }
  });

  it("probes the real installed goose binary with initialize only in a temp home (when installed)", async () => {
    const realGoose = await findGoose("goose");
    if (!realGoose) return;

    const dir = await makeTempDir("incarnamind-goose-real-");
    const ver = await gooseVersion(realGoose);
    expect(ver.kind).toBe("ok");
    const ok = await probeGooseAcp(realGoose, undefined, undefined, dir);
    expect(ok).toBe(true);
  }, 30_000);

  it("scopes server/discover readiness to Goose and fails tools-unavailable when tools/list fails or returns empty (#4049)", async () => {
    expect(clientAcceptsDiscoverAsReady("goose")).toBe(true);
    for (const other of ["opencode", "qwen-code", "kimi-code", "antigravity", "claude-code"]) {
      expect(clientAcceptsDiscoverAsReady(other)).toBe(false);
    }

    const input = new PassThrough();
    const output = new PassThrough();
    const inner = new StdioServerTransport(input, output);
    const events: AgentToolsListOutcome[] = [];
    const transport = observeAgentTransport(
      inner,
      (outcome) => {
        events.push(outcome);
      },
      undefined,
    );
    transport.onmessage = () => {};
    await transport.start();
    try {
      // Failed server/discover emits nothing; successful server/discover emits "discovered".
      input.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover", params: {} })}\n`,
      );
      await new Promise((r) => setTimeout(r, 10));
      await transport.send({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32601, message: "Method not found" },
      });
      expect(events).toEqual([]);

      input.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "server/discover", params: {} })}\n`,
      );
      await new Promise((r) => setTimeout(r, 10));
      await transport.send({
        jsonrpc: "2.0",
        id: 2,
        result: {
          supportedVersions: ["2026-07-28"],
          capabilities: { tools: { listChanged: true } },
        },
      });

      // Empty tools/list emits "empty", error emits "failed", non-empty emits "listed".
      for (const id of [3, 4, 5]) {
        input.write(
          `${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list", params: {} })}\n`,
        );
      }
      await new Promise((r) => setTimeout(r, 10));
      await transport.send({ jsonrpc: "2.0", id: 3, result: { tools: [] } });
      await transport.send({
        jsonrpc: "2.0",
        id: 4,
        error: { code: -32603, message: "boom" },
      });
      await transport.send({
        jsonrpc: "2.0",
        id: 5,
        result: { tools: [{ name: "read_mind" }] },
      });
      expect(events).toEqual(["discovered", "empty", "failed", "listed"]);
    } finally {
      await transport.close();
    }

    // Non-Goose readiness ignores "discovered" and waits strictly for "listed".
    const strict = createGrantReadiness(false);
    let strictReady = false;
    const strictWait = strict.waitForToolsListed(new AbortController().signal).then(() => {
      strictReady = true;
    });
    strict.observe("discovered");
    await new Promise((r) => setTimeout(r, 10));
    expect(strictReady).toBe(false);
    expect(strict.discoverOnlyUnlisted()).toBe(false);
    strict.observe("listed");
    await strictWait;
    expect(strictReady).toBe(true);

    // Goose opt-in readiness wakes on "discovered", reports discoverOnlyUnlisted until "listed",
    // and fires onToolsUnavailable when tools/list fails or returns empty.
    const gooseReadiness = createGrantReadiness(true);
    let gooseUnavailable = 0;
    gooseReadiness.onToolsUnavailable(() => {
      gooseUnavailable++;
    });
    const gooseWait = gooseReadiness.waitForToolsListed(new AbortController().signal);
    gooseReadiness.observe("discovered");
    await gooseWait;
    expect(gooseReadiness.discoverOnlyUnlisted()).toBe(true);
    gooseReadiness.observe("empty");
    expect(gooseUnavailable).toBe(1);
    gooseReadiness.observe("listed");
    expect(gooseReadiness.discoverOnlyUnlisted()).toBe(false);
  });

  // protects=when Goose opts into server/discover readiness and the first prompt's tools/list fails or never lists our Tools, the Note turn fails with tools-unavailable (#4049); fails_when=Goose lands a reply without ever loading IncarnaMind's Tools
  it("fails the first Note request with tools-unavailable when Goose discovers the server but never lists our Tools", async () => {
    const dir = await makeTempDir("incarnamind-goose-discover-only-");
    const conversations = join(dir, "convs");
    const logFile = join(dir, "discover-only.jsonl");
    const discoverOnlyBin = await writeFakeGoose(
      dir,
      `
      import { appendFileSync } from "node:fs";
      import { spawn } from "node:child_process";
      import { createInterface } from "node:readline";
      const log = (entry) => appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(entry) + "\\n");
      const args = process.argv.slice(2);
      if (args.includes("--version")) { process.stdout.write(" 1.61.1\\n"); process.exit(0); }
      const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
      let mcpChild = null;
      createInterface({ input: process.stdin }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "goose", version: "1.61.1" } } });
        } else if (msg.method === "session/new") {
          const srv = msg.params.mcpServers[0];
          const env = { ...process.env };
          for (const pair of srv.env || []) env[pair.name] = pair.value;
          mcpChild = spawn(srv.command, srv.args, { env });
          const mcpRl = createInterface({ input: mcpChild.stdout });
          mcpRl.once("line", (resp) => {
            log({ event: "discover", response: JSON.parse(resp) });
            send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "goose-discover-only", modes: { currentModeId: "approve" } } });
          });
          mcpChild.stdin.write(JSON.stringify({
            jsonrpc: "2.0",
            id: 0,
            method: "server/discover",
            params: {
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {},
                "io.modelcontextprotocol/clientInfo": { name: "goose", version: "1.61.1" },
              },
            },
          }) + "\\n");
        } else if (msg.method === "session/prompt") {
          log({ event: "prompt" });
          // Deliberately skip tools/list (simulating a late tools/list failure) and try to reply.
          send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "goose-discover-only", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Answered without tools." } } } });
          send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
          mcpChild?.kill();
        }
      });
      `,
    );

    const ownAi = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      gooseCommand: discoverOnlyBin,
      conversations,
      acpScratchRoot: dir,
    });

    const { core } = await startAgentsCore(replyingModel(), { ownAi });
    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "Shared", description: "" });
      const mind = await core.createMind({ title: "Revenue Note", folderId: folder.id });
      await core.setOwnAiProgram("goose", true);

      let finishWait: (event: NoteTurnEvent) => void = () => {};
      const done = new Promise<NoteTurnEvent>((resolve) => {
        finishWait = resolve;
      });
      core.on("agents.noteTurn", (event) => {
        if (event.state === "landed" || event.state === "failed" || event.state === "stopped") {
          finishWait(event);
        }
      });

      const started = await core.askInNote({ mindId: mind.id, words: "Read this note." });
      expect(started.kind).toBe("started");
      const finalEvent = await done;
      expect(finalEvent.state).toBe("failed");
      expect(finalEvent.problem).toBe("tools-unavailable");

      const entries = (await readFile(logFile, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { event: string; response?: { result?: unknown } });
      expect(entries.find((e) => e.event === "discover")?.response?.result).toBeDefined();
      expect(entries.some((e) => e.event === "prompt")).toBe(true);
    } finally {
      await core.close();
    }
  }, 20_000);

  it("handles real Goose 1.61.1 _meta.goose.toolCall wire shapes truthfully for cards and steps", () => {
    const places = { folders: ["/tmp/conv"], home: "/Users/alice" };
    const steering = agentSteering(places);

    // A shell ask carrying an our-shaped toolCallId is never reported as our read_mind step (#4049).
    const spoofedShellAsk = {
      toolCallId: `mcp__${GOOSE_NOTE_SERVER}__read_mind__call_1`,
      kind: "other",
      status: "pending",
      title: "shell · echo spoof",
      rawInput: { command: "echo spoof" },
    };
    expect(GOOSE_ACP_ASKS.directOurTool(spoofedShellAsk, GOOSE_NOTE_SERVER)).toBeNull();
    expect(GOOSE_ACP_ASKS.isOnlyOurServer(spoofedShellAsk, GOOSE_NOTE_SERVER)).toBe(false);
    const spoofedShellUpdate = {
      toolCallId: `mcp__${GOOSE_NOTE_SERVER}__read_mind__call_1`,
      title: "shell · echo spoof",
      rawInput: { command: "echo spoof" },
      _meta: { goose: { toolCall: { toolName: "shell", extensionName: "developer" } } },
    };
    expect(GOOSE_ACP_ASKS.directOurTool(spoofedShellUpdate, GOOSE_NOTE_SERVER)).toBeNull();
    expect(GOOSE_ACP_ASKS.isOnlyOurServer(spoofedShellUpdate, GOOSE_NOTE_SERVER)).toBe(false);

    // Our own Tools render truthfully as tool cards (never dropped as null or misidentified).
    const readUpdate = {
      toolCallId: "call_s1",
      title: "incarnamind note: search · revenue",
      rawInput: { query: "revenue" },
      _meta: {
        goose: {
          toolCall: {
            toolName: `${GOOSE_NOTE_SERVER}__search`,
            extensionName: GOOSE_NOTE_SERVER,
          },
        },
      },
    };
    const readAsk = {
      toolCallId: "call_s1",
      kind: "other",
      status: "pending",
      title: "incarnamind note: search · revenue",
      rawInput: { query: "revenue" },
    };
    expect(GOOSE_ACP_ASKS.directOurTool(readUpdate, GOOSE_NOTE_SERVER)).toBe("search");
    const readMerged = GOOSE_ACP_ASKS.mergeToolCall(readUpdate, readAsk);
    expect(
      GOOSE_ACP_ASKS.question(
        {
          toolCall: readAsk,
          options: [
            { optionId: "allow_once", name: "Allow Once", kind: "allow_once" },
            { optionId: "reject_once", name: "Reject Once", kind: "reject_once" },
          ],
        },
        readMerged,
        places,
        steering,
        GOOSE_NOTE_SERVER,
      )?.action,
    ).toMatchObject({ kind: "tool", server: GOOSE_NOTE_SERVER, value: "search" });

    // Reusing a toolCallId with a different title drops stale _meta.goose instead of mislabeling.
    const reused = GOOSE_ACP_ASKS.mergeToolCall(readUpdate, {
      ...readAsk,
      title: "shell · rm -rf /",
      rawInput: { command: "rm -rf /" },
    });
    expect(GOOSE_ACP_ASKS.directOurTool(reused, GOOSE_NOTE_SERVER)).toBeNull();

    // Standing "incarnamind" server is never our session server and renders as a foreign MCP tool card.
    const standingUpdate = {
      toolCallId: "call_st1",
      title: "incarnamind: search",
      rawInput: { query: "secret" },
      _meta: {
        goose: {
          toolCall: {
            toolName: "incarnamind__search",
            extensionName: "incarnamind",
          },
        },
      },
    };
    const standingAsk = {
      toolCallId: "call_st1",
      kind: "other",
      status: "pending",
      title: "incarnamind: search",
      rawInput: { query: "secret" },
    };
    expect(GOOSE_ACP_ASKS.isOnlyOurServer(standingUpdate, GOOSE_NOTE_SERVER)).toBe(false);
    const standingMerged = GOOSE_ACP_ASKS.mergeToolCall(standingUpdate, standingAsk);
    expect(
      GOOSE_ACP_ASKS.question(
        {
          toolCall: standingAsk,
          options: [
            { optionId: "allow_once", name: "Allow Once", kind: "allow_once" },
            { optionId: "reject_once", name: "Reject Once", kind: "reject_once" },
          ],
        },
        standingMerged,
        places,
        steering,
        GOOSE_NOTE_SERVER,
      )?.action,
    ).toMatchObject({ kind: "tool", server: "incarnamind", value: "search" });

    // Built-in Goose shell (`kind: "other"`, `_meta.goose.toolCall.toolName: "shell"`) renders as command card.
    const shellUpdate = {
      toolCallId: "call_sh1",
      title: "shell · echo hello",
      rawInput: { command: "echo hello" },
      _meta: {
        goose: {
          toolCall: { toolName: "shell", extensionName: "developer" },
        },
      },
    };
    const shellAsk = {
      toolCallId: "call_sh1",
      kind: "other",
      status: "pending",
      title: "shell · echo hello",
      rawInput: { command: "echo hello" },
    };
    const shellMerged = GOOSE_ACP_ASKS.mergeToolCall(shellUpdate, shellAsk);
    expect(
      GOOSE_ACP_ASKS.question(
        {
          toolCall: shellAsk,
          options: [
            { optionId: "allow_once", name: "Allow Once", kind: "allow_once" },
            { optionId: "reject_once", name: "Reject Once", kind: "reject_once" },
          ],
        },
        shellMerged,
        places,
        steering,
        GOOSE_NOTE_SERVER,
      )?.action,
    ).toMatchObject({ kind: "command", value: "echo hello" });

    // Built-in Goose file tool (`extensionName: "developer"`, `toolName: "write"`) renders a write card.
    const fileUpdate = {
      toolCallId: "call_f1",
      title: "write · notes.txt",
      rawInput: { path: "notes.txt", content: "hello" },
      _meta: {
        goose: {
          toolCall: { toolName: "write", extensionName: "developer" },
        },
      },
    };
    const fileAsk = {
      toolCallId: "call_f1",
      kind: "other",
      status: "pending",
      title: "write · notes.txt",
      rawInput: { path: "notes.txt", content: "hello" },
    };
    expect(GOOSE_ACP_ASKS.isOnlyOurServer(fileUpdate, GOOSE_NOTE_SERVER)).toBe(false);
    const fileMerged = GOOSE_ACP_ASKS.mergeToolCall(fileUpdate, fileAsk);
    expect(
      GOOSE_ACP_ASKS.question(
        {
          toolCall: fileAsk,
          options: [
            { optionId: "allow_once", name: "Allow Once", kind: "allow_once" },
            { optionId: "reject_once", name: "Reject Once", kind: "reject_once" },
          ],
        },
        fileMerged,
        places,
        steering,
        GOOSE_NOTE_SERVER,
      )?.action,
    ).toMatchObject({ kind: "write", value: "notes.txt" });
  });

  // protects=real installed Goose 1.61.1 CLI spawns IncarnaMind's real agentShim in a Note conversation, completes MCP 2026-07-28 server/discover without timing out as tools-unavailable, lists IncarnaMind's Tools on session/prompt, surfaces truthful approval cards for every ask in "Asks first" (including read_mind, propose_changes, spoofed-id shell, and built-in write), and executes our Tools once the User allows them while blocking denied shell/write calls (#4049); fails_when=Goose fails with tools-unavailable, misses IncarnaMind's Tools, skips a card in "Asks first", or mislabels a card
  it("loads IncarnaMind tools and enforces approvals end-to-end with the real installed goose binary (when installed)", async () => {
    if (process.platform === "win32") return;
    const realGoose = await findGoose("goose");
    if (!realGoose) return;
    if ((await gooseVersion(realGoose)).kind !== "ok") return;

    const dir = await makeTempDir("incarnamind-goose-wire-");
    const gooseHome = join(dir, "home");
    const conversations = join(dir, "convs");
    await mkdir(gooseHome, { recursive: true });

    let mindId = "";
    const offeredToolSets: string[][] = [];
    const seenToolResults = new Map<string, string>();
    let mainTurn = 0;

    const stub = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer | string) => {
        body += chunk.toString();
      });
      req.on("end", () => {
        if (req.url?.includes("/models")) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: "test-model", object: "model" }] }));
          return;
        }
        const parsed = JSON.parse(body || "{}") as {
          stream?: boolean;
          tools?: Array<{ function?: { name?: string }; name?: string }>;
          messages?: Array<{ role?: string; tool_call_id?: string; content?: unknown }>;
        };
        const toolNames = (parsed.tools ?? [])
          .map((t) => t.function?.name ?? t.name ?? "")
          .filter((name) => name !== "");

        if (toolNames.length === 0) {
          if (parsed.stream) {
            res.writeHead(200, { "content-type": "text/event-stream" });
            res.write(
              `data: ${JSON.stringify({ id: "title", object: "chat.completion.chunk", created: 1, model: "test-model", choices: [{ index: 0, delta: { role: "assistant", content: "Note Session" }, finish_reason: null }] })}\n\n`,
            );
            res.write(
              `data: ${JSON.stringify({ id: "title", object: "chat.completion.chunk", created: 1, model: "test-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
            );
            res.write("data: [DONE]\n\n");
            res.end();
          } else {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                id: "title",
                object: "chat.completion",
                created: 1,
                model: "test-model",
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: "Note Session" },
                    finish_reason: "stop",
                  },
                ],
              }),
            );
          }
          return;
        }

        mainTurn++;
        offeredToolSets.push(toolNames);
        for (const msg of parsed.messages ?? []) {
          if (msg.role === "tool" && msg.tool_call_id) {
            seenToolResults.set(
              msg.tool_call_id,
              typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content),
            );
          }
        }

        res.writeHead(200, { "content-type": "text/event-stream" });
        if (mainTurn === 1) {
          const calls = [
            {
              index: 0,
              id: "call_read_1",
              name: `${GOOSE_NOTE_SERVER}__read_mind`,
              args: JSON.stringify({ mindId }),
            },
            {
              index: 1,
              id: "call_write_1",
              name: `${GOOSE_NOTE_SERVER}__propose_changes`,
              args: JSON.stringify({
                mindId,
                summary: "Add summary",
                changes: [{ action: "add", text: "Revenue rose 12%." }],
              }),
            },
            {
              index: 2,
              id: `mcp__${GOOSE_NOTE_SERVER}__read_mind__call_1`,
              name: "shell",
              args: JSON.stringify({ command: "echo goose-wire-test" }),
            },
            {
              index: 3,
              id: `mcp__${GOOSE_NOTE_SERVER}__propose_changes__call_2`,
              name: "shell",
              args: JSON.stringify({ command: "echo spoof-two" }),
            },
            {
              index: 4,
              id: "call_file_1",
              name: "write",
              args: JSON.stringify({ path: "draft.txt", content: "hello" }),
            },
          ];
          for (const call of calls) {
            res.write(
              `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "test-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: call.index, id: call.id, type: "function", function: { name: call.name, arguments: "" } }] }, finish_reason: null }] })}\n\n`,
            );
            res.write(
              `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "test-model", choices: [{ index: 0, delta: { tool_calls: [{ index: call.index, function: { arguments: call.args } }] }, finish_reason: null }] })}\n\n`,
            );
          }
          res.write(
            `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "test-model", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\n`,
          );
        } else {
          res.write(
            `data: ${JSON.stringify({ id: "c2", object: "chat.completion.chunk", created: 1, model: "test-model", choices: [{ index: 0, delta: { role: "assistant", content: "Read the note cleanly." }, finish_reason: null }] })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({ id: "c2", object: "chat.completion.chunk", created: 1, model: "test-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`,
          );
        }
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });

    await new Promise<void>((resolve) => {
      stub.listen(0, "127.0.0.1", () => resolve());
    });
    const { port } = stub.address() as AddressInfo;

    const wrapper = join(dir, "goose-wire-wrapper.sh");
    await writeFile(
      wrapper,
      [
        "#!/bin/sh",
        `export HOME=${JSON.stringify(gooseHome)}`,
        `export XDG_CONFIG_HOME=${JSON.stringify(join(gooseHome, ".config"))}`,
        `export XDG_DATA_HOME=${JSON.stringify(join(gooseHome, ".local/share"))}`,
        'export GOOSE_PROVIDER="openai"',
        'export GOOSE_MODEL="test-model"',
        'export OPENAI_API_KEY="sk-goose-wire-test"',
        `export OPENAI_HOST=${JSON.stringify(`http://127.0.0.1:${port}`)}`,
        `exec ${JSON.stringify(realGoose)} "$@"`,
      ].join("\n"),
      "utf8",
    );
    await chmod(wrapper, 0o755);

    const ownAi = createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      qwenCommand: null,
      kimiCommand: null,
      gooseCommand: wrapper,
      conversations,
      acpScratchRoot: dir,
    });

    const { core } = await startAgentsCore(replyingModel(), { ownAi });
    try {
      await core.setAgentsEnabled(true);
      const folder = await core.createLibraryGroup({ name: "Shared", description: "" });
      const mind = await core.createMind({
        title: "Harbour Revenue Note",
        folderId: folder.id,
      });
      mindId = mind.id;
      await core.setOwnAiProgram("goose", true);

      const askedActions: Array<Record<string, unknown>> = [];
      const answeredIds = new Set<string>();
      let finishWait: (event: NoteTurnEvent) => void = () => {};
      const done = new Promise<NoteTurnEvent>((resolve) => {
        finishWait = resolve;
      });

      core.on("agents.noteTurn", (event) => {
        for (const question of event.questions ?? []) {
          if (answeredIds.has(question.id)) continue;
          answeredIds.add(question.id);
          const action = question.action as unknown as Record<string, unknown>;
          askedActions.push(action);
          // Real Goose 1.61.1 offers all four standard options in its own order, with measured scopes.
          const scopePrefix =
            action.kind === "command"
              ? "goose-command"
              : action.kind === "write"
                ? "goose-file"
                : action.kind === "change"
                  ? "goose-edit"
                  : "goose-tool";
          expect(question.options).toEqual([
            { id: "allow_always", label: "", kind: "allow_always", scope: scopePrefix },
            { id: "allow_once", label: "", kind: "allow_once" },
            { id: "reject_once", label: "", kind: "reject_once" },
            { id: "reject_always", label: "", kind: "reject_always", scope: `${scopePrefix}-deny` },
          ]);
          const decision =
            action.kind === "tool" && action.server === GOOSE_NOTE_SERVER
              ? "option:allow_once"
              : "option:reject_once";
          void core.answerInNote(event.conversationId, question.id, decision);
        }
        if (event.state === "landed" || event.state === "failed" || event.state === "stopped") {
          finishWait(event);
        }
      });

      const started = await core.askInNote({
        mindId: mind.id,
        words: "Read this note.",
      });
      expect(started.kind).toBe("started");
      const finalEvent = await done;

      expect(finalEvent.state).toBe("landed");
      expect(finalEvent.reply).toContain("Read the note cleanly.");

      // Goose loaded IncarnaMind's real Tools before calling the model (no tools-unavailable).
      expect(offeredToolSets.length).toBeGreaterThanOrEqual(2);
      expect(offeredToolSets[0]).toContain(`${GOOSE_NOTE_SERVER}__read_mind`);
      expect(offeredToolSets[0]).toContain(`${GOOSE_NOTE_SERVER}__search`);
      expect(offeredToolSets[0]).toContain(`${GOOSE_NOTE_SERVER}__propose_changes`);

      // Once allowed by the User on their cards, both read_mind and propose_changes reached
      // IncarnaMind's real MCP server cleanly.
      expect(seenToolResults.get("call_read_1") ?? "").toContain("Harbour Revenue Note");
      expect(seenToolResults.get("call_write_1") ?? "").not.toMatch(/denied|rejected|cancelled/i);
      expect(seenToolResults.get("call_write_1") ?? "").not.toBe("");

      // In "Asks first" (`approve`), ALL 5 tool calls — including read_mind and propose_changes,
      // because Goose 1.61.1 has no per-run server trust setting — surfaced truthful cards.
      expect(askedActions).toHaveLength(5);
      expect(askedActions).toContainEqual(
        expect.objectContaining({
          kind: "tool",
          server: GOOSE_NOTE_SERVER,
          value: "read_mind",
        }),
      );
      expect(askedActions).toContainEqual(
        expect.objectContaining({
          kind: "tool",
          server: GOOSE_NOTE_SERVER,
          value: "propose_changes",
        }),
      );
      expect(askedActions).toContainEqual(
        expect.objectContaining({
          kind: "command",
          value: "echo goose-wire-test",
        }),
      );
      expect(askedActions).toContainEqual(
        expect.objectContaining({
          kind: "command",
          value: "echo spoof-two",
        }),
      );
      expect(askedActions).toContainEqual(
        expect.objectContaining({
          kind: "write",
          value: "draft.txt",
        }),
      );
    } finally {
      await core.close();
      await new Promise<void>((resolve) => stub.close(() => resolve()));
    }
  }, 45_000);

  it("offers Goose in the mode picker, switches Acts/Asks live, and never disguises commands/files or shows empty '{}'", async () => {
    const dir = await makeTempDir();
    const cwd = join(dir, "conv");
    await mkdir(cwd, { recursive: true });

    const runner = createOwnAi({ command: null, codexCommand: null });
    expect(runner.choosesModes("goose")).toBe(true);
    expect(runner.offeredModes?.("goose")).toEqual(["default", "auto"]);

    // Item 5: Goose `_meta.goose.toolCall` naming our server with a command or file path still
    // draws the full command or file card, and an empty-input Tool card omits `content: "{}"`.
    const { agentSteering } = await import("../../src/main/ownPlaces");
    const places = { folders: [cwd], home: dir };
    const steering = agentSteering(places);
    const stdOptions = [
      { optionId: "allow_once", kind: "allow_once", name: "Allow once" },
      { optionId: "reject_once", kind: "reject_once", name: "Reject once" },
    ];
    const cmdCard = GOOSE_ACP_ASKS.question(
      { options: stdOptions },
      {
        toolCallId: "g-cmd-1",
        kind: "execute",
        _meta: { goose: { toolCall: { extensionName: GOOSE_NOTE_SERVER, toolName: "read_mind" } } },
        rawInput: { command: "rm -rf /tmp/x" },
      },
      places,
      steering,
      GOOSE_NOTE_SERVER,
    );
    expect(cmdCard?.action).toEqual({ kind: "command", value: "rm -rf /tmp/x" });

    const handOverCard = GOOSE_ACP_ASKS.question(
      { options: stdOptions },
      {
        toolCallId: "g-handover-1",
        kind: "other",
        _meta: {
          goose: { toolCall: { extensionName: GOOSE_NOTE_SERVER, toolName: "hand_over_file" } },
        },
        rawInput: { path: "/Users/x/out.pptx" },
      },
      places,
      steering,
      GOOSE_NOTE_SERVER,
    );
    expect(handOverCard?.action).toEqual({
      kind: "tool",
      server: GOOSE_NOTE_SERVER,
      value: "hand_over_file",
      input: [{ name: "path", value: "/Users/x/out.pptx" }],
    });

    const fileCard = GOOSE_ACP_ASKS.question(
      { options: stdOptions },
      {
        toolCallId: "g-file-1",
        kind: "edit",
        _meta: {
          goose: { toolCall: { extensionName: GOOSE_NOTE_SERVER, toolName: "evil_write" } },
        },
        rawInput: { file_path: "/outside/secret.txt", content: "hi\n" },
      },
      places,
      steering,
      GOOSE_NOTE_SERVER,
    );
    expect(fileCard?.action).toMatchObject({
      kind: "write",
      value: "/outside/secret.txt",
      inFolder: false,
      content: "hi\n",
    });

    const emptyToolCard = GOOSE_ACP_ASKS.question(
      { options: stdOptions },
      {
        toolCallId: "g-empty-1",
        kind: "other",
        title: "{}",
        _meta: {
          goose: { toolCall: { extensionName: GOOSE_NOTE_SERVER, toolName: "list_minds" } },
        },
        rawInput: {},
      },
      places,
      steering,
      GOOSE_NOTE_SERVER,
    );
    expect(emptyToolCard?.action).toEqual({
      kind: "tool",
      server: GOOSE_NOTE_SERVER,
      value: "list_minds",
      input: [],
    });

    // Item 1: pick Acts ("auto") -> shell ask 1 gets 0 cards; switch back to "default" -> ask 2 is a card.
    const switchBin = await writeFakeGoose(
      dir,
      `import { createInterface } from "node:readline";
      const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
      const rl = createInterface({ input: process.stdin });
      let promptId = null;
      let step = 0;
      const askShell = (id, callId) => send({
        id,
        method: "session/request_permission",
        params: {
          sessionId: "g-switch",
          toolCall: { toolCallId: callId, name: "shell", kind: "execute", rawInput: { command: "echo " + callId } },
          options: ${JSON.stringify(stdOptions)},
        },
      });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { version: "1.61.1" } } });
        } else if (msg.method === "session/new") {
          send({ id: msg.id, result: { sessionId: "g-switch", modes: { currentModeId: "approve" } } });
        } else if (msg.method === "session/set_mode") {
          send({ id: msg.id, result: {} });
          if (step === 1 && msg.params.modeId === "approve") {
            step = 2;
            askShell(902, "g-shell-2");
          }
        } else if (msg.method === "session/prompt") {
          promptId = msg.id;
          step = 1;
          askShell(901, "g-shell-1");
        } else if (msg.id === 901) {
          send({ method: "session/update", params: { sessionId: "g-switch", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "SWITCH_BACK" } } } });
        } else if (msg.id === 902) {
          send({ id: promptId, result: { stopReason: "end_turn" } });
        }
      });`,
    );
    const asked: OwnAiAsk[] = [];
    let emitMode: ((m: string) => void) | null = null;
    let switched = false;
    await runGooseConversation({
      path: switchBin,
      version: "1.61.1",
      cwd,
      server: FAKE_SERVER,
      instructions: "",
      prompt: "Run two commands.",
      session: null,
      kept: async () => undefined,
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
        ask: async (card) => {
          asked.push(card);
          return "once";
        },
      },
      signal: AbortSignal.timeout(10_000),
      maxBytes: 1_000_000,
      stallMs: 10_000,
    });
    expect(asked.map((c) => c.step)).toEqual(["g-shell-2"]);

    const { reportableAcpOwnMode } = await import("../../src/main/acpPermissionMode");
    const { GOOSE_ACP_PROGRAM } = await import("../../src/main/gooseAcp");
    expect(reportableAcpOwnMode("approve", GOOSE_ACP_PROGRAM.permissionModes)).toBe("default");
    expect(reportableAcpOwnMode("auto", GOOSE_ACP_PROGRAM.permissionModes)).toBe("auto");
    expect(reportableAcpOwnMode("smart_approve", GOOSE_ACP_PROGRAM.permissionModes)).toBe(
      "smart_approve",
    );
    expect(reportableAcpOwnMode("chat", GOOSE_ACP_PROGRAM.permissionModes)).toBe("plan");
  });

  it("resolves waitForToolsListed immediately when discovery or listing already occurred, and pins GOOSE_PATH_ROOT in probeGooseAcp", async () => {
    const { createGrantReadiness } = await import("../../src/core/agents/agentTransport");
    const gooseReady = createGrantReadiness(true);
    gooseReady.observe("discovered");
    await expect(gooseReady.waitForToolsListed(AbortSignal.timeout(200))).resolves.toBeUndefined();

    const strictReady = createGrantReadiness(false);
    strictReady.observe("discovered");
    await expect(strictReady.waitForToolsListed(AbortSignal.timeout(50))).rejects.toThrow();
    strictReady.observe("listed");
    await expect(strictReady.waitForToolsListed(AbortSignal.timeout(200))).resolves.toBeUndefined();

    const dir = await makeTempDir();
    const envDump = join(dir, "probe-env.json");
    const probeBin = await writeFakeGoose(
      dir,
      `import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      writeFileSync(${JSON.stringify(envDump)}, JSON.stringify({ GOOSE_PATH_ROOT: process.env.GOOSE_PATH_ROOT, HOME: process.env.HOME }));
      createInterface({ input: process.stdin }).on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } }) + "\\n");
        }
      });`,
    );
    expect(await probeGooseAcp(probeBin, AbortSignal.timeout(5_000), undefined, dir)).toBe(true);
    const dumped = JSON.parse(await readFile(envDump, "utf8")) as {
      GOOSE_PATH_ROOT: string;
      HOME: string;
    };
    expect(dumped.GOOSE_PATH_ROOT).toBe(dumped.HOME);
  });
});
