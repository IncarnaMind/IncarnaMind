/**
 * The last whole-Mind check (#737), in the Mind's Yjs settings, as
 * contradiction watch keeps its run (`contradictionWatch.ts`), so the line
 * under its title can say when it was and how many sentences it checked,
 * wherever the Mind is open. Not content: an older version leaves it as it is.
 */

import type * as Y from "yjs";
import { MIND_SETTINGS_FIELD, type MindCheckRun } from "../core/api";
import { stopOf } from "./contradictionWatch";
import { isRecord } from "./record";
import { comparableSentence } from "./sentences";

/** Where a Note's settings keep its check record. */
export const MIND_CHECK_KEY = "mindCheck";
const KEY = MIND_CHECK_KEY;
/** Where a workbook's settings keep what each row of words said when a check last read it (#5002). */
export const WORKBOOK_ROWS_KEY = "workbookRows";

const SHIFTED_DIGITS = /[\u2070\u00b9\u00b2\u00b3\u2074-\u2079\u2080-\u2089]/gu;

/**
 * A sentence's key, from its words as checks compare them: the same in the
 * core and the window, and short, so a long Mind's run stays small. A digit set raised has the key
 * of a plain one: the core reads "10²" where the window's text says "102" (#5040).
 */
export function sentenceKey(text: string): string {
  let hash = 0x811c9dc5;
  const plain = text.replace(SHIFTED_DIGITS, (digit) => digit.normalize("NFKC"));
  for (const unit of comparableSentence(plain)) {
    hash ^= unit.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * The key a line a check left out with its whole Block is kept by (#4244): the Block's id with the
 * line's `sentenceKey`, so no line of another Block, whatever its words, is ever left out with it.
 */
export const blockLineKey = (blockId: string, key: string): string => `${blockId}:${key}`;

/**
 * The keys a line of a Block can be left out by: its words', and its Block's with its words; with
 * `byWords` false, its Block's alone.
 */
export const lineKeys = (blockId: string, text: string, byWords = true): string[] => {
  const key = sentenceKey(text);
  return byWords ? [key, blockLineKey(blockId, key)] : [blockLineKey(blockId, key)];
};

/** A `blockLineKey`'s Block; a key by words alone, or a workbook cell's, has none. */
const BLOCK_LINE_KEY = /^([^:\s]+):[0-9a-z]+$/;

/** The Block a `blockLineKey` is of; null for any other key. */
export const blockOfLineKey = (key: string): string | null => BLOCK_LINE_KEY.exec(key)?.[1] ?? null;

/** Whether a key leaves a line out by its words alone, in whatever Block. */
export const isWordsKey = (key: string): boolean => /^[0-9a-z]+$/.test(key);

/**
 * The key a check keeps beside the lines it left out with a Block (#4244), from the Block's words
 * as the model was shown them, so they stay left out only while the Block still says that. Spaces
 * and inline nodes aside, which the core and the window read differently.
 */
export const blockTextKey = (blockId: string, text: string): string =>
  `${blockId}=${sentenceKey(text.replace(/[\s\uFFFC]+/gu, ""))}`;

/**
 * The keys a check left lines out by, as the Note stands now (#4244): a line left out with its
 * Block only while `standing`, read when a key needs it, still holds that Block, so a Block edited
 * or moved out of its reference list is checked again.
 */
export function skippedNow(
  skipped: Iterable<string>,
  standing: () => ReadonlySet<string> | undefined,
): Set<string> {
  let blocks: ReadonlySet<string> | undefined;
  const standingNow = () => {
    blocks ??= standing() ?? new Set();
    return blocks;
  };
  const now = new Set<string>();
  for (const key of skipped) {
    const block = blockOfLineKey(key);
    if (block !== null && !standingNow().has(block)) continue;
    now.add(key);
  }
  return now;
}

/** Whether a check left this line out: by its words, which make no claim, or with its Block. */
export const isSkippedLine = (
  skipped: ReadonlySet<string>,
  blockId: string,
  key: string,
): boolean => skipped.has(key) || (blockId !== "" && skipped.has(blockLineKey(blockId, key)));

/**
 * What a check reads of a Note, raised when it begins to read more (form controls and waiting
 * tracked changes, #4978; headings in Notes). A check that read less says nothing of whether a
 * sentence is new.
 */
export const CHECK_READS = 3;

/** The last whole-Mind check, or null for none (or one this version can't read). */
export function readMindCheck(settings: Y.Map<unknown>): MindCheckRun | null {
  const value = settings.get(KEY);
  if (!isRecord(value) || typeof value.at !== "string") return null;
  const unchecked = keysOf(value.unchecked);
  const uncheckedBlocks = keysOf(value.uncheckedBlocks);
  return {
    at: value.at,
    sentences:
      typeof value.sentences === "number" && Number.isInteger(value.sentences)
        ? Math.max(0, value.sentences)
        : 0,
    stop: stopOf(value.stop),
    // A run before #1682 took every sentence the model's reply didn't list for one that makes no
    // claim, so its "makes no claim" may be a sentence nobody decided: each is sorted once more.
    ...("unexamined" in value
      ? { skipped: keysOf(value.skipped), unexamined: keysOf(value.unexamined) }
      : { skipped: [], unexamined: keysOf(value.skipped) }),
    ...(unchecked.length > 0 && { unchecked }),
    ...(uncheckedBlocks.length > 0 && { uncheckedBlocks }),
    ...(typeof value.reads === "number" && { reads: value.reads }),
  };
}

const keysOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : [];

/** Whether a check read every sentence there was: none stopped it, and it left none open. */
export const readWhole = (run: MindCheckRun | null): boolean =>
  run !== null &&
  run.stop === null &&
  run.unexamined.length === 0 &&
  !run.unchecked?.length &&
  !run.uncheckedBlocks?.length;

export const mindCheckOf = (doc: Y.Doc): MindCheckRun | null =>
  readMindCheck(doc.getMap(MIND_SETTINGS_FIELD));

/** Records a check; one that doesn't say what it `reads` keeps what the last one did. */
export function writeMindCheck(settings: Y.Map<unknown>, run: MindCheckRun): void {
  const { unchecked, uncheckedBlocks, ...base } = run;
  const reads = run.reads ?? readMindCheck(settings)?.reads;
  settings.set(KEY, {
    ...base,
    ...(reads !== undefined && { reads }),
    stop: run.stop && { ...run.stop },
    skipped: [...run.skipped],
    unexamined: [...run.unexamined],
    ...(unchecked && unchecked.length > 0 && { unchecked: [...unchecked] }),
    ...(uncheckedBlocks && uncheckedBlocks.length > 0 && { uncheckedBlocks: [...uncheckedBlocks] }),
  });
}

/** Records a finished check. `whole`: it went through all a check of this version reads. */
export const recordMindCheck = (
  settings: Y.Map<unknown>,
  whole: boolean,
  run: MindCheckRun,
): void => writeMindCheck(settings, whole ? { ...run, reads: CHECK_READS } : run);

/**
 * Adds `blockIds` to an existing complete `MindCheckRun`'s `uncheckedBlocks` list without
 * touching brand-new Notes (`readMindCheck === null`) or stopped runs (#3862).
 */
export function markMindCheckUncheckedBlocks(
  settings: Y.Map<unknown>,
  blockIds: Iterable<string>,
): boolean {
  const run = readMindCheck(settings);
  if (!run || run.stop !== null) return false;
  const next = new Set(run.uncheckedBlocks ?? []);
  const before = next.size;
  for (const id of blockIds) {
    if (id !== "") next.add(id);
  }
  if (next.size === before) return false;
  writeMindCheck(settings, { ...run, uncheckedBlocks: [...next] });
  return true;
}

/** Calls `listener` whenever the Mind's last check may have changed. Returns how to stop. */
export function observeMindCheck(doc: Y.Doc, listener: () => void): () => void {
  const settings = doc.getMap(MIND_SETTINGS_FIELD);
  settings.observe(listener);
  return () => settings.unobserve(listener);
}
