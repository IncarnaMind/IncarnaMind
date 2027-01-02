import { createContext } from "react";
import type { ClaimChange } from "../../../core/api";
import { readClaimChange } from "../../../shared/claimChange";
import type { Translate } from "../../../shared/locations";
import { useLanguage, useT } from "../i18n";
import type { CheckedLine } from "../viewer/openedForLine";
import type { CardAction } from "./cardActions";
import { changeStands } from "./changePlacement";
import type { ShownClaim } from "./claimChecks";

export interface PlacesBeside {
  next(): void;
  previous(): void;
  /** Which of the places that still need a look this is, and how many there are; null for another. */
  at: { place: number; count: number } | null;
}

/** What a sentence's card offers on a file, whose words it never changes (#4972). */
export interface FileCard {
  /** Where the sentence stands, where the card beside it doesn't show it: a cell's address, a slide's notes. */
  placeOf(checkId: string): string | null;
  /** The places before and after this one that need a look; null where there is no other. */
  beside(checkId: string): PlacesBeside | null;
  /** The file in the app it is changed in; null where it can't be opened. */
  openIn: { label: string; run(): void } | null;
  /** Opens the file as a Note at this sentence so Accept change is the next press; null where not offered. */
  editAsNote?: { run(checkId: string): void; working: boolean } | null;
  /** The sentence, for a source opened from its card; null when nothing of it can be put right. */
  lineOf(checkId: string): CheckedLine | null;
  /** Whether the sentence's cell has a list without what the change makes of `text`, its words (#5137). */
  isOffList(checkId: string, text: string, change: ClaimChange): boolean;
  /** The Folder a Document is kept inside; null when the card may show what it says. */
  keptInside(documentId: string | null): string | null;
}

export const FileCardContext = createContext<FileCard | null>(null);

export const NEXT_RESULT = "claim-next";

const CardButton = ({
  testId,
  onClick,
  children,
}: {
  testId: string;
  onClick(): void;
  children: string;
}) => (
  <button type="button" data-testid={testId} className="citation-card-action" onClick={onClick}>
    {children}
  </button>
);

/** Previous and Next, and how far one is: the same on a file's card and a Note's (#5040). */
export function BesideButtons({ beside }: { beside: PlacesBeside }) {
  const t = useT();
  const format = new Intl.NumberFormat(useLanguage());
  return (
    <>
      <CardButton testId="claim-previous" onClick={beside.previous}>
        {t("badge.previous")}
      </CardButton>
      <CardButton testId={NEXT_RESULT} onClick={beside.next}>
        {t("badge.next")}
      </CardButton>
      {beside.at && (
        <span data-testid="claim-at" className="claim-card-at">
          {t("badge.at", {
            place: format.format(beside.at.place),
            count: format.format(beside.at.count),
          })}
        </span>
      )}
    </>
  );
}

export function FileEditAsNoteButton({
  fileCard,
  checkId,
}: {
  fileCard: FileCard | null;
  checkId: string;
}) {
  const t = useT();
  const edit = fileCard?.editAsNote;
  if (!edit) return null;
  return (
    <div className="citation-card-actions">
      <button
        type="button"
        data-testid="claim-edit-as-note"
        disabled={edit.working}
        className="citation-card-action citation-card-action--primary"
        onClick={() => edit.run(checkId)}
      >
        {t("checks.file.editAsNote")}
      </button>
    </div>
  );
}

export function fileCardActions(card: FileCard, checkId: string, t: Translate): CardAction[] {
  const beside = card.beside(checkId);
  const { openIn } = card;
  return [
    ...(beside
      ? [
          {
            key: "beside",
            testId: NEXT_RESULT,
            label: t("badge.next"),
            onClick: beside.next,
            render: () => <BesideButtons beside={beside} />,
          },
        ]
      : []),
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
