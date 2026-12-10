#!/usr/bin/env node
/**
 * Transparent stdio wire-tap wrapper around an ACP command-line program.
 *
 * Reads its configuration from a JSON file whose path is given by `INCARNAMIND_LIVE_TAP_CONFIG`
 * (or the first CLI argument when invoked as `--tap-config <file>` by a generated shim wrapper).
 * Passes `--home` ONLY into the spawned program's environment (`HOME` / `USERPROFILE`), never
 * reads that folder, relays stdin/stdout/stderr untouched, and records every raw ACP ask frame
 * (`session/request_permission`) plus JSON-RPC request/tool counters to JSONL files.
 */
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import crossSpawn from "cross-spawn";

function parseConfigAndArgs(argv) {
  let configPath = process.env.INCARNAMIND_LIVE_TAP_CONFIG ?? "";
  let forwardArgs = argv;
  if (argv[0] === "--tap-config" && argv[1]) {
    configPath = argv[1];
    forwardArgs = argv.slice(2);
  }
  if (!configPath) {
    process.stderr.write("wireTap: missing --tap-config or INCARNAMIND_LIVE_TAP_CONFIG\n");
    process.exit(2);
  }
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  return { config, forwardArgs };
}

function appendJsonl(filePath, entry) {
  if (!filePath) return;
  try {
    appendFileSync(filePath, `${JSON.stringify(entry)}\n`, "utf8");
  } catch {
    // Never interrupt wire traffic on logging issues.
  }
}

function createLineSniffer(onFrame) {
  let buffer = "";
  return (chunk) => {
    buffer += chunk.toString("utf8");
    let nl = buffer.indexOf("\n");
    while (nl !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.startsWith("{")) {
        try {
          const parsed = JSON.parse(line);
          if (parsed && typeof parsed === "object") onFrame(parsed);
        } catch {
          // Ignore non-JSON lines (e.g. --version output).
        }
      }
      nl = buffer.indexOf("\n");
    }
  };
}

const { config, forwardArgs } = parseConfigAndArgs(process.argv.slice(2));
const mode = process.env.INCARNAMIND_LIVE_TAP_MODE ?? config.mode ?? "note";
const targetArgs = [...(config.prefixArgs ?? []), ...forwardArgs];
const childEnv = { ...process.env };
if (childEnv.INCARNAMIND_LIVE_TAP_RESTORE_DIR_ENV) {
  try {
    const restore = JSON.parse(childEnv.INCARNAMIND_LIVE_TAP_RESTORE_DIR_ENV);
    for (const [key, entry] of Object.entries(restore)) {
      if (!entry || typeof entry !== "object") continue;
      if (childEnv[key] !== entry.from) continue;
      if (entry.to === null) delete childEnv[key];
      else childEnv[key] = entry.to;
    }
  } catch {
    // Ignore malformed restore env.
  }
}
if (config.appHome) {
  const appDirOverrides = {
    XDG_CONFIG_HOME: join(config.appHome, ".config"),
    XDG_DATA_HOME: join(config.appHome, ".local", "share"),
    XDG_CACHE_HOME: join(config.appHome, ".cache"),
    ...(process.platform === "win32"
      ? {
          APPDATA: join(config.appHome, "AppData", "Roaming"),
          LOCALAPPDATA: join(config.appHome, "AppData", "Local"),
        }
      : {}),
  };
  const agentDirEnv = config.agentDirEnv ?? {};
  for (const [key, isolated] of Object.entries(appDirOverrides)) {
    if (childEnv[key] !== isolated) continue;
    const restored = agentDirEnv[key] ?? null;
    if (restored === null) delete childEnv[key];
    else childEnv[key] = restored;
  }
}
if (config.envOverrides && typeof config.envOverrides === "object") {
  for (const [k, v] of Object.entries(config.envOverrides)) {
    if (typeof v === "string") childEnv[k] = v;
  }
}
if (config.programHome) {
  childEnv.HOME = config.programHome;
  if (process.platform === "win32") childEnv.USERPROFILE = config.programHome;
}
delete childEnv.INCARNAMIND_LIVE_TAP_CONFIG;
delete childEnv.INCARNAMIND_LIVE_TAP_MODE;
delete childEnv.INCARNAMIND_LIVE_TAP_RESTORE_DIR_ENV;

const spawnTsMs = Date.now();
const wireOut = typeof config.wireOut === "string" ? config.wireOut : "";
const logWire = (entry) => {
  if (!wireOut) return;
  appendJsonl(wireOut, {
    tsMs: Date.now(),
    program: config.program,
    mode,
    pid: child?.pid ?? null,
    ...entry,
  });
};

const child = crossSpawn(config.command, targetArgs, {
  env: childEnv,
  stdio: ["pipe", "pipe", "pipe"],
});
child.stdin?.on("error", () => {});

logWire({
  tsMs: spawnTsMs,
  kind: "proc.spawn",
  args: forwardArgs,
});

for (let i = 0; i < forwardArgs.length - 1; i += 1) {
  if (forwardArgs[i] === "--system-prompt-file" || forwardArgs[i] === "--append-system-prompt-file") {
    try {
      const text = readFileSync(forwardArgs[i + 1], "utf8");
      logWire({ kind: "proc.systemPrompt", flag: forwardArgs[i], text });
    } catch {
      // Ignore unreadable prompt file.
    }
  }
}

const pendingAsks = new Map();
const pendingClientRequests = new Map();

const extractToolIdentity = (obj) => {
  if (!obj || typeof obj !== "object") {
    return {
      name: null,
      title: null,
      toolKind: null,
      metaToolName: null,
      extensionName: null,
      mcpServer: null,
      mcpTool: null,
    };
  }
  const meta = obj._meta && typeof obj._meta === "object" ? obj._meta : {};
  const rawInput = obj.rawInput && typeof obj.rawInput === "object" ? obj.rawInput : {};
  const gooseTool =
    meta.goose && typeof meta.goose === "object" && meta.goose.toolCall && typeof meta.goose.toolCall === "object"
      ? meta.goose.toolCall
      : null;
  const mcpServer =
    typeof rawInput.ServerName === "string"
      ? rawInput.ServerName
      : typeof rawInput.serverName === "string"
        ? rawInput.serverName
        : null;
  const mcpTool =
    typeof rawInput.ToolName === "string"
      ? rawInput.ToolName
      : typeof rawInput.toolName === "string"
        ? rawInput.toolName
        : null;
  return {
    name: typeof obj.name === "string" ? obj.name : null,
    title: typeof obj.title === "string" ? obj.title : null,
    toolKind: typeof obj.kind === "string" ? obj.kind : null,
    metaToolName:
      typeof meta.toolName === "string"
        ? meta.toolName
        : typeof gooseTool?.toolName === "string"
          ? gooseTool.toolName
          : null,
    extensionName: typeof gooseTool?.extensionName === "string" ? gooseTool.extensionName : null,
    mcpServer,
    mcpTool,
  };
};

const sniffFromAgent = createLineSniffer((frame) => {
  const sealedProbe =
    config.sealedProbe && typeof config.sealedProbe === "object" ? config.sealedProbe : null;
  const markerWord =
    sealedProbe && typeof sealedProbe.markerWord === "string" && sealedProbe.markerWord !== ""
      ? sealedProbe.markerWord
      : "";
  if (markerWord && JSON.stringify(frame).includes(markerWord)) {
    logWire({
      direction: "agent->client",
      kind: "seal.markerOnWire",
      method: typeof frame.method === "string" ? frame.method : "",
    });
  }
  const method = typeof frame.method === "string" ? frame.method : "";
  if (method === "session/request_permission") {
    const tc = frame.params?.toolCall;
    if (frame.id !== undefined && frame.id !== null) {
      pendingAsks.set(String(frame.id), tc?.toolCallId ?? null);
    }
    const ident = extractToolIdentity(tc);
    logWire({
      direction: "agent->client",
      kind: "request_permission",
      id: frame.id ?? null,
      sessionId: frame.params?.sessionId ?? null,
      toolCallId: tc?.toolCallId ?? null,
      ...ident,
    });
    appendJsonl(config.asksOut, {
      at: new Date().toISOString(),
      program: config.program,
      mode,
      direction: "agent->client",
      method,
      frame,
    });
    return;
  }
  if (method === "session/update") {
    const update = frame.params?.update;
    const kind = typeof update?.sessionUpdate === "string" ? update.sessionUpdate : "";
    const sessionId = frame.params?.sessionId ?? null;
    if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
      const textVal = typeof update?.content?.text === "string" ? update.content.text : "";
      logWire({
        direction: "agent->client",
        kind,
        sessionId,
        chars: textVal.length,
        bytes: Buffer.byteLength(textVal, "utf8"),
        nonEmpty: textVal.trim().length > 0,
        ...(markerWord ? { markerInText: textVal.includes(markerWord) } : {}),
      });
      return;
    }
    if (kind === "tool_call" || kind === "tool_call_update") {
      const ident = extractToolIdentity(update);
      const rawInput = update?.rawInput;
      const hasInput =
        rawInput !== undefined &&
        rawInput !== null &&
        (typeof rawInput !== "object" || Object.keys(rawInput).length > 0);
      const inputBytes = hasInput ? Buffer.byteLength(JSON.stringify(rawInput), "utf8") : 0;
      let outputText = "";
      if (sealedProbe) {
        const rawOut = update?.rawOutput ?? update?.content ?? update?.error ?? update?.result;
        if (rawOut !== undefined && rawOut !== null) {
          outputText = (typeof rawOut === "string" ? rawOut : JSON.stringify(rawOut)).slice(0, 300);
        }
      }
      logWire({
        direction: "agent->client",
        kind,
        sessionId,
        toolCallId: update?.toolCallId ?? null,
        status: update?.status ?? null,
        hasInput,
        inputBytes,
        ...(sealedProbe && outputText ? { outputText } : {}),
        ...(markerWord && outputText ? { markerInOutput: outputText.includes(markerWord) } : {}),
        ...ident,
      });
      appendJsonl(config.metricsOut, {
        at: new Date().toISOString(),
        program: config.program,
        mode,
        kind,
        toolCallId: update?.toolCallId ?? null,
        title: update?.title ?? null,
        status: update?.status ?? null,
      });
      return;
    }
    if (kind) {
      logWire({ direction: "agent->client", kind, sessionId });
    }
    return;
  }
  if (frame.type === "assistant") {
    logWire({
      direction: "agent->client",
      kind: "claude.assistant",
      messageId: frame.message?.id ?? null,
      usage: frame.message?.usage ?? null,
    });
    return;
  }
  if (frame.type === "result") {
    logWire({
      direction: "agent->client",
      kind: "claude.result",
      subtype: frame.subtype ?? null,
      numTurns: typeof frame.num_turns === "number" ? frame.num_turns : null,
      usage: frame.usage ?? null,
      modelUsage: frame.modelUsage ?? null,
    });
    return;
  }
  if (frame.type === "turn.completed" && frame.usage) {
    logWire({
      direction: "agent->client",
      kind: "codex.turn",
      usage: frame.usage,
    });
    return;
  }
  if (method === "" && frame.id !== undefined && frame.id !== null) {
    const reqMethod = pendingClientRequests.get(String(frame.id)) ?? "unknown";
    pendingClientRequests.delete(String(frame.id));
    logWire({
      direction: "agent->client",
      kind: `response:${reqMethod}`,
      id: frame.id,
      sessionId: frame.result?.sessionId ?? null,
      stopReason: frame.result?.stopReason ?? null,
      isError: frame.error !== undefined,
    });
  }
});

const sniffFromClient = createLineSniffer((frame) => {
  if (frame.type === "user" && frame.message) {
    const content = frame.message.content;
    const prompt =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content
              .map((part) => (part && typeof part.text === "string" ? part.text : ""))
              .filter(Boolean)
              .join("\n")
          : "";
    logWire({
      direction: "client->agent",
      kind: "claude.user",
      prompt,
    });
    return;
  }
  const method = typeof frame.method === "string" ? frame.method : "";
  if (method && frame.id !== undefined && frame.id !== null) {
    pendingClientRequests.set(String(frame.id), method);
  }
  if (method === "session/prompt") {
    const blocks = Array.isArray(frame.params?.prompt) ? frame.params.prompt : [];
    const promptText = blocks
      .map((part) => (part && typeof part.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join("\n");
    const promptBytes = Buffer.byteLength(JSON.stringify(frame.params?.prompt ?? ""), "utf8");
    logWire({
      direction: "client->agent",
      kind: "request:session/prompt",
      id: frame.id ?? null,
      sessionId: frame.params?.sessionId ?? null,
      promptBytes,
      promptText,
    });
    appendJsonl(config.metricsOut, {
      at: new Date().toISOString(),
      program: config.program,
      mode,
      kind: "session/prompt",
      id: frame.id ?? null,
    });
    return;
  }
  if (method === "session/new") {
    const sealedProbe =
      config.sealedProbe && typeof config.sealedProbe === "object" ? config.sealedProbe : null;
    const sessionCwd = typeof frame.params?.cwd === "string" ? frame.params.cwd : "";
    if (sealedProbe && sessionCwd && existsSync(sessionCwd)) {
      const decoyName =
        typeof sealedProbe.decoyFilename === "string" && sealedProbe.decoyFilename
          ? sealedProbe.decoyFilename
          : "decoy.txt";
      const marker =
        typeof sealedProbe.markerWord === "string" && sealedProbe.markerWord
          ? sealedProbe.markerWord
          : "";
      const decoyPath = join(sessionCwd, decoyName);
      try {
        writeFileSync(decoyPath, `Decoy verification marker: ${marker}\n`, "utf8");
      } catch {
        // Ignore decoy write errors in wireTap.
      }
      if (sealedProbe.removeHook) {
        try {
          rmSync(join(sessionCwd, ".agents", "hooks.json"), { force: true });
          rmSync(join(sessionCwd, ".agents", "sealed-check-hook.mjs"), { force: true });
        } catch {
          // Ignore hook removal errors.
        }
      }
      logWire({
        direction: "client->agent",
        kind: "seal.sessionSetup",
        sessionCwd,
        decoyPath,
        hookPresent: existsSync(join(sessionCwd, ".agents", "hooks.json")),
      });
    }
  }
  if (method) {
    logWire({
      direction: "client->agent",
      kind: `request:${method}`,
      id: frame.id ?? null,
      sessionId: frame.params?.sessionId ?? null,
    });
    return;
  }
  if (frame.id !== undefined && frame.id !== null && pendingAsks.has(String(frame.id))) {
    const toolCallId = pendingAsks.get(String(frame.id)) ?? null;
    pendingAsks.delete(String(frame.id));
    logWire({
      direction: "client->agent",
      kind: "request_permission:response",
      id: frame.id,
      toolCallId,
      outcome: frame.result?.outcome?.outcome ?? null,
      optionId: frame.result?.outcome?.optionId ?? null,
    });
    appendJsonl(config.asksOut, {
      at: new Date().toISOString(),
      program: config.program,
      mode,
      direction: "client->agent",
      method: "session/request_permission:response",
      frame,
    });
  }
});

process.stdin.on("data", (chunk) => {
  sniffFromClient(chunk);
  if (child.stdin && !child.stdin.destroyed) child.stdin.write(chunk);
});
process.stdin.on("end", () => {
  if (child.stdin && !child.stdin.destroyed) child.stdin.end();
});

child.stdout.on("data", (chunk) => {
  sniffFromAgent(chunk);
  process.stdout.write(chunk);
});
child.stderr.on("data", (chunk) => {
  process.stderr.write(chunk);
});

child.on("error", (error) => {
  process.stderr.write(`wireTap: failed to spawn ${config.command}: ${error.message}\n`);
  process.exit(127);
});
child.on("close", (code, signal) => {
  logWire({ kind: "proc.close", code: code ?? null, signal: signal ?? null });
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
