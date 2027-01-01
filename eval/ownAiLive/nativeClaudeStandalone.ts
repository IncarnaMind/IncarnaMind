import { type NativeProtocol, type NativeProtocolContext, object, text } from "./nativeProtocol";

export function claudeStandaloneArgs(model?: string): string[] {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-prompt-tool",
    "stdio",
    "--no-session-persistence",
    ...(model ? ["--model", model] : []),
  ];
}

export function claudeStandalone(ctx: NativeProtocolContext): NativeProtocol {
  const { options, send, emit, words, conclude, toolCalls, permissionAsks } = ctx;
  return {
    start() {
      emit("request:session/prompt");
      send({ type: "user", message: { role: "user", content: options.prompt } });
    },
    handle(frame) {
      if (frame.type === "control_request") {
        const request = object(frame.request);
        if (request.subtype !== "can_use_tool") {
          send({
            type: "control_response",
            response: {
              subtype: "error",
              request_id: frame.request_id,
              error: "Unsupported request",
            },
          });
          return;
        }
        const askedAtMs = Date.now();
        emit("request_permission", {
          id: text(frame.request_id),
          name: text(request.tool_name),
          toolCallId: text(request.tool_use_id),
        });
        send({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: frame.request_id,
            response: { behavior: "allow", updatedInput: request.input },
          },
        });
        emit("request_permission:response", {
          id: text(frame.request_id),
          outcome: "selected",
          optionId: "allow-once",
        });
        permissionAsks.push({
          method: text(request.tool_name),
          request: object(request.input),
          answer: "allow_once",
          askedAtMs,
          answeredAtMs: Date.now(),
        });
      } else if (frame.type === "stream_event") {
        const event = object(frame.event);
        const delta = object(event.delta);
        if (event.type === "content_block_delta" && delta.type === "text_delta")
          words(text(delta.text));
      } else if (frame.type === "assistant") {
        const content = object(frame.message).content;
        for (const value of Array.isArray(content) ? content : []) {
          const block = object(value);
          if (block.type !== "tool_use") continue;
          toolCalls.push({
            kind: text(block.name).toLowerCase(),
            title: text(block.name),
            rawInput: object(block.input),
          });
          emit("tool_call", {
            toolCallId: text(block.id),
            name: text(block.name),
            status: "in_progress",
          });
        }
      } else if (frame.type === "user") {
        const content = object(frame.message).content;
        for (const value of Array.isArray(content) ? content : []) {
          const block = object(value);
          if (block.type === "tool_result")
            emit("tool_call_update", {
              toolCallId: text(block.tool_use_id),
              status: block.is_error ? "failed" : "completed",
            });
        }
      } else if (frame.type === "result") {
        if (!ctx.reply()) words(text(frame.result));
        else if (text(frame.result)) ctx.setReply(text(frame.result));
        if (frame.is_error === true || frame.subtype !== "success")
          conclude(text(frame.result) || "Claude Code failed");
        else conclude();
      }
    },
  };
}
