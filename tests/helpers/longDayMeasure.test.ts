import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import {
  exceededLimits,
  macOpenFiles,
  openFiles,
  takeDatabase,
  trend,
} from "../../e2e/stress/longDayMeasure";

test("weekly limits reject a missing measurement and a reading over its bound", () => {
  expect(
    exceededLimits(
      { heap: 101, listeners: 20, files: null },
      { heap: 100, listeners: 20, files: 50 },
    ),
  ).toEqual(["heap: 101 exceeds 100", "files: not measured"]);
  expect(exceededLimits({ heap: 100 }, { heap: 100 })).toEqual([]);
  expect(exceededLimits({}, { files: 50 })).toEqual(["files: not measured"]);
});

test("a short measurement is not called a trend, and a fluctuating cache is not called a leak", () => {
  expect(trend([1, 2])).toBe("too-few");
  expect(trend([1, 2, 3, 4])).toBe("rising");
  expect(trend([4, 4, 4])).toBe("level");
  expect(trend([1, 2, 4, 4, 4])).toBe("level");
  expect(trend([4, 5, 4, 5])).toBe("varies");
});

test("macOS counts regular file descriptors, not mapped libraries or directories", () => {
  const listing = [
    "p123",
    "ftxt",
    "tREG",
    "n/app/Electron",
    "fmem",
    "tREG",
    "n/lib/library.dylib",
    "f3",
    "tREG",
    "n/data/note.db",
    "f4",
    "tREG",
    "n/data/note.db",
    "f5",
    "tDIR",
    "n/data",
    "f6",
    "tPIPE",
    "npipe",
  ].join("\n");
  expect(macOpenFiles(listing)).toEqual(["note.db", "note.db"]);
});

test("the database snapshot includes committed changes still in the WAL", async () => {
  const folder = await mkdtemp(join(tmpdir(), "long-day-database-"));
  const source = new DatabaseSync(join(folder, "incarnamind.db"));
  try {
    source.exec(
      "PRAGMA journal_mode = WAL; CREATE TABLE notes (words TEXT); INSERT INTO notes VALUES ('harbour');",
    );
    const file = join(folder, "copy.sqlite");
    await takeDatabase(folder, file);
    const copy = new DatabaseSync(file, { readOnly: true });
    try {
      expect(copy.prepare("SELECT words FROM notes").get()).toMatchObject({ words: "harbour" });
    } finally {
      copy.close();
    }
  } finally {
    source.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== "darwin")(
  "macOS finds a held file and forgets it after close",
  async () => {
    const folder = await mkdtemp(join(tmpdir(), "long-day-files-"));
    const path = join(folder, "long-day-file-probe.tmp");
    await writeFile(path, "probe");
    const held = await open(path, "r");
    try {
      expect((await openFiles(process.pid)).names).toContain("long-day-file-probe.tmp");
    } finally {
      await held.close();
      await rm(folder, { recursive: true, force: true });
    }
    expect((await openFiles(process.pid)).names).not.toContain("long-day-file-probe.tmp");
  },
);
