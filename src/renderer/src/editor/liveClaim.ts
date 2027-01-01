import type { Editor } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";
import { correctionsFor } from "../correctionFixes";
import { citationsOf } from "./alreadyCited";
import { placeChange } from "./changePlacement";
import { claimNow, readsTheSame, type ShownClaim } from "./claimChecks";
import { rowAt } from "./rowResults";

/** The check at its live place, keeping `drawn`'s reading until the margin redraws it; null once gone. */
export const claimAtLivePlace = (
  state: EditorState,
  key: string,
  drawn: ShownClaim,
): ShownClaim | null => {
  const now = claimNow(state, key);
  if (!now) return null;
  return readsTheSame(now, drawn)
    ? now
    : { ...drawn, from: now.from, to: now.to, sentence: now.sentence };
};

export interface OpenClaimLive {
  claim: ShownClaim;
  cited: ReturnType<typeof citationsOf>;
  editable: boolean;
  rowText: string | null;
  changeKey: string;
  correctionsKey: string;
  citedKey: string;
}

/**
 * Snapshot of an open claim card's sentence, Citations, and live offers. Once the mark has been
 * seen in the Note, returns null as soon as it leaves so the card closes instead of reading stale
 * positions from an older document. Before the mark is ever drawn, keeps `given` while its range
 * fits the document.
 */
export function readOpenClaimLive(
  current: Editor,
  markKey: string,
  given: ShownClaim,
  readOnly: boolean,
  seenInDoc: boolean,
): OpenClaimLive | null {
  const found =
    claimNow(current.state, markKey) ??
    (!seenInDoc && given.sentence.to <= current.state.doc.content.size ? given : null);
  if (!found) return null;
  const cited = citationsOf(current.state, found);
  const changeKey = readOnly
    ? ""
    : (() => {
        const placed = placeChange(current.state, found);
        return placed.ok
          ? `ok:${placed.edits.map((e) => `${e.from - found.sentence.from}:${e.to - found.sentence.from}:${e.text}`).join(",")}`
          : placed.why;
      })();
  const correctionsKey = readOnly
    ? ""
    : correctionsFor(current, found)
        .map((c) => `${c.span?.start ?? ""}:${c.span?.end ?? ""}:${c.correction.from}`)
        .join("|");
  return {
    claim: found,
    cited,
    editable: current.isEditable,
    rowText: rowAt(current, found.sentence.from),
    changeKey,
    correctionsKey,
    citedKey: cited
      .map(
        (each) =>
          `${each.number}:${each.attributes.documentId ?? ""}:${each.attributes.contentHash ?? ""}:${each.attributes.passageId ?? ""}:${each.attributes.pageFrom ?? ""}:${each.attributes.pageTo ?? ""}:${each.attributes.location ?? ""}:${each.attributes.check ?? ""}:${each.attributes.quote ?? ""}:${each.attributes.quotedWords ?? ""}`,
      )
      .join("|"),
  };
}

export const sameOpenClaimLive = (a: OpenClaimLive | null, b: OpenClaimLive | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.editable === b.editable &&
    a.rowText === b.rowText &&
    a.changeKey === b.changeKey &&
    a.correctionsKey === b.correctionsKey &&
    a.citedKey === b.citedKey &&
    readsTheSame(a.claim, b.claim));
