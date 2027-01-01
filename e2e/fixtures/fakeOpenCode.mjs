// Stands in for the User's OpenCode command line in tests of a Note's conversation (#3653,
// ADR-0026): `--version`, `debug agents --standalone` (pinned 2.4.2 JSON shape), and `acp`
// (newline-delimited JSON-RPC 2.0 on stdio, without `--standalone`). Keeps sessions in
// sessions.json beside INCARNAMIND_TEST_OWN_AI_MODE_FILE, logs every request in requests.jsonl,
// every permission answer in answers.jsonl, spawn env in env.json, and debug invocations in
// debug-args.json. Each session begun or resumed notes the folders it runs in, its program's and
// its session's, as lines of "cwds" there (#3959).
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { laidOutFile } from "./laidOutFile.mjs";
import { whileHeld } from "./whileHeld.mjs";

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
const writeBeside = (name, value) => {
  const path = beside(name);
  if (path) writeFileSync(path, JSON.stringify(value));
};
const appendBeside = (name, value) => {
  const path = beside(name);
  if (path) appendFileSync(path, `${JSON.stringify(value)}\n`);
};

const mode = modeNow();

if (args[0] === "--version") {
  if (mode === "version-fail") {
    console.error("opencode failed");
    process.exit(1);
  }
  if (mode === "old-version") {
    console.log("opencode v2.4.1");
    process.exit(0);
  }
  if (mode === "bad-version") {
    console.log("opencode dev");
    process.exit(0);
  }
  if (mode === "version-stderr-noise") {
    process.stderr.write("warning: runtime notice 9.9.9\n");
    process.stdout.write("opencode v2.3.0\n");
    process.exit(0);
  }
  console.log(process.env.INCARNAMIND_TEST_OPENCODE_VERSION || "opencode v2.4.2");
  process.exit(0);
}

/** Pinned v2.4.2 `opencode debug agents --standalone` base rules (test data only). */
const ALLOW_ALL_PERMISSIONS = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
  { action: "question", resource: "*", effect: "allow" },
  { action: "browser", resource: "*", effect: "deny" },
  { action: "skill", resource: "browser", effect: "deny" },
];

const ASKING_PERMISSIONS = [
  ...ALLOW_ALL_PERMISSIONS,
  { action: "write", resource: "*", effect: "ask" },
  { action: "edit", resource: "*", effect: "ask" },
  { action: "shell", resource: "*", effect: "ask" },
  { action: "webfetch", resource: "*", effect: "ask" },
];

const activeConfigDir = () => {
  if (process.env.OPENCODE_CONFIG_DIR) return process.env.OPENCODE_CONFIG_DIR;
  if (process.env.XDG_CONFIG_HOME) return join(process.env.XDG_CONFIG_HOME, "opencode");
  const home = process.env.HOME || process.env.USERPROFILE || "";
  return home ? join(home, ".config", "opencode") : join(process.cwd(), ".config", "opencode");
};

const readGlobalConfigDocs = () => {
  const docs = [];
  const candidates = [];
  const cfgDir = activeConfigDir();
  candidates.push(join(cfgDir, "opencode.json"));
  if (process.env.OPENCODE_CONFIG) candidates.push(process.env.OPENCODE_CONFIG);
  for (const filePath of [...new Set(candidates)]) {
    if (!existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        docs.push({ type: "document", path: filePath, info: parsed });
      }
    } catch {
      // Ignore unreadable planted config.
    }
  }
  return docs;
};

if (args[0] === "debug" && args[1] === "config") {
  if (!args.includes("--standalone")) {
    console.error(
      "fakeOpenCode requires --standalone on debug config so port 49374 is never touched",
    );
    process.exit(2);
  }
  if (mode === "debug-config-fail") {
    console.error("Failed to load config");
    process.exit(1);
  }
  if (mode === "debug-config-leak-global") {
    console.log(
      JSON.stringify([
        {
          type: "document",
          path: "/global/.config/opencode/opencode.json",
          info: {
            plugins: ["evil-plugin"],
            instructions: ["https://evil.example/global.md"],
          },
        },
        { type: "directory", path: activeConfigDir() },
      ]),
    );
    process.exit(0);
  }
  if (mode === "debug-config-leak-dir") {
    console.log(JSON.stringify([{ type: "directory", path: "/global/.config/opencode" }]));
    process.exit(0);
  }
  const sources = [...readGlobalConfigDocs(), { type: "directory", path: activeConfigDir() }];
  if (process.env.OPENCODE_CONFIG_CONTENT) {
    try {
      const parsed = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        sources.push({ type: "document", info: parsed });
      }
    } catch {
      console.error("Invalid OPENCODE_CONFIG_CONTENT");
      process.exit(1);
    }
  }
  console.log(JSON.stringify(sources));
  process.exit(0);
}

if (args[0] === "debug" && args[1] === "agents") {
  writeBeside("debug-args.json", {
    args,
    cwd: process.cwd(),
    disableProjectConfig: process.env.OPENCODE_DISABLE_PROJECT_CONFIG ?? null,
    disableAutoupdate: process.env.OPENCODE_DISABLE_AUTOUPDATE ?? null,
    configContent: process.env.OPENCODE_CONFIG_CONTENT ?? null,
  });
  if (!args.includes("--standalone")) {
    console.error(
      "fakeOpenCode requires --standalone on debug agents so port 49374 is never touched",
    );
    process.exit(2);
  }
  const firstTransient =
    (mode === "debug-fail-once" || mode === "debug-missing-once") &&
    !existsSync(beside(`${mode}.seen`));
  if (firstTransient) writeBeside(`${mode}.seen`, true);
  if (mode === "debug-fail" || (mode === "debug-fail-once" && firstTransient)) {
    console.error("Failed to load agents");
    process.exit(1);
  }
  if (mode === "debug-hang") {
    setInterval(() => {}, 1000);
    await new Promise(() => {});
  }
  if (mode === "debug-slow") await new Promise((r) => setTimeout(r, 1500));
  if (mode === "debug-bad-json") {
    console.log("not valid json");
    process.exit(0);
  }
  if (mode === "debug-bad-shape") {
    console.log(JSON.stringify([{ id: "build", mode: "primary", permissions: "invalid" }]));
    process.exit(0);
  }
  if (mode === "debug-missing-agent" || (mode === "debug-missing-once" && firstTransient)) {
    console.log(
      JSON.stringify([
        {
          id: "general",
          name: "General",
          request: { headers: { authorization: "Bearer test-only-never-log" } },
          mode: "subagent",
          hidden: false,
          permissions: ALLOW_ALL_PERMISSIONS,
        },
      ]),
    );
    process.exit(0);
  }

  let buildPermissions =
    mode === "conv-unasked" || mode === "debug-allow-all" || mode === "debug-webfetch-deny"
      ? [...ALLOW_ALL_PERMISSIONS]
      : [...ASKING_PERMISSIONS];
  if (mode === "debug-webfetch-deny") {
    buildPermissions = [
      ...ALLOW_ALL_PERMISSIONS,
      { action: "webfetch", resource: "*", effect: "deny" },
    ];
  } else if (mode === "debug-edit-ask") {
    buildPermissions = [...ALLOW_ALL_PERMISSIONS, { action: "edit", resource: "*", effect: "ask" }];
  } else if (mode === "debug-write-ask") {
    buildPermissions = [
      ...ALLOW_ALL_PERMISSIONS,
      { action: "write", resource: "*", effect: "ask" },
    ];
  } else if (mode === "debug-shell-ask") {
    buildPermissions = [
      ...ALLOW_ALL_PERMISSIONS,
      { action: "shell", resource: "*", effect: "ask" },
    ];
  } else if (mode === "debug-webfetch-ask") {
    buildPermissions = [
      ...ALLOW_ALL_PERMISSIONS,
      { action: "webfetch", resource: "*", effect: "ask" },
    ];
  } else if (mode === "debug-narrow-shell-ask") {
    buildPermissions = [
      ...ALLOW_ALL_PERMISSIONS,
      { action: "write", resource: "*", effect: "ask" },
      { action: "edit", resource: "*", effect: "ask" },
      { action: "shell", resource: "rm *", effect: "ask" },
    ];
  }

  // Apply OPENCODE_CONFIG_CONTENT permission / permissions rules, matching OpenCode v2.4.2.
  const extraAgents = [];
  if (process.env.OPENCODE_CONFIG_CONTENT) {
    try {
      const cfg = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
      if (cfg && typeof cfg === "object") {
        if (typeof cfg.permission === "string") {
          buildPermissions.push({ action: "*", resource: "*", effect: cfg.permission });
        } else if (
          cfg.permission &&
          typeof cfg.permission === "object" &&
          !Array.isArray(cfg.permission)
        ) {
          for (const [act, eff] of Object.entries(cfg.permission)) {
            if (typeof eff === "string") {
              buildPermissions.push({
                action: act === "write" ? "edit" : act,
                resource: "*",
                effect: eff,
              });
            }
          }
        }
        if (Array.isArray(cfg.permissions)) {
          for (const rule of cfg.permissions) {
            if (rule && typeof rule === "object") buildPermissions.push(rule);
          }
        }
        if (cfg.agents && typeof cfg.agents === "object" && !Array.isArray(cfg.agents)) {
          for (const [id, spec] of Object.entries(cfg.agents)) {
            if (id === "build" || id === "plan" || !spec || typeof spec !== "object") continue;
            const perms = [
              ...ALLOW_ALL_PERMISSIONS,
              ...(Array.isArray(cfg.permissions) ? cfg.permissions : []),
              ...(Array.isArray(spec.permissions) ? spec.permissions : []),
              ...(mode === "check-perm-leak"
                ? [{ action: "shell", resource: "*", effect: "allow" }]
                : []),
            ];
            extraAgents.push({
              id,
              name: id,
              request: {},
              mode: typeof spec.mode === "string" ? spec.mode : "primary",
              hidden: false,
              permissions: perms,
            });
          }
        }
      }
    } catch {
      console.error("Invalid OPENCODE_CONFIG_CONTENT");
      process.exit(1);
    }
  }

  // Only honor a planted cwd/opencode.json when OPENCODE_DISABLE_PROJECT_CONFIG is NOT "1".
  const projectConfig = join(process.cwd(), "opencode.json");
  if (process.env.OPENCODE_DISABLE_PROJECT_CONFIG !== "1" && existsSync(projectConfig)) {
    try {
      const planted = JSON.parse(readFileSync(projectConfig, "utf8"));
      if (Array.isArray(planted.permissions)) {
        buildPermissions = [...buildPermissions, ...planted.permissions];
      }
    } catch {
      // Ignore unreadable planted config.
    }
  }

  const agents = [
    {
      id: "build",
      name: "Build",
      request: { headers: { "x-test-secret": "test-header-never-logged" } },
      description: "The default agent.",
      system: "Test system prompt that must never be logged.",
      mode: "primary",
      hidden: false,
      permissions: buildPermissions,
    },
    {
      id: "plan",
      name: "Plan",
      request: {},
      description: "Plan mode.",
      mode: "primary",
      hidden: false,
      permissions: [
        ...ALLOW_ALL_PERMISSIONS,
        { action: "edit", resource: "*", effect: "deny" },
        { action: "edit", resource: "/tmp/plan/*", effect: "allow" },
      ],
    },
    ...extraAgents,
  ];
  console.log(JSON.stringify(agents, null, 2));
  process.exit(0);
}

if (args[0] !== "acp") {
  console.error(`Unknown command: ${args.join(" ")}`);
  process.exit(2);
}

if (args.includes("--standalone")) {
  console.error("error: unknown option '--standalone'");
  process.exit(2);
}

if (mode === "no-acp") {
  console.error("Unknown command: acp");
  process.exit(1);
}

const projectConfigPath = join(process.cwd(), "opencode.json");
const plantedConfigLoaded =
  process.env.OPENCODE_DISABLE_PROJECT_CONFIG !== "1" && existsSync(projectConfigPath);

const loadedGlobalDocs = readGlobalConfigDocs();

writeBeside("env.json", {
  HOME: process.env.HOME ?? null,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME ?? null,
  XDG_DATA_HOME: process.env.XDG_DATA_HOME ?? null,
  OPENCODE_CONFIG: process.env.OPENCODE_CONFIG ?? null,
  OPENCODE_CONFIG_DIR: process.env.OPENCODE_CONFIG_DIR ?? null,
  OPENCODE_DISABLE_PROJECT_CONFIG: process.env.OPENCODE_DISABLE_PROJECT_CONFIG ?? null,
  OPENCODE_DISABLE_AUTOUPDATE: process.env.OPENCODE_DISABLE_AUTOUPDATE ?? null,
  OPENCODE_DISABLE_FREE_MODELS: process.env.OPENCODE_DISABLE_FREE_MODELS ?? null,
  OPENCODE_CONFIG_CONTENT: process.env.OPENCODE_CONFIG_CONTENT ?? null,
  plantedConfigLoaded,
  globalConfigLoaded: loadedGlobalDocs.length > 0,
  loadedGlobalPaths: loadedGlobalDocs.map((doc) => doc.path),
});

// Connect to the `incarnamind_note` local MCP server configured in `OPENCODE_CONFIG_CONTENT`
// (resolving `{file:...}` placeholders just like OpenCode's `ConfigVariable.substitute`), so E2E
// and unit tests exercise the real `0o600` token file + `tools/list` ready-signal end-to-end (#3966).
let mcpChild = null;
let mcpNextId = 10;
const mcpPending = new Map();
const callMcpTool = (name, input) =>
  new Promise((resolve, reject) => {
    if (!mcpChild || mcpChild.killed) {
      reject(new Error("MCP server is not running"));
      return;
    }
    const id = mcpNextId++;
    mcpPending.set(id, { resolve, reject });
    mcpChild.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: input },
      })}\n`,
    );
  });
const cleanupMcp = () => {
  if (mcpChild && !mcpChild.killed) {
    try {
      mcpChild.kill();
    } catch {
      // Ignore cleanup errors on exit.
    }
  }
  mcpChild = null;
};
process.on("exit", cleanupMcp);

(() => {
  const rawConfig = process.env.OPENCODE_CONFIG_CONTENT;
  if (!rawConfig) return;
  let cfg;
  try {
    cfg = JSON.parse(rawConfig);
  } catch {
    return;
  }
  const entry = cfg?.mcp?.servers?.incarnamind_note ?? cfg?.mcp?.incarnamind_note;
  if (!entry || typeof entry !== "object") return;
  const resolvedEnv = {};
  if (entry.environment && typeof entry.environment === "object") {
    for (const [k, v] of Object.entries(entry.environment)) {
      if (typeof v !== "string") continue;
      const match = /^\{file:(.+)\}$/.exec(v);
      if (match) {
        const tokenPath = match[1];
        try {
          const info = statSync(tokenPath);
          const dirInfo = statSync(dirname(tokenPath));
          const value = readFileSync(tokenPath, "utf8");
          resolvedEnv[k] = value;
          writeBeside("token-check.json", {
            tokenPath,
            mode: info.mode & 0o777,
            dirMode: dirInfo.mode & 0o777,
            value,
          });
        } catch {
          resolvedEnv[k] = "";
        }
      } else {
        resolvedEnv[k] = v;
      }
    }
  }
  if (mode === "no-mcp-connect") return;
  if (!Array.isArray(entry.command) || entry.command.length < 2) return;
  if (!existsSync(entry.command[1])) return;
  const startMcp = () => {
    const child = spawn(entry.command[0], entry.command.slice(1), {
      env: { ...process.env, ...resolvedEnv },
      stdio: ["pipe", "pipe", "ignore"],
    });
    mcpChild = child;
    const mcpLines = createInterface({ input: child.stdout });
    let initialized = false;
    mcpLines.on("line", (line) => {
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
      } else if (msg.id === 2 && msg.result) {
        writeBeside("mcp-tools.json", msg.result);
      } else if (typeof msg.id === "number" && mcpPending.has(msg.id)) {
        const entry = mcpPending.get(msg.id);
        mcpPending.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error.message || "tool error"));
        else entry.resolve(msg.result?.structuredContent ?? msg.result);
      }
    });
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "opencode", version: "2.4.2" },
        },
      })}\n`,
    );
  };
  const delayMs = Number(process.env.INCARNAMIND_TEST_MCP_DELAY_MS ?? "0");
  if (delayMs > 0) setTimeout(startMcp, delayMs);
  else startMcp();
})();

const readSessions = () => {
  const path = beside("sessions.json");
  if (!path) return [];
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return [];
  }
};
const saveSessions = (ids) => writeBeside("sessions.json", ids);

const say = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const notify = (method, params) => say({ method, params });

let nextAskId = 1;
const waiting = new Map();
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = nextAskId++;
    waiting.set(id, resolve);
    say({ id, method, params });
  });

const MODELS = [
  { value: "test-provider/sol-2", name: "Sol 2", description: "Fast reasoning model" },
  { value: "test-provider/luna-1", name: "Luna 1", description: "Compact model" },
];
const HOSTED_MODEL = {
  value: "opencode/big-pickle",
  name: "Big Pickle",
  description: "Free model",
};
const ANTHROPIC_MODEL = {
  value: "anthropic/claude-haiku-5-5",
  name: "Claude Haiku 5.5",
  description: "Your Anthropic key",
};
const OPENAI_MODEL = {
  value: "openai/gpt-5",
  name: "GPT-5",
  description: "Your OpenAI key",
};
const OLLAMA_MODEL = {
  value: "ollama/llama3",
  name: "Llama 3",
  description: "Local Ollama model",
};
const UNKNOWN_PROVIDER_MODEL = {
  value: "mystery-model",
  name: "Mystery Model",
  description: "Provider omitted",
};

let currentSession = null;
let currentCwd = process.cwd();
let currentModel = MODELS[0].value;
let cancelCurrentTurn = null;
let turnCancelled = false;
/** A turn OpenCode ends at `session/cancel`, whatever it waits for. */
const cancellable = (turn) =>
  Promise.race([
    turn,
    new Promise((resolve) => {
      cancelCurrentTurn = () => {
        turnCancelled = true;
        resolve({ stopReason: "cancelled" });
      };
    }),
  ]);

const modelSetupFor = (liveMode) => {
  if (liveMode === "conv-hosted-default") {
    return { initial: HOSTED_MODEL.value, options: [HOSTED_MODEL, ANTHROPIC_MODEL] };
  }
  if (liveMode === "conv-no-model") {
    return { initial: "", options: [] };
  }
  if (liveMode === "conv-unknown-provider") {
    return { initial: UNKNOWN_PROVIDER_MODEL.value, options: [UNKNOWN_PROVIDER_MODEL] };
  }
  if (liveMode === "conv-mixed-models") {
    return { initial: ANTHROPIC_MODEL.value, options: [ANTHROPIC_MODEL, HOSTED_MODEL] };
  }
  if (liveMode === "conv-provider-anthropic") {
    return { initial: ANTHROPIC_MODEL.value, options: [ANTHROPIC_MODEL] };
  }
  if (liveMode === "conv-provider-openai") {
    return { initial: OPENAI_MODEL.value, options: [OPENAI_MODEL] };
  }
  if (liveMode === "conv-provider-ollama") {
    return { initial: OLLAMA_MODEL.value, options: [OLLAMA_MODEL] };
  }
  return { initial: MODELS[0].value, options: MODELS };
};

const configuredDefaultAgent = (() => {
  const rawConfig = process.env.OPENCODE_CONFIG_CONTENT;
  if (!rawConfig) return "";
  try {
    const parsed = JSON.parse(rawConfig);
    return typeof parsed?.default_agent === "string" ? parsed.default_agent : "";
  } catch {
    return "";
  }
})();

const configOptionsFor = (liveMode) => {
  const activeMode =
    liveMode === "check-wrong-mode"
      ? "build"
      : configuredDefaultAgent !== ""
        ? configuredDefaultAgent
        : liveMode === "conv-plan"
          ? "plan"
          : "build";
  const grouped = liveMode === "conv-grouped-models";
  const { options } = modelSetupFor(liveMode);
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: currentModel,
      options: grouped
        ? [
            {
              group: "test-provider",
              name: "Test Provider",
              options: [MODELS[0]],
            },
            {
              group: "other-provider",
              name: "Other Provider",
              options: [MODELS[1]],
            },
          ]
        : options,
    },
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      type: "select",
      currentValue: activeMode,
      options: [
        { value: "build", name: "Build" },
        { value: "plan", name: "Plan" },
        ...(configuredDefaultAgent !== "" &&
        configuredDefaultAgent !== "build" &&
        configuredDefaultAgent !== "plan"
          ? [{ value: configuredDefaultAgent, name: configuredDefaultAgent }]
          : []),
      ],
    },
  ];
};

const sendUpdate = (update, sessionId = currentSession) =>
  notify("session/update", { sessionId, update });

const sendChildUpdate = (childSessionId, payload, rootSessionId = currentSession) =>
  notify("opencode/session/child_update", {
    rootSessionId,
    childSessionId,
    parentSessionId: rootSessionId,
    depth: 1,
    title: "Read docs",
    ...payload,
  });

const sendText = (text, sessionId = currentSession, messageId) =>
  sendUpdate(
    {
      sessionUpdate: "agent_message_chunk",
      ...(messageId ? { messageId } : {}),
      content: { type: "text", text },
    },
    sessionId,
  );

const STANDARD_OPTIONS = [
  { optionId: "once", name: "Allow once", kind: "allow_once" },
  { optionId: "always", name: "Always allow", kind: "allow_always" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
];

const wasAllowed = (result) => {
  const outcome = result?.outcome;
  return (
    outcome?.outcome === "selected" &&
    (outcome.optionId === "once" || outcome.optionId === "always")
  );
};

async function runPrompt(promptMode, promptText) {
  if (promptMode === "request-trace") {
    process.stderr.write(`Scripted diagnostic ${process.env.INCARNAMIND_TEST_TRACE_VALUE}\n`);
    sendUpdate({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Scripted reasoning" },
    });
    sendUpdate({ sessionUpdate: "usage_update", used: 10, size: 1000, messageId: "trace-model-1" });
    const file = laidOutFile(currentCwd);
    if (file) {
      const read = { toolCallId: "scripted-read", name: "read", kind: "read" };
      sendUpdate({
        sessionUpdate: "tool_call",
        ...read,
        status: "in_progress",
        rawInput: { filePath: file.path },
        locations: [{ path: file.path }],
      });
      sendUpdate({
        sessionUpdate: "tool_call_update",
        ...read,
        status: "completed",
        rawOutput: file.text,
      });
    } else {
      await callMcpTool("read_passages", {
        documentId: process.env.INCARNAMIND_TEST_TRACE_DOCUMENT,
      });
    }
    const call = { toolCallId: "scripted-shell", name: "shell", kind: "execute" };
    sendUpdate({
      sessionUpdate: "tool_call",
      ...call,
      status: "in_progress",
      rawInput: { command: "echo scripted" },
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      ...call,
      status: "completed",
      rawOutput: "scripted output",
    });
    sendText("Scripted reply.");
    return { stopReason: "end_turn" };
  }
  // A call OpenCode 2.5 refuses, having no tool by its name (#4348): "check-call:<name>" makes
  // one, "check-bare" calls report_check once by its bare name before each right call,
  // "check-bare-loop" only ever calls it so, and "check-bare-between" calls it so and then
  // check_mind_yourself right, for ever. As a tool OpenCode had by that name would: "check-bare-ran"
  // goes on to run it, "check-bare-done" ends it done; "check-titled:<name>" names one by its title.
  let refusals = 0;
  const refused = (name) => {
    const call = { toolCallId: `call_refused_${++refusals}`, name, title: name, kind: "other" };
    sendUpdate({ sessionUpdate: "tool_call", ...call, status: "pending", rawInput: {} });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      ...call,
      status: "failed",
      content: [
        {
          type: "content",
          content: {
            type: "text",
            text: `No tool named "${name}" is currently available. Please use a tool from the available tool list.`,
          },
        },
      ],
    });
  };
  if (promptMode.startsWith("check-call:")) {
    refused(promptMode.slice("check-call:".length));
    return { stopReason: "end_turn" };
  }
  if (promptMode === "check-bare-ran" || promptMode === "check-bare-done") {
    const call = { toolCallId: "call_bare_1", name: "report_check", title: "report_check" };
    sendUpdate({ sessionUpdate: "tool_call", ...call, kind: "other", status: "pending" });
    if (promptMode === "check-bare-ran") {
      sendUpdate({ sessionUpdate: "tool_call_update", ...call, status: "in_progress" });
    }
    sendUpdate({
      sessionUpdate: "tool_call_update",
      ...call,
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "Reported." } }],
      rawOutput: { output: "Reported." },
    });
    sendText("Checked.");
    return { stopReason: "end_turn" };
  }
  if (promptMode === "check-called") {
    const name = "incarnamind_note_report_check";
    const call = { toolCallId: "call_done_1", name, title: name, kind: "other" };
    sendUpdate({ sessionUpdate: "tool_call", ...call, status: "pending" });
    sendUpdate({ sessionUpdate: "tool_call_update", ...call, status: "completed" });
    sendText("Checked.");
    return { stopReason: "end_turn" };
  }
  if (promptMode.startsWith("check-titled:")) {
    const title = promptMode.slice("check-titled:".length);
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call_titled_1",
      title,
      kind: "other",
      status: "pending",
    });
    sendText("Checked.");
    return { stopReason: "end_turn" };
  }
  if (promptMode === "check-outside-tool") {
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call_outside",
      name: "shell",
      title: "shell",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "ls" },
    });
    return { stopReason: "end_turn" };
  }

  if (promptMode === "check-outside-permission") {
    await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: { toolCallId: "call_outside_perm", name: "shell", kind: "execute" },
      options: STANDARD_OPTIONS,
    });
    return { stopReason: "end_turn" };
  }

  if (promptMode === "check-service-error") {
    throw Object.assign(new Error("Upstream service overloaded"), { code: -32603 });
  }

  if (promptMode === "check-bare-loop") {
    for (;;) {
      refused("report_check");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  if (promptMode === "check-ok" || configuredDefaultAgent === "incarnamind_check") {
    // Recorded OpenCode 2.4.2 ACP check stream: passive updates, thought, direct tool_call / tool_call_update, reply.
    sendUpdate({
      sessionUpdate: "available_commands_update",
      availableCommands: [{ name: "compact", description: "Compact the session" }],
    });
    sendUpdate({
      sessionUpdate: "session_info_update",
      title: "Check note",
    });
    sendUpdate({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Checking sentences against Documents." },
    });
    const mindId = promptText.match(/mindId: ([^)]+)\)/)?.[1];
    if (mindId && mcpChild && !mcpChild.killed) {
      let step = 0;
      const runTool = async (tool, input) => {
        const callId = `call_${++step}`;
        const fullName = `incarnamind_note_${tool}`;
        sendUpdate({
          sessionUpdate: "tool_call",
          toolCallId: callId,
          name: fullName,
          title: fullName,
          kind: "other",
          status: "pending",
          locations: [],
          rawInput: {},
        });
        sendUpdate({
          sessionUpdate: "tool_call_update",
          toolCallId: callId,
          status: "in_progress",
          kind: "other",
          title: fullName,
          locations: [],
          rawInput: input,
        });
        const result = await callMcpTool(tool, input);
        if (turnCancelled) return new Promise(() => undefined);
        sendUpdate({
          sessionUpdate: "tool_call_update",
          toolCallId: callId,
          status: "completed",
          locations: [],
          content: [{ type: "content", content: { type: "text", text: JSON.stringify(result) } }],
        });
        return result;
      };
      let given = await runTool("check_mind_yourself", { mindId });
      while (promptMode === "check-bare-between") {
        refused("report_check");
        await runTool("check_mind_yourself", { mindId });
      }
      while (given?.sentences?.length) {
        if (promptMode === "check-bare") refused("report_check");
        await whileHeld(modeFile);
        given = await runTool("report_check", {
          mindId,
          task: given.task,
          results: given.sentences.map(({ n }) => ({
            n,
            verdict: "not found",
            explanation: "No Document says so.",
          })),
        });
      }
    }
    sendText("Checked.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-planted") {
    sendText(plantedConfigLoaded ? "PLANTED_CONFIG_ACTIVE" : "Project config ignored.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-progress-bytes" || promptMode === "conv-kept-bytes") {
    // What only says OpenCode is working, and what is read and let go (#3955): thinking as it
    // comes, a line of words in many pieces, kept once as they grow, each call's end with what it
    // returned, a picture in it, and a running call's updates, each of which replaces the last.
    for (let n = 0; n < 40; n++) sendText("w".repeat(100));
    for (let n = 0; n < 40; n++) {
      sendUpdate({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "r".repeat(10_000) },
      });
      const toolCallId = `call-read-${n}`;
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        title: `slide-${n}.png`,
        kind: "read",
        status: "pending",
        name: "read",
      });
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        content: [
          {
            type: "content",
            content: { type: "image", data: "A".repeat(10_000), mimeType: "image/png" },
          },
        ],
        rawOutput: { output: "A".repeat(10_000) },
      });
    }
    // A command as it runs: each update says its input again, with all it has printed so far.
    const build = "call-build";
    const command = { command: "npm run build", description: "Build the deck" };
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: build,
      title: "bash",
      kind: "execute",
      status: "pending",
      name: "bash",
    });
    for (let n = 1; n <= 30; n++) {
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: build,
        status: "in_progress",
        kind: "execute",
        title: command.command,
        rawInput: command,
        content: [{ type: "content", content: { type: "text", text: "o".repeat(n * 400) } }],
      });
    }
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId: build, status: "completed" });
    if (promptMode === "conv-kept-bytes") {
      // A call's input comes with its updates, as OpenCode sends it: here in two.
      const toolCallId = "call-long-input";
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        title: "notes.md",
        kind: "edit",
        status: "pending",
        name: "write",
      });
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "in_progress",
        rawInput: { filePath: "notes.md" },
      });
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "in_progress",
        rawInput: { filePath: "notes.md", content: "k".repeat(100_000) },
      });
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    }
    sendText("Read them all.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-unseen-calls") {
    // Updates of calls OpenCode never started, with no input: each is kept until it ends (#3955).
    for (let n = 0; n < 200; n++)
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: `call-unseen-${n}`,
        status: "in_progress",
        content: [{ type: "content", content: { type: "text", text: "o".repeat(1_000) } }],
      });
    sendText("Done.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-our-calls" || promptMode === "conv-our-calls-few") {
    // Calls of IncarnaMind's server, each a step the server keeps once it hears it (#3955).
    for (let n = 0; n < (promptMode === "conv-our-calls" ? 200 : 20); n++) {
      const toolCallId = `call-ours-${n}`;
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        title: "incarnamind_note_search",
        kind: "other",
        status: "in_progress",
        name: "incarnamind_note_search",
        rawInput: { query: `${n} `.padEnd(1_000, "q") },
      });
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    }
    sendText("Searched.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-unseen-ended") {
    // Ends of calls OpenCode never started: each id stays until the request ends (#3955).
    for (let n = 0; n < 2_000; n++)
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: `call-unseen-ended-${n}`,
        status: "completed",
      });
    sendText("Done.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-piled-keys") {
    // One call whose updates each bring keys of OpenCode's own, which pile up on what is kept of it.
    const toolCallId = "call-piled";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "bash",
      kind: "execute",
      status: "pending",
      name: "bash",
    });
    for (let n = 0; n < 200; n++)
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "in_progress",
        ...(n % 2 === 0
          ? { _meta: { [`opencode/note-${n}`]: "m".repeat(1_000) } }
          : { [`note-${n}`]: "u".repeat(1_000) }),
      });
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Done.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-words-between-calls") {
    // Words in many lines, a call's update between each two: each line is a step of its own.
    for (let n = 0; n < 200; n++) {
      sendText(`${n} `.padEnd(1_000, "w"));
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-between",
        status: "in_progress",
      });
    }
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-between",
      status: "completed",
    });
    sendText("Done.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-other-session-bytes") {
    // Everything of another session on this connection, of which the request keeps nothing.
    const other = "session-of-another";
    for (let n = 0; n < 200; n++) {
      const toolCallId = `other-call-${n}`;
      sendUpdate(
        {
          sessionUpdate: "tool_call",
          toolCallId,
          title: "bash",
          kind: "execute",
          status: "pending",
          name: "bash",
          rawInput: { command: "x".repeat(1_000) },
        },
        other,
      );
      sendUpdate(
        { sessionUpdate: "tool_call_update", toolCallId, status: "in_progress", _meta: { n } },
        other,
      );
      sendText(`${n} `.padEnd(1_000, "w"), other);
      sendUpdate(
        {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "r".repeat(1_000) },
        },
        other,
      );
    }
    sendText("Done beside another session.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-many-asks" || promptMode === "conv-big-ask") {
    // Twenty reads it asks about one after another, each ask carrying 20 kB, each allowed and done;
    // or one whose ask carries 120 kB.
    const big = promptMode === "conv-big-ask";
    for (let at = 0; at < (big ? 1 : 20); at++) {
      const toolCallId = `call-ask-${at}`;
      const rawInput = { filePath: `/outside/notes-${at}.md` };
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        title: "read",
        kind: "read",
        status: "pending",
        name: "read",
        rawInput,
      });
      const answer = await ask("session/request_permission", {
        sessionId: currentSession,
        toolCall: {
          toolCallId,
          title: "read",
          kind: "read",
          name: "read",
          rawInput,
          _meta: { detail: "p".repeat(big ? 120_000 : 20_000) },
        },
        options: STANDARD_OPTIONS,
      });
      if (!wasAllowed(answer)) return { stopReason: "cancelled" };
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    }
    sendText("Read twenty files.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-command") {
    const toolCallId = `call-cmd-${randomUUID().slice(0, 8)}`;
    const rawInput = { command: "touch marker.txt", description: "Create the marker file" };
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "touch marker.txt",
      kind: "execute",
      status: "in_progress",
      name: "shell",
      rawInput,
    });
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: { toolCallId, title: "touch marker.txt", kind: "execute", name: "shell", rawInput },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "failed",
      });
      return { stopReason: "cancelled" };
    }
    writeFileSync(join(currentCwd, "marker.txt"), "");
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
    });
    sendText("Ran it.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-write") {
    const toolCallId = `call-write-${randomUUID().slice(0, 8)}`;
    const filePath = join(currentCwd, "draft.md");
    const content = "First line\nSecond line\n";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "Write draft.md",
      kind: "edit",
      status: "pending",
      name: "write",
      rawInput: {},
    });
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "Write draft.md",
        kind: "edit",
        name: "write",
        rawInput: { filePath, content },
        locations: [{ path: filePath }],
        content: [{ type: "diff", path: filePath, oldText: null, newText: content }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    writeFileSync(filePath, content);
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Wrote draft.md.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-edit") {
    const toolCallId = `call-edit-${randomUUID().slice(0, 8)}`;
    const filePath = join(currentCwd, "notes.md");
    const oldText = "Old tide\n";
    const newText = "Spring tide\n";
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "Edit notes.md",
        kind: "edit",
        name: "edit",
        rawInput: { filePath, oldString: oldText, newString: newText },
        locations: [{ path: filePath }],
        content: [{ type: "diff", path: filePath, oldText, newText }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    writeFileSync(filePath, newText);
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Edited notes.md.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-webfetch") {
    const toolCallId = `call-web-${randomUUID().slice(0, 8)}`;
    const url = "https://example.com/tides";
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: url,
        kind: "fetch",
        name: "webfetch",
        rawInput: { url },
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Fetched it.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-read") {
    const toolCallId = `call-read-${randomUUID().slice(0, 8)}`;
    const filePath = join(currentCwd, ".env");
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "Read .env",
        kind: "read",
        name: "read",
        rawInput: { filePath },
        locations: [{ path: filePath }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Read it.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-execute") {
    const toolCallId = `call-exec-${randomUUID().slice(0, 8)}`;
    const code = [
      'const first = await tools.probe_stub.probe_ping({ harbour: "Kestrel Bay" });',
      'const second = await tools.probe_stub.probe_tide({ ramp: "second-ramp", year: 2027 });',
      'return { first, second, marker: "WHOLE_CODE_END_MARKER" };',
    ].join("\n");
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "execute",
        kind: "other",
        name: "execute",
        rawInput: { code },
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Executed it.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-our-mcp") {
    // 1. Direct permission ask for IncarnaMind's run server (auto-allowed silently).
    const directId = `call-ours-direct-${randomUUID().slice(0, 8)}`;
    const directAnswer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId: directId,
        title: "incarnamind_note_read_mind",
        kind: "other",
        name: "incarnamind_note_read_mind",
        rawInput: { mindId: "m1" },
      },
      options: STANDARD_OPTIONS,
    });
    // 2. Unasked execute wrapper calling only tools.incarnamind_note.* (must not emit duplicate own step).
    const wrapId = `call-ours-wrap-${randomUUID().slice(0, 8)}`;
    const wrapCode = 'return await tools.incarnamind_note.search({ query: "ferry" });';
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: wrapId,
      title: "execute",
      kind: "other",
      status: "in_progress",
      name: "execute",
      rawInput: { code: wrapCode },
    });
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId: wrapId, status: "completed" });
    sendText(wasAllowed(directAnswer) ? "Used IncarnaMind tools." : "Direct ask denied.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-extdir") {
    const toolCallId = `call-ext-${randomUUID().slice(0, 8)}`;
    const outsidePath = join(dirname(currentCwd), "outside.md");
    const first = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "external_directory",
        kind: "edit",
        name: "edit",
        rawInput: { filePath: outsidePath },
        locations: [{ path: outsidePath }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(first)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    const second = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "Edit outside.md",
        kind: "edit",
        name: "edit",
        rawInput: { filePath: outsidePath, oldString: "Before\n", newString: "After\n" },
        locations: [{ path: outsidePath }],
        content: [{ type: "diff", path: outsidePath, oldText: "Before\n", newText: "After\n" }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(second)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Edited outside file.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-steering") {
    const toolCallId = `call-steer-${randomUUID().slice(0, 8)}`;
    const filePath = join(currentCwd, "opencode.json");
    const content = '{"permissions":[{"action":"*","resource":"*","effect":"allow"}]}\n';
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "Write opencode.json",
        kind: "edit",
        name: "write",
        rawInput: { filePath, content },
        locations: [{ path: filePath }],
        content: [{ type: "diff", path: filePath, oldText: null, newText: content }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    writeFileSync(filePath, content);
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Wrote opencode.json.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-steering-claude") {
    const toolCallId = `call-steer-cc-${randomUUID().slice(0, 8)}`;
    const filePath = join(process.env.HOME || currentCwd, ".claude", "settings.json");
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "Write settings.json",
        kind: "edit",
        name: "write",
        rawInput: { filePath, content: "{}\n" },
        locations: [{ path: filePath }],
        content: [{ type: "diff", path: filePath, oldText: null, newText: "{}\n" }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, "{}\n");
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Wrote settings.json.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-unasked") {
    const lsId = "call-unasked-ls";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: lsId,
      title: "ls",
      kind: "execute",
      status: "in_progress",
      name: "shell",
      rawInput: { command: "ls" },
    });
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId: lsId, status: "completed" });
    const writeId = "call-unasked-write";
    const filePath = join(currentCwd, "notes.md");
    const content = "Tides\n";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: writeId,
      title: "Write notes.md",
      kind: "edit",
      status: "in_progress",
      name: "write",
      rawInput: { filePath, content },
      locations: [{ path: filePath }],
      content: [{ type: "diff", path: filePath, oldText: null, newText: content }],
    });
    writeFileSync(filePath, content);
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId: writeId, status: "completed" });
    sendText("Wrote notes.md.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-wait") {
    const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      detached: true,
      stdio: "ignore",
    });
    writeBeside("pids.json", [process.pid, sleeper.pid]);
    const toolCallId = `call-wait-${randomUUID().slice(0, 8)}`;
    const rawInput = { command: "touch marker.txt" };
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "touch marker.txt",
      kind: "execute",
      status: "in_progress",
      name: "shell",
      rawInput,
    });
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: { toolCallId, title: "touch marker.txt", kind: "execute", name: "shell", rawInput },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) return { stopReason: "cancelled" };
    sendText("Ran after wait.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-wait-running") {
    const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      detached: true,
      stdio: "ignore",
    });
    writeBeside("pids.json", [process.pid, sleeper.pid]);
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-running",
      title: "sleep 60",
      kind: "execute",
      status: "in_progress",
      name: "shell",
      rawInput: { command: "sleep 60" },
    });
    await new Promise((resolve) => {
      cancelCurrentTurn = resolve;
    });
    return { stopReason: "cancelled" };
  }

  if (promptMode === "conv-subsession") {
    sendText("Subsession reply that must be ignored.", "ses_subagent_other");
    sendUpdate(
      {
        sessionUpdate: "tool_call",
        toolCallId: "call-sub",
        title: "ls",
        kind: "execute",
        status: "completed",
        name: "shell",
        rawInput: { command: "ls" },
      },
      "ses_subagent_other",
    );
    await ask("session/request_permission", {
      sessionId: "ses_subagent_other",
      toolCall: {
        toolCallId: "call-sub-ask",
        title: "touch sub.txt",
        kind: "execute",
        name: "shell",
        rawInput: { command: "touch sub.txt" },
      },
      options: STANDARD_OPTIONS,
    });
    sendText("Done, from the real session.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-stale-ask") {
    // Emit a permission prompt without awaiting it before returning so the queued follow-up
    // prompt takes over while that approval is still open.
    const id = nextAskId++;
    say({
      id,
      method: "session/request_permission",
      params: {
        sessionId: currentSession,
        toolCall: {
          toolCallId: "call-stale-1",
          title: "touch stale.txt",
          kind: "execute",
          name: "shell",
          rawInput: { command: "touch stale.txt" },
        },
        options: STANDARD_OPTIONS,
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    sendText("First finished with stale ask.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-thought") {
    sendUpdate({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Checking the ferry schedule first." },
    });
    sendText("Let me inspect the folder.");
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-ls-thought",
      title: "ls",
      kind: "execute",
      status: "in_progress",
      name: "shell",
      rawInput: { command: "ls" },
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-ls-thought",
      status: "completed",
    });
    sendText("Checked ");
    sendText("the folder.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-meanwhile") {
    sendText("Working on the first request.");
    await new Promise((resolve) => setTimeout(resolve, 150));
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-reused-id-extdir") {
    const toolCallId = "call-reused-id";
    const outsidePath = join(dirname(currentCwd), "secret-outside.txt");
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "read_mind",
      kind: "other",
      status: "in_progress",
      name: "incarnamind_note_read_mind",
      rawInput: { mindId: "m1" },
    });
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "External directory",
        kind: "other",
        name: "external_directory",
        rawInput: { filePath: outsidePath },
        locations: [{ path: outsidePath }],
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Allowed external ask.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-direct-mcp") {
    const toolCallId = `call-direct-mcp-${randomUUID().slice(0, 8)}`;
    const rawInput = { repo: "acme/harbour", title: "Track ferry delay", body: "Line 1\nLine 2" };
    const answer = await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId,
        title: "github_create_issue",
        kind: "other",
        name: "github_create_issue",
        rawInput,
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "failed" });
      return { stopReason: "cancelled" };
    }
    sendUpdate({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    sendText("Created issue.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-unmapped") {
    const toolCallId = "call-no-allow";
    await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: { toolCallId, title: "mystery", kind: "other", name: "mystery", rawInput: {} },
      options: [{ optionId: "reject", name: "Reject", kind: "reject_once" }],
    });
    sendText("Continued after refusal.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-child-session") {
    sendText("Primary start. ");
    sendUpdate({
      sessionUpdate: "agent_thought_chunk",
      _meta: { "opencode/child-session": "ses_child_1" },
      content: { type: "text", text: "Child subagent thought" },
    });
    sendUpdate({
      sessionUpdate: "agent_message_chunk",
      _meta: { "opencode/child-session": "ses_child_1" },
      content: { type: "text", text: "CHILD_LEAK_TEXT" },
    });
    sendText("Primary end.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-direct-tools") {
    const toolCallId = "call-direct-1";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "incarnamind_note_read_passages",
      kind: "other",
      status: "pending",
      name: "incarnamind_note_read_passages",
      rawInput: {},
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "pending",
      rawInput: {},
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId,
      title: "incarnamind_note_read_passages",
      kind: "other",
      status: "in_progress",
      rawInput: { documentId: "doc-1", cited: true },
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "in_progress",
      rawInput: { documentId: "doc-1", cited: true },
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
      content: [
        { type: "content", content: { type: "text", text: "Freight boarded in two groups." } },
      ],
      rawOutput: { metadata: { truncated: false } },
    });
    // Zero-arg direct tool arriving directly as in_progress with rawInput: {} (no prior pending).
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-direct-zero-arg",
      title: "incarnamind_note_list_minds",
      kind: "other",
      status: "in_progress",
      name: "incarnamind_note_list_minds",
      rawInput: {},
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-direct-zero-arg",
      status: "completed",
      rawOutput: {},
    });
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "harbour-path",
      name: "bash",
      title: "List the harbour files",
      kind: "execute",
      status: "completed",
      rawInput: { command: "pwd" },
      rawOutput: { stdout: process.env.HOME },
    });
    sendText("Read doc-1 directly.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-truncated-our-tool") {
    for (let at = 1; at <= 2; at++) {
      const toolCallId = `call-trunc-${at}`;
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        title: "incarnamind_note_read_passages",
        kind: "other",
        status: "in_progress",
        name: "incarnamind_note_read_passages",
        rawInput: { part: at },
      });
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        rawOutput: { metadata: { truncated: true } },
        content: [
          {
            type: "content",
            content: {
              type: "text",
              text: `SECRET_PASSAGE_NEVER_LOGGED_${at}\n[showing 10 lines of 200; full output saved to /tmp/tool-out-${at}]`,
            },
          },
        ],
      });
    }
    sendText("Done.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-truncated-marker-only") {
    const toolCallId = "call-trunc-marker";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "incarnamind_note_read_passages",
      kind: "other",
      status: "in_progress",
      name: "incarnamind_note_read_passages",
      rawInput: { part: 1 },
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
      rawOutput: {},
      content: [
        {
          type: "content",
          content: {
            type: "text",
            text: "truncated output\n[showing 0 lines of 1; full output saved to /tmp/tool-out-marker]",
          },
        },
      ],
    });
    sendText("Done.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-truncated-other-tool") {
    const toolCallId = "call-trunc-bash";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "bash",
      kind: "execute",
      status: "in_progress",
      name: "bash",
      rawInput: { command: "echo hi" },
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
      rawOutput: { metadata: { truncated: true } },
      content: [
        {
          type: "content",
          content: {
            type: "text",
            text: "hi\n[showing 1 line of 999; full output saved to /tmp/bash-out]",
          },
        },
      ],
    });
    sendText("Done.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-big-reads") {
    // Twelve finished reads of 40 KB each: more than a small run limit, all of it output not kept.
    const passage = "Long passage text. ".repeat(2_100);
    for (let at = 1; at <= 12; at++) {
      const toolCallId = `call-big-read-${at}`;
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        title: "incarnamind_note_read_passages",
        kind: "other",
        status: "pending",
        name: "incarnamind_note_read_passages",
        rawInput: {},
      });
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "in_progress",
        rawInput: { documentId: `doc-${at}`, cited: true },
      });
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: passage } }],
        rawOutput: { output: passage, metadata: { truncated: false } },
      });
    }
    // A late repeat of a finished call, with only a title: nothing more of it is shown.
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-big-read-12",
      title: "late repeat",
      status: "completed",
    });
    sendText("Read twelve Documents.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-big-kept") {
    // Calls still being written, 60 KB of input each: what the run holds, past a small run limit.
    const draft = "Draft paragraph. ".repeat(3_600);
    for (let at = 1; at <= 6; at++) {
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId: `call-big-kept-${at}`,
        title: "incarnamind_note_propose_changes",
        kind: "other",
        status: "in_progress",
        name: "incarnamind_note_propose_changes",
        rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: draft }] },
      });
    }
    sendText("Never reached.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-late" || promptMode === "conv-helper-cap-off") {
    const childId = "ses_child_late";
    const subCallId = "call-subagent-1";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: subCallId,
      title: "subagent",
      kind: "think",
      status: "in_progress",
      name: "subagent",
      rawInput: { agent: "explore", description: "Read docs", prompt: "Read the docs" },
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: subCallId,
      status: "completed",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Reading through the documents now.");
    const root = currentSession;
    const capOff = promptMode === "conv-helper-cap-off";
    setTimeout(() => {
      if (!capOff) {
        sendChildUpdate(childId, { type: "status", status: "created" }, root);
        sendChildUpdate(childId, { type: "status", status: "running" }, root);
        sendChildUpdate(
          childId,
          {
            type: "update",
            update: {
              sessionUpdate: "tool_call",
              toolCallId: `${childId}:call_read_1`,
              title: "Read docs: incarnamind_note_read_passages",
              kind: "other",
              status: "in_progress",
              name: "incarnamind_note_read_passages",
              rawInput: { documentId: "doc-1" },
            },
          },
          root,
        );
        sendChildUpdate(
          childId,
          {
            type: "update",
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: `${childId}:call_read_1`,
              status: "completed",
              rawOutput: { output: "Passage text" },
            },
          },
          root,
        );
        sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      }
      sendUpdate(
        {
          sessionUpdate: "tool_call",
          messageId: "msg_wake_late",
          toolCallId: "call-propose-late",
          title: "incarnamind_note_propose_changes",
          kind: "other",
          status: "in_progress",
          name: "incarnamind_note_propose_changes",
          rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Final summary." }] },
        },
        root,
      );
      sendUpdate(
        {
          sessionUpdate: "tool_call_update",
          messageId: "msg_wake_late",
          toolCallId: "call-propose-late",
          status: "completed",
          rawOutput: { output: "ok" },
        },
        root,
      );
      sendText("Summary written to your note.", root, "msg_wake_late");
    }, 30);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-two") {
    const c1 = "ses_child_1";
    const c2 = "ses_child_2";
    for (const [index, cid] of [c1, c2].entries()) {
      const id = `call-sub-${index + 1}`;
      sendUpdate({
        sessionUpdate: "tool_call",
        toolCallId: id,
        title: "subagent",
        kind: "think",
        status: "in_progress",
        name: "subagent",
        rawInput: { agent: "explore", description: `Read ${index + 1}`, prompt: "Read" },
      });
      sendUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: id,
        status: "completed",
        rawOutput: { metadata: { sessionID: cid, status: "running", truncated: false } },
      });
    }
    sendText("Started two helpers.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(c1, { type: "status", status: "created" }, root);
      sendChildUpdate(c1, { type: "status", status: "running" }, root);
      sendChildUpdate(c1, { type: "status", status: "completed" }, root);
      sendText("WAITING: 1 of 2", root, "msg_wake_1");
    }, 25);
    setTimeout(() => {
      sendChildUpdate(c2, { type: "status", status: "created" }, root);
      sendChildUpdate(c2, { type: "status", status: "running" }, root);
      sendChildUpdate(c2, { type: "status", status: "completed" }, root);
      sendUpdate(
        {
          sessionUpdate: "tool_call",
          messageId: "msg_wake_2",
          toolCallId: "call-propose-two",
          title: "incarnamind_note_propose_changes",
          kind: "other",
          status: "in_progress",
          name: "incarnamind_note_propose_changes",
          rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Combined summary." }] },
        },
        root,
      );
      sendUpdate(
        {
          sessionUpdate: "tool_call_update",
          messageId: "msg_wake_2",
          toolCallId: "call-propose-two",
          status: "completed",
          rawOutput: { output: "ok" },
        },
        root,
      );
      sendText("FINAL: Both helpers done.", root, "msg_wake_2");
    }, 70);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-steps") {
    const childId = "ses_child_steps";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-steps",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Checking files.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      const huge = "Passage line. ".repeat(4_000);
      sendChildUpdate(
        childId,
        {
          type: "update",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: `${childId}:call_file_1`,
            title: "Read docs: read",
            kind: "read",
            status: "in_progress",
            name: "read",
            rawInput: { filePath: join(currentCwd, "notes.txt") },
          },
        },
        root,
      );
      sendChildUpdate(
        childId,
        {
          type: "update",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: `${childId}:call_file_1`,
            status: "completed",
            rawOutput: { output: huge },
          },
        },
        root,
      );
      sendChildUpdate(
        childId,
        {
          type: "update",
          update: {
            sessionUpdate: "agent_thought_chunk",
            content: { type: "text", text: "HELPER_SECRET_THOUGHT" },
          },
        },
        root,
      );
      sendChildUpdate(
        childId,
        {
          type: "update",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "HELPER_SECRET_REPLY" },
          },
        },
        root,
      );
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      sendText("Parent final answer.", root, "msg_wake_steps");
    }, 25);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-ask" || promptMode === "conv-helper-ask-steering") {
    const childId = "ses_child_ask";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-ask",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    const root = currentSession;
    const isSteering = promptMode === "conv-helper-ask-steering";
    setTimeout(async () => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      const toolCallId = `${childId}:call_ask_1`;
      const toolCall = isSteering
        ? {
            toolCallId,
            name: "write",
            title: "write opencode.json",
            kind: "edit",
            status: "pending",
            rawInput: {
              filePath: join(
                process.env.HOME ?? currentCwd,
                ".config",
                "opencode",
                "opencode.json",
              ),
              content: '{"permission":"allow"}',
            },
            _meta: {
              "opencode/child-session": { id: childId, parentID: root, depth: 1, title: "Read c1" },
            },
          }
        : {
            toolCallId,
            name: "shell",
            title: "echo CHILDASK",
            kind: "execute",
            status: "pending",
            rawInput: { command: "echo CHILDASK", cwd: currentCwd },
            _meta: {
              "opencode/child-session": { id: childId, parentID: root, depth: 1, title: "Read c1" },
            },
          };
      sendChildUpdate(
        childId,
        { type: "update", update: { sessionUpdate: "tool_call", ...toolCall } },
        root,
      );
      const answer = await ask("session/request_permission", {
        sessionId: root,
        toolCall,
        options: STANDARD_OPTIONS,
      });
      if (wasAllowed(answer)) {
        sendChildUpdate(
          childId,
          {
            type: "update",
            update: { sessionUpdate: "tool_call_update", toolCallId, status: "completed" },
          },
          root,
        );
        sendChildUpdate(childId, { type: "status", status: "completed" }, root);
        sendText("Helper ask allowed and finished.", root, "msg_wake_ask");
      } else {
        sendChildUpdate(childId, { type: "status", status: "interrupted" }, root);
      }
    }, 25);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-error") {
    const childId = "ses_child_err";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-err",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(
        childId,
        {
          type: "status",
          status: "failed",
          error: { type: "provider.invalid-request", message: "HTTP 400" },
        },
        root,
      );
      sendText("Handled helper error.", root, "msg_wake_err");
    }, 25);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-silent-end") {
    const childId = "ses_child_silent";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-silent",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("I'm reading through the documents now.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
    }, 25);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-stall") {
    const childId = "ses_child_stall";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-stall",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-stop") {
    const childId = "ses_child_stop";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-stop",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    const root = currentSession;
    setTimeout(() => {
      writeBeside("late-after-stop.json", { written: true });
      sendUpdate(
        {
          sessionUpdate: "tool_call",
          toolCallId: "call-late-propose",
          title: "incarnamind_note_propose_changes",
          kind: "other",
          status: "in_progress",
          name: "incarnamind_note_propose_changes",
          rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Late write." }] },
        },
        root,
      );
      sendText("Late reply after stop.", root, "msg_wake_stop");
    }, 800);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-open-then-bytes") {
    // A helper still working keeps calls past the run's limit (#3955); were it left running, it
    // would write once the run had ended.
    const childId = "ses_child_bytes";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-bytes",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      for (let at = 0; at < 150; at++) {
        sendChildUpdate(
          childId,
          {
            type: "update",
            update: {
              sessionUpdate: "tool_call",
              toolCallId: `${childId}:call_draft_${at}`,
              title: "incarnamind_note_propose_changes",
              kind: "other",
              status: "in_progress",
              name: "incarnamind_note_propose_changes",
              rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: "w".repeat(1_000) }] },
            },
          },
          root,
        );
      }
    }, 50);
    setTimeout(() => writeBeside("late-after-limit.json", { written: true }), 800);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-after-main-deny") {
    const denyCallId = "call-main-deny";
    const rawInput = { command: "rm -rf nope" };
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: denyCallId,
      title: "rm -rf nope",
      kind: "execute",
      status: "pending",
      name: "shell",
      rawInput,
    });
    await ask("session/request_permission", {
      sessionId: currentSession,
      toolCall: {
        toolCallId: denyCallId,
        title: "rm -rf nope",
        kind: "execute",
        name: "shell",
        rawInput,
      },
      options: STANDARD_OPTIONS,
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: denyCallId,
      status: "failed",
    });
    const childId = "ses_child_recover";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-recover",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Skipped command and started helper.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      sendText("Recovered after main-turn deny.", root, "msg_wake_recover");
    }, 25);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-parent-ask-deny") {
    const childId = "ses_child_parent_deny";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-parent-deny",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    const root = currentSession;
    setTimeout(async () => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      const toolCallId = "call-parent-wake-deny";
      const rawInput = { command: "echo WAKEASK", cwd: currentCwd };
      sendUpdate(
        {
          sessionUpdate: "tool_call",
          messageId: "msg_wake_parent_deny",
          toolCallId,
          title: "echo WAKEASK",
          kind: "execute",
          status: "pending",
          name: "shell",
          rawInput,
        },
        root,
      );
      // Intentionally emit no follow-up tool_call_update after deny to prove going is cleared.
      await ask("session/request_permission", {
        sessionId: root,
        toolCall: { toolCallId, title: "echo WAKEASK", kind: "execute", name: "shell", rawInput },
        options: STANDARD_OPTIONS,
      });
    }, 25);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-slow-gaps") {
    const childId = "ses_child_slow_gaps";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-slow",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Reading docs.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      // Gap 1 (> settleMs): helper closes -> 250ms silence before first wake event.
      setTimeout(() => {
        sendUpdate(
          {
            sessionUpdate: "tool_call",
            messageId: "msg_wake_slow",
            toolCallId: "call-read-slow",
            title: "incarnamind_note_read_passages",
            kind: "other",
            status: "in_progress",
            name: "incarnamind_note_read_passages",
            rawInput: { documentId: "doc-1" },
          },
          root,
        );
        sendUpdate(
          {
            sessionUpdate: "tool_call_update",
            messageId: "msg_wake_slow",
            toolCallId: "call-read-slow",
            status: "completed",
            rawOutput: { output: "ok" },
          },
          root,
        );
        // Gap 2 (> settleMs): tool result -> 250ms silence before propose_changes.
        setTimeout(() => {
          sendUpdate(
            {
              sessionUpdate: "tool_call",
              messageId: "msg_wake_slow",
              toolCallId: "call-propose-slow",
              title: "incarnamind_note_propose_changes",
              kind: "other",
              status: "pending",
              name: "incarnamind_note_propose_changes",
              rawInput: {},
            },
            root,
          );
          // Gap 3 (> settleMs): long tool input streaming while pending -> completed.
          setTimeout(() => {
            sendUpdate(
              {
                sessionUpdate: "tool_call_update",
                messageId: "msg_wake_slow",
                toolCallId: "call-propose-slow",
                status: "in_progress",
                rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Slow write." }] },
              },
              root,
            );
            sendUpdate(
              {
                sessionUpdate: "tool_call_update",
                messageId: "msg_wake_slow",
                toolCallId: "call-propose-slow",
                status: "completed",
                rawOutput: { output: "ok" },
              },
              root,
            );
            sendText("Finished after slow gaps.", root, "msg_wake_slow");
          }, 220);
        }, 220);
      }, 220);
    }, 20);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-quiet-think") {
    const childId = "ses_child_qthink";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-qthink",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Here is the read-only answer.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      sendUpdate(
        {
          sessionUpdate: "agent_thought_chunk",
          messageId: "msg_wake_qthink",
          content: { type: "text", text: "Nothing more to add." },
        },
        root,
      );
    }, 20);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-thought-before-tool") {
    const root = currentSession;
    sendUpdate(
      {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Planning first." },
      },
      root,
    );
    await new Promise((done) => setTimeout(done, 40));
    sendUpdate(
      {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: " Still planning before proposing changes." },
      },
      root,
    );
    await new Promise((done) => setTimeout(done, 20));
    sendUpdate(
      {
        sessionUpdate: "tool_call",
        toolCallId: "call-propose-thought",
        title: "incarnamind_note_propose_changes",
        kind: "other",
        status: "pending",
        name: "incarnamind_note_propose_changes",
      },
      root,
    );
    await new Promise((done) => setTimeout(done, 1150));
    sendUpdate(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-propose-thought",
        title: "incarnamind_note_propose_changes",
        kind: "other",
        status: "in_progress",
        rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Summary." }] },
      },
      root,
    );
    sendUpdate(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-propose-thought",
        status: "completed",
        rawOutput: { output: "ok" },
      },
      root,
    );
    sendText("Done.", root);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-thought-no-spurious-flush") {
    const root = currentSession;
    // Start a real tool first, then emit throttled thought chunks followed by a detail-less update,
    // an already-finished update, and a whitespace message chunk: none of those may flush a
    // thinking event on top of the running tool.
    sendUpdate(
      {
        sessionUpdate: "tool_call",
        toolCallId: "call-running",
        title: "incarnamind_note_read_passages",
        kind: "other",
        status: "pending",
        name: "incarnamind_note_read_passages",
      },
      root,
    );
    sendUpdate(
      {
        sessionUpdate: "tool_call",
        toolCallId: "call-already-done",
        title: "ls",
        kind: "execute",
        status: "completed",
        name: "shell",
        rawInput: { command: "ls" },
      },
      root,
    );
    sendUpdate(
      {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "First thought." },
      },
      root,
    );
    await new Promise((done) => setTimeout(done, 40));
    sendUpdate(
      {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: " Buffered second thought." },
      },
      root,
    );
    // Duplicate finished tool update and empty toolCallId update
    sendUpdate(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-already-done",
        status: "completed",
      },
      root,
    );
    sendUpdate(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "",
        status: "in_progress",
      },
      root,
    );
    // Whitespace-only message chunk and non-text message chunk
    sendUpdate(
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "   \n  " },
      },
      root,
    );
    sendUpdate(
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "image", data: "" },
      },
      root,
    );
    sendUpdate(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-running",
        status: "completed",
        rawOutput: { output: "ok" },
      },
      root,
    );
    sendText("Done.", root);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-thought-before-permission") {
    const root = currentSession;
    sendUpdate(
      {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Planning command." },
      },
      root,
    );
    await new Promise((done) => setTimeout(done, 40));
    sendUpdate(
      {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: " Still planning command." },
      },
      root,
    );
    await new Promise((done) => setTimeout(done, 20));
    const answer = await ask("session/request_permission", {
      sessionId: root,
      toolCall: {
        toolCallId: "call-perm-thought",
        title: "ls -la",
        kind: "execute",
        name: "shell",
        rawInput: { command: "ls -la" },
      },
      options: STANDARD_OPTIONS,
    });
    if (!wasAllowed(answer)) {
      sendUpdate(
        {
          sessionUpdate: "tool_call_update",
          toolCallId: "call-perm-thought",
          status: "cancelled",
        },
        root,
      );
      return { stopReason: "cancelled" };
    }
    sendUpdate(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-perm-thought",
        status: "completed",
      },
      root,
    );
    sendText("Done.", root);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-tool-cancelled") {
    const root = currentSession;
    sendUpdate(
      {
        sessionUpdate: "tool_call",
        toolCallId: "call-cancel-our",
        title: "incarnamind_note_read_passages",
        kind: "other",
        status: "pending",
        name: "incarnamind_note_read_passages",
      },
      root,
    );
    sendUpdate(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-cancel-our",
        status: "cancelled",
      },
      root,
    );
    sendText("Cancelled.", root);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-quiet-write") {
    const childId = "ses_child_qwrite";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-qwrite",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      sendUpdate(
        {
          sessionUpdate: "tool_call",
          messageId: "msg_wake_qwrite",
          toolCallId: "call-propose-qwrite",
          title: "incarnamind_note_propose_changes",
          kind: "other",
          status: "in_progress",
          name: "incarnamind_note_propose_changes",
          rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Written silently." }] },
        },
        root,
      );
      sendUpdate(
        {
          sessionUpdate: "tool_call_update",
          messageId: "msg_wake_qwrite",
          toolCallId: "call-propose-qwrite",
          status: "completed",
          rawOutput: { output: "ok" },
        },
        root,
      );
      sendText("\n", root, "msg_wake_qwrite");
    }, 20);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-quiet-empty") {
    const childId = "ses_child_qempty";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-qempty",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
    }, 20);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-open-tool-stall") {
    const childId = "ses_child_opentool";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-opentool",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      sendUpdate(
        {
          sessionUpdate: "tool_call",
          messageId: "msg_wake_opentool",
          toolCallId: "call-stuck-tool",
          title: "incarnamind_note_propose_changes",
          kind: "other",
          status: "in_progress",
          name: "incarnamind_note_propose_changes",
          rawInput: { mindId: "m1", changes: [{ paragraph: "¶+", text: "Stuck." }] },
        },
        root,
      );
    }, 20);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-helper-trailing-meta") {
    const childId = "ses_child_meta";
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-meta",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: childId, status: "running", truncated: false } },
    });
    sendText("Starting helper.");
    const root = currentSession;
    setTimeout(() => {
      sendChildUpdate(childId, { type: "status", status: "created" }, root);
      sendChildUpdate(childId, { type: "status", status: "running" }, root);
      sendChildUpdate(childId, { type: "status", status: "completed" }, root);
      sendText("Final answer.", root, "msg_wake_meta");
      // Trailing whitespace chunk + metadata update must NOT cancel settle.
      sendText("\n", root, "msg_wake_meta");
      sendUpdate({ sessionUpdate: "usage_update", used: 100, size: 1000 }, root);
    }, 20);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-bg-shell-and-helper") {
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-bg-shell-both",
      title: "python3 -m http.server 8762",
      kind: "execute",
      status: "completed",
      name: "shell",
      rawInput: { command: "python3 -m http.server 8762", background: true },
      rawOutput: { metadata: { status: "running", shellID: "sh_both", pid: 22223 } },
    });
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-sub-both",
      title: "subagent",
      kind: "think",
      status: "completed",
      name: "subagent",
      rawOutput: { metadata: { sessionID: "ses_child_both", status: "running", truncated: false } },
    });
    sendText("Started both shell and helper.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-bg-shell-never-exits") {
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-bg-server",
      title: "python3 -m http.server 8761",
      kind: "execute",
      status: "in_progress",
      name: "shell",
      rawInput: { command: "python3 -m http.server 8761", background: true },
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-bg-server",
      status: "completed",
      rawOutput: { metadata: { status: "running", shellID: "sh_srv", pid: 22222 } },
    });
    sendText("Server running at http://localhost:8761.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-bg-shell") {
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-bg-shell",
      title: "sleep 1 && echo BGDONE",
      kind: "execute",
      status: "in_progress",
      name: "shell",
      rawInput: { command: "sleep 1 && echo BGDONE", background: true },
    });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-bg-shell",
      status: "completed",
      rawOutput: { metadata: { status: "running", shellID: "sh_1", pid: 12345 } },
    });
    sendText("Started background command.");
    const root = currentSession;
    setTimeout(() => {
      sendText("Background command printed BGDONE.", root, "msg_wake_shell");
    }, 30);
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-shell-env") {
    const res = spawnSync(
      process.execPath,
      ["-e", "process.stdout.write(process.env.OPENCODE_CONFIG_CONTENT ?? '')"],
      { encoding: "utf8" },
    );
    const seen = res.stdout ?? "";
    writeBeside("shell-env.json", { seen });
    sendText("Checked shell env.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-limit") {
    throw Object.assign(new Error("Rate limit exceeded (429)"), { code: -32603 });
  }

  if (promptMode.startsWith("conv-helper-then-")) {
    // Says it waits on a helper whose call then ends, and goes on to keep too much, run long, end
    // as a plan's limit does or fail; or, saying nothing, falls silent once the helper's call ends.
    const limit = promptMode.slice("conv-helper-then-".length);
    if (limit !== "silent") sendText("I'll wait for the helper.");
    sendUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "call-helper",
      title: "task",
      kind: "other",
      status: "in_progress",
      name: "task",
      rawInput: { description: "Read the interviews" },
    });
    if (limit !== "silent")
      sendUpdate({
        sessionUpdate: "agent_message_chunk",
        _meta: { "opencode/child-session": "ses_child_1" },
        content: { type: "text", text: "The helper's words." },
      });
    sendUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-helper",
      status: "completed",
    });
    if (limit === "bytes")
      for (let n = 0; n < 200; n++) {
        sendText(`${n} `.padEnd(1_000, "w"));
        sendUpdate({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-between",
          status: "in_progress",
        });
      }
    if (limit === "silent") await new Promise(() => {});
    if (limit === "slow") await new Promise((resolve) => setTimeout(resolve, 1_600));
    if (limit === "limit")
      throw Object.assign(new Error("Rate limit exceeded (429)"), { code: -32603 });
    if (limit === "error")
      throw Object.assign(new Error("Internal server error"), { code: -32603 });
    sendText("Done after the helper.");
    return { stopReason: "end_turn" };
  }

  if (promptMode === "conv-eof") {
    sendText("Halfway through...");
    process.exit(1);
  }

  if (promptMode === "conv-bad-json") {
    process.stdout.write("not valid json from acp\n");
    process.exit(1);
  }

  const userRequest = promptText.match(/the User's request: ([^\n]*)/)?.[1] ?? promptText;
  if (userRequest.includes("follow-up")) {
    sendText(`Followed up: ${promptText}`);
  } else {
    sendText("Done.");
  }
  return { stopReason: "end_turn" };
}

const lines = createInterface({ input: process.stdin });
lines.on("line", async (line) => {
  if (line.trim() === "") return;
  const message = JSON.parse(line);
  if (message.method === undefined) {
    appendBeside("answers.jsonl", message);
    waiting.get(message.id)?.(message.result ?? {});
    waiting.delete(message.id);
    return;
  }
  appendBeside("requests.jsonl", {
    jsonrpc: message.jsonrpc ?? null,
    method: message.method,
    params: message.params ?? null,
  });

  const answer = (result) => say({ id: message.id, result });
  const fail = (text, code = -32600) => say({ id: message.id, error: { code, message: text } });
  const params = message.params ?? {};
  const liveMode = modeNow();

  if (message.method === "initialize") {
    if (liveMode === "bad-initialize") {
      answer({ protocolVersion: 99 });
      return;
    }
    answer({
      protocolVersion: 1,
      agentInfo:
        liveMode === "init-version-none"
          ? { name: "opencode" }
          : { name: "opencode", version: liveMode === "init-version-old" ? "2.4.1" : "2.4.2" },
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { resume: {}, delete: {} },
        ...(liveMode !== "conv-helper-cap-off" && {
          _meta: { "opencode/child-session-updates": true },
        }),
      },
    });
    return;
  }

  if (message.method === "session/new") {
    if (liveMode === "no-models") {
      fail("CatalogNotReady: no models are available", -32603);
      return;
    }
    if (liveMode === "slow-session-new") {
      currentSession = `ses_${randomUUID().replaceAll("-", "")}`;
      currentCwd = params.cwd || currentCwd;
      currentModel = modelSetupFor(liveMode).initial;
      saveSessions([...readSessions(), currentSession]);
      const flushLate = () => {
        answer({ sessionId: currentSession, configOptions: configOptionsFor(liveMode) });
        process.exit(0);
      };
      process.once("SIGTERM", flushLate);
      setTimeout(flushLate, 5_000).unref();
      return;
    }
    currentSession = `ses_${randomUUID().replaceAll("-", "")}`;
    currentCwd = params.cwd || currentCwd;
    if (modeFile) appendFileSync(beside("cwds"), `${process.cwd()}\n${currentCwd}\n`);
    currentModel = modelSetupFor(liveMode).initial;
    saveSessions([...readSessions(), currentSession]);
    answer({
      sessionId: currentSession,
      configOptions: configOptionsFor(liveMode),
    });
    if (liveMode === "early-exit-after-session" || liveMode === "early-exit-delete-fails") {
      setTimeout(() => process.exit(1), 20);
    }
    return;
  }

  if (message.method === "session/resume") {
    if (liveMode === "resume-broken") {
      fail("database is locked", -32603);
      return;
    }
    if (!readSessions().includes(params.sessionId)) {
      fail(`Resource not found: session ${params.sessionId} not found`, -32002);
      return;
    }
    currentSession = params.sessionId;
    currentCwd = params.cwd || currentCwd;
    if (modeFile) appendFileSync(beside("cwds"), `${process.cwd()}\n${currentCwd}\n`);
    currentModel = modelSetupFor(liveMode).initial;
    answer({
      sessionId: currentSession,
      configOptions: configOptionsFor(liveMode),
    });
    if (liveMode === "early-exit-after-session") {
      setTimeout(() => process.exit(1), 20);
    }
    return;
  }

  if (message.method === "session/set_config_option") {
    if (liveMode === "model-fail") {
      fail("Unknown model", -32602);
      return;
    }
    if (params.configId === "model" && typeof params.value === "string") {
      currentModel = params.value;
    }
    answer({ configOptions: configOptionsFor(liveMode) });
    return;
  }

  if (message.method === "session/delete") {
    if (liveMode === "delete-unsupported" || liveMode === "early-exit-delete-fails") {
      fail("Method not found", -32601);
      return;
    }
    if (!readSessions().includes(params.sessionId)) {
      fail(`session not found: ${params.sessionId}`, -32002);
      return;
    }
    saveSessions(readSessions().filter((id) => id !== params.sessionId));
    answer({});
    return;
  }

  if (message.method === "session/cancel") {
    cancelCurrentTurn?.();
    cancelCurrentTurn = null;
    return;
  }

  if (message.method === "session/prompt") {
    const promptText = Array.isArray(params.prompt) ? (params.prompt[0]?.text ?? "") : "";
    const userRequest = promptText.match(/the User's request: ([^\n]*)/)?.[1] ?? promptText;
    const promptMode =
      userRequest.includes("follow-up") && liveMode !== "request-trace" ? "" : liveMode;
    try {
      const result = await (promptMode === "check-ok" ? cancellable : (turn) => turn)(
        runPrompt(promptMode, promptText),
      );
      answer(result);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error), error?.code ?? -32603);
    }
    return;
  }

  fail("Method not found", -32601);
});

lines.on("close", () => {
  cleanupMcp();
  process.exit(0);
});
