import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE } from "../api";
import {
  ChangeRefused,
  type NamedChange,
  type NamedNote,
  type TableRows,
  tableChangesIn,
} from "./proposals";
import { type ReadTable, TableRefused } from "./tableChanges";

export function findElementById(
  parent: Y.XmlFragment | Y.XmlElement,
  id: string,
): Y.XmlElement | null {
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.getAttribute(BLOCK_ID_ATTRIBUTE) === id) return child;
    const nested = findElementById(child, id);
    if (nested) return nested;
  }
  return null;
}

export interface TablePartTaken {
  /** The table's name as read. */
  table: string;
  /** The paragraphs the call named in the table, or the one it added after. */
  names: string[];
  /** What the call takes out or writes over there beyond what it named. */
  parts: Y.XmlElement[];
}

const childAt = (parent: Y.XmlElement | null | undefined, index: number) => {
  const child = parent?.toArray()[index];
  return child instanceof Y.XmlElement ? child : null;
};

/** The table's rows and columns the plan takes out, and the cells it writes anew. */
function plannedParts(table: Y.XmlElement, work: TableRows): Y.XmlElement[] {
  const { read, plan } = work;
  const rowOf = (at: number) => childAt(table, read.rows[at]?.index ?? -1);
  const cellOf = (row: number, column: number) =>
    childAt(rowOf(row), read.rows[row]?.cells[column]?.index ?? -1);
  const parts: (Y.XmlElement | null)[] = [];
  const goneRows = new Set(
    plan.rows.flatMap((pair) => (pair.old !== null && pair.next === null ? [pair.old] : [])),
  );
  for (const row of goneRows) parts.push(rowOf(row));
  for (const pair of plan.columns) {
    if (pair.old === null || pair.next !== null) continue;
    for (let row = 0; row < read.rows.length; row += 1) {
      if (!goneRows.has(row)) parts.push(cellOf(row, pair.old));
    }
  }
  for (const key of work.rebuilt.keys()) {
    const [row, column] = key.split(",").map(Number);
    parts.push(cellOf(row ?? -1, column ?? -1));
  }
  return parts.filter((part): part is Y.XmlElement => part !== null);
}

const holds = (read: ReadTable, at: number) =>
  read.at === at || read.rows.some((row) => row.cells.some((cell) => cell.at.includes(at)));

/**
 * What a call's changes to tables take out or write over beyond the paragraphs it names (#4319),
 * as the write plans it: a table taken out whole, rows and columns taken out, cells written anew,
 * and cell paragraphs rewritten from rows it sent. A table this run took out or added is its own.
 */
export function tablePartsTaken(
  blocks: Y.XmlFragment,
  note: NamedNote,
  changes: readonly NamedChange[],
): TablePartTaken[] {
  if (note.tables.size === 0) return [];
  let planned: ReturnType<typeof tableChangesIn>;
  try {
    planned = tableChangesIn(blocks, note, changes);
  } catch (error) {
    // The write plans it again and refuses it there, with its own words.
    if (error instanceof ChangeRefused || error instanceof TableRefused) return [];
    throw error;
  }
  const named = new Set(changes.flatMap((change) => (change.kind === "add" ? [] : [change.at])));
  const taken: TablePartTaken[] = [];
  for (const [id, read] of note.tables) {
    const own = note.paragraphs[read.at];
    const table = findElementById(blocks, id);
    if (!own || !table || own.yours === "added") continue;
    const work = planned.tables.find((each) => each.at === read.at);
    const parts = work && !work.taken ? plannedParts(table, work) : [];
    for (const change of planned.changes) {
      if (change.kind === "add" || named.has(change.at) || !holds(read, change.at)) continue;
      const element = findElementById(blocks, note.paragraphs[change.at]?.blockId ?? "");
      if (element) parts.push(element);
    }
    if (parts.length === 0) continue;
    const names = changes.flatMap((change) => {
      const at = change.kind === "add" ? change.after : change.at;
      if (at === null || !holds(read, at)) return [];
      const name = note.paragraphs[at]?.name ?? "";
      return [change.kind === "add" ? `${name}+` : name];
    });
    taken.push({ table: own.name, names: [...new Set(names)], parts });
  }
  return taken;
}
