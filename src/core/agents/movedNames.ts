/** What a change did to the names the agent holds: moved them, or took what they name out. */
import type { NamedNote, NamedParagraph } from "./proposals";
import type { ReadRow, ReadTable } from "./tableChanges";

/** A stretch of the names an agent read that a change moved, each by `by`; `to` null: to the last. */
export interface MovedNames {
  from: string;
  to: string | null;
  by: number;
}

/**
 * How a change moved the names the agent read in `before` (#3970): what it added, a Block it
 * replaced with several, or one it had added and took back. A paragraph it replaced reads as
 * what took its place; one gone ends a stretch, so each says only what holds for every name in it.
 */
export function movedNames(
  before: readonly Pick<NamedParagraph, "name" | "blockId">[],
  after: readonly NamedParagraph[],
): MovedNames[] {
  const now = new Map<string, string>();
  for (const paragraph of after) {
    now.set(paragraph.blockId, paragraph.name);
    if (paragraph.takes !== undefined) now.set(paragraph.takes, paragraph.name);
  }
  const numberOf = (name: string) => Number(name.slice(1));
  const stretches: MovedNames[] = [];
  let open: MovedNames | null = null;
  for (const paragraph of before) {
    const name = now.get(paragraph.blockId);
    const by = name === undefined ? null : numberOf(name) - numberOf(paragraph.name);
    if (open && by === open.by) {
      open.to = paragraph.name;
      continue;
    }
    if (open) stretches.push(open);
    open = by === null || by === 0 ? null : { from: paragraph.name, to: paragraph.name, by };
  }
  if (open) stretches.push({ ...open, to: null });
  return stretches;
}

/** How many of a table's rows its reading shows. */
export const rowsShown = (rows: readonly ReadRow[]) => rows.filter((row) => !row.hidden).length;

export interface TakenOut {
  /** Each table taken out, by its name as read, with how many rows it had. */
  tables: { name: string; rows: number }[];
  /** The other paragraphs taken out that the call didn't name, by their names as read. */
  names: string[];
}

/**
 * What a call took out that the agent can't tell from its own changes: a table, whose rows went
 * with its name, and each other paragraph it read and didn't name that is no longer in the Note
 * (#4033). A cell whose words a table sent whole still holds, in a row it moved, is no paragraph
 * taken out, though the row's cells are new. `read` is the names as the agent holds them,
 * `before` the Note the call was placed in, `named` the Blocks its changes name.
 */
export function takenOutBeyond(
  read: readonly Pick<NamedParagraph, "name" | "blockId">[],
  before: NamedNote,
  named: ReadonlySet<string>,
  after: NamedNote,
): TakenOut {
  const live = (note: NamedNote) =>
    new Set(
      note.paragraphs.flatMap((paragraph) =>
        paragraph.yours === "removed" || paragraph.gone
          ? []
          : [paragraph.blockId, ...(paragraph.takes === undefined ? [] : [paragraph.takes])],
      ),
    );
  const was = live(before);
  const now = live(after);
  const names = new Map(before.paragraphs.map((paragraph) => [paragraph.blockId, paragraph.name]));
  for (const paragraph of read) names.set(paragraph.blockId, paragraph.name);
  const out = (blockId: string) => was.has(blockId) && !now.has(blockId);
  const cellsOf = (note: NamedNote, table: ReadTable, keep: (blockId: string) => boolean) => {
    const cells: { id: string; words: string }[] = [];
    for (const row of table.rows) {
      for (const cell of row.cells) {
        cell.at.forEach((at, index) => {
          const id = note.paragraphs[at]?.blockId;
          if (id !== undefined && keep(id)) cells.push({ id, words: cell.parts[index] ?? "" });
        });
      }
    }
    return cells;
  };
  const written = new Map(
    [...after.tables].map(([blockId, table]) => [
      blockId,
      cellsOf(after, table, (id) => !was.has(id)).map((cell) => cell.words),
    ]),
  );
  const moved = new Set<string>();
  for (const [blockId, table] of before.tables) {
    const anew = written.get(blockId);
    if (!anew) continue;
    for (const { id, words } of cellsOf(before, table, out)) {
      const at = words.trim() === "" ? -1 : anew.indexOf(words);
      if (at < 0) continue;
      anew.splice(at, 1);
      moved.add(id);
    }
  }
  const inTables = new Set<string>();
  const tables: TakenOut["tables"] = [];
  for (const [blockId, table] of before.tables) {
    if (!out(blockId)) continue;
    inTables.add(blockId);
    for (const row of table.rows) {
      for (const cell of row.cells) {
        for (const at of cell.at) {
          const id = before.paragraphs[at]?.blockId;
          if (id !== undefined) inTables.add(id);
        }
      }
    }
    tables.push({ name: names.get(blockId) ?? "", rows: rowsShown(table.rows) });
  }
  return {
    tables,
    names: before.paragraphs.flatMap((paragraph) =>
      out(paragraph.blockId) &&
      !named.has(paragraph.blockId) &&
      !inTables.has(paragraph.blockId) &&
      !moved.has(paragraph.blockId)
        ? [names.get(paragraph.blockId) ?? paragraph.name]
        : [],
    ),
  };
}
