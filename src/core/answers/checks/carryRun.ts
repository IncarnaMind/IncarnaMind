/** What a file's last check found of the lines it gave no result, for a later version of it (#4972). */
import * as Y from "yjs";
import {
  isSkippedLine,
  readMindCheck,
  sentenceKey,
  writeMindCheck,
} from "../../../shared/mindCheck";
import { type Verification, verificationOf } from "../../../shared/verification";
import { unnumbered } from "../../../shared/workbookTable";
import {
  BLOCK_ID_ATTRIBUTE,
  MIND_CHECK_READ_FIELD,
  MIND_CHECK_UNREAD_FIELD,
  MIND_SETTINGS_FIELD,
} from "../../api";
import { plainText } from "../../mindText";
import { withRecutsIn } from "../../referenceChecks/list";
import { recutsIn } from "./earlierCuts";
import type { CheckContent } from "./fileChecks";
import { rowKeyOf } from "./rowResults";
import { everySentence, markedSentences, type SelectedSentence } from "./sentences";
import {
  fileCheckLines,
  isPerCellWorkbook,
  judgedWithOf,
  liveSheetFramingText,
  slideOf,
} from "./standing";
import { foundNoClaimIn } from "./textBox";
import { asLeft } from "./uncheckedText";
import { createTableCache, type TableCache } from "./verifyTables";

function rightAbove(element: Y.XmlElement): string {
  for (let at: unknown = element; at instanceof Y.XmlElement; at = at.parent) {
    if (at.prevSibling instanceof Y.XmlElement) return plainText(at.prevSibling).trim();
  }
  return "";
}

const outsideTables = (blocks: Y.XmlFragment): ReadonlySet<string> =>
  new Set(
    blocks.toArray().flatMap((block) => {
      const id =
        block instanceof Y.XmlElement &&
        block.nodeName !== "table" &&
        block.getAttribute(BLOCK_ID_ATTRIBUTE);
      return typeof id === "string" ? [id] : [];
    }),
  );

/** A file's lines as its check reads them; of a per-cell workbook, those outside its sheets. */
const linesOf = (blocks: Y.XmlFragment, verification: Verification, tableCache: TableCache) =>
  fileCheckLines(
    blocks,
    verification,
    tableCache,
    isPerCellWorkbook(verification)
      ? everySentence(blocks, { headings: true, onlyBlockIds: outsideTables(blocks) })
      : undefined,
  );

/**
 * What each line known by one of `keys` is read with, by its key: a sheet's name with the labels
 * and units its figures are read with; any other with what a result of it would stand on and, but
 * for a heading or a slide's line, what is right above it, as "half the figure above" makes a claim or
 * none by it. A workbook's cells have keys of their own (`carryChecks`).
 */
function readWith(
  blocks: Y.XmlFragment,
  verification: Verification,
  keys: ReadonlySet<string>,
): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  const tableCache = createTableCache();
  const perCell = isPerCellWorkbook(verification);
  const labels = perCell ? liveSheetFramingText(blocks, verification) : undefined;
  const sheets = labels && unnumbered(Object.values(labels).join("\n"));
  const frameOf = (line: SelectedSentence): string => {
    if (sheets !== undefined) return sheets;
    const judged = judgedWithOf(line, verification, undefined, undefined, tableCache);
    const alone = line.element.nodeName === "heading" || slideOf(line, verification) !== null;
    return alone ? judged : `${judged}\n${rightAbove(line.element)}`;
  };
  for (const line of linesOf(blocks, verification, tableCache)) {
    const known = new Set(
      [sentenceKey(line.text), sentenceKey(line.said)].filter((key) => keys.has(key)),
    );
    // One cut from pieces that were each left out is left out as they were (#5013).
    const pieces = recutsIn(line.element)
      .filter(({ now }) => now.some(({ from }) => from === line.from))
      .flatMap(({ earlier }) => earlier.map(({ text }) => sentenceKey(text)));
    if (pieces.every((key) => keys.has(key))) for (const key of pieces) known.add(key);
    if (known.size === 0) continue;
    const frame = frameOf(line);
    for (const key of known) found.set(key, (found.get(key) ?? new Set()).add(frame));
  }
  return found;
}

/**
 * The lines with no result that no check left out, a workbook's cells being
 * `carryChecks`'s; and the keys, by this version's own Blocks, of the table rows that were.
 */
function withoutResult(
  blocks: Y.XmlFragment,
  verification: Verification,
  skipped: ReadonlySet<string>,
): { left: ReturnType<typeof linesOf>; rows: string[] } {
  const marks = Map.groupBy(markedSentences(blocks), ({ element }) => element);
  const left: ReturnType<typeof linesOf> = [];
  const rows: string[] = [];
  for (const line of linesOf(blocks, verification, createTableCache())) {
    if (isSkippedLine(skipped, line.blockId, sentenceKey(line.said))) {
      const row = rowKeyOf(line.element);
      if (row !== null) rows.push(row);
    } else if (
      !foundNoClaimIn(line, verification) &&
      !marks.get(line.element)?.some(({ from, to }) => from < line.to && to > line.from)
    ) {
      left.push(line);
    }
  }
  return { left, rows };
}

/**
 * The last run as the new version's: when it was, and the lines it found to make no claim or
 * couldn't settle, with those left to check, which have no result here. A line it settled is kept by
 * its words alone, so its words are carried only where every line that says them is read with what
 * one was: any other is asked about.
 */
export function carryRun(content: CheckContent, from: string, to: string): void {
  const { run, records } = content.readSettings(from, (settings) => ({
    run: readMindCheck(settings),
    records: [MIND_CHECK_READ_FIELD, MIND_CHECK_UNREAD_FIELD].map(
      (field) => [field, settings.doc?.getMap(field).toJSON() ?? {}] as const,
    ),
  }));
  const keys = new Set(run ? [...run.skipped, ...run.unexamined] : []);
  const before = content.read(from, (blocks) => {
    const verification = blocks.doc && verificationOf(blocks.doc);
    return verification ? readWith(blocks, verification, keys) : new Map<string, Set<string>>();
  });
  content.edit(to, (blocks) => {
    const { doc } = blocks;
    const verification = doc && verificationOf(doc);
    if (!doc || !verification) return;
    for (const [field, entries] of records) {
      const map = doc.getMap(field);
      for (const [key, value] of Object.entries(entries)) if (!map.has(key)) map.set(key, value);
    }
    if (!run) return;
    const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
    const own = readMindCheck(settings);
    const standing = new Set(
      [...readWith(blocks, verification, keys)].flatMap(([key, frames]) =>
        [...frames].every((frame) => before.get(key)?.has(frame)) ? [key] : [],
      ),
    );
    const skipped = new Set([
      ...(own?.skipped ?? []),
      ...run.skipped.filter((key) => standing.has(key)),
    ]);
    const { rows, ...rest } = withoutResult(blocks, verification, withRecutsIn(blocks, skipped));
    const left = asLeft(rest.left);
    writeMindCheck(settings, {
      ...run,
      skipped: [...new Set([...skipped, ...rows])],
      unexamined: run.unexamined.filter((key) => standing.has(key)),
      unchecked: left.unchecked,
      uncheckedBlocks: [...new Set([...(own?.uncheckedBlocks ?? []), ...left.uncheckedBlocks])],
    });
  });
}
