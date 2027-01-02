/**
 * Prevents User typing or IME composition over/beside a waiting Proposal from inheriting the
 * visual styling used to draw the waiting change (`underline` from `<ins class="proposal-insert">`,
 * `strike` from `<del class="proposal-delete">`, or `textColor` from proposal ink), while keeping
 * any `underline`, `strike`, or `textColor` mark the User's own text actually carries.
 */
import type { MarkType, Mark as ProseMirrorMark, Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  type Selection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { RemoveMarkStep, ReplaceStep } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import {
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  TEXT_COLOR_MARK,
} from "../../../core/api";
import { readProposalAttribute } from "../../../shared/proposals";
import { isMarkupOnlyStep } from "./demoteWordTableProposal";

const GUARDED_LOOKS: readonly string[] = ["underline", "strike", TEXT_COLOR_MARK];

interface TextSpan {
  from: number;
  to: number;
}

interface PendingComposition {
  readonly disallowed: readonly string[];
  ranges: TextSpan[];
}

function isProposalNode(node: ProseMirrorNode): boolean {
  return readProposalAttribute(node.attrs[PROPOSAL_ATTRIBUTE]) !== null;
}

function hasProposalInlineMark(marks: readonly ProseMirrorMark[] | null | undefined): boolean {
  return !!marks?.some(
    (m) => m.type.name === PROPOSAL_INSERT_MARK || m.type.name === PROPOSAL_DELETE_MARK,
  );
}

/** Whether `selection` starts in, ends in, or crosses any waiting Proposal mark or Block. */
function selectionTouchesProposal(state: EditorState, selection: Selection): boolean {
  const { $from, $to, from, to, empty } = selection;
  for (let d = $from.depth; d >= 1; d--) {
    if (isProposalNode($from.node(d))) return true;
  }
  for (let d = $to.depth; d >= 1; d--) {
    if (isProposalNode($to.node(d))) return true;
  }
  if (
    hasProposalInlineMark(state.storedMarks) ||
    hasProposalInlineMark($from.marks()) ||
    hasProposalInlineMark($to.marks()) ||
    hasProposalInlineMark($from.nodeAfter?.marks) ||
    hasProposalInlineMark($from.nodeBefore?.marks)
  ) {
    return true;
  }
  if (empty) return false;
  let found = false;
  state.doc.nodesBetween(from, to, (node) => {
    if (found) return false;
    if (isProposalNode(node) || (node.isInline && hasProposalInlineMark(node.marks))) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

/** Marks among `GUARDED_LOOKS` that the User's own text actually carries at `selection`. */
function realLooksAt(state: EditorState, selection: Selection): Set<string> {
  const allowed = new Set<string>();
  const collect = (marks: readonly ProseMirrorMark[] | null | undefined) => {
    if (!marks) return;
    for (const mark of marks) {
      if (GUARDED_LOOKS.includes(mark.type.name)) allowed.add(mark.type.name);
    }
  };
  if (state.storedMarks) {
    collect(state.storedMarks);
    return allowed;
  }
  if (selection.empty) {
    collect(selection.$from.marks());
    return allowed;
  }
  // For a non-empty selection, inherit from the first text node in the selected range (matching
  // standard editor mark inheritance at the selection start, e.g. Select All starting on line 1).
  let checkedFirstText = false;
  state.doc.nodesBetween(selection.from, selection.to, (node) => {
    if (checkedFirstText) return false;
    if (node.isText) {
      collect(node.marks);
      checkedFirstText = true;
      return false;
    }
    return true;
  });
  if (!checkedFirstText) collect(selection.$from.marks());
  return allowed;
}

function liveSelectionOf(view: EditorView): Selection {
  const selected = view.dom.ownerDocument.getSelection?.();
  if (!selected?.anchorNode || !selected.focusNode) return view.state.selection;
  if (!view.dom.contains(selected.anchorNode) || !view.dom.contains(selected.focusNode)) {
    return view.state.selection;
  }
  try {
    return TextSelection.create(
      view.state.doc,
      view.posAtDOM(selected.anchorNode, selected.anchorOffset),
      view.posAtDOM(selected.focusNode, selected.focusOffset),
    );
  } catch {
    return view.state.selection;
  }
}

/**
 * Returns inserted text spans from `transactions`. When `typedSelection` is given (non-composition
 * edits), every doc-changing step must be a plain inline `ReplaceStep` bounded by that selection
 * and inserting only text nodes; commands, Replace all, Tidy, moves, renumbering, paste/drop, and
 * Undo/Redo return an empty list so User formatting elsewhere is left alone.
 */
function insertedSpans(
  transactions: readonly Transaction[],
  typedSelection?: Selection,
): TextSpan[] {
  const ranges: TextSpan[] = [];
  let selFrom = typedSelection?.from ?? 0;
  let selTo = typedSelection?.to ?? 0;
  for (let txIndex = 0; txIndex < transactions.length; txIndex++) {
    const tr = transactions[txIndex];
    if (!tr) continue;
    if (tr.getMeta(ySyncPluginKey)?.isChangeOrigin) return typedSelection ? [] : ranges;
    if (
      typedSelection &&
      (tr.getMeta(yUndoPluginKey) !== undefined ||
        tr.getMeta("paste") ||
        tr.getMeta("uiEvent") === "paste" ||
        tr.getMeta("uiEvent") === "drop")
    ) {
      return [];
    }
    if (!tr.docChanged) continue;
    const local: TextSpan[] = [];
    for (let stepIndex = 0; stepIndex < tr.steps.length; stepIndex++) {
      const step = tr.steps[stepIndex];
      const map = tr.mapping.maps[stepIndex];
      if (!step || !map) continue;
      if (isMarkupOnlyStep(step) || step instanceof RemoveMarkStep) {
        if (typedSelection) {
          selFrom = map.map(selFrom, -1);
          selTo = map.map(selTo, 1);
        }
        continue;
      }
      if (typedSelection) {
        if (
          !(step instanceof ReplaceStep) ||
          step.from < selFrom ||
          step.to > selTo ||
          step.slice.openStart !== 0 ||
          step.slice.openEnd !== 0 ||
          step.slice.content.childCount === 0
        ) {
          return [];
        }
        let allText = true;
        step.slice.content.forEach((child) => {
          if (!child.isText) allText = false;
        });
        if (!allText) return [];
      }
      const afterStep = tr.mapping.slice(stepIndex + 1);
      map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
        if (newEnd <= newStart) return;
        const from = afterStep.map(newStart, 1);
        const to = afterStep.map(newEnd, -1);
        if (from < to) local.push({ from, to });
      });
      if (typedSelection) {
        selFrom = map.map(selFrom, -1);
        selTo = map.map(selTo, 1);
      }
    }
    for (const later of transactions.slice(txIndex + 1)) {
      for (const range of local) {
        range.from = later.mapping.map(range.from, 1);
        range.to = later.mapping.map(range.to, -1);
      }
    }
    for (const range of local) {
      if (range.from < range.to) ranges.push(range);
    }
  }
  return ranges;
}

function stripDisallowed(
  state: EditorState,
  ranges: readonly TextSpan[],
  disallowedNames: readonly string[],
  includeProposalMarks: boolean,
): Transaction | null {
  const markNames = includeProposalMarks
    ? [...disallowedNames, PROPOSAL_INSERT_MARK, PROPOSAL_DELETE_MARK]
    : disallowedNames;
  const types = markNames
    .map((name) => state.schema.marks[name])
    .filter((type): type is MarkType => type !== undefined);
  if (types.length === 0) return null;

  let tr: Transaction | null = null;
  for (const { from, to } of ranges) {
    const clampedFrom = Math.max(0, Math.min(from, state.doc.content.size));
    const clampedTo = Math.max(clampedFrom, Math.min(to, state.doc.content.size));
    if (clampedFrom >= clampedTo) continue;
    for (const type of types) {
      if (state.doc.rangeHasMark(clampedFrom, clampedTo, type)) {
        tr = (tr ?? state.tr).removeMark(clampedFrom, clampedTo, type);
      }
    }
  }
  const activeMarks =
    tr?.storedMarks ??
    state.storedMarks ??
    (state.selection.empty ? state.selection.$from.marks() : null);
  if (activeMarks && types.some((type) => !!type.isInSet(activeMarks))) {
    const cleaned = activeMarks.filter((mark) => !types.includes(mark.type));
    tr = (tr ?? state.tr).setStoredMarks(cleaned);
  }
  return tr && (tr.docChanged || tr.storedMarksSet) ? tr : null;
}

export const proposalTypingLookKey = new PluginKey("proposalTypingLook");

/**
 * Strips waiting-change styling (`underline`, `strike`, `textColor`) that Chromium copies onto
 * User-typed or IME-composed text when editing over or beside a waiting Proposal.
 */
export function proposalTypingLookPlugin(): Plugin {
  const pendingByView = new WeakMap<EditorView, PendingComposition>();
  let currentView: EditorView | null = null;

  const flushEndedComposition = (view: EditorView) => {
    if (view.isDestroyed || view.composing) return;
    const pending = pendingByView.get(view);
    if (!pending) return;
    pendingByView.delete(view);
    if (pending.ranges.length === 0) return;
    const tr = stripDisallowed(view.state, pending.ranges, pending.disallowed, true);
    if (tr) view.dispatch(tr);
  };

  return new Plugin({
    key: proposalTypingLookKey,
    view(editorView) {
      currentView = editorView;
      return {
        destroy() {
          pendingByView.delete(editorView);
          if (currentView === editorView) currentView = null;
        },
      };
    },
    appendTransaction(transactions, before, state) {
      const view = currentView;
      const pending = view ? pendingByView.get(view) : undefined;
      const hasComposition = transactions.some((tr) => tr.getMeta("composition") !== undefined);

      if (pending) {
        // Keep tracked composition spans mapped forward through every transaction.
        for (const tr of transactions) {
          for (const span of pending.ranges) {
            span.from = tr.mapping.map(span.from, 1);
            span.to = tr.mapping.map(span.to, -1);
          }
        }
        pending.ranges = pending.ranges.filter((span) => span.from < span.to);
        if (hasComposition) {
          pending.ranges.push(...insertedSpans(transactions));
        }
        if (view && !view.composing && hasComposition) {
          pendingByView.delete(view);
          return stripDisallowed(state, pending.ranges, pending.disallowed, true);
        }
        return null;
      }

      // Non-composition local typing directly inside the selection (commands are left alone).
      if (hasComposition) return null;
      if (!selectionTouchesProposal(before, before.selection)) return null;

      const allowed = realLooksAt(before, before.selection);
      const disallowed = GUARDED_LOOKS.filter((name) => !allowed.has(name));
      if (disallowed.length === 0) return null;
      const ranges = insertedSpans(transactions, before.selection);
      if (ranges.length === 0) return null;
      return stripDisallowed(state, ranges, disallowed, false);
    },
    props: {
      handleDOMEvents: {
        compositionstart(view) {
          currentView = view;
          if (view.composing) return false;
          const sel = liveSelectionOf(view);
          if (!selectionTouchesProposal(view.state, sel)) {
            pendingByView.delete(view);
            return false;
          }
          const allowed = realLooksAt(view.state, sel);
          const disallowed = GUARDED_LOOKS.filter((name) => !allowed.has(name));
          pendingByView.set(view, { disallowed, ranges: [] });
          return false;
        },
        compositionend(view) {
          currentView = view;
          if (pendingByView.has(view)) {
            Promise.resolve().then(() => flushEndedComposition(view));
          }
          return false;
        },
      },
    },
  });
}
