import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Core, DATABASE_FILE } from "../../src/core";

/** Where in the database a word is: `table.column`, or `table` for a word a search index finds. */
export function placesOf(dataDir: string, word: RegExp): string[] {
  const db = new DatabaseSync(join(dataDir, DATABASE_FILE), { readOnly: false });
  try {
    const found = new Set<string>();
    const tables = db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table'").all() as {
      name: string;
      sql: string;
    }[];
    for (const { name, sql } of tables) {
      if (name.includes("_fts_")) continue;
      if (/USING fts5/i.test(sql)) {
        db.exec(`CREATE VIRTUAL TABLE temp.words_${name} USING fts5vocab(main, ${name}, row)`);
        const terms = db.prepare(`SELECT term FROM temp.words_${name}`).all();
        if (terms.some((row) => word.test(String(row.term)))) found.add(name);
        continue;
      }
      const rows = db.prepare(`SELECT * FROM "${name}"`);
      rows.setReadBigInts(true);
      for (const row of rows.all())
        for (const [column, value] of Object.entries(row)) {
          const text = value instanceof Uint8Array ? Buffer.from(value).toString("latin1") : value;
          if (typeof text === "string" && word.test(text)) found.add(`${name}.${column}`);
        }
    }
    return [...found].sort();
  } finally {
    db.close();
  }
}

export const deleteForGood = async (core: Core) => {
  const deleted = await core.listDeleted();
  await core.deletePermanently(deleted.map(({ kind, id }) => ({ kind, id })));
};
