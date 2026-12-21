// Deterministic Claude Code stand-in for real-window chat reply streaming tests.
// Speaks Claude Code's stream-json + partial-messages + MCP stdio protocol, driven by a
// JSON scenario file named by INCARNAMIND_STREAM_REPLY_FILE and gated by "<file>.step".

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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

const scenarioFile = process.env.INCARNAMIND_STREAM_REPLY_FILE ?? "";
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
  while (Number(readOr(`${scenarioFile}.step`, "0")) < n) await sleep(30);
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

const permission = "default";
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
  await runTurn();
});

function pickMirroredFile(query) {
  const indexPath = join(process.cwd(), "library", "INDEX.txt");
  if (!existsSync(indexPath)) return null;
  const index = readFileSync(indexPath, "utf8");
  const paths = [...index.matchAll(/^- ([^|\n]+?)\s*\|/gm)].map((m) => m[1].trim());
  const firstWord = String(query ?? "")
    .trim()
    .split(/\s+/)[0]
    ?.toLowerCase();
  const rel =
    paths.find((p) => {
      const full = join(process.cwd(), p);
      return (
        existsSync(full) &&
        firstWord &&
        readFileSync(full, "utf8").toLowerCase().includes(firstWord)
      );
    }) ?? paths[0];
  return rel ? join(process.cwd(), rel) : null;
}

async function runTurn() {
  const scenario = JSON.parse(readFileSync(scenarioFile, "utf8"));
  const agent = new Client({ name: "fake-claude-streaming-reply", version: "1.0.0" });
  const transport = new StdioClientTransport({ ...serverOf(), stderr: "pipe" });
  await agent.connect(transport);
  try {
    const { tools } = await agent.listTools();
    say({
      type: "system",
      subtype: "init",
      model: "claude-sonnet-5-5",
      session_id: "fake-stream-reply-session",
      permissionMode: permission,
      tools: tools.map((tool) => `mcp__incarnamind__${tool.name}`),
      mcp_servers: [{ name: "incarnamind", status: "connected" }],
    });

    const mirrored = pickMirroredFile(scenario.query);
    if (mirrored) {
      const id = "read-mirrored-1";
      say({
        type: "assistant",
        message: {
          content: [{ type: "tool_use", id, name: "Read", input: { file_path: mirrored } }],
        },
      });
      say({
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: id, content: readFileSync(mirrored, "utf8") },
          ],
        },
      });
    }
    const h1 = "[:1.1ab]";
    const h2 = "[:1.2cd]";
    const expand = (chunk) =>
      chunk
        .replaceAll("{{H1_HEAD}}", h1.slice(0, 5))
        .replaceAll("{{H1_TAIL}}", h1.slice(5))
        .replaceAll("{{H1}}", h1)
        .replaceAll("{{H2}}", h2);

    say({
      type: "stream_event",
      event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    });

    let full = "";
    for (const stage of scenario.stages) {
      if (typeof stage.waitStep === "number") await gate(stage.waitStep);
      for (const rawChunk of stage.chunks) {
        const text = expand(rawChunk);
        full += text;
        say({
          type: "stream_event",
          event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
        });
        if (stage.delayMs) await sleep(stage.delayMs);
      }
    }

    if (typeof scenario.finishStep === "number") await gate(scenario.finishStep);
    say({ type: "stream_event", event: { type: "content_block_stop", index: 0 } });
    say({ type: "assistant", message: { content: [{ type: "text", text: full }] } });
    say({ type: "result", subtype: "success", is_error: false, result: full });
  } finally {
    await agent.close().catch(() => {});
  }
}
