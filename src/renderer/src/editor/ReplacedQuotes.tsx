import { useMemo } from "react";
import type { CitationAttributes, ClaimCheckAttributes } from "../../../core/api";
import { citationState, citedSpeakers, liveDocumentOf } from "../../../shared/citations";
import { citationLocation, formatLocation } from "../../../shared/locations";
import { useLanguage, useT } from "../i18n";
import { openCited, quoteSaysSo } from "../openCited";
import { useAppStore } from "../store";
import { useKeptInsideOf } from "../turnWall";
import { useReadableQuote } from "./citationScan";
import { useCitedOrigin } from "./mindContext";
import { QuoteSource, QuoteTarget, useOpenQuoteTitle } from "./QuoteSource";

const EMPTY: readonly CitationAttributes[] = [];

export interface VisibleReplaced {
  quotes: readonly CitationAttributes[];
  explanation: string | null;
}

/**
 * Confirmed `replaced` quotes and explanation shown on a supported card (#4376): the card is the
 * User's own view in the app, so replaced quotes and their explanation stay readable even once a
 * replaced or supporting Document is kept inside another Folder or deleted (ADR-0012).
 */
export function useVisibleReplaced(
  check: ClaimCheckAttributes,
  enabled: boolean,
  partSays?: string | null,
): VisibleReplaced {
  return useMemo(() => {
    if (!enabled || !check.replaced?.length) return { quotes: EMPTY, explanation: null };
    const raw = (partSays ?? check.says)?.trim() ?? "";
    return {
      quotes: check.replaced,
      explanation: raw !== "" ? raw : null,
    };
  }, [check, enabled, partSays]);
}

function ReplacedQuoteRow({ citation, onOpen }: { citation: CitationAttributes; onOpen(): void }) {
  const origin = useCitedOrigin();
  const t = useT();
  const documents = useAppStore((store) =>
    store.status.kind === "loading" && store.documents.length === 0 ? null : store.documents,
  );
  const openTitle = useOpenQuoteTitle(documents);
  const kept = useAppStore((store) => store.keptCitationTexts);
  const keptInsideOf = useKeptInsideOf();
  const live = documents ? liveDocumentOf(citation, documents) : undefined;
  const keptInside =
    keptInsideOf(live?.id ?? citation.documentId ?? null) ??
    (citation.documentId ? keptInsideOf(citation.documentId) : null);
  const state = citationState(citation, documents, kept, keptInside);
  const deleted = state.check === "cant-check" && state.reason === "document-removed";
  const quote = useReadableQuote(citation);
  const location = citationLocation(citation);
  const speakers = citedSpeakers(citation, documents);
  const where = location ? formatLocation(location, t, { speakers, quote: citation.quote }) : null;
  const canOpen = Boolean(citation.documentId) && !deleted;
  const open = () => {
    if (!canOpen || !citation.documentId) return;
    void openCited(
      { ...citation, documentId: state.documentId ?? citation.documentId },
      { origin, check: state.check, withQuote: quoteSaysSo(state.check), label: where },
    );
    onOpen();
  };
  return (
    <div data-testid="claim-replaced-receipt" className="claim-quote">
      <QuoteTarget opens={Boolean(citation.quote && canOpen)}>
        {citation.quote &&
          (canOpen ? (
            <button
              type="button"
              className="claim-part-citation"
              data-testid="claim-replaced-open-quote"
              title={openTitle(citation, location)}
              onClick={open}
            >
              <span className="claim-part-quote">
                <span className="citation-card-wash" data-testid="claim-replaced-quote">
                  {quote}
                </span>
              </span>
            </button>
          ) : (
            <p className="claim-part-citation">
              <span className="claim-part-quote">
                <span className="citation-card-wash" data-testid="claim-replaced-quote">
                  {quote}
                </span>
              </span>
            </p>
          ))}
        <QuoteSource
          citation={citation}
          location={location}
          documents={documents}
          testId="claim-replaced-source"
          lineTestId="claim-replaced-where"
        />
      </QuoteTarget>
      {deleted && (
        <p data-testid="claim-replaced-deleted" className="claim-quote-where">
          {t("citation.reason.document-removed")}
        </p>
      )}
    </div>
  );
}

/**
 * Older dated-Document quotes replaced by the supporting Document on a supported card (#4376),
 * shown in the muted row style used for "Says otherwise" beneath the supporting quote.
 */
export function ReplacedQuotes({
  quotes,
  onOpen,
}: {
  quotes: readonly CitationAttributes[];
  onOpen(): void;
}) {
  const t = useT();
  const language = useLanguage();
  if (quotes.length === 0) return null;
  return (
    <section className="claim-group claim-group--replaced" data-testid="claim-replaced-group">
      <p className="claim-group-label" data-testid="claim-replaced-label">
        {t("claim.group.replaced")}
        {quotes.length > 1 && (
          <span className="claim-group-count">
            {`· ${new Intl.NumberFormat(language).format(quotes.length)}`}
          </span>
        )}
      </p>
      {quotes.map((citation) => (
        <ReplacedQuoteRow
          key={JSON.stringify([
            citation.documentId,
            citation.contentHash,
            citation.passageId,
            citation.pageFrom,
            citation.pageTo,
            citation.quote,
          ])}
          citation={citation}
          onOpen={onOpen}
        />
      ))}
    </section>
  );
}
