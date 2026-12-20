/**
 * A comparison table from an earlier version, the window's side: the one table filling the
 * Note's card (Expand).
 */
import { create } from "zustand";
import { cancelCellCardOpen } from "./comparisonCellState";

interface ComparisonsStore {
  /** The table filling its Note's card, by id; null when none does. */
  expanded: string | null;
}

export const useComparisons = create<ComparisonsStore>()(() => ({ expanded: null }));

export const expandComparisonTable = (tableId: string | null) => {
  cancelCellCardOpen();
  useComparisons.setState({ expanded: tableId });
};
