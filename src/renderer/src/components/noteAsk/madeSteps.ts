import type { NoteStep } from "../../../../core/api";

/** The Tools whose steps make or change a Note, Canvas, or file the User may preview or open. */
const MAKES = new Set([
  "create_mind",
  "propose_changes",
  "publish_canvas",
  "update_canvas",
  "save_as_word",
  "hand_over_file",
]);

export type MadeKind = "note" | "changed" | "canvas" | "file" | "handed";

export function madeKind(step: NoteStep): MadeKind | null {
  if (
    step.kind !== "call" ||
    !MAKES.has(step.tool) ||
    step.going ||
    step.stopped ||
    step.done === false
  )
    return null;
  if (step.tool === "create_mind" && step.done === true) return "note";
  if (step.tool === "propose_changes" && step.mindId && step.waiting) return "changed";
  if (step.tool === "publish_canvas" || step.tool === "update_canvas") {
    return step.canvasId ? "canvas" : null;
  }
  if (step.tool === "save_as_word" && step.file) return "file";
  if (step.tool === "hand_over_file" && step.handed) return "handed";
  return null;
}

/**
 * What a turn made or changed, keeping one card per Note, Canvas, Word file, or handed file
 * across repeated calls and polls in the same turn (#3653).
 */
export function madeStepsOf(steps: readonly NoteStep[]): NoteStep[] {
  const result: NoteStep[] = [];
  const handedIndex = new Map<string, number>();
  const fileIndex = new Map<string, number>();
  const canvasIndex = new Map<string, number>();
  const noteIndex = new Map<string, number>();
  for (const step of steps) {
    const kind = madeKind(step);
    if (kind === null || step.kind !== "call") continue;
    if (kind === "handed" && step.handed) {
      const existing = handedIndex.get(step.handed.fileId);
      if (existing !== undefined) {
        result[existing] = step;
      } else {
        handedIndex.set(step.handed.fileId, result.length);
        result.push(step);
      }
      continue;
    }
    if (kind === "file" && step.file) {
      const key = step.fileId ?? step.file.path;
      const existing = fileIndex.get(key);
      if (existing !== undefined) {
        result[existing] = step;
      } else {
        fileIndex.set(key, result.length);
        result.push(step);
      }
      continue;
    }
    if (kind === "canvas" && step.canvasId) {
      const existing = canvasIndex.get(step.canvasId);
      if (existing !== undefined) {
        result[existing] = step;
      } else {
        canvasIndex.set(step.canvasId, result.length);
        result.push(step);
      }
      continue;
    }
    if (kind === "note" || kind === "changed") {
      const key = step.mindId ? `id:${step.mindId}` : `title:${step.summary}`;
      const existing = noteIndex.get(key);
      if (existing !== undefined) {
        const previous = result[existing];
        if (kind === "changed" && previous?.kind === "call" && madeKind(previous) === "changed") {
          const requests = [...new Set([...(previous.requests ?? []), ...(step.requests ?? [])])];
          const blockIds = [...new Set([...(previous.blockIds ?? []), ...(step.blockIds ?? [])])];
          result[existing] = {
            ...previous,
            waiting: (previous.waiting ?? 0) + (step.waiting ?? 0),
            ...(requests.length > 0 && { requests }),
            ...(blockIds.length > 0 && { blockIds }),
          };
        }
        continue;
      }
      noteIndex.set(key, result.length);
    }
    result.push(step);
  }
  return result;
}
