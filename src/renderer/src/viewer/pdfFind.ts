export interface PageTextItem {
  str: string;
  hasEOL?: boolean;
}

export interface PageTextSource {
  items: readonly PageTextItem[];
}

export interface PdfFindSpan {
  item: number;
  start: number;
  end: number;
}

export interface PdfFindMatch {
  page: number;
  index: number;
  runs: readonly PdfFindSpan[];
}

export interface PdfFindRun extends PdfFindSpan {
  matchIndex: number;
}

function foldChar(char: string): string {
  const folded = char.normalize("NFKC").toLocaleLowerCase();
  return folded.length === 1 ? folded : char.toLocaleLowerCase();
}

/**
 * Finds every case- and width-insensitive occurrence of `query` on a PDF page's text runs,
 * including phrases split across adjacent runs or line breaks.
 */
export function findInPageText(
  page: number,
  source: PageTextSource,
  query: string,
  startIndex: number,
): PdfFindMatch[] {
  const needle = query.trim().normalize("NFKC").toLocaleLowerCase();
  if (needle === "") return [];

  const chars: string[] = [];
  const origins: ({ item: number; offset: number } | null)[] = [];

  for (let item = 0; item < source.items.length; item++) {
    const entry = source.items[item];
    if (!entry) continue;
    const text = entry.str;
    for (let offset = 0; offset < text.length; offset++) {
      chars.push(foldChar(text[offset] ?? ""));
      origins.push({ item, offset });
    }
    if (entry.hasEOL && text.length > 0 && !/\s$/.test(text)) {
      const next = source.items[item + 1]?.str ?? "";
      if (next.length > 0 && !/^\s/.test(next)) {
        chars.push(" ");
        origins.push(null);
      }
    }
  }

  const haystack = chars.join("");
  const matches: PdfFindMatch[] = [];
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) break;
    const end = at + needle.length;
    const runs: PdfFindSpan[] = [];
    for (let pos = at; pos < end; pos++) {
      const origin = origins[pos];
      if (!origin) continue;
      const prev = runs.at(-1);
      if (prev && prev.item === origin.item && prev.end === origin.offset) {
        prev.end = origin.offset + 1;
      } else {
        runs.push({ item: origin.item, start: origin.offset, end: origin.offset + 1 });
      }
    }
    if (runs.length > 0) {
      matches.push({ page, index: startIndex + matches.length, runs });
    }
    from = at + Math.max(1, needle.length);
  }
  return matches;
}

/** Picks the first match at or after `currentPage`, wrapping to 0 if all matches precede it. */
export function firstMatchFromPage(matches: readonly PdfFindMatch[], currentPage: number): number {
  if (matches.length === 0) return -1;
  const ahead = matches.findIndex((match) => match.page >= currentPage);
  return ahead === -1 ? 0 : ahead;
}

/** Groups match spans by 1-based page number for rendering inside each PDF page's text layer. */
export function findRunsByPage(matches: readonly PdfFindMatch[]): Map<number, PdfFindRun[]> {
  const byPage = new Map<number, PdfFindRun[]>();
  for (const match of matches) {
    const list = byPage.get(match.page) ?? [];
    for (const run of match.runs) {
      list.push({ ...run, matchIndex: match.index });
    }
    byPage.set(match.page, list);
  }
  return byPage;
}
