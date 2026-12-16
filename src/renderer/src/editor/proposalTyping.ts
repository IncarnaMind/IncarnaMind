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
import type { EditorView } from "@tiptap/pm/view";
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

interface TextRange {
  from: number;
  to: number;
}

/** The User's own non-composition edit, not a Mind sync update or our carry step. */
export const isLocalEdit = (tr: Transaction): boolean =>
  tr.docChanged &&
  !tr.getMeta(ySyncPluginKey)?.isChangeOrigin &&
  !tr.getMeta(PROPOSAL_CARRIED_META) &&
  tr.getMeta("composition") === undefined;

function txInsertedRanges(tr: Transaction): TextRange[] {
  const local: TextRange[] = [];
  tr.mapping.maps.forEach((map, stepIndex) => {
    const afterStep = tr.mapping.slice(stepIndex + 1);
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      if (newEnd <= newStart) return;
      const from = afterStep.map(newStart, 1);
      const to = afterStep.map(newEnd, -1);
      if (from < to) local.push({ from, to });
    });
  });
  return local;
}

/** Ranges inserted by local transactions, mapped cleanly into the final state after `transactions`. */
export function insertedRanges(transactions: readonly Transaction[]): TextRange[] {
  const ranges: TextRange[] = [];
  transactions.forEach((tr, txIndex) => {
    if (!isLocalEdit(tr)) return;
    const local = txInsertedRanges(tr);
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

function mergeRanges(ranges: readonly TextRange[]): TextRange[] {
  const valid = ranges.filter((r) => r.from < r.to).sort((a, b) => a.from - b.from);
  const merged: TextRange[] = [];
  for (const range of valid) {
    const last = merged.at(-1);
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else merged.push({ from: range.from, to: range.to });
  }
  return merged;
}

function proposalMarkTypes(state: EditorState): MarkType[] {
  return [
    state.schema.marks[PROPOSAL_INSERT_MARK],
    state.schema.marks[PROPOSAL_DELETE_MARK],
  ].filter((type): type is MarkType => type !== undefined);
}

const holdsAny = (marks: readonly ProseMirrorMark[] | null, types: readonly MarkType[]): boolean =>
  !!marks && types.some((type) => !!type.isInSet(marks));

function hasProposalMark(doc: ProseMirrorNode, types: readonly MarkType[]): boolean {
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    if (node.isText && holdsAny(node.marks, types)) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

interface ComposedState {
  id: unknown;
  ranges: readonly TextRange[];
}

const EMPTY_COMPOSED: ComposedState = { id: null, ranges: [] };
const ownProposalMarksKey = new PluginKey<ComposedState>("ownProposalMarks");
const handledCompositionId = new WeakMap<EditorView, unknown>();

function stripComposedProposalMarks(view: EditorView): void {
  if (view.isDestroyed || view.composing) return;
  const composed = ownProposalMarksKey.getState(view.state);
  if (!composed || composed.ranges.length === 0) return;
  if (composed.id !== null && handledCompositionId.get(view) === composed.id) return;
  handledCompositionId.set(view, composed.id);
  const types = proposalMarkTypes(view.state);
  const generated = view.state.schema.marks[GENERATED_MARK];
  const marksToStrip = generated ? [...types, generated] : types;
  if (marksToStrip.length === 0) return;
  let tr: Transaction | null = null;
  for (const { from, to } of composed.ranges) {
    const boundedFrom = Math.max(0, Math.min(from, view.state.doc.content.size));
    const boundedTo = Math.max(boundedFrom, Math.min(to, view.state.doc.content.size));
    if (boundedFrom >= boundedTo) continue;
    for (const type of marksToStrip) {
      if (!view.state.doc.rangeHasMark(boundedFrom, boundedTo, type)) continue;
      tr ??= view.state.tr;
      tr.removeMark(boundedFrom, boundedTo, type);
    }
  }
  if (tr) {
    tr.setMeta(ownProposalMarksKey, { clear: true });
    view.dispatch(tr);
  }
}

/** Keeps Proposal marks off User typing, pastes, and IME compositions (deferred until compositionend). */
export function ownProposalMarksPlugin(): Plugin {
  return new Plugin({
    key: ownProposalMarksKey,
    state: {
      init: (): ComposedState => EMPTY_COMPOSED,
      apply(tr, prev): ComposedState {
        if (tr.getMeta(ownProposalMarksKey)?.clear) return EMPTY_COMPOSED;
        if (!tr.docChanged) return prev;
        const compId: unknown = tr.getMeta("composition");
        const mapped =
          compId !== undefined && compId !== prev.id
            ? []
            : prev.ranges
                .map((r) => ({ from: tr.mapping.map(r.from, 1), to: tr.mapping.map(r.to, -1) }))
                .filter((r) => r.from < r.to);
        if (compId === undefined) {
          return mapped.length === 0 ? EMPTY_COMPOSED : { id: prev.id, ranges: mapped };
        }
        return { id: compId, ranges: mergeRanges([...mapped, ...txInsertedRanges(tr)]) };
      },
    },
    appendTransaction(transactions, before, state) {
      const ranges = insertedRanges(transactions);
      if (ranges.length === 0) return null;
      const types = proposalMarkTypes(state);
      if (types.length === 0) return null;
      const marked = ranges.filter(({ from, to }) =>
        types.some((type) => state.doc.rangeHasMark(from, to, type)),
      );
      if (marked.length === 0 || !hasProposalMark(before.doc, types)) return null;
      let tr: Transaction | null = null;
      for (const { from, to } of marked) {
        for (const type of types) {
          if (!state.doc.rangeHasMark(from, to, type)) continue;
          tr ??= state.tr;
          tr.removeMark(from, to, type);
        }
      }
      return tr?.docChanged ? tr : null;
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
            view.dispatch(
              view.state.tr
                .setSelection(selection)
                .deleteSelection()
                .setMeta(ownProposalMarksKey, { clear: true }),
            );
          }
          return false;
        },
        compositionend(view) {
          // Run after ProseMirror's compositionend microtask flushes the committed text (#4392).
          Promise.resolve().then(() =>
            Promise.resolve().then(() => stripComposedProposalMarks(view)),
          );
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
