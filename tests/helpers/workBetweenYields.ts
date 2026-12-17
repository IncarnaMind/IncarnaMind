/**
 * The work done between two yields, counted rather than timed (#4392): what makes a stretch of
 * the main thread short is how much one part handles, and a count reads the same on any runner.
 */
import type { Database, SqlValue } from "../../src/core/storage";

/** The most of each count done between two yields: `mark` at each yield and once at the end. */
export function mostBetweenYields<K extends string>(keys: readonly K[]) {
  const zero = () => Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
  const now = zero();
  const most = zero();
  const mark = () => {
    for (const key of keys) {
      most[key] = Math.max(most[key], now[key]);
      now[key] = 0;
    }
  };
  return { now, most, mark };
}

const sizeOf = (value: unknown) =>
  typeof value === "string" ? value.length : value instanceof Uint8Array ? value.byteLength : 0;

/**
 * Tells `onRow` of each row `db` gives while `read` runs, with the characters of its text and the
 * bytes of its blobs: every column, as SQLite hands it over.
 */
export async function countingReads<T>(
  db: Database,
  onRow: (characters: number) => void,
  read: () => Promise<T>,
): Promise<T> {
  const ofRow = (row: object) => {
    let characters = 0;
    for (const value of Object.values(row)) characters += sizeOf(value);
    onRow(characters);
  };
  const { get, all, eachRow } = db;
  db.get = <Row>(sql: string, params?: readonly SqlValue[]) => {
    const row = get.call<Database, [string, (readonly SqlValue[])?], Row | undefined>(
      db,
      sql,
      params,
    );
    if (row !== undefined) ofRow(row as object);
    return row;
  };
  db.all = <Row>(sql: string, params?: readonly SqlValue[]) => {
    const rows = all.call<Database, [string, (readonly SqlValue[])?], Row[]>(db, sql, params);
    for (const row of rows) ofRow(row as object);
    return rows;
  };
  if (eachRow) {
    db.eachRow = (sql, params, onEach) => {
      eachRow.call(db, sql, params, (row) => {
        ofRow(row);
        return onEach(row);
      });
    };
  }
  try {
    return await read();
  } finally {
    Object.assign(db, { get, all, eachRow });
  }
}
