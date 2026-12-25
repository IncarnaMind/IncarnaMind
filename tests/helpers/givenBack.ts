/** What a made workbook or CSV holds against what the core says it read, cell by cell. */
import type { Core, DocumentText } from "../../src/core";
import { columnName, repeatedLines } from "../../src/shared/units";
import type { CellPlace, GivenCell } from "./givenWorkbook";

export type Fault =
  | "lost"
  | "changed"
  | "doubled"
  | "joined"
  | "extra"
  | "row label"
  | "no column label"
  | "wrong column label"
  | "no group label"
  | "no row group"
  | "not worked out"
  | "not found"
  | "not named"
  | "place";

export interface Finding {
  fault: Fault;
  /** The cell's number format, or how its words are written. */
  how: string;
  where: string;
  given: string;
  read: string;
}

type Page = DocumentText["pages"][number];
/** The one line a cell's words are read as. */
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

interface ReadCells {
  /** By "sheet!row:column". */
  cells: Map<string, { text: string; page: Page; line: number }[]>;
}

function readCells(pages: readonly Page[]): ReadCells {
  const cells: ReadCells["cells"] = new Map();
  for (const page of pages) {
    const { sheet = "", rows = [], column = 0 } = page.label ?? {};
    page.text.split("\n").forEach((line, at) => {
      if (at < repeatedLines(page.label)) return;
      line.split("\t").forEach((text, offset) => {
        if (text.trim() === "") return;
        const key = `${sheet}!${rows[at] ?? 0}:${column + offset}`;
        cells.set(key, [...(cells.get(key) ?? []), { text: oneLine(text), page, line: at }]);
      });
    });
  }
  return { cells };
}

const keyOf = (cell: GivenCell) => `${cell.sheet}!${cell.row}:${cell.column}`;
const nameOf = (cell: GivenCell) => `${cell.sheet}!${columnName(cell.column)}${cell.row}`;

/** Every cell given, once, in its place and as the file shows it; and nothing the file doesn't show. */
export function cellFindings(given: readonly GivenCell[], pages: readonly Page[]): Finding[] {
  const found: Finding[] = [];
  const { cells } = readCells(pages);
  const say = (fault: Fault, cell: GivenCell, read: string) =>
    found.push({ fault, how: cell.how, where: nameOf(cell), given: cell.shown, read });
  const expected = new Set(given.map(keyOf));
  for (const cell of given) {
    if (cell.worked) {
      const ref = `${columnName(cell.column)}${cell.row}`;
      const known = pages.some(
        ({ label }) =>
          label?.sheet === cell.sheet && (label.worked?.[ref] || label.notWorked?.includes(ref)),
      );
      if (!known) say("not worked out", cell, "");
      continue;
    }
    const read = cells.get(keyOf(cell)) ?? [];
    const texts = read.map((each) => each.text);
    const shown = oneLine(cell.shown);
    if (read.length > 1) say("doubled", cell, texts.join(" | "));
    if (read.length === 0) say("lost", cell, "");
    else if (!texts.includes(shown))
      say((texts[0] ?? "").includes(shown) ? "joined" : "changed", cell, texts[0] ?? "");
  }
  for (const [key, read] of cells)
    if (!expected.has(key))
      found.push({ fault: "extra", how: "", where: key, given: "", read: read[0]?.text ?? "" });
  return found;
}

/**
 * A figure's row and column as a reader of its block meets them: its row's label on its own line,
 * and above it, in its column, the words that head it, with no other table's in between.
 */
export function labelFindings(given: readonly GivenCell[], pages: readonly Page[]): Finding[] {
  const found: Finding[] = [];
  const { cells } = readCells(pages);
  const readAt = (sheet: string, { row, column }: CellPlace) =>
    cells.get(`${sheet}!${row}:${column}`)?.[0]?.text;
  const headsOf = new Map<string, Set<string>>();
  for (const { sheet, columnHeads = [] } of given) {
    const heads = headsOf.get(sheet) ?? new Set();
    for (const head of columnHeads.slice(-1)) heads.add(readAt(sheet, head) ?? "");
    headsOf.set(sheet, heads);
  }
  for (const cell of given) {
    if (!cell.columnHeads || !cell.rowHead || !/\d/.test(cell.shown)) continue;
    const read = cells.get(keyOf(cell))?.[0];
    if (!read) continue;
    const say = (fault: Fault, text: string) =>
      found.push({ fault, how: cell.how, where: nameOf(cell), given: cell.shown, read: text });
    const lines = read.page.text.split("\n").map((line) => line.split("\t").map(oneLine));
    const first = read.page.label?.column ?? 0;
    const own = readAt(cell.sheet, cell.rowHead);
    if (own !== undefined && lines[read.line]?.[cell.rowHead.column - first] !== own)
      say("row label", (lines[read.line] ?? []).join(" | "));
    const above = lines.slice(0, read.line);
    const heads = [...cell.columnHeads];
    const head = readAt(cell.sheet, heads.pop() ?? cell.rowHead);
    const nearest = above
      .map((line) => line[cell.column - first] ?? "")
      .findLast((text) => headsOf.get(cell.sheet)?.has(text));
    if (nearest !== head)
      say(
        nearest === undefined ? "no column label" : "wrong column label",
        `${nearest}, not ${head}`,
      );
    if (cell.rowGroup) {
      const { row, column } = cell.rowGroup;
      const text = readAt(cell.sheet, cell.rowGroup);
      const lineOf = (read.page.label?.rows ?? []).indexOf(row);
      if (lineOf < 0 || lines[lineOf]?.[column - first] !== text) say("no row group", `${text}`);
    }
    for (const group of heads) {
      const text = readAt(cell.sheet, group);
      if (!above.some((line) => line[group.column - first] === text))
        say("no group label", `${text}`);
    }
  }
  return found;
}

/** The place a Citation of a cell opens, by the words a reader picks and by the words an AI quotes. */
export async function placeFindings(
  core: Core,
  documentId: string,
  picked: readonly GivenCell[],
  pages: readonly Page[],
): Promise<Finding[]> {
  const found: Finding[] = [];
  const { cells } = readCells(pages);
  for (const cell of picked) {
    const read = cells.get(keyOf(cell))?.[0];
    if (!read) continue;
    const say = (fault: Fault, text: string) =>
      found.push({ fault, how: cell.how, where: nameOf(cell), given: cell.shown, read: text });
    const atRow = (location: unknown) => {
      const {
        sheet = "",
        from = 0,
        to = 0,
      } = (location ?? {}) as {
        sheet?: string | null;
        from?: number;
        to?: number;
      };
      return (sheet ?? "") === cell.sheet && from === cell.row && to === cell.row;
    };
    const line = read.page.text.split("\n")[read.line] ?? "";
    const cited = await core.citeSelection({
      documentId,
      parts: [{ unit: read.page.page, text: line }],
    });
    if (cited.check !== "found" || !atRow(cited.location))
      say("place", `selected: ${cited.check} ${JSON.stringify(cited.location)}`);

    const label = cell.rowHead
      ? cells.get(`${cell.sheet}!${cell.rowHead.row}:${cell.rowHead.column}`)?.[0]?.text
      : "";
    const words = `${label ?? ""} ${read.text}`.trim();
    const passages = await core.searchPassages(words, {
      mode: "keyword",
      documentIds: [documentId],
      limit: 20,
    });
    const holds = passages.find((passage) =>
      passage.text
        .split("\n")
        .some(
          (each) =>
            each.split("\t").map(oneLine).join("\t").trim() ===
            line.split("\t").map(oneLine).join("\t").trim(),
        ),
    );
    if (!holds) {
      say("not found", `${passages.length} Passages`);
      continue;
    }
    const citation = await core.citePassage({ passageId: holds.passageId, text: words });
    if (citation?.check !== "found" || !atRow(citation.location))
      say("place", `quoted: ${citation?.check} ${JSON.stringify(citation?.location)}`);
  }
  return found;
}

/** What a workbook hides, against what the app names: its hidden sheets, and its rows hidden by hand. */
export function hiddenFindings(
  file: { hiddenSheets: readonly string[]; hiddenRows: Readonly<Record<string, number[]>> },
  named: readonly string[],
  pages: readonly Page[],
): Finding[] {
  const rows = (sheet: string) => [
    ...new Set(
      pages.flatMap(({ label }) => (label?.sheet === sheet ? (label.hiddenRows ?? []) : [])),
    ),
  ];
  const say = (where: string, given: string, read: string): Finding[] =>
    given === read ? [] : [{ fault: "not named", how: "hidden", where, given, read }];
  return [
    ...say("sheets", file.hiddenSheets.join(", "), named.join(", ")),
    ...Object.entries(file.hiddenRows)
      .filter(([sheet]) => !file.hiddenSheets.includes(sheet))
      .flatMap(([sheet, hidden]) =>
        say(
          `${sheet}, rows`,
          `${[...hidden].sort((a, b) => a - b)}`,
          `${rows(sheet).sort((a, b) => a - b)}`,
        ),
      ),
  ];
}
