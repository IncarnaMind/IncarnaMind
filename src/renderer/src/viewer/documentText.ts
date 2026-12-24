import type { Document } from "../../../core/api";
import { decodeDocumentText } from "../../../core/documents/decode";
import { htmlMarkdown } from "../../../core/documents/formats/html";
import { rtfMarkdown } from "../../../core/documents/formats/rtf";
import { savedPageReader } from "../../../core/documents/formats/savedPageMark";
import { markdownUnits } from "../../../core/documents/formats/text";
import { findQuote } from "../../../shared/quoteMatch";
import type { ViewerTarget } from "../store";
import { quotesOf } from "./citedPlace";

export interface DocumentText {
  text: string;
  /** All of a page a browser saved, where `text` is its article: files added before #5152 were read whole. */
  whole: string | null;
}

/** Decoded the way processing decodes it, so quotes from its Passages match. Null if it isn't text. */
export async function readDocumentText(
  document: Document,
  bytes: Uint8Array,
): Promise<DocumentText | null> {
  if (document.kind === "rtf") return { text: rtfMarkdown(bytes), whole: null };
  if (document.kind !== "html") {
    const text = decodeDocumentText(bytes, document.textEncoding, document.id);
    return text === null ? null : { text, whole: null };
  }
  const whole = htmlMarkdown(bytes, document.textEncoding, document.id);
  const articleOf = await savedPageReader(bytes);
  if (!articleOf) return { text: whole, whole: null };
  const text = htmlMarkdown(bytes, document.textEncoding, document.id, articleOf);
  return { text, whole: text === whole ? null : whole };
}

function holdsTarget(text: string, target: ViewerTarget): boolean {
  const { pageFrom } = target;
  let cited = text;
  if (pageFrom !== undefined) {
    const span = markdownUnits(text, { literal: true }).filter(
      (unit) => unit.page >= pageFrom && unit.page <= (target.pageTo ?? pageFrom),
    );
    const last = span.at(-1);
    if (!span[0] || !last) return false;
    cited = text.slice(span[0].start, last.end);
  }
  return quotesOf(target).every((quote) => findQuote(cited, quote) !== null);
}

/** The text `target` opens: the article, or the whole page for a quote read from it. */
export const shownTextOf = ({ text, whole }: DocumentText, target: ViewerTarget): string =>
  whole !== null && !holdsTarget(text, target) && holdsTarget(whole, target) ? whole : text;
