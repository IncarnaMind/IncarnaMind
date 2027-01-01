/** A Note's table as its grid, with what names each of its rows and columns. */
import * as Y from "yjs";
import type { NodeJSON } from "../../../shared/blockJson";
import { gridOfTable, type SourceGrid } from "../../../shared/charts";
import { countFigureSteps, readFigures } from "../../../shared/figures";
import { perBlockText } from "../../../shared/memo";
import { INCLUDE_IN_CONTEXT_ATTRIBUTE, WORD_CHANGE_ID } from "../../api";
import { holdsLeftOut, isLeftOut } from "../../leftOut";
import { nodeOf } from "../blocks";
import { documentFigureContext } from "../calculations";

interface TableRowLayout {
  rowLabel: string;
  rowText: string;
  /** The heading of each of the row's columns above it, by the column's place in the row. */
  columnLabels: readonly string[];
  /** The row's cells' columns, in order: the columns a rowspan doesn't continue. */
  anchors: readonly number[];
  /** A row above that only names a group ("Revenue:", its other cells empty), which heads this one. */
  section: string;
}

/** A first column that numbers its rows: its cells are not the rows' names. */
const ROW_NUMBERS = /^\s*(?:序号|序號|项次|項次|编号|編號|#|no\.?|nr\.?)\s*$/iu;
/** A first column headed by a period holds that period's values, not the rows' names. */
const PERIOD_HEADING =
  /^\s*(?:(?:fy|cy|year|年度)\s*)?(?:\d{4}\s*年?|[QH][1-4](?:\s+\d{2,4})?)\s*$/iu;

/**
 * The words naming a row in a figure's label. A first column that numbers its rows (序号, #) names
 * none of them: the name is the row's next cell that isn't a figure, or none. A first column
 * headed by a period (2024年) holds values, so a figure there names no row, while a genuine label
 * keeps its words. Elsewhere the first cell is the name, a year among the rows included.
 */
function rowLabelOf(slots: SourceGrid[number], headings: readonly { text: string }[]): string {
  const first = slots[0]?.text ?? "";
  const heading = headings[0]?.text ?? "";
  /** Whether a cell's words are one figure, a number with its currency and scale, not a name. */
  const isFigure = (text: string) => {
    const words = text.trim();
    const read = readFigures(words, documentFigureContext([{ text: words }]));
    return read.length === 1 && read[0]?.chars === words;
  };
  if (ROW_NUMBERS.test(heading))
    return (
      slots
        .slice(1)
        .find((slot) => slot !== null && slot.text.trim() !== "" && !isFigure(slot.text))?.text ??
      ""
    );
  return PERIOD_HEADING.test(heading) && isFigure(first) ? "" : first;
}

export interface TableStructure {
  grid: SourceGrid;
  rows: TableRowLayout[];
  rowIndex: Map<Y.XmlElement, number>;
  /** Where each cell stands in its row: its row is read once, not once for each of its cells (#4972). */
  cellIndex: Map<Y.XmlElement, number>;
}

/** A top-level table's own grid and row metadata, built once until the table changes (#2512, #2523). */
export const tableStructureOf = perBlockText((table) => structureOf(table));

/** The same with no words of what the User left out in it, for what a model is given (ADR-0022). */
export const givenStructureOf = perBlockText((table) => {
  const isOut = isLeftOut(table);
  return isOut || holdsLeftOut(table)
    ? structureOf(table, (node) => withoutLeftOut(node, isOut))
    : tableStructureOf(table);
});

/** `givenStructureOf` with every Block in `omit` also blanked for outside checks. */
export function givenStructureWithout(
  table: Y.XmlElement,
  omit: ReadonlySet<Y.XmlElement>,
): TableStructure {
  if (omit.size === 0) return givenStructureOf(table);
  const isOut = isLeftOut(table) || omit.has(table);
  return structureOf(table, (node) => withoutOmitted(table, node, isOut, omit));
}

const GRID = new Set(["table", "tableRow", "tableCell", "tableHeader"]);

/** What is left out holds no words; the rows and cells it is in stay, so each other keeps its place. */
function withoutLeftOut(node: NodeJSON, isWithin: boolean): NodeJSON {
  const isOut = isWithin || node.attrs?.[INCLUDE_IN_CONTEXT_ATTRIBUTE] === false;
  return {
    ...node,
    content:
      isOut && !GRID.has(node.type)
        ? []
        : node.content?.map((child) => withoutLeftOut(child, isOut)),
  };
}

function withoutOmitted(
  element: Y.XmlElement,
  node: NodeJSON,
  isWithin: boolean,
  omit: ReadonlySet<Y.XmlElement>,
): NodeJSON {
  const isOut =
    isWithin || omit.has(element) || node.attrs?.[INCLUDE_IN_CONTEXT_ATTRIBUTE] === false;
  if (isOut && !GRID.has(node.type)) return { ...node, content: [] };
  if (!node.content) return node;
  const children = element.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
  let childAt = 0;
  return {
    ...node,
    content: node.content.map((child) => {
      if (child.type === "text") return child;
      const yChild = children[childAt++];
      return yChild ? withoutOmitted(yChild, child, isOut, omit) : withoutLeftOut(child, isOut);
    }),
  };
}

function structureOf(table: Y.XmlElement, given?: (node: NodeJSON) => NodeJSON): TableStructure {
  const node = nodeOf(table);
  const grid = gridOfTable(node, WORD_CHANGE_ID);
  const words = given ? gridOfTable(given(node), WORD_CHANGE_ID) : grid;
  const rows = table.toArray().filter((each): each is Y.XmlElement => each instanceof Y.XmlElement);
  const columns = grid.reduce((most, slots) => Math.max(most, slots.length), 0);
  // Each cell's read counts this once, not once for each cell (#2523).
  countFigureSteps(rows.length * (columns + 1));
  const headings = Array.from({ length: columns }, () => ({ seen: new Set<string>(), text: "" }));
  const placed: TableRowLayout[] = [];
  const rowIndex = new Map<Y.XmlElement, number>();
  const cellIndex = new Map<Y.XmlElement, number>();
  let section = "";
  for (const [index, row] of rows.entries()) {
    const own = grid[index] ?? [];
    const slots = words[index] ?? [];
    rowIndex.set(row, index);
    let at = 0;
    for (const cell of row.toArray()) if (cell instanceof Y.XmlElement) cellIndex.set(cell, at++);
    placed.push({
      rowLabel: rowLabelOf(slots, headings),
      rowText: slots.map((slot) => slot?.text ?? "").join(" | "),
      columnLabels: headings.map((heading) => heading.text),
      anchors: slots.flatMap((slot, column) => (slot && !slot.continued ? [column] : [])),
      section,
    });
    // A row that only names a group ("Revenue:", its other cells empty) heads the rows below it, so
    // a "Total" under it is that group's.
    if (own[0]?.text && !own[0].header && own.slice(1).every((slot) => !slot?.text))
      section = slots[0]?.text ?? "";
    for (const [column, slot] of slots.entries()) {
      const heading = headings[column];
      if (!heading || !slot?.header || !slot.text || heading.seen.has(slot.text)) continue;
      heading.seen.add(slot.text);
      heading.text = heading.text ? `${heading.text}\n${slot.text}` : slot.text;
    }
  }
  return { grid, rows: placed, rowIndex, cellIndex };
}
