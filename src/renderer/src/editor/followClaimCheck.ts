import type { Editor } from "@tiptap/core";
import { checkAskedEntry } from "../askedAgent";
import { claimSpansIn, markKeyOf, type ShownClaim, shownClaims } from "./claimChecks";

/** Whether either a built-in or background own-AI check is currently running on `mindId`. */
export const isNoteCheckBusy = (
  running: Readonly<Record<string, unknown>>,
  mindId: string,
): boolean => {
  if (running[mindId] !== undefined) return true;
  const entry = checkAskedEntry(mindId);
  return entry?.background === true && entry.state === "working";
};

const waitsForConsent = ({ check }: Pick<ShownClaim, "check">) =>
  check.state === "not-checked" && check.reason === "consent-widened";

/** Ranges to check for `claim`: every sentence of its write still waiting on consent, else `claim` alone. */
export function checkAgainRanges(
  editor: Editor,
  claim: ShownClaim,
): { from: number; to: number }[] {
  if (!waitsForConsent(claim)) return [{ from: claim.from, to: claim.to }];
  return claimSpansIn(editor.state)
    .filter((each) => each.check.request === claim.check.request && waitsForConsent(each))
    .map(({ from, to }) => ({ from, to }));
}

/**
 * Keeps a sentence's open check card attached when a single-sentence check replaces its mark with a
 * new `"checking"` mark id (#4265), and closes it if the request failed before marking anything.
 */
export function followClaimCard(
  editor: Editor,
  place: string | undefined,
  requestId: string,
  setOpen: (place: string, markId: string | null) => void,
): (failed: boolean) => void {
  if (!place) return () => undefined;
  let followed = false;
  const sync = () => {
    if (followed || editor.isDestroyed) return;
    const found = shownClaims(editor.state).find((each) => each.check.request === requestId);
    if (!found) return;
    followed = true;
    setOpen(place, markKeyOf(editor.state, found));
  };
  editor.on("transaction", sync);
  sync();
  return (failed) => {
    editor.off("transaction", sync);
    if (failed && !followed) setOpen(place, null);
  };
}
