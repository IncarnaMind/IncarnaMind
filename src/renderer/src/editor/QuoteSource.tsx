import type { ReactNode } from "react";
import type { CitationAttributes, CitationLocation } from "../../../core/api";
import {
  citedName,
  citedSpeakers,
  type LiveDocument,
  shownDocumentName,
} from "../../../shared/citations";
import { formatLocation, locationSpeaker } from "../../../shared/locations";
import { MetaLine } from "../components/MetaLine";
import { useLanguage, useT } from "../i18n";

/**
 * A quote's Location line (#3715): who said it where the Document knows its speakers, the
 * Document, which gives way first while keeping a readable minimum, then the place, which
 * truncates cleanly on narrow cards, and `children` right after it, then `extras`.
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
  return (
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
          <span key="place" className="claim-source-place">
            {place && (
              <span className="claim-source-place-text" title={place}>
                {place}
              </span>
            )}
            {children}
          </span>
        ),
        ...extras,
      ]}
    />
  );
}
