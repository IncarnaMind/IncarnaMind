/**
 * Preserves inline nodes (Document chips, inline pictures, Word atoms, page breaks) and
 * comments when an AI turns a paragraph into another block kind (`holdsOtherBlocks` / `replaces`).
 */
import { INLINE_CODE_MARK } from "../../shared/aiText";
import { keyedMarkOf } from "../../shared/markKeys";
import { formattingOf, type MarkJSON, marksOfRun, type NodeJSON } from "../answers/blocks";
import { withoutEmphasisEscapes } from "../answers/markdown";
import { COMMENT_MARK, IMAGE_NODE, PROPOSAL_ATTRIBUTE } from "../api";
import { LEGACY_PICTURE_IN_NOTE, PICTURE_IN_NOTE } from "../exports/markdownPictures";
import { keptComments } from "../proposals/newWordMarks";
import { stayedLabelOf } from "./stayedInPlace";

export interface ReplacedToken {
  key: string;
  text?: string;
  inlineShown?: string;
  keep?: true;
  attributes?: Record<string, unknown>;
  node?: { name: string; attributes: Record<string, unknown> };
}

export interface ReplacedSegment {
  tokens: readonly ReplacedToken[];
}

const TEXTBLOCK_TYPES: ReadonlySet<string> = new Set(["paragraph", "heading"]);
const CONTAINER_TYPES: ReadonlySet<string> = new Set([
  "bulletList",
  "orderedList",
  "taskList",
  "listItem",
  "taskItem",
  "blockquote",
]);

function inlineNodeJson(node: { name: string; attributes: Record<string, unknown> }): NodeJSON {
  const attrs: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node.attributes)) {
    if (key !== PROPOSAL_ATTRIBUTE && value !== null && value !== undefined) {
      attrs[key] = value;
    }
  }
  return Object.keys(attrs).length > 0 ? { type: node.name, attrs } : { type: node.name };
}

const legacyPictureOf = (raw: string): string | null =>
  raw.endsWith(`(${PICTURE_IN_NOTE})`)
    ? `${raw.slice(0, -(PICTURE_IN_NOTE.length + 1))}${LEGACY_PICTURE_IN_NOTE})`
    : null;

/**
 * Replaces echoed inline picture Markdown from the replaced paragraph with kept handles before
 * `holdPictures` runs, so existing inline `IMAGE_NODE`s pass through intact instead of being refused.
 */
export function holdReplacedInlineImages(
  markdown: string,
  segments: readonly ReplacedSegment[],
  addHandle: (node: NodeJSON) => string,
): { markdown: string; heldKeys: Set<string> } {
  const heldKeys = new Set<string>();
  let out = markdown;
  let searchFrom = 0;
  for (const segment of segments) {
    for (const token of segment.tokens) {
      if (token.node?.name !== IMAGE_NODE || !token.inlineShown) continue;
      const candidates = [token.inlineShown];
      const legacy = legacyPictureOf(token.inlineShown);
      if (legacy !== null) candidates.push(legacy);
      for (const candidate of candidates) {
        const at = out.indexOf(candidate, searchFrom);
        if (at < 0) continue;
        const placeholder = addHandle(inlineNodeJson(token.node));
        out = `${out.slice(0, at)}${placeholder}${out.slice(at + candidate.length)}`;
        searchFrom = at + placeholder.length;
        heldKeys.add(token.key);
        break;
      }
    }
  }
  return { markdown: out, heldKeys };
}

const TABLE_TYPES: ReadonlySet<string> = new Set(["table", "tableRow", "tableCell", "tableHeader"]);

function collectTextblocks(nodes: NodeJSON[], includeTables = false): NodeJSON[] {
  const found: NodeJSON[] = [];
  const visit = (node: NodeJSON) => {
    if (TEXTBLOCK_TYPES.has(node.type)) return void found.push(node);
    const descend = CONTAINER_TYPES.has(node.type) || (includeTables && TABLE_TYPES.has(node.type));
    if (descend && node.content) for (const child of node.content) visit(child);
  };
  for (const node of nodes) visit(node);
  return found;
}

const cloneNodes = (nodes: readonly NodeJSON[]): NodeJSON[] =>
  nodes.map((node) => ({
    ...node,
    ...(node.content && { content: cloneNodes(node.content) }),
    ...(node.marks && { marks: node.marks.map((mark) => ({ ...mark })) }),
  }));

const hasCodeMark = (marks: readonly MarkJSON[] | undefined): boolean =>
  marks?.some((mark) => mark.type === INLINE_CODE_MARK) ?? false;

interface CharOrigin {
  childIndex: number;
  rawStart: number;
  rawEnd: number;
}

function replaceEchoedInline(
  textblocks: NodeJSON[],
  needle: string,
  replacement: NodeJSON,
  cursor: { block: number; child: number },
): boolean {
  const needles = /[\r\n]/.test(needle)
    ? [needle.replace(/\r\n/g, "\n"), needle.replace(/\r?\n+/g, " ")]
    : [needle];
  for (let b = cursor.block; b < textblocks.length; b++) {
    const block = textblocks[b];
    if (!block?.content) continue;
    const startChild = b === cursor.block ? cursor.child : 0;
    let c = startChild;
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
        const at = clean.indexOf(candidate);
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
        cursor.block = b;
        cursor.child = first.childIndex + (beforeText !== "" ? 2 : 1);
        return true;
      }
      c = runEnd + 1;
    }
  }
  return false;
}

function insertBeforeNode(
  textblocks: NodeJSON[],
  anchor: NodeJSON,
  inserted: readonly NodeJSON[],
): boolean {
  for (const block of textblocks) {
    if (!block.content) continue;
    const at = block.content.indexOf(anchor);
    if (at < 0) continue;
    block.content.splice(at, 0, ...inserted);
    return true;
  }
  return false;
}

function restoreInlineNodes(
  nodes: NodeJSON[],
  oldTokens: readonly ReplacedToken[],
  heldKeys: ReadonlySet<string>,
): string[] {
  const hasCandidate = oldTokens.some(
    (token) =>
      token.node && (token.keep || token.inlineShown !== undefined) && !heldKeys.has(token.key),
  );
  if (!hasCandidate) return [];

  const echoTextblocks = collectTextblocks(nodes, true);
  const textblocks = collectTextblocks(nodes);
  const placedNodes = new Map<number, NodeJSON>();
  const cursor = { block: 0, child: 0 };

  for (const [index, token] of oldTokens.entries()) {
    if (!token.node || token.inlineShown === undefined || heldKeys.has(token.key)) continue;
    const needle = withoutEmphasisEscapes(token.inlineShown).replaceAll("[\u2060", "[");
    if (needle === "") continue;
    const replacement = inlineNodeJson(token.node);
    if (replaceEchoedInline(echoTextblocks, needle, replacement, cursor)) {
      placedNodes.set(index, replacement);
    }
  }

  // Place unplaced `keep` tokens in original order: leading tokens before the first non-keep token
  // prepend to the first textblock, tokens preceding a placed anchor insert right before that
  // anchor (preserving boundary enclosure), and the rest append to the last textblock.
  const leading: NodeJSON[] = [];
  const beforeAnchor = new Map<NodeJSON, NodeJSON[]>();
  const trailing: NodeJSON[] = [];
  const stayed: string[] = [];
  const placedEntries = [...placedNodes.entries()];
  let inLeading = true;
  for (const [index, token] of oldTokens.entries()) {
    const unplacedKeep =
      Boolean(token.node) &&
      token.keep === true &&
      !heldKeys.has(token.key) &&
      !placedNodes.has(index);
    if (!unplacedKeep) {
      inLeading = false;
      continue;
    }
    if (!token.node) continue;
    const label = stayedLabelOf(token);
    if (label !== null) stayed.push(label);
    const json = inlineNodeJson(token.node);
    if (inLeading) leading.push(json);
    else {
      const nextAnchor = placedEntries.find(([placedIndex]) => placedIndex > index)?.[1];
      if (nextAnchor) beforeAnchor.set(nextAnchor, [...(beforeAnchor.get(nextAnchor) ?? []), json]);
      else trailing.push(json);
    }
  }
  if (leading.length === 0 && beforeAnchor.size === 0 && trailing.length === 0) return stayed;

  let first = textblocks[0];
  let last = textblocks[textblocks.length - 1];
  if (!first || !last) {
    first = { type: "paragraph", content: [] };
    last = first;
    nodes.push(first);
  }
  if (leading.length > 0) first.content = [...leading, ...(first.content ?? [])];
  for (const [anchor, group] of beforeAnchor) {
    if (!insertBeforeNode(echoTextblocks, anchor, group)) trailing.unshift(...group);
  }
  if (trailing.length > 0) last.content = [...(last.content ?? []), ...trailing];
  return stayed;
}

interface FlatPiece {
  text?: string;
  marks?: Record<string, unknown>;
  blockIndex: number;
  origNode?: NodeJSON;
}

function restoreComments(nodes: NodeJSON[], oldTokens: readonly ReplacedToken[]): void {
  const hasComment = oldTokens.some((token) =>
    Object.keys(token.attributes ?? {}).some((key) => keyedMarkOf(key) === COMMENT_MARK),
  );
  if (!hasComment) return;
  const textblocks = collectTextblocks(nodes);
  if (textblocks.length === 0) return;

  const flat: FlatPiece[] = [];
  for (let b = 0; b < textblocks.length; b++) {
    if (b > 0) flat.push({ blockIndex: -1 });
    for (const child of textblocks[b]?.content ?? []) {
      if (child.type === "text" && child.text && !hasCodeMark(child.marks)) {
        flat.push({
          text: child.text,
          marks: formattingOf(child.marks) ?? {},
          blockIndex: b,
        });
      } else {
        flat.push({ blockIndex: b, origNode: child });
      }
    }
  }
  const [withComments] = keptComments(oldTokens, flat, {});
  const byBlock: NodeJSON[][] = textblocks.map(() => []);
  for (const piece of withComments) {
    if (piece.blockIndex < 0) continue;
    const list = byBlock[piece.blockIndex];
    if (!list) continue;
    if (piece.origNode) {
      list.push(piece.origNode);
    } else if (piece.text !== undefined && piece.text !== "") {
      const marks = marksOfRun(piece.marks);
      list.push({ type: "text", text: piece.text, ...(marks.length > 0 && { marks }) });
    }
  }
  for (let b = 0; b < textblocks.length; b++) {
    const block = textblocks[b];
    if (block) block.content = byBlock[b] ?? [];
  }
}

/**
 * Restores echoed Document chips, kept inline nodes (pictures, Word atoms, page breaks, withheld
 * chips), and comments from the replaced paragraph onto the replacement blocks.
 */
export function restoreReplacedInline(
  nodes: readonly NodeJSON[],
  segments: readonly ReplacedSegment[],
  heldKeys: ReadonlySet<string>,
): { nodes: NodeJSON[]; stayed: string[] } {
  const oldTokens = segments.flatMap((segment) => segment.tokens);
  if (oldTokens.length === 0) return { nodes: [...nodes], stayed: [] };
  const cloned = cloneNodes(nodes);
  const stayed = restoreInlineNodes(cloned, oldTokens, heldKeys);
  restoreComments(cloned, oldTokens);
  return { nodes: cloned, stayed };
}
