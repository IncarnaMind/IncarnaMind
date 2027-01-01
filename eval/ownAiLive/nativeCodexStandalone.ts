import { refusalOf } from "../../src/main/codexAsks";
import { type NativeProtocol, type NativeProtocolContext, object, text } from "./nativeProtocol";

export const CODEX_STANDALONE_ARGS = ["app-server", "--listen", "stdio://"];

export function codexStandalone(ctx: NativeProtocolContext): NativeProtocol {
  const { options, send, emit, words, conclude, toolCalls, permissionAsks, errors } = ctx;
  const streamed = new Set<string>();
  let threadId = "";
  return {
    start() {
      send({
        id: 1,
        method: "initialize",
        params: {
          clientInfo: { name: "everyday", version: "1" },
          capabilities: { experimentalApi: true },
        },
      });
    },
    handle(frame) {
      const params = object(frame.params);
      if (
        frame.method &&
        frame.id === undefined &&
        text(params.threadId) &&
        params.threadId !== threadId
      )
        return;
      if (frame.error) {
        conclude(JSON.stringify(frame.error));
        return;
      }
      if (frame.id === 1 && frame.method === undefined) {
        send({ method: "initialized", params: {} });
        send({
          id: 2,
          method: "thread/start",
          params: { cwd: options.cwd, ...(options.model ? { model: options.model } : {}) },
        });
      } else if (frame.id === 2 && frame.method === undefined) {
        threadId = text(object(object(frame.result).thread).id);
        if (!threadId) {
          conclude("Codex returned no thread");
          return;
        }
        send({
          id: 3,
          method: "turn/start",
          params: { threadId, input: [{ type: "text", text: options.prompt }] },
        });
        emit("request:session/prompt");
      } else if (typeof frame.method === "string" && frame.id !== undefined) {
        const method = frame.method;
        const askedAtMs = Date.now();
        const allowed =
          (method === "item/commandExecution/requestApproval" ||
            method === "item/fileChange/requestApproval") &&
          (!Array.isArray(params.availableDecisions) ||
            params.availableDecisions.includes("accept"));
        const id = typeof frame.id === "number" ? frame.id : text(frame.id);
        emit("request_permission", { id, name: method, toolCallId: text(params.itemId) });
        const denial = refusalOf(method, params);
        if (!allowed) errors.push(`Standalone permission declined: ${method}`);
        if (allowed) send({ id: frame.id, result: { decision: "accept" } });
        else if (denial) send({ id: frame.id, result: denial });
        else send({ id: frame.id, error: { code: -32601, message: "Unsupported request" } });
        emit("request_permission:response", {
          id,
          outcome: allowed ? "selected" : "cancelled",
          optionId: allowed ? "allow-once" : "reject-once",
        });
        permissionAsks.push({
          method,
          request: params,
          answer: allowed ? "allow_once" : "decline",
          askedAtMs,
          answeredAtMs: Date.now(),
        });
      } else if (frame.method === "item/started" || frame.method === "item/completed") {
        const item = object(params.item);
        if (frame.method === "item/started" && item.type === "commandExecution") {
          if (text(item.command))
            toolCalls.push({
              kind: "execute",
              title: text(item.command),
              rawInput: { command: item.command },
            });
          for (const action of Array.isArray(item.commandActions)
            ? item.commandActions.map(object)
            : []) {
            if (action.type === "read")
              toolCalls.push({ kind: "read", rawInput: { path: action.path } });
          }
        }
        if (item.type === "commandExecution" || item.type === "fileChange")
          emit(frame.method === "item/started" ? "tool_call" : "tool_call_update", {
            toolCallId: text(item.id),
            name: text(item.type),
            status: frame.method === "item/started" ? "in_progress" : text(item.status),
          });
        if (frame.method === "item/completed" && item.type === "agentMessage") {
          if (!streamed.has(text(item.id)) && !ctx.reply()) words(text(item.text));
          else if (text(item.text)) ctx.setReply(text(item.text));
        }
      } else if (frame.method === "item/agentMessage/delta") {
        streamed.add(text(params.itemId));
        words(text(params.delta));
      } else if (frame.method === "turn/completed") {
        const turn = object(params.turn);
        if (turn.status !== "completed")
          conclude(text(object(turn.error).message) || `Codex turn ${text(turn.status)}`);
        else conclude();
      } else if (frame.method === "error" && params.willRetry !== true)
        conclude(text(object(params.error).message) || "Codex failed");
    },
  };
}
