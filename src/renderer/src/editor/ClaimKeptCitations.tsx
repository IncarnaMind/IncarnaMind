import { type LiveDocument, liveDocumentOf } from "../../../shared/citations";
import { useKeptInsideOf } from "../turnWall";
import type { NumberedCitation } from "./citationNumbers";
import { QuoteSource } from "./QuoteSource";

export function ClaimKeptCitations({
  cited,
  documents,
}: {
  cited: readonly NumberedCitation[];
  documents: readonly LiveDocument[] | null;
}) {
  const keptInside = useKeptInsideOf();
  const withWall = cited.map((citation) => {
    const id = citation.attributes.documentId ?? null;
    const live = documents ? liveDocumentOf(citation.attributes, documents) : undefined;
    return { citation, folder: keptInside(live?.id ?? id) ?? keptInside(id) };
  });
  if (!withWall.some(({ folder }) => folder === null)) return null;
  const shown = new Set<string>();
  return withWall.flatMap(({ citation, folder }) => {
    const id = citation.attributes.documentId;
    if (!folder || !id || shown.has(id)) return [];
    shown.add(id);
    return [
      <QuoteSource
        key={id}
        citation={citation.attributes}
        location={null}
        documents={documents}
        testId="claim-cited-kept-inside"
      />,
    ];
  });
}
