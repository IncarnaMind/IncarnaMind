import { create } from "zustand";
import type { CanvasPageText } from "../../core/api";
import { checkAsked } from "./askedAgent";
import { useVersionView } from "./components/versions/useVersions";
import { dialogOrMenuOpen } from "./escapeDismiss";
import type { CheckedItem } from "./fileCheckStore";
import {
  type CheckItem,
  checkTargetOf,
  type FileCheckOutcome,
  itemKey,
  pressCheck,
  useItemChecks,
} from "./itemCheck";
import { clearJustAdded } from "./justAdded";
import { useLastChecked } from "./lastChecked";
import { currentTabOf, sameTabItem } from "./layoutSlice";
import { onOwnCheckSettled } from "./ownCheckSettled";
import { useAppStore } from "./store";
import { typesText } from "./undo";

/** Why an item's card opens once its Check pill is drawn: what its press ended with, or its results. */
type CardWanted = "outcome" | "results";

const useCardsWanted = create<Readonly<Record<string, CardWanted>>>(() => ({}));

/** Whether the item's last press ended with something its card says: not a run, nor nothing to check. */
export function cardAfterPress(item: CheckItem): boolean {
  const outcome = useItemChecks.getState().outcomes[itemKey(item)];
  return outcome !== undefined && outcome.kind !== "nothing";
}

const needsDocuments = (outcome: FileCheckOutcome | undefined): boolean =>
  outcome?.kind === "no-documents" ||
  outcome?.kind === "only-cited" ||
  (outcome?.kind === "not-asked" && outcome.reason === "no-documents");

/** Whether the User is still at the item as it is now, with nothing open over it and no words being typed. */
function isWatching(item: CheckedItem): boolean {
  const tab = currentTabOf(useAppStore.getState().layout);
  const shown =
    item.kind === "file"
      ? ({ kind: "document", documentId: item.documentId } as const)
      : ({ kind: "canvas", canvasId: item.canvasId } as const);
  return (
    tab !== null &&
    sameTabItem(tab.item, shown) &&
    !(tab.id in useVersionView.getState().byTab) &&
    !dialogOrMenuOpen() &&
    !typesText(document.activeElement)
  );
}

/**
 * Presses an item's Check, from its button or from outside it. A press that can't run opens the
 * item's card with why, once the item is shown, so it is never answered with nothing (#4244). A
 * check that ends opens the card with its results, only for a User still watching it (#4956).
 */
export async function pressCheckFrom(
  item: CheckedItem,
  page?: CanvasPageText,
  { pairingId, ...options }: { again?: boolean; added?: boolean; pairingId?: string } = {},
): Promise<void> {
  clearJustAdded();
  if (item.kind === "file") {
    const at = new Date().toISOString();
    useLastChecked.setState({ documentId: item.documentId, at, waiting: false });
  }
  const target = checkTargetOf(item);
  const openResults = () => {
    if (isWatching(item)) openCardOf(item, "results");
  };
  const off = onOwnCheckSettled((end) => {
    if (end.mindId !== target()) return;
    off();
    if (end.outcome !== "stopped") openResults();
  });
  const started = await pressCheck(item, pairingId, page, options);
  const outcome = useItemChecks.getState().outcomes[itemKey(item)];
  if (item.kind === "file" && useLastChecked.getState().documentId === item.documentId) {
    useLastChecked.setState({ waiting: needsDocuments(outcome) });
  }
  if (outcome || !started || !checkAsked(target() ?? "")) off();
  if (outcome?.kind === "checked") openResults();
  else if (cardAfterPress(item)) openCardOf(item);
}

/** Opens the item's card, once its Check pill is drawn. */
export const openCardOf = (item: CheckItem, why: CardWanted = "outcome"): void =>
  useCardsWanted.setState({ [itemKey(item)]: why });

export const useCardWanted = (key: string): CardWanted | undefined =>
  useCardsWanted((wanted) => wanted[key]);

export const cardShown = (key: string): void =>
  useCardsWanted.setState(({ [key]: _shown, ...rest }) => rest, true);
