/**
 * The numbers a sentence cites its sources by, and the entries of its own reference list they stand
 * for (#5143): "[14]", "[3, 5–7]", "[3]–[5]", "［12］" or a raised ¹².
 */
import { withoutInertBrackets } from "./inertBrackets";
import { DOI_IN_TEXT, type ParsedReference, titleOf, yearOf } from "./referenceList";
import { NUMBER_START } from "./referenceShape";

const DASH = "[-‐‑–—−~～]";
const ONE = `\\d{1,3}(?:\\s?${DASH}\\s?\\d{1,3})?`;
const PAGE = "(?:\\s?[,，:：]\\s?(?:pp?\\.|第)[^\\]］】]{1,20})?";
const BRACKET = `[\\[［【]\\s?${ONE}(?:\\s?[,，、;；]\\s?${ONE})*${PAGE}\\s?[\\]］】]`;
const BRACKETED = new RegExp(`${BRACKET}(?:\\s?(?:${DASH}|[,，、;；])?\\s?${BRACKET})*`, "gu");
const RAISED_ONE = "[⁰¹²³⁴-⁹]{1,3}";
const RAISED = new RegExp(
  `(?<=\\p{L}{3}|\\p{Script=Han}|[.,;:!?%)”"’'。，；：！？）》]|\\bal\\.)${RAISED_ONE}(?:\\s?(?:${DASH}|⁻|[,，、])\\s?${RAISED_ONE})*(?![⁰¹²³⁴-⁹])`,
  "gu",
);
/** A power of a unit written out, "metres²" or "千米²". */
const UNIT_BEFORE = /(?:met(?:re|er)s?|feet|foot|inch(?:es)?|miles?|yards?|米|尺|寸|里)$/iu;
/** A range of values: "95% CI [2, 8]". */
const INTERVAL_BEFORE = /(?:\bCIs?|\bintervals?|\branges?|区间|范围)\s*[:：=(（,，]?\s*$/iu;
const LONGEST_RANGE = 30;

function opened(group: string): number[] {
  const numbers: number[] = [];
  for (const [, from, to] of group
    .normalize("NFKC")
    .replace(/[^\d\]]?\s?(?:pp?\.|第)[^\]】]*/gu, "")
    .replace(/[\]】]\s?[[【]/gu, ",")
    .replace(/[[\]【】\s]/gu, "")
    .matchAll(/(\d+)(?:[^\d,、;]+(\d+))?/gu)) {
    const first = Number(from);
    const last = to === undefined ? first : Number(to);
    if (first === 0 || last < first || last - first > LONGEST_RANGE) return [];
    for (let each = first; each <= last; each++) numbers.push(each);
  }
  return numbers;
}

/** Those `text` cites, each once, in order. None of a group that can't be a list's: "[0, 1]". */
export function numbersCited(said: string): number[] {
  const text = withoutInertBrackets(said);
  const groups = [
    ...[...text.matchAll(BRACKETED)].filter(
      ({ index }) => !INTERVAL_BEFORE.test(text.slice(0, index)),
    ),
    ...[...text.matchAll(RAISED)].filter(({ index }) => !UNIT_BEFORE.test(text.slice(0, index))),
  ];
  const numbers = groups.flatMap(([group]) => opened(group));
  return [...new Set(numbers)].sort((a, b) => a - b);
}

const DATED = /https?:\/\/|\bn\.\s?d\.|\bin press\b|\bforthcoming\b/iu;
const LONGEST = 160;
const AUTHORS = 40;

const squashed = (text: string) => text.replace(/\s+/gu, " ").trim();
const cut = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most).trimEnd()}…` : text;

/** An entry's first author, year and title, as it writes them. */
function shortened(entry: string): string {
  if (entry.length <= LONGEST) return entry;
  const title = titleOf(entry);
  const at = title ? entry.indexOf(title) : -1;
  const year = yearOf(entry);
  const said = at > AUTHORS ? `${cut(entry.slice(0, at), AUTHORS)} ${entry.slice(at)}` : entry;
  const kept = cut(said, LONGEST);
  return year === null || kept.includes(String(year)) ? kept : `${kept} (${year})`;
}

export interface NumberedEntry {
  number: number;
  /** All it says, its number left out. */
  text: string;
  entry: string;
  blockIds: readonly string[];
  /** Whether it says when or where it was published, as an item of any other numbered list needn't. */
  published: boolean;
}

/**
 * The entries of a reference list by their numbers, `drawn` those a list draws before a Block. None
 * when the numbers start again or repeat, as with a list for each chapter: which one a number
 * means can't be told.
 */
export function numberedEntries(
  entries: readonly ParsedReference[],
  drawn: (blockId: string) => string | undefined,
): ReadonlyMap<number, NumberedEntry> {
  const found: Pick<NumberedEntry, "number" | "text" | "blockIds">[] = [];
  for (const { blockIds, texts, shaped } of entries) {
    const words = squashed(texts.join(" "));
    const written = NUMBER_START.exec(words)?.[0];
    if (written !== undefined && !shaped) continue;
    const marker = written ?? drawn(blockIds[0] ?? "");
    const number = Number(/^\D{0,2}(\d{1,3})\D{0,2}$/u.exec(marker?.normalize("NFKC") ?? "")?.[1]);
    if (!number) continue;
    const text = squashed(words.slice(written?.length ?? 0));
    if (found.length > 0 && number <= (found.at(-1)?.number ?? 0)) return new Map();
    found.push({ number, text, blockIds });
  }
  return new Map(
    found.map((each) => [
      each.number,
      {
        ...each,
        entry: shortened(each.text),
        published:
          yearOf(each.text) !== null || DOI_IN_TEXT.test(each.text) || DATED.test(each.text),
      },
    ]),
  );
}
