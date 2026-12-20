// Scripted Claude Code CLI stand-in for turning a cited Note into a report while keeping its Citations.
// Speaks Claude Code stream-json + MCP stdio protocol, reading the Note with `read_mind({ named: true })`,
// preserving its minted `[cite:...]` tokens in `create_mind` and the reply.

import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const args = process.argv.slice(2);
const DRIVER_MODEL = "claude-sonnet-5-5";
const MODELS = [
  {
    value: "default",
    resolvedModel: DRIVER_MODEL,
    displayName: "Default (recommended)",
    description: `${DRIVER_MODEL} · Best for everyday tasks`,
  },
];

if (args[0] === "--version") {
  console.log("2.1.331 (Claude Code)");
  process.exit(0);
}
if (args[0] === "auth") {
  console.log(JSON.stringify({ loggedIn: true }));
  process.exit(0);
}
if (args[0] === "purge") process.exit(0);

const say = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
let permission = "default";
const replay = args.includes("--replay-user-messages");

const serverOf = () => {
  const at = args.indexOf("--mcp-config");
  return JSON.parse(readFileSync(args[at + 1] ?? "", "utf8")).mcpServers.incarnamind;
};

createInterface({ input: process.stdin }).on("line", async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.type === "control_request") {
    if (msg.request?.subtype === "initialize") {
      say({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: msg.request_id,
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
    if (msg.request?.subtype === "set_permission_mode") {
      permission = msg.request.mode ?? permission;
      say({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: msg.request_id,
          response: { mode: permission },
        },
      });
      return;
    }
    say({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: msg.request_id,
        response: { effective: { disableAllHooks: true }, sources: [] },
      },
    });
    return;
  }
  if (msg.type !== "user") return;
  if (replay) say({ type: "user", message: msg.message, isReplay: true });

  const prompt = String(msg.message?.content ?? "");
  const mindId = prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
  const agent = new Client({ name: "citation-report-driver", version: "1.0.0" });
  let transport = null;
  let outcome;
  try {
    transport = new StdioClientTransport({ ...serverOf(), stderr: "pipe" });
    await agent.connect(transport);
    const { tools } = await agent.listTools();
    say({
      type: "system",
      subtype: "init",
      model: DRIVER_MODEL,
      session_id: "citation-report-session",
      permissionMode: permission,
      tools: tools.map((t) => `mcp__incarnamind__${t.name}`),
      mcp_servers: [{ name: "incarnamind", status: "connected" }],
    });

    const callTool = async (name, toolArgs) => {
      const id = `toolu_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      say({
        type: "assistant",
        message: {
          content: [{ type: "tool_use", id, name: `mcp__incarnamind__${name}`, input: toolArgs }],
        },
      });
      const res = await agent.callTool({ name, arguments: toolArgs });
      say({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: id,
              content: JSON.stringify(res.structuredContent ?? res.content ?? {}),
            },
          ],
        },
      });
      return res.structuredContent;
    };

    const asked =
      prompt.match(/the User's request:\s*([^\n]*)/)?.[1]?.trim() ??
      prompt.trim().split("\n").at(-1) ??
      "";
    let reply = "Done.";
    if (/turn this note into a report/i.test(asked)) {
      const read = await callTool("read_mind", { mindId, named: true });
      const markdown = String(read?.markdown ?? "");
      const token = markdown.match(/\[cite:[a-z0-9]{8}\]/)?.[0] ?? "";
      const reportText = `## Tides Report\n\nSpring tides happen at new moon and at full moon ${token}.`;
      await callTool("create_mind", { title: "Tides report", markdown: reportText });
      reply = reportText;
      say({ type: "assistant", message: { content: [{ type: "text", text: reply }] } });
    } else {
      const read = await callTool("read_passages", { documentId: "Tides", cited: true });
      const passages = Array.isArray(read?.passages) ? read.passages : [];
      const match =
        passages.find((p) => String(p.text ?? "").includes("Spring tides happen")) ?? passages[0];
      const text = String(match?.text ?? "");
      const before = text.includes("Spring tides happen")
        ? text.slice(0, text.indexOf("Spring tides happen"))
        : text;
      const handle =
        before.match(/\[:\d+\.\d+[a-z]{2}\]/g)?.at(-1) ??
        text.match(/\[:\d+\.\d+[a-z]{2}\]/)?.[0] ??
        "";
      const written = `Spring tides occur at new moon and full moon ${handle}.`;
      const current = await callTool("read_mind", { mindId, named: true });
      await callTool("propose_changes", {
        mindId,
        ...(current?.version ? { version: current.version } : {}),
        changes: [{ paragraph: "¶0+", text: written }],
      });
      reply = "Added the spring tides note with its Citation.";
      say({ type: "assistant", message: { content: [{ type: "text", text: reply }] } });
    }

    outcome = { subtype: "success", is_error: false, result: reply };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    outcome = { subtype: "error", is_error: true, result: message };
  } finally {
    await agent.close().catch(() => undefined);
    await transport?.close().catch(() => undefined);
  }
  say({ type: "result", ...outcome });
});
