/**
 * ProseMirror typing and move guards for pending Proposals (#4392):
 * - Strips Proposal marks from User typing and pastes, and starts IME compositions outside them,
 *   so User characters never inherit `PROPOSAL_INSERT_MARK` or `PROPOSAL_DELETE_MARK`.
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
import {
  applyComposeState,
  type ComposeState,
  compositionInsertedRanges,
  demoteWordTableProposals,
  isMarkupOnlyStep,
} from "./demoteWordTableProposal";

/** Marks a follow-up transaction that carried `PROPOSAL_INSERT_MARK` onto moved AI text. */
export const PROPOSAL_CARRIED_META = "proposalCarried";

interface TextRange {
  from: number;
  to: number;
  pureInsert?: boolean;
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
    if (isMarkupOnlyStep(tr.steps[stepIndex])) return;
    const afterStep = tr.mapping.slice(stepIndex + 1);
    map.forEach((oldStart, oldEnd, newStart, newEnd) => {
      if (newEnd <= newStart) return;
      const from = afterStep.map(newStart, 1);
      const to = afterStep.map(newEnd, -1);
      if (from < to) local.push({ from, to, pureInsert: oldEnd === oldStart });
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

/**
 * Sets the marks a composition starting at a caret among a change's words takes, without the
 * change's marks. ProseMirror's own compositionstart handler, which runs after this one, then
 * opens the composition in a text node of its own with these marks, so the composed words are
 * never the change's: a Reject of a Word file's change, which takes every word it marks, keeps
 * them (#4392).
 */
function composeOutsideChanges(view: EditorView): void {
  const { state } = view;
  const caret = caretOnPage(view) ?? state.selection;
  if (!(caret instanceof TextSelection) || !caret.empty) return;
  const moved = !caret.eq(state.selection);
  const marks = (!moved && state.storedMarks) || caret.$from.marks();
  const types = proposalMarkTypes(state);
  if (!holdsAny(marks, types)) return;
  const tr = moved ? state.tr.setSelection(caret) : state.tr;
  view.dispatch(tr.setStoredMarks(marks.filter((mark) => !types.includes(mark.type))));
}

/** The page's caret: ProseMirror's selection may not have caught up with the last key yet. */
function caretOnPage(view: EditorView): TextSelection | null {
  const selected = view.dom.ownerDocument.getSelection();
  const { focusNode } = selected ?? {};
  if (!selected?.isCollapsed || !focusNode || !view.dom.contains(focusNode)) return null;
  return TextSelection.create(view.state.doc, view.posAtDOM(focusNode, selected.focusOffset));
}

function removedMarkedCounts(
  transactions: readonly Transaction[],
  types: readonly MarkType[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const tr of transactions) {
    if (!isLocalEdit(tr)) continue;
    for (let i = 0; i < tr.steps.length; i++) {
      const step = tr.steps[i];
      const beforeDoc = tr.docs[i];
      if (!step || !beforeDoc) continue;
      step.getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
        // Only pure deletions count as move sources; in-place replacements must never keep marks.
        if (oldEnd <= oldStart || newEnd !== newStart) return;
        beforeDoc.nodesBetween(oldStart, oldEnd, (node, pos) => {
          if (!node.isText || !node.text) return true;
          const a = Math.max(pos, oldStart);
          const b = Math.min(pos + node.nodeSize, oldEnd);
          if (b <= a) return false;
          const slice = node.text.slice(a - pos, b - pos);
          for (const mark of node.marks) {
            if (!types.includes(mark.type)) continue;
            const key = `${mark.type.name}\0${readProposalRef(mark.attrs)?.id ?? ""}\0${slice}`;
            counts.set(key, (counts.get(key) ?? 0) + 1);
          }
          return false;
        });
      });
    }
  }
  return counts;
}

const ownMarksKey = new PluginKey<ComposeState>("ownProposalMarks");

/** Keeps Proposal marks off what the User types, pastes or composes, while preserving moved Proposals. */
export function ownProposalMarksPlugin(): Plugin {
  return new Plugin({
    key: ownMarksKey,
    state: {
      init: (): ComposeState => ({ composing: false, ranges: [] }),
      apply: (tr, prev) =>
        applyComposeState(tr, prev, tr.getMeta(ownMarksKey), PROPOSAL_CARRIED_META),
    },
    appendTransaction(transactions, before, state) {
      const types = proposalMarkTypes(state);
      if (types.length === 0) return null;
      const local = transactions.some(isLocalEdit);
      const ranges = local ? insertedRanges(transactions) : [];
      const pluginState = ownMarksKey.getState(state);
      const compRanges = !pluginState?.composing
        ? compositionInsertedRanges(transactions, PROPOSAL_CARRIED_META)
        : [];
      if (ranges.length === 0 && compRanges.length === 0) return null;
      const marked = ranges.filter(({ from, to }) =>
        types.some((type) => state.doc.rangeHasMark(from, to, type)),
      );
      let tr: Transaction | null = null;
      if (marked.length > 0 && hasProposalMark(before.doc, types)) {
        const removed = removedMarkedCounts(transactions, types);
        const strip = state.tr;
        let changed = false;
        for (const { from, to, pureInsert } of marked) {
          state.doc.nodesBetween(from, to, (node, pos) => {
            if (!node.isInline) return true;
            const a = Math.max(pos, from);
            const b = Math.min(pos + node.nodeSize, to);
            if (b <= a) return false;
            const slice = node.isText ? (node.text ?? "").slice(a - pos, b - pos) : null;
            for (const mark of node.marks) {
              if (!types.includes(mark.type)) continue;
              if (pureInsert && slice !== null) {
                const key = `${mark.type.name}\0${readProposalRef(mark.attrs)?.id ?? ""}\0${slice}`;
                const left = removed.get(key) ?? 0;
                if (left > 0) {
                  removed.set(key, left - 1);
                  continue;
                }
              }
              strip.removeMark(a, b, mark.type);
              changed = true;
            }
            return false;
          });
        }
        if (changed) tr = strip;
      }
      tr = demoteWordTableProposals(state, [...ranges, ...compRanges], tr);
      return tr?.docChanged ? tr : null;
    },
    props: {
      handleDOMEvents: {
        compositionstart(view) {
          if (!view.composing) composeOutsideChanges(view);
          view.dispatch(view.state.tr.setMeta(ownMarksKey, { composing: true }));
          return false;
        },
        compositionend(view) {
          const buffered = ownMarksKey.getState(view.state)?.ranges ?? [];
          const tr = demoteWordTableProposals(view.state, buffered, null) ?? view.state.tr;
          view.dispatch(tr.setMeta(ownMarksKey, { composing: false }));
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
