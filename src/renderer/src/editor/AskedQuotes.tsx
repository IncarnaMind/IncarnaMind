import type { AskedQuote } from "../../../core/api";
import { citedSpeakers, type LiveDocument } from "../../../shared/citations";
import { citationLocation, formatLocation, type Translate } from "../../../shared/locations";
import { quoteKey } from "../composer";
import { areaLabel } from "../editor/areaWords";
import { useT } from "../i18n";
import { closeOldConversationIf, useOldConversationSheet } from "../oldConversationSheet";
import { useAppStore } from "../store";

const whereOf = (quote: AskedQuote, t: Translate, documents: readonly LiveDocument[]): string => {
  const location = citationLocation(quote);
  return location
    ? formatLocation(location, t, {
        speakers: citedSpeakers(quote, documents),
        quote: quote.quote,
      })
    : "";
};

export function showQuote(quote: AskedQuote): void {
  const area = citationLocation(quote)?.area;
  const openSheetId = useOldConversationSheet.getState().openId;
  const opened = useAppStore.getState().openDocument({
    documentId: quote.documentId,
    ...(quote.pageFrom !== null && { pageFrom: quote.pageFrom }),
    ...(quote.pageTo !== null && { pageTo: quote.pageTo }),
    quote: quote.quote,
    ...(area && { area }),
  });
  void Promise.resolve(opened).then((layout) => {
    if (layout) closeOldConversationIf(openSheetId);
  });
}

/** What a picked quote is called: its cells' rows, its slide, or its figure. Null for words. */
function pickLabel(quote: AskedQuote, t: Translate): string | null {
  const location = citationLocation(quote);
  switch (quote.pick) {
    case "rows": {
      if (location?.kind !== "rows") return quote.documentName;
      const range = span(location.from, location.to);
      return location.sheet
        ? t("composer.chip.rowsWithSheet", { sheet: location.sheet, range })
        : t("composer.chip.rowsOnly", { range });
    }
    case "slide":
      return location?.kind === "slide"
        ? t("composer.chip.slide", {
            document: quote.documentName,
            range: span(location.from, location.to),
          })
        : quote.documentName;
    case "area":
      return areaLabel(quote, t).label;
    default:
      return null;
  }
}

/** "12–14": a Location's range, as its labels word it. */
const span = (from: number, to: number) => (to !== from ? `${from}–${to}` : `${from}`);

export function AskedQuoteLines({ quotes }: { quotes: readonly AskedQuote[] }) {
  const t = useT();
  const documents = useAppStore((state) => state.documents);
  return quotes.map((quote) => {
    const where = whereOf(quote, t, documents);
    const source = [quote.documentName, where].filter((part) => part !== "").join(" ");
    const here = documents.some((each) => each.id === quote.documentId);
    const picked = pickLabel(quote, t);
    const parts = (
      <>
        <span className="assistant-question-quote-name">{quote.documentName}</span>
        {where && (
          <>
            {" "}
            <span className="assistant-question-quote-where">{where}</span>
          </>
        )}
        {!here && (
          <>
            {" "}
            <span className="assistant-question-quote-where">
              {t("assistant.question.quoteGone")}
            </span>
          </>
        )}
      </>
    );
    return (
      <span key={quoteKey(quote)} className="assistant-question-asked">
        <span
          data-testid="assistant-question-quote"
          title={quote.quote || picked || ""}
          className="assistant-question-quote"
        >
          <span className="sr-only">{t("assistant.question.quote")}</span>
          {quote.pick ? (picked ?? "") : `“${quote.quote.trim()}”`}
        </span>
        {here ? (
          <button
            type="button"
            data-testid="assistant-question-quote-source"
            title={source}
            onClick={() => showQuote(quote)}
            className="assistant-question-quote-source"
          >
            {parts}
          </button>
        ) : (
          <span
            data-testid="assistant-question-quote-source"
            title={source}
            className="assistant-question-quote-source"
          >
            {parts}
          </span>
        )}
      </span>
    );
  });
}
