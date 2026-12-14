/**
 * The shape of a reference list's entry (#4244), which a sentence that names an author and a year
 * doesn't have: its parts after the authors, and the way its list numbers it. Read by
 * ./referenceList, so the lookup and a Check's sentences read the same entries.
 */

/** "[12]", "12." or "12)", with or without a space after it, but not a DOI's "10.1016". */
export const NUMBER_START = /^(?:\[\d{1,3}\]|\d{1,3}[.)](?!\d))/;
/** What an author list goes on with after an initial's dot: "Vaswani, N", "Shazeer", "and Hinton, G". */
export const AUTHORS_GO_ON =
  /^(?:(?:and|&)\s+)?(?:\p{Lu}[\p{L}'’-]*(?:,\s*\p{Lu}\b\.?|$)|\p{Lu}[\p{L}'’-]*,\s*(?:and\s+)?\p{Lu}\b)/u;
/**
 * Where a part of an entry ends, by its shape (#4244): a full stop, one before Chinese with no
 * space as CNKI writes it, a closing quotation mark, or a bracket such as "[J]" or "[Doctoral
 * dissertation]", none of which a sentence runs on through.
 */
const SHAPE_PART_END =
  /[.。．]\s+|[。．](?=\S)|\.(?=\p{Script=Han})|(?<=\p{Lu}\.):\s+|(?<=[”"’'])[,.]\s*|(?<=[.,][”"’'])\s+|\s*(?=\[[^\]\s][^\]]*\])/u;
/** A piece that ends in an initial, after which an author list can go on: "Vaswani, N". */
const INITIAL_END = /(?:^|[\s.,&-])\p{Lu}$/u;

/** The parts after an entry's authors that hold words, a year or a date in brackets left out. */
export function partsAfterAuthors(text: string): string[] {
  const [first = "", ...rest] = text
    .split(SHAPE_PART_END)
    .map((part) => part.trim())
    .filter(Boolean);
  const parts: string[] = [];
  let previous = first;
  for (const part of rest) {
    if (parts.length > 0 || !INITIAL_END.test(previous) || !AUTHORS_GO_ON.test(part)) {
      parts.push(part);
    }
    previous = part;
  }
  return parts.filter((part) => /[\p{L}\p{N}]/u.test(part) && !/^\(.*\)[.,;:]?$/u.test(part));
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
