/** How a check the User keeps as their own view reads, and its mark at its place (#1111, #4956). */
import type { ClaimCheckAttributes } from "../../../core/api";
import type { ClaimCheckShown, KeptMark } from "../../../shared/claimChecks";
import { rowResultStands } from "../../../shared/rowResults";

export interface KeptPlace extends KeptMark {
  /** It is a file's check's result that still speaks for its whole table row (`rowResultStands`). */
  standsForRow?: true;
}

export type KeptShown = Pick<KeptPlace, "standsForRow"> & { kept: true };

export const keptShown = (check: ClaimCheckAttributes, shown: ClaimCheckShown): KeptShown => ({
  kept: true,
  ...(check.judgedWith?.file !== undefined && rowResultStands(shown) && { standsForRow: true }),
});

export const isKept = (shown: object | null): shown is KeptShown =>
  shown !== null && "kept" in shown;

export const keptPlace = (
  { from, to, sentence }: { from: number; to: number; sentence: { text: string } },
  { standsForRow }: KeptShown,
): KeptPlace => ({ from, to, text: sentence.text, ...(standsForRow && { standsForRow }) });
