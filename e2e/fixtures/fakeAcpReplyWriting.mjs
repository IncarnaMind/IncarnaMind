// Deterministic ACP v1 stand-in for real-window reply-stream Note writing tests (#4392).
// Connects to the session's MCP server, calls read_mind + start_writing, and streams reply text
// via ACP agent_message_chunk notifications gated by "<scenarioFile>.step".
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const scenarioFile = process.env.INCARNAMIND_REPLY_WRITE_SCENARIO_FILE ?? "";
const readOr = (path, fallback) => {
  try {
    return readFileSync(path, "utf8").trim() || fallback;
  } catch {
    return fallback;
  }
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);

let mcpClient = null;
let activeCancel = null;

async function ensureMcp(servers) {
  if (mcpClient) return mcpClient;
  const target = Array.isArray(servers)
    ? servers.find((s) => s && typeof s.command === "string")
    : null;
  if (!target) throw new Error("No stdio MCP server passed in session/new.");
  const env = { ...process.env };
  if (Array.isArray(target.env)) {
    for (const pair of target.env) {
      if (pair && typeof pair.name === "string" && typeof pair.value === "string") {
        env[pair.name] = pair.value;
      }
    }
  }
  const client = new Client({ name: "fake-acp-reply-writing", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: target.command,
      args: Array.isArray(target.args) ? target.args : [],
      env,
      stderr: "pipe",
    }),
  );
  await client.listTools();
  mcpClient = client;
  return client;
}

async function closeMcp() {
  const client = mcpClient;
  mcpClient = null;
  if (client) await client.close().catch(() => {});
}

process.on("exit", () => {
  void closeMcp();
});

const emitChunk = (sessionId, text) =>
  send({
    method: "session/update",
    params: {
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      },
    },
  });

async function runPrompt(msg) {
  const sessionId = msg.params?.sessionId ?? "acp-reply-write-1";
  const promptBlocks = Array.isArray(msg.params?.prompt) ? msg.params.prompt : [];
  const promptText = promptBlocks
    .map((b) => (typeof b?.text === "string" ? b.text : ""))
    .join("\n");
  const scenario = JSON.parse(readFileSync(scenarioFile, "utf8"));
  const frontMindId = promptText.match(/mindId:\s*([^\s)]+)/)?.[1] ?? "";
  const mindId = scenario.mindId || frontMindId;

  const cancelState = { cancelled: false };
  activeCancel = cancelState;

  const waitGate = async (step) => {
    while (!cancelState.cancelled && Number(readOr(`${scenarioFile}.step`, "0")) < step) {
      await sleep(30);
    }
    return !cancelState.cancelled;
  };

  try {
    if (!mcpClient) throw new Error("MCP client was not connected before session/prompt.");
    let version = "";
    if (scenario.readFirst !== false) {
      const read = await mcpClient.callTool({
        name: "read_mind",
        arguments: { mindId, named: true },
      });
      const content = read.structuredContent;
      if (content && typeof content.version === "string") version = content.version;
    }

    const startArgs = {
      mindId,
      ...(version ? { version } : {}),
      ...(typeof scenario.paragraph === "string" ? { paragraph: scenario.paragraph } : {}),
    };
    const started = await mcpClient.callTool({ name: "start_writing", arguments: startArgs });
    if (started.isError) {
      const errText = (started.content ?? []).map((c) => c?.text ?? "").join(" ");
      throw new Error(`start_writing failed: ${errText}`);
    }

    for (const stage of scenario.stages ?? []) {
      if (typeof stage.waitStep === "number") {
        const ok = await waitGate(stage.waitStep);
        if (!ok) break;
      }
      for (const chunk of stage.chunks ?? []) {
        if (cancelState.cancelled) break;
        emitChunk(sessionId, chunk);
        if (stage.delayMs) await sleep(stage.delayMs);
      }
      if (cancelState.cancelled) break;
    }

    if (!cancelState.cancelled && typeof scenario.finishStep === "number") {
      await waitGate(scenario.finishStep);
    }

    if (cancelState.cancelled && scenario.finishAfterCancel) {
      if (typeof scenario.afterCancelChunk === "string" && scenario.afterCancelChunk !== "") {
        emitChunk(sessionId, scenario.afterCancelChunk);
      }
      send({ id: msg.id, result: { stopReason: "end_turn" } });
      return;
    }

    send({
      id: msg.id,
      result: { stopReason: cancelState.cancelled ? "cancelled" : "end_turn" },
    });
  } catch (error) {
    send({
      id: msg.id,
      error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
    });
  } finally {
    if (activeCancel === cancelState) activeCancel = null;
  }
}

let sessionSeq = 0;

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.method === "initialize") {
    send({
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: "FakeACP", version: "1.0.0" },
      },
    });
    return;
  }
  if (
    msg.method === "session/new" ||
    msg.method === "session/load" ||
    msg.method === "session/resume"
  ) {
    sessionSeq += 1;
    const sessionId =
      typeof msg.params?.sessionId === "string"
        ? msg.params.sessionId
        : `acp-reply-write-${sessionSeq}`;
    void ensureMcp(msg.params?.mcpServers)
      .then(() => send({ id: msg.id, result: { sessionId } }))
      .catch((error) =>
        send({
          id: msg.id,
          error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
        }),
      );
    return;
  }
  if (msg.method === "session/cancel") {
    if (activeCancel) activeCancel.cancelled = true;
    return;
  }
  if (msg.method === "session/prompt") {
    void runPrompt(msg);
  }
});
