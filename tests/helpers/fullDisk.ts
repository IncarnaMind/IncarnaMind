import { join } from "node:path";
import { vi } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { openDatabase } from "../../src/core/storage";

/** Refuses every write to the data folder's database (or to `only` these tables), as a full disk does; the answer frees it. */
export function fillDisk(dataDir: string, only?: readonly string[]) {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  const tables = db
    .all<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
         AND sql NOT LIKE 'CREATE VIRTUAL%' AND name NOT GLOB '*_fts_*' AND name NOT GLOB '*_vec_*'`,
    )
    .map(({ name }) => name)
    .filter((name) => !only || only.includes(name));
  const triggers = tables.flatMap((table) =>
    ["INSERT", "UPDATE"].map((event) => {
      const trigger = `disk_full_${table}_${event}`;
      db.run(`CREATE TRIGGER "${trigger}" BEFORE ${event} ON "${table}"
        BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
      return trigger;
    }),
  );
  return () => {
    for (const trigger of triggers) db.run(`DROP TRIGGER "${trigger}"`);
    db.close();
  };
}

const RESTS_MS = [...Array.from({ length: 10 }, (_, at) => 1_000 * 2 ** at), 600_000];

/** Has work that rests after a refused write go on after `ms`; `vi.restoreAllMocks` undoes it. */
export function shortRests(ms = 300): void {
  const real = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((
    run: () => void,
    wait?: number,
    ...given: unknown[]
  ) => real(run, RESTS_MS.includes(wait ?? 0) ? ms : wait, ...given)) as typeof setTimeout);
}
