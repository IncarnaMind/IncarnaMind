import type { Editor } from "@tiptap/core";
import type { AppliedChangeRecord } from "../../../shared/appliedChangeRecord";
import { groupChangeCardsIn } from "./changeCardDecorations";
import type { ChangeCardGroup, OccupiedBand, VerticalSlot } from "./changeCards";
import { type PendingProposal, pendingIn } from "./proposalReview";
import { rangeBox } from "./rangeBox";
import { observeEditorLayout } from "./tableResizeDom";
import { blockAt } from "./writingPlace";

export function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((each, at) => each === b[at]);
}

function sameCardContent(a: ChangeCardGroup, b: ChangeCardGroup): boolean {
  return (
    a.id === b.id &&
    a.request === b.request &&
    a.block === b.block &&
    a.removed === b.removed &&
    a.added === b.added &&
    a.droppedCitations === b.droppedCitations &&
    a.outOfDate === b.outOfDate &&
    a.theirs === b.theirs &&
    sameStringList(a.ids, b.ids) &&
    a.citations.length === b.citations.length &&
    a.citations.every(
      (each, at) =>
        each.documentId === b.citations[at]?.documentId && each.quote === b.citations[at]?.quote,
    )
  );
}

/** True when two card lists describe the same cards regardless of document offset shifts from typing. */
export function sameCardGroupList(
  a: readonly ChangeCardGroup[],
  b: readonly ChangeCardGroup[],
): boolean {
  if (a.length !== b.length) return false;
  for (let at = 0; at < a.length; at += 1) {
    const left = a[at];
    const right = b[at];
    if (!left || !right || !sameCardContent(left, right)) return false;
  }
  return true;
}

/** Resolves `card` at its live document positions, even when React skipped re-rendering an offset shift. */
export function liveCardOf(editor: Editor, card: ChangeCardGroup): ChangeCardGroup {
  if (editor.isDestroyed) return card;
  return (
    groupChangeCardsIn(editor.state, pendingIn(editor.state)).find((each) => each.id === card.id) ??
    card
  );
}

/** Reads non-Word waiting proposals and cards at live positions when the foot bar actually renders. */
export function liveFootCards(
  editor: Editor,
  fallback: { waiting: PendingProposal[]; cards: ChangeCardGroup[] },
): { waiting: PendingProposal[]; cards: ChangeCardGroup[] } {
  if (editor.isDestroyed) return fallback;
  const all = pendingIn(editor.state);
  return {
    waiting: all.filter((each) => !each.theirs),
    cards: groupChangeCardsIn(editor.state, all).filter((card) => !card.theirs),
  };
}

export function setMarginCardsHeight(frame: HTMLElement, heightPx: number): void {
  const next = heightPx > 0 ? `${Math.ceil(heightPx)}px` : "";
  if (frame.style.getPropertyValue("--change-cards-height") === next) return;
  if (next) frame.style.setProperty("--change-cards-height", next);
  else frame.style.removeProperty("--change-cards-height");
}

export interface FootBarSnapshot<W extends { id: string } = { id: string }> {
  waiting: W[];
  cards: ChangeCardGroup[];
  activeId: string | null;
  agents: string[];
  stale: boolean;
  hasAppliedLine: boolean;
}

export function sameFootBarSnapshot<W extends { id: string }>(
  a: FootBarSnapshot<W>,
  b: FootBarSnapshot<W> | null,
): boolean {
  return (
    b !== null &&
    a.activeId === b.activeId &&
    a.stale === b.stale &&
    a.hasAppliedLine === b.hasAppliedLine &&
    sameStringList(a.agents, b.agents) &&
    sameStringList(
      a.waiting.map((each) => each.id),
      b.waiting.map((each) => each.id),
    ) &&
    sameCardGroupList(a.cards, b.cards)
  );
}

export function anchorTopOf(editor: Editor, frameTop: number, pos: number, end = pos): number {
  // A rewritten paragraph hides its struck words, so the change starts where its first line shows.
  const shown = end > pos ? rangeBox(editor, pos, end) : null;
  if (shown) return Math.max(0, shown.top - frameTop);
  try {
    const safe = Math.max(0, Math.min(pos, editor.state.doc.content.size));
    const coords = editor.view.coordsAtPos(safe);
    return Math.max(0, coords.top - frameTop);
  } catch {
    return 0;
  }
}

export function commentBandsIn(frame: Element, frameTop: number): OccupiedBand[] {
  const bands: OccupiedBand[] = [];
  for (const el of frame.querySelectorAll<HTMLElement>("[data-comment-card]")) {
    const rect = el.getBoundingClientRect();
    if (rect.height < 1) continue;
    bands.push({ top: rect.top - frameTop, bottom: rect.bottom - frameTop });
  }
  return bands;
}

/** True when a DOM mutation adds, removes, or moves a margin comment card in the same frame. */
export function touchesCommentCards(records: readonly MutationRecord[]): boolean {
  const isCommentNode = (node: Node) =>
    node instanceof Element &&
    (node.matches('[data-comment-card], [data-testid="comment-layer"]') ||
      node.querySelector("[data-comment-card]") !== null);
  for (const record of records) {
    if (
      record.target instanceof Element &&
      record.target.closest('[data-comment-card], [data-testid="comment-layer"]')
    ) {
      return true;
    }
    for (const node of [...record.addedNodes, ...record.removedNodes]) {
      if (isCommentNode(node)) return true;
    }
  }
  return false;
}

export function readChangeCardSlots(
  layer: HTMLElement,
  editor: Editor,
  frameTop: number,
  cards: readonly ChangeCardGroup[],
  applied: AppliedChangeRecord | null,
): VerticalSlot[] {
  const cardsById = new Map(cards.map((card) => [card.id, card]));
  const slots: VerticalSlot[] = [];
  for (const wrapper of layer.querySelectorAll<HTMLElement>("[data-change-card-slot]")) {
    const id = wrapper.dataset.changeCardSlot;
    if (!id) continue;
    const card = cardsById.get(id);
    let anchor = Number(wrapper.dataset.anchorTop ?? "0");
    if (card) {
      anchor = anchorTopOf(editor, frameTop, card.from, card.end);
    } else if (applied && id === `applied:${applied.id}`) {
      const firstId = applied.blockIds[0];
      const found = firstId ? blockAt(editor.state.doc, firstId) : null;
      anchor = anchorTopOf(editor, frameTop, found ? found.pos + 1 : 1);
    }
    slots.push({ id, anchorTop: anchor, height: wrapper.getBoundingClientRect().height });
  }
  return slots;
}

/**
 * Watches the editor frame, change-card slots, comment-layer DOM mutations, and editor layout
 * changes so margin change cards stay clear of comment cards after sidebar toggles or reflows.
 */
export function observeChangeCardsMargin(
  layer: HTMLElement | null,
  frameEl: HTMLElement | null,
  editor: Editor,
  onMeasure: () => void,
): () => void {
  let rafId = 0;
  const later = () => {
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(onMeasure);
  };
  onMeasure();
  later();
  const observer = new ResizeObserver(later);
  if (frameEl) observer.observe(frameEl);
  for (const el of layer?.querySelectorAll("[data-change-card-slot]") ?? []) {
    observer.observe(el);
  }
  let mutations: MutationObserver | null = null;
  if (frameEl && typeof MutationObserver !== "undefined") {
    mutations = new MutationObserver((records) => {
      if (touchesCommentCards(records)) later();
    });
    mutations.observe(frameEl, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["style"],
    });
  }
  const stopLayout = observeEditorLayout(editor, later);
  return () => {
    cancelAnimationFrame(rafId);
    observer.disconnect();
    mutations?.disconnect();
    stopLayout();
  };
}
