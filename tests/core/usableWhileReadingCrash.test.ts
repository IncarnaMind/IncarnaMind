import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Worker } from "node:worker_threads";
import { expect, onTestFinished, test, vi } from "vitest";
import type { Core, Document, RecognizedLine, TextRecognizer } from "../../src/core";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import { createTempDataFolder, NO_MODEL_FILES, startCore } from "../helpers/core";
import { createSourceFolder, writeSourceFile } from "../helpers/documents";
import { buildPdf } from "../helpers/pdf";

const threads = vi.hoisted(() => [] as Worker[]);

vi.mock("../../src/core/documents/worker?nodeWorker", async (importOriginal) => {
  const real = await importOriginal<{ default: (options: object) => Worker }>();
  return {
    default: (options: object) => {
      const thread = real.default(options);
      threads.push(thread);
      return thread;
    },
  };
});

const picture = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg"));

function listed(core: Core, id: string, check: (document?: Document) => void) {
  return new Promise<Document | undefined>((resolve) => {
    const attempt = () =>
      void core.listDocuments().then((documents) => {
        const document = documents.find((each) => each.id === id);
        try {
          check(document);
        } catch {
          return;
        }
        stop();
        resolve(document);
      });
    const stop = core.on("document.status", attempt);
    attempt();
  });
}

// protects=the processing of a PDF's scanned pages stops (a crash) after its text pages were stored: its row shows the failure with its text still usable, and no reading goes on; fails_when=it still says its pictures are read, or reads them again at each start; no_claim=what Retry reads.
test("a PDF whose picture reading stops shows the failure, not the reading", async () => {
  const dataDir = await createTempDataFolder();
  const fake = createFakeTextRecognizer({ script: { pages: {} } });
  let asked = () => {};
  const held = new Promise<void>((resolve) => {
    asked = resolve;
  });
  const recognizer: TextRecognizer = {
    load: (files) => fake.load(files),
    read: (): Promise<RecognizedLine[]> => {
      asked();
      return new Promise(() => {});
    },
    readFile: (file, page) => fake.readFile(file, page),
    close: () => fake.close(),
  };
  const core = startCore(dataDir, {
    textRecognizer: recognizer,
    textRecognitionModelSource: NO_MODEL_FILES,
  });
  onTestFinished(() => core.close());
  const sources = await createSourceFolder();
  const pdf = buildPdf([
    { lines: ["The harbour plan names wombat1 berths for the cranes."] },
    { scan: picture },
  ]);
  const file = await writeSourceFile(sources, "Harbour plan.pdf", pdf);
  const {
    documents: [added],
  } = await core.addDocuments([file]);
  if (!added) throw new Error("The PDF wasn't added.");
  await listed(core, added.id, (document) => expect(document?.stillReading?.pages).toEqual([2]));
  await held;

  for (const thread of threads.splice(0)) await thread.terminate();

  const stopped = await listed(core, added.id, (document) =>
    expect(document?.status).toBe("failed"),
  );
  expect(stopped?.stillReading).toBeUndefined();
  expect(
    (await core.searchPassages("wombat1", { mode: "keyword" })).map((each) => each.documentId),
  ).toEqual([added.id]);
});
