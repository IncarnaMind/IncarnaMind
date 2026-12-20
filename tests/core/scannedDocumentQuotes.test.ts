/**
 * Scanned quotes and scan-upgrade retention (#397, #535, #756, #4689): `readScannedQuote` reports
 * unsure words on scanned PDF pages and OCR'd web-page figures, and a scan-reader upgrade at
 * startup keeps cited pages as they were while re-reading uncited pages (`keptScans`,
 * `createDocuments` `citedAtStart`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { describe, expect, test } from "vitest";
import { CITATION_NODE, DATABASE_FILE, type TextRecognizer } from "../../src/core";
import { SCAN_CURRENT_SINCE } from "../../src/core/documents/processing";
import { createFakeTextRecognizer, type FakeScanScript } from "../../src/core/documents/scan/fake";
import { BUILT_IN_TEXT_RECOGNITION_MODEL } from "../../src/core/documents/scan/model";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, NO_MODEL_FILES, queryDatabase, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { buildPdf } from "../helpers/pdf";
import { startWeb } from "../helpers/web";

const SCANS = join(import.meta.dirname, "../fixtures/scans");
const picture = (name: string) => readFileSync(join(SCANS, `${name}.jpg`));
const REPORT = readFileSync(new URL("../fixtures/web/report.html", import.meta.url));
const READER = BUILT_IN_TEXT_RECOGNITION_MODEL.reader;

function countingRecognizer(script: FakeScanScript) {
  const read: number[] = [];
  const fake = createFakeTextRecognizer({ script });
  const recognizer: TextRecognizer = {
    load: (files) => fake.load(files),
    read: (image, page) => {
      read.push(page);
      return fake.read(image, page);
    },
    readFile: (file, page) => fake.readFile(file, page),
    close: () => fake.close(),
  };
  return { recognizer, read };
}

describe("Scanned Document quotes and cited scan retention (#4689)", { timeout: 60_000 }, () => {
  test("readScannedQuote reports unsure words on a scanned PDF page and OCR'd figures on a saved web page", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const line = "The gauge read 2o25 on 14 May.";
    const chartLines = ["Revenue by quarter", "Q1 2026 41.2", "Q2 2026 44.9"];
    const fakePdf = createFakeTextRecognizer({
      script: { pages: { 1: { lines: [line] } } },
    });
    const fakeWeb = createFakeTextRecognizer({
      script: { pages: { 1: { lines: chartLines, unsure: ["44.9"] } } },
    });
    const combined: TextRecognizer = {
      load: async (files) => {
        await fakePdf.load(files);
        await fakeWeb.load(files);
      },
      read: (img, page) => fakePdf.read(img, page),
      readFile: async (file, page) => {
        if (page === 2) throw new Error("Unreadable figure.");
        return fakeWeb.readFile(file, page);
      },
      close: async () => {
        await fakePdf.close();
        await fakeWeb.close();
      },
    };
    const png = (w: number, h: number) => createCanvas(w, h).toBuffer("image/png");
    const web = await startWeb({
      "/report": () => ({ status: 200, body: REPORT }),
      "/charts/revenue.png": () => ({
        status: 200,
        headers: { "Content-Type": "image/png" },
        body: png(400, 300),
      }),
      "/harbour/berth.jpg": () => ({
        status: 200,
        headers: { "Content-Type": "image/png" },
        body: png(640, 480),
      }),
    });
    const core = startCore(dataDir, {
      ...web.adapters,
      textRecognizer: combined,
      textRecognitionModelSource: NO_MODEL_FILES,
    });
    try {
      const [pdfDoc] = await addAndProcess(core, [
        await writeSourceFile(sources, "Gauge.pdf", buildPdf([{ scan: picture("en-clean") }])),
      ]);
      if (!pdfDoc?.contentHash) throw new Error("PDF wasn't processed.");

      expect(
        await core.readScannedQuote({
          documentId: pdfDoc.id,
          contentHash: pdfDoc.contentHash,
          pageFrom: 1,
          pageTo: 1,
          quote: line,
        }),
      ).toEqual({ from: "scan", unsure: ["2o25"] });

      // A quote not on the page returns null
      expect(
        await core.readScannedQuote({
          documentId: pdfDoc.id,
          contentHash: pdfDoc.contentHash,
          pageFrom: 1,
          pageTo: 1,
          quote: "Words not present anywhere on this page",
        }),
      ).toBeNull();

      // Web page figure OCR: `readScannedQuote` reports `from: "picture"` and unsure figure words
      const saved = await core.saveWebPage({ address: `http://127.0.0.1:${web.port}/report` });
      if (saved.outcome !== "saved") throw new Error(JSON.stringify(saved));
      const [pageDoc] = await waitForProcessing(core, [saved.document.id]);
      if (!pageDoc?.contentHash) throw new Error("Web page wasn't processed.");
      const units = queryDatabase<{ page: number; text: string }>(
        dataDir,
        `SELECT page, text FROM document_pages
         WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL ORDER BY page`,
        [pageDoc.id, pageDoc.contentHash],
      );
      const figUnit = units.find((u) => u.text.includes("Q2 2026 44.9"));
      if (!figUnit) throw new Error("Figure text wasn't read.");
      expect(
        await core.readScannedQuote({
          documentId: pageDoc.id,
          contentHash: pageDoc.contentHash,
          pageFrom: figUnit.page,
          pageTo: figUnit.page,
          quote: "Q2 2026 44.9",
        }),
      ).toEqual({ from: "picture", unsure: ["44.9"] });
    } finally {
      core.close();
    }
  });

  test("upgrading the scan reader at startup keeps cited pages as read and re-reads uncited pages (keptScans, citedAtStart)", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const page1Line = "This Agreement may be terminated on 30 days notice.";
    const page2Line = "The northern estuary survey recorded 12 buoys.";
    const first = countingRecognizer({
      pages: {
        1: { lines: [page1Line] },
        2: { lines: [page2Line] },
      },
    });
    const pdf = buildPdf([{ scan: picture("en-clean") }, { scan: picture("en-noisy") }]);
    const core = startCore(dataDir, {
      textRecognizer: first.recognizer,
      textRecognitionModelSource: NO_MODEL_FILES,
    });
    const [doc] = await addAndProcess(core, [await writeSourceFile(sources, "Agreement.pdf", pdf)]);
    if (!doc?.contentHash) throw new Error("PDF wasn't processed.");

    // Cite page 1 in a Note so startup upgrade keeps page 1's scan while re-reading page 2
    const mind = await core.createMind({ title: "Review" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Termination notice " },
          {
            type: CITATION_NODE,
            attrs: {
              passageId: "p-1",
              documentId: doc.id,
              documentName: doc.name,
              contentHash: doc.contentHash,
              pageFrom: 1,
              pageTo: 1,
              location: { kind: "page", from: 1, to: 1 },
              quote: page1Line,
              check: "found",
            },
          },
          { type: "text", text: "." },
        ],
      },
    ]);
    await client.settled();
    core.close();

    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run(
        `UPDATE document_pages SET label = json_set(label, '$.scan.reader', 'PP-OCRv4 mobile/1')
         WHERE document_id = ?`,
        [doc.id],
      );
      db.run("UPDATE documents SET status = 'queued', processing_version = ? WHERE id = ?", [
        BigInt(SCAN_CURRENT_SINCE - 1),
        doc.id,
      ]);
    } finally {
      db.close();
    }

    const upgraded = countingRecognizer({
      pages: {
        1: { lines: ["This Agreernent may be terminated on 30 days notice."] },
        2: { lines: ["The northern estuarine survey recorded 12 buoys."] },
      },
    });
    const restarted = startCore(dataDir, {
      textRecognizer: upgraded.recognizer,
      textRecognitionModelSource: NO_MODEL_FILES,
    });
    try {
      const [reread] = await waitForProcessing(restarted, [doc.id]);
      expect(reread?.status).toBe("ready");
      expect(upgraded.read).toEqual([2]);
      const units = queryDatabase<{ page: number; text: string; label: string }>(
        dataDir,
        `SELECT page, text, label FROM document_pages
         WHERE document_id = ? AND content_hash = ? AND deleted_at IS NULL ORDER BY page`,
        [doc.id, doc.contentHash],
      );
      expect(units[0]?.text).toContain(page1Line);
      expect(JSON.parse(units[0]?.label ?? "{}").scan.reader).toBe("PP-OCRv4 mobile/1");
      expect(units[1]?.text).toContain("northern estuarine");
      expect(JSON.parse(units[1]?.label ?? "{}").scan.reader).toBe(READER);
    } finally {
      restarted.close();
    }
  });
});
