/**
 * Focus and resolution-advance helpers for waiting Change Cards (#4243).
 */
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { resolveProposalsIn } from "../editWithAi";
import {
  groupChangeCardsIn,
  setSelectedCardIds,
  setShortcutTargetIds,
  shortcutProposalIdsIn,
} from "./changeCardDecorations";
import type { ChangeCardGroup } from "./changeCards";
import { useChangeCardsLayout } from "./changeCardsLayout";
import {
  type CardSnapshot,
  cardHasAnyId,
  nextCardAfterRemoved,
  resolveSteppedCard,
} from "./changeStepperState";
import { clearHovered, type PendingProposal } from "./proposalReview";

export { type CardSnapshot, nextCardAfterRemoved, resolveSteppedCard };

function visibleProposalTarget(
  editor: Editor,
  proposal: Pick<PendingProposal, "from" | "to" | "ranges">,
): {
  range: PendingProposal["ranges"][number] | Pick<PendingProposal, "from" | "to">;
  pos: number;
} {
  const { doc } = editor.state;
  const ranges = proposal.ranges.length > 0 ? proposal.ranges : [proposal];
  for (const range of ranges) {
    if ("node" in range && range.node) {
      return { range, pos: Math.max(0, Math.min(range.from, doc.content.size)) };
    }
    let found: number | null = null;
    doc.nodesBetween(range.from, range.to, (node, nodePos) => {
      if (found !== null) return false;
      if (!node.isText) return true;
      const start = Math.max(nodePos, range.from);
      const end = Math.min(nodePos + node.nodeSize, range.to);
      const probe = start < end ? start + 1 : start;
      const dom = editor.view.domAtPos(probe).node;
      const element = dom instanceof Element ? dom : dom.parentElement;
      if (element && element.getClientRects().length > 0) {
        found = start;
        return false;
      }
      return true;
    });
    if (found !== null) return { range, pos: found };
  }
  const first = ranges[0] ?? proposal;
  return { range: first, pos: Math.max(0, Math.min(first.from, doc.content.size)) };
}

/** Places the cursor in `proposal`, scrolls it into view, and optionally focuses the editor. */
export function focusProposal(
  editor: Editor,
  proposal: Pick<PendingProposal, "from" | "to" | "ranges">,
  { focusEditor = true }: { focusEditor?: boolean } = {},
): void {
  if (editor.isDestroyed) return;
  const { doc } = editor.state;
  const { range: first, pos } = visibleProposalTarget(editor, proposal);
  const node = doc.nodeAt(pos);
  const selection =
    "node" in first && first.node && node
      ? node.isAtom || !node.isTextblock
        ? NodeSelection.create(doc, pos)
        : TextSelection.near(doc.resolve(Math.min(pos + 1, doc.content.size)))
      : TextSelection.near(doc.resolve(pos));
  if (focusEditor) editor.view.focus();
  editor.view.dispatch(editor.state.tr.setSelection(selection));
  const scroller = editor.view.dom.closest<HTMLElement>(".mind-scroller");
  if (scroller) {
    const coords = editor.view.coordsAtPos(selection.from);
    const view = scroller.getBoundingClientRect();
    const targetY = view.top + view.height * 0.35;
    scroller.scrollTop += coords.top - targetY;
  }
}

/** Focuses a card restored by Undo only when Undo ran in this editor or focus is already in its pane. */
export function focusRestoredProposal(
  editor: Editor,
  card: ChangeCardGroup,
  wasUndoPopped: boolean,
  narrow: boolean,
): void {
  clearHovered(editor);
  const focusHere =
    wasUndoPopped ||
    editor.isFocused ||
    editor.view.dom.closest(".mind-tab-page")?.contains(document.activeElement) === true;
  focusProposal(editor, card, { focusEditor: focusHere });
  setShortcutTargetIds(editor, card.ids);
  if (!narrow) setSelectedCardIds(editor, card.ids);
}

export const shortcutProposalIdsAtSelection = (editor: Editor): string[] =>
  shortcutProposalIdsIn(editor.state);

const resolvedAdvanceTargets = new WeakMap<Editor, string>();

export const resolvedAdvanceTargetOf = (editor: Editor): string | null =>
  resolvedAdvanceTargets.get(editor) ?? null;

export const clearResolvedAdvanceTarget = (editor: Editor): void => {
  resolvedAdvanceTargets.delete(editor);
};

/**
 * Accepts or rejects waiting proposals and, when at least one non-theirs Change Card resolved,
 * moves focus (and wide-margin card selection) to the next waiting change after the resolved one,
 * wrapping to the first waiting change at the end. Refused accepts stay put.
 */
export function resolveCardsAndAdvance(
  editor: Editor,
  mindId: string,
  ids: readonly string[],
  outcome: "accept" | "reject",
): { resolved: boolean; nextCard: ChangeCardGroup | null } {
  if (editor.isDestroyed || ids.length === 0) return { resolved: false, nextCard: null };
  const nonTheirsCards = () => groupChangeCardsIn(editor.state).filter((card) => !card.theirs);
  const beforeCards = nonTheirsCards();
  const targeted = beforeCards.filter((card) => cardHasAnyId(card, ids));
  resolveProposalsIn(editor, mindId, ids, outcome);
  if (editor.isDestroyed) return { resolved: false, nextCard: null };
  if (targeted.length === 0) return { resolved: false, nextCard: null };

  const afterCards = nonTheirsCards();
  const anyRemoved = targeted.some(
    (card) => !afterCards.some((after) => cardHasAnyId(after, card.ids)),
  );
  if (!anyRemoved) return { resolved: false, nextCard: null };

  const nextCard = nextCardAfterRemoved(beforeCards, afterCards);
  const beside = useChangeCardsLayout.getState().byMind[mindId]?.beside ?? false;
  if (nextCard) {
    resolvedAdvanceTargets.set(editor, nextCard.id);
    clearHovered(editor);
    focusProposal(editor, nextCard);
    setShortcutTargetIds(editor, nextCard.ids);
    if (beside) setSelectedCardIds(editor, nextCard.ids);
    return { resolved: true, nextCard };
  }
  resolvedAdvanceTargets.delete(editor);
  setShortcutTargetIds(editor, []);
  if (beside) setSelectedCardIds(editor, []);
  editor.commands.focus();
  return { resolved: true, nextCard: null };
}
