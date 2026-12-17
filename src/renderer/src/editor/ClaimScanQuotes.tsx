import type { Editor } from "@tiptap/core";
import type { CitationAttributes } from "../../../core/api";
import { type LiveDocument, pageConfirmed } from "../../../shared/citations";
import { citationLocation } from "../../../shared/locations";
import { unsureQuotesOf, withPageChecked } from "../../../shared/scanConfirmed";
import { useT } from "../i18n";
import { ClaimScanEvidence } from "./ClaimScanEvidence";
import type { ShownClaim } from "./claimChecks";
import { writeSentenceCheck } from "./figurePlaces";
import { confirmPage } from "./pageCheck";
import { QuoteSource } from "./QuoteSource";

/**
 * The scanned quote a Not checked mark's kept verdict still waits on the User's word for (#4346):
 * none for a mark from before it kept one, which is offered a new Check instead.
 */
export function quoteToConfirm(claim: ShownClaim): CitationAttributes | null {
  const { shown, reads } = claim;
  if (shown.state !== "not-checked" || shown.reason !== "unsure-word" || !reads.given) return null;
  return unsureQuotesOf(reads).find((quote) => !pageConfirmed(quote)) ?? null;
}

/** Keeps the User's word that `quote` matches its page on the sentence's mark, as one step. */
export function confirmScanQuote(editor: Editor, claim: ShownClaim, quote: CitationAttributes) {
  confirmPage(editor, () => {
    const tr = editor.state.tr;
    writeSentenceCheck(
      tr,
      { ...claim, ...(claim.kind === "chart" && { node: true as const }) },
      withPageChecked(claim.check, quote),
    );
    editor.view.dispatch(tr);
  });
}

const placeKey = (citation: CitationAttributes) =>
  JSON.stringify([citation.documentId, citation.passageId, citation.quote, citation.pageFrom]);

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
