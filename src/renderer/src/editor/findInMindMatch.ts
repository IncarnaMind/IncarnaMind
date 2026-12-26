import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { BLOCK_ID_ATTRIBUTE, FOOTNOTE_NODE } from "../../../core/api";
import { foldWithPositions } from "../../../shared/findFold";
import { plainSpaces } from "../../../shared/plainSpaces";

/** How find matches, as the bar offers it (⌘F, ⌥⌘F): Word's Match case and Whole word. */
export interface FindOptions {
  matchCase?: boolean;
  wholeWord?: boolean;
}

/** One match: the stretches of text it covers (more than one when marks split it). */
export interface FindMatch {
  from: number;
  to: number;
  parts: readonly { from: number; to: number }[];
}

/** A character a word is made of, for Whole word: Chinese characters are words of their own. */
const WORD_CHAR = /[\p{Script=Latin}\p{Nd}_]/u;

/** Stands between text that has a node between it, so a match never runs across one. */
const BREAK = "\u0000";

interface TextUnit {
  /** Inclusive start in the document; -1 for a break between non-adjacent text nodes. */
  from: number;
  /** Exclusive end in the document. */
  to: number;
  key: string;
  /** The text node it came from, so a match split by marks keeps its parts apart. */
  run: number;
}

/** A block or inline footnote that holds searchable text runs. */
export const isSearchable = (node: ProseMirrorNode) =>
  node.isTextblock || node.type.name === FOOTNOTE_NODE;

/** The footnote wrapping `pos`, if `pos` is inside one's content. */
export function footnoteAt(
  doc: ProseMirrorNode,
  pos: number,
): { pos: number; node: ProseMirrorNode; id: string | null } | null {
  if (pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  if ($pos.parent.type.name !== FOOTNOTE_NODE) return null;
  const id = $pos.parent.attrs[BLOCK_ID_ATTRIBUTE];
  return { pos: $pos.before(), node: $pos.parent, id: typeof id === "string" ? id : null };
}

/** The node's characters folded through the shared position-aware folder. */
function unitsOf(block: ProseMirrorNode, blockPos: number, matchCase: boolean): TextUnit[] {
  const units: TextUnit[] = [];
  let end = -1;
  let run = 0;
  block.forEach((child, offset) => {
    const pos = blockPos + 1 + offset;
    if (!child.isText || !child.text) return;
    if (pos !== end) units.push({ from: -1, to: -1, key: BREAK, run: -1 });
    const folded = foldWithPositions(plainSpaces(child.text), { matchCase });
    for (let i = 0; i < folded.text.length; i++) {
      units.push({
        from: pos + (folded.from[i] ?? 0),
        to: pos + (folded.to[i] ?? 0),
        key: folded.text[i] ?? "",
        run,
      });
    }
    run++;
    end = pos + child.nodeSize;
  });
  return units;
}

/**
 * Every place `query` occurs in the document's text (including inside footnotes), in order. It
 * matches without regard to case unless asked to, ignores width, accents and traditional/simplified
 * variants through the shared folder, and treats any kind of space as any other. A node in the
 * text, a Citation among them, breaks a match: a replacement can never cross one. What the page
 * hides (My notes, `hidden`) isn't searched.
 */
export function findMatches(
  doc: ProseMirrorNode,
  query: string,
  options: FindOptions = {},
  hidden: readonly { from: number; to: number }[] = [],
): FindMatch[] {
  const keys = foldWithPositions(plainSpaces(query), {
    matchCase: options.matchCase === true,
  }).text;
  if (keys.length === 0) return [];
  const matches: FindMatch[] = [];
  doc.descendants((block, blockPos) => {
    if (hidden.some((range) => blockPos >= range.from && blockPos < range.to)) return false;
    if (!isSearchable(block)) return true;
    const units = unitsOf(block, blockPos, options.matchCase === true);
    for (let at = 0; at + keys.length <= units.length; at++) {
      let found = true;
      for (let step = 0; step < keys.length; step++) {
        const unit = units[at + step];
        if (!unit || unit.from < 0 || unit.key !== keys[step]) {
          found = false;
          break;
        }
      }
      if (!found) continue;
      const first = units[at] as TextUnit;
      const last = units[at + keys.length - 1] as TextUnit;
      // Never start or end inside a single original character whose folding expanded (e.g. "ﬁ" -> "fi").
      if (units[at - 1]?.from === first.from || units[at + keys.length]?.to === last.to) continue;
      if (options.wholeWord) {
        const before = units[at - 1]?.key ?? "";
        const after = units[at + keys.length]?.key ?? "";
        if (WORD_CHAR.test(first.key) && WORD_CHAR.test(before)) continue;
        if (WORD_CHAR.test(last.key) && WORD_CHAR.test(after)) continue;
      }
      const parts: { from: number; to: number }[] = [];
      let part: { from: number; to: number; run: number } | null = null;
      for (let step = 0; step < keys.length; step++) {
        const unit = units[at + step] as TextUnit;
        if (part && unit.run === part.run) {
          part.to = Math.max(part.to, unit.to);
        } else {
          if (part) parts.push({ from: part.from, to: part.to });
          part = { from: unit.from, to: unit.to, run: unit.run };
        }
      }
      if (part) parts.push({ from: part.from, to: part.to });
      const from = parts[0]?.from;
      const to = parts.at(-1)?.to;
      if (from !== undefined && to !== undefined) matches.push({ from, to, parts });
    }
    return true;
  });
  return matches.sort((a, b) => a.from - b.from || a.to - b.to);
}

/** Whether [from, to) lies purely inside text runs of one searchable container, crossing no inline node. */
function isPureTextSpan(doc: ProseMirrorNode, from: number, to: number): boolean {
  if (from < 0 || to <= from || to > doc.content.size) return false;
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  if (!$from.sameParent($to) || !isSearchable($from.parent)) return false;
  const parentStart = $from.start();
  let crossesAtom = false;
  $from.parent.forEach((child, offset) => {
    if (crossesAtom || child.isText) return;
    const childFrom = parentStart + offset;
    const childTo = childFrom + child.nodeSize;
    if (from < childTo && to > childFrom) crossesAtom = true;
  });
  return !crossesAtom;
}

/** Rebuilds a textblock or footnote with `matches` replaced, recursing into footnotes inside it. */
function rebuildContainer(
  container: ProseMirrorNode,
  containerPos: number,
  matches: readonly FindMatch[],
  replacement: string,
  schema: Editor["state"]["schema"],
): { node: ProseMirrorNode; replaced: number } {
  const content: ProseMirrorNode[] = [];
  let childPos = containerPos + 1;
  let current = 0;
  let replaced = 0;
  container.forEach((child) => {
    const childEnd = childPos + child.nodeSize;
    if (child.type.name === FOOTNOTE_NODE) {
      const inside: FindMatch[] = [];
      while (current < matches.length && (matches[current] as FindMatch).from < childEnd) {
        const match = matches[current] as FindMatch;
        if (match.from >= childPos + 1 && match.to <= childEnd - 1) inside.push(match);
        current++;
      }
      if (inside.length > 0) {
        const rebuilt = rebuildContainer(child, childPos, inside, replacement, schema);
        content.push(rebuilt.node);
        replaced += rebuilt.replaced;
      } else {
        content.push(child);
      }
    } else if (child.isText && child.text) {
      let local = 0;
      while (local < child.text.length) {
        const absolute = childPos + local;
        const match = matches[current];
        if (match && absolute >= match.to) {
          current++;
          continue;
        }
        if (match && absolute >= match.from) {
          if (absolute === match.from) {
            if (replacement !== "") content.push(schema.text(replacement, child.marks));
            replaced++;
          }
          local = Math.min(child.text.length, match.to - childPos);
        } else {
          const stop = match
            ? Math.min(child.text.length, match.from - childPos)
            : child.text.length;
          if (stop > local) content.push(schema.text(child.text.slice(local, stop), child.marks));
          local = stop;
        }
      }
    } else {
      content.push(child);
    }
    childPos = childEnd;
  });
  return { node: container.type.create(container.attrs, content, container.marks), replaced };
}

/**
 * Replaces each match, as one step of the note's Undo, writing a textblock at a time (including
 * any footnotes inside it) without ever cutting a Citation's marker or another inline node.
 * Returns how many were replaced.
 */
export function replaceMatches(
  editor: Editor,
  matches: readonly FindMatch[],
  replacement: string,
): number {
  if (matches.length === 0) return 0;
  const { state } = editor;
  const safe = [...matches]
    .filter((match) => isPureTextSpan(state.doc, match.from, match.to))
    .sort((a, b) => a.from - b.from || a.to - b.to);
  if (safe.length === 0) return 0;

  const blocks: { pos: number; node: ProseMirrorNode; matches: FindMatch[] }[] = [];
  let at = 0;
  state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const end = pos + node.nodeSize;
    const group: FindMatch[] = [];
    while (at < safe.length && (safe[at] as FindMatch).from < end) {
      const match = safe[at] as FindMatch;
      if (match.from >= pos + 1 && match.to <= end - 1) group.push(match);
      at++;
    }
    if (group.length > 0) blocks.push({ pos, node, matches: group });
    return false;
  });

  const tr = state.tr;
  let replaced = 0;
  for (let index = blocks.length - 1; index >= 0; index--) {
    const block = blocks[index];
    if (!block) continue;
    const rebuilt = rebuildContainer(
      block.node,
      block.pos,
      block.matches,
      replacement,
      state.schema,
    );
    if (rebuilt.replaced > 0) {
      tr.replaceWith(block.pos, block.pos + block.node.nodeSize, rebuilt.node);
      replaced += rebuilt.replaced;
    }
  }
  if (replaced > 0 && tr.docChanged) editor.view.dispatch(tr);
  return replaced;
}
