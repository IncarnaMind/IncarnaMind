import { createContext } from "react";
import type { Translate } from "../../../shared/locations";
import type { CardAction } from "./cardActions";

/** What a sentence's card offers on a file, whose words it never changes (#4972). */
export interface FileCard {
  /** Where the sentence stands, where the card beside it doesn't show it: a cell's address, a slide's notes. */
  placeOf(checkId: string): string | null;
  /** Shows the next result that needs a look; null where there is no other. */
  next(checkId: string): (() => void) | null;
  /** The file in the app it is changed in; null where it can't be opened. */
  openIn: { label: string; run(): void } | null;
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
