import type { NoteStep } from "../../../../core/api";

/** The Tools whose steps make or change a Note or file the User may open. */
const MAKES = new Set(["create_mind", "propose_changes", "save_as_word", "hand_over_file"]);

export type MadeKind = "note" | "changed" | "file" | "handed";

export function madeKind(step: NoteStep): MadeKind | null {
  if (step.kind !== "call" || !MAKES.has(step.tool) || step.done === false) return null;
  if (step.tool === "create_mind") return "note";
  if (step.tool === "propose_changes" && step.mindId && step.waiting) return "changed";
  if (step.tool === "save_as_word" && step.file) return "file";
  if (step.tool === "hand_over_file" && step.handed) return "handed";
  return null;
}

/** What a turn made or changed, keeping one updated card per handed file across polls and versions (#3653). */
export function madeStepsOf(steps: readonly NoteStep[]): NoteStep[] {
  const result: NoteStep[] = [];
  const handedIndex = new Map<string, number>();
  for (const step of steps) {
    const kind = madeKind(step);
    if (kind === null) continue;
    if (kind === "handed" && step.kind === "call" && step.handed) {
      const existing = handedIndex.get(step.handed.fileId);
      if (existing !== undefined) {
        result[existing] = step;
      } else {
        handedIndex.set(step.handed.fileId, result.length);
        result.push(step);
      }
      continue;
    }
    result.push(step);
  }
  return result;
}
