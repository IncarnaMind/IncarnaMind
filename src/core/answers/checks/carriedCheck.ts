/**
 * A checked Word file's results, carried into the Note made from it (#4956): each on its own
 * sentence as the check wrote it, with what the User already looked at, and nothing asked again.
 * The Note holds the file's Blocks by the ids the check knows them by (../../wordBlockIds); a
 * sentence whose Block doesn't say the same gets no result, so the Note counts it as not checked.
 */
import type * as Y from "yjs";
import { judgedOtherwise } from "../../../shared/claimChecks";
import {
  blockLineKey,
  isSkippedLine,
  mindCheckOf,
  sentenceKey,
  writeMindCheck,
} from "../../../shared/mindCheck";
import { VERIFICATION_KEY, verificationOf } from "../../../shared/verification";
import {
  BLOCK_ID_ATTRIBUTE,
  type ClaimCheckAttributes,
  type JudgedWithKind,
  MIND_CHECK_READ_FIELD,
  MIND_CHECK_UNREAD_FIELD,
  MIND_SETTINGS_FIELD,
  MIND_SIGN_OFFS_FIELD,
} from "../../api";
import { textBlocks } from "../../proposals/write";
import { skippedIn } from "../../referenceChecks/list";
import { besideNowReader } from "./besideNow";
import { textOf } from "./readText";
import { inNamingRow, rowKeyOf } from "./rowResults";
import { markedSentences, markSentence } from "./sentences";
import { fileCheckLines, framingPartsReader } from "./standing";
import { foundNoClaimIn } from "./textBox";

const RECORDS = [MIND_CHECK_READ_FIELD, MIND_CHECK_UNREAD_FIELD, MIND_SIGN_OFFS_FIELD] as const;

export interface CarriedCheck {
  results: {
    blockId: string;
    words: string;
    from: number;
    to: number;
    check: ClaimCheckAttributes;
  }[];
  /** The keys of the lines and table rows the check read and found nothing to check in. */
  leftOut: string[];
  settings: Record<string, unknown>;
  records: Record<string, Record<string, unknown>>;
}

const idOf = (element: Y.XmlElement): string => {
  const id = element.getAttribute(BLOCK_ID_ATTRIBUTE);
  return typeof id === "string" ? id : "";
};

/**
 * What a file's check left out, by the keys a Note leaves it out by: a file's line is known by how
 * the check says it and a table row by its line, a Note's by its own words and by the row's cells.
 * What the check never read is not left out: it still asks for a check.
 */
function leftOutOf(blocks: Y.XmlFragment): string[] {
  const verification = blocks.doc ? verificationOf(blocks.doc) : null;
  if (!verification) return [];
  const skipped = skippedIn(blocks);
  const marks = markedSentences(blocks);
  const rows = new Set(
    textBlocks(blocks, { notes: true }).flatMap(({ element }) =>
      inNamingRow(element) ? (rowKeyOf(element) ?? []) : [],
    ),
  );
  const read = new Set<string>();
  const lines: string[] = [];
  for (const line of fileCheckLines(blocks, verification)) {
    const row = rowKeyOf(line.element);
    const judged = marks.some(
      (mark) => mark.element === line.element && mark.from < line.to && mark.to > line.from,
    );
    const said = sentenceKey(line.said);
    const out =
      !judged && (isSkippedLine(skipped, line.blockId, said) || foundNoClaimIn(line, verification));
    if (row !== null && !out) read.add(row);
    if (row !== null && out) rows.add(row);
    if (row === null && out) {
      const key = sentenceKey(line.text);
      const withItsBlock = skipped.has(blockLineKey(line.blockId, said));
      lines.push(withItsBlock ? blockLineKey(line.blockId, key) : key);
    }
  }
  return [...lines, ...[...rows].filter((row) => !read.has(row))];
}

/** A check's results and records, read out of its document. */
export function carriedCheckOf(blocks: Y.XmlFragment): CarriedCheck {
  const { doc } = blocks;
  const checked = doc ? verificationOf(doc)?.documentId : undefined;
  const { [VERIFICATION_KEY]: _file, ...settings } = (doc?.getMap(MIND_SETTINGS_FIELD).toJSON() ??
    {}) as Record<string, unknown>;
  const recordOf = (field: (typeof RECORDS)[number]): Record<string, unknown> => {
    const raw = (doc?.getMap(field).toJSON() ?? {}) as Record<string, unknown>;
    if (field !== MIND_CHECK_UNREAD_FIELD || !checked) return raw;
    return Object.fromEntries(
      Object.entries(raw).flatMap(([request, files]) => {
        if (!Array.isArray(files)) return [[request, files]];
        const kept = files.filter(
          (each) =>
            !(
              typeof each === "object" &&
              each !== null &&
              (each as { documentId?: unknown }).documentId === checked
            ),
        );
        return kept.length > 0 ? [[request, kept]] : [];
      }),
    );
  };
  return {
    results: markedSentences(blocks).flatMap(({ element, from, to, check }) =>
      check.state === "checking"
        ? []
        : [{ blockId: idOf(element), words: textOf(element), from, to, check }],
    ),
    leftOut: leftOutOf(blocks),
    settings,
    records: Object.fromEntries(RECORDS.map((field) => [field, recordOf(field)])),
  };
}

/**
 * Writes a check's results into the Note made from its file; how many found no sentence of theirs.
 * Each is kept with what a Note's result stands on, so an edit asks for a check of the sentences a
 * Note's own check would, not of all after it in its paragraph; a row's and a heading's, which a
 * Note's check never gives, keep the file's (./rowResults). Call it inside the transaction that
 * changes the Note. `title`: the Note's.
 */
export function carryCheck(blocks: Y.XmlFragment, carried: CarriedCheck, title: string): number {
  const { doc } = blocks;
  if (!doc) return carried.results.length;
  const byId = new Map(
    textBlocks(blocks, { notes: true }).map(({ element }) => [idOf(element), element]),
  );
  const framing = framingPartsReader(title);
  const besideNow = besideNowReader(blocks, null, title);
  const asNote = (
    element: Y.XmlElement,
    { from, to, check }: CarriedCheck["results"][number],
  ): ClaimCheckAttributes => {
    const { judgedWith } = check;
    if (!judgedWith || element.nodeName === "heading" || rowKeyOf(element) !== null) return check;
    const now = besideNow(check, { element, from, to });
    // What the sentence names elsewhere in the text is kept, but where the Note reads it otherwise.
    const beside = (Object.keys(now) as JudgedWithKind[]).flatMap((kind) => {
      const kept = { [kind]: judgedWith[kind] };
      return judgedOtherwise(kept, now) ? [] : [kept];
    });
    return {
      ...check,
      judgedWith: Object.assign({ frame: framing(element).frame }, ...beside),
    };
  };
  let unplaced = 0;
  for (const result of carried.results) {
    const { blockId, words, from, to } = result;
    const element = blockId === "" ? undefined : byId.get(blockId);
    if (element && textOf(element) === words) {
      markSentence(element, from, to, asNote(element, result));
    } else unplaced++;
  }
  const settings = doc.getMap(MIND_SETTINGS_FIELD);
  for (const [key, value] of Object.entries(carried.settings)) {
    if (!settings.has(key)) settings.set(key, value);
  }
  const run = mindCheckOf(doc);
  if (run) {
    writeMindCheck(settings, {
      ...run,
      skipped: [...new Set([...run.skipped, ...carried.leftOut])],
    });
  }
  for (const [field, entries] of Object.entries(carried.records)) {
    const map = doc.getMap(field);
    for (const [key, value] of Object.entries(entries)) map.set(key, value);
  }
  return unplaced;
}
