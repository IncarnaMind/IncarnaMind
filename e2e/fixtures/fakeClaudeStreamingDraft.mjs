// Deterministic Claude Code stand-in for real-window streamed Note draft tests (#4046).
// Speaks Claude Code's exact stream-json + partial-messages + MCP stdio protocol, driven by a
// JSON scenario file named by INCARNAMIND_STREAM_SCENARIO_FILE and gated by "<file>.step".

import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("2.1.330 (Claude Code)");
  process.exit(0);
}
if (args[0] === "auth") process.exit(0);
if (args[0] === "purge") process.exit(0);

const scenarioFile = process.env.INCARNAMIND_STREAM_SCENARIO_FILE ?? "";
const readOr = (path, fallback) => {
  try {
    return readFileSync(path, "utf8").trim() || fallback;
  } catch {
    return fallback;
  }
};
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const gate = async (n) => {
  while (Number(readOr(`${scenarioFile}.step`, "0")) < n) await sleep(40);
};
const serverOf = () => {
  const at = args.indexOf("--mcp-config");
  return JSON.parse(readFileSync(args[at + 1] ?? "", "utf8")).mcpServers.incarnamind;
};

const MODELS = [
  {
    value: "default",
    resolvedModel: "claude-sonnet-5-5",
    displayName: "Default (recommended)",
    description: "Sonnet 5.5 · Best for everyday tasks",
  },
];

let permission = "default";
const replay = args.includes("--replay-user-messages");

createInterface({ input: process.stdin }).on("line", async (line) => {
  const message = JSON.parse(line);
  if (message.type === "control_request") {
    if (message.request?.subtype === "initialize") {
      say({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: message.request_id,
          response: {
            models: MODELS,
            current_permission_mode: permission,
            hooks_applied: true,
            hook_on_failure_supported: true,
          },
        },
      });
      return;
    }
    if (message.request?.subtype === "set_permission_mode") {
      permission = message.request.mode ?? permission;
      say({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: message.request_id,
          response: { mode: permission },
        },
      });
      return;
    }
    say({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: message.request_id,
        response: { effective: { disableAllHooks: true }, sources: [] },
      },
    });
    return;
  }
  if (message.type !== "user") return;
  if (replay) say({ type: "user", message: message.message, isReplay: true });
  await runTurn(message);
});

async function runTurn(message) {
  const scenario = JSON.parse(readFileSync(scenarioFile, "utf8"));
  const agent = new Client({ name: "fake-claude-streaming-draft", version: "1.0.0" });
  await agent.connect(new StdioClientTransport({ ...serverOf(), stderr: "pipe" }));
  const { tools } = await agent.listTools();
  say({
    type: "system",
    subtype: "init",
    model: "claude-sonnet-5-5",
    session_id: "fake-stream-session",
    permissionMode: permission,
    tools: tools.map((tool) => `mcp__incarnamind__${tool.name}`),
    mcp_servers: [{ name: "incarnamind", status: "connected" }],
  });

  const prompt = String(message.message?.content ?? "");
  const frontMindId = prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
  const mindId = scenario.targetMindId || frontMindId;

  let version = "v1";
  let matchedParagraph = "";
  if (scenario.readFirst !== false) {
    const read = (await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }))
      .structuredContent;
    if (read && typeof read.version === "string") version = read.version;
    if (scenario.paragraphMatch && typeof read?.markdown === "string") {
      for (const line of read.markdown.split("\n")) {
        if (line.includes(scenario.paragraphMatch)) {
          const hit = line.match(/^(¶\d+)/);
          if (hit) {
            matchedParagraph = hit[1];
            break;
          }
        }
      }
    }
  }

  let citeToken = "";
  if (scenario.citeDocId) {
    const readDoc = (
      await agent.callTool({
        name: "read_passages",
        arguments: { documentId: scenario.citeDocId },
      })
    ).structuredContent;
    const passage = Array.isArray(readDoc?.passages) ? readDoc.passages[0] : null;
    if (passage?.id && scenario.citeQuote) {
      const cited = (
        await agent.callTool({
          name: "cite",
          arguments: { citations: [{ passageId: passage.id, quote: scenario.citeQuote }] },
        })
      ).structuredContent;
      citeToken = Array.isArray(cited?.tokens) ? String(cited.tokens[0] ?? "") : "";
    }
  }

  // {{H1}} is the Document's first sentence handle; {{H1.start}} and {{H1.rest}} are it in two halves.
  const handles = {};
  if (scenario.handleDocId) {
    const read = (
      await agent.callTool({
        name: "read_passages",
        arguments: { documentId: scenario.handleDocId, cited: true },
      })
    ).structuredContent;
    const all = (read?.passages ?? []).flatMap(
      (each) => each.text.match(/\[:\d+\.\d+[a-z]{2}\]/g) ?? [],
    );
    all.forEach((handle, at) => {
      handles[`H${at + 1}`] = handle;
    });
    const [, second, third] = all;
    if (second && third) handles.LIST = `${second.slice(0, -1)}, .${third.split(".")[1]}`;
    for (const [name, whole] of Object.entries(handles)) {
      const cut = whole.indexOf(".") + 1;
      handles[`${name}.start`] = whole.slice(0, cut);
      handles[`${name}.rest`] = whole.slice(cut);
    }
  }

  const expand = (raw) =>
    raw
      .replaceAll("{{MIND_ID}}", mindId)
      .replaceAll("{{VERSION}}", version)
      .replaceAll("{{PARAGRAPH}}", matchedParagraph)
      .replaceAll("{{CITE}}", citeToken)
      .replace(
        /\{\{((?:H\d+|LIST)(?:\.start|\.rest)?)\}\}/g,
        (kept, name) => handles[name] ?? kept,
      );

  const expandChanges = (list) =>
    list.map((each) => ({
      ...each,
      ...(typeof each.paragraph === "string" ? { paragraph: expand(each.paragraph) } : {}),
      ...(typeof each.text === "string" ? { text: expand(each.text) } : {}),
    }));

  const part = (event) => say({ type: "stream_event", event });
  part({ type: "message_start", message: {} });
  const callIndex = 1;
  const callId = scenario.callId || "toolu_stream_1";
  part({
    type: "content_block_start",
    index: callIndex,
    content_block: {
      type: "tool_use",
      id: callId,
      name: "mcp__incarnamind__propose_changes",
      input: {},
    },
  });

  const emitDelta = (partial) =>
    part({
      type: "content_block_delta",
      index: callIndex,
      delta: { type: "input_json_delta", partial_json: partial },
    });

  for (const step of scenario.chunks ?? []) {
    if (typeof step.emit === "string") {
      emitDelta(expand(step.emit));
    } else if (typeof step.emitJsonText === "string") {
      const jsonFragment = JSON.stringify(expand(step.emitJsonText)).slice(1, -1);
      emitDelta(jsonFragment);
    } else if (typeof step.gate === "number") {
      await gate(step.gate);
    } else if (typeof step.sleepMs === "number") {
      await sleep(step.sleepMs);
    } else if (step.burst) {
      const { kind, count, delayMs = 2, unit = "", startIndex = 1 } = step.burst;
      for (let i = 0; i < count; i += 1) {
        const n = startIndex + i;
        const text =
          kind === "tableRows"
            ? `| Port ${n} | ${(n * 17).toLocaleString("en-US")} | ${n % 2 === 0 ? "On time" : "5m delay"} |\n`
            : kind === "paragraphs"
              ? `Paragraph ${n}: Ferry operations along channel ${n} remained steady across winter sailings.\n\n`
              : unit.replaceAll("{{I}}", String(n));
        emitDelta(JSON.stringify(text).slice(1, -1));
        if (delayMs > 0) await sleep(delayMs);
      }
    }
  }

  if (scenario.skipLand) {
    await gate(99);
  }

  part({ type: "content_block_stop", index: callIndex });
  const changes = expandChanges(scenario.changes ?? []);
  await agent.callTool({
    name: "propose_changes",
    arguments: { mindId, version, changes },
  });

  const reply = expand(scenario.reply || "Updated the note.");
  say({
    type: "assistant",
    message: { content: [{ type: "text", text: reply }] },
  });
  await agent.close();
  say({ type: "result", subtype: "success", is_error: false, result: reply });
}
