/**
 * A large Document's copy read and written a part at a time (#4392): no stretch of its reading or
 * writing holds the main thread for 50 ms and it holds at most twice its text, three runs judged by
 * their median. An ordinary Library of 2,000 Documents is read with the statements and rows of one
 * read each, nothing added. The clock numbers are printed for the pull request's table, never
 * compared: two timings on a shared runner differ by more than either way's cost.
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { documentTextOf } from "../../src/core/agents/conversationFilesGather";
import { copyTextOf, documentTextInPages } from "../../src/core/agents/conversationFilesPagedText";
import type { Database, SqlValue } from "../../src/core/storage";
import { writeOwnerFile } from "../../src/main/conversationFilesIo";
import { buildSyntheticLibrary } from "../helpers/conversationFilesScale";
import { libraryOf, oneUnit } from "../helpers/documentText";

setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as () => void;

const MB30 = 30 * 1024 * 1024;
const RUNS = 3;

const memory = () => {
  const now = process.memoryUsage();
  return now.heapUsed + now.external;
};
const mb = (bytes: number) => Math.round(bytes / 1024 / 102.4) / 10;
const ms = (value: number) => Math.round(value * 10) / 10;
const median = (values: readonly number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * The longest the main thread is held while writing `text` as the store writes a copy: the longest
 * gap between two turns of a loop that does nothing else, so time spent waiting for the disk, when
 * other work runs, is not counted. The whole write's time is its own figure.
 */
async function writeStretches(text: string) {
  const dir = await mkdtemp(join(tmpdir(), "incarnamind-write-scale-"));
  try {
    let longest = 0;
    let writing = true;
    const beat = (async () => {
      let last = performance.now();
      while (writing) {
        await nextTurn();
        const now = performance.now();
        longest = Math.max(longest, now - last);
        last = now;
      }
    })();
    const started = performance.now();
    const entry = await writeOwnerFile(join(dir, "copy.txt"), text, "k", {
      between: () => nextTurn().then(() => undefined),
      stopped: () => false,
    }).finally(() => {
      writing = false;
    });
    const totalMs = performance.now() - started;
    await beat;
    return { longest, totalMs, sha256: entry.sha256 };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The most memory held at once, both ways: the Units and the copy's text together, garbage
 * collected first, so what is compared is what each way keeps, not when the collector ran.
 */
async function livePeaks(library: Awaited<ReturnType<typeof libraryOf>>, id: string) {
  collect();
  let base = memory();
  const units = library.documents.readUnits(id).units;
  const whole = copyTextOf(library.source, id, units);
  collect();
  const wholePeak = memory() - base;
  expect(whole.length + units.length).toBeGreaterThan(0);

  collect();
  base = memory();
  let pagedPeak = 0;
  const read = await library.documents.readUnitsInPages(id, {
    yieldNow: async () => {
      collect();
      pagedPeak = Math.max(pagedPeak, memory() - base);
    },
  });
  if (read.kind !== "read") throw new Error(`Expected the Units, got ${read.kind}`);
  const paged = copyTextOf(library.source, id, read.units);
  collect();
  pagedPeak = Math.max(pagedPeak, memory() - base);
  expect(paged.length + read.units.length).toBeGreaterThan(0);
  return { wholePeak, pagedPeak };
}

it("reads a 30 MB Document in short stretches, holding at most twice its text", {
  timeout: 600_000,
}, async () => {
  const library = await libraryOf(async (core, sourceDir, dataDir) => {
    const built = await buildSyntheticLibrary(core, dataDir, sourceDir, 2, 1, [MB30, MB30]);
    return [...built.documentIds];
  });
  try {
    const [pages = "", long = ""] = library.ids;
    oneUnit(library.db, long);
    for (const [shape, id] of [
      ["7,500 pages", pages],
      ["one Unit", long],
    ] as const) {
      const pagedPeaks: number[] = [];
      const longestParts: number[] = [];
      const writeLongest: number[] = [];
      let textBytes = 0;
      for (let run = 0; run < RUNS; run += 1) {
        collect();
        let started = performance.now();
        let whole: string | null = documentTextOf(library.source, id);
        const wholeMs = performance.now() - started;
        started = performance.now();
        const bytes = Buffer.from(whole, "utf8");
        const encodeMs = performance.now() - started;
        textBytes = bytes.length;
        started = performance.now();
        createHash("sha256").update(bytes).digest("hex");
        const hashMs = performance.now() - started;
        const wholeSha = sha(whole);
        whole = null;
        collect();

        let longest = 0;
        let parts = 0;
        let last = performance.now();
        const pace = {
          yieldNow: async () => {
            longest = Math.max(longest, performance.now() - last);
            parts += 1;
            await nextTurn();
            last = performance.now();
          },
        };
        started = performance.now();
        const paged = await documentTextInPages(library.source, id, undefined, pace);
        if (paged === undefined) throw new Error("A 30 MB Document is more than one part");
        const pagedMs = performance.now() - started;
        longest = Math.max(longest, performance.now() - last);
        const pagedSha = paged === null ? null : sha(paged);
        const write = await writeStretches(paged ?? "");
        const { wholePeak, pagedPeak } = await livePeaks(library, id);
        const row = {
          shape,
          run,
          wholeBlockMs: ms(wholeMs),
          pagedLongestMs: ms(longest),
          pagedTotalMs: ms(pagedMs),
          parts,
          encodeMs: ms(encodeMs),
          writeLongestMs: ms(write.longest),
          writeTotalMs: ms(write.totalMs),
          sha256Ms: ms(hashMs),
          wholePeakMb: mb(wholePeak),
          pagedPeakMb: mb(pagedPeak),
        };
        console.log(
          `[document-text-in-pages] ${JSON.stringify({ platform: process.platform, ...row })}`,
        );
        expect(pagedSha).toBe(wholeSha);
        expect(parts).toBeGreaterThanOrEqual(30);
        expect(write.sha256).toBe(wholeSha);
        writeLongest.push(write.longest);
        longestParts.push(longest);
        pagedPeaks.push(pagedPeak);
        collect();
      }
      // One run on a shared runner can stall for reasons of its own: the median of three is judged.
      // A single Unit's slice loads the whole value in SQLite each time: it is judged by its parts.
      if (shape === "7,500 pages") expect(median(longestParts)).toBeLessThan(50);
      // Encoding and hashing the copy as it is written: each piece's share of the budget.
      expect(median(writeLongest)).toBeLessThan(50);
      // The text and the parts it is joined from, and a part or two more.
      expect(median(pagedPeaks)).toBeLessThanOrEqual(2 * textBytes + 4 * 1024 * 1024);
    }
  } finally {
    library.close();
  }
});

/** The statements `read` runs on `db` and the rows they give, counted as SQLite gives them. */
async function readsOf(db: Database, read: () => Promise<unknown>) {
  const counted = { statements: 0, rows: 0 };
  const { get, all, eachRow } = db;
  db.get = <Row>(sql: string, params?: readonly SqlValue[]) => {
    counted.statements += 1;
    const row = get.call<Database, [string, (readonly SqlValue[])?], Row | undefined>(
      db,
      sql,
      params,
    );
    counted.rows += row === undefined ? 0 : 1;
    return row;
  };
  db.all = <Row>(sql: string, params?: readonly SqlValue[]) => {
    counted.statements += 1;
    const rows = all.call<Database, [string, (readonly SqlValue[])?], Row[]>(db, sql, params);
    counted.rows += rows.length;
    return rows;
  };
  if (eachRow) {
    db.eachRow = (sql, params, onRow) => {
      counted.statements += 1;
      eachRow.call(db, sql, params, (row) => {
        counted.rows += 1;
        return onRow(row);
      });
    };
  }
  try {
    await read();
  } finally {
    Object.assign(db, { get, all, eachRow });
  }
  return counted;
}

it("reads each of an ordinary Library's 2,000 Documents with the statements and rows of one read", {
  timeout: 600_000,
}, async () => {
  const library = await libraryOf(async (core, sourceDir, dataDir) => {
    const built = await buildSyntheticLibrary(core, dataDir, sourceDir, 2000);
    return [...built.documentIds];
  });
  try {
    const differ: string[] = [];
    const totals = { whole: { statements: 0, rows: 0 }, paged: { statements: 0, rows: 0 } };
    let bytes = 0;
    for (const id of library.ids) {
      let wholeText = "";
      let pagedText: string | null | undefined = null;
      const whole = await readsOf(library.db, async () => {
        wholeText = documentTextOf(library.source, id);
      });
      const paged = await readsOf(library.db, async () => {
        pagedText = await documentTextInPages(library.source, id, undefined, {
          yieldNow: async () => {},
        });
      });
      expect(pagedText).toBe(wholeText);
      bytes += wholeText.length;
      for (const key of ["statements", "rows"] as const) {
        totals.whole[key] += whole[key];
        totals.paged[key] += paged[key];
      }
      if (paged.statements !== whole.statements || paged.rows !== whole.rows) {
        differ.push(JSON.stringify({ id, whole, paged }));
      }
    }
    console.log(
      `[document-text-in-pages-library] ${JSON.stringify({ documents: library.ids.length, ...totals })}`,
    );
    expect(bytes).toBeGreaterThan(100 * 1024 * 1024);
    expect(differ).toEqual([]);
  } finally {
    library.close();
  }
});
