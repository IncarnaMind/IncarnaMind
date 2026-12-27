import type { ReactNode } from "react";
import type { CitationAttributes, CitationLocation } from "../../../core/api";
import {
  citedName,
  citedSpeakers,
  type LiveDocument,
  liveDocumentOf,
  shownDocumentName,
} from "../../../shared/citations";
import { formatLocation, locationSpeaker, openKind } from "../../../shared/locations";
import { MetaLine } from "../components/MetaLine";
import { foldersAmongAlike, nameWithPlace } from "../documentPlaces";
import { useLanguage, useT } from "../i18n";
import { useAppStore } from "../store";
import { useKeptInsideOf } from "../turnWall";
import { ScannersText } from "./ScannersText";

/** Wraps a clickable quote and its source line as one press target (#4933). */
export function QuoteTarget({ opens, children }: { opens: boolean; children: ReactNode }) {
  return opens ? <div className="claim-quote-target">{children}</div> : children;
}

/** The folder of a quote's Document, where another Document has the same name (#1507). */
function useQuotedFolder(documents: readonly LiveDocument[] | null) {
  const folders = useAppStore((state) => foldersAmongAlike(state.documents, state.linkedFolders));
  return (citation: CitationAttributes): string | null => {
    const live = documents ? liveDocumentOf(citation, documents) : undefined;
    return folders.get(live?.id ?? citation.documentId ?? "") ?? null;
  };
}

/** The Document a quote is from, as its source line names it. */
function useQuotedName(documents: readonly LiveDocument[] | null) {
  const t = useT();
  const language = useLanguage();
  return (citation: CitationAttributes) =>
    citedName(
      {
        ...citation,
        documentName: shownDocumentName(citation, documents) || t("export.unnamedDocument"),
      },
      t,
      language,
    );
}

/**
 * The title of the button a quote opens its source with. It names the Document in full, as the
 * button lies over the source line, where a long name is cut (#4933).
 */
export function useOpenQuoteTitle(documents: readonly LiveDocument[] | null) {
  const t = useT();
  const nameOf = useQuotedName(documents);
  const folderOf = useQuotedFolder(documents);
  return (citation: CitationAttributes | null, location: CitationLocation | null) => {
    const open = t(`citation.open.${openKind(location)}`);
    return citation ? `${open} · ${nameWithPlace(nameOf(citation), folderOf(citation))}` : open;
  };
}

/**
 * A quote's Location line (#3715): who said it where the Document knows its speakers, the
 * Document, which gives way first, its folder where its name alone doesn't say which, then the place, which is never cut, and `children` right after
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
  openPage,
  children,
}: {
  citation: CitationAttributes;
  location: CitationLocation | null;
  documents: readonly LiveDocument[] | null;
  testId: string;
  lineTestId?: string;
  extras?: readonly ReactNode[];
  /** Given, a quote a scanner's own text says is said to be that, with this as its Open (#5038). */
  openPage?: (() => void) | null;
  children?: ReactNode;
}) {
  const t = useT();
  const keptInsideOf = useKeptInsideOf();
  const speakers = citedSpeakers(citation, documents);
  const who = location ? locationSpeaker(location, t, { speakers, quote: citation.quote }) : null;
  const place = location
    ? formatLocation(location, t, { speaker: false, speakers, quote: citation.quote })
    : null;
  const name = useQuotedName(documents)(citation);
  const folder = useQuotedFolder(documents)(citation);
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
          folder && (
            <span
              key="folder"
              className="claim-source-folder"
              data-testid="claim-source-folder"
              title={folder}
            >
              {folder}
            </span>
          ),
          (place || children) && (
            <span
              key="place"
              className={`claim-source-place${place ? " claim-source-place--text" : ""}`}
            >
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
      {openPage && <ScannersText citation={citation} onOpen={openPage} />}
      {keptInside && (
        <p data-testid="claim-kept-inside" className="claim-quote-where">
          {t("citation.reason.kept-inside", { folder: keptInside })}
        </p>
      )}
    </>
  );
}
