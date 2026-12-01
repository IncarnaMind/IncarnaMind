import type { NoteDoing, NoteReadBatch, NoteStep } from "../../../../core/api";

export interface GroupedDocumentRead {
  readonly key: string;
  readonly documentId?: string;
  readonly summary: string;
  readonly readBatch?: NoteReadBatch;
}

export type GroupedStepRow =
  | { readonly kind: "reads"; readonly documents: readonly GroupedDocumentRead[] }
  | { readonly kind: "step"; readonly step: NoteStep };

type CallStep = Extract<NoteStep, { kind: "call" }>;

const NOT_RUN = new Set(["deny", "refused", "stopped", "closed"]);

/** Whether a step failed or a Document could not be read (#3940); user-denied or stopped own steps are not failures. */
export const isFailedStep = (step: NoteStep): boolean =>
  (step.kind === "call" && step.done === false) ||
  (step.kind === "own" && step.failed === true && !(step.by && NOT_RUN.has(step.by)));

const isSuccessfulRead = (step: NoteStep): step is CallStep =>
  step.kind === "call" && step.tool === "read_passages" && step.done !== false;

const readKey = (step: CallStep): string =>
  step.documentId ? `id:${step.documentId}` : `name:${step.summary}`;

function addUniqueRead(target: GroupedDocumentRead[], step: CallStep): void {
  const key = readKey(step);
  const existing = target.findIndex((each) => each.key === key);
  if (existing === -1) {
    target.push({
      key,
      ...(step.documentId !== undefined && { documentId: step.documentId }),
      summary: step.summary,
      ...(step.readBatch && { readBatch: step.readBatch }),
    });
    return;
  }
  const current = target[existing];
  if (current && current.summary === "" && step.summary !== "") {
    target[existing] = {
      ...current,
      summary: step.summary,
      ...(step.readBatch && { readBatch: step.readBatch }),
    };
  }
}

/**
 * Groups conversation steps for display (#3940): in-between AI remarks are omitted, consecutive
 * successful Document reads collapse into one row deduplicated per Document in first-seen order,
 * and failed reads or other steps keep their own row in chronological order.
 */
export function groupNoteSteps(steps: readonly NoteStep[]): GroupedStepRow[] {
  const rows: GroupedStepRow[] = [];
  let activeReads: GroupedDocumentRead[] | null = null;
  for (const step of steps) {
    if (step.kind === "said") continue;
    if (isSuccessfulRead(step)) {
      if (activeReads === null) {
        activeReads = [];
        rows.push({ kind: "reads", documents: activeReads });
      }
      addUniqueRead(activeReads, step);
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
  const collected: CallStep[] = [];
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index];
    if (!step) continue;
    if (step.kind === "said") continue;
    if (isSuccessfulRead(step)) collected.push(step);
    else break;
  }
  if (collected.length === 0) return [];
  const unique: GroupedDocumentRead[] = [];
  for (let index = collected.length - 1; index >= 0; index -= 1) {
    const step = collected[index];
    if (step) addUniqueRead(unique, step);
  }
  return unique;
}

/**
 * What the single live working line should show while a run of Document reads is under way
 * (#3940): keeps consecutive reads as one count without flickering to "Thinking" between calls,
 * and counts parallel in-flight reads while isolating earlier read runs separated by other steps.
 */
export function liveReadRun(
  steps: readonly NoteStep[],
  doing: NoteDoing | null,
): { count: number; summary: string; readBatch?: NoteReadBatch } | null {
  if (doing?.kind === "call" && doing.tool === "read_passages") {
    let runStart = steps.length;
    const trailingCalls: CallStep[] = [];
    for (let index = steps.length - 1; index >= 0; index -= 1) {
      const step = steps[index];
      if (!step) continue;
      if (step.kind === "said") continue;
      if (isSuccessfulRead(step)) {
        runStart = index;
        trailingCalls.push(step);
      } else {
        break;
      }
    }
    const trailing: GroupedDocumentRead[] = [];
    for (let index = trailingCalls.length - 1; index >= 0; index -= 1) {
      const step = trailingCalls[index];
      if (step) addUniqueRead(trailing, step);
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
    for (let index = 0; index < runStart; index += 1) {
      const step = steps[index];
      if (
        step &&
        isSuccessfulRead(step) &&
        step.summary !== "" &&
        !trailingSummaries.has(step.summary)
      ) {
        priorSummaries.add(step.summary);
      }
    }
    const fromDoing = Math.max(0, doing.count - priorSummaries.size);
    const count = Math.max(trailingCount, fromDoing);
    const lastTrailing = trailing.at(-1);
    const summary = doing.summary || lastTrailing?.summary || "";
    const readBatch = doing.summary ? doing.readBatch : lastTrailing?.readBatch;
    return { count, summary, ...(readBatch && { readBatch }) };
  }
  if (doing === null || doing.kind === "thinking") {
    const trailing = trailingReadRun(steps);
    if (trailing.length === 0) return null;
    const lastTrailing = trailing.at(-1);
    return {
      count: trailing.length,
      summary: lastTrailing?.summary ?? "",
      ...(lastTrailing?.readBatch && { readBatch: lastTrailing.readBatch }),
    };
  }
  return null;
}
