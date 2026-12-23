import { type CardStage, cardStageOf } from "../editor/checkCardStage";
import type { FileCheckView } from "../fileCheck";

/** Where a file's or a Canvas's check stands, and whether its next one goes on with sentences left. */
export function fileCheckStageOf({
  evaluation,
  progress,
  problem,
}: {
  /** Null where nothing was checked, or it couldn't be read. */
  evaluation: FileCheckView["evaluation"] | null;
  progress: Parameters<typeof cardStageOf>[0]["progress"];
  problem: boolean;
}): { stage: CardStage | null; unfinished: boolean } {
  if (!evaluation) return { stage: null, unfinished: false };
  const { health, state } = evaluation;
  // Stopped, or some sentences left unreported.
  const unfinished = health.toCheck.length > health.failed.length + health.recheck.length;
  const wholeCheck = evaluation.wholeCheck && !unfinished;
  return { stage: cardStageOf({ progress, state, wholeCheck, health, problem }), unfinished };
}
