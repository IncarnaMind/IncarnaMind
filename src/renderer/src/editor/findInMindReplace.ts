import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { FOOTNOTE_NODE } from "../../../core/api";
import { type FindMatch, isSearchable } from "./findInMindMatch";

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
