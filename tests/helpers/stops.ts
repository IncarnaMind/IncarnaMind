import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { onTestFinished, vi } from "vitest";
import type { MemoryKeychain } from "./core";

/** What was on disk and in the keychain at one moment: what a restart finds if the app stopped there. */
export interface Stop {
  dataDir: string;
  secrets: ReadonlyMap<string, string>;
}

/** Runs `act`, and gives what a stop before it, and after each write it makes, would leave. */
export async function stopsDuring(
  dataDir: string,
  keychain: MemoryKeychain,
  act: () => Promise<unknown>,
): Promise<Stop[]> {
  const root = mkdtempSync(join(tmpdir(), "incarnamind-stops-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const stops: Stop[] = [];
  const keep = () => {
    const copy = join(root, String(stops.length));
    cpSync(dataDir, copy, { recursive: true, filter: (path) => !path.endsWith("-shm") });
    stops.push({ dataDir: copy, secrets: new Map(keychain.secrets) });
  };

  let inTransaction = false;
  const { exec } = DatabaseSync.prototype;
  const { run } = StatementSync.prototype;
  const { set, delete: remove } = keychain;
  const spies = [
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      exec.call(this, sql);
      if (sql.startsWith("BEGIN")) inTransaction = true;
      else if (sql === "ROLLBACK") inTransaction = false;
      else if (sql === "COMMIT") {
        inTransaction = false;
        keep();
      }
    }),
    vi.spyOn(StatementSync.prototype, "run").mockImplementation(function (
      this: StatementSync,
      ...params: unknown[]
    ) {
      const result = Reflect.apply(run, this, params) as ReturnType<typeof run>;
      if (!inTransaction) keep();
      return result;
    } as typeof run),
    vi.spyOn(keychain, "set").mockImplementation(async (name, secret) => {
      await set(name, secret);
      keep();
    }),
    vi.spyOn(keychain, "delete").mockImplementation(async (name) => {
      await remove(name);
      keep();
    }),
  ];
  keep();
  try {
    await act();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return stops;
}
