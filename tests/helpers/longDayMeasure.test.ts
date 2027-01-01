import { expect, test } from "vitest";
import { macOpenFiles, trend } from "../../e2e/stress/longDayMeasure";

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
