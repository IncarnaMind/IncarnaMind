import * as Y from "yjs";
import { pendingPart, planOf } from "../../../shared/claimParts";
import { readMindCheck, sentenceKey, writeMindCheck } from "../../../shared/mindCheck";
import {
  readOpinionSentences,
  resolveOpinions,
  writeOpinionSentences,
} from "../../../shared/opinions";
import { isVerifiedBlock, readVerification, writeVerification } from "../../../shared/verification";
import { type ClaimPartPlan, MIND_SETTINGS_FIELD, type MindCheckRun } from "../../api";
import { everySentence, markedSentences, type SelectedSentence, unmarkSentence } from "./sentences";

export interface SortedSentence extends SelectedSentence {
  parts: readonly ClaimPartPlan[];
}

const sameSentence = (
  a: Pick<SelectedSentence, "blockId" | "text" | "occurrence">,
  b: Pick<SelectedSentence, "blockId" | "text" | "occurrence">,
) => a.blockId === b.blockId && a.text === b.text && a.occurrence === b.occurrence;

export function recordOpinions(blocks: Y.XmlFragment, sorted: readonly SortedSentence[]): void {
  const doc = blocks.doc;
  if (!doc) return;
  // In someone else's file a heading is read as a line, as its check reads it (#3412).
  const verifying = readVerification(doc.getMap<unknown>(MIND_SETTINGS_FIELD)) !== null;
  const current = everySentence(blocks, { headings: verifying });
  for (const sentence of sorted) {
    if (sentence.parts.some((part) => part.kind === "fact")) continue;
    const now = current.find((each) => sameSentence(each, sentence));
    if (!now) continue;
    for (const mark of markedSentences(blocks)) {
      if (mark.element === now.element && mark.from < now.to && mark.to > now.from) {
        if (
          mark.check.text === now.text &&
          mark.check.parts?.some((part) => part.kind === "opinion" && part.verdict !== null)
        )
          continue;
        unmarkSentence(now.element, now.from, now.to, mark.check.action);
      }
    }
  }
  const marks = markedSentences(blocks);
  const live = resolveOpinions(current, readOpinionSentences(doc)).filter(
    (sentence) =>
      !marks.some(
        (mark) =>
          mark.element === sentence.element && mark.from < sentence.to && mark.to > sentence.from,
      ),
  );
  const kept = live.filter((sentence) => !sorted.some((each) => sameSentence(each, sentence)));
  const added = sorted.flatMap((sentence) => {
    if (sentence.parts.length === 0 || sentence.parts.some((part) => part.kind === "fact")) {
      return [];
    }
    const now = current.find((each) => sameSentence(each, sentence));
    if (!now) return [];
    if (
      marks.some((mark) => mark.element === now.element && mark.from < now.to && mark.to > now.from)
    )
      return [];
    return [
      {
        id: live.find((each) => sameSentence(each, sentence))?.id ?? crypto.randomUUID(),
        blockId: now.blockId,
        text: now.text,
        occurrence: now.occurrence,
        parts: sentence.parts.map(pendingPart),
      },
    ];
  });
  writeOpinionSentences(doc, [...kept, ...added]);
  const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
  const verification = readVerification(settings);
  if (!verification || verification.claims === null) return;
  const claims = current.flatMap((sentence) => {
    if (!isVerifiedBlock(doc, verification, sentence.blockId)) return [];
    const found = verification.claims?.find((claim) =>
      sameSentence(sentence, { ...claim, occurrence: claim.occurrence ?? 0 }),
    );
    const mark = marks.find(
      (mark) =>
        mark.element === sentence.element &&
        mark.from < sentence.to &&
        mark.to > sentence.from &&
        mark.check.text === sentence.text,
    );
    if (!found && !mark) return [];
    const parts = mark?.check.parts?.map(planOf) ?? found?.parts;
    return [
      {
        blockId: sentence.blockId,
        text: sentence.text,
        occurrence: sentence.occurrence,
        ...(parts && { parts: [...parts] }),
        ...(found?.unsorted && { unsorted: true as const }),
      },
    ];
  });
  if (JSON.stringify(claims) !== JSON.stringify(verification.claims)) {
    writeVerification(settings, { ...verification, claims });
  }
}

export function unmarkedOpinion(blocks: Y.XmlFragment, id: string) {
  const doc = blocks.doc;
  if (!doc) return null;
  const verifying = readVerification(doc.getMap<unknown>(MIND_SETTINGS_FIELD)) !== null;
  return (
    resolveOpinions(everySentence(blocks, { headings: verifying }), readOpinionSentences(doc)).find(
      (sentence) => sentence.id === id,
    ) ?? null
  );
}

export function removeOpinion(blocks: Y.XmlFragment, id: string): void {
  if (!blocks.doc) return;
  const kept = readOpinionSentences(blocks.doc).filter((sentence) => sentence.id !== id);
  writeOpinionSentences(blocks.doc, kept);
}

/**
 * Records lines sorted "no" by a file's built-in check into `MindCheckRun.skipped` so `noteHealth`
 * counts bare headings and non-claim lines the same way an own-AI check does (#4374).
 */
export function recordVerifiedSkips(
  settings: Y.Map<unknown>,
  at: string,
  sorted: readonly Pick<SelectedSentence, "element" | "blockId" | "text" | "occurrence">[],
  claims: readonly { blockId: string; text: string; occurrence?: number }[],
  opinions: readonly SortedSentence[],
  perCellWorkbook = false,
): void {
  const skipLines = perCellWorkbook
    ? sorted.filter(
        (line) =>
          !(
            line.element.parent instanceof Y.XmlElement &&
            line.element.parent.nodeName === "tableCell"
          ),
      )
    : sorted;
  const skipBlocks = perCellWorkbook ? new Set(skipLines.map((line) => line.blockId)) : null;
  const scopedClaims = skipBlocks
    ? claims.filter((claim) => skipBlocks.has(claim.blockId))
    : claims;
  const liveOpinions = opinions.filter(
    (each) => each.parts.length > 0 && (!skipBlocks || skipBlocks.has(each.blockId)),
  );
  const identity = (line: { blockId: string; text: string; occurrence?: number }) =>
    JSON.stringify([line.blockId, line.text, line.occurrence ?? 0]);
  const claimed = new Set([...scopedClaims, ...liveOpinions].map(identity));
  const previous = readMindCheck(settings);
  if (previous && skipLines.length === 0 && scopedClaims.length === 0 && liveOpinions.length === 0)
    return;
  const skipped = new Set<string>(previous?.skipped ?? []);
  let changed = previous === null;
  for (const line of skipLines) {
    if (claimed.has(identity(line))) continue;
    const key = sentenceKey(line.text);
    if (!skipped.has(key)) {
      skipped.add(key);
      changed = true;
    }
  }
  for (const claim of scopedClaims) if (skipped.delete(sentenceKey(claim.text))) changed = true;
  for (const opinion of liveOpinions) if (skipped.delete(sentenceKey(opinion.text))) changed = true;
  if (!changed) return;
  writeMindCheck(settings, {
    at: previous?.at ?? at,
    sentences: previous?.sentences ?? claims.length,
    stop: previous?.stop ?? null,
    skipped: [...skipped],
    unexamined: previous?.unexamined ?? [],
    ...(previous?.unchecked && { unchecked: previous.unchecked }),
    ...(previous?.uncheckedBlocks && { uncheckedBlocks: previous.uncheckedBlocks }),
  });
}

/** Updates a file's `MindCheckRun` once its built-in check finishes or stops early (#4374). */
export function finishVerifiedRun(
  blocks: Y.XmlFragment,
  at: string,
  stop: MindCheckRun["stop"],
): void {
  const settings = blocks.doc?.getMap<unknown>(MIND_SETTINGS_FIELD);
  if (!settings) return;
  const previous = readMindCheck(settings);
  writeMindCheck(settings, {
    at,
    sentences: markedSentences(blocks).length,
    stop,
    skipped: previous?.skipped ?? [],
    unexamined: previous?.unexamined ?? [],
    ...(previous?.unchecked && { unchecked: previous.unchecked }),
    ...(previous?.uncheckedBlocks && { uncheckedBlocks: previous.uncheckedBlocks }),
  });
}
