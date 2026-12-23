import { createContext } from "react";
import type { ClaimChange } from "../../../core/api";
import { readClaimChange } from "../../../shared/claimChange";
import type { Translate } from "../../../shared/locations";
import type { CardAction } from "./cardActions";
import { changeStands } from "./changePlacement";
import type { ShownClaim } from "./claimChecks";

/** What a sentence's card offers on a file, whose words it never changes (#4972). */
export interface FileCard {
  /** Where the sentence stands, where the card beside it doesn't show it: a cell's address, a slide's notes. */
  placeOf(checkId: string): string | null;
  /** Shows the next result that needs a look; null where there is no other. */
  next(checkId: string): (() => void) | null;
  /** The file in the app it is changed in; null where it can't be opened. */
  openIn: { label: string; run(): void } | null;
  /** A Document is opened at what the result on this sentence says of it. */
  opened(checkId: string, sourceId: string, quote: string | null): void;
  /** The Folder a Document is kept inside; null when the card may show what it says. */
  keptInside(documentId: string | null): string | null;
}

export const FileCardContext = createContext<FileCard | null>(null);

export const NEXT_RESULT = "claim-next";

export function fileCardActions(card: FileCard, checkId: string, t: Translate): CardAction[] {
  const next = card.next(checkId);
  const { openIn } = card;
  return [
    ...(next ? [{ key: "next", testId: NEXT_RESULT, label: t("badge.next"), onClick: next }] : []),
    ...(openIn
      ? [{ key: "open-in", testId: "claim-open-in", label: openIn.label, onClick: openIn.run }]
      : []),
  ];
}

/**
 * The corrected words a file's check gave, which the card only shows; none where they come from a
 * Document kept inside its Folder.
 */
export function fileCardChange(card: FileCard, claim: ShownClaim): ClaimChange | null {
  if (!changeStands(claim)) return null;
  const { check } = claim;
  const read = [check.evidence, ...(check.parts ?? []).flatMap((part) => part.evidence)];
  return read.some((each) => card.keptInside(each?.documentId ?? null) !== null)
    ? null
    : readClaimChange(check.change);
}
