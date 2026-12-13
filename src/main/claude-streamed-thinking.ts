// Adapted from Orca, copyright 2026 Lovecast Inc., MIT. See NOTICE.
import { object } from "./agentCommand";
import type { createStreamedThinking } from "./streamedThinking";

export function createClaudeStreamedThinking(
  checkpoints: ReturnType<typeof createStreamedThinking>,
) {
  const streams = new Map<string, { messageId: string; blocks: Map<number, string> }>();

  return {
    observe(frame: Record<string, unknown>): void {
      const event = object(frame.event);
      const scope = String(frame.parent_tool_use_id ?? "");
      if (event.type === "message_start") {
        const earlier = streams.get(scope);
        for (const id of earlier?.blocks.values() ?? []) checkpoints.finish(id);
        const messageId = object(event.message).id;
        streams.set(scope, {
          messageId: typeof messageId === "string" ? messageId : crypto.randomUUID(),
          blocks: new Map(),
        });
        return;
      }
      if (typeof event.index !== "number") return;
      let stream = streams.get(scope);
      if (!stream) {
        stream = { messageId: crypto.randomUUID(), blocks: new Map() };
        streams.set(scope, stream);
      }
      const block = object(event.content_block);
      const delta = object(event.delta);
      if (event.type === "content_block_start" && block.type !== "thinking") {
        for (const id of stream.blocks.values()) checkpoints.finish(id);
      }
      if (event.type === "content_block_start" && block.type === "thinking") {
        const id = `${stream.messageId}/${event.index}`;
        stream.blocks.set(event.index, id);
        checkpoints.start(id);
        if (typeof block.thinking === "string") checkpoints.append(id, block.thinking);
      } else if (event.type === "content_block_stop") {
        const id = stream.blocks.get(event.index);
        if (id) checkpoints.finish(id);
      } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
        const id = stream.blocks.get(event.index);
        if (id) checkpoints.append(id, delta.thinking);
      }
    },
    finalize(frame: Record<string, unknown>): void {
      const message = object(frame.message);
      if (!Array.isArray(message.content)) return;
      const scope = String(frame.parent_tool_use_id ?? "");
      const stream = streams.get(scope);
      const messageId = String(
        message.id ?? frame.uuid ?? stream?.messageId ?? crypto.randomUUID(),
      );
      let at = 0;
      const streamed = [...(stream?.blocks.values() ?? [])];
      for (const [index, raw] of message.content.entries()) {
        const part = object(raw);
        if (part.type !== "thinking") continue;
        const id = streamed[at++] ?? `${messageId}/${index}`;
        checkpoints.finish(id, typeof part.thinking === "string" ? part.thinking : undefined);
      }
      for (const id of streamed.slice(at)) checkpoints.finish(id);
      streams.delete(scope);
    },
    finishOpen: checkpoints.finishOpen,
  };
}
