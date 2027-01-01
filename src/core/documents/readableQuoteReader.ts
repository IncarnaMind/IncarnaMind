import { joinUnits, numbersIn } from "../../shared/locations";
import { quoteInText } from "../../shared/quoteWindows";
import { readableQuote } from "../../shared/readableQuote";
import type { UnitText } from "../../shared/units";
import { cleanQuote } from "../answers/citations";
import type { ScannedQuoteInput } from "../api";

interface ReadableQuoteDocument {
  id: string;
  content_hash: string;
  kind: string;
  vault_root?: string | null;
}

interface CachedJoined {
  text: string;
  numbers: ReturnType<typeof numbersIn>;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

export function exactMatchRange(
  text: string,
  needle: string,
): { start: number; end: number } | null {
  if (needle === "") return null;
  let from = 0;
  while (from <= text.length - needle.length) {
    const at = text.indexOf(needle, from);
    if (at < 0) return null;
    const end = at + needle.length;
    const before = at > 0 ? text[at - 1] : "";
    const after = end < text.length ? text[end] : "";
    if ((!before || !WORD_CHAR.test(before)) && (!after || !WORD_CHAR.test(after))) {
      return { start: at, end };
    }
    from = at + 1;
  }
  return null;
}

/**
 * Per-export readable-quote reader (#4376): caches Document lookups, joined page text, and
 * matched quotes within one check-record build so repeated marks on the same pages don't repeat
 * SQLite queries or re-join Unit text.
 */
export function createReadableQuoteReader(deps: {
  find(id: string): ReadableQuoteDocument | null | undefined;
  parseId(id: unknown): string;
  pageTexts(
    documentId: string,
    contentHash: string,
    from: number | null,
    to: number | null,
  ): readonly UnitText[];
  ownLines: ReadonlySet<string>;
}) {
  const docs = new Map<string, ReadableQuoteDocument | null>();
  const joined = new Map<string, CachedJoined>();
  const quotes = new Map<string, string | null>();

  return (input: ScannedQuoteInput, asShown = false): string | null => {
    const id = deps.parseId(input.documentId);
    let row = docs.get(id);
    if (row === undefined) {
      row = deps.find(id) ?? null;
      docs.set(id, row);
    }
    if (!row) return null;
    const hash = input.contentHash ?? row.content_hash;
    const from = input.pageFrom;
    const to = input.pageTo ?? input.pageFrom;
    const quoteKey = `${row.id}\u0000${hash}\u0000${from ?? ""}\u0000${to ?? ""}\u0000${asShown ? "1" : "0"}\u0000${input.quote}`;
    if (quotes.has(quoteKey)) return quotes.get(quoteKey) ?? null;
    const pageKey = `${row.id}\u0000${hash}\u0000${from ?? ""}\u0000${to ?? ""}`;
    let page = joined.get(pageKey);
    if (!page) {
      const units = deps.pageTexts(row.id, hash, from, to);
      page = { text: joinUnits(units).text, numbers: numbersIn(units) };
      joined.set(pageKey, page);
    }
    const cleaned = cleanQuote(input.quote);
    const exact = page.numbers === false ? exactMatchRange(page.text, cleaned) : null;
    const ranges = exact ? [exact] : quoteInText(page.text, cleaned, { numbers: page.numbers });
    const lines = asShown && deps.ownLines.has(row.kind) ? "keep" : "join";
    const result =
      ranges && ranges.length > 0
        ? readableQuote(page.text, ranges, lines, {
            markdown: row.kind === "markdown",
            vault: row.kind === "markdown" && row.vault_root != null,
          })
        : null;
    quotes.set(quoteKey, result);
    return result;
  };
}
