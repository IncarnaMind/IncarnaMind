import type { ReactNode } from "react";
import type { CitationAttributes, CitationLocation } from "../../../core/api";
import {
  citedName,
  citedSpeakers,
  type LiveDocument,
  liveDocumentOf,
  shownDocumentName,
} from "../../../shared/citations";
import { formatLocation, locationSpeaker } from "../../../shared/locations";
import { MetaLine } from "../components/MetaLine";
import { useLanguage, useT } from "../i18n";
import { useKeptInsideOf } from "../turnWall";

/** Wraps a clickable quote and its source line as one press target (#4933). */
export function QuoteTarget({ opens, children }: { opens: boolean; children: ReactNode }) {
  return opens ? <div className="claim-quote-target">{children}</div> : children;
}

/**
 * A quote's Location line (#3715): who said it where the Document knows its speakers, the
 * Document, which gives way first, then the place, which is never cut, and `children` right after
 * it (the Citation's number, as the sentence shows it), then `extras`, each after a dot. When the
 * quoted Document is kept inside another Folder, names that Folder underneath (ADR-0012, #4376).
 */
export function QuoteSource({
  citation,
  location,
  documents,
  testId,
  lineTestId,
  extras = [],
  children,
}: {
  citation: CitationAttributes;
  location: CitationLocation | null;
  documents: readonly LiveDocument[] | null;
  testId: string;
  lineTestId?: string;
  extras?: readonly ReactNode[];
  children?: ReactNode;
}) {
  const t = useT();
  const language = useLanguage();
  const keptInsideOf = useKeptInsideOf();
  const speakers = citedSpeakers(citation, documents);
  const who = location ? locationSpeaker(location, t, { speakers, quote: citation.quote }) : null;
  const place = location
    ? formatLocation(location, t, { speaker: false, speakers, quote: citation.quote })
    : null;
  const name = citedName(
    {
      ...citation,
      documentName: shownDocumentName(citation, documents) || t("export.unnamedDocument"),
    },
    t,
    language,
  );
  const live = documents ? liveDocumentOf(citation, documents) : undefined;
  const keptInside =
    keptInsideOf(live?.id ?? citation.documentId ?? null) ??
    (citation.documentId ? keptInsideOf(citation.documentId) : null);
  return (
    <>
      <MetaLine
        className="claim-quote-where claim-source-line"
        data-testid={lineTestId}
        parts={[
          who && (
            <span key="who" className="claim-source-who">
              {who}
            </span>
          ),
          <span key="name" className="claim-source-name" data-testid={testId} title={name}>
            {name}
          </span>,
          (place || children) && (
            <span
              key="place"
              className={`claim-source-place${place ? " claim-source-place--text" : ""}`}
            >
              {place && <span className="claim-source-place-text">{place}</span>}
              {children}
            </span>
          ),
          ...extras,
        ]}
      />
      {keptInside && (
        <p data-testid="claim-kept-inside" className="claim-quote-where">
          {t("citation.reason.kept-inside", { folder: keptInside })}
        </p>
      )}
    </>
  );
}
