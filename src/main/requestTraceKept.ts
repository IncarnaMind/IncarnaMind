import { NOTE_SESSION_SERVER } from "../shared/agentSocket";
import { acpConfigOf } from "./acpConfig";
import { object } from "./agentCommand";
import { codexModelsOf, codexModeOf } from "./codexAppServer";

type Message = Record<string, unknown>;
export type TracedProtocol = "claude" | "codex" | "codex-exec" | "acp";

const text = (value: unknown) => (typeof value === "string" ? value : "");
const list = (value: unknown) => (Array.isArray(value) ? value.map(object) : []);

/** The named fields that hold a plain value: a nested one would bring along what it holds. */
function pick(source: unknown, ...names: string[]): Message {
  const from = object(source);
  return Object.fromEntries(
    names.flatMap((name) =>
      ["string", "number", "boolean"].includes(typeof from[name]) ? [[name, from[name]]] : [],
    ),
  );
}

const CLAUDE_KEPT: ReadonlySet<string> = new Set([
  "assistant",
  "user",
  "stream_event",
  "result",
  "tool_progress",
  "tool_use_summary",
  "control_cancel_request",
]);
const CLAUDE_SYSTEM_KEPT: ReadonlySet<string> = new Set([
  "status",
  "compact_boundary",
  "task_started",
  "task_progress",
  "task_notification",
  "background_tasks_changed",
  "api_retry",
]);
const CLAUDE_ASKS_KEPT: ReadonlySet<string> = new Set(["can_use_tool", "hook_callback"]);
const CLAUDE_OWN_SERVERS: ReadonlySet<string> = new Set(["incarnamind", NOTE_SESSION_SERVER]);

const CODEX_KEPT = /^(?:item|turn|rawResponseItem)\//;
const CODEX_ALSO_KEPT: ReadonlySet<string> = new Set([
  "error",
  "thread/tokenUsage/updated",
  "serverRequest/resolved",
  "mcpServer/elicitation/request",
]);
const CODEX_EXEC_KEPT = /^(?:item|turn)\.|^(?:error|thread\.started)$/;

const ACP_UPDATES_KEPT: ReadonlySet<unknown> = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "user_message_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
  "usage_update",
  "current_mode_update",
]);

const SENT_KEPT: ReadonlySet<string> = new Set([
  "turn/start",
  "turn/steer",
  "turn/interrupt",
  "session/prompt",
  "session/cancel",
]);

const CLAUDE_ANSWERS: Readonly<Record<string, (answer: Message) => Message>> = {
  initialize: (answer) => ({
    ...pick(answer, "hooks_applied", "hook_on_failure_supported", "current_permission_mode"),
    models: list(answer.models).map((model) => text(model.value)),
  }),
  get_settings: (answer) => pick(answer.effective, "disableAllHooks", "showThinkingSummaries"),
  set_permission_mode: (answer) => pick(answer, "mode"),
  interrupt: (answer) => ({
    stillQueued: Array.isArray(answer.still_queued) ? answer.still_queued.length : null,
    cancelled: Array.isArray(answer.cancelled) ? answer.cancelled.length : null,
  }),
};

const codexThread = (result: Message): Message => ({
  threadId: text(object(result.thread).id),
  ...pick(result, "model"),
  ...("approvalPolicy" in result && { mode: codexModeOf(result) }),
});
const acpSession = (result: Message): Message => {
  const { currentModel, activeMode } = acpConfigOf(result, "");
  return { ...pick(result, "sessionId"), model: currentModel, mode: activeMode };
};
const RPC_ANSWERS: Readonly<Record<string, (result: Message) => Message>> = {
  "model/list": (result) => ({ models: codexModelsOf(result).map((model) => model.value) }),
  "thread/start": codexThread,
  "thread/read": codexThread,
  "thread/resume": codexThread,
  "turn/start": (result) => ({ turnId: text(object(result.turn).id) }),
  "turn/steer": (result) => pick(result, "turnId"),
  "session/new": acpSession,
  "session/load": acpSession,
  "session/resume": acpSession,
  "session/set_model": acpSession,
  "session/set_mode": acpSession,
  "session/set_config_option": acpSession,
  "session/prompt": (result) => ({ ...pick(result, "stopReason"), usage: result.usage }),
};
const acpInitialize = (result: Message): Message => ({
  ...pick(result, "protocolVersion"),
  agent: pick(result.agentInfo, "name", "version"),
  ...pick(result.agentCapabilities, "loadSession"),
});

/**
 * What a request's trace keeps of the lines to and from the User's own AI program. The request's
 * own words, steps and questions stay whole. Everything else can tell of the User's account, their
 * settings or their other tools (ADR-0032), so of it only what is named here stays, and of a kind
 * not named here only its kind and id: a list of what to leave out would miss the next one.
 */
export function keptOfProgram(protocol: TracedProtocol) {
  const asked = new Map<unknown, { kind: string; at: number }>();
  /** What an answer answers and how long it took, for one asked in this same run. */
  const answered = (id: unknown) => {
    const ask = asked.get(id);
    asked.delete(id);
    return ask && { kind: ask.kind, ms: Math.round(performance.now() - ask.at) };
  };

  const claudeSent = (message: Message): unknown => {
    if (message.type !== "control_request") return message;
    const request = object(message.request);
    asked.set(message.request_id, { kind: text(request.subtype), at: performance.now() });
    return {
      ...pick(message, "type", "request_id"),
      request: pick(request, "subtype", "mode", "thinking_display"),
    };
  };
  const claudeReceived = (message: Message): unknown => {
    const { type, subtype } = message;
    if (CLAUDE_KEPT.has(text(type))) return message;
    if (type === "system" && CLAUDE_SYSTEM_KEPT.has(text(subtype))) return message;
    if (type === "control_request") {
      const request = object(message.request);
      if (CLAUDE_ASKS_KEPT.has(text(request.subtype))) return message;
      return { ...pick(message, "type", "request_id"), request: pick(request, "subtype") };
    }
    if (type === "control_response") {
      const response = object(message.response);
      const ask = answered(response.request_id);
      const fields = CLAUDE_ANSWERS[ask?.kind ?? ""];
      return {
        type,
        response: {
          ...pick(response, "subtype", "request_id"),
          ...ask,
          ...("error" in response && { error: response.error }),
          ...(response.subtype === "success" && fields?.(object(response.response))),
        },
      };
    }
    if (type === "system" && subtype === "init") {
      return {
        ...pick(message, "type", "subtype", "session_id", "model", "permissionMode"),
        ...pick(message, "claude_code_version"),
        servers: list(message.mcp_servers)
          .filter((server) => CLAUDE_OWN_SERVERS.has(text(server.name)))
          .map((server) => pick(server, "name", "status")),
      };
    }
    if (type === "rate_limit_event") {
      return {
        type,
        rate_limit_info: pick(message.rate_limit_info, "status", "rateLimitType", "resetsAt"),
      };
    }
    return pick(message, "type", "subtype", "uuid");
  };

  const rpcSent = (message: Message): unknown => {
    const method = text(message.method);
    if (method === "") return message;
    if ("id" in message) asked.set(message.id, { kind: method, at: performance.now() });
    if (SENT_KEPT.has(method)) return message;
    const params = object(message.params);
    return {
      ...pick(message, "id", "method"),
      params: {
        ...pick(params, "threadId", "sessionId", "model", "modelId", "modeId", "configId", "value"),
        ...("mcpServers" in params && {
          servers: list(params.mcpServers).map((server) => text(server.name)),
        }),
      },
    };
  };
  const rpcAnswer = (message: Message): unknown => {
    const ask = answered(message.id);
    const kind = ask?.kind ?? "";
    const fields = kind === "initialize" && protocol === "acp" ? acpInitialize : RPC_ANSWERS[kind];
    return {
      ...pick(message, "id"),
      ...ask,
      ok: message.error === undefined,
      ...(message.error !== undefined && { error: message.error }),
      ...(message.error === undefined && fields && { result: fields(object(message.result)) }),
    };
  };
  const codexReceived = (message: Message): unknown => {
    const method = text(message.method);
    if (method === "") return rpcAnswer(message);
    if (CODEX_KEPT.test(method) || CODEX_ALSO_KEPT.has(method)) return message;
    return {
      ...pick(message, "id", "method"),
      params: pick(message.params, "threadId", "turnId"),
    };
  };
  const acpReceived = (message: Message): unknown => {
    const method = text(message.method);
    if (method === "") return rpcAnswer(message);
    if (method === "session/request_permission") return message;
    const params = object(message.params);
    const update = object(params.update);
    // A helper's own status, which OpenCode tells beside its updates.
    const status = text(params.childSessionId) !== "" && params.type === "status";
    if (status || ACP_UPDATES_KEPT.has(update.sessionUpdate)) return message;
    return {
      ...pick(message, "id", "method"),
      params: {
        ...pick(params, "sessionId", "childSessionId"),
        ...("sessionUpdate" in update && {
          update: {
            ...pick(update, "sessionUpdate"),
            ...(update.sessionUpdate === "config_option_update" && acpSession(update)),
          },
        }),
      },
    };
  };

  return {
    sent(message: Message): unknown {
      if (protocol === "claude") return claudeSent(message);
      return protocol === "codex-exec" ? message : rpcSent(message);
    },
    received(message: Message): unknown {
      if (protocol === "claude") return claudeReceived(message);
      if (protocol === "acp") return acpReceived(message);
      if (protocol === "codex") return codexReceived(message);
      return CODEX_EXEC_KEPT.test(text(message.type)) ? message : pick(message, "type");
    },
    /** A line that couldn't be read may be a cut-off answer about the program: only its size. */
    unread(line: string): unknown {
      return { bytes: Buffer.byteLength(line), json: line.trimStart().startsWith("{") };
    },
  };
}
