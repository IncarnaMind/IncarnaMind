import { useEffect, useState } from "react";
import type { CitationAttributes } from "../../../core/api";
import { citationLocation, openKind } from "../../../shared/locations";
import { MetaLine } from "../components/MetaLine";
import { core } from "../core";
import { logCaught } from "../errorLog";
import { useT } from "../i18n";
import { ScanLine, type useScannedQuote } from "./citationScan";
import { QuoteLink } from "./QuoteLink";

function useScannersText(citation: CitationAttributes): boolean {
  const { documentId, contentHash, pageFrom, pageTo, quote } = citation;
  const [found, setFound] = useState(false);
  useEffect(() => {
    setFound(false);
    if (!documentId || !quote || typeof pageFrom !== "number") return;
    let current = true;
    core
      .isScannersText({
        documentId,
        contentHash: contentHash ?? null,
        pageFrom,
        pageTo: pageTo ?? null,
        quote,
      })
      .then(
        (answer) => {
          if (current) setFound(answer === true);
        },
        (error: unknown) => logCaught(error),
      );
    return () => {
      current = false;
    };
  }, [documentId, contentHash, pageFrom, pageTo, quote]);
  return found;
}

/**
 * Under a quote a scanner's own hidden text says, which may not be what its page shows (#5038).
 * `onOpen`: opens the page; none where the card already has a button for it.
 */
export function ScannersText({
  citation,
  onOpen,
}: {
  citation: CitationAttributes;
  onOpen?: () => void;
}) {
  const t = useT();
  if (!useScannersText(citation)) return null;
  return (
    <MetaLine
      data-testid="scanners-text"
      className="claim-quote-where"
      parts={[
        t("citation.scan.scannersText"),
        onOpen && (
          <QuoteLink key="open" testId="scanners-text-open" onClick={onOpen}>
            {t(`citation.open.${openKind(citationLocation(citation))}`)}
          </QuoteLink>
        ),
      ]}
    />
  );
}

/** How a quoted page's text was read, where that is worth a line. */
export function ReadingLine({
  scanned,
  citation,
}: {
  scanned: ReturnType<typeof useScannedQuote>;
  citation: CitationAttributes;
}) {
  return scanned ? <ScanLine scanned={scanned} /> : <ScannersText citation={citation} />;
}
