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
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import crossSpawn from "cross-spawn";
import { extractToolCallInputText } from "./toolCallInput.mjs";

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
// Claude Code says a reply's whole output only at the end of its run or in these events, and a run
// the app ends has no end of its own (#4036). The app didn't ask for them, so it doesn't get them.
const asksForPartials =
  config.partialMessages === true &&
  forwardArgs.includes("stream-json") &&
  !forwardArgs.includes("--include-partial-messages");
const targetArgs = [
  ...(config.prefixArgs ?? []),
  ...forwardArgs,
  ...(asksForPartials ? ["--include-partial-messages"] : []),
];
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
let killTimer;
const terminateChild = () => {
  child.kill("SIGTERM");
  killTimer ??= setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }, 2000);
  killTimer.unref();
};
process.on("SIGTERM", terminateChild);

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

const pendingAskIds = new Set();
const pendingClientRequests = new Map();

const extractToolIdentity = (obj) => {
  if (!obj || typeof obj !== "object") {
    return { name: null, title: null, toolKind: null, metaToolName: null, extensionName: null };
  }
  const meta = obj._meta && typeof obj._meta === "object" ? obj._meta : {};
  const gooseTool =
    meta.goose && typeof meta.goose === "object" && meta.goose.toolCall && typeof meta.goose.toolCall === "object"
      ? meta.goose.toolCall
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
  };
};

const extractErrorMessage = (err) => {
  if (typeof err === "string") return err.trim() || null;
  if (!err || typeof err !== "object") return null;
  const parts = [];
  if (typeof err.message === "string" && err.message.trim()) parts.push(err.message.trim());
  const data = err.data && typeof err.data === "object" ? err.data : null;
  const detail =
    typeof data?.details === "string"
      ? data.details.trim()
      : typeof data?.message === "string"
        ? data.message.trim()
        : typeof err.details === "string"
          ? err.details.trim()
          : "";
  if (detail && !parts.some((p) => p.includes(detail))) parts.push(detail);
  if (parts.length === 0 && typeof err.error === "string" && err.error.trim()) {
    parts.push(err.error.trim());
  } else if (parts.length === 0 && err.error && typeof err.error === "object") {
    const nested = extractErrorMessage(err.error);
    if (nested) parts.push(nested);
  }
  if (parts.length === 0 && Array.isArray(err)) {
    const joined = err.map((item) => extractErrorMessage(item)).filter(Boolean).join("; ");
    if (joined) parts.push(joined);
  }
  return parts.length > 0 ? parts.join(": ") : null;
};

let streamedMessageId = null;

const sniffFromAgent = createLineSniffer((frame) => {
  if (frame.type === "stream_event") {
    if (frame.event?.type === "message_start") streamedMessageId = frame.event.message?.id ?? null;
    if (frame.event?.type === "message_delta")
      logWire({
        direction: "agent->client",
        kind: "claude.messageDelta",
        messageId: streamedMessageId,
        usage: frame.event.usage ?? null,
      });
    return;
  }
  const method = typeof frame.method === "string" ? frame.method : "";
  if (method === "session/request_permission") {
    if (frame.id !== undefined && frame.id !== null) pendingAskIds.add(String(frame.id));
    const tc = frame.params?.toolCall;
    const ident = extractToolIdentity(tc);
    const inputText = extractToolCallInputText({
      ...ident,
      rawInput: tc?.rawInput,
      locations: tc?.locations,
    });
    logWire({
      direction: "agent->client",
      kind: "request_permission",
      id: frame.id ?? null,
      sessionId: frame.params?.sessionId ?? null,
      toolCallId: tc?.toolCallId ?? null,
      ...(inputText ? { inputText } : {}),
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
    if (
      (kind === "agent_message_chunk" || kind === "agent_thought_chunk") &&
      update?.content?.type !== "error"
    ) {
      const textVal = typeof update?.content?.text === "string" ? update.content.text : "";
      logWire({
        direction: "agent->client",
        kind,
        sessionId,
        chars: textVal.length,
        bytes: Buffer.byteLength(textVal, "utf8"),
        nonEmpty: textVal.trim().length > 0,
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
      const inputText = extractToolCallInputText({
        ...ident,
        rawInput,
        locations: update?.locations,
      });
      const hasOutput =
        kind === "tool_call_update" &&
        (update?.content !== undefined || update?.rawOutput !== undefined);
      logWire({
        direction: "agent->client",
        kind,
        sessionId,
        toolCallId: update?.toolCallId ?? null,
        status: update?.status ?? null,
        hasInput,
        inputBytes,
        ...(inputText ? { inputText } : {}),
        ...ident,
        // What the program passed on to its model, so a report can tell a cut result (#4341).
        ...(hasOutput ? { output: { content: update.content, rawOutput: update.rawOutput } } : {}),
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
    const isUpdateError =
      kind === "error" ||
      kind.endsWith("_error") ||
      update?.error !== undefined ||
      update?.content?.type === "error";
    if (isUpdateError) {
      const errorMessage = extractErrorMessage(
        update?.error ?? update?.content?.text ?? update?.content ?? update?.message ?? update,
      );
      logWire({
        direction: "agent->client",
        kind: kind || "error",
        sessionId,
        isError: true,
        ...(errorMessage ? { errorMessage } : {}),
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
      model: frame.message?.model ?? null,
      usage: frame.message?.usage ?? null,
    });
    return;
  }
  if (frame.type === "user" && Array.isArray(frame.message?.content)) {
    for (const block of frame.message.content) {
      if (block?.type !== "tool_result") continue;
      logWire({
        direction: "agent->client",
        kind: "claude.toolResult",
        toolCallId: block.tool_use_id ?? null,
        output: { content: block.content },
      });
    }
    return;
  }
  if (frame.type === "result") {
    const isError =
      frame.is_error === true || (typeof frame.subtype === "string" && frame.subtype !== "success");
    const errorMessage = isError
      ? extractErrorMessage(frame.result ?? frame.errors ?? frame.error)
      : null;
    logWire({
      direction: "agent->client",
      kind: "claude.result",
      subtype: frame.subtype ?? null,
      isError,
      ...(errorMessage ? { errorMessage } : {}),
      numTurns: typeof frame.num_turns === "number" ? frame.num_turns : null,
      usage: frame.usage ?? null,
      modelUsage: frame.modelUsage ?? null,
    });
    return;
  }
  if (frame.type === "turn.failed" || frame.type === "error") {
    const errorMessage = extractErrorMessage(frame.error ?? frame.message ?? frame);
    logWire({
      direction: "agent->client",
      kind: `codex.${frame.type}`,
      isError: true,
      ...(errorMessage ? { errorMessage } : {}),
    });
    return;
  }
  if (method === "item/completed" && frame.params?.item?.type === "mcpToolCall") {
    const item = frame.params.item;
    logWire({
      direction: "agent->client",
      kind: "codex.toolResult",
      toolCallId: item.id ?? null,
      output: { content: item.result?.content, rawOutput: item.error?.message },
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
    const resultObj = frame.result && typeof frame.result === "object" ? frame.result : null;
    const resultHasError =
      resultObj !== null &&
      (resultObj.isError === true || resultObj.is_error === true || resultObj.error !== undefined);
    const isError = frame.error !== undefined || resultHasError;
    const errorCode =
      frame.error && typeof frame.error === "object" && typeof frame.error.code === "number"
        ? frame.error.code
        : null;
    const errorMessage =
      frame.error !== undefined
        ? extractErrorMessage(frame.error)
        : resultHasError
          ? extractErrorMessage(resultObj.error ?? resultObj.message ?? resultObj)
          : null;
    logWire({
      direction: "agent->client",
      kind: `response:${reqMethod}`,
      id: frame.id,
      sessionId: resultObj?.sessionId ?? null,
      stopReason: resultObj?.stopReason ?? null,
      isError,
      ...(errorCode !== null ? { errorCode } : {}),
      ...(errorMessage ? { errorMessage } : {}),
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
  if (method) {
    logWire({
      direction: "client->agent",
      kind: `request:${method}`,
      id: frame.id ?? null,
      sessionId: frame.params?.sessionId ?? null,
    });
    return;
  }
  if (frame.id !== undefined && frame.id !== null && pendingAskIds.has(String(frame.id))) {
    pendingAskIds.delete(String(frame.id));
    logWire({
      direction: "client->agent",
      kind: "request_permission:response",
      id: frame.id,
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

let unfinishedLine = Buffer.alloc(0);
const withoutPartials = (chunk) => {
  const bytes = Buffer.concat([unfinishedLine, chunk]);
  const end = bytes.lastIndexOf(10) + 1;
  unfinishedLine = bytes.subarray(end);
  return bytes
    .subarray(0, end)
    .toString("utf8")
    .split("\n")
    .filter((line) => !line.startsWith('{"type":"stream_event"'))
    .join("\n");
};

child.stdout.on("data", (chunk) => {
  sniffFromAgent(chunk);
  process.stdout.write(asksForPartials ? withoutPartials(chunk) : chunk);
});
child.stderr.on("data", (chunk) => {
  process.stderr.write(chunk);
});

child.on("error", (error) => {
  process.stderr.write(`wireTap: failed to spawn ${config.command}: ${error.message}\n`);
  process.exit(127);
});
child.on("close", (code, signal) => {
  if (killTimer) clearTimeout(killTimer);
  logWire({ kind: "proc.close", code: code ?? null, signal: signal ?? null });
  // Exiting drops what a slow reader hasn't taken yet: a pipe holds 64 KB, a model catalog is 900.
  process.stdout.write(unfinishedLine, () => {
    process.stderr.write("", () => {
      if (signal) {
        process.removeListener("SIGTERM", terminateChild);
        process.kill(process.pid, signal);
      }
      else process.exit(code ?? 1);
    });
  });
});
