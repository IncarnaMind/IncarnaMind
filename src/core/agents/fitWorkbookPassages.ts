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
import { sameFirstWorkbookRow } from "./workbookPageSize";
import type { PassageWindowSpan, WorkbookSentencePassages } from "./workbookRowPassages";

function withPassageRefs(
  sentence: AgentCheckSentence,
  named: readonly string[],
  cites: readonly { token: string; passage: AgentPassage }[],
  refOf: ReadonlyMap<AgentPassage, string>,
): AgentCheckSentence {
  const cited = [
    ...new Set(
      cites
        .filter(({ passage }) => named.includes(refOf.get(passage) ?? ""))
        .map(({ token }) => token),
    ),
  ];
  return { ...sentence, passages: [...named], ...(cited.length > 0 && { cited }) };
}

interface PlacedPassage {
  readonly index: number;
  readonly ref: string;
  start: number;
  end: number;
  readonly format?: PassageWindowSpan["format"];
}

interface ExpandedPassage {
  readonly passageId: string;
  readonly index: number;
  readonly prev: AgentCheckPassage;
  start: number;
  end: number;
}

export function fitWorkbookCheckPassages(
  found: readonly WorkbookSentencePassages[],
  build: (
    sentences: AgentCheckSentence[],
    passages: AgentCheckPassage[],
    frames: AgentCheckFrame[],
  ) => object,
  frameById: ReadonlyMap<number, AgentCheckFrame>,
  alone: (sentence: AgentCheckSentence, frames: AgentCheckFrame[]) => boolean,
  fits: (value: object) => boolean,
): {
  sentences: AgentCheckSentence[];
  passages: AgentCheckPassage[];
  tooLong: number[];
  consumed: number;
  frames?: AgentCheckFrame[];
} {
  const byPassageId = new Map<string, PlacedPassage>();
  let passages: AgentCheckPassage[] = [];
  const sentences: AgentCheckSentence[] = [];
  const frames: AgentCheckFrame[] = [];
  const sentFrames = new Set<number>();
  const tooLong: number[] = [];
  let consumed = 0;

  for (const { sentence, passages: read, cites, spans } of found) {
    const candidatePassages = [...passages];
    const added: { entry: AgentCheckPassage; span?: PassageWindowSpan }[] = [];
    const addedById = new Map<string, { at: number; ref: string; span?: PassageWindowSpan }>();
    const expanded: ExpandedPassage[] = [];
    const named: string[] = [];
    const refOf = new Map<AgentPassage, string>();

    for (const passage of read) {
      const span = spans?.get(passage);
      const existing = byPassageId.get(passage.passageId);
      if (existing) {
        if (!named.includes(existing.ref)) named.push(existing.ref);
        refOf.set(passage, existing.ref);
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

      const ref = `P${passages.length + added.length + 1}`;
      const entry: AgentCheckPassage = { ref, ...passage };
      const at = added.length;
      added.push({ entry, span });
      addedById.set(passage.passageId, { at, ref, span });
      candidatePassages.push(entry);
      if (!named.includes(ref)) named.push(ref);
      refOf.set(passage, ref);
    }

    const nextFrame =
      sentence.frame !== undefined && !sentFrames.has(sentence.frame)
        ? frameById.get(sentence.frame)
        : undefined;
    const withFrame = nextFrame ? [...frames, nextFrame] : frames;
    let given = withPassageRefs(sentence, named, cites, refOf);

    const dropLastAdded = (): boolean => {
      const dropped = added.pop();
      if (!dropped) return false;
      candidatePassages.pop();
      const idx = named.indexOf(dropped.entry.ref);
      if (idx >= 0) named.splice(idx, 1);
      given = withPassageRefs(sentence, named, cites, refOf);
      return true;
    };

    const droppedPriorRefs = new Set<string>();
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

    if (sentences.length > 0 && !fits(build([...sentences, given], candidatePassages, withFrame))) {
      if (sameFirstWorkbookRow(sentences, sentence)) {
        while (added.length > 0 && !fits(build(sentenceViews(), candidatePassages, withFrame))) {
          dropLastAdded();
        }
        if (!fits(build(sentenceViews(), candidatePassages, withFrame)) && expanded.length > 0) {
          for (const exp of expanded) candidatePassages[exp.index] = exp.prev;
          expanded.length = 0;
        }
        // Row-shared Passages were placed by the first cell of row 1: drop lower-ranked tail
        // Passages before splitting the page's very first row (#4232).
        while (
          candidatePassages.length > 0 &&
          !fits(build(sentenceViews(), candidatePassages, withFrame))
        ) {
          const dropped = candidatePassages.pop();
          if (!dropped) break;
          droppedPriorRefs.add(dropped.ref);
          const idx = named.indexOf(dropped.ref);
          if (idx >= 0) named.splice(idx, 1);
          given = withPassageRefs(sentence, named, cites, refOf);
        }
      }
      if (!fits(build(sentenceViews(), candidatePassages, withFrame))) break;
    }

    if (sentences.length === 0) {
      if (!alone({ ...sentence, passages: [] }, nextFrame ? [nextFrame] : [])) {
        tooLong.push(sentence.n);
        consumed += 1;
        continue;
      }
      while (added.length > 0 && !fits(build([given], candidatePassages, withFrame))) {
        dropLastAdded();
      }
      if (!fits(build([given], candidatePassages, withFrame))) break;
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
    for (const exp of expanded) {
      const placed = byPassageId.get(exp.passageId);
      if (placed) {
        placed.start = exp.start;
        placed.end = exp.end;
      }
    }
    const baseLen = passages.length;
    for (let i = 0; i < added.length; i += 1) {
      const item = added[i];
      if (!item) continue;
      byPassageId.set(item.entry.passageId, {
        index: baseLen + i,
        ref: item.entry.ref,
        start: item.span?.start ?? 0,
        end: item.span?.end ?? item.entry.text.length,
        format: item.span?.format,
      });
    }
    passages = candidatePassages;
  }

  return { sentences, passages, tooLong, consumed, ...(frames.length > 0 && { frames }) };
}
