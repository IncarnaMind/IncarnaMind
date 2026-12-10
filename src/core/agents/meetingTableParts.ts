import * as Y from "yjs";
import { BLOCK_ID_ATTRIBUTE } from "../api";
import type { NamedChange, NamedNote } from "./proposals";
import { type ReadTable, type TableAsk, TableRefused, tableOutcome } from "./tableChanges";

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
  /** The cell paragraphs whose removal takes the part out, by name. */
  names: string[];
  /** The table, or each row and each column's cells that go with the paragraphs. */
  parts: Y.XmlElement[];
}

const childAt = (parent: Y.XmlElement | undefined, index: number) => {
  const child = parent?.toArray()[index];
  return child instanceof Y.XmlElement ? child : undefined;
};

function partsOf(table: Y.XmlElement, read: ReadTable, asks: readonly TableAsk[]): Y.XmlElement[] {
  let outcome: ReturnType<typeof tableOutcome>;
  try {
    outcome = tableOutcome(read, asks);
  } catch (error) {
    // The write refuses these itself, with its own words.
    if (error instanceof TableRefused) return [];
    throw error;
  }
  if (outcome.kind === "remove-table") return [table];
  if (outcome.kind !== "rows" || !outcome.kept) return [];
  const { rows, columns } = outcome.kept;
  const parts: Y.XmlElement[] = [];
  read.rows.forEach((row, at) => {
    const element = childAt(table, row.index);
    if (!rows.includes(at)) {
      if (element) parts.push(element);
      return;
    }
    row.cells.forEach((cell, column) => {
      const gone = !columns.includes(column) && childAt(element, cell.index);
      if (gone) parts.push(gone);
    });
  });
  return parts;
}

/**
 * What a call's removals of cell paragraphs take out with them (#4319), as `tableOutcome` plans
 * it: the table once every named cell goes, and each row or column whose named cells all go,
 * with whatever else they hold. A table the call names itself is judged as any paragraph is, and
 * one this run added is its own.
 */
export function tablePartsTakenOut(
  blocks: Y.XmlFragment,
  note: NamedNote,
  changes: readonly NamedChange[],
): TablePartTaken[] {
  const removed = new Set(
    changes.flatMap((change) => (change.kind === "remove" ? [change.at] : [])),
  );
  if (removed.size === 0) return [];
  const taken: TablePartTaken[] = [];
  for (const [id, read] of note.tables) {
    const named = note.paragraphs[read.at];
    if (!named || named.yours === "added" || removed.has(read.at)) continue;
    const asks = read.rows.flatMap((row) =>
      row.cells.flatMap((cell) =>
        cell.at
          .filter((at) => removed.has(at))
          .map((at) => ({
            kind: "remove" as const,
            name: note.paragraphs[at]?.name ?? "",
            paragraph: at,
          })),
      ),
    );
    const table = asks.length > 0 ? findElementById(blocks, id) : null;
    if (!table) continue;
    const parts = partsOf(table, read, asks);
    if (parts.length > 0)
      taken.push({ table: named.name, names: asks.map((ask) => ask.name), parts });
  }
  return taken;
}
