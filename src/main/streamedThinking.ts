// Adapted from Orca, copyright 2026 Lovecast Inc., MIT. See NOTICE.
import type { OwnAiProgress } from "../core/adapters";

const MAX_THOUGHT_CHARS = 16_000;
const TELL_EVERY_MS = 50;

export function createStreamedThinking(progress: ((step: OwnAiProgress) => void) | undefined) {
  type Thought = {
    startedAt: number;
    text: string;
    nextAt: number;
    pending?: ReturnType<typeof setTimeout>;
  };
  const open = new Map<string, Thought>();

  const publish = (id: string, startedAt: number, text: string, completedAt?: number) =>
    progress?.({
      kind: "thinking",
      id,
      startedAt,
      text,
      ...(completedAt !== undefined && { completedAt }),
    });

  const start = (id: string) => {
    if (!progress || open.has(id)) return;
    const startedAt = Date.now();
    open.set(id, { startedAt, text: "", nextAt: 0 });
    publish(id, startedAt, "");
  };

  const finish = (id: string, final?: string) => {
    const block = open.get(id);
    if (block?.pending !== undefined) clearTimeout(block.pending);
    open.delete(id);
    const text = (final || block?.text || "").slice(-MAX_THOUGHT_CHARS);
    if (block) publish(id, block.startedAt, text, Date.now());
    else if (text !== "") progress?.({ kind: "thinking", id, text, completedAt: Date.now() });
  };

  return {
    start,
    append(id: string, delta: string) {
      if (!progress || delta === "") return;
      if (!open.has(id)) start(id);
      const block = open.get(id);
      if (!block) return;
      block.text = (block.text + delta).slice(-MAX_THOUGHT_CHARS);
      if (block.pending !== undefined) return;
      const flush = () => {
        delete block.pending;
        block.nextAt = performance.now() + TELL_EVERY_MS;
        publish(id, block.startedAt, block.text);
      };
      const wait = block.nextAt - performance.now();
      if (wait <= 0) flush();
      else block.pending = setTimeout(flush, wait);
    },
    finish,
    forget(id: string) {
      const block = open.get(id);
      if (block?.pending !== undefined) clearTimeout(block.pending);
      open.delete(id);
    },
    finishOpen() {
      for (const id of open.keys()) finish(id);
    },
  };
}
