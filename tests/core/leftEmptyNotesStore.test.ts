import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { type Core, DATABASE_FILE } from "../../src/core";
import { NOTE_CONTENT_COLUMNS, NOTE_USED_COLUMNS } from "../../src/core/noteUsedInStore";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";

/*
 * A Note made by New note is kept when its tab closes if the store has any row that names it
 * (#1337): each column with a Note id either counts, or holds what every Note has.
 */

interface Column {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

const columnsOf = (dataDir: string, table: string) =>
  queryDatabase<Column>(dataDir, `SELECT * FROM pragma_table_info('${table}')`);

/**
 * Columns with a Note id that neither keep a Note nor hold its content: a Note emptied after a
 * Word copy is still discarded, and these rows go when it is purged at the next start.
 */
const EXEMPT_COLUMNS = ["word_export_citations.mind_id", "word_export_files.mind_id"];

/** Columns that hold a Note id under another name. */
const OTHER_NOTE_ID_COLUMNS = ["ai_outputs.target_id"];

/** Every `table.column` naming a Note by its id, other than a Note's own row. */
function noteIdColumns(dataDir: string): string[] {
  const tables = queryDatabase<{ name: string }>(
    dataDir,
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
  );
  return tables.flatMap(({ name }) =>
    columnsOf(dataDir, name)
      .map((column) => `${name}.${column.name}`)
      .filter((column) => /[._]mind_id$/.test(column) || OTHER_NOTE_ID_COLUMNS.includes(column)),
  );
}

/** Values a table's checks ask for, where a plain one doesn't do. */
const CHECKED: Readonly<Record<string, Record<string, string>>> = {
  meetings: { status: "stopped" },
};

/** Puts a row naming the Note in `table.column`, its other required columns filled as plainly as they go. */
function insertNaming(dataDir: string, table: string, column: string, mindId: string): void {
  const values = columnsOf(dataDir, table).flatMap((each): [string, unknown][] => {
    if (each.name === column) return [[each.name, mindId]];
    const checked = CHECKED[table]?.[each.name];
    if (checked !== undefined) return [[each.name, checked]];
    if (each.pk === 1 && each.type === "INTEGER") return [];
    if (each.pk === 1 || each.name === "id") return [[each.name, randomUUID()]];
    if (each.notnull === 0 || each.dflt_value !== null) return [];
    if (each.type === "INTEGER" || each.type === "REAL") return [[each.name, 0]];
    if (each.type === "BLOB") return [[each.name, new Uint8Array([0])]];
    return [[each.name, each.name.endsWith("_at") ? new Date().toISOString() : "{}"]];
  });
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.exec("PRAGMA foreign_keys = OFF");
    db.run(
      `INSERT INTO ${table} (${values.map(([name]) => name).join(", ")})
       VALUES (${values.map(() => "?").join(", ")})`,
      values.map(([, value]) => value as string | number | Uint8Array),
    );
  } finally {
    db.close();
  }
}

async function newNote(core: Core) {
  const mind = await core.createMind({ headed: true, discardIfLeftEmpty: true });
  const layout = await core.changeLayout("main", {
    type: "open",
    item: { kind: "mind", mindId: mind.id },
    where: { in: "group" },
  });
  const tab = layout.groups
    .flatMap((group) => group.tabs)
    .find((each) => each.item.kind === "mind");
  if (!tab) throw new Error("The Note has no tab.");
  return { mindId: mind.id, tabId: tab.id };
}

const listed = async (core: Core, mindId: string) =>
  (await core.listMinds()).some((mind) => mind.id === mindId);

describe("The store's rows that name a Note (#1337)", () => {
  // protects=a table added with a Note id is decided on: it keeps the Note, or holds what every Note has; fails_when=a new table names a Note and is in neither list, so a Note used there could be discarded; no_claim=columns naming a Note other than by `mind_id`, beyond those named in the test.
  test("every column with a Note id counts, is named as what every Note has, or is exempt", async () => {
    const dataDir = await createTempDataFolder();
    startCore(dataDir).close();
    const listedColumns = [
      ...NOTE_USED_COLUMNS.map(([table, column]) => `${table}.${column}`),
      ...Object.keys(NOTE_CONTENT_COLUMNS),
      ...EXEMPT_COLUMNS,
    ];
    expect(noteIdColumns(dataDir).sort()).toEqual(listedColumns.sort());
  });

  // protects=a row in any table that counts keeps a New note when its tab closes, deleted or not; fails_when=the check leaves a table out and the Note is discarded; no_claim=the flows that write each row, tested where they live.
  test.each(NOTE_USED_COLUMNS)("a row in %s.%s keeps it", async (table, column) => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    try {
      const { mindId, tabId } = await newNote(core);
      insertNaming(dataDir, table, column, mindId);
      await core.changeLayout("main", { type: "close", tabId });
      expect(await listed(core, mindId)).toBe(true);
    } finally {
      core.close();
    }
  });

  test("a Note emptied after a Word copy is discarded, and its Word rows go at the next start (#109)", async () => {
    const dataDir = await createTempDataFolder();
    const rows = () => queryDatabase(dataDir, "SELECT 1 FROM word_export_citations");
    const core = startCore(dataDir);
    try {
      const { mindId, tabId } = await newNote(core);
      insertNaming(dataDir, "word_export_citations", "mind_id", mindId);
      await core.changeLayout("main", { type: "close", tabId });
      expect(await listed(core, mindId)).toBe(false);
      expect(rows()).toHaveLength(1);
    } finally {
      core.close();
    }
    startCore(dataDir).close();
    expect(rows()).toHaveLength(0);
  });
});
