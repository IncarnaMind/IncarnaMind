import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { macOpenFiles, openFiles, trend } from "../../e2e/stress/longDayMeasure";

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
