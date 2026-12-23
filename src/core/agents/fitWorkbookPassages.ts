/**
 * Page-level Passage deduplication and window merging for sealed workbook Checks (#4232):
 * each `passageId` appears at most once per page, whichever rows point at it; when a later row
 * on the same page needs a different window of an already-placed Passage, that Passage's window
 * widens in place to cover both rows whenever the widened page still fits the program's bound.
 */
import type {
  AgentCheckFrame,
  AgentCheckPassage,
  AgentCheckSentence,
  AgentPassage,
} from "./access";
import { fitCheckPassages } from "./preloadCheckPassages";
import { withPassageRefs } from "./workbookCellCover";
import { hasWorkbookCells, sameFirstWorkbookRow } from "./workbookPageSize";
import type { PassageWindowSpan, WorkbookSentencePassages } from "./workbookRowPassages";

interface PlacedPassage {
  index: number;
  readonly ref: string;
  start: number;
  end: number;
  required: boolean;
  correcting: boolean;
  readonly format?: PassageWindowSpan["format"];
}

const refNumber = ({ ref }: AgentCheckPassage): number => Number(ref.slice(1));

interface ExpandedPassage {
  readonly passageId: string;
  readonly index: number;
  readonly prev: AgentCheckPassage;
  start: number;
  end: number;
}

export interface FitCheckResult {
  sentences: AgentCheckSentence[];
  passages: AgentCheckPassage[];
  tooLong: number[];
  consumed: number;
  frames?: AgentCheckFrame[];
  evidenceOmitted?: boolean;
}

export function fitWorkbookCheckPassages(
  found: readonly WorkbookSentencePassages[],
  build: (
    sentences: AgentCheckSentence[],
    passages: AgentCheckPassage[],
    frames: AgentCheckFrame[],
    evidenceOmitted?: boolean,
  ) => object,
  frameById: ReadonlyMap<number, AgentCheckFrame>,
  alone: (sentence: AgentCheckSentence, frames: AgentCheckFrame[]) => boolean,
  fits: (value: object) => boolean,
  allowDropRequired = true,
): FitCheckResult {
  const byPassageId = new Map<string, PlacedPassage>();
  let passages: AgentCheckPassage[] = [];
  const sentences: AgentCheckSentence[] = [];
  const frames: AgentCheckFrame[] = [];
  const sentFrames = new Set<number>();
  const tooLong: number[] = [];
  let consumed = 0;
  let evidenceOmitted = false;

  for (const { sentence, passages: read, cites, spans, required } of found) {
    const candidatePassages = [...passages];
    const placedNow = [...byPassageId.values()];
    const requiredRefs = new Set(placedNow.filter((each) => each.required).map((each) => each.ref));
    const correctingRefs = new Set(
      placedNow.filter((each) => each.correcting).map((each) => each.ref),
    );
    const added: { entry: AgentCheckPassage; span?: PassageWindowSpan; required: boolean }[] = [];
    const addedById = new Map<string, { at: number; ref: string; span?: PassageWindowSpan }>();
    const expanded: ExpandedPassage[] = [];
    const promotedRequired = new Set<string>();
    const named: string[] = [];
    const refOf = new Map<AgentPassage, string>();

    for (const passage of read) {
      const span = spans?.get(passage);
      const isRequired = required?.has(passage) === true;
      const existing = byPassageId.get(passage.passageId);
      if (existing) {
        if (!named.includes(existing.ref)) named.push(existing.ref);
        refOf.set(passage, existing.ref);
        if (span?.correcting) correctingRefs.add(existing.ref);
        if (isRequired && !existing.required) {
          promotedRequired.add(passage.passageId);
          requiredRefs.add(existing.ref);
        }
        if (span && existing.format && (span.start < existing.start || span.end > existing.end)) {
          const prevExp = expanded.find((e) => e.passageId === passage.passageId);
          const curStart = prevExp ? prevExp.start : existing.start;
          const curEnd = prevExp ? prevExp.end : existing.end;
          const nextStart = Math.min(curStart, span.start);
          const nextEnd = Math.max(curEnd, span.end);
          if (nextStart < curStart || nextEnd > curEnd) {
            const prev = candidatePassages[existing.index];
            candidatePassages[existing.index] = {
              ref: existing.ref,
              ...existing.format(nextStart, nextEnd),
            };
            if (prevExp) {
              prevExp.start = nextStart;
              prevExp.end = nextEnd;
            } else if (prev) {
              expanded.push({
                passageId: passage.passageId,
                index: existing.index,
                prev,
                start: nextStart,
                end: nextEnd,
              });
            }
          }
        }
        continue;
      }

      const pending = addedById.get(passage.passageId);
      if (pending) {
        if (!named.includes(pending.ref)) named.push(pending.ref);
        refOf.set(passage, pending.ref);
        if (span?.correcting) correctingRefs.add(pending.ref);
        const pendingSlot = added[pending.at];
        if (isRequired && pendingSlot) {
          pendingSlot.required = true;
          requiredRefs.add(pending.ref);
        }
        if (
          span &&
          pending.span &&
          (span.start < pending.span.start || span.end > pending.span.end)
        ) {
          const nextStart = Math.min(pending.span.start, span.start);
          const nextEnd = Math.max(pending.span.end, span.end);
          const widened: AgentCheckPassage = {
            ref: pending.ref,
            ...pending.span.format(nextStart, nextEnd),
          };
          candidatePassages[passages.length + pending.at] = widened;
          const slot = added[pending.at];
          if (slot) {
            slot.entry = widened;
            slot.span = { start: nextStart, end: nextEnd, format: pending.span.format };
            pending.span = slot.span;
          }
        }
        continue;
      }

      const ref = `P${Math.max(0, ...candidatePassages.map(refNumber)) + 1}`;
      const entry: AgentCheckPassage = { ref, ...passage };
      const at = added.length;
      added.push({ entry, span, required: isRequired });
      addedById.set(passage.passageId, { at, ref, span });
      candidatePassages.push(entry);
      if (isRequired) requiredRefs.add(ref);
      if (span?.correcting) correctingRefs.add(ref);
      if (!named.includes(ref)) named.push(ref);
      refOf.set(passage, ref);
    }

    const nextFrame =
      sentence.frame !== undefined && !sentFrames.has(sentence.frame)
        ? frameById.get(sentence.frame)
        : undefined;
    const withFrame = nextFrame ? [...frames, nextFrame] : frames;
    let given = withPassageRefs(sentence, named, cites, refOf);

    const droppedPriorRefs = new Set<string>();
    const dropAt = (at: number) => {
      const prior = candidatePassages.length - added.length;
      const [dropped] = candidatePassages.splice(at, 1);
      if (!dropped) return;
      if (at < prior) droppedPriorRefs.add(dropped.ref);
      else added.splice(at - prior, 1);
      const idx = named.indexOf(dropped.ref);
      if (idx >= 0) named.splice(idx, 1);
      given = withPassageRefs(sentence, named, cites, refOf);
    };
    /** The last Passage a page may do without, past those that give a cell another figure, or -1. */
    const lastOptional = (): number => {
      const at = candidatePassages.findLastIndex(({ ref }) => !correctingRefs.has(ref));
      return requiredRefs.has(candidatePassages[at]?.ref ?? "") ? -1 : at;
    };
    const sentenceViews = (): AgentCheckSentence[] =>
      droppedPriorRefs.size === 0
        ? [...sentences, given]
        : [
            ...sentences.map((each) => ({
              ...each,
              passages: (each.passages ?? []).filter((ref) => !droppedPriorRefs.has(ref)),
            })),
            given,
          ];

    if (
      sentences.length > 0 &&
      !fits(build([...sentences, given], candidatePassages, withFrame, evidenceOmitted))
    ) {
      // On the page's first row, trim optional (non-row-label) Passages before splitting
      // row 1; never drop a Passage that holds any cell's row label (#4232).
      if (sameFirstWorkbookRow(sentences, sentence)) {
        while (
          lastOptional() >= 0 &&
          !fits(build(sentenceViews(), candidatePassages, withFrame, evidenceOmitted))
        ) {
          dropAt(lastOptional());
        }
      }
      if (!fits(build(sentenceViews(), candidatePassages, withFrame, evidenceOmitted))) {
        break;
      }
    }

    if (sentences.length === 0) {
      if (!alone({ ...sentence, passages: [] }, nextFrame ? [nextFrame] : [])) {
        tooLong.push(sentence.n);
        consumed += 1;
        continue;
      }
      while (
        lastOptional() >= 0 &&
        !fits(build([given], candidatePassages, withFrame, evidenceOmitted))
      ) {
        dropAt(lastOptional());
      }
      if (!fits(build([given], candidatePassages, withFrame, evidenceOmitted))) {
        if (!allowDropRequired) break;
        while (
          added.length > 0 &&
          !fits(build([given], candidatePassages, withFrame, evidenceOmitted))
        ) {
          if (added[added.length - 1]?.required) evidenceOmitted = true;
          dropAt(candidatePassages.length - 1);
        }
        if (!fits(build([given], candidatePassages, withFrame, evidenceOmitted))) break;
      }
    }

    if (droppedPriorRefs.size > 0) {
      for (let i = 0; i < sentences.length; i += 1) {
        const each = sentences[i];
        if (!each) continue;
        sentences[i] = {
          ...each,
          passages: (each.passages ?? []).filter((ref) => !droppedPriorRefs.has(ref)),
        };
      }
      for (const [pid, placed] of byPassageId) {
        if (droppedPriorRefs.has(placed.ref)) byPassageId.delete(pid);
      }
    }
    sentences.push(given);
    consumed += 1;
    if (nextFrame) {
      sentFrames.add(nextFrame.id);
      frames.push(nextFrame);
    }
    for (const pid of promotedRequired) {
      const placed = byPassageId.get(pid);
      if (placed) placed.required = true;
    }
    for (const exp of expanded) {
      const placed = byPassageId.get(exp.passageId);
      if (placed) {
        placed.start = exp.start;
        placed.end = exp.end;
      }
    }
    for (const { entry, span, required: isRequired } of added) {
      byPassageId.set(entry.passageId, {
        index: 0,
        ref: entry.ref,
        start: span?.start ?? 0,
        end: span?.end ?? entry.text.length,
        required: isRequired,
        correcting: false,
        format: span?.format,
      });
    }
    for (const placed of byPassageId.values()) {
      placed.index = candidatePassages.findIndex(({ ref }) => ref === placed.ref);
      placed.correcting = correctingRefs.has(placed.ref);
    }
    passages = candidatePassages;
    if (evidenceOmitted) break;
  }

  return {
    sentences,
    passages,
    tooLong,
    consumed,
    ...(frames.length > 0 && { frames }),
    ...(evidenceOmitted && { evidenceOmitted: true }),
  };
}

export function fitCheckTaskPassages(
  found: readonly WorkbookSentencePassages[],
  build: (
    sentences: AgentCheckSentence[],
    passages: AgentCheckPassage[],
    frames: AgentCheckFrame[],
    evidenceOmitted?: boolean,
  ) => object,
  frameById: ReadonlyMap<number, AgentCheckFrame>,
  alone: (sentence: AgentCheckSentence, frames: AgentCheckFrame[]) => boolean,
  fits: (value: object) => boolean,
  allowDropRequired = true,
): FitCheckResult {
  return hasWorkbookCells(found.map((each) => each.sentence))
    ? fitWorkbookCheckPassages(found, build, frameById, alone, fits, allowDropRequired)
    : fitCheckPassages(found, build, frameById, alone, fits);
}
