import type { Editor } from "@tiptap/core";
import { setCheckCardOpen, setClaimFocus, setOpenClaim } from "../checks";
import { useTabPlace } from "../components/tabs/tabItems";
import { markKeyOf, type ShownClaim } from "./claimChecks";

/** Where a Mind's check cards are kept: its tab, else the Mind, so a Mind beside itself has a card in each. */
export const useCardPlace = (mindId: string) => useTabPlace()?.tabId ?? mindId;

export function showClaimCard(at: { editor: Editor; place: string; claim: ShownClaim }): void {
  const key = markKeyOf(at.editor.state, at.claim);
  setCheckCardOpen(at.place, false);
  setOpenClaim(at.place, key);
  setClaimFocus(at.place, key);
}
