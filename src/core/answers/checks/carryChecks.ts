/** The results of a file's check, copied onto the lines of a later version's that read the same. */
import { randomUUID } from "node:crypto";
import type * as Y from "yjs";
import { drawnAlike } from "../../../shared/drawnRadicals";
import { readMindCheck, sentenceKey, writeMindCheck } from "../../../shared/mindCheck";
import { foldRadicals } from "../../../shared/text";
import { readVerification, type Verification } from "../../../shared/verification";
import { readByStands, resolveWorkbookBasisForCarry } from "../../../shared/workbookCarry";
import {
  importedSheetPages,
  parseWorkbookSkipKey,
  type WorkbookItemBasis,
  workbookItemKey,
} from "../../../shared/workbookTable";
import type { ClaimCheckAttributes } from "../../api";
import { carryRows, rowsReadWith } from "./changedRows";
import { recutsIn } from "./earlierCuts";
import type { CheckContent } from "./fileChecks";
import { everySentence, markedSentences, markSentence, type SelectedSentence } from "./sentences";
import {
  fileCheckLines,
  fileNow,
  fingerprintOf,
  isPerCellWorkbook,
  judgedWithOf,
  reframedNow,
  resolveWorkbookBasisFromBlocks,
  standsOn,
  workbookTablesFromBlocks,
} from "./standing";
import { asLeft } from "./uncheckedText";
import { createTableCache, type TableCache } from "./verifyTables";

/** The states of a result a check landed. */
export const LANDED: ReadonlySet<string> = new Set(["supported", "unsupported", "contradicted"]);

/** Whether a later version's line can take the result: one on the Library's own count stands by it. */
const carried = ({ state, reason }: ClaimCheckAttributes) =>
  LANDED.has(state) || (state === "not-checked" && reason === "library-unsettled");

export interface CarryOptions {
  content: CheckContent;
  now(): Date;
}

const NONE: ReadonlySet<string> = new Set();

type Mark = ReturnType<typeof markedSentences>[number];

export function marksByElement(blocks: Y.XmlFragment): ReadonlyMap<Y.XmlElement, Mark[]> {
  const byElement = new Map<Y.XmlElement, Mark[]>();
  for (const mark of markedSentences(blocks)) {
    const marks = byElement.get(mark.element);
    if (marks) marks.push(mark);
    else byElement.set(mark.element, [mark]);
  }
  return byElement;
}

export const markOn = (marks: ReadonlyMap<Y.XmlElement, Mark[]>, line: SelectedSentence) =>
  marks.get(line.element)?.find((mark) => mark.from < line.to && mark.to > line.from);

/** Whether what reads the same was found the same: else which line had which is not known for sure. */
const agree = (checks: readonly ClaimCheckAttributes[]): boolean =>
  checks.every(({ state }) => state === checks[0]?.state);

const counted = (values: Iterable<string | undefined>): ReadonlyMap<string, number> => {
  const counts = new Map<string, number>();
  for (const value of values) {
    if (value !== undefined) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
};

const itemKeyOf = ({ blockId, occurrence, text }: SelectedSentence) =>
  workbookItemKey(blockId, occurrence, text);

/** A workbook's figure in its own cell, with what names it there. */
const cellKeyOf = ({ claim, sentenceIndex }: WorkbookItemBasis) => `${claim}\u0000${sentenceIndex}`;

/** A workbook's results, and the cells its check found nothing to check in, by how each reads. */
function readingsOf(
  blocks: Y.XmlFragment,
  verification: Verification,
  carries: (check: ClaimCheckAttributes) => boolean,
) {
  const basis = resolveWorkbookBasisFromBlocks(blocks, verification);
  const marks = marksByElement(blocks);
  const landed = new Map<string, ClaimCheckAttributes[]>();
  const byRows = new Map<string, ClaimCheckAttributes[]>();
  const skipped = new Set<string>();
  for (const sentence of everySentence(blocks, { headings: true, figures: false })) {
    const item = basis.items.get(itemKeyOf(sentence));
    if (!item) continue;
    if (item.skipped) skipped.add(item.readsAs());
    const check = markOn(marks, sentence)?.check;
    if (!check || !carries(check) || check.judgedWith?.file !== item.basisHash) continue;
    const reading = item.readsAs();
    landed.set(reading, [...(landed.get(reading) ?? []), check]);
    if (check.judgedWith.rows === undefined) continue;
    const cell = cellKeyOf(item);
    byRows.set(cell, [...(byRows.get(cell) ?? []), check]);
  }
  return { landed, byRows, skipped, rows: rowsReadWith(blocks, basis) };
}

/**
 * A line's words and what frames them, the same however the same characters were read: a PDF's 口
 * was read ⼜ before #5023. Any other difference in what is read is another line.
 */
export const alikeRead = (text: string): string => drawnAlike(foldRadicals(text));

/** A file's results by what each stands on, `alikeRead`, for the same file read again (#5046). */
function readBefore(
  blocks: Y.XmlFragment,
  verification: Verification,
  carries: (check: ClaimCheckAttributes) => boolean,
) {
  const landed = new Map<string, ClaimCheckAttributes[]>();
  const tableCache = createTableCache();
  const marks = marksByElement(blocks);
  const seen = new Set<string>();
  for (const line of everySentence(blocks, { headings: true })) {
    const check = markOn(marks, line)?.check;
    if (!check || seen.has(check.id) || !carries(check)) continue;
    seen.add(check.id);
    const key = alikeKeyOf(line, verification, tableCache);
    landed.set(key, [...(landed.get(key) ?? []), check]);
  }
  return landed;
}

const alikeKeyOf = (line: SelectedSentence, verification: Verification, tableCache: TableCache) => {
  const { claim, context } = standsOn(line, verification, undefined, undefined, tableCache);
  return fingerprintOf({ claim: alikeRead(claim), context: alikeRead(context) });
};

/**
 * Copies the results of `fromMindId`'s checked lines onto the same lines of `toMindId`, a later
 * version of the same file (#3412). A result goes only to a line whose claim and what frames it
 * read as what the result stands on, as the result keeps it (`standsOn`): a table row with its
 * headings, caption and section label, a deck's line with its slide, a line with what frames it
 * in the Note. One whose heading changed ("2025" to "2026") since, in either Note, is checked
 * again. Whether each result still stands is the check's to decide (`readingOf`), as it decides
 * for Check this Note. A line that has a result keeps its own. A workbook's figure whose row has
 * moved takes its result by how it reads (`readsAs`, #4972), and then stands on the sheet as the new
 * version has it; one in its own place, by the rows its report said it was read by (#3986). Lines
 * that read the same with different results keep them only where they are, all of them still there.
 * With `readAgain`, `toMindId` is the same file read again (#5046): every result of a line that
 * reads the same stays as it is, its id and whether it is out of date too.
 * Returns how many took one.
 */
export function carryChecks(
  { content, now }: CarryOptions,
  fromMindId: string,
  toMindId: string,
  readAgain?: true,
): number {
  const carries = readAgain ? ({ state }: ClaimCheckAttributes) => state !== "checking" : carried;
  const fromVer = content.readSettings(fromMindId, readVerification);
  const byWords = readAgain && fromVer !== null && !isPerCellWorkbook(fromVer);
  const outOfDate = byWords
    ? content.read(fromMindId, (blocks) => reframedNow(blocks, ""))
    : undefined;
  const landed = content.read(fromMindId, (blocks) => {
    if (byWords) return readBefore(blocks, fromVer, carries);
    const byJudged = new Map<string, ClaimCheckAttributes[]>();
    const seen = new Set<string>();
    for (const { check } of markedSentences(blocks)) {
      const judged = check.judgedWith?.file;
      if (seen.has(check.id) || !judged || !carries(check)) continue;
      seen.add(check.id);
      byJudged.set(judged, [...(byJudged.get(judged) ?? []), check]);
    }
    return byJudged;
  });
  const fromCheck = content.readSettings(fromMindId, readMindCheck);
  const fromSkippedByCell = new Map<string, Set<string>>();
  if (fromVer && isPerCellWorkbook(fromVer) && fromCheck?.skipped?.length) {
    const fromCells = fromVer.workbook?.cells;
    for (const entry of fromCheck.skipped) {
      const parsed = parseWorkbookSkipKey(entry);
      const cellRef = parsed ? fromCells?.[parsed.blockId] : undefined;
      const basis = parsed?.basisHash ?? parsed?.readBy;
      if (!parsed || basis === undefined || !cellRef) continue;
      const cellKey = `${cellRef}\u0000${parsed.sentenceIndex}`;
      let set = fromSkippedByCell.get(cellKey);
      if (!set) {
        set = new Set();
        fromSkippedByCell.set(cellKey, set);
      }
      set.add(basis);
    }
  }
  const byReading =
    fromVer && isPerCellWorkbook(fromVer)
      ? content.read(fromMindId, (blocks) => readingsOf(blocks, fromVer, carries))
      : null;
  const to = content.readSettings(toMindId, readVerification);
  if (!to) return 0;
  let carriedSkips: string[] = [];
  let left = asLeft([]);
  const taken = content.edit(toMindId, (blocks) => {
    const tableCache = createTableCache();
    const resolvedTo = isPerCellWorkbook(to)
      ? resolveWorkbookBasisForCarry(
          workbookTablesFromBlocks(blocks, to),
          to.sheets,
          fromSkippedByCell,
          importedSheetPages(to.pages),
          byReading?.skipped,
        )
      : undefined;
    if (resolvedTo) carriedSkips = [...resolvedTo.validSkipKeys];
    const passed = new Map<string, number>();
    const own = marksByElement(blocks);
    const passedOver = new Set<string>();
    const unmatched: SelectedSentence[] = [];
    let count = 0;
    const take = (sentence: SelectedSentence, check: ClaimCheckAttributes) => {
      const again = passedOver.has(check.id);
      passedOver.add(check.id);
      if (markOn(own, sentence)) return;
      const { judgedWith } = check;
      const words = outOfDate && {
        text: sentence.text,
        ...(judgedWith &&
          !outOfDate.has(check.id) && {
            judgedWith: {
              ...judgedWith,
              ...fileNow(sentence, judgedWith, to, NONE, undefined, tableCache),
            },
          }),
      };
      markSentence(sentence.element, sentence.from, sentence.to, {
        ...check,
        ...words,
        id: readAgain && !again ? check.id : randomUUID(),
      });
      count++;
    };
    const keyOf = (sentence: SelectedSentence) =>
      byWords
        ? alikeKeyOf(sentence, to, tableCache)
        : judgedWithOf(sentence, to, undefined, resolvedTo, tableCache);
    const lines = everySentence(blocks, { headings: true, figures: !resolvedTo }).map(
      (sentence) => ({
        sentence,
        judged: keyOf(sentence),
      }),
    );
    const readingOf = (sentence: SelectedSentence) =>
      resolvedTo?.items.get(itemKeyOf(sentence))?.readsAs();
    const unsure = [...(byReading?.landed ?? [])].filter(([, checks]) => !agree(checks));
    const readings = new Map(
      unsure.length > 0
        ? lines.map(({ sentence }) => [sentence, readingOf(sentence)] as const)
        : [],
    );
    const now = counted(readings.values());
    const inPlace = counted(
      lines.map(({ sentence, judged }) =>
        landed.has(judged) ? readings.get(sentence) : undefined,
      ),
    );
    const mixedUp = new Set(
      unsure.flatMap(([reading, { length }]) =>
        now.get(reading) === length && inPlace.get(reading) === length ? [] : [reading],
      ),
    );
    const framed = counted(lines.map(({ judged }) => judged));
    for (const { sentence, judged } of lines) {
      const at = passed.get(judged) ?? 0;
      const checks = landed.get(judged) ?? [];
      const check = checks[at];
      const reading = readings.get(sentence);
      const sure =
        (agree(checks) || framed.get(judged) === checks.length) &&
        (reading === undefined || !mixedUp.has(reading));
      if (check && sure) {
        passed.set(judged, at + 1);
        take(sentence, check);
        continue;
      }
      // Read by certain rows of its sheet, it stands while those do, whatever else changed (#3986).
      const item = resolvedTo?.items.get(itemKeyOf(sentence));
      const read = item && byReading?.byRows.get(cellKeyOf(item));
      const kept = read && agree(read) ? read[0] : undefined;
      const rows = kept?.judgedWith?.rows;
      if (item && resolvedTo && kept && rows && readByStands(rows, item, resolvedTo)) {
        take(sentence, { ...kept, judgedWith: { ...kept.judgedWith, file: item.basisHash } });
      } else unmatched.push(sentence);
    }
    const moved = new Map<string, ClaimCheckAttributes[]>();
    for (const [reading, checks] of byReading?.landed ?? []) {
      if (!agree(checks)) continue;
      const left = checks.filter(({ id }) => !passedOver.has(id));
      if (left.length > 0) moved.set(reading, left);
    }
    const leftCells: SelectedSentence[] = [];
    for (const sentence of unmatched) {
      const item = resolvedTo?.items.get(itemKeyOf(sentence));
      const check = item && moved.size > 0 ? moved.get(item.readsAs())?.shift() : undefined;
      if (!item || !check) {
        if (item && !item.skipped && !markOn(own, sentence)) leftCells.push(sentence);
        continue;
      }
      const { rows: _, ...judgedWith } = check.judgedWith ?? {};
      take(sentence, { ...check, judgedWith: { ...judgedWith, file: item.basisHash } });
    }
    if (!resolvedTo) {
      const leftOut = new Set(fromCheck?.skipped);
      for (const { projection: _whole, ...sentence } of unmatched) {
        const pieces = recutsIn(sentence.element)
          .filter(({ now }) => now[0]?.from === sentence.from)
          .flatMap(({ earlier }) => earlier)
          .map((piece) => ({ ...sentence, ...piece }));
        const found = pieces.map((piece) => {
          const checks = landed.get(keyOf(piece));
          return checks && agree(checks) ? checks[0] : undefined;
        });
        const stands = pieces.every(
          ({ text }, index) => found[index] !== undefined || leftOut.has(sentenceKey(text)),
        );
        if (!stands || markOn(own, sentence) || !found.some(Boolean)) continue;
        pieces.forEach((piece, index) => {
          const check = found[index];
          if (check) take(piece, check);
          else carriedSkips.push(sentenceKey(piece.text));
        });
      }
    }
    if (byReading && (count > 0 || own.size === 0)) carryRows(blocks, byReading.rows);
    left = asLeft(fileCheckLines(blocks, to, tableCache, leftCells));
    return count;
  });
  if (carriedSkips.length > 0 || left.uncheckedBlocks.length > 0) {
    content.editSettings(toMindId, (settings) => {
      const previous = readMindCheck(settings);
      writeMindCheck(settings, {
        at: previous?.at ?? fromCheck?.at ?? now().toISOString(),
        sentences: previous?.sentences ?? taken,
        stop: previous?.stop ?? null,
        skipped: [...new Set([...(previous?.skipped ?? []), ...carriedSkips])],
        unexamined: previous?.unexamined ?? [],
        ...left,
      });
    });
  }
  return taken;
}
