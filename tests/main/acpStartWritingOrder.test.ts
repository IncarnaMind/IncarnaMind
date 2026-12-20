/**
 * Real ACP adapter + real Note conversation tests for `#4392` `start_writing` event ordering:
 * drives `createOwnAi` (real `runAcpConversation`) and `startAgentsCore` (real MCP server and
 * `createReplyWritingController`) with a scripted ACP program over stdio, with no network.
 */

import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiProgress } from "../../src/core/adapters";
import type { NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { createOwnAi } from "../../src/main/ownAi";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

async function writeFakeCli(dir: string, name: string, body: string): Promise<string> {
  const file = join(dir, name);
  await writeFile(file, `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  await chmod(file, 0o755);
  return file;
}

async function readNoteBlocks(core: Core, mindId: string): Promise<string[]> {
  const client = await connectToMind(core, mindId);
  try {
    await client.settled();
    const blocks: string[] = [];
    readMind(client).forEach((child) => {
      if (child.textContent !== "") blocks.push(child.textContent);
    });
    return blocks;
  } finally {
    client.doc.destroy();
  }
}

type OrderScenario = "acp-first" | "mcp-first" | "mcp-first-preview" | "mcp-first-unwrapped-own";

async function runOrderCase(scenario: OrderScenario) {
  await buildAgentShim();
  const dir = await mkdtemp(join(tmpdir(), `incarnamind-acp-sw-${scenario}-`));
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const conversationsDir = join(dir, "convs");
  await mkdir(conversationsDir, { recursive: true });
  const summaryHeading = "Folder Summary";
  const summaryBody = "Ferries carried 212,000 passengers across the harbour.";
  const summaryMarkdown = `## ${summaryHeading}\n\n${summaryBody}`;

  const fakeAgy = await writeFakeCli(
    dir,
    `fake-agy-${scenario}.mjs`,
    `
    import { spawn } from "node:child_process";
    import { createInterface } from "node:readline";

    if (process.argv.includes("--version")) {
      process.stdout.write("1.6.1\\n");
      process.exit(0);
    }

    const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
    const scenario = ${JSON.stringify(scenario)};
    const summary = ${JSON.stringify(summaryMarkdown)};
    let mcpChild = null;
    let nextMcpId = 1;
    const mcpPending = new Map();

    const callMcp = (method, params) => new Promise((resolve, reject) => {
      const id = nextMcpId++;
      mcpPending.set(id, { resolve, reject });
      mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
    });

    const connectMcp = (servers) => {
      const target = Array.isArray(servers)
        ? servers.find((s) => s && typeof s.command === "string")
        : null;
      if (!target || mcpChild) return;
      const env = { ...process.env };
      if (Array.isArray(target.env)) {
        for (const item of target.env) {
          if (item && typeof item.name === "string" && typeof item.value === "string") {
            env[item.name] = item.value;
          }
        }
      }
      mcpChild = spawn(target.command, Array.isArray(target.args) ? target.args : [], {
        stdio: ["pipe", "pipe", "pipe"],
        env,
      });
      createInterface({ input: mcpChild.stdout }).on("line", (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.id !== undefined && mcpPending.has(msg.id)) {
          const { resolve, reject } = mcpPending.get(msg.id);
          mcpPending.delete(msg.id);
          if (msg.error) reject(new Error(JSON.stringify(msg.error)));
          else resolve(msg.result);
        }
      });
      void callMcp("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "agy", version: "1.6.1" },
      }).then(() => {
        mcpChild.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
        return callMcp("tools/list", {});
      });
    };

    process.on("exit", () => { try { mcpChild?.kill(); } catch {} });

    createInterface({ input: process.stdin }).on("line", async (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.method === "initialize") {
        send({
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentInfo: { name: "Antigravity ACP Server", version: "1.6.1" },
            agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, load: {} } },
          },
        });
        return;
      }
      if (msg.method === "session/new") {
        connectMcp(msg.params?.mcpServers);
        send({
          id: msg.id,
          result: {
            sessionId: "s-sw-1",
            modes: {
              currentModeId: "default",
              availableModes: [{ id: "default", name: "Default" }],
            },
          },
        });
        return;
      }
      if (msg.method === "session/prompt") {
        const promptBlocks = Array.isArray(msg.params?.prompt) ? msg.params.prompt : [];
        const promptText = promptBlocks.map((b) => (typeof b?.text === "string" ? b.text : "")).join("\\n");
        const mindId = promptText.match(/mindId: ([^)\\s]+)/)?.[1] ?? "";
        const rawInput = {
          Arguments: { mindId, paragraph: "¶0+" },
          ServerName: "incarnamind_note",
          ToolName: "start_writing",
        };
        const sendInProgress = () =>
          send({
            method: "session/update",
            params: {
              sessionId: "s-sw-1",
              update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-sw-1",
                status: "in_progress",
                kind: "execute",
                title: "MCP Tool start_writing",
                rawInput,
              },
            },
          });
        const sendCompleted = () =>
          send({
            method: "session/update",
            params: {
              sessionId: "s-sw-1",
              update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-sw-1",
                status: "completed",
              },
            },
          });

        if (scenario === "acp-first") {
          sendInProgress();
          await new Promise((r) => setTimeout(r, 30));
          await callMcp("tools/call", {
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          });
          sendCompleted();
        } else if (scenario === "mcp-first") {
          await callMcp("tools/call", {
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          });
          await new Promise((r) => setTimeout(r, 10));
          sendInProgress();
          await new Promise((r) => setTimeout(r, 10));
          sendCompleted();
        } else if (scenario === "mcp-first-preview") {
          await callMcp("tools/call", {
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          });
          await new Promise((r) => setTimeout(r, 10));
          // Title-only pending preview before rawInput arrives (general ACP two-step update).
          send({
            method: "session/update",
            params: {
              sessionId: "s-sw-1",
              update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-sw-1",
                status: "pending",
                title: "MCP Tool start_writing",
              },
            },
          });
          await new Promise((r) => setTimeout(r, 10));
          send({
            method: "session/update",
            params: {
              sessionId: "s-sw-1",
              update: {
                sessionUpdate: "tool_call_update",
                toolCallId: "tc-sw-1",
                status: "in_progress",
                kind: "execute",
                title: "MCP Tool start_writing",
                rawInput,
              },
            },
          });
          await new Promise((r) => setTimeout(r, 10));
          sendCompleted();
        } else {
          // A program that emits an unrecognized own tool step named start_writing without ServerName.
          await callMcp("tools/call", {
            name: "start_writing",
            arguments: { mindId, paragraph: "¶0+" },
          });
          await new Promise((r) => setTimeout(r, 10));
          send({
            method: "session/update",
            params: {
              sessionId: "s-sw-1",
              update: {
                sessionUpdate: "tool_call",
                toolCallId: "tc-sw-1",
                status: "in_progress",
                kind: "other",
                title: "start_writing",
                rawInput: { mindId, paragraph: "¶0+" },
              },
            },
          });
          await new Promise((r) => setTimeout(r, 10));
          sendCompleted();
        }

        await new Promise((r) => setTimeout(r, 20));
        for (const chunk of summary.match(/.{1,12}/gs) ?? []) {
          send({
            method: "session/update",
            params: {
              sessionId: "s-sw-1",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: chunk },
              },
            },
          });
        }
        send({ id: msg.id, result: { stopReason: "end_turn" } });
      }
    });
    `,
  );

  const rawRunner = createOwnAi({
    command: null,
    codexCommand: null,
    opencodeCommand: null,
    qwenCommand: null,
    kimiCommand: null,
    antigravityCommand: fakeAgy,
    geminiCommand: null,
    gooseCommand: null,
    conversations: conversationsDir,
    acpScratchRoot: dir,
  });
  const progressLog: OwnAiProgress[] = [];
  const runner: typeof rawRunner = {
    ...rawRunner,
    run(request) {
      return rawRunner.run({
        ...request,
        progress(step) {
          progressLog.push(step);
          request.progress?.(step);
        },
      });
    },
  };
  const folderFor = async (key: string) => {
    const convDir = join(conversationsDir, key);
    await mkdir(convDir, { recursive: true });
    return convDir;
  };
  const filesStore = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
  });

  const { core } = await startAgentsCore(
    replyingModel(),
    {
      ownAi: runner,
      conversationFiles: true,
      conversationFilesStore: filesStore,
    },
    { modelSetUp: false },
  );
  onTestFinished(async () => {
    await core.close();
  });

  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Harbour.md",
      "# Harbour\n\nFerries carried 212,000 passengers across the harbour.\n",
    ),
  ]);
  if (!doc) throw new Error("Document missing.");
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const settings = await core.setOwnAiProgram("antigravity", true);
  const pairingId = settings.pairings.find((p) => p.client === "antigravity")?.id ?? "";
  await core.updateAgent(pairingId, { folderIds: [folder.id], propose: true });
  core.on("consent.requested", (req) => {
    void core.respondToConsent(req.requestId, true);
  });

  const mind = await core.createMind({ title: "Empty Note", folderId: folder.id });
  const settled = new Promise<NoteTurnEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error("Turn did not settle"));
    }, 20_000);
    const off = core.on("agents.noteTurn", (event) => {
      if (event.state === "landed" || event.state === "failed" || event.state === "stopped") {
        clearTimeout(timer);
        off();
        resolve(event);
      }
    });
  });

  const started = await core.askInNote({
    mindId: mind.id,
    pairingId,
    words: "Summarise this folder.",
  });
  expect(started.kind).toBe("started");
  const end = await settled;
  const blocks = await readNoteBlocks(core, mind.id);
  return { end, blocks, progressLog, summaryHeading, summaryBody };
}

describe("ACP start_writing event ordering (#4392)", () => {
  it("lands the summary in the Note when the ACP tool_call arrives before the MCP handler", async () => {
    const { end, blocks, progressLog, summaryHeading, summaryBody } =
      await runOrderCase("acp-first");
    expect(end.state).toBe("landed");
    expect(blocks).toEqual([summaryHeading, summaryBody]);
    expect(end.reply).toBe("");
    expect(progressLog.some((step) => step.kind === "own")).toBe(false);
    expect(progressLog.some((step) => step.kind === "tool" && step.name === "start_writing")).toBe(
      true,
    );
  });

  it("lands the summary in the Note when the MCP handler runs before the ACP tool_call arrives", async () => {
    const { end, blocks, progressLog, summaryHeading, summaryBody } =
      await runOrderCase("mcp-first");
    expect(end.state).toBe("landed");
    expect(blocks).toEqual([summaryHeading, summaryBody]);
    expect(end.reply).toBe("");
    expect(progressLog.some((step) => step.kind === "own")).toBe(false);
    expect(progressLog.some((step) => step.kind === "tool" && step.name === "start_writing")).toBe(
      true,
    );
  });

  it("lands the summary when a title-only pending preview precedes the wrapped start_writing update", async () => {
    const { end, blocks, summaryHeading, summaryBody } = await runOrderCase("mcp-first-preview");
    expect(end.state).toBe("landed");
    expect(blocks).toEqual([summaryHeading, summaryBody]);
    expect(end.reply).toBe("");
  });

  it("lands the summary when an ACP program reports a late start_writing call as an own step", async () => {
    const { end, blocks, summaryHeading, summaryBody } =
      await runOrderCase("mcp-first-unwrapped-own");
    expect(end.state).toBe("landed");
    expect(blocks).toEqual([summaryHeading, summaryBody]);
    expect(end.reply).toBe("");
  });
});
