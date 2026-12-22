import { create } from "zustand";
import { type CheckItem, itemKey, pressCheck, useItemChecks } from "./itemCheck";

/** The items whose card opens once their Check pill is drawn, by `itemKey`. */
const useCardsWanted = create<Readonly<Record<string, true>>>(() => ({}));

/** Whether the item's last press ended with something its card says: not a run, nor nothing to check. */
export function cardAfterPress(item: CheckItem): boolean {
  const outcome = useItemChecks.getState().outcomes[itemKey(item)];
  return outcome !== undefined && outcome.kind !== "nothing";
}

/**
 * Presses an item's Check from outside it, as Home's step does: when the press ends with
 * something to say, the item's card opens with it once the item is shown, so the press is never
 * answered with nothing (#4244).
 */
export async function pressCheckFrom(item: CheckItem): Promise<void> {
  await pressCheck(item);
  if (cardAfterPress(item)) openCardOf(item);
}

/** Opens the item's card, once its Check pill is drawn. */
export const openCardOf = (item: CheckItem): void =>
  useCardsWanted.setState({ [itemKey(item)]: true });

export const useCardWanted = (key: string): boolean =>
  useCardsWanted((wanted) => wanted[key] === true);

export const cardShown = (key: string): void =>
  useCardsWanted.setState(({ [key]: _shown, ...rest }) => rest, true);
