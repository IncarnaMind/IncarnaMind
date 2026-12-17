import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Worker } from "node:worker_threads";
import { expect, test, vi } from "vitest";
import type { Document, TextRecognizer } from "../../src/core";
import type { WorkerRequest } from "../../src/core/documents/processing";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import { createTempDataFolder, NO_MODEL_FILES, startCore } from "../helpers/core";
import {
  createSourceFolder,
  waitForDocuments,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { buildPdf } from "../helpers/pdf";

/** The runs of the file named `late.file`: their worker never gets the core's stop. */
const late = vi.hoisted(() => ({ file: "", runs: new Set<number>() }));

vi.mock("../../src/core/documents/worker?nodeWorker", async (importOriginal) => {
  const real = await importOriginal<{ default: (options: object) => Worker }>();
  return {
    default: (options: object) => {
      const thread = real.default(options);
      const post = thread.postMessage.bind(thread);
      thread.postMessage = (message: WorkerRequest) => {
        if ("job" in message && message.job.task === "process" && message.job.file === late.file) {
          late.runs.add(message.id);
        }
        if ("stop" in message && late.runs.has(message.id)) return;
        post(message);
      };
      return thread;
    },
  };
});

const picture = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg"));
const PAGES = 13;

// protects=a scan sent to wait its turn as its last page is read still ends ready when it finishes before its stop lands, and is never read again (#2080); fails_when=it is left queued with nothing to read it, or read a second time; no_claim=when a worker's stop lands, which the test holds back.
test("a scan that finishes before its stop lands ends ready, not queued", async () => {
  const dataDir = await createTempDataFolder();
  const pages = Object.fromEntries(
    Array.from({ length: PAGES }, (_, index) => [index + 1, { lines: ["Tide tables."] }]),
  );
  const fake = createFakeTextRecognizer({ script: { pages } });
  let lastAsked = () => {};
  const lastPageAsked = new Promise<void>((resolve) => {
    lastAsked = resolve;
  });
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let asked = 0;
  const recognizer: TextRecognizer = {
    load: (files) => fake.load(files),
    async read(page, number) {
      asked++;
      if (number === PAGES) {
        lastAsked();
        await released;
      }
      return fake.read(page, number);
    },
    readFile: (file, number) => fake.readFile(file, number),
    close: () => fake.close(),
  };
  const core = startCore(dataDir, {
    textRecognizer: recognizer,
    textRecognitionModelSource: NO_MODEL_FILES,
    scansAtOnce: 1,
  });
  const statuses: string[] = [];
  try {
    const sources = await createSourceFolder();
    // Past its first twelve pages, the long scan gives way to a scan found after it.
    late.file = await writeSourceFile(
      sources,
      "Long scan.pdf",
      buildPdf(Array.from({ length: PAGES }, () => ({ scan: picture }))),
    );
    const [long] = (await core.addDocuments([late.file])).documents as [Document];
    core.on("document.status", (document) => {
      if (document.id === long.id) statuses.push(document.status);
    });
    await lastPageAsked;

    const short = await writeSourceFile(
      sources,
      "Short scan.pdf",
      buildPdf([{ scan: picture }, { scan: picture }]),
    );
    const [next] = (await core.addDocuments([short])).documents as [Document];
    await waitForDocuments(core, (each) => {
      expect(each.find((document) => document.id === long.id)?.status).toBe("queued");
    });
    release();

    const done = await waitForProcessing(core, [long.id, next.id], 45_000);
    expect(done.map((document) => document.status)).toEqual(["ready", "ready"]);
    expect(statuses.at(-1)).toBe("ready");
    expect(asked).toBe(PAGES + 2);
  } finally {
    core.close();
  }
}, 120_000);
