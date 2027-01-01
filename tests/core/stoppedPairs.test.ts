/**
 * A file that stops the app in one job of its own and then in the same or another (#5195, #5198):
 * the third start is a normal one. A stop is a copy of the data folder taken as that job opens the
 * file, and a new start from there.
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";

/** Told of each opening of a Document's file to draw a page of it. */
const drawn = vi.hoisted(() => ({ tell: (_file: string): unknown => undefined }));
vi.mock("../../src/core/library/pageImages", () => ({
  documentCitedPages: async (file: string) => {
    await drawn.tell(file);
    return page();
  },
}));

import {
  type CitationAttributes,
  type Core,
  DATABASE_FILE,
  type Document,
  type DrawnPage,
} from "../../src/core";
import { METADATA_VERSION } from "../../src/core/documents/metadataVersion";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import { openDatabase } from "../../src/core/storage";
import { PNG } from "../helpers/citedPages";
import { createTempDataFolder, NO_MODEL_FILES, queryDatabase, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { fillDisk, shortRests } from "../helpers/fullDisk";
import { connectToMind } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";
import { picturedFile, tableLines } from "../helpers/picturedFiles";
import { pictureReader } from "../helpers/pictureReader";
import { picture } from "../helpers/slowScans";
import { citationNode } from "../helpers/wordCitations";

const page = (): DrawnPage => ({ data: PNG, type: "image/png", width: 1, height: 1, text: [] });

type Job = "text" | "recognised" | "metadata" | "pictures" | "cited";
type Kind = "docx" | "pdf";
type Language = "English" | "中文";

/** What leaves each job to be done for a Document that was read whole. */
const LEFT: Record<Job, string> = {
  text: "UPDATE documents SET processing_version = 40 WHERE id = ?1",
  recognised: `UPDATE document_pages SET label = json_set(label, '$.scan.reader', 'older')
     WHERE document_id = ?1 AND json_extract(label, '$.scan') IS NOT NULL`,
  metadata: "UPDATE documents SET metadata_version = 4 WHERE id = ?1",
  pictures: "UPDATE documents SET pictures_read = NULL WHERE id = ?1",
  cited: `INSERT INTO cited_pages (id, document_id, content_hash, page_from, page_to, area,
       created_at, updated_at)
     SELECT 'cited ' || id, id, content_hash, 1, 1, iif(kind = 'pdf', '{"kind":"page"}',
       '{"kind":"section"}'), created_at, created_at FROM documents WHERE id = ?1`,
};
const NEEDS: Partial<Record<Job, Job>> = { recognised: "text" };

interface Library {
  dataDir: string;
  /** Read before the one at fault, which waits meanwhile. */
  others: Document[];
  bad: Document;
  path: string;
}

const { postMessage } = Worker.prototype;
const cores: Core[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  drawn.tell = () => undefined;
  for (const core of cores.splice(0)) await core.close();
});

const reader = () => pictureReader(tableLines([["Crane hire", "$315"]])).adapters;

async function begin(
  dataDir: string,
  tell: (job: Job, file: string) => unknown = () => undefined,
  scannedFile?: string,
) {
  const { textRecognizer, ...source } = reader();
  let reading = "";
  vi.spyOn(Worker.prototype, "postMessage").mockImplementation(function (this: Worker, ...given) {
    const { job, open } = given[0] as {
      job?: { task: string; file?: string };
      open?: { file: string };
    };
    let met: unknown;
    if (open) met = tell("pictures", open.file);
    else if (job?.task === "metadata") met = tell("metadata", job.file ?? "");
    else if (job?.task === "process") {
      reading = job.file ?? "";
      met = tell("text", reading);
    }
    if (met !== "keeps") postMessage.apply(this, given);
  });
  drawn.tell = (file) => tell("cited", file);
  const core = startCore(dataDir, {
    ...source,
    textRecognitionModelSource: NO_MODEL_FILES,
    textRecognizer: {
      ...textRecognizer,
      async read(picture, number) {
        const scanned = scannedFile ?? reading;
        if (scanned.endsWith(".pdf") && number === SCANNED_PAGE) tell("recognised", scanned);
        return textRecognizer.read(picture, number);
      },
    },
    capturePage: async ({ document }) => {
      await tell("cited", `${document.name}.${document.kind}`);
      return page();
    },
  });
  cores.push(core);
  await core.reconcileDocuments();
  return core;
}

const change = (dataDir: string, id: string, jobs: readonly Job[]) => {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  for (const job of new Set(jobs.flatMap((each) => [NEEDS[each] ?? each, each])))
    db.run(LEFT[job], [id]);
  db.close();
};

interface Row {
  status: string;
  processing_version: number;
  metadata_version: number;
  pictures_read: string | null;
  opened: number;
  stops: number;
  undrawn: number;
}
const rowOf = (dataDir: string, { id }: Document) =>
  queryDatabase<Row>(
    dataDir,
    `SELECT status, processing_version, metadata_version, pictures_read, opened, stops,
       (SELECT count(*) FROM cited_pages c WHERE c.document_id = d.id AND image_type IS NULL)
         AS undrawn
     FROM documents d WHERE id = ?`,
    [id],
  )[0] as Row;
/** Nothing is left to do for it, and nothing it did is held against it. */
const isDone = (dataDir: string, document: Document) =>
  vi.waitFor(() => {
    const row = rowOf(dataDir, document);
    expect(row).toMatchObject({
      status: "ready",
      processing_version: PROCESSING_VERSION,
      metadata_version: METADATA_VERSION,
      opened: 0,
      stops: 0,
      undrawn: 0,
    });
    expect(row.pictures_read).toContain("PP-OCR");
  }, 8_000);
const now = async (core: Core, { id }: Document) =>
  (await core.listDocuments()).find((each) => each.id === id) as Document;

const copyOf = async (dataDir: string) => {
  const to = await createTempDataFolder();
  copyTo(dataDir, to);
  return to;
};
const copyTo = (from: string, to: string) =>
  cpSync(from, to, { recursive: true, filter: (each) => !each.endsWith("-shm") });

/** A start that ends as `job` opens the file: the folder it leaves. */
async function stopIn(
  { dataDir, path, others }: Library,
  ...jobs: (Job | { holdOthers: true })[]
): Promise<string> {
  const holdOthers = jobs.some((each) => typeof each === "object" && each.holdOthers);
  const targetJobs = jobs.filter((each): each is Job => typeof each === "string");
  const left = await createTempDataFolder();
  const met = new Set<Job>();
  let stopped = false;
  const core = await begin(
    dataDir,
    (job, file) => {
      if (holdOthers && job === "text" && basename(file) !== basename(path)) return "keeps";
      if (basename(file) !== basename(path) || !targetJobs.includes(job)) return undefined;
      met.add(job);
      if (met.size === targetJobs.length && !stopped) {
        stopped = true;
        copyTo(dataDir, left);
      }
      // The file stays open until all of them have it.
      if (targetJobs.length === 1) return undefined;
      return job === "cited" ? new Promise(() => {}) : "keeps";
    },
    path,
  );
  await vi.waitFor(() => expect(stopped, targetJobs.join()).toBe(true), 8_000);
  await core.close();
  vi.restoreAllMocks();
  for (const other of others) {
    setRow(
      left,
      other,
      "opened = 0, stops = 0, status = CASE WHEN status = 'extracting' THEN 'queued' ELSE status END",
    );
  }
  return left;
}

/** A start with nothing in its way: what opens the file, until the others are done with. */
async function openedAt({ dataDir, path, others }: Library) {
  const jobs: Job[] = [];
  const core = await begin(
    dataDir,
    (job, file) => {
      if (basename(file) === basename(path)) jobs.push(job);
    },
    path,
  );
  for (const other of others) await isDone(dataDir, other);
  await new Promise((resolve) => setTimeout(resolve, 500));
  return { core, jobs };
}

/** Where the PDF at fault has its scan: two are recognised at once, and only a page tells them. */
const SCANNED_PAGE = 3;
const FILES: Record<Kind, (language: Language, bad: boolean) => Uint8Array> = {
  docx: (language) =>
    picturedFile(
      "docx",
      language === "English"
        ? ["The fees are below.", "They hold for a year."]
        : ["费用见下表。", "有效期为一年。"],
    ),
  pdf: (_language, bad) =>
    buildPdf([
      { lines: ["The council met on 3 March."] },
      ...(bad ? [{ lines: ["The fees hold for a year."] }] : []),
      { scan: picture },
    ]),
};
const NAMES = { English: "Fees", 中文: "港口费用" };

const made = mkdtempSync(join(tmpdir(), "stopped-pairs-"));
afterAll(() => rmSync(made, { recursive: true, force: true }));
const libraries = new Map<string, Library>();

/** Three files of a kind, read whole: made once for all the tests. */
async function readLibrary(kind: Kind, language: Language): Promise<Library> {
  const known = libraries.get(`${kind} ${language}`);
  if (known) return known;
  const folder = join(made, kind, language, "files");
  const dataDir = join(made, kind, language, "data");
  for (const each of [folder, dataDir]) mkdirSync(each, { recursive: true });
  const core = await begin(dataDir);
  const add = async (name: string, isBad = false) => {
    const file = FILES[kind](language, isBad);
    const path = await writeSourceFile(folder, `${name}.${kind}`, file);
    const [document] = await addAndProcess(core, [path]);
    await isDone(dataDir, document as Document);
    return { document: document as Document, path };
  };
  const others = [
    (await add(`${NAMES[language]} 1`)).document,
    (await add(`${NAMES[language]} 2`)).document,
  ];
  const { document: bad, path } = await add(NAMES[language], true);
  // A page that no Note cites goes at a start.
  const { id } = await core.createMind({ title: "Cited" });
  const client = await connectToMind(core, id);
  const { content } = readMind(client).toJSON();
  const location =
    kind === "pdf" ? { kind: "page", from: 1, to: 1 } : { kind: "section", from: 1, to: 1 };
  writeMind(client, [
    ...(content ?? []),
    {
      type: "paragraph",
      content: [bad, ...others].map((each) =>
        citationNode(each, "Fees", 1, { location } as Partial<CitationAttributes>),
      ),
    },
  ]);
  await client.settled();
  core.close();
  vi.restoreAllMocks();
  const library = { dataDir, others, bad, path };
  libraries.set(`${kind} ${language}`, library);
  return library;
}

/** A Library of its own in which these jobs are left to do for each file. */
async function libraryWith(kind: Kind, language: Language, jobs: readonly Job[]) {
  const read = await readLibrary(kind, language);
  const library = { ...read, dataDir: await copyOf(read.dataDir) };
  for (const { id } of [library.bad, ...library.others]) change(library.dataDir, id, jobs);
  return library;
}

async function isAside(library: Library) {
  const { core, jobs } = await openedAt(library);
  expect(jobs).toEqual([]);
  expect(await now(core, library.bad)).toMatchObject({
    status: "failed",
    failure: { reason: "app-stopped" },
  });
  expect((await core.readDocumentText(library.bad.id)).pages.length).toBeGreaterThan(0);
  await core.retryDocument(library.bad.id);
  await vi.waitFor(
    async () =>
      expect(await now(core, library.bad)).toMatchObject({ status: "ready", failure: null }),
    20_000,
  );
  core.close();
  // A page that waited with its file is drawn at the next start.
  await begin(library.dataDir);
  await isDone(library.dataDir, library.bad);
}

const PAIRS: [Kind, Job, Job][] = [
  ["docx", "text", "text"],
  ["docx", "text", "pictures"],
  ["docx", "text", "cited"],
  ["docx", "metadata", "metadata"],
  ["docx", "metadata", "pictures"],
  ["docx", "metadata", "cited"],
  ["docx", "pictures", "pictures"],
  ["docx", "pictures", "cited"],
  ["docx", "cited", "text"],
  ["docx", "cited", "metadata"],
  ["docx", "cited", "pictures"],
  ["docx", "cited", "cited"],
  ["pdf", "text", "recognised"],
  ["pdf", "recognised", "text"],
  ["pdf", "recognised", "recognised"],
  ["pdf", "recognised", "pictures"],
  ["pdf", "recognised", "cited"],
  ["pdf", "cited", "recognised"],
];

describe("a file that stops the app in two of its jobs", { timeout: 60_000 }, () => {
  // protects=a file waits for Retry after two stops, in whichever two jobs, and Retry reads it whole; fails_when=the end of one job clears the stops while another waits for the file, or a job opens it at the third start
  test.each(PAIRS.map((pair, at) => [...pair, at % 2 === 0 ? "English" : "中文"] as const))(
    "%s: %s, then %s (%s)",
    async (kind, first, second, language) => {
      const library = await libraryWith(
        kind,
        language,
        [first, second].filter((job, at) => at === 0 || job !== "cited"),
      );
      const once = await stopIn(library, first);
      // The first start may have done it before the stop.
      if (second !== first) change(once, library.bad.id, [second]);
      const twice = await stopIn({ ...library, dataDir: once }, second);
      await isAside({ ...library, dataDir: twice });
    },
  );

  // protects=a file waiting to be read again whose cited page stops the app isn't opened at the third start (#5198); fails_when=a Document that waits to be read is passed over as the files are put aside
  test.each(["English", "中文"] as const)(
    "is put aside while it waits to be read again (%s)",
    async (language) => {
      const library = await libraryWith("docx", language, ["cited", "text"]);
      let { dataDir } = library;
      for (let stop = 1; stop <= 2; stop++) {
        // Hold the other files' reading jobs so `bad` is still queued when `cited` opens it.
        dataDir = await stopIn({ ...library, dataDir }, "cited", { holdOthers: true });
        expect(rowOf(dataDir, library.bad)).toMatchObject({ status: "queued", opened: 1 });
      }
      await isAside({ ...library, dataDir });
    },
  );

  // protects=a file caught while both cited and text have started is still put aside after two stops and not opened at the third start; fails_when=extracting + opened together miscount or skip quarantine
  test("is put aside after two stops when reading has already started beside cited", async () => {
    const library = await libraryWith("docx", "English", ["cited", "text"]);
    let { dataDir } = library;
    for (let stop = 1; stop <= 2; stop++) {
      dataDir = await stopIn({ ...library, dataDir }, "cited", "text");
      expect(rowOf(dataDir, library.bad)).toMatchObject({ status: "extracting", opened: 1 });
    }
    await isAside({ ...library, dataDir });
  });

  // protects=a file two jobs have open as the app stops is read at the next start; fails_when=one end of the app counts as many stops as jobs had the file
  test.each(["English", "中文"] as const)(
    "counts one stop when two of them have it open (%s)",
    async (language) => {
      const library = await libraryWith("docx", language, ["cited", "text"]);
      const dataDir = await stopIn(library, "cited", "text");
      const jobs: Job[] = [];
      const core = await begin(dataDir, (job, file) => {
        if (basename(file) === basename(library.path)) jobs.push(job);
      });
      expect(rowOf(dataDir, library.bad)).toMatchObject({ stops: 1 });
      await isDone(dataDir, library.bad);
      expect(new Set(jobs)).toEqual(new Set(["cited", "text"]));
      expect((await now(core, library.bad)).failure).toBeNull();
    },
  );

  // protects=a file still open in one job as another lets go of it is known if the app then stops; fails_when=the end of the first job takes the mark off
  test("counts a stop after one of two jobs let go of it", async () => {
    const library = await libraryWith("docx", "English", ["cited", "metadata"]);
    const left = await createTempDataFolder();
    let citedOpened = false;
    let isLeft = false;
    await begin(library.dataDir, (job, file) => {
      if (job === "cited" && basename(file) === basename(library.path)) {
        citedOpened = true;
        return new Promise(() => {});
      }
      return undefined;
    });
    await vi.waitFor(() => {
      expect(citedOpened).toBe(true);
      expect(rowOf(library.dataDir, library.bad)).toMatchObject({
        metadata_version: METADATA_VERSION,
        opened: 1,
      });
      if (!isLeft) copyTo(library.dataDir, left);
      isLeft = true;
    }, 8_000);
    await begin(left, (job) => (job === "cited" ? new Promise(() => {}) : undefined));
    expect(rowOf(left, library.bad)).toMatchObject({ stops: 1 });
  });

  // protects=quitting the app while it has a file open is never held against the file; fails_when=a quit leaves the mark, so that the third start puts the file aside
  test("counts no stop when the User quits", async () => {
    const library = await libraryWith("docx", "中文", ["cited", "text"]);
    for (let quit = 1; quit <= 3; quit++) {
      const met = new Set<Job>();
      const core = await begin(library.dataDir, (job, file) => {
        if (basename(file) !== basename(library.path)) return undefined;
        met.add(job);
        return job === "cited" ? new Promise(() => {}) : "keeps";
      });
      await vi.waitFor(() => expect(met.size).toBe(2), 8_000);
      core.close();
      vi.restoreAllMocks();
      expect(rowOf(library.dataDir, library.bad)).toMatchObject({ opened: 0, stops: 0 });
    }
    await begin(library.dataDir);
    await isDone(library.dataDir, library.bad);
  });
});

const setRow = (dataDir: string, { id }: Document, set: string) => {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  db.run(`UPDATE documents SET ${set} WHERE id = ?`, [id]);
  db.close();
};

describe("a stop with a file open that nothing is left to do for", { timeout: 60_000 }, () => {
  // protects=a stop doesn't count against a file for good, so another much later doesn't put it aside; fails_when=stops stays 1 where no job waits for the file
  test.each(["English", "中文"] as const)("counts no longer (%s)", async (language) => {
    const library = await libraryWith("docx", language, []);
    for (let stop = 1; stop <= 3; stop++) {
      setRow(library.dataDir, library.bad, "opened = 1");
      const core = await begin(library.dataDir);
      await isDone(library.dataDir, library.bad);
      expect((await now(core, library.bad)).failure).toBeNull();
      core.close();
    }
  });

  // protects=a file put aside after two stops still waits for Retry at each later start; fails_when=a start clears its stops because nothing waits for it
  test("leaves a file that was put aside as it is", async () => {
    const library = await libraryWith("docx", "中文", []);
    setRow(library.dataDir, library.bad, "opened = 1, stops = 1");
    for (let start = 1; start <= 2; start++) {
      const core = await begin(library.dataDir);
      expect((await now(core, library.bad)).failure).toMatchObject({ reason: "app-stopped" });
      expect(rowOf(library.dataDir, library.bad)).toMatchObject({ stops: 2 });
      core.close();
    }
    await isAside(library);
  });
});

describe("a job of its own whose writes are refused", { timeout: 60_000 }, () => {
  const JOBS: [Kind, Job, Language][] = [
    ["docx", "text", "English"],
    ["pdf", "recognised", "中文"],
    ["docx", "metadata", "中文"],
    ["docx", "pictures", "English"],
    ["pdf", "cited", "中文"],
    ["docx", "cited", "English"],
  ];
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const allDone = async ({ dataDir, bad, others }: Library) => {
    for (const each of [bad, ...others]) await isDone(dataDir, each);
  };

  // protects=the app answers on a full disk with a file waiting to be opened, opens none it can't mark, and goes on once there is space; fails_when=the job asks for its next turn at once, or stops for good
  test.each(JOBS)(
    "%s, %s: answers and goes on, full as it starts (%s)",
    async (kind, job, language) => {
      const library = await libraryWith(kind, language, [job]);
      // Told to be read again at an earlier start: a start that can't write that doesn't come up.
      if (job === "text" || job === "recognised")
        for (const each of [library.bad, ...library.others])
          setRow(library.dataDir, each, "status = 'queued'");
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      shortRests();
      const free = fillDisk(library.dataDir);
      const opened: string[] = [];
      const core = await begin(library.dataDir, (_, file) => opened.push(file));
      await pause(1_000);
      expect(await core.listDocuments()).toHaveLength(3);
      expect(opened).toEqual([]);
      free();
      await allDone(library);
    },
  );

  // protects=what a job read is stored once there is space, though the disk filled as it had the file open; fails_when=the file is opened over and over, is left out for good, or its mark stays
  test.each(JOBS)(
    "%s, %s: answers and goes on, full as it reads (%s)",
    async (kind, job, language) => {
      const library = await libraryWith(kind, language, [job]);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      shortRests();
      let free: (() => void) | undefined;
      let opened = 0;
      const core = await begin(library.dataDir, () => {
        opened++;
        free ??= fillDisk(library.dataDir);
      });
      await vi.waitFor(() => expect(free).toBeDefined(), 8_000);
      await pause(1_000);
      expect(await core.listDocuments()).toHaveLength(3);
      expect(opened).toBeLessThan(10);
      free?.();
      await allDone(library);
    },
  );

  // protects=a file whose job is done, but that couldn't be written to be closed, doesn't count as open in a later stop; fails_when=its mark is tried once only
  test.each(["English", "中文"] as const)(
    "takes a mark off later that it couldn't at once (%s)",
    async (language) => {
      const library = await libraryWith("docx", language, ["metadata"]);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const db = openDatabase(join(library.dataDir, DATABASE_FILE));
      db.run(`CREATE TRIGGER kept_open BEFORE UPDATE OF opened ON documents WHEN NEW.opened = 0
        BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
      const core = await begin(library.dataDir);
      await vi.waitFor(
        () =>
          expect(rowOf(library.dataDir, library.bad)).toMatchObject({
            metadata_version: METADATA_VERSION,
            opened: 1,
          }),
        8_000,
      );
      db.run("DROP TRIGGER kept_open");
      db.close();
      core.close();
      expect(rowOf(library.dataDir, library.bad)).toMatchObject({ opened: 0, stops: 0 });
    },
  );

  // protects=quitting on a full disk with a file open ends whole, and the next start reads it; fails_when=the quit throws, or the file is put aside or its pictures left out for good
  test.each(JOBS)(
    "%s, %s: quits and is done at the next start (%s)",
    async (kind, job, language) => {
      const library = await libraryWith(kind, language, [job]);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      let free: (() => void) | undefined;
      const core = await begin(library.dataDir, () => {
        free ??= fillDisk(library.dataDir);
      });
      await vi.waitFor(() => expect(free).toBeDefined(), 8_000);
      await pause(300);
      await core.close();
      free?.();
      await begin(library.dataDir);
      await allDone(library);
    },
  );
});
