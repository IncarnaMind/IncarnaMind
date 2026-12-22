// Minimal cross-platform Claude Code stand-in for e2e/selectionNestedApply.spec.ts (#4921).
import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const args = process.argv.slice(2);
const planFile = process.env.INCARNAMIND_TEST_SELECTION_PLAN_FILE ?? "";

if (args[0] === "--version") {
  process.stdout.write("2.1.331 (Claude Code)\n");
  process.exit(0);
}
if (args[0] === "auth") {
  if (args.includes("--json")) process.stdout.write('{"loggedIn":true}\n');
  process.exit(0);
}
if (args[0] === "purge") process.exit(0);

const MODELS = [
  {
    value: "default",
    resolvedModel: "claude-sonnet-5-5",
    displayName: "Default (recommended)",
    description: "Sonnet 5.5",
  },
];

const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

const serverOf = () => {
  const at = args.indexOf("--mcp-config");
  return JSON.parse(readFileSync(args[at + 1] ?? "", "utf8")).mcpServers.incarnamind;
};

function findParagraphName(markdown, needle, occurrence = 0) {
  const matches = [];
  for (const line of markdown.split("\n")) {
    if (line.trimStart().startsWith("|")) {
      for (const cell of line.split("|")) {
        if (!cell.includes(needle)) continue;
        const name = cell.match(/¶\d+/)?.[0];
        if (name) matches.push(name);
      }
    } else if (line.includes(needle)) {
      const name = line.match(/¶\d+/)?.[0];
      if (name) matches.push(name);
    }
  }
  return matches[occurrence] ?? null;
}

const replay = args.includes("--replay-user-messages");

createInterface({ input: process.stdin }).on("line", async (line) => {
  if (line.trim() === "") return;
  const message = JSON.parse(line);
  if (message.type === "control_request") {
    const subtype = message.request?.subtype;
    say({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: message.request_id,
        response:
          subtype === "initialize"
            ? {
                models: MODELS,
                current_permission_mode: "default",
                hooks_applied: true,
                hook_on_failure_supported: true,
              }
            : {},
      },
    });
    return;
  }
  if (message.type !== "user") return;
  if (replay) say({ type: "user", message: message.message, isReplay: true });
  const content = message.message?.content;
  const prompt =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n")
        : "";
  const mindId = prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
  say({ type: "system", subtype: "init", session_id: "sess-nested-1", model: "claude-sonnet-5-5" });

  const plan = JSON.parse(readFileSync(planFile, "utf8"));
  const server = serverOf();
  const agent = new Client({ name: "fake-selection-nested", version: "1.0.0" });
  try {
    await agent.connect(
      new StdioClientTransport({
        command: server.command,
        args: server.args,
        env: { ...process.env, ...(server.env ?? {}) },
        stderr: "pipe",
      }),
    );
    const read = (await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }))
      .structuredContent;
    const changes = plan.changes.map((each) => ({
      paragraph: findParagraphName(read.markdown, each.find, each.occurrence ?? 0) ?? "¶99",
      ...(each.remove ? { remove: true } : { text: each.text }),
    }));
    const res = await agent.callTool({
      name: "propose_changes",
      arguments: { mindId, version: read.version, changes },
    });
    writeFileSync(
      `${planFile}.result`,
      JSON.stringify({ isError: res.isError ?? false, result: res.structuredContent ?? null }),
    );
  } finally {
    await agent.close().catch(() => undefined);
  }
  say({
    type: "result",
    subtype: "success",
    is_error: false,
    result: plan.reply ?? "Done.",
  });
});
