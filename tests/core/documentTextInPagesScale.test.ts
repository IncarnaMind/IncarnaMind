/**
 * A large Document's copy read and written a part at a time (#4392): no part of its reading takes
 * more than about two parts' text from the store between two yields, no piece of its writing more
 * than one piece, and it holds at most twice its text, three runs judged by their median. The work
 * between two yields is counted, as that is what keeps a stretch short on any runner; how long each
 * stretch took is printed for the pull request's table, never compared. An ordinary Library of
 * 2,000 Documents is read with the statements and rows of one read each, nothing added.
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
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
import { countingReads, mostBetweenYields } from "../helpers/workBetweenYields";

setFlagsFromString("--expose-gc");
const collect = runInNewContext("gc") as () => void;

const MB30 = 30 * 1024 * 1024;
const RUNS = 3;
/**
 * The most work between two yields, as numbers rather than the code's own sizes, so making a part
 * larger fails here: about two parts of the store's text, and one piece of text encoded, hashed and
 * written. Each is well under 50 ms on each system CI runs.
 */
const MOST_STORED = 2 * 1024 * 1024;
const MOST_WRITTEN = 3 * 1024 * 1024;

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
 * Writing `text` as the store writes a copy: the most bytes it writes between two turns, and,
 * printed only, the longest gap between two turns of a loop that does nothing else, so time spent
 * waiting for the disk, when other work runs, is not counted.
 */
async function writeStretches(text: string) {
  const dir = await mkdtemp(join(tmpdir(), "incarnamind-write-scale-"));
  try {
    const path = join(dir, "copy.txt");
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
    let written = 0;
    let mostBytes = 0;
    const started = performance.now();
    const entry = await writeOwnerFile(path, text, "k", {
      between: async () => {
        const { size } = await stat(path);
        mostBytes = Math.max(mostBytes, size - written);
        written = size;
        await nextTurn();
      },
      stopped: () => false,
    }).finally(() => {
      writing = false;
    });
    const totalMs = performance.now() - started;
    await beat;
    return { longest, totalMs, mostBytes, sha256: entry.sha256 };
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
        const work = mostBetweenYields(["stored", "rows"]);
        let last = performance.now();
        const pace = {
          yieldNow: async () => {
            longest = Math.max(longest, performance.now() - last);
            parts += 1;
            work.mark();
            await nextTurn();
            last = performance.now();
          },
        };
        started = performance.now();
        const paged = await countingReads(
          library.db,
          (characters) => {
            work.now.stored += characters;
            work.now.rows += 1;
          },
          () => documentTextInPages(library.source, id, undefined, pace),
        );
        if (paged === undefined) throw new Error("A 30 MB Document is more than one part");
        const pagedMs = performance.now() - started;
        longest = Math.max(longest, performance.now() - last);
        work.mark();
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
          mostStoredPerPart: work.most.stored,
          mostRowsPerPart: work.most.rows,
          encodeMs: ms(encodeMs),
          writeLongestMs: ms(write.longest),
          mostBytesPerPiece: write.mostBytes,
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
        // A part's Units, and the first part's Units read once to learn they are more than one.
        expect(work.most.stored).toBeLessThanOrEqual(MOST_STORED);
        // A piece's UTF-16 units, each at most three bytes once encoded.
        expect(write.mostBytes).toBeGreaterThan(0);
        expect(write.mostBytes).toBeLessThanOrEqual(MOST_WRITTEN);
        pagedPeaks.push(pagedPeak);
        collect();
      }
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
