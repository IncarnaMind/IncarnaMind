/** What a report's `rows` says of the rows of words on a workbook's sheets (#3986, #5002). */
import type * as Y from "yjs";
import { WORKBOOK_ROWS_KEY } from "../../../shared/mindCheck";
import { targetHash } from "../../../shared/proposals";
import { isRecord } from "../../../shared/record";
import { readByStands } from "../../../shared/workbookCarry";
import {
  parseWorkbookSkipKey,
  type ResolvedWorkbookBasis,
  type WorkbookItemBasis,
  workbookItemKey,
  workbookReadBy,
  workbookReadByRows,
  workbookRowsApplying,
} from "../../../shared/workbookTable";
import { MIND_SETTINGS_FIELD } from "../../api";
import type { CheckShare } from "./checkShare";
import { type markedSentences, markSentence, type SelectedSentence } from "./sentences";

type RowsSaid = Readonly<Record<string, unknown>>;
type Marked = ReturnType<typeof markedSentences>[number];

/** Reads each figure's rows out of one report, and gathers what of its `rows` can't be read. */
export function rowsReader() {
  const notGiven = new Set<string>();
  const notListed = new Set<string>();
  const notAnswered = new Set<string>();
  let applying: ReturnType<typeof workbookRowsApplying> | undefined;
  let example: string | undefined;
  return {
    /** The `workbookReadBy` record of a figure; none when the report said nothing of rows. */
    recordOf(
      said: RowsSaid | undefined,
      item: WorkbookItemBasis | undefined,
      basis: ResolvedWorkbookBasis | undefined,
    ): string | undefined {
      if (!said || !basis || item?.cellRef === undefined) return undefined;
      applying ??= workbookRowsApplying(basis.rowKinds());
      example ??= basis.rowKinds().withFigures[0];
      const read = applying(said, item.cellRef);
      for (const row of read.notGiven) notGiven.add(row);
      for (const row of read.notListed) notListed.add(row);
      for (const row of read.notAnswered) notAnswered.add(row);
      return workbookReadBy(item, read.rows, basis.sheetRows(), basis.rowKinds());
    },
    told: () => ({
      rowsNotGiven: [...notGiven],
      rowsNotListed: [...notListed],
      rowsNotAnswered: [...notAnswered],
      ...(notGiven.size > 0 && example !== undefined && { rowExample: example }),
    }),
  };
}

const digestsOf = (basis: ResolvedWorkbookBasis): Map<string, string> => {
  const lines = basis.sheetRows();
  return new Map(
    basis.rowKinds().withoutFigures.map((row) => [row, targetHash(lines.get(row) ?? "")]),
  );
};

function rowsKept(blocks: Y.XmlFragment): Record<string, string> | null {
  const value = blocks.doc?.getMap<unknown>(MIND_SETTINGS_FIELD).get(WORKBOOK_ROWS_KEY);
  if (!isRecord(value)) return null;
  return Object.fromEntries(
    Object.entries(value).filter((each): each is [string, string] => typeof each[1] === "string"),
  );
}

function keepRows(blocks: Y.XmlFragment, rows: Readonly<Record<string, string>>): void {
  const kept = rowsKept(blocks);
  const names = Object.keys(rows);
  const same =
    kept !== null &&
    names.length === Object.keys(kept).length &&
    names.every((row) => kept[row] === rows[row]);
  if (!same) blocks.doc?.getMap<unknown>(MIND_SETTINGS_FIELD).set(WORKBOOK_ROWS_KEY, { ...rows });
}

const keptByRows = (marks: readonly Marked[], skipped: ReadonlySet<string>): boolean =>
  marks.some(({ check }) => check.judgedWith?.rows !== undefined) ||
  [...skipped].some((entry) => parseWorkbookSkipKey(entry)?.readBy !== undefined);

/** The words the results of a workbook's check were read with, for the version that takes them. */
export const rowsReadWith = (
  blocks: Y.XmlFragment,
  basis: ResolvedWorkbookBasis,
): Record<string, string> => rowsKept(blocks) ?? Object.fromEntries(digestsOf(basis));

/** Writes `rowsReadWith` of the version the results come from. */
export const carryRows = keepRows;

/**
 * Asks again about each result kept from before a row of words changed, once a report says the new
 * words apply to its figure and its record doesn't name the row (#5002): the record rests on what an
 * AI said of the old words. The record then names the row, so the result no longer stands. Only a
 * row whose words changed since a report last answered for it counts, so other words for the same
 * answer ask nothing again; a check with several reports goes by every answer they give for it, and
 * by each result once. `given`: the sheets the report answered for. `landed`: the lines it gave a
 * result; `marks`: the results there were before it. Returns the lines asked again.
 */
export function askAgainByChangedRows<Line extends SelectedSentence>({
  blocks,
  marks,
  lines,
  idOf,
  live,
  given,
  said,
  landed,
  share,
  skipped,
  unskip,
}: {
  blocks: Y.XmlFragment;
  marks: readonly Marked[];
  lines: readonly Line[];
  idOf: (line: NoInfer<Line>) => string;
  live: ResolvedWorkbookBasis;
  given: ResolvedWorkbookBasis;
  said: RowsSaid | undefined;
  landed: ReadonlySet<string>;
  share: Pick<CheckShare, "changedRows" | "landed" | "rechecked"> | undefined;
  skipped: ReadonlySet<string>;
  unskip(blockId: string, sentenceIndex: number): void;
}): string[] {
  const before = rowsKept(blocks);
  // A check whose reports say nothing of rows has nothing kept by them, and no sheet to read.
  if (before === null && said === undefined && !keptByRows(marks, skipped)) return [];
  const now = digestsOf(live);
  const answered = given.sheetRows() === live.sheetRows() ? now : digestsOf(given);
  const read = (row: string) => now.get(row) === answered.get(row);
  const changed = new Set(
    [...now].flatMap(([row, words]) =>
      read(row) && before?.[row] !== undefined && before[row] !== words ? [row] : [],
    ),
  );
  const changedInCheck = new Set([...(share?.changedRows ?? []), ...changed]);
  for (const row of changed) share?.changedRows.add(row);
  keepRows(
    blocks,
    Object.fromEntries(
      [...now].map(([row, words]) => [
        row,
        read(row) ? words : (before?.[row] ?? answered.get(row) ?? words),
      ]),
    ),
  );
  if (before !== null && changedInCheck.size === 0) return [];

  const applying = workbookRowsApplying(live.rowKinds());
  /** The rows that apply to it now, that it was read without. */
  const unread = (item: WorkbookItemBasis, record: string, id: string, whole: boolean) => {
    if (item.cellRef === undefined || !readByStands(record, item, live)) return [];
    const named = new Set(workbookReadByRows(record));
    // Before a check kept its rows' words, only the whole sheet's tells whether any changed.
    const counts = (row: string) =>
      before === null
        ? !whole && read(row)
        : (share?.landed.has(id) ? changed : changedInCheck).has(row) && read(row);
    return applying(said ?? {}, item.cellRef).rows.filter((row) => !named.has(row) && counts(row));
  };
  const marksOf = Map.groupBy(marks, ({ element }) => element);
  const skips = Map.groupBy(
    [...skipped].flatMap((entry) => parseWorkbookSkipKey(entry) ?? []),
    ({ blockId, sentenceIndex }) => `${blockId}\u0000${sentenceIndex}`,
  );
  const again: string[] = [];
  for (const line of lines) {
    const id = idOf(line);
    const item = live.items.get(workbookItemKey(line.blockId, line.occurrence, line.text));
    if (!item || landed.has(id) || (share?.landed.has(id) && share.rechecked.has(id))) continue;
    if (item.skipped) {
      const entries = skips.get(`${item.blockId}\u0000${item.sentenceIndex}`) ?? [];
      const whole = entries.some(({ basisHash }) => basisHash === item.basisHash);
      if (entries.some(({ readBy }) => readBy && unread(item, readBy, id, whole).length > 0)) {
        unskip(item.blockId, item.sentenceIndex);
        again.push(id);
      }
      continue;
    }
    for (const { from, to, check } of marksOf.get(line.element) ?? []) {
      const record = check.judgedWith?.rows;
      if (from >= line.to || to <= line.from || record === undefined) continue;
      const rows = unread(item, record, id, check.judgedWith?.file === item.basisHash);
      if (rows.length === 0) continue;
      markSentence(line.element, from, to, {
        ...check,
        judgedWith: { ...check.judgedWith, rows: [record.trimEnd(), ...rows].join("\n") },
      });
      again.push(id);
    }
  }
  return again;
}

/** Leaves `ids` to be drawn again in the check, each result it landed itself once (`rechecked`). */
export function drawAgain(share: CheckShare, ids: readonly string[]): void {
  for (const id of ids) {
    if (share.landed.delete(id)) {
      share.rechecked.add(id);
      share.landedResults.delete(id);
      share.held.delete(id);
    }
    if (!share.held.has(id)) share.left += 1;
  }
}
