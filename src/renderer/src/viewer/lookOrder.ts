/**
 * The places of a file its check asks the User to look at, in the order its card lists them (#5040):
 * the contradicted first, then the rest, each in the file's order, and a workbook's formulas last.
 * Previous and Next go through them in this order, and the count of the card goes on in it from the
 * place last gone to, which the tab keeps over a restart.
 */
import type { LookedPlace } from "../../../core/api";
import type { Language } from "../../../core/language";
import { formulaResults } from "../../../shared/formulaResults";
import type { Translate } from "../../../shared/locations";
import type { FileCheckView } from "../fileCheck";
import { useAppStore } from "../store";
import { cellMarksOf } from "./sheetCells";

export interface LookPlace extends LookedPlace {
  page: number | null;
  /** The words its page is searched for. */
  words: string;
}

const FORMULAS = 2;

export function lookOrder(file: FileCheckView, t: Translate, language: Language): LookPlace[] {
  const placesOf = (
    results: readonly { checkId: string; state: string; page: number | null; words: string }[],
    first: number,
  ) =>
    results.flatMap(({ checkId, state, page, words }, at) =>
      state === "contradicted" || state === "look"
        ? [{ checkId, rank: first + (state === "look" ? 1 : 0), at, page, words }]
        : [],
    );
  const marks = file.marks.map((mark) => ({ ...mark, words: mark.text }));
  const formulas = formulaResults(file, t, language).map((each) => ({
    ...each,
    words: each.quote,
  }));
  return [...placesOf(marks, 0), ...placesOf(formulas, FORMULAS)].sort(
    (a, b) => a.rank - b.rank || a.at - b.at,
  );
}

/** The one after the place last gone to, round to the first; after where it stood once it is settled. */
export function goOnAfter<Place extends LookedPlace>(
  order: readonly Place[],
  looked: LookedPlace | undefined,
): Place | undefined {
  if (!looked) return order[0];
  const at = order.findIndex((each) => each.checkId === looked.checkId);
  if (at >= 0) return order[at + 1] ?? order[0];
  const after = ({ rank, at }: LookedPlace) =>
    rank > looked.rank || (rank === looked.rank && at >= looked.at);
  return order.find(after) ?? order[0];
}

const tabOf = (tabId: string) =>
  useAppStore
    .getState()
    .layout?.groups.flatMap((group) => group.tabs)
    .find((tab) => tab.id === tabId);

/** The place a press of the card's count goes to; of a workbook, one whose cell can be shown. */
export function nextPlace(
  file: FileCheckView,
  order: readonly LookPlace[],
  tabId: string,
): LookPlace | undefined {
  const { cells } = cellMarksOf(file, false, () => "", []);
  const shown =
    cells.size === 0
      ? order
      : order.filter(({ checkId, rank }) => rank >= FORMULAS || cells.has(checkId));
  return goOnAfter(shown, tabOf(tabId)?.looked);
}

export function rememberLooked(tabId: string, { checkId, rank, at }: LookedPlace): void {
  const tab = tabOf(tabId);
  if (!tab || tab.looked?.checkId === checkId) return;
  void useAppStore
    .getState()
    .changeLayout({ type: "looked", tabId, looked: { checkId, rank, at } }, { quiet: true })
    .then((layout) => {
      if (layout === null) console.error("The place last gone to in a check wasn't kept.");
    });
}
