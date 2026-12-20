/**
 * Scans take turns by their first pages (#2308): every scan's first 12 pages are read before any
 * scan's later ones, so a short scan found after a long one isn't held behind it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Document, TextRecognizer } from "../../src/core";
import {
  type DocumentHead,
  type ReadingChannel,
  runJob,
  SCAN_HEAD,
} from "../../src/core/documents/processing";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import { createTempDataFolder, NO_MODEL_FILES, startCore } from "../helpers/core";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { buildPdf } from "../helpers/pdf";

const picture = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg"));
const scanOf = (pages: number) =>
  buildPdf(Array.from({ length: pages }, () => ({ scan: picture })));
const reader = (pages: number) =>
  createFakeTextRecognizer({
    script: {
      pages: Object.fromEntries(
        Array.from({ length: pages }, (_, index) => [index + 1, { lines: ["Tide tables."] }]),
      ),
    },
  });

// protects=a short scan found while a long one reads past its first 12 pages is read whole before the long one's next page, and the long one then reads on from the page it was at; fails_when=the long scan reads on to its end first, or starts again from its first page; no_claim=how many scans are read at once, which scanLane.test.ts covers.
test("a short scan found after a long one is read before the long one's later pages", async () => {
  const LONG = 14;
  const fake = reader(LONG);
  const order: number[] = [];
  let pastFirstPages = () => {};
  const longPastFirstPages = new Promise<void>((resolve) => {
    pastFirstPages = resolve;
  });
  let shortStarted = () => {};
  // Left unanswered, the long scan reads on after half a minute and the order below says so.
  const shortStart = new Promise<void>((resolve) => {
    shortStarted = resolve;
    setTimeout(resolve, 30_000).unref();
  });
  const recognizer: TextRecognizer = {
    load: (files) => fake.load(files),
    async read(page, number) {
      order.push(number);
      if (number === SCAN_HEAD.pages + 1) {
        pastFirstPages();
        await shortStart;
      } else if (number === 1 && order.filter((asked) => asked === 1).length === 2) shortStarted();
      return fake.read(page, number);
    },
    readFile: (file, number) => fake.readFile(file, number),
    close: () => fake.close(),
  };
  const core = startCore(await createTempDataFolder(), {
    textRecognizer: recognizer,
    textRecognitionModelSource: NO_MODEL_FILES,
    scansAtOnce: 1,
  });
  try {
    const sources = await createSourceFolder();
    const long = await writeSourceFile(sources, "Long scan.pdf", scanOf(LONG));
    const [first] = (await core.addDocuments([long])).documents as [Document];
    await longPastFirstPages;
    const short = await writeSourceFile(sources, "Short scan.pdf", scanOf(2));
    const [second] = (await core.addDocuments([short])).documents as [Document];

    const done = await waitForProcessing(core, [first.id, second.id], 90_000);
    expect(done.map((document) => document.status)).toEqual(["ready", "ready"]);
    // The long scan's 13th page, asked for as it gave way, is read in its next turn.
    expect(order.join(" ")).toBe("1 2 3 4 5 6 7 8 9 10 11 12 13 1 2 13 14");
  } finally {
    core.close();
  }
}, 120_000);

describe("A scan says its first pages only when pages follow them", { timeout: 120_000 }, () => {
  // protects=a scan with scanned pages after its first 12 says those 12 once, before reading on, while a scan of 12 pages or fewer says nothing, its whole read being a moment away; fails_when=a short scan stops to give way just before it ends, or a long one never says its first pages; no_claim=the order scans are read in, which the test above covers.
  test.each([
    [14, 1],
    [12, 0],
  ])("a %i-page scan says its first pages %i time(s)", async (pages, times) => {
    const sources = await createSourceFolder();
    const file = await writeSourceFile(sources, "Quay survey.pdf", scanOf(pages));
    const fake = reader(pages);
    // The fake reads no model files.
    await fake.load({ detector: "", recognizer: "" });
    const said: { head: DocumentHead; after: number }[] = [];
    let read = 0;
    const channel: ReadingChannel = {
      signal: new AbortController().signal,
      progress: () => undefined,
      log: () => undefined,
      head: (head) => said.push({ head, after: read }),
      read: (page, pagePicture) => {
        read++;
        return fake.read(pagePicture, page);
      },
      readFile: () => new Promise(() => undefined),
    };
    const result = await runJob(
      {
        task: "process",
        documentId: "scan",
        kind: "pdf",
        file,
        scan: { reader: "fake", keep: null, head: SCAN_HEAD },
      },
      channel,
    );
    expect(result.outcome).toBe("ready");
    expect(said.map(({ head, after }) => [head.units.length, after])).toEqual(
      Array(times).fill([12, 12]),
    );
  });
});
