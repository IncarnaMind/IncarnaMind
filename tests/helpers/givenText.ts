/** What a made file of sentences and tables holds against what the core says it read, line by line. */
import type { CitationLocation, Core, DocumentText } from "../../src/core";
import { LIST_NUMBER_END } from "../../src/shared/listNumbers";
import type { SentLanguage } from "./sentWords";

/** A line as the file shows it: a paragraph's, or a table row's with its cells a tab apart. */
export interface GivenLine {
  text: string;
  how: string;
  /** Where it stands: the headings above it, a slide's number, or a line's. */
  at: string;
  /** For each column of a table's row that holds a figure, the words that head it. */
  heads?: readonly (readonly string[])[];
}

export interface GivenText {
  bytes: Buffer;
  language: SentLanguage;
  lines: GivenLine[];
  /** What the app says it doesn't read: deleted words, a header, a field's instruction. */
  leftOut: { text: string; how: string }[];
}

export interface TextFinding {
  fault: string;
  how: string;
  where: string;
  given: string;
  read: string;
}

type Page = DocumentText["pages"][number];
/** A line without what only its format writes between a table's cells. */
export type Normal = (line: string) => string;
const same: Normal = (line) => line;
interface ReadLine {
  text: string;
  raw: string;
  page: Page;
  at: string;
}

export const FIGURES = /\d[\d,.]*\d|\d/g;
const figuresOf = (text: string): readonly string[] => text.match(FIGURES) ?? [];
/** The one figure no other line has: the longest it holds. */
const ownFigure = (text: string) =>
  figuresOf(text).reduce((longest, each) => (each.length > longest.length ? each : longest), "");
const plain = (text: string) => text.replaceAll(LIST_NUMBER_END, " ");

function whereOf(page: Page, line: number): string {
  const { label, kind } = page;
  if (kind === "slide") return `${page.page}`;
  if (kind === "lines") return `${(label?.from ?? 1) + line}`;
  if (label?.notes) return "notes";
  return (label?.path ?? []).map(plain).join(" > ");
}

const readLines = (pages: readonly Page[], normal: Normal): ReadLine[] =>
  pages.flatMap((page) =>
    page.text.split("\n").flatMap((line, at) => {
      const text = normal(plain(line));
      return text.trim() === "" ? [] : [{ text, raw: line, page, at: whereOf(page, at) }];
    }),
  );

export function lineFindings(
  { lines: given, leftOut }: Pick<GivenText, "lines" | "leftOut">,
  pages: readonly Page[],
  normal: Normal = same,
): TextFinding[] {
  const found: TextFinding[] = [];
  const lines = given.map((line) => ({ ...line, text: normal(line.text) }));
  const say = (fault: string, { how, at, text }: GivenLine, read: string) =>
    found.push({ fault, how, where: at, given: text, read });
  const read = readLines(pages, normal);
  const used = new Set<number>();
  const placed: { line: GivenLine; index: number }[] = [];
  const times = (text: string) => lines.filter((line) => line.text === text).length;
  for (const line of lines) {
    const alike = read.flatMap((each, index) => (each.text === line.text ? [index] : []));
    const free = alike.filter((index) => !used.has(index));
    const here = free.find((index) => read[index]?.at === line.at) ?? free[0];
    if (here !== undefined) {
      used.add(here);
      placed.push({ line, index: here });
      const at = read[here]?.at ?? "";
      if (at !== line.at) say("wrong place", line, at);
      if (alike.length > times(line.text)) say("doubled", line, `${alike.length} times`);
      if (times(line.text) === 1) for (const index of alike) used.add(index);
      continue;
    }
    const figure = ownFigure(line.text);
    const holding = read.findIndex(
      (each) => each.text.includes(line.text) || figuresOf(each.text).includes(figure),
    );
    const near =
      holding >= 0 ? holding : read.findIndex((each) => figure && each.text.includes(figure));
    if (near < 0) say("lost", line, "");
    else {
      used.add(near);
      say(
        read[near]?.text.includes(line.text) ? "joined" : "changed",
        line,
        read[near]?.text ?? "",
      );
    }
  }
  let last = -1;
  // A comment stands after the part of its section it is anchored in, however the section is split.
  for (const { line, index } of placed.filter(({ line }) => line.how !== "comment")) {
    if (index < last) say("out of order", line, read[index]?.text ?? "");
    last = Math.max(last, index);
  }
  for (const [index, each] of read.entries())
    if (!used.has(index))
      found.push({ fault: "extra", how: "", where: each.at, given: "", read: each.text });
  const again = new Set(lines.flatMap(({ text }) => figuresOf(text)));
  for (const { text, how } of leftOut) {
    if (again.has(text)) continue;
    // "67,000" also ends the longer figure "57,567,000".
    const said = read.find((each) =>
      each.text.replaceAll(/\d{1,3}(?:,\d{3}){2,}(?!\d)/g, "").includes(text),
    );
    if (said)
      found.push({
        fault: "read though left out",
        how,
        where: said.at,
        given: text,
        read: said.text,
      });
  }
  return found;
}

/** A figure of a table keeps the words that head its column, in its block's text or in its label. */
export function headFindings(
  lines: readonly GivenLine[],
  pages: readonly Page[],
  normal: Normal = same,
): TextFinding[] {
  const read = readLines(pages, normal);
  return lines.flatMap((line) =>
    (line.heads ?? []).flatMap((heads, column) => {
      const text = normal(line.text);
      const own = read.find((each) => each.text === text);
      if (!own || heads.length === 0) return [];
      const above = read
        .filter((each) => each.page === own.page)
        .slice(0, read.filter((each) => each.page === own.page).indexOf(own))
        .map((each) => each.text.split("\t"));
      const labelled = (own.page.label?.tables ?? []).filter((table) =>
        table.rows.some((row) => normal(row.join("\t")) === text),
      );
      return heads
        .filter(
          (head, at) =>
            // A heading over several columns stands in the first of them.
            !above.some((cells) =>
              at === heads.length - 1
                ? cells[column] === head
                : cells.slice(0, column + 1).includes(head),
            ) && !labelled.some((table) => plain(table.headings[column] ?? "").includes(head)),
        )
        .map((head) => ({
          fault: "no column label",
          how: line.how,
          where: line.at,
          given: line.text,
          read: `${head}: ${labelled.map((table) => table.headings.join(" | ")).join(" ;; ")}`,
        }));
    }),
  );
}

const tight = (text: string) =>
  text
    .replace(/^#+\t/, "")
    .normalize("NFKC")
    .replace(/[\s|]+/g, "");

export async function openedFindings(
  core: Core,
  documentId: string,
  given: readonly GivenLine[],
  picked: readonly GivenLine[],
  pages: readonly Page[],
  isAt: (location: CitationLocation, line: GivenLine) => boolean,
  normal: Normal = same,
): Promise<TextFinding[]> {
  const found: TextFinding[] = [];
  const read = readLines(pages, normal);
  for (const line of picked) {
    const own = read.find((each) => each.text === normal(line.text));
    if (!own) continue;
    const say = (fault: string, text: string) =>
      found.push({ fault, how: line.how, where: line.at, given: line.text, read: text });
    const cited = await core.citeSelection({
      documentId,
      parts: [{ unit: own.page.page, text: own.raw }],
    });
    if (cited.check !== "found" || !cited.location || !isAt(cited.location, line))
      say("place", `selected: ${cited.check} ${JSON.stringify(cited.location)}`);
    const words = line.text.replaceAll("\t", " ");
    const passages = await core.searchPassages(words, {
      mode: "keyword",
      documentIds: [documentId],
      limit: 20,
    });
    const holds = passages.find((passage) =>
      passage.text.split("\n").some((each) => each.trim() === own.raw.trim()),
    );
    if (!holds) {
      say("not found", `${passages.length} Passages`);
      continue;
    }
    const citation = await core.citePassage({ passageId: holds.passageId, text: words });
    // The words cited can stand in another line too: a heading in the list of contents.
    const alike = given.filter(({ text }) => tight(text).includes(tight(citation?.quote ?? "")));
    const { location = null } = citation ?? {};
    if (citation?.check !== "found" || !location || !alike.some((each) => isAt(location, each)))
      say(
        "place",
        `quoted: ${citation?.check} ${JSON.stringify([citation?.quote, citation?.location])}`,
      );
  }
  return found;
}
