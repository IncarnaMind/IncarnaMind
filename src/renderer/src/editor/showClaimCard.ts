import type { Editor } from "@tiptap/core";
import { setCheckCardOpen, setClaimFocus, setOpenClaim } from "../checks";
import { markKeyOf, type ShownClaim } from "./claimChecks";

export function showClaimCard(at: { editor: Editor; place: string; claim: ShownClaim }): void {
  const key = markKeyOf(at.editor.state, at.claim);
  setCheckCardOpen(at.place, false);
  setOpenClaim(at.place, key);
  setClaimFocus(at.place, key);
}
