// Stands in for a custom ACP v1 program with NO modes in `session/new` (#4049):
// exercises picking "On its own" (auto-answering asks with 0 cards), switching back to "Asks first"
// (card on the next ask), and question-type asks (`interaction_*`) showing a card in both modes.
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const modeFile = process.env.INCARNAMIND_TEST_OWN_AI_MODE_FILE ?? "";
const beside = (name) => (modeFile ? join(dirname(modeFile), name) : "");
const modeNow = () => {
  if (!modeFile) return "";
  try {
    return readFileSync(modeFile, "utf8").trim();
  } catch {
    return "";
  }
};
const appendBeside = (name, value) => {
  const path = beside(name);
  if (path) appendFileSync(path, `${JSON.stringify(value)}\n`);
};

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);

let mcpChild = null;
const connectMcp = (servers) => {
  const target = Array.isArray(servers)
    ? servers.find((s) => s && typeof s.command === "string")
    : null;
  if (!target || mcpChild) return;
  const env = { ...process.env };
  if (Array.isArray(target.env)) {
    for (const pair of target.env) {
      if (pair && typeof pair.name === "string" && typeof pair.value === "string") {
        env[pair.name] = pair.value;
      }
    }
  }
  const child = spawn(target.command, Array.isArray(target.args) ? target.args : [], {
    env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  mcpChild = child;
  const lines = createInterface({ input: child.stdout });
  let initialized = false;
  lines.on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!initialized && msg.id === 1 && msg.result) {
      initialized = true;
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      );
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`,
      );
    }
  });
  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "fake-custom", version: "1.0.0" },
      },
    })}\n`,
  );
};

process.on("exit", () => {
  try {
    mcpChild?.kill();
  } catch {
    // Ignore already exited child.
  }
});

// Real Antigravity 1.5.20 ask option shape (allow_once "Allow" + reject_once "Deny").
const OPTIONS = [
  { optionId: "allow", kind: "allow_once", name: "Allow" },
  { optionId: "deny", kind: "reject_once", name: "Deny" },
];

let promptId = null;
let askSeq = 0;

const finishPrompt = (reply) => {
  if (promptId === null) return;
  const id = promptId;
  promptId = null;
  send({
    method: "session/update",
    params: {
      sessionId: "custom-s-1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: reply },
      },
    },
  });
  send({ id, result: { stopReason: "end_turn" } });
};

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
        agentInfo: { name: "MyTool", version: "1.0.0" },
      },
    });
    return;
  }
  if (
    msg.method === "session/new" ||
    msg.method === "session/load" ||
    msg.method === "session/resume"
  ) {
    connectMcp(msg.params?.mcpServers);
    // Intentionally omit `modes` and `configOptions`: a program with no ACP modes.
    send({ id: msg.id, result: { sessionId: "custom-s-1" } });
    return;
  }
  if (msg.method === "session/prompt") {
    promptId = msg.id;
    const scenario = modeNow();
    if (scenario === "shell-ask") {
      askSeq += 1;
      send({
        id: 700 + askSeq,
        method: "session/request_permission",
        params: {
          sessionId: "custom-s-1",
          toolCall: {
            toolCallId: `shell-${askSeq}`,
            name: "run_shell_command",
            kind: "execute",
            rawInput: { command: `echo custom-${askSeq}` },
          },
          options: OPTIONS,
        },
      });
      return;
    }
    if (scenario === "question-ask") {
      askSeq += 1;
      send({
        id: 700 + askSeq,
        method: "session/request_permission",
        params: {
          sessionId: "custom-s-1",
          toolCall: {
            toolCallId: `interaction_${askSeq}`,
            title: "Deploy to staging?",
            kind: "other",
          },
          options: OPTIONS,
        },
      });
      return;
    }
    finishPrompt("Done.");
    return;
  }
  if (typeof msg.id === "number" && msg.id >= 700) {
    appendBeside("custom-answers.jsonl", { id: msg.id, result: msg.result });
    const chosen = msg.result?.outcome?.optionId ?? msg.result?.outcome?.outcome ?? "unknown";
    finishPrompt(`Answered ${chosen}.`);
  }
});
