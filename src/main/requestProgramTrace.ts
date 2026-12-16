import type { ChildProcess } from "node:child_process";
import type { Writable } from "node:stream";
import {
  LOG_PROGRAM_KINDS,
  type RequestTrace,
  type RequestTraceChannel,
} from "../core/agents/requestTrace";
import { object } from "./agentCommand";
import { recordStderr } from "./requestTraceStderr";

const text = (value: unknown) => (typeof value === "string" ? value : "");

const CLAUDE_TOOL_KIND: Readonly<Record<string, string>> = {
  Bash: "execute",
  Read: "read",
  Edit: "edit",
  Write: "edit",
  MultiEdit: "edit",
  NotebookEdit: "edit",
  Grep: "search",
  Glob: "search",
  LS: "search",
  WebFetch: "fetch",
  WebSearch: "fetch",
  Task: "subagent",
  Agent: "subagent",
  TodoWrite: "think",
  Think: "think",
};

const CODEX_ITEM_KIND: Readonly<Record<string, string>> = {
  commandExecution: "execute",
  command_execution: "execute",
  fileChange: "edit",
  file_change: "edit",
  webSearch: "fetch",
  web_search: "fetch",
  imageView: "read",
  image_view: "read",
  collabToolCall: "subagent",
  collab_tool_call: "subagent",
  mcpToolCall: "mcpToolCall",
  mcp_tool_call: "mcpToolCall",
};

const acpKind = (raw: string): string => (LOG_PROGRAM_KINDS.has(raw) ? raw : "other");

type Message = Record<string, unknown>;
type Protocol = "claude" | "codex" | "codex-exec" | "acp";

export function traceProgram(protocol: Protocol, channel: RequestTraceChannel | undefined) {
  if (!channel) return undefined;
  const pending = new Map<string, ReturnType<RequestTrace["step"]>>();
  const responses = new Set<string>();
  const steps = new Set<string>();
  const usageByScope = new Map<string, string>();
  const reportedClaudeModel = new WeakSet<RequestTrace>();
  const prompted = new WeakSet<RequestTrace>();

  const model = (trace: RequestTrace, id: string) => {
    if (id && responses.has(id)) return;
    if (id) responses.add(id);
    trace.modelRequest();
  };
  const step = (trace: RequestTrace, id: string, name: string, input: unknown) => {
    if (!id || steps.has(id)) return;
    pending.set(id, trace.step("program", name, input));
    steps.add(id);
  };
  const done = (id: string, ok: boolean, result: unknown) => {
    const finish = pending.get(id);
    pending.delete(id);
    finish?.(ok, result);
  };
  const claudePart = (trace: RequestTrace, part: Message) => {
    if (part.type === "text" && text(part.text).trim()) trace.firstText();
    if (part.type === "tool_use" || part.type === "server_tool_use") {
      const name = text(part.name);
      if (name.startsWith("mcp__incarnamind__") || name.startsWith("mcp__incarnamind_note__")) {
        trace.firstTool();
      } else {
        step(trace, text(part.id), CLAUDE_TOOL_KIND[name] ?? "other", part.input);
      }
    }
    if (part.type === "tool_result" || String(part.type).endsWith("_tool_result")) {
      done(text(part.tool_use_id), part.is_error !== true, part.content);
    }
  };
  const claude = (trace: RequestTrace, message: Message) => {
    if (message.type === "stream_event") {
      const event = object(message.event);
      if (event.type === "message_start") {
        reportedClaudeModel.add(trace);
        model(trace, text(object(event.message).id));
      }
      if (event.type === "content_block_start") claudePart(trace, object(event.content_block));
      const delta = object(event.delta);
      if (delta.type === "text_delta" && text(delta.text).trim()) trace.firstText();
    }
    if (message.type === "assistant" || message.type === "user") {
      const reply = object(message.message);
      if (message.type === "assistant" && reply.usage && !reportedClaudeModel.has(trace)) {
        model(trace, text(reply.id));
      }
      if (Array.isArray(reply.content)) {
        for (const part of reply.content) claudePart(trace, object(part));
      }
    }
    if (message.type === "result") {
      if (!message.is_error && text(message.result).trim()) trace.firstText();
    }
    if (message.type !== "system") return;
    const id = text(message.task_id);
    if (message.subtype === "task_started") step(trace, id, "backgroundTask", message);
    if (message.subtype === "task_notification") {
      done(id, message.status === "completed", message);
    }
    if (message.subtype === "status" && message.status === "compacting") {
      step(trace, "compaction", "compaction", undefined);
    }
    if (message.subtype === "compact_boundary") {
      done("compaction", true, message);
      steps.delete("compaction");
    }
  };

  const usage = (trace: RequestTrace, scope: string, report: unknown) => {
    const key = JSON.stringify(report);
    if (report === undefined || usageByScope.get(scope) === key) return;
    usageByScope.set(scope, key);
    trace.modelRequest();
  };
  const codex = (trace: RequestTrace, message: Message) => {
    const method = text(message.method) || text(message.type);
    const params = method === message.method ? object(message.params) : message;
    if (method === "thread/tokenUsage/updated") {
      const report = object(params.tokenUsage);
      if (report.last) usage(trace, text(params.threadId), report.total ?? report.last);
    }
    if (!["item/started", "item/completed", "item.started", "item.completed"].includes(method))
      return;
    const item = object(params.item);
    const kind = text(item.type);
    if (kind === "agentMessage" || kind === "agent_message") {
      if (protocol === "codex-exec" && text(item.text).trim()) trace.firstText();
      return;
    }
    if (["reasoning", "userMessage", "user_message", "error", ""].includes(kind)) return;
    if (
      (kind === "mcpToolCall" || kind === "mcp_tool_call") &&
      (item.server === "incarnamind" || item.server === "incarnamind_note")
    ) {
      trace.firstTool();
      return;
    }
    const id = `${text(params.threadId)}:${text(item.id)}`;
    step(trace, id, CODEX_ITEM_KIND[kind] ?? "other", item.arguments ?? item.command);
    if (method.endsWith("completed")) {
      done(
        id,
        item.status !== "failed" &&
          item.status !== "declined" &&
          !item.error &&
          (typeof item.exitCode !== "number" || item.exitCode === 0),
        item.result ?? item.error ?? item.aggregatedOutput ?? item.aggregated_output ?? item,
      );
    }
  };

  const acp = (trace: RequestTrace, message: Message) => {
    const params = object(message.params);
    const update = object(params.update);
    const kind = update.sessionUpdate;
    const child = text(params.childSessionId);
    const session = child || text(params.sessionId);
    if (child && params.type === "status") {
      const id = `child:${child}`;
      if (params.status === "running") step(trace, id, "subagent", params);
      if (["completed", "failed", "cancelled"].includes(text(params.status))) {
        done(id, params.status === "completed", params);
      }
    }
    const messageId = text(update.messageId) || text(params.messageId);
    if (
      messageId &&
      ["usage_update", "agent_message_chunk", "agent_thought_chunk"].includes(text(kind))
    ) {
      model(trace, `${session}:${messageId}`);
    }
    if (!child && kind === "agent_message_chunk" && text(object(update.content).text).trim())
      trace.firstText();
    if (kind !== "tool_call" && kind !== "tool_call_update") return;
    const meta = object(update._meta);
    const gooseMeta = object(object(meta.goose).toolCall);
    const raw = object(update.rawInput);
    const rawName =
      text(update.name) ||
      text(meta.toolName) ||
      text(gooseMeta.toolName) ||
      text(raw.tool) ||
      text(update.title);
    const callId = text(update.toolCallId);
    const isOurServer =
      rawName.startsWith("incarnamind_") ||
      rawName.startsWith("mcp__incarnamind__") ||
      rawName.startsWith("mcp__incarnamind_note__") ||
      rawName.startsWith("mcp_incarnamind_note_") ||
      rawName.startsWith("Run mcp_incarnamind_note_") ||
      text(meta.mcpServer) === "incarnamind_note" ||
      text(gooseMeta.extensionName) === "incarnamind_note" ||
      callId.startsWith("mcp__incarnamind_note__");
    if (isOurServer) {
      trace.firstTool();
      return;
    }
    if (!callId) return;
    const id = `${session}:${callId}`;
    step(trace, id, acpKind(text(update.kind)), update.rawInput);
    if (["completed", "failed", "cancelled"].includes(text(update.status))) {
      done(id, update.status === "completed", update.rawOutput ?? update.content);
    }
  };

  return {
    instructions(instructions: string) {
      channel.current()?.record("instructions", instructions);
    },
    send(message: Message, requestId?: string) {
      const id =
        requestId ?? (protocol === "codex" ? text(object(message.params).clientUserMessageId) : "");
      const trace = id ? channel.forRequest(id) : channel.current();
      trace?.record("program.send", message);
      if (
        trace &&
        (message.type === "user" ||
          "prompt" in message ||
          ["turn/start", "turn/steer", "session/prompt"].includes(text(message.method)))
      ) {
        prompted.add(trace);
      }
    },
    receive(message: Message, requestId?: string) {
      const trace = requestId ? channel.forRequest(requestId) : channel.current();
      if (!trace) return;
      trace.record("program.event", message);
      if (!prompted.has(trace)) return;
      if (protocol === "claude") claude(trace, message);
      else if (protocol === "acp") acp(trace, message);
      else codex(trace, message);
    },
    unreadable(line: string) {
      channel.current()?.record("program.output", line);
    },
    stderr(child: ChildProcess) {
      if (channel.recording !== false && child.stderr) {
        return recordStderr(child.stderr, (line) =>
          channel.current()?.record("program.stderr", line),
        );
      }
    },
  };
}

export function claudeWriter(program: ReturnType<typeof traceProgram>) {
  return (stdin: Writable, message: Message, requestId?: string) => {
    if (!stdin.writable) return;
    program?.send(message, requestId);
    stdin.write(`${JSON.stringify(message)}\n`);
  };
}
