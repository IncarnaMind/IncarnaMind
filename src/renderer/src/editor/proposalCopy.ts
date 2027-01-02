import { Fragment, type Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import { NodeSelection, Selection } from "@tiptap/pm/state";
import { dropPoint } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import {
  KEPT_USER_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../../core/api";
import { NODE_CHARACTER, readProposalAttribute, readProposalRef } from "../../../shared/proposals";
import { type ChangedBlock, originalShown, rewrittenSections } from "./changeOriginals";

const PROPOSAL_MARKS: ReadonlySet<string> = new Set([
  PROPOSAL_INSERT_MARK,
  PROPOSAL_DELETE_MARK,
  KEPT_USER_MARK,
]);
const KEEP_WHEN_EMPTIED: ReadonlySet<string> = new Set(["tableCell", "tableHeader"]);
const LEADING_PARAGRAPH_CONTAINERS: ReadonlySet<string> = new Set(["listItem", "taskItem"]);

function repairContainer(
  node: ProseMirrorNode,
  attrs: ProseMirrorNode["attrs"],
  children: Fragment,
  marks: ProseMirrorNode["marks"],
): ProseMirrorNode | null {
  if (KEEP_WHEN_EMPTIED.has(node.type.name)) {
    if (children.size === 0) {
      return node.type.createAndFill(attrs, undefined, marks);
    }
    return attrs === node.attrs && marks === node.marks
      ? node.copy(children)
      : node.type.create(attrs, children, marks);
  }
  if (node.content.size > 0 && children.size === 0) return null;
  if (
    LEADING_PARAGRAPH_CONTAINERS.has(node.type.name) &&
    children.childCount > 0 &&
    children.firstChild?.type.name !== "paragraph"
  ) {
    const emptyParagraph = node.type.schema.nodes.paragraph?.create();
    const repaired = emptyParagraph ? Fragment.from(emptyParagraph).append(children) : children;
    return attrs === node.attrs && marks === node.marks
      ? node.copy(repaired)
      : node.type.create(attrs, repaired, marks);
  }
  return attrs === node.attrs && marks === node.marks
    ? node.copy(children)
    : node.type.create(attrs, children, marks);
}

const lineText = (text: string) => text.replaceAll(NODE_CHARACTER, "").replace(/\s+/g, " ").trim();

export interface PendingForCopy {
  id: string;
  request: string;
  from: number;
  block: "insert" | "delete" | null;
  ranges: readonly { from: number; node?: "insert" | "delete" }[];
  removed: string;
  added: string;
}

/** Whether `slice` carries any pending Proposal mark or block/inline Proposal attribute. */
export function hasProposalContent(slice: Slice): boolean {
  let found = false;
  slice.content.descendants((node) => {
    if (found) return false;
    if (readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]) !== null) {
      found = true;
      return false;
    }
    if (node.marks.some((mark) => PROPOSAL_MARKS.has(mark.type.name))) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

function maxSliceDepth(fragment: Fragment, side: "start" | "end"): number {
  let depth = 0;
  let current = fragment;
  while (current.childCount > 0) {
    const edge = side === "start" ? current.firstChild : current.lastChild;
    if (!edge || edge.isLeaf) break;
    depth += 1;
    current = edge.content;
  }
  return depth;
}

function fitSlice(content: Fragment, openStart: number, openEnd: number): Slice {
  if (content.childCount === 0) return Slice.empty;
  return new Slice(
    content,
    Math.min(openStart, maxSliceDepth(content, "start")),
    Math.min(openEnd, maxSliceDepth(content, "end")),
  );
}

function hasCopyableContent(fragment: Fragment): boolean {
  let found = false;
  fragment.descendants((node) => {
    if (found) return false;
    if (node.isText) {
      if ((node.text ?? "").length > 0) found = true;
      return false;
    }
    if (node.isLeaf) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

function withoutProposalMarks(node: ProseMirrorNode) {
  const has = node.marks.some((mark) => PROPOSAL_MARKS.has(mark.type.name));
  return has ? node.marks.filter((mark) => !PROPOSAL_MARKS.has(mark.type.name)) : node.marks;
}

function withoutProposalAttr(node: ProseMirrorNode) {
  return readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE])
    ? { ...node.attrs, [PROPOSAL_ATTRIBUTE]: null }
    : node.attrs;
}

function stripRemoved(fragment: Fragment): Fragment {
  const kept: ProseMirrorNode[] = [];
  fragment.forEach((node) => {
    const prop = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]);
    if (prop?.kind === "delete") return;
    if (node.isText) {
      if (node.marks.some((mark) => mark.type.name === PROPOSAL_DELETE_MARK)) return;
      const marks = withoutProposalMarks(node);
      kept.push(marks === node.marks ? node : node.mark(marks));
      return;
    }
    const attrs = withoutProposalAttr(node);
    const marks = withoutProposalMarks(node);
    if (node.isLeaf) {
      kept.push(
        attrs === node.attrs && marks === node.marks ? node : node.type.create(attrs, null, marks),
      );
      return;
    }
    const children = stripRemoved(node.content);
    const rebuilt = repairContainer(node, attrs, children, marks);
    if (rebuilt) kept.push(rebuilt);
  });
  return Fragment.fromArray(kept);
}

function keepShownRemoved(
  fragment: Fragment,
  hiddenIds: ReadonlySet<string> | undefined,
): Fragment {
  const kept: ProseMirrorNode[] = [];
  fragment.forEach((node) => {
    const prop = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]);
    if (prop?.kind === "delete" && hiddenIds?.has(prop.id)) return;
    if (node.isText) {
      const del = node.marks.find((mark) => mark.type.name === PROPOSAL_DELETE_MARK);
      if (del) {
        const ref = readProposalRef(del.attrs);
        if (ref && hiddenIds?.has(ref.id)) return;
      }
      const marks = withoutProposalMarks(node);
      kept.push(marks === node.marks ? node : node.mark(marks));
      return;
    }
    const attrs = withoutProposalAttr(node);
    const marks = withoutProposalMarks(node);
    if (node.isLeaf) {
      kept.push(
        attrs === node.attrs && marks === node.marks ? node : node.type.create(attrs, null, marks),
      );
      return;
    }
    const children = keepShownRemoved(node.content, hiddenIds);
    const rebuilt = repairContainer(node, attrs, children, marks);
    if (rebuilt) kept.push(rebuilt);
  });
  return Fragment.fromArray(kept);
}

/**
 * A copied slice as the screen shows it: added words and Blocks stay (without Proposal marks/ids,
 * keeping `GENERATED_MARK` where present) and removed words and Blocks are left out. Only when the
 * selection holds nothing but shown struck words are those copied as plain text; hidden originals
 * are never copied.
 */
export function shownCopySlice(slice: Slice, hiddenIds?: ReadonlySet<string>): Slice {
  if (!hasProposalContent(slice)) return slice;
  const primary = stripRemoved(slice.content);
  if (hasCopyableContent(primary)) return fitSlice(primary, slice.openStart, slice.openEnd);
  const fallback = keepShownRemoved(slice.content, hiddenIds);
  return hasCopyableContent(fallback)
    ? fitSlice(fallback, slice.openStart, slice.openEnd)
    : Slice.empty;
}

/** Proposal IDs whose removed words or Blocks are hidden on screen right now. */
export function hiddenRemovedIdsFrom<P extends PendingForCopy>(
  doc: ProseMirrorNode,
  proposals: readonly P[],
  applying: ReadonlySet<string>,
  shown: ReadonlySet<string>,
  isRewritten: (doc: ProseMirrorNode, proposal: P) => boolean,
): ReadonlySet<string> {
  const hidden = new Set<string>();
  const blocks: { id: string; block: ChangedBlock }[] = [];
  for (const proposal of proposals) {
    if (applying.has(proposal.request)) {
      hidden.add(proposal.id);
      continue;
    }
    const key = `proposal:${proposal.id}`;
    if (proposal.block) {
      for (const range of proposal.ranges) {
        if (range.node === undefined) continue;
        const node = doc.nodeAt(range.from);
        if (node?.isBlock) {
          blocks.push({
            id: proposal.id,
            block: {
              key,
              pos: range.from,
              how: range.node === "insert" ? "added" : "removed",
            },
          });
        }
      }
      continue;
    }
    const $from = doc.resolve(proposal.from);
    if (!$from.parent.isTextblock) continue;
    blocks.push({
      id: proposal.id,
      block: isRewritten(doc, proposal)
        ? {
            key,
            pos: $from.before(),
            how: "rewritten",
            old: lineText(proposal.removed),
            title: lineText(proposal.added),
          }
        : { key, pos: $from.before(), how: "words" },
    });
  }
  const sections = rewrittenSections(
    doc,
    blocks.map((entry) => entry.block),
  );
  for (const { id, block } of blocks) {
    const { inSection, shown: open } = originalShown(block, sections, shown);
    if (block.how === "rewritten" && !open) hidden.add(id);
    else if (block.how === "removed" && inSection && !open) hidden.add(id);
  }
  return hidden;
}

/** Handles a copying drop whose slice still holds pending Proposals (e.g. Block handle copy-drag). */
export function dropCopiedProposals(
  view: EditorView,
  event: DragEvent,
  slice: Slice,
  hiddenIds: ReadonlySet<string>,
): boolean {
  const cleaned = shownCopySlice(slice, hiddenIds);
  const coords = view.posAtCoords({ left: event.clientX, top: event.clientY });
  if (!coords || cleaned.size === 0) return true;
  const insertPos = dropPoint(view.state.doc, coords.pos, cleaned) ?? coords.pos;
  const tr = view.state.tr;
  const isNode =
    cleaned.openStart === 0 && cleaned.openEnd === 0 && cleaned.content.childCount === 1;
  const before = tr.doc;
  if (isNode && cleaned.content.firstChild) {
    tr.replaceRangeWith(insertPos, insertPos, cleaned.content.firstChild);
  } else {
    tr.replaceRange(insertPos, insertPos, cleaned);
  }
  if (!tr.doc.eq(before)) {
    const $pos = tr.doc.resolve(Math.min(insertPos, tr.doc.content.size));
    const single = isNode ? cleaned.content.firstChild : null;
    if (single && NodeSelection.isSelectable(single) && $pos.nodeAfter?.sameMarkup(single)) {
      tr.setSelection(new NodeSelection($pos));
    } else {
      const end = Math.min(tr.mapping.map(insertPos), tr.doc.content.size);
      tr.setSelection(Selection.near(tr.doc.resolve(end), -1));
    }
    view.focus();
    view.dispatch(tr.scrollIntoView().setMeta("uiEvent", "drop"));
  }
  return true;
}
