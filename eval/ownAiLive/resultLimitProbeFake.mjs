#!/usr/bin/env node
/**
 * Dry-run ACP v1 stand-in for `resultLimitProbe.ts` (#4339).
 *
 * Connects to the real `resultLimitProbeMcp.mjs` server attached in `session/new`, calls the
 * requested probe tool over stdio MCP, simulates a host truncation rule configured via env vars,
 * emits ACP `session/update` (`tool_call`, `tool_call_update`, `agent_message_chunk`), and replies
 * using only what survived the simulated cut.
 *
 * A request carrying its payload as a preloaded Transcript (#4341) is held to a simulated request
 * limit instead: over it, the stand-in refuses the request or keeps only its head. With
 * `--claude-cli` it speaks Claude Code's stream-json on stdin and stdout rather than ACP.
 */
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const cutLimit = Number(process.env.PROBE_FAKE_CUT_LIMIT ?? "10000");
const cutUnit = process.env.PROBE_FAKE_CUT_UNIT === "chars" ? "chars" : "bytes";
const countStructured = process.env.PROBE_FAKE_COUNT_STRUCTURED === "1";
const keepAmount = Number(process.env.PROBE_FAKE_KEEP ?? String(Math.max(1024, cutLimit - 240)));
const requestLimit = Number(process.env.PROBE_FAKE_REQUEST_LIMIT ?? "Infinity");
const requestOver = process.env.PROBE_FAKE_REQUEST_OVER === "cut" ? "cut" : "refuse";

const sessions = new Map();
let sessionSeq = 0;

const send = (message) => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};

function measureUnit(text) {
  return cutUnit === "chars" ? text.length : Buffer.byteLength(text, "utf8");
}

function sliceToBytes(text, maxBytes) {
  let out = "";
  let bytes = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out;
}

function sliceToUnit(text, maxAmount) {
  return cutUnit === "chars" ? text.slice(0, maxAmount) : sliceToBytes(text, maxAmount);
}

async function openMcpClient(serverSpec) {
  const env = { ...process.env };
  if (Array.isArray(serverSpec.env)) {
    for (const pair of serverSpec.env) {
      if (pair && typeof pair.name === "string" && typeof pair.value === "string") {
        env[pair.name] = pair.value;
      }
    }
  }
  const transport = new StdioClientTransport({
    command: serverSpec.command,
    args: Array.isArray(serverSpec.args) ? serverSpec.args : [],
    env,
    stderr: "pipe",
  });
  const client = new Client({ name: "result-limit-probe-fake", version: "1.0.0" });
  await client.connect(transport);
  await client.listTools();
  return client;
}

/** The reply to a request carrying its payload, or the refusal a program gives one over its limit. */
function answerRequest(promptText) {
  const bytes = Buffer.byteLength(promptText, "utf8");
  if (bytes > requestLimit && requestOver === "refuse") {
    return { error: `Prompt is too long: ${bytes} bytes > ${requestLimit} maximum` };
  }
  // A request's limit is in bytes whatever unit tool results are cut in.
  const seen = bytes > requestLimit ? sliceToBytes(promptText, requestLimit) : promptText;
  const caseId = promptText.match(/"caseId"\s*:\s*"([^"]+)"/)?.[1] ?? "";
  const marker = (name) => seen.match(new RegExp(`${name}_[A-Z0-9_]+`))?.[0] ?? null;
  return {
    reply: JSON.stringify({
      caseId,
      start: marker("START"),
      middle: marker("MIDDLE"),
      end: marker("END"),
    }),
  };
}

const isRequest = (promptText) => promptText.includes("<preloaded-transcript-data>");

async function handlePrompt(requestId, params) {
  const sessionId = params?.sessionId;
  const session = sessions.get(sessionId);
  if (!session) {
    send({
      jsonrpc: "2.0",
      id: requestId,
      error: { code: -32602, message: `Unknown sessionId: ${String(sessionId)}` },
    });
    return;
  }
  const blocks = Array.isArray(params?.prompt) ? params.prompt : [];
  const promptText = blocks.map((each) => (typeof each?.text === "string" ? each.text : "")).join("\n");
  if (isRequest(promptText)) {
    const answer = answerRequest(promptText);
    if (answer.error) {
      send({ jsonrpc: "2.0", id: requestId, error: { code: -32000, message: answer.error } });
      return;
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer.reply } },
      },
    });
    send({ jsonrpc: "2.0", id: requestId, result: { stopReason: "end_turn" } });
    return;
  }
  const toolMatch = promptText.match(/`(probe_result_(?:text|structured))`/);
  const caseMatch = promptText.match(/"caseId"\s*:\s*"([^"]+)"/);
  const toolName = toolMatch?.[1] ?? "probe_result_text";
  const caseId = caseMatch?.[1] ?? "";
  const toolCallId = `tc-${sessionId}-1`;

  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId,
      update: {
        sessionUpdate: "tool_call",
        toolCallId,
        title: `Run mcp_incarnamind_note_${toolName}`,
        kind: "other",
        status: "in_progress",
        rawInput: { caseId },
      },
    },
  });

  const mcpResult = await session.client.callTool({
    name: toolName,
    arguments: { caseId },
  });

  const textParts = Array.isArray(mcpResult.content)
    ? mcpResult.content.map((part) => (part && typeof part.text === "string" ? part.text : ""))
    : [];
  const rawText = textParts.join("\n");
  const structuredText =
    countStructured && mcpResult.structuredContent !== undefined
      ? JSON.stringify(mcpResult.structuredContent)
      : "";
  const measuredSize = measureUnit(rawText) + (structuredText ? measureUnit(structuredText) : 0);

  let deliveredText = rawText;
  if (measuredSize > cutLimit) {
    const kept = sliceToUnit(rawText, keepAmount);
    deliveredText = `The tool's output was truncated due to being too long. Full output saved to /tmp/fake-antigravity-spilled/${caseId}.txt\n\n${kept}`;
  }

  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId,
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        rawOutput: deliveredText,
      },
    },
  });

  const startMatch = deliveredText.match(/START_[A-Z0-9_]+/);
  const endMatch = deliveredText.match(/END_[A-Z0-9_]+/);
  const truncatedNotice = /truncated due to being too long/i.test(deliveredText);
  const replyJson = JSON.stringify({
    caseId,
    start: startMatch?.[0] ?? null,
    end: endMatch?.[0] ?? null,
    truncatedNotice,
  });

  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: replyJson },
      },
    },
  });

  send({
    jsonrpc: "2.0",
    id: requestId,
    result: { stopReason: "end_turn" },
  });
}

function serveClaudeCli() {
  send({ type: "system", subtype: "init", model: "fake-model", claude_code_version: "0.0.0-dry-run" });
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message?.type !== "user") return;
    const content = message.message?.content;
    const promptText =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n")
          : "";
    const answer = answerRequest(promptText);
    if (answer.error) {
      send({ type: "result", subtype: "success", is_error: true, result: answer.error, num_turns: 1 });
      return;
    }
    send({
      type: "assistant",
      message: { id: "msg-fake-1", content: [{ type: "text", text: answer.reply }] },
    });
    send({ type: "result", subtype: "success", is_error: false, result: answer.reply, num_turns: 1 });
  });
  lines.on("close", () => process.exit(0));
}

if (process.argv.includes("--claude-cli")) serveClaudeCli();
else serveAcp();

function serveAcp() {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      return;
    }
    const method = message.method;
    const id = message.id;

    if (method === "initialize") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "fake-antigravity", version: "0.0.0-dry-run" },
          agentCapabilities: {},
        },
      });
      return;
    }

    if (method === "session/new") {
      void (async () => {
        try {
          const mcpServers = Array.isArray(message.params?.mcpServers) ? message.params.mcpServers : [];
          const serverSpec = mcpServers[0];
          const client = serverSpec ? await openMcpClient(serverSpec) : null;
          const sessionId = `fake-sess-${++sessionSeq}`;
          sessions.set(sessionId, { client });
          send({
            jsonrpc: "2.0",
            id,
            result: {
              sessionId,
              models: {
                currentModelId: "fake-model",
                availableModels: [{ modelId: "fake-model", name: "Dry-run Fake Model" }],
              },
            },
          });
        } catch (error) {
          send({
            jsonrpc: "2.0",
            id,
            error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
          });
        }
      })();
      return;
    }

    if (method === "session/prompt") {
      void handlePrompt(id, message.params).catch((error) => {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
        });
      });
    }
  });

  rl.on("close", () => {
    void Promise.all(
      [...sessions.values()].map((s) => s.client?.close().catch(() => undefined)),
    ).then(() => process.exit(0));
  });
}
