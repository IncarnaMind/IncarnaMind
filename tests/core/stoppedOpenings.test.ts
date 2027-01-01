/**
 * A file the app stops on each time it opens it (#5195, #5198): whichever job of its own opens it,
 * the app starts normally the third time. The stop is a copy of the data folder taken as a worker is
 * handed the file, and a new start from there.
 */
import { cpSync } from "node:fs";
import { stat, utimes } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type Core, DATABASE_FILE, type Document } from "../../src/core";
import { METADATA_VERSION } from "../../src/core/documents/metadataVersion";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, NO_MODEL_FILES, queryDatabase, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { buildPdf } from "../helpers/pdf";
import { picturedFile, tableLines } from "../helpers/picturedFiles";
import { pictureReader } from "../helpers/pictureReader";
import { picture, slowRecognizer } from "../helpers/slowScans";

const page = (words: string) =>
  `<html><head><title>${words}</title></head><body><h1>${words}</h1><p>The office moved in March 2026.</p></body></html>`;

const alwaysReads = () => {
  const { recognizer, release } = slowRecognizer();
  release();
  return { textRecognizer: recognizer, textRecognitionModelSource: NO_MODEL_FILES };
};

type Adapters = Parameters<typeof startCore>[1];
interface Case {
  job: string;
  name: string;
  file(): string | Uint8Array;
  adapters(): Adapters;
  /** What is left to do for a Document read already, as SQL on its row. */
  left: string | null;
  /** True once the job is done with it. */
  done(row: Row): boolean;
}
interface Row {
  metadata_version: number;
  processing_version: number;
  pictures_read: string | null;
  opened: number;
  stops: number;
}

const CASES: Case[] = [
  {
    job: "reads its metadata, 中文",
    name: "费用 Fees.html",
    file: () => page("港口费用 Harbour fees"),
    adapters: () => ({}),
    left: "metadata_version = 5",
    done: (row) => row.metadata_version === METADATA_VERSION,
  },
  {
    job: "reads it again and its metadata",
    name: "Fees.html",
    file: () => page("Harbour fees"),
    adapters: () => ({}),
    left: "metadata_version = 5, processing_version = 42",
    done: (row) => row.processing_version === PROCESSING_VERSION,
  },
  {
    job: "looks for its pictures",
    name: "Fees.docx",
    file: () => picturedFile("docx", ["The fees are below.", "They hold for a year."]),
    adapters: () => pictureReader(tableLines([["Crane hire", "$315"]])).adapters,
    left: "pictures_read = NULL",
    done: (row) => row.pictures_read?.includes("PP-OCR") === true,
  },
];

const cores: Core[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const core of cores.splice(0)) core.close();
});
const opened = (core: Core) => {
  cores.push(core);
  return core;
};

const now = async (core: Core, id: string) =>
  (await core.listDocuments()).find((each) => each.id === id);

const change = (dataDir: string, sql: string, id: string) => {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  db.run(`UPDATE documents SET ${sql} WHERE id = ?`, [id]);
  db.close();
};
const rowOf = (dataDir: string, id: string) =>
  queryDatabase<Row>(
    dataDir,
    "SELECT metadata_version, processing_version, pictures_read, opened, stops FROM documents WHERE id = ?",
    [id],
  )[0] as Row;

/** Each time a worker is handed the file at `path`: what a stop at that moment leaves. */
async function watchedOpenings(dataDir: string, path: string) {
  const stops: string[] = [];
  const places = await Promise.all(Array.from({ length: 4 }, createTempDataFolder));
  const { postMessage } = Worker.prototype;
  vi.spyOn(Worker.prototype, "postMessage").mockImplementation(function (this: Worker, ...given) {
    const { job, open } = given[0] as { job?: { file?: string }; open?: { file?: string } };
    if ((job?.file ?? open?.file) === path) {
      const to = places[stops.length];
      if (to) cpSync(dataDir, to, { recursive: true, filter: (each) => !each.endsWith("-shm") });
      stops.push(to ?? "");
    }
    postMessage.apply(this, given);
  });
  return stops;
}

/** A start: ends as the file is opened, or with nothing left to do once `others` say so. */
async function start(dataDir: string, path: string, adapters: Adapters, others: () => boolean) {
  const stops = await watchedOpenings(dataDir, path);
  const core = opened(startCore(dataDir, adapters));
  await core.reconcileDocuments();
  await vi.waitFor(() => expect(stops.length > 0 || others()).toBe(true), 20_000);
  if (stops.length === 0) await new Promise((resolve) => setTimeout(resolve, 700));
  vi.restoreAllMocks();
  return { core, stop: stops[0] };
}

describe("a file that stops the app when it is opened", { timeout: 60_000 }, () => {
  // protects=a file that stops the app each time a job of its own opens it stops it twice at most, waits for Retry with its text in use, and holds up no other file; one stop costs it nothing; fails_when=a job opens it at a third start, or a file is left alone after one stop, or Retry leaves it alone
  test.each(CASES)("stops it twice at most as the app $job", async (made) => {
    const folder = await createSourceFolder();
    const path = await writeSourceFile(folder, made.name, made.file());
    const before = await createTempDataFolder();
    const first = opened(startCore(before, made.adapters()));
    const [bad, other] = (await addAndProcess(first, [
      path,
      await writeSourceFile(folder, `Other ${made.name}`, made.file()),
    ])) as [Document, Document];
    const done = (dir: string, { id }: Document) => made.done(rowOf(dir, id));
    await vi.waitFor(() => expect(done(before, bad) && done(before, other)).toBe(true), 20_000);
    first.close();
    for (const { id } of [bad, other]) if (made.left) change(before, made.left, id);

    const once = await start(before, path, made.adapters(), () => false);
    once.core.close();
    expect(once.stop).toBeDefined();
    const afterOne = await createTempDataFolder();
    cpSync(once.stop as string, afterOne, { recursive: true });
    const again = opened(startCore(afterOne, made.adapters()));
    await vi.waitFor(() => expect(done(afterOne, bad)).toBe(true), 20_000);
    await vi.waitFor(() => expect(rowOf(afterOne, bad.id)).toMatchObject({ opened: 0, stops: 0 }));
    expect(await now(again, bad.id)).toMatchObject({ status: "ready", failure: null });
    again.close();

    const twice = await start(once.stop as string, path, made.adapters(), () => false);
    twice.core.close();
    const third = twice.stop as string;
    expect(third).toBeDefined();
    for (const touched of [false, true, false]) {
      const next = await start(third, path, made.adapters(), () => done(third, other));
      expect(next.stop).toBeUndefined();
      expect(await now(next.core, bad.id)).toMatchObject({
        status: "failed",
        failure: { reason: "app-stopped" },
      });
      expect((await next.core.readDocumentText(bad.id)).pages.length).toBeGreaterThan(0);
      next.core.close();
      const { mtimeMs } = await stat(path);
      if (!touched) await utimes(path, new Date(), new Date(mtimeMs + 5_000));
    }

    const last = opened(startCore(third, made.adapters()));
    await last.retryDocument(bad.id);
    await waitForProcessing(last, [bad.id]);
    await vi.waitFor(() => expect(done(third, bad)).toBe(true), 20_000);
    expect(await now(last, bad.id)).toMatchObject({ status: "ready", failure: null });
  });

  // protects=a PDF in use while its scanned pages are still read stops the app twice at most as well, then waits for Retry and isn't said to be read on; fails_when=its reading goes on at every start, or its pages are said to be read still
  test("stops it twice at most as its scanned pages are read on", async () => {
    const path = await writeSourceFile(
      await createSourceFolder(),
      "Minutes 纪要.pdf",
      buildPdf([
        { lines: ["The council met on 3 March. 理事会三月开会。".slice(0, 27)] },
        { scan: picture },
        { scan: picture },
      ]),
    );
    const reader = () => {
      const { recognizer } = slowRecognizer();
      return { textRecognizer: recognizer, textRecognitionModelSource: NO_MODEL_FILES };
    };
    let dataDir = await createTempDataFolder();
    const first = opened(startCore(dataDir, reader()));
    await first.addDocuments([path]);
    const [{ id }] = (await first.listDocuments()) as [Document];
    const inUse = async (core: Core) =>
      expect(await now(core, id)).toMatchObject({ status: "ready", failure: null });
    await vi.waitFor(() => inUse(first), 20_000);
    const next = await createTempDataFolder();
    cpSync(dataDir, next, { recursive: true, filter: (each) => !each.endsWith("-shm") });
    first.close();

    const second = await start(next, path, reader(), () => false);
    second.core.close();
    dataDir = second.stop as string;
    const third = await start(dataDir, path, reader(), () => true);
    expect(third.stop).toBeUndefined();
    const left = await now(third.core, id);
    expect(left).toMatchObject({ status: "failed", failure: { reason: "app-stopped" } });
    expect(left?.stillReading).toBeUndefined();
    third.core.close();

    const last = opened(startCore(dataDir, alwaysReads()));
    await last.retryDocument(id);
    await waitForProcessing(last, [id]);
    expect(await now(last, id)).toMatchObject({ status: "ready", failure: null });
  });
});
