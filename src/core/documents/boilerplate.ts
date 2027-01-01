/**
 * Running headers, footers and page numbers: lines at the top or the bottom of
 * many pages of a PDF, the same on each but for the page's own number, which
 * goes up with the pages. A line whose other figures differ is the page's own
 * text ("Total 1,204.50" at the foot of every invoice). They are removed from
 * each page before the pages are joined, so a sentence that runs across a page
 * break reads on without them, and one whose words stand nowhere else is still
 * read once (#5198). Processing removes them before building Passages and stores
 * the pages as they are then (see `document_pages`), and the Citation check
 * reads those stored pages: both join the same text. Pure: it runs in the
 * processing worker and in tests.
 */
import { normaliseText } from "../../shared/text";
import { cutUnit } from "../../shared/units";
import type { PageText } from "./passages";

export interface BoilerplateParameters {
  /** How many lines at each end of a page may be header or footer lines. */
  edgeLines: number;
  /** A line is boilerplate when it repeats at a page's edge on at least this many pages… */
  minPages: number;
  /** …and on at least this share of the pages that have text. */
  minShare: number;
  /** Longer lines are body text, never a header or a footer. In normalised characters. */
  maxLineLength: number;
}

/**
 * Not tuned by an evaluation yet: chosen on the sample PDFs, whose running
 * headers repeat on most pages and whose page numbers are a line of their own.
 */
export const BOILERPLATE_PARAMETERS: BoilerplateParameters = {
  edgeLines: 4,
  minPages: 3,
  minShare: 0.3,
  maxLineLength: 200,
};

const ROMAN_NUMERAL = /^[ivxlcdm]+\.?$/;
const ROMAN_DIGITS: Readonly<Record<string, number>> = {
  i: 1,
  v: 5,
  x: 10,
  l: 50,
  c: 100,
  d: 500,
  m: 1000,
};

/** The least pages one running line stands on, chapter by chapter. */
const LEAST_REPEATS = 3;
/** How many pages on that hold the line it is compared with: a table's figure may stand between. */
const PAGES_COMPARED = 2;

function romanNumber(text: string): number {
  const digits = [...text.replace(".", "")].map((digit) => ROMAN_DIGITS[digit] ?? 0);
  return digits.reduce(
    (sum, digit, at) => (digit < (digits[at + 1] ?? 0) ? sum - digit : sum + digit),
    0,
  );
}

/** Stands for a number in a line's words. */
const NUMBER = "\u0000";

/** A line at a page's edge: its words with every number as NUMBER, and its numbers in order. */
interface EdgeLine {
  page: number;
  words: string;
  numbers: number[];
  /** Its numbers that go up with the pages; null until it is found to repeat. */
  counting: Set<number> | null;
  /** Its numbers a line beside it has too, so no page's own: a chapter's, a year. */
  still: Set<number>;
}

/** Null for an empty or a long line. */
function edgeLineOf(line: string, page: number, maxLength: number): EdgeLine | null {
  const normalised = normaliseText(line).toLowerCase();
  if (!normalised || normalised.length > maxLength) return null;
  if (ROMAN_NUMERAL.test(normalised))
    return {
      page,
      words: NUMBER,
      numbers: [romanNumber(normalised)],
      counting: null,
      still: new Set(),
    };
  return {
    page,
    words: normalised.replace(/\p{N}+/gu, NUMBER),
    numbers: (normalised.match(/\p{N}+/gu) ?? []).map(Number),
    counting: null,
    still: new Set(),
  };
}

/**
 * Marks two lines of the same words as one running line, when each number is the same in both or
 * goes up with the pages: by one a page, or by two where a sheet holds two pages.
 */
function compare(one: EdgeLine, next: EdgeLine): void {
  const pages = next.page - one.page;
  const steps = one.numbers.map((number, at) => (next.numbers[at] ?? Number.NaN) - number);
  const counting = steps.flatMap((step, at) => (step === 0 ? [] : [at]));
  const step = steps[counting[0] ?? 0] ?? 0;
  if (counting.some((at) => steps[at] !== step)) return;
  if (step !== 0 && step !== pages && !(step === 2 * pages && counting.length > 1)) return;
  for (const line of [one, next]) {
    line.counting = new Set([...(line.counting ?? []), ...counting]);
    for (const [at, each] of steps.entries()) if (each === 0) line.still.add(at);
  }
}

/** What a running line says apart from the page's own number. */
const saidBy = ({ words, numbers, counting, still }: EdgeLine): string => {
  let at = 0;
  return words.replaceAll(NUMBER, () => {
    const index = at++;
    return counting?.has(index) && !still.has(index) ? NUMBER : `${numbers[index]}`;
  });
};

/** A running line that is only the page's number: "- 3 -", "Page 3 of 40", "第 3 页 共 40 页". */
const ONLY_NUMBERS = /^(?:page|p|of|第|页|頁|共|[^\p{L}])*$/u;
const isOnlyNumber = (line: EdgeLine): boolean =>
  (line.counting?.size ?? 0) > 0 && ONLY_NUMBERS.test(line.words);

/** Words and figures alone, so that a title set over two lines reads as its running line does. */
export const wordsAlone = (text: string): string => {
  // At these breaks neither side can join a word or remove the space between them.
  const parts = text.split(
    /(?<=[\x21-\x2c\x2e-\x7e\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u00ff\u2018\u2019\u201c\u201d\u2022\u2026])[ \t\u00a0]*\r?\n[ \t\u00a0]*(?=[\x21-\x2c\x2e-\x7e\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u00ff\u2018\u2019\u201c\u201d\u2022\u2026])/u,
  );
  const comparable = parts.map((part) => {
    // These characters retain their word boundaries when normalised.
    const plain =
      /^[\t\r\n\x20-\x7e\u00a0\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u00ff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026]*$/u.test(
        part,
      ) && !/[-\u2013\u2014][ \t\u00a0]*[\r\n]/u.test(part);
    return plain ? part : normaliseText(part);
  });
  const words =
    comparable
      .join(" ")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return ` ${words.join(" ")} `;
};

/** The running lines among the lines at the pages' edges. */
function runningLines(lines: readonly EdgeLine[], needed: number): Set<EdgeLine> {
  const byWords = Map.groupBy(lines, (line) => line.words);
  const running = new Set<EdgeLine>();
  for (const same of byWords.values()) {
    const byPage = [...Map.groupBy(same, (line) => line.page).values()];
    if (byPage.length < needed) continue;
    byPage.forEach((own, at) => {
      for (const later of byPage.slice(at + 1, at + 1 + PAGES_COMPARED))
        for (const one of own) for (const next of later) compare(one, next);
    });
    const repeated = same.filter((line) => line.counting !== null);
    const pagesOf = (each: readonly EdgeLine[]) => new Set(each.map((line) => line.page)).size;
    if (pagesOf(repeated) < needed) continue;
    for (const said of Map.groupBy(repeated, saidBy).values())
      if (pagesOf(said) >= LEAST_REPEATS) for (const line of said) running.add(line);
  }
  return running;
}

/** The non-empty lines at each end of a page, by index: up to `count` from the top and from the bottom. */
function edgesOf(lines: readonly string[], count: number): number[] {
  const filled = lines.flatMap((line, at) => (line.trim() !== "" ? [at] : []));
  if (filled.length <= count * 2) return filled;
  return [...filled.slice(0, count), ...filled.slice(-count)];
}

/** Whether a line is the "Page N" a deposition's printed lines are cited by. */
function isDepositionMarker(page: PageText, line: string): boolean {
  const match = /^Page\s+(\d+)$/i.exec(line.trim());
  if (!match) return false;
  const target = `deposition:page:${Number(match[1])}`;
  return (page.anchors ?? []).some(
    (anchor) =>
      anchor.target === target && page.text.slice(anchor.start, anchor.end).trim() === line.trim(),
  );
}

/** Whether a page's text stops inside a sentence, so that a line read before `next` would cut it. */
const stopsMidSentence = (text: string, next: string): boolean =>
  /[\p{L},，、-]\s*$/u.test(text) || (/[\p{N}%)）]\s*$/u.test(text) && /^\s*\p{Ll}/u.test(next));

/**
 * The pages without their running headers, footers and page numbers: lines,
 * peeled from each edge of a page inwards, that run at the edges of enough of
 * the Document's pages. Each stays on the first page where it cuts no sentence,
 * a page's own number aside, and a page made only of such lines keeps them.
 * Documents without pages are returned as they are.
 *
 * `starts`, when given, receives for each page it cuts where the kept text
 * begins in the page's own text, so a caller that holds offsets into it can
 * move them: a newline's offset is unchanged for a page kept whole.
 */
export function stripBoilerplate<Page extends PageText>(
  pages: readonly Page[],
  parameters: BoilerplateParameters = BOILERPLATE_PARAMETERS,
  starts?: number[],
): Page[] {
  const { edgeLines, minPages, minShare, maxLineLength } = parameters;
  const copy = () => pages.map((page) => ({ ...page }));
  // Only a PDF's pages have running headers and footers; slides, sections and rows don't.
  if (
    pages.length < minPages ||
    pages.some((page) => page.page === null || (page.kind ?? "page") !== "page")
  ) {
    return copy();
  }

  const split = pages.map((page) => page.text.split("\n"));
  const withText = split.filter((lines) => lines.some((line) => line.trim() !== "")).length;
  const needed = Math.max(minPages, Math.ceil(withText * minShare));

  const edges = split.map((lines, index) => {
    const own = new Map<number, EdgeLine>();
    for (const at of edgesOf(lines, edgeLines)) {
      const line = edgeLineOf(lines[at] as string, pages[index]?.page ?? 0, maxLineLength);
      if (line) own.set(at, line);
    }
    return own;
  });
  const running = runningLines(
    edges.flatMap((own) => [...own.values()]),
    needed,
  );
  if (running.size === 0) return copy();

  const kept = split.map((lines, index) => {
    const page = pages[index] as Page;
    const runs = (at: number) => {
      const line = edges[index]?.get(at);
      return line !== undefined && running.has(line) && !isDepositionMarker(page, lines[at] ?? "");
    };
    let start = 0;
    let end = lines.length;
    for (let peeled = 0; start < end && peeled < edgeLines; start++) {
      if (lines[start]?.trim() === "") continue;
      if (!runs(start)) break;
      peeled++;
    }
    for (let peeled = 0; end > start && peeled < edgeLines; end--) {
      if (lines[end - 1]?.trim() === "") continue;
      if (!runs(end - 1)) break;
      peeled++;
    }
    // A page with nothing but such lines keeps them: they may be all it says ("Page 3 of 40").
    return start < end
      ? { start, end, whole: false }
      : { start: 0, end: lines.length, whole: true };
  });

  const readOnce = pages.map((): string[] => []);
  const texts = kept.map(({ start, end }, at) => (split[at] ?? []).slice(start, end).join("\n"));
  const midSentence = texts.map((each, at) => stopsMidSentence(each, texts[at + 1] ?? ""));
  let text: string | undefined;
  const places = edges.flatMap((own, index) =>
    [...own].flatMap(([at, line]) =>
      running.has(line) ? [{ index, at, said: saidBy(line), line }] : [],
    ),
  );
  for (const same of Map.groupBy(places, (place) => place.said).values()) {
    const read = ({ index, at }: (typeof same)[number]) => {
      const { start = 0, end = 0 } = kept[index] ?? {};
      return start <= at && at < end;
    };
    const { line, said } = same[0] as (typeof same)[number];
    if (isOnlyNumber(line) || same.some(read)) continue;
    // A figure alone is the page's own, though the same figure stands elsewhere.
    if (/\p{L}/u.test(said)) {
      text ??= wordsAlone(texts.join("\n"));
      if (text.includes(wordsAlone(said))) continue;
    }
    const cuts = ({ index, at }: (typeof same)[number]) => {
      const { start = 0 } = kept[index] ?? {};
      const before = at < start ? index - 1 : index;
      const last = index === pages.length - 1 && at >= start;
      return !last && midSentence[before] === true;
    };
    const { index, at } = same.find((place) => !cuts(place)) ?? (same[0] as (typeof same)[number]);
    const { start, end } = kept[index] as (typeof kept)[number];
    kept[index] = { start: Math.min(start, at), end: Math.max(end, at + 1), whole: false };
    readOnce[index]?.push(split[index]?.[at]?.trim() ?? "");
  }

  return pages.map((page, index) => {
    const lines = split[index] as string[];
    const { start, end, whole } = kept[index] as (typeof kept)[number];
    if (whole) return { ...page };
    const text = lines.slice(start, end).join("\n");
    // Where what is kept starts in the page's text, so a scanned page's anchors move with it.
    const from = lines.slice(0, start).reduce((sum, line) => sum + line.length + 1, 0);
    const leading = text.length - text.trimStart().length;
    if (starts) starts[index] = from + leading;
    const cut = cutUnit(page, from + leading, from + text.trimEnd().length);
    const own = readOnce[index] ?? [];
    return own.length > 0 ? { ...cut, label: { ...cut.label, running: own } } : cut;
  });
}
