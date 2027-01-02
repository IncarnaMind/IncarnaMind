/**
 * Echo-matching and Block-position helpers for restoring inline nodes across replacement Blocks.
 */
import { INLINE_CODE_MARK } from "../../shared/aiText";
import type { MarkJSON, NodeJSON } from "../answers/blocks";

const TEXTBLOCK_TYPES: ReadonlySet<string> = new Set(["paragraph", "heading"]);
const CONTAINER_TYPES: ReadonlySet<string> = new Set([
  "bulletList",
  "orderedList",
  "taskList",
  "listItem",
  "taskItem",
  "blockquote",
]);
const TABLE_TYPES: ReadonlySet<string> = new Set(["table", "tableRow", "tableCell", "tableHeader"]);
const ASCII_DIGIT = /[0-9]/;
const ASCII_LETTER = /[A-Za-z]/;

const sameWordClass = (a: string, b: string): boolean =>
  (ASCII_DIGIT.test(a) && ASCII_DIGIT.test(b)) || (ASCII_LETTER.test(a) && ASCII_LETTER.test(b));

export type BlockPos = [number, number];

export const hasCodeMark = (marks: readonly MarkJSON[] | undefined): boolean =>
  marks?.some((mark) => mark.type === INLINE_CODE_MARK) ?? false;

export const afterOrAt = (a: BlockPos, b: BlockPos): boolean =>
  a[0] !== b[0] ? a[0] > b[0] : a[1] >= b[1];

export function collectTextblocks(nodes: NodeJSON[], includeTables = false): NodeJSON[] {
  const found: NodeJSON[] = [];
  const visit = (node: NodeJSON) => {
    if (TEXTBLOCK_TYPES.has(node.type)) return void found.push(node);
    const descend = CONTAINER_TYPES.has(node.type) || (includeTables && TABLE_TYPES.has(node.type));
    if (descend && node.content) for (const child of node.content) visit(child);
  };
  for (const node of nodes) visit(node);
  return found;
}

export function findNode(textblocks: readonly NodeJSON[], target: NodeJSON): BlockPos | null {
  for (let b = 0; b < textblocks.length; b++) {
    const child = textblocks[b]?.content?.indexOf(target) ?? -1;
    if (child >= 0) return [b, child];
  }
  return null;
}

export function prevPlacedPos(
  echoTextblocks: readonly NodeJSON[],
  placedNodes: ReadonlyMap<number, NodeJSON>,
  index: number,
): BlockPos | null {
  let best = -1;
  let anchor: NodeJSON | null = null;
  for (const [placedIndex, node] of placedNodes) {
    if (placedIndex < index && placedIndex > best) {
      best = placedIndex;
      anchor = node;
    }
  }
  return anchor ? findNode(echoTextblocks, anchor) : null;
}

interface CharOrigin {
  childIndex: number;
  rawStart: number;
  rawEnd: number;
}

function findWholeNeedle(haystack: string, candidate: string): number {
  const first = candidate[0] ?? "";
  const last = candidate[candidate.length - 1] ?? "";
  for (let from = 0; ; ) {
    const at = haystack.indexOf(candidate, from);
    if (at < 0) return -1;
    const beforeOk = at === 0 || !sameWordClass(haystack[at - 1] ?? "", first);
    const end = at + candidate.length;
    const afterOk = end === haystack.length || !sameWordClass(last, haystack[end] ?? "");
    if (beforeOk && afterOk) return at;
    from = at + 1;
  }
}

export function replaceEchoedInline(
  textblocks: NodeJSON[],
  needle: string,
  replacement: NodeJSON,
  start: BlockPos = [0, 0],
): boolean {
  const needles = /[\r\n]/.test(needle)
    ? [needle.replace(/\r\n/g, "\n"), needle.replace(/\r?\n+/g, " ")]
    : [needle];
  for (let b = start[0]; b < textblocks.length; b++) {
    const block = textblocks[b];
    if (!block?.content) continue;
    let c = b === start[0] ? start[1] : 0;
    while (c < block.content.length) {
      let clean = "";
      const map: CharOrigin[] = [];
      let runEnd = c;
      while (runEnd < block.content.length) {
        const child = block.content[runEnd];
        if (child?.type === "text" && child.text && !hasCodeMark(child.marks)) {
          for (let i = 0; i < child.text.length; i++) {
            if (child.text[i] === "\u2060" && child.text[i - 1] === "[") continue;
            clean += child.text[i];
            map.push({ childIndex: runEnd, rawStart: i, rawEnd: i + 1 });
          }
          runEnd += 1;
        } else if (child?.type === "hardBreak") {
          clean += "\n";
          map.push({ childIndex: runEnd, rawStart: 0, rawEnd: 0 });
          runEnd += 1;
        } else break;
      }
      if (map.length === 0) {
        c = runEnd + 1;
        continue;
      }
      for (const candidate of needles) {
        const at = findWholeNeedle(clean, candidate);
        if (at < 0) continue;
        const first = map[at];
        const last = map[at + candidate.length - 1];
        if (!first || !last) continue;
        const firstChild = block.content[first.childIndex];
        const lastChild = block.content[last.childIndex];
        const pieces: NodeJSON[] = [];
        const beforeText =
          firstChild?.type === "text" && firstChild.text
            ? firstChild.text.slice(0, first.rawStart)
            : "";
        if (beforeText !== "" && firstChild) pieces.push({ ...firstChild, text: beforeText });
        pieces.push(replacement);
        const afterText =
          lastChild?.type === "text" && lastChild.text ? lastChild.text.slice(last.rawEnd) : "";
        if (afterText !== "" && lastChild) pieces.push({ ...lastChild, text: afterText });
        block.content.splice(first.childIndex, last.childIndex - first.childIndex + 1, ...pieces);
        return true;
      }
      c = runEnd + 1;
    }
  }
  return false;
}
