import type { Editor } from "@tiptap/core";
import { useEffect } from "react";
import { create } from "zustand";
import { setCheckCardOpen, setClaimFocus, setOpenClaim } from "../checks";
import { markKeyOf, type ShownClaim, shownClaims } from "./claimChecks";
import { goToSentence } from "./lookWalk";

export function showClaimCard(at: { editor: Editor; place: string; claim: ShownClaim }): void {
  const key = markKeyOf(at.editor.state, at.claim);
  setCheckCardOpen(at.place, false);
  setOpenClaim(at.place, key);
  setClaimFocus(at.place, key);
}

/** By Mind: a check result to scroll to and open once its Note mounts or reveals (#4956). */
const usePendingClaim = create<{ byMind: Readonly<Record<string, string>> }>(() => ({
  byMind: {},
}));

export function requestOpenClaimInMind(mindId: string, checkId: string): void {
  usePendingClaim.setState(({ byMind }) => ({ byMind: { ...byMind, [mindId]: checkId } }));
}

export function clearPendingClaimInMind(mindId: string): void {
  usePendingClaim.setState(({ byMind }) => {
    if (!(mindId in byMind)) return { byMind };
    const { [mindId]: _gone, ...rest } = byMind;
    return { byMind: rest };
  });
}

/** Opens a sentence's card in a Note once its mark is drawn, leaving Accept change as the next press. */
export function useOpenPendingClaim(
  editor: Editor,
  mindId: string,
  place: string,
  marks: readonly { claim: ShownClaim | null }[],
): void {
  const checkId = usePendingClaim((state) => state.byMind[mindId] ?? null);
  useEffect(() => {
    if (!checkId || editor.isDestroyed) return;
    const match = marks.find((each) => each.claim?.check.id === checkId)?.claim;
    if (match) {
      clearPendingClaimInMind(mindId);
      goToSentence({ editor, mindId, place }, match.sentence.from);
      setClaimFocus(place, markKeyOf(editor.state, match));
      return;
    }
    if (
      editor.state.doc.textContent.trim().length > 0 &&
      !shownClaims(editor.state).some((each) => each.check.id === checkId)
    ) {
      clearPendingClaimInMind(mindId);
    }
  }, [checkId, marks, editor, mindId, place]);
}
