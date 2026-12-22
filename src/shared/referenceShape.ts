/**
 * The shape of a reference list's entry (#4244), which a sentence that names an author and a year
 * doesn't have: its parts after the authors, and the way its list numbers it. Read by
 * ./referenceList to confirm an entry before a Check leaves it out; the lookup reads every entry.
 */

/** "[12]", "12." or "12)", with or without a space after it, but not a DOI's "10.1016". */
export const NUMBER_START = /^(?:\[\d{1,3}\]|\d{1,3}[.)](?!\d))/;
/** What an author list goes on with after an initial's dot: "Vaswani, N", "Shazeer", "and Hinton, G". */
export const AUTHORS_GO_ON =
  /^(?:(?:and|&)\s+)?(?:\p{Lu}[\p{L}'’-]*(?:,\s*\p{Lu}\b\.?|$)|\p{Lu}[\p{L}'’-]*,\s*(?:and\s+)?\p{Lu}\b)/u;
/**
 * Where a part of an entry ends, by its shape (#4244): a full stop, one before Chinese with no
 * space as CNKI writes it, a title's question or exclamation mark, a closing quotation mark, or a
 * bracket such as "[J]" or "[Doctoral dissertation]", none of which a sentence runs on through.
 * Not "。", which ends a Chinese sentence: GB/T 7714 writes "." or "．" between an entry's parts.
 */
const SHAPE_PART_END =
  /[.．]\s+|．(?=\S)|\.(?=\p{Script=Han})|[?!]\s+|[？！]\s*|(?<=\p{Lu}\.):\s+|(?<=[”"’'])[,.]\s*|(?<=[.,][”"’'])\s+|\s*(?=\[[^\]\s][^\]]*\])/u;
/** A piece that ends in an initial, after which an author list can go on: "Vaswani, N". */
const INITIAL_END = /(?:^|[\s.,&-])\p{Lu}$/u;
/** Pieces of an author list `AUTHORS_GO_ON` doesn't read: "et al", "Smith and K" of "J. Smith and K. Jones". */
const MORE_AUTHORS = /^(?:et al|\p{Lu}[\p{L}'’-]*,?\s+(?:and|&)\s+\p{Lu})$/u;
/** A part that is only a year or a date, in brackets or not: "(2001)", "(n.d.)", "2025", "n.d". */
const YEAR_ALONE = /^(?:\(.*\)|(?:1[5-9]|20)\d\d[a-z]?|n\.\s?d\.?)[.,;:]?$/u;
/** A year in brackets going straight on into words, as "Smith, J. (2025) reported" or "张三 (2025) 报告称" does. */
const YEAR_RUNS_ON = /\((?:1[5-9]|20)\d\d[a-z]?\)\s*[\p{Ll}\p{Script=Han}]/u;
/**
 * An author as a sentence names one: "J. Smith". Not "John A. Smith", which reads as a one-author
 * AMA or Vancouver entry does, "Cole M. Harbour dredging survey.": the model's answer tells those.
 */
const AUTHOR = "(?:\\p{Lu}\\.[\\s-]*)+\\p{Lu}[\\p{L}'’-]+";
/** Authors going straight on into words: "J. Smith reported", "J. Smith and K. Jones reported". */
const NAME_RUNS_ON = new RegExp(
  `^(?:${AUTHOR}(?:,\\s*(?:and\\s+)?|\\s+(?:and|&)\\s+))*${AUTHOR}\\s+(?!(?:and|et al)\\b)\\p{Ll}`,
  "u",
);

/** The parts after an entry's authors that hold words, a year or a date alone left out. */
function partsAfterAuthors(text: string): string[] {
  const [first = "", ...rest] = text
    .split(SHAPE_PART_END)
    .map((part) => part.trim())
    .filter(Boolean);
  const parts: string[] = [];
  let previous = first;
  for (const part of rest) {
    const authors =
      INITIAL_END.test(previous) && (AUTHORS_GO_ON.test(part) || MORE_AUTHORS.test(part));
    if (parts.length > 0 || !authors) parts.push(part);
    previous = part;
  }
  return parts.filter((part) => /[\p{L}\p{N}]/u.test(part) && !YEAR_ALONE.test(part));
}

/**
 * Whether a line's names, or its year in brackets, go straight on into words as a sentence's do
 * (#4244): "J. Smith reported", "Smith, J. (2025) reported", "张三, 李四 (2025) 报告称".
 */
export const runsOnAsSentence = (text: string): boolean =>
  YEAR_RUNS_ON.test(text) || NAME_RUNS_ON.test(text);

/**
 * Whether a line has an entry's parts (#4244): two after its authors, the first not going on from
 * the names in lower case, as "Smith, J. reviewed" does. A sentence of two, or one with an
 * abbreviation, still has an entry's parts after "(2025).": the model's answer tells those.
 */
export const hasEntryParts = (text: string): boolean => {
  const parts = partsAfterAuthors(text);
  return parts.length >= 2 && !/^\p{Ll}/u.test(parts[0] ?? "");
};

/** Where a Block an entry goes on into parts: at each stop, comma or colon, but not at "。". */
const REST_PART_END = /[.,;:，；：．]+\s*/u;
const MONTH = "(?:Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sept?|Oct|Nov|Dec)[a-z]*";
/** A part that is only a year, a date, a volume or pages: "2001", "May 5", "8(1)", "10-22 (2001)", "pp". */
const NUMBERS_ALONE = new RegExp(
  `^(?:(?:pp?|pages?|vol|no|${MONTH})\\b|[\\d\\s()[\\]–—-])+$`,
  "iu",
);
/** A volume with its issue, or pages: "8(1)", "10-22". */
const VOLUME_OR_PAGES = /\d\s*(?:\(\d|[-–—]\s*\d)/u;
/** A DOI, an arXiv number or a web address that ends a Block as a part of its own. */
const IDENTIFIER_END =
  /(?:^|[.,;:]\s*)(?:arxiv preprint\s+)?(?:https?:\/\/|doi\b|arxiv\b|abs\/|10\.\d{4})\S*(?:\s+\S+)?$/iu;
/** The words a name of a journal, a publisher or a place writes in lower case. */
const SMALL_WORD = /^(?:a|an|and|at|by|de|der|des|du|et|for|für|in|la|of|on|the|to|und|with|&)$/u;
/** A Block broken off inside a part: "Berlin:", "14(2)," or a hyphen. */
const LEFT_OPEN = /[,;:，；：&–—-]$/u;

/** The capitalised words of a part that is a name, "Journal of Maritime" 2; 0 for any other part. */
function namedIn(part: string): number {
  const words = part.split(/\s+/u);
  const capitals = words.filter((word) => /^\p{Lu}/u.test(word)).length;
  return words.every((word) => SMALL_WORD.test(word) || /^[\p{Lu}\d]/u.test(word)) ? capitals : 0;
}

/**
 * Whether a Block reads as the rest of the entry `previous` breaks off (#4244), not as a sentence
 * between two entries: it ends in a DOI, an arXiv number or a web address, in a volume or pages, or
 * in the name of a journal, a publisher or a place, a year after it or not. One name alone, "Yes."
 * as much as "Springer.", is the rest of an entry only where one of the two breaks off at it.
 */
export function goesOnAsEntry(previous: string, text: string): boolean {
  if (/。$/u.test(text) || runsOnAsSentence(text)) return false;
  if (IDENTIFIER_END.test(text)) return true;
  const parts = text.split(REST_PART_END).filter(Boolean);
  const lastWords = parts.findLastIndex((part) => !NUMBERS_ALONE.test(part));
  const numbers = parts.slice(lastWords + 1);
  if (lastWords < 0 || numbers.some((part) => VOLUME_OR_PAGES.test(part))) return true;
  const broken = numbers.length > 0 || LEFT_OPEN.test(previous) || /[,，]$/u.test(text);
  if (/^\p{Script=Han}+$/u.test(parts[lastWords] ?? "")) return broken;
  let names = 0;
  for (const part of parts.slice(0, lastWords + 1).reverse()) {
    const named = namedIn(part);
    if (named === 0) break;
    names += named;
  }
  return names >= 2 || (names === 1 && broken);
}

/** "[]", "." or ")": how a numbered entry is numbered. */
const numberingOf = (text: string) => NUMBER_START.exec(text)?.[0].replace(/\d/g, "") ?? null;

/** The numbered entries numbered otherwise than most of their list: "1. Recommendation" after "[2]". */
export function outOfNumbering<T extends { list: number; text: string }>(
  entries: readonly T[],
): Set<T> {
  const numberings = new Map<number, Map<string, number>>();
  for (const { list, text } of entries) {
    const numbering = numberingOf(text);
    if (numbering === null) continue;
    const counted = numberings.get(list) ?? new Map<string, number>();
    counted.set(numbering, (counted.get(numbering) ?? 0) + 1);
    numberings.set(list, counted);
  }
  const listNumbering = (list: number) => {
    let most: [string, number] | undefined;
    for (const each of numberings.get(list) ?? []) if (!most || each[1] > most[1]) most = each;
    return most?.[0];
  };
  return new Set(
    entries.filter(({ list, text }) => {
      const numbering = numberingOf(text);
      return numbering !== null && numbering !== listNumbering(list);
    }),
  );
}
