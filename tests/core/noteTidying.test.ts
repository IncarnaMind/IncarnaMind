/**
 * Merging a Note's stored rows into one as it opens (#5195): only tidying, so it never keeps the
 * Note from opening, and costs it nothing wherever it is cut off.
 */
import { cpSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import { fillDisk } from "../helpers/fullDisk";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

afterEach(() => vi.restoreAllMocks());

const LINES = ["Low water is at six.", "High water is at noon.", "Slack water lasts an hour."];

type Started = ReturnType<typeof startCore>;
const start = (dataDir: string): Started => {
  const core = startCore(dataDir);
  onTestFinished(() => core.close());
  return core;
};
const wordsIn = async (core: Started, id: string) =>
  readMind(await connectToMind(core, id)).textContent;
const rowsOf = (dataDir: string, id: string) =>
  queryDatabase(dataDir, "SELECT id FROM mind_updates WHERE mind_id = ? AND deleted_at IS NULL", [
    id,
  ]).length;

/** The data folder as a stop at this moment leaves it. */
const stoppedHere = (dataDir: string, to: string) =>
  cpSync(dataDir, to, { recursive: true, filter: (each) => !each.endsWith("-shm") });

/** A Note of several stored rows, as a crash leaves one. */
async function untidied(): Promise<{ dataDir: string; id: string; rows: number }> {
  const before = await createTempDataFolder();
  const first = start(before);
  const { id } = await first.createMind({ title: "Tides" });
  const writer = await connectToMind(first, id);
  for (let written = 1; written <= LINES.length; written++) {
    writeMind(
      writer,
      LINES.slice(0, written).map((each) => note(each)),
    );
    await writer.settled();
  }
  const dataDir = await createTempDataFolder();
  stoppedHere(before, dataDir);
  const rows = rowsOf(dataDir, id);
  expect(rows).toBeGreaterThan(1);
  return { dataDir, id, rows };
}

function hold(dataDir: string): () => void {
  const other = new DatabaseSync(join(dataDir, DATABASE_FILE));
  other.exec("BEGIN IMMEDIATE");
  return () => other.close();
}

describe.each([
  { state: "the disk is full", refuse: fillDisk },
  { state: "another program holds the database", refuse: hold },
])("while $state", ({ refuse }) => {
  // protects=a Note opens at the first try with every word though its rows can't be merged, a stop then leaves it whole, and the rows are merged when it closes or next opens, with what was typed since; fails_when=it doesn't open, a word is missing after the stop, or the rows stay and pile up
  test("a Note opens, and its rows are merged later", async () => {
    const { dataDir, id, rows } = await untidied();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const core = start(dataDir);
    const free = refuse(dataDir);
    const began = performance.now();
    const client = await connectToMind(core, id);
    expect(performance.now() - began).toBeLessThan(4_000);
    expect(readMind(client).textContent).toBe(LINES.join(""));
    free();
    expect(rowsOf(dataDir, id)).toBe(rows);

    const stopped = await createTempDataFolder();
    stoppedHere(dataDir, stopped);
    expect(await wordsIn(start(stopped), id)).toBe(LINES.join(""));
    expect(rowsOf(stopped, id)).toBe(1);

    const more = [...LINES, "The ferry waits."];
    writeMind(
      client,
      more.map((each) => note(each)),
    );
    await client.settled();
    await core.closeMind(id);
    expect(rowsOf(dataDir, id)).toBe(1);
    expect(await wordsIn(core, id)).toBe(more.join(""));
  });

  // protects=a Note whose merging is refused at every opening keeps the rows it had, however often it opens; fails_when=each opening adds a row, or one of them loses a word
  test("opening a Note again and again adds no row", async () => {
    const { dataDir: made, id, rows } = await untidied();
    let dataDir = made;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (let opening = 0; opening < 3; opening++) {
      const core = start(dataDir);
      const free = refuse(dataDir);
      expect(await wordsIn(core, id)).toBe(LINES.join(""));
      free();
      expect(rowsOf(dataDir, id)).toBe(rows);
      const next = await createTempDataFolder();
      stoppedHere(dataDir, next);
      dataDir = next;
    }
    expect(await wordsIn(start(dataDir), id)).toBe(LINES.join(""));
    expect(rowsOf(dataDir, id)).toBe(1);
  });
});

// protects=a stop before any single write of the opening leaves the Note whole, its rows all there or merged into one; fails_when=the old rows go in one write and the merged one comes in another
test("a stop at any write of the opening costs no word", async () => {
  const { dataDir, id, rows } = await untidied();
  const core = start(dataDir);
  const places: string[] = await Promise.all(Array.from({ length: 24 }, createTempDataFolder));
  const stops: string[] = [];
  const stop = () => {
    const to = places[stops.length];
    if (to === undefined) throw new Error("More writes than places.");
    stoppedHere(dataDir, to);
    stops.push(to);
  };
  const { exec } = DatabaseSync.prototype;
  const { run } = StatementSync.prototype;
  vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
    if (/BEGIN|COMMIT/.test(sql)) stop();
    exec.call(this, sql);
  });
  vi.spyOn(StatementSync.prototype, "run").mockImplementation(function (
    this: StatementSync,
    ...given: Parameters<typeof run>
  ) {
    stop();
    return run.apply(this, given);
  });
  await core.openMind(id);
  vi.restoreAllMocks();
  stop();
  expect(stops.length).toBeGreaterThan(3);
  const left = new Set<number>();
  for (const each of stops) {
    left.add(rowsOf(each, id));
    const again = startCore(each);
    expect(await wordsIn(again, id)).toBe(LINES.join(""));
    again.close();
  }
  expect([...left].sort()).toEqual([1, rows].sort());
});
