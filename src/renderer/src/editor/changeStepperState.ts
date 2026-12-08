/**
 * Pure stepping state transitions for waiting Change Cards (#4243):
 * - Newly arriving changes join the list and count without moving the User off the current change.
 * - Resolving a change advances to the next waiting change after the resolved one, wrapping at the end.
 * - Restoring a previously seen change via Undo returns current to that undone change.
 */

export interface CardSnapshot {
  id: string;
  ids: readonly string[];
}

export const cardHasAnyId = (card: CardSnapshot, ids: readonly string[]): boolean =>
  ids.some((id) => card.ids.includes(id));

const cardMatchesId = (card: CardSnapshot, id: string): boolean =>
  card.id === id || card.ids.includes(id);

/**
 * Given the card list before and after a resolution, returns the next waiting change after the
 * last removed card, wrapping to the first remaining card at the end (or null if none remain).
 */
export function nextCardAfterRemoved<T extends CardSnapshot>(
  prevCards: readonly CardSnapshot[],
  nextCards: readonly T[],
): T | null {
  if (nextCards.length === 0) return null;
  let lastRemovedIndex = -1;
  for (let i = 0; i < prevCards.length; i++) {
    const prev = prevCards[i];
    if (prev && !nextCards.some((next) => cardHasAnyId(next, prev.ids))) {
      lastRemovedIndex = i;
    }
  }
  if (lastRemovedIndex < 0) return null;
  for (let i = lastRemovedIndex + 1; i < prevCards.length; i++) {
    const prev = prevCards[i];
    if (!prev) continue;
    const surviving = nextCards.find((next) => cardHasAnyId(next, prev.ids));
    if (surviving) return surviving;
  }
  return nextCards[0] ?? null;
}

export interface StepperInput<T extends CardSnapshot = CardSnapshot> {
  cards: readonly T[];
  prevCards: readonly CardSnapshot[];
  seenIds: ReadonlySet<string>;
  steppedId: string | null;
  activeId: string | null;
  prevActiveId: string | null;
  undoPopped: boolean;
}

export interface StepperResult<T extends CardSnapshot = CardSnapshot> {
  currentId: string | null;
  activeIndex: number;
  restoredCard: T | null;
}

/**
 * Resolves which waiting card is current on this render:
 * 1. An undone card (reappearing after having been seen before, or appearing on an Undo pop)
 *    reclaims current.
 * 2. When one or more cards were resolved/removed, the next waiting change after the resolved one
 *    becomes current, wrapping at the end.
 * 3. When the User moves the caret into an already-existing card, that card becomes current. A
 *    newly arriving card landing under the caret never steals current.
 * 4. Otherwise the current card stays put (matching by any proposal id in the card so a same-
 *    request merge that prepends a proposal still keeps current on that card).
 */
export function resolveSteppedCard<T extends CardSnapshot>({
  cards,
  prevCards,
  seenIds,
  steppedId,
  activeId,
  prevActiveId,
  undoPopped,
}: StepperInput<T>): StepperResult<T> {
  if (cards.length === 0) {
    return { currentId: null, activeIndex: 0, restoredCard: null };
  }

  const isPreviouslyPresent = (card: CardSnapshot): boolean =>
    prevCards.some((prev) => cardHasAnyId(prev, card.ids));

  const restoredCard =
    cards.find(
      (card) =>
        !isPreviouslyPresent(card) && (undoPopped || card.ids.some((id) => seenIds.has(id))),
    ) ?? null;

  if (restoredCard) {
    const activeIndex = cards.findIndex((card) => card.id === restoredCard.id);
    return { currentId: restoredCard.id, activeIndex: Math.max(0, activeIndex), restoredCard };
  }

  const afterRemoved = nextCardAfterRemoved(prevCards, cards);
  if (afterRemoved) {
    const activeIndex = cards.findIndex((card) => card.id === afterRemoved.id);
    return {
      currentId: afterRemoved.id,
      activeIndex: Math.max(0, activeIndex),
      restoredCard: null,
    };
  }

  let currentId = steppedId;
  if (activeId !== null && activeId !== prevActiveId) {
    const activeCard = cards.find((card) => cardMatchesId(card, activeId));
    const sameActiveCard =
      activeCard !== undefined && prevActiveId !== null && cardMatchesId(activeCard, prevActiveId);
    if (
      activeCard &&
      !sameActiveCard &&
      (prevCards.length === 0 || isPreviouslyPresent(activeCard))
    ) {
      currentId = activeCard.id;
    }
  }

  const foundIndex = currentId ? cards.findIndex((card) => cardMatchesId(card, currentId)) : -1;
  const activeIndex = foundIndex >= 0 ? foundIndex : 0;
  return {
    currentId: cards[activeIndex]?.id ?? null,
    activeIndex,
    restoredCard: null,
  };
}
