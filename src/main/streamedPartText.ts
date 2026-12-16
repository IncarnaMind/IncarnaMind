import type { OwnAiProgress } from "../core/agents/ownAiProgress";

/**
 * Tracks streamed reply text across deltas without rescanning the full buffer on each chunk,
 * attaching `delta` on continuation chunks and `partId` per part only when `filesMode` is
 * enabled (#4392).
 */
export function createStreamedPart(filesMode?: boolean, initialPartId?: string) {
  let text = "";
  let emitted = false;
  let seq = 0;
  let currentPartId = initialPartId;
  const partIdNow = (): string | undefined => {
    if (!filesMode) return undefined;
    if (currentPartId === undefined) {
      seq += 1;
      currentPartId = `p${seq}`;
    }
    return currentPartId;
  };
  return {
    text: () => text,
    reset(nextPartId?: string) {
      text = "";
      emitted = false;
      currentPartId = nextPartId;
    },
    append(
      delta: string,
      substantive = delta.trim() !== "",
    ): Extract<OwnAiProgress, { kind: "said" }> | null {
      const wasEmitted = emitted;
      text = `${text}${delta}`;
      if (!emitted && substantive) emitted = true;
      if (!emitted) return null;
      const partId = partIdNow();
      return {
        kind: "said",
        text,
        ...(filesMode && wasEmitted && { delta }),
        ...(partId !== undefined && { partId }),
      };
    },
  };
}
