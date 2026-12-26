/**
 * The totals formulas worked out (`=SUM(ABOVE)`), after an export changed a table's cells. Word
 * shows a formula's result as saved until the User updates it, so an old total would stand under
 * new figures. A sum that added up as the file had it is written again; any other formula in a
 * table whose numbers changed, or that names one (#5192), is said (`LeftFigures`, "total"),
 * whatever keeps it from being written, and marked for Word unless it is locked.
 */
import {
  child,
  descendants,
  elements,
  parseXml,
  type XmlElement,
} from "../../documents/formats/xml";
import { applySplices, parentsOf, type Splice } from "../packagePatch/text";
import { earlierFields, markDirty, rewritten, type Track, trackedRewrite } from "./fields";
import { type Field, readFields, textIn } from "./readFields";

/** Whose tracked changes are the User's own, which a total counts as made. */
type Own = (change: XmlElement) => boolean;

interface Cell {
  element: XmlElement;
  column: number;
}

const isChange = (element: XmlElement) =>
  /^w:(?:ins|del|moveFrom|moveTo)$/.test(element.name) && "w:author" in element.attrs;

/** Whether what a change holds is read: the User's as made, anyone else's as still waiting. */
const isRead = (change: XmlElement, own: Own) =>
  (change.name === "w:ins" || change.name === "w:moveTo") === own(change);

function cellText(cell: XmlElement, own: Own): string {
  let text = "";
  const visit = (element: XmlElement) => {
    if (isChange(element) && !isRead(element, own)) return;
    if (element.name === "w:t" || element.name === "w:delText") text += textIn(element);
    for (const each of elements(element)) if (each.name !== "w:tbl") visit(each);
  };
  visit(cell);
  return text.trim();
}

/** A figure with its currency before it and its unit after: "$1,200", "(3,400)", "1.2万", "800 元". */
const NUMBER =
  /^([^\d\s(（+\-−–.]{0,3}\s?)(\(?)([+-]?)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(\)?)(\s?[^\d\s()（）,.+\-−–]{0,6})$/;

interface Shown {
  value: number;
  decimals: number;
  grouped: boolean;
  bracketed: boolean;
  /** "3.734", which a German file means as thousands. */
  maybeThousands: boolean;
  before: string;
  after: string;
}

function readNumber(text: string): Shown | null {
  const found = NUMBER.exec(text.trim());
  if (!found) return null;
  const [, before = "", open, sign, digits = "", close, after = ""] = found;
  if ((open === "(") !== (close === ")")) return null;
  const value = Number(digits.replaceAll(",", ""));
  return {
    value: open || sign === "-" ? -value : value,
    decimals: digits.split(".")[1]?.length ?? 0,
    grouped: digits.includes(","),
    bracketed: open === "(",
    maybeThousands: /^[1-9]\d{0,2}\.\d{3}$/.test(digits),
    before,
    after,
  };
}

/** A table's rows as Word counts them: without those a change removed or hasn't yet added. */
function rowsOf(table: XmlElement, own: Own): Cell[][] {
  const inside = (parent: XmlElement, name: string): XmlElement[] =>
    elements(parent).flatMap((each) =>
      each.name === name ? [each] : /^w:sdt(?:Content)?$/.test(each.name) ? inside(each, name) : [],
    );
  return inside(table, "w:tr")
    .filter((row) => {
      const trPr = child(row, "w:trPr");
      return !trPr || elements(trPr).every((each) => !isChange(each) || isRead(each, own));
    })
    .map((row) => {
      const before = child(child(row, "w:trPr") ?? row, "w:gridBefore")?.attrs["w:val"];
      let column = Math.max(Number(before) || 0, 0);
      return inside(row, "w:tc").map((element) => {
        const at = column;
        const span = child(child(element, "w:tcPr") ?? element, "w:gridSpan")?.attrs["w:val"];
        column += Math.max(Number(span) || 1, 1);
        return { element, column: at };
      });
    });
}

/** The cells `SUM(ABOVE)` and the like add, the nearest first. */
function cellsToward(rows: readonly Cell[][], cell: XmlElement, way: string): Cell[] {
  const row = rows.findIndex((cells) => cells.some((each) => each.element === cell));
  const at = rows[row]?.findIndex((each) => each.element === cell) ?? -1;
  const own = rows[row]?.[at];
  if (!own) return [];
  if (way === "LEFT") return (rows[row] ?? []).slice(0, at).reverse();
  if (way === "RIGHT") return (rows[row] ?? []).slice(at + 1);
  const others = way === "ABOVE" ? rows.slice(0, row).reverse() : rows.slice(row + 1);
  return others.flatMap((cells) => cells.find((each) => each.column === own.column) ?? []);
}

/** Word adds up to the first cell without a number; other writers add every number there is. */
const SUMS: readonly ((cells: readonly (Shown | null)[]) => readonly (Shown | null)[])[] = [
  (cells) => {
    const end = cells.indexOf(null);
    return end < 0 ? cells : cells.slice(0, end);
  },
  (cells) => cells,
];

const adds = (cells: readonly (Shown | null)[]) => ({
  value: cells.reduce((total, each) => total + (each?.value ?? 0), 0),
  decimals: Math.max(0, ...cells.map((each) => each?.decimals ?? 0)),
});

const same = (a: number, b: number, decimals: number) =>
  Math.abs(a - b) < 0.5 * 10 ** -decimals + Math.abs(a) * 1e-12;

function written(
  shown: Shown,
  sum: { value: number; decimals: number },
  cells: readonly (Shown | null)[],
  formatted: boolean,
): string {
  const like = [shown, ...cells];
  const bracketed = sum.value < 0 && like.some((each) => each?.bracketed);
  const digits = (bracketed ? -sum.value : sum.value).toLocaleString("en-US", {
    useGrouping: like.some((each) => each?.grouped),
    minimumFractionDigits: shown.decimals,
    maximumFractionDigits: formatted ? shown.decimals : Math.max(shown.decimals, sum.decimals),
  });
  return shown.before + (bracketed ? `(${digits})` : digits) + shown.after;
}

/** "3.734" from "1.234" and "2.500" adds up as thousands too, and only while the new total reads alike. */
function readsTwoWays(
  shown: Shown,
  was: readonly (Shown | null)[],
  now: readonly (Shown | null)[],
  value: number,
): boolean {
  const alike = (cells: readonly (Shown | null)[]) =>
    cells.every((each) => !each || each.maybeThousands);
  if (!shown.maybeThousands || !alike(was)) return false;
  return !alike(now) || Math.abs(value) < 1 || Math.abs(value) >= 1000;
}

const isFormula = (field: Field) => /^\s*=/.test(field.instruction);

interface Side {
  root: XmlElement;
  own: Own;
  formulas: Field[];
  parents: Map<XmlElement, XmlElement>;
  bookmarks: ReadonlySet<string>;
}

const sideOf = (root: XmlElement, own: Own): Side => ({
  root,
  own,
  formulas: readFields(root).filter(isFormula),
  parents: parentsOf(root),
  bookmarks: new Set(
    [...descendants(root, "w:bookmarkStart")].map(
      (each) => each.attrs["w:name"]?.toLowerCase() ?? "",
    ),
  ),
});

function around(side: Side, element: XmlElement, name: string): XmlElement | null {
  for (let at = side.parents.get(element); at; at = side.parents.get(at))
    if (at.name === name) return at;
  return null;
}

/** The numbers of a table's cells, those of its formulas left out; one that can't be read is its text. */
function numbersIn(side: Side, table: XmlElement): string {
  const formulas = new Set(side.formulas.map((each) => around(side, each.begin, "w:tc")));
  const numberOf = (text: string) => readNumber(text)?.value ?? (/\d/.test(text) ? text : "");
  return rowsOf(table, side.own)
    .map((cells) =>
      cells
        .map(({ element }) => (formulas.has(element) ? "" : numberOf(cellText(element, side.own))))
        .join("\t"),
    )
    .join("\n");
}

/** What the bookmarks a formula names hold, as `=SUM(Costs B2:B5)` does: a table's numbers, or words. */
function namedIn(side: Side, instruction: string): string {
  const words = new Set(
    (instruction.toLowerCase().match(/[\p{L}_][\p{L}\p{N}_]*/gu) ?? []).filter((each) =>
      side.bookmarks.has(each),
    ),
  );
  const held = new Map<string, { text: string; tables: Set<XmlElement> }>();
  const open = new Map<string, { text: string; tables: Set<XmlElement> }>();
  const visit = (element: XmlElement) => {
    if (isChange(element) && !isRead(element, side.own)) return;
    const { "w:id": id = "", "w:name": name = "" } = element.attrs;
    if (element.name === "w:bookmarkEnd") open.delete(id);
    if (element.name === "w:bookmarkStart" && words.has(name.toLowerCase())) {
      const table = around(side, element, "w:tbl");
      const each = { text: "", tables: new Set(table ? [table] : []) };
      held.set(name.toLowerCase(), each);
      open.set(id, each);
    }
    for (const each of open.values()) {
      if (element.name === "w:tbl") each.tables.add(element);
      if (element.name === "w:t") each.text += textIn(element);
    }
    for (const each of elements(element)) visit(each);
  };
  if (words.size > 0) visit(side.root);
  return [...held.values()]
    .map(({ text, tables }) =>
      tables.size > 0 ? [...tables].map((each) => numbersIn(side, each)).join("\n") : text,
    )
    .join("\n");
}

/** How a cell's figure is written: its currency and unit, or all of it when it can't be read. */
const mannerOf = (text: string): string | null => {
  const shown = readNumber(text);
  return shown ? `${shown.before.trim()}#${shown.after.trim()}` : /\d/.test(text) ? text : null;
};

/**
 * A `SUM(ABOVE)` and the like added again; null when it can't be told for certain: it didn't add up
 * as the file had it, a cell is in another unit now or can't be read, or it adds a total not known.
 */
function addedAgain(
  field: Field,
  result: string,
  [was, wasCells]: [Side, readonly XmlElement[]],
  [now, nowCells]: [Side, readonly XmlElement[]],
  totals: ReadonlyMap<XmlElement, string>,
): string | null {
  if (field.nested) return null;
  const formulas = new Set(now.formulas.map((each) => around(now, each.begin, "w:tc")));
  if (nowCells.some((each) => formulas.has(each) && !totals.has(each))) return null;
  const old = wasCells.map((each) => cellText(each, was.own));
  const texts = nowCells.map((each) => totals.get(each) ?? cellText(each, now.own));
  if (old.length === texts.length && old.every((each, at) => each === texts[at])) return result;
  const shown = readNumber(result);
  if (!shown) return null;
  const manners = new Set([result, ...old].map(mannerOf));
  if (texts.map(mannerOf).some((each) => each !== null && !manners.has(each))) return null;
  const [before, after] = [old.map(readNumber), texts.map(readNumber)];
  const matched = SUMS.flatMap((sum) => {
    const oldSlice = sum(before);
    if (!same(adds(oldSlice).value, shown.value, shown.decimals)) return [];
    const nowSlice = sum(after);
    const unchanged =
      oldSlice.length === nowSlice.length && oldSlice.every((_, at) => old[at] === texts[at]);
    return [{ sum: adds(nowSlice), unchanged }];
  });
  const [first] = matched;
  if (!first) return null;
  if (matched.every((each) => each.unchanged)) return result;
  if (!matched.every((each) => same(each.sum.value, first.sum.value, shown.decimals))) return null;
  if (readsTwoWays(shown, before, after, first.sum.value)) return null;
  return written(shown, first.sum, after, field.switches.has("#"));
}

/** The main part with its tables' totals worked out again, and those that still say an old one. */
export function refreshTotals(
  before: XmlElement,
  text: string,
  track: Track | undefined,
  own: Own,
): { text: string; left: string[] } {
  if (!readFields(before).some(isFormula)) return { text, left: [] };
  const now = sideOf(parseXml(text), own);
  if (now.formulas.length === 0) return { text, left: [] };
  const was = sideOf(before, () => false);
  const earlier = earlierFields(was.formulas, now.formulas);
  /** The totals known to be right as written here, which another total adds. */
  const totals = new Map<XmlElement, string>();
  const splices: Splice[] = [];
  const left: string[] = [];
  for (const field of now.formulas) {
    const cell = around(now, field.begin, "w:tc");
    const table = around(now, field.begin, "w:tbl");
    const then = earlier.get(field);
    const oldCell = then && around(was, then.begin, "w:tc");
    const oldTable = then && around(was, then.begin, "w:tbl");
    const moved = table && !(oldTable && numbersIn(was, oldTable) === numbersIn(now, table));
    const named = then && namedIn(was, then.instruction) !== namedIn(now, field.instruction);
    if (!moved && !named) continue;
    const result = field.result.map(textIn).join("").trim();
    if (!result) continue;
    const way = /^\s*=\s*SUM\s*\(\s*(ABOVE|BELOW|LEFT|RIGHT)\s*\)\s*(?:\\|$)/i
      .exec(field.instruction)?.[1]
      ?.toUpperCase();
    const summed = (side: Side, tableOf: XmlElement, cellOf: XmlElement, to: string) =>
      cellsToward(rowsOf(tableOf, side.own), cellOf, to).map(({ element }) => element);
    const next =
      way && cell && table && oldCell && oldTable
        ? addedAgain(
            field,
            result,
            [was, summed(was, oldTable, oldCell, way)],
            [now, summed(now, table, cell, way)],
            totals,
          )
        : null;
    if (cell && next === result) {
      totals.set(cell, next);
      continue;
    }
    if (cell && next !== null && !field.locked) {
      const rewrite = track
        ? trackedRewrite(text, { parentOf: (each) => now.parents.get(each) }, field, next, track)
        : rewritten(text, field.result, next);
      if (rewrite.length > 0) {
        splices.push(...rewrite);
        totals.set(cell, next);
        continue;
      }
    }
    if (!field.locked) splices.push(...markDirty(text, field.begin));
    left.push(result);
  }
  return { text: splices.length > 0 ? applySplices(text, splices) : text, left };
}
