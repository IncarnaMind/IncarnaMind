import { useContext, useMemo } from "react";
import type * as Y from "yjs";
import type { CitationAttributes, ClaimCheckAttributes } from "../../../core/api";
import { gateReplacedQuotes } from "../../../core/checkRecord/replacedWall";
import { evaluateSentenceMarkWall } from "../../../core/checkRecord/wallGate";
import { citationState, citedSpeakers } from "../../../shared/citations";
import { citationLocation, formatLocation, openKind } from "../../../shared/locations";
import { useLanguage, useT } from "../i18n";
import { openCited, quoteSaysSo } from "../openCited";
import { useAppStore } from "../store";
import { useWalls } from "../turnWall";
import { rendererWallGate } from "../walls";
import { useReadableQuote } from "./citationScan";
import { MindIdContext, useCitedOrigin } from "./mindContext";
import { QuoteSource } from "./QuoteSource";

const EMPTY: readonly CitationAttributes[] = [];

export interface VisibleReplaced {
  quotes: readonly CitationAttributes[];
  explanation: string | null;
}

/**
 * Gates a supported mark's confirmed `replaced` quotes against the Note's walls the same way
 * `checkRecord/read.ts` does (#4376): a replaced quote behind a wall is omitted and withholds the
 * mark's explanation.
 */
export function useVisibleReplaced(
  doc: Y.Doc | null | undefined,
  check: ClaimCheckAttributes,
  enabled: boolean,
  partSays?: string | null,
): VisibleReplaced {
  const mindId = useContext(MindIdContext);
  const library = useWalls();
  const documents = useAppStore((store) => store.documents);
  const folderId = useAppStore((store) =>
    mindId !== null ? (store.minds.find((mind) => mind.id === mindId)?.folderId ?? null) : null,
  );
  return useMemo(() => {
    if (!enabled || !check.replaced?.length) return { quotes: EMPTY, explanation: null };
    const gate = rendererWallGate(library, documents, folderId);
    const gated = gateReplacedQuotes(check.replaced, gate);
    if (gated.visible.length === 0) return { quotes: EMPTY, explanation: null };
    const markWall = evaluateSentenceMarkWall(doc, check, gate);
    const raw = (partSays ?? check.says)?.trim() ?? "";
    return {
      quotes: gated.visible,
      explanation: !gated.blocked && !markWall.withholdReason && raw !== "" ? raw : null,
    };
  }, [doc, check, enabled, partSays, library, documents, folderId]);
}

function ReplacedQuoteRow({ citation, onOpen }: { citation: CitationAttributes; onOpen(): void }) {
  const origin = useCitedOrigin();
  const t = useT();
  const documents = useAppStore((store) => store.documents);
  const kept = useAppStore((store) => store.keptCitationTexts);
  const state = citationState(citation, documents, kept);
  const quote = useReadableQuote(citation);
  const location = citationLocation(citation);
  const speakers = citedSpeakers(citation, documents);
  const where = location ? formatLocation(location, t, { speakers, quote: citation.quote }) : null;
  const open = () => {
    if (!citation.documentId) return;
    void openCited(
      { ...citation, documentId: state.documentId ?? citation.documentId },
      { origin, check: state.check, withQuote: quoteSaysSo(state.check), label: where },
    );
    onOpen();
  };
  return (
    <div data-testid="claim-replaced-receipt" className="claim-quote">
      {citation.quote &&
        (citation.documentId ? (
          <button
            type="button"
            className="claim-part-citation"
            data-testid="claim-replaced-open-quote"
            title={t(`citation.open.${openKind(location)}`)}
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
