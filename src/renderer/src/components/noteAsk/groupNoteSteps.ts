import type { NoteDoing, NoteReadBatch, NoteStep } from "../../../../core/api";
import { countUniqueReads } from "../../../../shared/noteRead";
import { isHiddenOwnToolReadStep } from "../../../../shared/ownToolDescriptionRead";

export interface GroupedDocumentRead {
  readonly key: string;
  readonly documentId?: string;
  readonly documentIds?: readonly string[];
  readonly summary: string;
  readonly readBatch?: NoteReadBatch;
  readonly durationMs?: number;
}

export type GroupedStepRow =
  | { readonly kind: "reads"; readonly documents: readonly GroupedDocumentRead[] }
  | { readonly kind: "step"; readonly step: NoteStep };

type CallStep = Extract<NoteStep, { kind: "call" }>;

const NOT_RUN = new Set(["deny", "refused", "stopped", "closed"]);

/** Whether a step failed or a Document could not be read (#3940); user-denied or stopped own steps are not failures. */
export const isFailedStep = (step: NoteStep): boolean =>
  !isHiddenOwnToolReadStep(step) &&
  (((step.kind === "call" || step.kind === "libraryIndex") && step.done === false) ||
    (step.kind === "reasoning" && step.failed === true) ||
    (step.kind === "own" && step.failed === true && !(step.by && NOT_RUN.has(step.by))));

export const showInStepList = (step: NoteStep): boolean =>
  step.kind !== "said" &&
  !isHiddenOwnToolReadStep(step) &&
  (step.kind !== "reasoning" || !!step.going || !!step.failed || step.text.trim() !== "");

const isSuccessfulRead = (step: NoteStep): step is CallStep =>
  step.kind === "call" &&
  step.tool === "read_passages" &&
  !step.going &&
  !step.stopped &&
  step.done !== false;

const idsOfStep = (step: {
  documentId?: string;
  documentIds?: readonly string[];
}): readonly string[] =>
  step.documentIds !== undefined
    ? step.documentIds
    : step.documentId !== undefined && step.documentId !== ""
      ? [step.documentId]
      : [];

const readKey = (
  step: { documentId?: string; documentIds?: readonly string[]; readBatch?: NoteReadBatch },
  fallbackIndex: number,
): string => {
  if (step.readBatch?.folderId) return `folder:${step.readBatch.folderId}`;
  const ids = idsOfStep(step);
  if (ids.length === 1 && ids[0]) return `id:${ids[0]}`;
  if (ids.length > 1) return `ids:${[...new Set(ids)].sort().join(",")}`;
  return `step:${fallbackIndex}`;
};

function mergeReadBatch(
  current: NoteReadBatch | undefined,
  next: NoteReadBatch | undefined,
  mergedIds: readonly string[],
): NoteReadBatch | undefined {
  const base = current ?? next;
  if (!base) return undefined;
  const names = [...base.names];
  if (names.length < 2 && next && next !== base) {
    for (const name of next.names) {
      if (names.length >= 2) break;
      names.push(name);
    }
  }
  const folder = base.folder || next?.folder;
  const folderId = base.folderId ?? next?.folderId;
  const total =
    mergedIds.length > 0 ? mergedIds.length : Math.max(current?.total ?? 0, next?.total ?? 0);
  return {
    names,
    total,
    ...(folderId !== undefined && { folderId }),
    ...(folder !== undefined && folder !== "" && { folder }),
  };
}

function addUniqueRead(
  target: GroupedDocumentRead[],
  step: {
    documentId?: string;
    documentIds?: readonly string[];
    summary: string;
    readBatch?: NoteReadBatch;
    durationMs?: number;
  },
  fallbackIndex: number,
): void {
  const key = readKey(step, fallbackIndex);
  const existing = target.findIndex((each) => each.key === key);
  if (existing === -1) {
    target.push({
      key,
      ...(step.documentId !== undefined && { documentId: step.documentId }),
      ...(step.documentIds !== undefined && { documentIds: [...new Set(step.documentIds)] }),
      summary: step.summary,
      ...(step.readBatch && { readBatch: step.readBatch }),
      ...(step.durationMs !== undefined && { durationMs: step.durationMs }),
    });
    return;
  }
  const current = target[existing];
  if (!current) return;
  const hasAnyIds = current.documentIds !== undefined || step.documentIds !== undefined;
  const mergedIds = hasAnyIds
    ? [...new Set([...idsOfStep(current), ...idsOfStep(step)])]
    : [...idsOfStep(current)];
  const readBatch = mergeReadBatch(current.readBatch, step.readBatch, mergedIds);
  const summary = current.summary === "" && step.summary !== "" ? step.summary : current.summary;
  const durationMs =
    current.durationMs !== undefined || step.durationMs !== undefined
      ? (current.durationMs ?? 0) + (step.durationMs ?? 0)
      : undefined;
  target[existing] = {
    ...current,
    ...(hasAnyIds && { documentIds: mergedIds }),
    summary,
    ...(readBatch && { readBatch }),
    ...(durationMs !== undefined && { durationMs }),
  };
}

/**
 * Groups conversation steps for display (#3940): in-between AI remarks are omitted, consecutive
 * successful Document reads collapse into one row deduplicated per Document in first-seen order,
 * and failed reads or other steps keep their own row in chronological order.
 */
export function groupNoteSteps(steps: readonly NoteStep[]): GroupedStepRow[] {
  const rows: GroupedStepRow[] = [];
  let activeReads: GroupedDocumentRead[] | null = null;
  for (const [index, step] of steps.entries()) {
    if (!showInStepList(step)) continue;
    if (isSuccessfulRead(step)) {
      if (activeReads === null) {
        activeReads = [];
        rows.push({ kind: "reads", documents: activeReads });
      }
      addUniqueRead(activeReads, step, index);
    } else {
      activeReads = null;
      rows.push({ kind: "step", step });
    }
  }
  return rows;
}

/**
 * Steps that failed or Documents that could not be read, in order, so they stay visible when the
 * turn ends without opening the step list (#3940).
 */
export function failedStepsOf(steps: readonly NoteStep[]): NoteStep[] {
  const failed: NoteStep[] = [];
  const seenFailedReads = new Set<string>();
  for (const step of steps) {
    if (!isFailedStep(step)) continue;
    if (step.kind === "call" && step.tool === "read_passages" && step.summary !== "") {
      if (seenFailedReads.has(step.summary)) continue;
      seenFailedReads.add(step.summary);
    }
    failed.push(step);
  }
  return failed;
}

/**
 * The consecutive run of successful Document reads at the end of `steps`, deduplicated in
 * first-seen order. Empty when the AI has moved on to speaking (`said`) or another step.
 */
export function trailingReadRun(steps: readonly NoteStep[]): GroupedDocumentRead[] {
  if (steps.at(-1)?.kind === "said") return [];
  const collected: { step: CallStep; index: number }[] = [];
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index];
    if (!step) continue;
    if (step.kind === "said" || isHiddenOwnToolReadStep(step)) continue;
    if (isSuccessfulRead(step)) collected.push({ step, index });
    else break;
  }
  if (collected.length === 0) return [];
  const unique: GroupedDocumentRead[] = [];
  for (let index = collected.length - 1; index >= 0; index -= 1) {
    const item = collected[index];
    if (item) addUniqueRead(unique, item.step, item.index);
  }
  return unique;
}

/**
 * What the single live working line should show while a run of Document reads is under way
 * (#3940): counts the active reads together and keeps earlier read runs separate.
 */
export function liveReadRun(
  steps: readonly NoteStep[],
  doing: NoteDoing | null,
): { count: number; summary: string; readBatch?: NoteReadBatch } | null {
  if (doing?.kind === "call" && doing.tool === "read_passages") {
    let runStart = steps.length;
    const trailingCalls: { step: CallStep; index: number }[] = [];
    for (let index = steps.length - 1; index >= 0; index -= 1) {
      const step = steps[index];
      if (!step) continue;
      if (step.kind === "said" || isHiddenOwnToolReadStep(step)) continue;
      if (isSuccessfulRead(step)) {
        runStart = index;
        trailingCalls.push({ step, index });
      } else {
        break;
      }
    }
    const trailing: GroupedDocumentRead[] = [];
    for (let index = trailingCalls.length - 1; index >= 0; index -= 1) {
      const item = trailingCalls[index];
      if (item) addUniqueRead(trailing, item.step, item.index);
    }

    const priorReads: CallStep[] = [];
    for (let index = 0; index < runStart; index += 1) {
      const step = steps[index];
      if (step && isSuccessfulRead(step)) priorReads.push(step);
    }

    const hasDoingIds = doing.documentIds !== undefined && doing.documentIds.length > 0;
    const hasTrailingIds = trailing.some((each) => idsOfStep(each).length > 0);

    if (hasDoingIds || hasTrailingIds || doing.readBatch) {
      const merged: GroupedDocumentRead[] = [...trailing];
      if (hasDoingIds || doing.readBatch) {
        addUniqueRead(
          merged,
          {
            ...(doing.documentIds && { documentIds: doing.documentIds }),
            summary: doing.summary,
            ...(doing.readBatch && { readBatch: doing.readBatch }),
          },
          steps.length,
        );
      } else if (doing.summary !== "") {
        const trailingSummaries = new Set(trailing.map((each) => each.summary));
        if (!trailingSummaries.has(doing.summary)) {
          merged.push({ key: `doing:${steps.length}`, summary: doing.summary });
        }
      }
      const mergedIds = new Set(merged.flatMap((each) => idsOfStep(each)));
      const priorOnlyIds = new Set<string>();
      let priorExtra = 0;
      for (const prior of priorReads) {
        const ids = idsOfStep(prior);
        if (ids.length > 0) {
          for (const id of ids) {
            if (!mergedIds.has(id)) priorOnlyIds.add(id);
          }
        } else if (prior.readBatch) {
          priorExtra += prior.readBatch.total;
        } else if (prior.summary !== "") {
          priorExtra += 1;
        }
      }
      const trailingCount = countUniqueReads(merged);
      const fromDoing = Math.max(0, doing.count - (priorOnlyIds.size + priorExtra));
      const count = Math.max(trailingCount, fromDoing);
      const only = merged.length === 1 ? merged[0] : undefined;
      const lastTrailing = trailing.at(-1);
      const summary = doing.summary || lastTrailing?.summary || "";
      const readBatch =
        only?.readBatch && count <= only.readBatch.total
          ? only.readBatch
          : doing.readBatch && count <= doing.readBatch.total
            ? doing.readBatch
            : undefined;
      return { count, summary, ...(readBatch && { readBatch }) };
    }

    const trailingSummaries = new Set(
      trailing.map((each) => each.summary).filter((summary) => summary !== ""),
    );
    let trailingCount = trailing.length;
    if (doing.summary !== "" && !trailingSummaries.has(doing.summary)) {
      trailingSummaries.add(doing.summary);
      trailingCount += 1;
    }
    const priorSummaries = new Set<string>();
    for (const step of priorReads) {
      if (step.summary !== "" && !trailingSummaries.has(step.summary)) {
        priorSummaries.add(step.summary);
      }
    }
    const fromDoing = Math.max(0, doing.count - priorSummaries.size);
    const count = Math.max(trailingCount, fromDoing);
    const lastTrailing = trailing.at(-1);
    const summary = doing.summary || lastTrailing?.summary || "";
    return { count, summary };
  }
  return null;
}
