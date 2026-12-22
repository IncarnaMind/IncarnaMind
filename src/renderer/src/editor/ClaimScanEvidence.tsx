import type { CitationAttributes, CitationLocation, ClaimCheckAttributes } from "../../../core/api";
import type { LiveDocument } from "../../../shared/citations";
import type { ClaimCheckShown } from "../../../shared/claimChecks";
import { useT } from "../i18n";
import {
  QuoteWithUnsureWords,
  ScanLine,
  ScanPagePicture,
  useScannedQuote,
  useScannedText,
} from "./citationScan";
import { QuoteSource, QuoteTarget, useOpenQuoteTitle } from "./QuoteSource";

export type ScanNotChecked = "unsure-word" | "no-text";

/** Whether a Check mark is Not checked because its located scan quote couldn't be verified (#4346). */
export function scanNotChecked(
  shown: ClaimCheckShown,
  check: Pick<ClaimCheckAttributes, "evidence">,
): ScanNotChecked | null {
  if (shown.state !== "not-checked" || check.evidence === null) return null;
  if (shown.reason === "unsure-word" || shown.reason === "no-text") return shown.reason;
  return null;
}

export function scanOpenOptions<T>(
  scan: ScanNotChecked | null,
  origin: T,
  label: string | null,
): { origin: T; check: "found" | "cant-check"; withQuote: boolean; label: string | null } {
  return {
    origin,
    check: scan ? "cant-check" : "found",
    withQuote: scan !== "no-text",
    label,
  };
}

/**
 * A scanned quote whose unsure word stopped a Check mark from settling (#4346): shows the scan
 * line, the quote with its unsure words marked, the cropped page picture and the source line,
 * reusing the Citation card's scan parts.
 */
export function ClaimScanEvidence({
  evidence,
  quote,
  location,
  documents,
  onOpen,
}: {
  evidence: CitationAttributes;
  quote: string;
  location: CitationLocation | null;
  documents: readonly LiveDocument[] | null;
  onOpen: (() => void) | null;
}) {
  const t = useT();
  const openTitle = useOpenQuoteTitle(documents);
  const scanned = useScannedQuote(evidence);
  const scannedText = useScannedText(evidence.documentId);
  const unsure = scanned?.unsure ?? evidence.unsure ?? [];
  const scanLine = scanned ?? { from: "scan" as const, unsure };
  return (
    <>
      <ScanLine scanned={scanLine} />
      <QuoteTarget opens={Boolean(quote && onOpen)}>
        {quote && (
          <figure className="citation-card-quote">
            <figcaption className="sr-only">{t("citation.quote")}</figcaption>
            {onOpen ? (
              <button
                type="button"
                data-testid="claim-open-quote"
                className="claim-quote-open"
                title={openTitle(evidence, location)}
                onClick={onOpen}
              >
                <span data-testid="claim-quote" className="citation-card-wash">
                  <QuoteWithUnsureWords quote={quote} unsure={unsure} />
                </span>
              </button>
            ) : (
              <blockquote>
                <span data-testid="claim-quote" className="citation-card-wash">
                  <QuoteWithUnsureWords quote={quote} unsure={unsure} />
                </span>
              </blockquote>
            )}
          </figure>
        )}
        <ScanPagePicture attributes={evidence} scanned={scannedText} />
        <QuoteSource
          citation={evidence}
          location={location}
          documents={documents}
          testId="claim-source"
          lineTestId="claim-where"
        />
      </QuoteTarget>
    </>
  );
}
