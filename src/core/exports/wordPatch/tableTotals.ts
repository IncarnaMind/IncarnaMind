/**
 * The totals a table's formulas worked out (`=SUM(ABOVE)`), after an export changed its cells. Word
 * shows a formula's result as saved until the User updates it, so an old total would stand under
 * new figures. A sum that added up as the file had it is written again; any other formula in a
 * table whose numbers changed is marked for Word and said (`LeftFigures`, "total").
 */
import { child, elements, parseXml, type XmlElement } from "../../documents/formats/xml";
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

const NUMBER = /^([^\d(+\-.]{0,3}\s?)(\(?)([+-]?)(\d[\d,]*(?:\.\d+)?|\.\d+)(\)?)(\s?%?)$/;

interface Shown {
  value: number;
  decimals: number;
  grouped: boolean;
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
      let column = 0;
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

const written = (shown: Shown, sum: { value: number; decimals: number }, formatted: boolean) =>
  shown.before +
  sum.value.toLocaleString("en-US", {
    useGrouping: shown.grouped,
    minimumFractionDigits: shown.decimals,
    maximumFractionDigits: formatted ? shown.decimals : Math.max(shown.decimals, sum.decimals),
  }) +
  shown.after;

const isFormula = (field: Field) => /^\s*=/.test(field.instruction);

interface Side {
  root: XmlElement;
  own: Own;
  formulas: Field[];
  parents: Map<XmlElement, XmlElement>;
}

const sideOf = (root: XmlElement, own: Own): Side => ({
  root,
  own,
  formulas: readFields(root).filter(isFormula),
  parents: parentsOf(root),
});

function around(side: Side, element: XmlElement, name: string): XmlElement | null {
  for (let at = side.parents.get(element); at; at = side.parents.get(at))
    if (at.name === name) return at;
  return null;
}

/** The numbers of a table's cells, those of its formulas left out. */
function numbersIn(side: Side, table: XmlElement): string {
  const formulas = new Set(side.formulas.map((each) => around(side, each.begin, "w:tc")));
  return rowsOf(table, side.own)
    .map((cells) =>
      cells
        .map(({ element }) =>
          formulas.has(element) ? "" : (readNumber(cellText(element, side.own))?.value ?? ""),
        )
        .join("\t"),
    )
    .join("\n");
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
  /** The totals written here, which a total below them adds. */
  const totals = new Map<XmlElement, Shown>();
  const splices: Splice[] = [];
  const left: string[] = [];
  for (const field of now.formulas) {
    const cell = around(now, field.begin, "w:tc");
    const table = around(now, field.begin, "w:tbl");
    const then = earlier.get(field);
    const oldCell = then && around(was, then.begin, "w:tc");
    const oldTable = then && around(was, then.begin, "w:tbl");
    if (field.locked || !cell || !table) continue;
    if (oldTable && numbersIn(was, oldTable) === numbersIn(now, table)) continue;
    const result = field.result.map(textIn).join("");
    const shown = readNumber(result);
    if (!shown) continue;
    const way = /^\s*=\s*SUM\s*\(\s*(ABOVE|BELOW|LEFT|RIGHT)\s*\)\s*(?:\\|$)/i
      .exec(field.instruction)?.[1]
      ?.toUpperCase();
    const read = (side: Side, tableOf: XmlElement, cellOf: XmlElement) =>
      cellsToward(rowsOf(tableOf, side.own), cellOf, way ?? "").map(
        ({ element }) => totals.get(element) ?? readNumber(cellText(element, side.own)),
      );
    const sums =
      way && oldCell && oldTable && !field.nested
        ? SUMS.flatMap((sum) =>
            same(adds(sum(read(was, oldTable, oldCell))).value, shown.value, shown.decimals)
              ? [adds(sum(read(now, table, cell)))]
              : [],
          )
        : [];
    const [first] = sums;
    if (first && sums.every((each) => same(each.value, first.value, shown.decimals))) {
      const next = written(shown, first, field.switches.has("#"));
      if (next === result) continue;
      const rewrite = track
        ? trackedRewrite(text, { parentOf: (each) => now.parents.get(each) }, field, next, track)
        : rewritten(text, field.result, next);
      if (rewrite.length > 0) {
        splices.push(...rewrite);
        totals.set(cell, { ...shown, value: first.value });
        continue;
      }
    }
    splices.push(...markDirty(text, field.begin));
    left.push(result.trim());
  }
  return { text: splices.length > 0 ? applySplices(text, splices) : text, left };
}
