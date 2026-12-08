import * as Y from "yjs";
import type { FragmentBlockSnapshot } from "../../shared/appliedBlockRevert";
import type { ChangeCounts } from "./changeFacts";
import type { planChanges } from "./editor/arrivedChanges";
import type { FollowedSteps, UndoStack, UndoStep } from "./editor/editorUndo";

export interface TurnFold {
  turn: string;
  requests: ReadonlySet<string>;
  facts: ChangeCounts;
  planned: ReturnType<typeof planChanges>;
  beforeBlocks?: ReadonlyMap<string, FragmentBlockSnapshot>;
  cancelOffer: (() => void) | null;
}

export const turnFolds = new WeakMap<object, TurnFold>();

/** Note-input turns whose incremental early/end writes fold into one Undo step (#4213). */
const foldableTurns = new Set<string>();

export const markTurnFoldable = (turn: string): void => {
  foldableTurns.add(turn);
};

export const unmarkTurnFoldable = (turn: string): void => {
  foldableTurns.delete(turn);
};

export function foldMatch<T extends { mindId: string; followed: { onTop(): boolean } | null }>(
  prior: T | undefined,
  mindId: string,
  turn: string | undefined,
): { edit: T; fold: TurnFold } | null {
  if (
    !prior ||
    !turn ||
    !foldableTurns.has(turn) ||
    prior.mindId !== mindId ||
    !prior.followed?.onTop()
  ) {
    return null;
  }
  const fold = turnFolds.get(prior);
  return fold && fold.turn === turn ? { edit: prior, fold } : null;
}

export function mergeTurnFacts(earlier: ChangeCounts, added: ChangeCounts): ChangeCounts {
  const removed =
    earlier.removed && added.removed
      ? {
          paragraphs: earlier.removed.paragraphs + added.removed.paragraphs,
          sentences: earlier.removed.sentences + added.removed.sentences,
          start: earlier.removed.start,
        }
      : (earlier.removed ?? added.removed);
  return {
    created: earlier.created || added.created,
    changed: earlier.changed + added.changed,
    wrote: earlier.wrote + added.wrote,
    tables: earlier.tables + added.tables,
    ...((earlier.tablesRemoved || added.tablesRemoved) && { tablesRemoved: true as const }),
    ...(removed && { removed }),
  };
}

export function combineTurnFold(
  foldInto: { fold: TurnFold } | null,
  requests: ReadonlySet<string>,
  facts: ChangeCounts,
  planned: ReturnType<typeof planChanges>,
): {
  requests: ReadonlySet<string>;
  facts: ChangeCounts;
  planned: ReturnType<typeof planChanges>;
} {
  if (!foldInto) return { requests, facts, planned };
  foldInto.fold.cancelOffer?.();
  return {
    requests: new Set([...foldInto.fold.requests, ...requests]),
    facts: mergeTurnFacts(foldInto.fold.facts, facts),
    planned: [...foldInto.fold.planned, ...planned],
  };
}

export function rememberTurnFold(edit: object, fold: TurnFold | null): void {
  if (fold) turnFolds.set(edit, fold);
}

export function liveStepsOf(edit: {
  steps: UndoStep[];
  followed: FollowedSteps | null;
}): UndoStep[] {
  const followed = edit.followed as (FollowedSteps & { inNote?: () => UndoStep[] }) | null;
  return followed && typeof followed.inNote === "function" ? followed.inNote() : edit.steps;
}

export function foldStepsInStack(steps: UndoStep[], stack: UndoStack | undefined): UndoStep[] {
  const last = steps.at(-1);
  const earlier = steps.slice(0, -1);
  if (!stack || !last || earlier.length === 0) return steps;
  last.insertions = Y.mergeDeleteSets([...earlier.map((step) => step.insertions), last.insertions]);
  last.deletions = Y.mergeDeleteSets([...earlier.map((step) => step.deletions), last.deletions]);
  for (const step of earlier) {
    const index = stack.undoStack.indexOf(step);
    if (index >= 0) stack.undoStack.splice(index, 1);
  }
  return [last];
}
