import type { Editor } from "@tiptap/core";
import type { CitationAttributes } from "../../../core/api";
import { type LiveDocument, pageConfirmed } from "../../../shared/citations";
import { isFileCheckTarget } from "../../../shared/fileCheckTarget";
import { citationLocation } from "../../../shared/locations";
import { unsureQuotesOf, withPageChecked } from "../../../shared/scanConfirmed";
import { core } from "../core";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { UndoRefused, useUndo } from "../undo";
import { ClaimScanEvidence } from "./ClaimScanEvidence";
import { claimByKey, type ShownClaim } from "./claimChecks";
import { writeSentenceCheck } from "./figurePlaces";
import { confirmPage } from "./pageCheck";
import { QuoteSource } from "./QuoteSource";

const placeKey = (citation: CitationAttributes) =>
  JSON.stringify([citation.documentId, citation.passageId, citation.quote, citation.pageFrom]);

/**
 * The scanned quotes a Not checked mark's kept verdict still waits on the User's word for (#4346),
 * in the card's order: none for a mark from before it kept one, which is offered a new Check.
 */
function quotesWaiting(claim: ShownClaim): CitationAttributes[] {
  const { shown, reads } = claim;
  if (shown.state !== "not-checked" || shown.reason !== "unsure-word" || !reads.given) return [];
  return unsureQuotesOf(reads).filter((quote) => !pageConfirmed(quote));
}

/** The next scanned quote a Not checked mark's kept verdict waits on the User's word for (#4346). */
export const quoteToConfirm = (claim: ShownClaim): CitationAttributes | null =>
  quotesWaiting(claim)[0] ?? null;

/**
 * Keeps the User's word that `quote` matches its page on the sentence's mark as it is `now`, as
 * one step: nothing when the mark is gone or no longer waits on that quote, as after a newer Check.
 */
export function confirmScanQuote(
  editor: Editor,
  now: ShownClaim | undefined,
  quote: CitationAttributes,
): void {
  if (!now || !quotesWaiting(now).some((each) => placeKey(each) === placeKey(quote))) return;
  confirmPage(editor, () => {
    const tr = editor.state.tr;
    writeSentenceCheck(
      tr,
      { ...now, ...(now.kind === "chart" && { node: true as const }) },
      withPageChecked(now.check, quote),
    );
    editor.view.dispatch(tr);
  });
}

/** Keeps the User's word that `quote` matches its page with a file's check, whose card edits no text (#5038). */
async function confirmFileQuote(
  targetId: string,
  checkId: string,
  quote: CitationAttributes,
): Promise<void> {
  const write = async (matches: boolean) => {
    if (await core.confirmCheckQuote({ targetId, checkId, quote, matches })) return;
    throw new UndoRefused((t) => t("edit.undo.changedSince"), null);
  };
  if (!(await core.confirmCheckQuote({ targetId, checkId, quote, matches: true }))) return;
  useUndo.getState().push({
    said: (t) => t("citation.pageChecked.undo"),
    undo: () => write(false),
    redo: () => write(true),
  });
}

/** What the card's "Matches the page" does: on a Note's mark, or a file's check; null on a reply's. */
export function matchesPage(
  editor: Editor,
  mindId: string,
  markKey: string,
  readOnly: boolean,
): ((quote: CitationAttributes) => void) | null {
  if (!readOnly)
    return (quote) => confirmScanQuote(editor, claimByKey(editor.state, markKey), quote);
  if (!isFileCheckTarget(mindId)) return null;
  return (quote) => {
    const now = claimByKey(editor.state, markKey);
    if (!now) return;
    void confirmFileQuote(mindId, now.check.id, quote).catch(useAppStore.getState().reportError);
  };
}

const PageChecked = () => {
  const t = useT();
  return (
    <p data-testid="claim-page-checked" className="citation-card-note">
      {t("citation.pageChecked.done")}
    </p>
  );
};

function FoundQuote({
  citation,
  documents,
}: {
  citation: CitationAttributes;
  documents: readonly LiveDocument[] | null;
}) {
  const t = useT();
  return (
    <>
      {citation.quote && (
        <figure className="citation-card-quote">
          <figcaption className="sr-only">{t("citation.quote")}</figcaption>
          <blockquote>
            <span data-testid="claim-quote" className="citation-card-wash">
              {citation.quote}
            </span>
          </blockquote>
        </figure>
      )}
      <QuoteSource
        citation={citation}
        location={citationLocation(citation)}
        documents={documents}
        testId="claim-source"
        lineTestId="claim-where"
      />
    </>
  );
}

/**
 * The quotes a scan's unsure word touches, beside the one the card leads with (#4346): while the
 * verdict waits, the quotes it found too; and every quote the scan was unsure of, naming its word,
 * with the User's word on each they confirmed.
 */
export function ScanQuotesBeside({
  check,
  documents,
}: {
  check: ShownClaim["reads"];
  documents: readonly LiveDocument[] | null;
}) {
  const found = check.state === "not-checked" ? (check.given?.found ?? []) : [];
  const unsure = check.scanQuotes ?? [];
  const led = check.evidence !== null && pageConfirmed(check.evidence);
  if (!led && found.length === 0 && unsure.length === 0) return null;
  return (
    <>
      {led && <PageChecked />}
      {found.map((citation) => (
        <div
          key={`found:${placeKey(citation)}`}
          data-testid="claim-found-beside"
          className="claim-scan-beside"
        >
          <FoundQuote citation={citation} documents={documents} />
        </div>
      ))}
      {unsure.map((citation) => (
        <div
          key={`scan:${placeKey(citation)}`}
          data-testid="claim-scan-beside"
          className="claim-scan-beside"
        >
          <ClaimScanEvidence
            evidence={citation}
            quote={citation.quote ?? ""}
            location={citationLocation(citation)}
            documents={documents}
            onOpen={null}
          />
          {pageConfirmed(citation) && <PageChecked />}
        </div>
      ))}
    </>
  );
}
