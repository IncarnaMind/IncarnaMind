/**
 * ProseMirror typing and move guards for pending Proposals (#4392):
 * - Strips Proposal marks from User typing, pastes, and IME compositions so User characters
 *   never inherit `PROPOSAL_INSERT_MARK` or `PROPOSAL_DELETE_MARK`.
 * - When a local edit moves AI-marked text (`GENERATED_MARK`) out of a pending `insert` block
 *   into a non-pending block (e.g. Backspace-join into the User's line, cross-line delete/replace,
 *   multi-paragraph paste, or lifting a list item), carries that block's `PROPOSAL_INSERT_MARK`
 *   onto the moved AI text so rollback removes it cleanly without touching User text or earlier
 *   accepted AI text.
 */
import type { MarkType, Mark as ProseMirrorMark, Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import {
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  type ProposalAttribute,
} from "../../../core/api";
import { readProposalAttribute, readProposalRef } from "../../../shared/proposals";

/** Marks a follow-up transaction that carried `PROPOSAL_INSERT_MARK` onto moved AI text. */
export const PROPOSAL_CARRIED_META = "proposalCarried";

/** The User's own edit, not a change that came from the Mind's document or our carry step. */
export const isLocalEdit = (tr: Transaction): boolean =>
  tr.docChanged &&
  !tr.getMeta(ySyncPluginKey)?.isChangeOrigin &&
  !tr.getMeta(PROPOSAL_CARRIED_META);

/** Ranges inserted by local transactions, mapped cleanly into the final state after `transactions`. */
export function insertedRanges(
  transactions: readonly Transaction[],
): { from: number; to: number }[] {
  const ranges: { from: number; to: number }[] = [];
  transactions.forEach((tr, txIndex) => {
    if (!isLocalEdit(tr)) return;
    const local: { from: number; to: number }[] = [];
    tr.mapping.maps.forEach((map, stepIndex) => {
      const afterStep = tr.mapping.slice(stepIndex + 1);
      map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
        if (newEnd <= newStart) return;
        const from = afterStep.map(newStart, 1);
        const to = afterStep.map(newEnd, -1);
        if (from < to) local.push({ from, to });
      });
    });
    for (const later of transactions.slice(txIndex + 1)) {
      for (const range of local) {
        range.from = later.mapping.map(range.from, 1);
        range.to = later.mapping.map(range.to, -1);
      }
    }
    for (const range of local) {
      if (range.from < range.to) ranges.push(range);
    }
  });
  return ranges;
}

function proposalMarkTypes(state: EditorState): MarkType[] {
  return [
    state.schema.marks[PROPOSAL_INSERT_MARK],
    state.schema.marks[PROPOSAL_DELETE_MARK],
  ].filter((type): type is MarkType => type !== undefined);
}

const holdsAny = (marks: readonly ProseMirrorMark[] | null, types: readonly MarkType[]): boolean =>
  !!marks && types.some((type) => !!type.isInSet(marks));

/** Keeps Proposal marks off User typing, pastes, stored cursor marks, and IME compositions. */
export function ownProposalMarksPlugin(): Plugin {
  return new Plugin({
    key: new PluginKey("ownProposalMarks"),
    appendTransaction(transactions, _before, state) {
      const types = proposalMarkTypes(state);
      if (types.length === 0) return null;
      let tr: Transaction | null = null;
      for (const { from, to } of insertedRanges(transactions)) {
        for (const type of types) {
          if (!state.doc.rangeHasMark(from, to, type)) continue;
          tr ??= state.tr;
          tr.removeMark(from, to, type);
        }
      }
      const next = tr ?? state.tr;
      const { selection } = next;
      const marks = next.storedMarks ?? (selection.empty ? selection.$from.marks() : null);
      if (selection instanceof TextSelection && selection.empty && holdsAny(marks, types)) {
        let stripped: readonly ProseMirrorMark[] = marks ?? [];
        for (const type of types) stripped = type.removeFromSet(stripped);
        tr = next.setStoredMarks(stripped);
      }
      return tr && (tr.docChanged || tr.storedMarksSet) ? tr : null;
    },
    props: {
      handleDOMEvents: {
        compositionstart(view) {
          const types = proposalMarkTypes(view.state);
          if (types.length === 0) return false;
          const selected = view.dom.ownerDocument.getSelection();
          const { anchorNode, focusNode } = selected ?? {};
          if (!selected || selected.isCollapsed || !anchorNode || !focusNode) return false;
          if (!view.dom.contains(anchorNode) || !view.dom.contains(focusNode)) return false;
          const selection = TextSelection.create(
            view.state.doc,
            view.posAtDOM(anchorNode, selected.anchorOffset),
            view.posAtDOM(focusNode, selected.focusOffset),
          );
          if (!selection.empty && holdsAny(selection.$from.marksAcross(selection.$to), types)) {
            view.dispatch(view.state.tr.setSelection(selection).deleteSelection());
          }
          return false;
        },
      },
    },
  });
}

interface PendingAiSpan {
  from: number;
  to: number;
  ref: ProposalAttribute;
}

function collectPendingAiSpans(
  doc: ProseMirrorNode,
  generated: MarkType,
  insertMark: MarkType,
): PendingAiSpan[] {
  const spans: PendingAiSpan[] = [];
  const walk = (node: ProseMirrorNode, pos: number, enclosing: ProposalAttribute | null) => {
    const attr = readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]);
    const active = attr?.kind === "insert" ? attr : enclosing;
    if (node.isText) {
      if (!active || !generated.isInSet(node.marks)) return;
      const existing = insertMark.isInSet(node.marks);
      if (existing && readProposalRef(existing.attrs)?.request === active.request) return;
      spans.push({ from: pos, to: pos + node.nodeSize, ref: active });
      return;
    }
    let childPos = pos + 1;
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      walk(child, childPos, active);
      childPos += child.nodeSize;
    }
  };
  let pos = 0;
  for (let i = 0; i < doc.childCount; i++) {
    const child = doc.child(i);
    walk(child, pos, null);
    pos += child.nodeSize;
  }
  return spans;
}

function insidePendingInsert(doc: ProseMirrorNode, pos: number, request: string): boolean {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth >= 1; depth--) {
    const attr = readProposalAttribute($pos.node(depth).attrs[PROPOSAL_ATTRIBUTE]);
    if (attr?.kind === "insert" && attr.request === request) return true;
  }
  return false;
}

/**
 * Tags AI text (`GENERATED_MARK`) that moved out of a pending `insert` block into a non-pending
 * block during `transactions` with `PROPOSAL_INSERT_MARK` carrying the source block's Proposal ref.
 */
export function carryEscapedProposalText(
  transactions: readonly Transaction[],
  before: EditorState,
  after: EditorState,
  existing: Transaction | null,
): Transaction | null {
  const generated = after.schema.marks[GENERATED_MARK];
  const insertMark = after.schema.marks[PROPOSAL_INSERT_MARK];
  if (!generated || !insertMark) return existing;

  const spans = collectPendingAiSpans(before.doc, generated, insertMark);
  if (spans.length === 0) return existing;

  let tr = existing;
  let carried = false;
  for (const span of spans) {
    let from = span.from;
    let to = span.to;
    for (const each of transactions) {
      from = each.mapping.map(from, 1);
      to = each.mapping.map(to, -1);
    }
    if (from >= to) continue;
    after.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isText || !generated.isInSet(node.marks)) return true;
      const start = Math.max(pos, from);
      const end = Math.min(pos + node.nodeSize, to);
      if (start >= end) return false;
      const current = insertMark.isInSet(node.marks);
      if (current && readProposalRef(current.attrs)?.request === span.ref.request) return false;
      if (insidePendingInsert(after.doc, start, span.ref.request)) return false;
      if (!after.doc.resolve(start).parent.type.allowsMarkType(insertMark)) return false;
      tr ??= after.tr;
      tr.addMark(
        start,
        end,
        insertMark.create({
          id: span.ref.id,
          request: span.ref.request,
          target: span.ref.target ?? null,
        }),
      );
      carried = true;
      return false;
    });
  }
  if (carried && tr) tr.setMeta(PROPOSAL_CARRIED_META, true);
  return tr;
}
