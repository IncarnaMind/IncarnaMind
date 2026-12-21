/**
 * Pure stepping state transitions for waiting Change Cards (#4243):
 * - Newly arriving changes join the list and count without moving the User off the current change.
 * - Resolving a change advances to the next waiting change after the resolved one, wrapping at the end.
 * - Restoring a previously seen change via Undo returns current to that undone change.
 */

export const hasCardMarksPlugin = (plugins: readonly object[]): boolean =>
  plugins.some((plugin) => String(Reflect.get(plugin, "key")).startsWith("changeCardMarks"));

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
  /** Card id explicitly advanced to by the User's own Accept/Reject (`resolveCardsAndAdvance`). */
  advancedId?: string | null;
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
 * 2. When the User's own Accept/Reject explicitly advanced to a card, that card becomes current.
 * 3. When the User moves the caret into an already-existing card, that card becomes current. A
 *    newly arriving card landing under the caret never steals current.
 * 4. Otherwise the current card stays put (even when another card is withdrawn or revised). If
 *    the current card itself vanished without a User resolution, moves to the nearest card at or
 *    after its former position without moving the caret.
 */
export function resolveSteppedCard<T extends CardSnapshot>({
  cards,
  prevCards,
  seenIds,
  steppedId,
  activeId,
  prevActiveId,
  undoPopped,
  advancedId = null,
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

  if (advancedId !== null) {
    const advancedIndex = cards.findIndex((card) => cardMatchesId(card, advancedId));
    if (advancedIndex >= 0) {
      return {
        currentId: cards[advancedIndex]?.id ?? null,
        activeIndex: advancedIndex,
        restoredCard: null,
      };
    }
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
  if (foundIndex >= 0) {
    return {
      currentId: cards[foundIndex]?.id ?? null,
      activeIndex: foundIndex,
      restoredCard: null,
    };
  }

  if (currentId !== null && prevCards.length > 0) {
    const prevCurrentIndex = prevCards.findIndex((prev) => cardMatchesId(prev, currentId));
    if (prevCurrentIndex >= 0) {
      const beforeCurrent = prevCards.slice(0, prevCurrentIndex);
      let lastBeforeIndex = -1;
      for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        if (card && beforeCurrent.some((prev) => cardHasAnyId(card, prev.ids))) {
          lastBeforeIndex = i;
        }
      }
      const fallbackIndex = Math.min(lastBeforeIndex + 1, cards.length - 1);
      return {
        currentId: cards[fallbackIndex]?.id ?? null,
        activeIndex: fallbackIndex,
        restoredCard: null,
      };
    }
  }

  return {
    currentId: cards[0]?.id ?? null,
    activeIndex: 0,
    restoredCard: null,
  };
}

/**
 * Resolves which Change Card is shown as open in the margin or narrow overlay (#4243), matching
 * the single `.proposal-current` highlight and boundary shortcut target.
 */
export function activeChangeCardId(input: {
  cards: readonly CardSnapshot[];
  selectedIds: ReadonlySet<string>;
  steppedIds: ReadonlySet<string>;
  shortcutTargetIds: ReadonlySet<string>;
  shownId: string | null;
  atSelIds: readonly string[];
}): string | null {
  const { cards, selectedIds, steppedIds, shortcutTargetIds, shownId, atSelIds } = input;
  if (cards.length === 0) return null;
  if (selectedIds.size > 0) {
    const opened = cards.find((card) => card.ids.some((id) => selectedIds.has(id)));
    if (opened) return opened.id;
  }
  if (shownId !== null && !atSelIds.includes(shownId)) {
    const hovered = cards.find((card) => card.ids.includes(shownId));
    if (hovered) return hovered.id;
  }
  if (atSelIds.length > 0) {
    for (const preferred of [steppedIds, shortcutTargetIds]) {
      if (preferred.size === 0) continue;
      const matched = atSelIds.find((id) => preferred.has(id));
      if (matched) {
        const byPreferred = cards.find((card) => card.ids.includes(matched));
        if (byPreferred) return byPreferred.id;
      }
    }
  }
  if (shownId !== null) {
    const byShown = cards.find((card) => card.ids.includes(shownId));
    if (byShown) return byShown.id;
  }
  if (atSelIds.length > 0) {
    const bySel = cards.find((card) => atSelIds.some((id) => card.ids.includes(id)));
    if (bySel) return bySel.id;
  }
  return null;
}

/**
 * The card the narrow window shows while the bar of changes is up (`steppedIds`, #4200): only
 * ever the bar's change, so the card and the bar's Accept act on the same words. Hovering another
 * change opens none; reaching it by the caret or a step moves the bar, and the card with it.
 */
export function narrowCardWithBar(input: Parameters<typeof activeChangeCardId>[0]): string | null {
  const active = activeChangeCardId(input);
  const bar = input.cards.find((card) => card.ids.some((id) => input.steppedIds.has(id)))?.id;
  if (bar === undefined || active === null || active === bar) return active;
  return activeChangeCardId({ ...input, shownId: null }) === null ? null : bar;
}
