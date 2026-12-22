/** What a file's last check found of the lines it gave no result, for a later version of it (#4972). */
import * as Y from "yjs";
import { readMindCheck, sentenceKey, writeMindCheck } from "../../../shared/mindCheck";
import { type Verification, verificationOf } from "../../../shared/verification";
import { unnumbered } from "../../../shared/workbookTable";
import {
  BLOCK_ID_ATTRIBUTE,
  MIND_CHECK_READ_FIELD,
  MIND_CHECK_UNREAD_FIELD,
  MIND_SETTINGS_FIELD,
} from "../../api";
import { plainText } from "../../mindText";
import type { CheckContent } from "./fileChecks";
import { everySentence, type SelectedSentence } from "./sentences";
import {
  fileCheckLines,
  isPerCellWorkbook,
  judgedWithOf,
  liveSheetFramingText,
  slideOf,
} from "./standing";
import { createTableCache } from "./verifyTables";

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

/**
 * What each line known by one of `keys` is read with, by its key: a sheet's name with the labels
 * and units its figures are read with; any other with what a result of it would stand on, and off a
 * slide, which is read whole, with what is right above it, as "half the figure above" makes a claim
 * or none by it. A workbook's cells have keys of their own (`carryChecks`).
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
    return slideOf(line, verification) !== null ? judged : `${judged}\n${rightAbove(line.element)}`;
  };
  const sentences = perCell
    ? everySentence(blocks, { headings: true, onlyBlockIds: outsideTables(blocks) })
    : undefined;
  for (const line of fileCheckLines(blocks, verification, tableCache, sentences)) {
    const known = new Set(
      [sentenceKey(line.text), sentenceKey(line.said)].filter((key) => keys.has(key)),
    );
    if (known.size === 0) continue;
    const frame = frameOf(line);
    for (const key of known) found.set(key, (found.get(key) ?? new Set()).add(frame));
  }
  return found;
}

/**
 * The last run as the new version's: when it was, and the lines it found to make no claim or
 * couldn't settle. Such a line is kept by its words alone, so its words are carried only where
 * every line that says them is read with what one was: any other is asked about.
 */
export function carryRun(content: CheckContent, from: string, to: string): void {
  const { run, records } = content.readSettings(from, (settings) => ({
    run: readMindCheck(settings),
    records: [MIND_CHECK_READ_FIELD, MIND_CHECK_UNREAD_FIELD].map(
      (field) => [field, settings.doc?.getMap(field).toJSON() ?? {}] as const,
    ),
  }));
  const keys = new Set(run ? [...run.skipped, ...run.unexamined, ...(run.unchecked ?? [])] : []);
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
    const standing = new Set(
      [...readWith(blocks, verification, keys)].flatMap(([key, frames]) =>
        [...frames].every((frame) => before.get(key)?.has(frame)) ? [key] : [],
      ),
    );
    const here = (each: readonly string[] | undefined) =>
      (each ?? []).filter((key) => standing.has(key));
    const settings = doc.getMap<unknown>(MIND_SETTINGS_FIELD);
    writeMindCheck(settings, {
      ...run,
      skipped: [...new Set([...(readMindCheck(settings)?.skipped ?? []), ...here(run.skipped)])],
      unexamined: here(run.unexamined),
      unchecked: here(run.unchecked),
      uncheckedBlocks: [],
    });
  });
}
