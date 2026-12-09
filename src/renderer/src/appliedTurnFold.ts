import * as Y from "yjs";
import {
  type AppliedBlockRevertEntry,
  diffFragmentSnapshots,
  type FragmentBlockSnapshot,
  fragmentSnapshotsEqual,
  mergeRevertEntries,
  snapshotFragment,
} from "../../shared/appliedBlockRevert";
import { checkpointBeforeAccept } from "../../shared/askedChanges";
import type { ChangeCounts } from "./changeFacts";
import { core } from "./core";
import type { planChanges } from "./editor/arrivedChanges";
import type { FollowedSteps, UndoStack, UndoStep } from "./editor/editorUndo";
import { useAppStore } from "./store";

export interface TurnFold {
  turn: string;
  requests: ReadonlySet<string>;
  facts: ChangeCounts;
  planned: ReturnType<typeof planChanges>;
  afterEditable?: ReadonlyMap<string, FragmentBlockSnapshot>;
  revert?: AppliedBlockRevertEntry[];
  checkpoint?: Promise<{ id: string } | null>;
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

const ALL_PENDING = () => true;

/** Snapshots accepted block content stripped of pending Proposals and app-owned metadata (#4272). */
export const snapshotUserEditable = (blocks: Y.XmlFragment): Map<string, FragmentBlockSnapshot> =>
  snapshotFragment(blocks, ALL_PENDING, { editableOnly: true });

/** Reuses the prior write's Checkpoint when folding, or saves one `"accept"` Checkpoint for `turn`. */
export function checkpointForTurnWrite(
  foldInto: { fold: TurnFold } | null,
  doc: Y.Doc,
  mindId: string,
  requests: ReadonlySet<string>,
  turn: string | undefined,
  enabled = true,
): Promise<{ id: string } | null> | undefined {
  if (foldInto) return foldInto.fold.checkpoint;
  if (!enabled || !checkpointBeforeAccept(doc, requests)) return undefined;
  const saved = turn
    ? core.saveCheckpoint(mindId, "accept", { turnId: turn })
    : core.saveCheckpoint(mindId, "accept");
  return saved.catch((error) => {
    useAppStore.getState().reportError(error);
    return null;
  });
}

/** Computes the post-accept user-editable snapshot and composed per-request revert entries (#4272). */
export function finishTurnFoldRevert(
  foldInto: { fold: TurnFold } | null,
  beforeBlocks: ReadonlyMap<string, FragmentBlockSnapshot>,
  blocks: Y.XmlFragment,
): {
  afterEditable: Map<string, FragmentBlockSnapshot>;
  revert: AppliedBlockRevertEntry[] | undefined;
} {
  const afterEditable = snapshotUserEditable(blocks);
  const afterBlocks = snapshotFragment(blocks, ALL_PENDING);
  const stepRevert = diffFragmentSnapshots(beforeBlocks, afterBlocks);
  const revert = foldInto
    ? mergeRevertEntries(foldInto.fold.revert, stepRevert, afterBlocks)
    : stepRevert;
  return { afterEditable, revert };
}

export function foldMatch<T extends { mindId: string; followed: { onTop(): boolean } | null }>(
  prior: T | undefined,
  mindId: string,
  turn: string | undefined,
  currentEditable?: ReadonlyMap<string, FragmentBlockSnapshot>,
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
  if (!fold || fold.turn !== turn) return null;
  if (currentEditable && !fragmentSnapshotsEqual(fold.afterEditable, currentEditable)) return null;
  return { edit: prior, fold };
}

export function matchTurnFold<T extends { mindId: string; followed: { onTop(): boolean } | null }>(
  prior: T | undefined,
  mindId: string,
  turn: string | undefined,
  blocks: Y.XmlFragment,
): {
  foldInto: { edit: T; fold: TurnFold } | null;
  beforeBlocks: ReadonlyMap<string, FragmentBlockSnapshot>;
} {
  const beforeBlocks = snapshotFragment(blocks, ALL_PENDING);
  const currentEditable = snapshotUserEditable(blocks);
  const foldInto = foldMatch(prior, mindId, turn, currentEditable);
  return { foldInto, beforeBlocks };
}

export type TurnFoldMatch<T> = { edit: T; fold: TurnFold } | null;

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

export function rememberTurnFold(
  edit: object,
  turn: string | undefined,
  merged: Pick<TurnFold, "requests" | "facts" | "planned">,
  afterEditable: ReadonlyMap<string, FragmentBlockSnapshot> | undefined,
  revert: AppliedBlockRevertEntry[] | undefined,
  checkpoint: Promise<{ id: string } | null> | undefined,
  cancelOffer: (() => void) | null,
): void {
  if (turn) {
    turnFolds.set(edit, {
      turn,
      ...merged,
      afterEditable,
      revert,
      checkpoint,
      cancelOffer,
    });
  }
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
