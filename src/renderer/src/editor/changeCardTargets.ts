import type { EditorState } from "@tiptap/pm/state";
import { groupChangeCards } from "./changeCards";
import { type PendingProposal, proposalsAt } from "./proposalReview";

export const EMPTY_CARD_IDS: ReadonlySet<string> = new Set();
export const EMPTY_LOCKED_CARDS: readonly ReadonlySet<string>[] = [];

export function sameIdSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

export function sameCardLockList(
  a: readonly ReadonlySet<string>[],
  b: readonly ReadonlySet<string>[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((set, index) => sameIdSet(set, b[index] ?? EMPTY_CARD_IDS));
}

function liveIdsOf(
  proposals: readonly PendingProposal[],
  preferred: ReadonlySet<string>,
): ReadonlySet<string> | null {
  if (preferred.size === 0) return null;
  for (const proposal of proposals) {
    if (preferred.has(proposal.id)) return preferred;
  }
  return null;
}

function cardIdsForProposal(
  state: EditorState,
  proposals: readonly PendingProposal[],
  proposalId: string,
  lockedCards: readonly ReadonlySet<string>[],
): ReadonlySet<string> {
  const card = groupChangeCards(state.doc, proposals, lockedCards).find((each) =>
    each.ids.includes(proposalId),
  );
  return new Set(card ? card.ids : [proposalId]);
}

export function allLockedCardsOf(
  activeLocked: ReadonlySet<string>,
  frozenCards: readonly ReadonlySet<string>[],
): readonly ReadonlySet<string>[] {
  if (activeLocked.size === 0) return frozenCards;
  if (frozenCards.some((each) => sameIdSet(each, activeLocked))) return frozenCards;
  return [activeLocked, ...frozenCards];
}

/**
 * Resolves the card currently under review (`activeLocked`) and any cards whose extent was
 * previously split from a newly arriving same-request neighbor (`frozenCards`, #4263).
 */
export function resolveCardLocks(
  state: EditorState,
  proposals: readonly PendingProposal[],
  prevActive: ReadonlySet<string>,
  prevFrozen: readonly ReadonlySet<string>[],
  selectedIds: ReadonlySet<string>,
  steppedIds: ReadonlySet<string>,
  shortcutTargetIds: ReadonlySet<string>,
  hoveredId: string | null,
): { activeLocked: ReadonlySet<string>; frozenCards: readonly ReadonlySet<string>[] } {
  if (proposals.length === 0) {
    return { activeLocked: EMPTY_CARD_IDS, frozenCards: EMPTY_LOCKED_CARDS };
  }
  const live = new Set(proposals.map((each) => each.id));
  const prune = (set: ReadonlySet<string>): ReadonlySet<string> | null => {
    const kept = [...set].filter((id) => live.has(id));
    if (kept.length === 0) return null;
    return kept.length === set.size ? set : new Set(kept);
  };
  const livePrevActive = prune(prevActive) ?? EMPTY_CARD_IDS;
  const prunedFrozen = prevFrozen
    .map(prune)
    .filter((each): each is ReadonlySet<string> => each !== null);
  const priorLocks = allLockedCardsOf(livePrevActive, prunedFrozen);
  const cards = groupChangeCards(state.doc, proposals, priorLocks);

  // If `livePrevActive` prevented a newly arrived same-request proposal from merging into it,
  // keep it in `frozenCards` so the two cards never silently glue back together later.
  let frozenCards: readonly ReadonlySet<string>[] = prunedFrozen;
  if (livePrevActive.size > 0 && !prunedFrozen.some((each) => sameIdSet(each, livePrevActive))) {
    const unlocked = groupChangeCards(state.doc, proposals, prunedFrozen);
    const mergedCard = unlocked.find((card) => card.ids.some((id) => livePrevActive.has(id)));
    if (mergedCard?.ids.some((id) => !livePrevActive.has(id))) {
      frozenCards = [...prunedFrozen, livePrevActive];
    }
  }

  const bySet = (ids: ReadonlySet<string>) =>
    ids.size > 0 ? cards.find((card) => card.ids.some((id) => ids.has(id))) : undefined;
  const hoveredCard = hoveredId ? cards.find((card) => card.ids.includes(hoveredId)) : undefined;
  const atSel = state.selection.empty ? proposalsAt(proposals, state.selection) : [];
  const caretProposal = atSel.find((each) => livePrevActive.has(each.id)) ?? atSel[0];
  const caretCard = caretProposal
    ? cards.find((card) => card.ids.includes(caretProposal.id))
    : undefined;
  const active =
    bySet(selectedIds) ?? bySet(steppedIds) ?? bySet(shortcutTargetIds) ?? hoveredCard ?? caretCard;
  const activeLocked = active
    ? sameIdSet(new Set(active.ids), prevActive)
      ? prevActive
      : new Set(active.ids)
    : EMPTY_CARD_IDS;
  return {
    activeLocked,
    frozenCards: sameCardLockList(frozenCards, prevFrozen) ? prevFrozen : frozenCards,
  };
}

/**
 * Single source of truth for `.proposal-current` (#4243, #4263): for a non-empty selection
 * touching changes, every change the shortcut will resolve is drawn current; otherwise at most one
 * Change Card is drawn as current, matching what a boundary shortcut resolves and what the margin
 * opens.
 */
export function resolveCurrentHighlightIds(
  state: EditorState,
  proposals: readonly PendingProposal[],
  selectedIds: ReadonlySet<string>,
  steppedIds: ReadonlySet<string>,
  shortcutTargetIds: ReadonlySet<string>,
  activeLocked: ReadonlySet<string>,
  lockedCards: readonly ReadonlySet<string>[],
): ReadonlySet<string> {
  if (proposals.length === 0) return EMPTY_CARD_IDS;
  const atSel = proposalsAt(proposals, state.selection);
  if (!state.selection.empty && atSel.length > 0) {
    return new Set(atSel.map((each) => each.id));
  }
  const explicit = liveIdsOf(proposals, selectedIds) ?? liveIdsOf(proposals, steppedIds);
  if (explicit) return explicit;
  if (atSel.length === 0) return EMPTY_CARD_IDS;
  for (const preferred of [shortcutTargetIds, activeLocked]) {
    if (preferred.size === 0) continue;
    const targeted = atSel.find((each) => preferred.has(each.id));
    if (targeted) return cardIdsForProposal(state, proposals, targeted.id, lockedCards);
  }
  const first = atSel[0];
  return first ? cardIdsForProposal(state, proposals, first.id, lockedCards) : EMPTY_CARD_IDS;
}
