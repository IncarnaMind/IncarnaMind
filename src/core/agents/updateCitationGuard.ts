import type { NodeJSON } from "../../shared/blockJson";
import { sentenceSpans } from "../../shared/sentences";
import { CITATION_NODE } from "../api";
import type { NamedChange, NamedNote } from "./proposals";
import type { ReadTable, TablePlan } from "./tableChanges";

const INLINE_TOKENS = /\[(?:cite|kept|note|figure):[^\]]*\]|\[:[^\]]+\]/g;
const CLOSING_PUNCTUATION = /^[.,;:!?)\]。，、；：！？）”’】」』]/u;
const TRAILING_SPACES = /[^\S\r\n]+$/u;
const SPACE_BEFORE_STOP_CITATION =
  /[^\S\r\n]+(?=(?:\[\d+\])+[^\S\r\n]*[.,;:!?)\]。，、；：！？）”’】」』])/gu;
const CODE_SPAN = /(`+)(?:(?!\1)[\s\S])*?\1/g;

export interface UpdateCitationTableChange {
  readonly read: ReadTable;
  readonly plan: TablePlan;
  readonly rebuilt: ReadonlyMap<string, readonly string[]>;
}

function plainProse(text: string): string {
  return text.replace(INLINE_TOKENS, "").replace(/\s+/g, " ").trim();
}

function dropsSentences(beforeText: string, afterText: string): boolean {
  const afterPlain = plainProse(afterText);
  if (afterPlain === "") return true;
  const beforePlain = plainProse(beforeText);
  if (beforePlain === "") return false;
  return sentenceSpans(afterPlain).length < sentenceSpans(beforePlain).length;
}

function rejectsTableDelete(tables: readonly UpdateCitationTableChange[]): boolean {
  for (const table of tables) {
    for (const rowPair of table.plan.rows) {
      if (rowPair.old === null || rowPair.next !== null) continue;
      const row = table.read.rows[rowPair.old];
      if (row && !row.hidden && row.cells.some((cell) => plainProse(cell.shown) !== "")) {
        return true;
      }
    }
    for (const colPair of table.plan.columns) {
      if (colPair.old === null || colPair.next !== null) continue;
      for (const rowPair of table.plan.rows) {
        if (rowPair.old === null || rowPair.next === null) continue;
        const cell = table.read.rows[rowPair.old]?.cells[colPair.old];
        if (cell && plainProse(cell.shown) !== "") return true;
      }
    }
    for (const [atKey, texts] of table.rebuilt) {
      const [rowText, colText] = atKey.split(",");
      const cell = table.read.rows[Number(rowText)]?.cells[Number(colText)];
      if (!cell || plainProse(cell.shown) === "") continue;
      if (dropsSentences(cell.shown, texts.join(" "))) return true;
    }
  }
  return false;
}

/**
 * Refuses `propose_changes` during an Update-the-sentence turn when the AI deletes a Block,
 * leaves a rewritten Block empty/citation-only, drops a sentence from it, or drops a non-empty
 * table row, column or cell sentence (#4285).
 */
export function rejectsUpdateCitationDelete(
  placed: readonly NamedChange[],
  note: NamedNote,
  tables: readonly UpdateCitationTableChange[] = [],
): boolean {
  if (rejectsTableDelete(tables)) return true;
  for (const change of placed) {
    if (change.kind === "remove") return true;
    if (change.kind !== "rewrite") continue;
    const before = note.paragraphs[change.at];
    if (!before) {
      if (plainProse(change.text) === "") return true;
      continue;
    }
    if (before.table) {
      const readTable = note.tables?.get(before.blockId);
      const beforeTable = readTable
        ? readTable.rows
            .filter((row) => !row.hidden)
            .flatMap((row) => row.cells.map((cell) => cell.shown))
            .join(" ")
        : "";
      if (dropsSentences(beforeTable, change.text)) return true;
      continue;
    }
    if (dropsSentences(before.text, change.text)) return true;
  }
  return false;
}

/**
 * Removes horizontal space right before a Citation marker standing before closing punctuation
 * ("days [1]." -> "days[1].") in ordinary paragraph rewrites when `enabled` is true (#4285).
 */
export function tightenStopCitationText(text: string, enabled = true): string {
  if (!enabled) return text;
  let out = "";
  let at = 0;
  for (const match of text.matchAll(CODE_SPAN)) {
    const start = match.index ?? 0;
    out += text.slice(at, start).replace(SPACE_BEFORE_STOP_CITATION, "") + match[0];
    at = start + match[0].length;
  }
  return out + text.slice(at).replace(SPACE_BEFORE_STOP_CITATION, "");
}

function tightenInline(content: readonly NodeJSON[]): NodeJSON[] {
  const out: NodeJSON[] = content.map((node) =>
    node.content && node.type !== "codeBlock"
      ? { ...node, content: tightenInline(node.content) }
      : { ...node },
  );
  for (let i = 0; i < out.length; i++) {
    const node = out[i];
    if (node?.type !== "text" || typeof node.text !== "string") continue;
    if (!TRAILING_SPACES.test(node.text)) continue;
    let j = i + 1;
    let sawCitation = false;
    while (j < out.length && out[j]?.type === CITATION_NODE) {
      sawCitation = true;
      j++;
    }
    if (!sawCitation) continue;
    const after = out[j];
    if (after?.type !== "text" || typeof after.text !== "string") continue;
    if (!CLOSING_PUNCTUATION.test(after.text)) continue;
    const trimmed = node.text.replace(TRAILING_SPACES, "");
    out[i] = { ...node, text: trimmed };
  }
  return out.filter((node) => node.type !== "text" || (node.text ?? "") !== "");
}

/**
 * Removes an added space right before a Citation that stands before closing punctuation
 * ("days [cite]." -> "days[cite].") when `enabled` is true so Update the sentence keeps
 * the sentence's punctuation tight (#4285).
 */
export function tightenStopCitationSpaces(blocks: readonly NodeJSON[], enabled = true): NodeJSON[] {
  if (!enabled) return [...blocks];
  return blocks.map((block) =>
    block.content && block.type !== "codeBlock"
      ? { ...block, content: tightenInline(block.content) }
      : block,
  );
}
