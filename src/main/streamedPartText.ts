import type { OwnAiProgress } from "../core/agents/ownAiProgress";

/**
 * Tracks streamed reply text across deltas without rescanning the full buffer on each chunk,
 * attaching `delta` on continuation chunks only when `filesMode` is enabled (#4392).
 */
export function createStreamedPart(filesMode?: boolean) {
  let text = "";
  let emitted = false;
  return {
    text: () => text,
    reset() {
      text = "";
      emitted = false;
    },
    append(
      delta: string,
      substantive = delta.trim() !== "",
    ): Extract<OwnAiProgress, { kind: "said" }> | null {
      const wasEmitted = emitted;
      text = `${text}${delta}`;
      if (!emitted && substantive) emitted = true;
      if (!emitted) return null;
      return { kind: "said", text, ...(filesMode && wasEmitted && { delta }) };
    },
  };
}
