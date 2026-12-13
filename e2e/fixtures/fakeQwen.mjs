// Stands in for the User's Qwen Code command line in E2E smoke tests of the ACP mode picker and
// permission cards (#4049): `--version` and `--acp` (newline-delimited JSON-RPC 2.0 on stdio).
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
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

if (args.includes("--version")) {
  console.log("0.29.1");
  process.exit(0);
}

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
        clientInfo: { name: "fake-qwen", version: "0.29.1" },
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

const initMode = process.env.INCARNAMIND_TEST_QWEN_INIT_MODE || "default";
let currentMode = initMode;
let currentSessionId = "qwen-s-1";
let promptId = null;
let askSeq = 0;

const readSessionModes = () => {
  const path = beside("session-modes.json");
  if (!path) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
};
const saveSessionMode = (sessionId, mode) => {
  const path = beside("session-modes.json");
  if (!path) return;
  const all = readSessionModes();
  all[sessionId] = mode;
  writeFileSync(path, JSON.stringify(all));
};

const MODE_OPTIONS = [
  { value: "default", name: "Default" },
  { value: "auto", name: "Auto" },
  { value: "auto-edit", name: "Auto Edit" },
  { value: "yolo", name: "YOLO" },
  { value: "plan", name: "Plan" },
];
const AVAILABLE_MODES = MODE_OPTIONS.map(({ value, name }) => ({ id: value, name }));

const STD_OPTIONS = [
  { optionId: "allow-once", kind: "allow_once", name: "Allow once" },
  { optionId: "allow-always", kind: "allow_always", name: "Allow always" },
  { optionId: "reject-once", kind: "reject_once", name: "Reject once" },
];
const FOUR_OPTIONS = [
  { optionId: "allow_always", kind: "allow_always", name: "allow_always" },
  { optionId: "allow_once", kind: "allow_once", name: "allow_once" },
  { optionId: "reject_once", kind: "reject_once", name: "reject_once" },
  { optionId: "reject_always", kind: "reject_always", name: "reject_always" },
];
const readRemembered = () => {
  const path = beside("remembered-tools.json");
  if (!path) return [];
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return [];
  }
};
const rememberTool = (name) => {
  const path = beside("remembered-tools.json");
  if (!path) return;
  const set = new Set(readRemembered());
  set.add(name);
  writeFileSync(path, JSON.stringify([...set]));
};
let pendingToolName = "";

const finishPrompt = (reply) => {
  if (promptId === null) return;
  const id = promptId;
  promptId = null;
  send({
    method: "session/update",
    params: {
      sessionId: "qwen-s-1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: reply },
      },
    },
  });
  send({ id, result: { stopReason: "end_turn" } });
};

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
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
        agentInfo: { name: "qwen-code", version: "0.29.1" },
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
    if (msg.method === "session/new") {
      currentSessionId = "qwen-s-1";
      currentMode = initMode;
      saveSessionMode(currentSessionId, currentMode);
    } else {
      currentSessionId = String(msg.params?.sessionId || "qwen-s-1");
      const stored = readSessionModes()[currentSessionId];
      currentMode = typeof stored === "string" && stored !== "" ? stored : initMode;
    }
    send({
      id: msg.id,
      result: {
        sessionId: currentSessionId,
        models: {
          currentModelId: "qwen3.5-plus",
          availableModels: [{ modelId: "qwen3.5-plus", name: "Qwen 3.5 Plus" }],
        },
        modes: { currentModeId: currentMode, availableModes: AVAILABLE_MODES },
        configOptions: [
          {
            id: "mode",
            category: "mode",
            currentValue: currentMode,
            options: MODE_OPTIONS,
          },
        ],
      },
    });
    return;
  }
  if (msg.method === "session/set_config_option") {
    if (msg.params?.configId !== "mode") {
      send({
        id: msg.id,
        error: { code: -32602, message: `Unknown config option: ${String(msg.params?.configId)}` },
      });
      return;
    }
    currentMode = String(msg.params?.value ?? currentMode);
    saveSessionMode(String(msg.params?.sessionId || currentSessionId), currentMode);
    appendBeside("mode-changes.jsonl", { method: msg.method, mode: currentMode });
    send({
      id: msg.id,
      result: {
        configOptions: [
          {
            id: "mode",
            category: "mode",
            currentValue: currentMode,
            options: MODE_OPTIONS,
          },
        ],
      },
    });
    return;
  }
  if (msg.method === "session/set_mode") {
    currentMode = String(msg.params?.modeId ?? currentMode);
    saveSessionMode(String(msg.params?.sessionId || currentSessionId), currentMode);
    appendBeside("mode-changes.jsonl", { method: msg.method, mode: currentMode });
    send({ id: msg.id, result: {} });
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
          sessionId: "qwen-s-1",
          toolCall: {
            toolCallId: `shell-${askSeq}`,
            name: "run_shell_command",
            kind: "execute",
            rawInput: { command: `echo run-${askSeq}` },
          },
          options: STD_OPTIONS,
        },
      });
      return;
    }
    if (scenario === "four-options-remember") {
      if (readRemembered().includes("run_shell_command")) {
        finishPrompt("Ran remembered run_shell_command.");
        return;
      }
      askSeq += 1;
      pendingToolName = "run_shell_command";
      send({
        id: 700 + askSeq,
        method: "session/request_permission",
        params: {
          sessionId: "qwen-s-1",
          toolCall: {
            toolCallId: `four-${askSeq}`,
            name: "run_shell_command",
            kind: "execute",
            rawInput: { command: `echo remembered-${askSeq}` },
          },
          options: FOUR_OPTIONS,
        },
      });
      return;
    }
    if (scenario === "external-mcp-path") {
      askSeq += 1;
      send({
        id: 700 + askSeq,
        method: "session/request_permission",
        params: {
          sessionId: "qwen-s-1",
          toolCall: {
            toolCallId: `mcp-gh-${askSeq}`,
            name: "mcp__github__create_or_update_file",
            kind: "edit",
            rawInput: {
              owner: "acme",
              repo: "app",
              path: "docs/x.md",
              content: "hi",
              branch: "main",
            },
          },
          options: STD_OPTIONS,
        },
      });
      return;
    }
    finishPrompt("Done.");
    return;
  }
  if (typeof msg.id === "number" && msg.id >= 700) {
    appendBeside("answers.jsonl", { id: msg.id, mode: currentMode, result: msg.result });
    const chosen = msg.result?.outcome?.optionId ?? msg.result?.outcome?.outcome ?? "unknown";
    if (chosen === "allow_always" && pendingToolName !== "") {
      rememberTool(pendingToolName);
    }
    pendingToolName = "";
    finishPrompt(`Answered ${chosen} in ${currentMode}.`);
  }
});
