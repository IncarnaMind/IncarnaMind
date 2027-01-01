/** The tables a Unit holds rows of, for the readers whose files give their tables' cells. */
import type { UnitTable } from "../../../shared/units";

export interface ReadTable {
  /** All its rows, the headings' among them. */
  count: number;
  /** Null for a table with no column of figures, which isn't kept. */
  read: UnitTable | null;
}

/** A table of a text a page or a Markdown file was read as: the line of each of its rows, from 0. */
export interface TextTable {
  lines: number[];
  read: UnitTable | null;
}

/**
 * From the rows a Unit holds (`index` in their table): a long table split over two Units goes on
 * in the second from where the first left it.
 */
export function tablesIn(
  rows: readonly { table: number; index: number }[],
  tables: { get(table: number): ReadTable | undefined },
): UnitTable[] {
  const held: UnitTable[] = [];
  for (const id of new Set(rows.map((row) => row.table))) {
    const table = tables.get(id);
    if (!table?.read) continue;
    const headed = table.count - table.read.rows.length;
    const body = rows.filter((row) => row.table === id && row.index >= headed);
    const [first] = body;
    if (!first) continue;
    held.push({
      headings: table.read.headings,
      rows: body.map((row) => table.read?.rows[row.index - headed] ?? []),
      ...(first.index > headed && { continues: true as const }),
    });
  }
  return held;
}

/** What finds a Unit's tables by the lines it holds, first to last. */
export function tablesOnLines(
  tables: readonly TextTable[],
): (first: number, last: number) => UnitTable[] {
  // A table inside another's cell can be given before it.
  const rows = tables
    .flatMap(({ lines }, table) => lines.map((line, index) => ({ table, index, line })))
    .sort((one, other) => one.line - other.line);
  const byIndex = new Map(
    tables.map(({ lines, read }, table) => [table, { count: lines.length, read }]),
  );
  let next = 0;
  return (first, last) => {
    while (next < rows.length && (rows[next]?.line ?? 0) < first) next++;
    const from = next;
    while (next < rows.length && (rows[next]?.line ?? 0) <= last) next++;
    return tablesIn(rows.slice(from, next), byIndex);
  };
}
