/**
 * The shape of a reference list's entry (#4244), which a sentence that names an author and a year
 * doesn't have: its parts after the authors, and the way its list numbers it. Read by
 * ./referenceList to confirm an entry before a Check leaves it out; the lookup reads every entry.
 */

/** "[12]", "12." or "12)", with or without a space after it, but not a DOI's "10.1016". */
export const NUMBER_START = /^(?:\[\d{1,3}\]|\d{1,3}[.)](?!\d))/;
const PARTICLES = "(?:(?:van|von|de|der|den|du|da|di|del|della|le|la|ten|ter)\\s+)*";
const NAME = "\\p{Lu}[\\p{L}'’-]+";
/** How an entry starts with its authors, as styles write them; not "However, the" or "We thank". */
export const ENTRY_START = new RegExp(
  [
    // "Maas, Andrew L", "Tieleman, T.", "Amari, Shun-Ichi.", "van der Maaten, L."
    `^${PARTICLES}${NAME},\\s+(?:\\p{Lu}\\.|${NAME}(?:,|\\.|\\s+\\p{Lu}\\b|\\s+and\\b))`,
    // "A. Vaswani", "J.-P. Sartre"
    `^\\p{Lu}\\.(?:[\\s-]?\\p{Lu}\\.)*\\s+${PARTICLES}${NAME}`,
    // "Diederik P. Kingma", not "Jane Doe and"
    `^${NAME}\\s+(?:\\p{Lu}\\.\\s*)+${PARTICLES}${NAME}`,
    // "Smith J,", "SMITH JA."
    `^${PARTICLES}${NAME}\\s+\\p{Lu}{1,3}[,.]`,
    // "OpenAI. (2022).", "World Health Organization (2020)."
    `^(?:${NAME}\\s+){0,5}${NAME}\\.?\\s*\\((?:1[5-9]|20)\\d\\d[a-z]?\\)\\.`,
    // "张三,", "周志华.", "中华人民共和国国家统计局."
    "^\\p{Script=Han}{2,4}[,，.。、]|^\\p{Script=Han}{5,30}\\.",
  ].join("|"),
  "u",
);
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
