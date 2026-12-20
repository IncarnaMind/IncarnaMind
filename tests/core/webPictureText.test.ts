/**
 * A saved web page's pictures are read on this computer (#756), saying how
 * far it is: a chart's text is found by search, cited as "§ Results, figure
 * 1" and checked against what was read, and its card says it was read from a
 * picture. A picture that can't be read keeps its description alone.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { describe, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import type { TextRecognizer } from "../../src/core/adapters";
import { PROCESSING_VERSION } from "../../src/core/documents/processing";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, NO_MODEL_FILES, queryDatabase, startCore } from "../helpers/core";
import { waitForDocuments, waitForProcessing } from "../helpers/documents";
import { startWeb } from "../helpers/web";

const REPORT = readFileSync(new URL("../fixtures/web/report.html", import.meta.url));
const ARTICLE = readFileSync(new URL("../fixtures/web/article.html", import.meta.url));

const png = (width: number, height: number) => createCanvas(width, height).toBuffer("image/png");

const CHART_LINES = ["Revenue by quarter", "Q1 2026 41.2", "Q2 2026 44.9"];

/** Reads the chart's lines from the first picture; the second one fails, as a model can. */
function recognizer(): TextRecognizer {
  const fake = createFakeTextRecognizer({
    script: { pages: { "1": { lines: CHART_LINES, unsure: ["44.9"] } } },
  });
  return {
    load: (files) => fake.load(files),
    read: (picture, page) => fake.read(picture, page),
    async readFile(file, page) {
      if (page === 2) throw new Error("The model failed on this picture.");
      return fake.readFile(file, page);
    },
    close: () => fake.close(),
  };
}

async function startSite() {
  const served = (body: Buffer) => () => ({
    status: 200,
    headers: { "Content-Type": "image/png" },
    body,
  });
  return startWeb({
    "/report": () => ({ status: 200, body: REPORT }),
    "/article": () => ({ status: 200, body: ARTICLE }),
    "/charts/revenue.png": served(png(400, 300)),
    "/harbour/berth.jpg": served(png(640, 480)),
  });
}

describe("A web page's pictures, read", { timeout: 30_000 }, () => {

  test("a page saved with pictures before they were read has them read once, at startup, and a page without any isn't processed again", async () => {
    const web = await startSite();
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir, web.adapters);
    const saved = async (path: string) => {
      const result = await first.saveWebPage({ address: `http://127.0.0.1:${web.port}${path}` });
      if (result.outcome !== "saved") throw new Error(JSON.stringify(result));
      return result.document.id;
    };
    const report = await saved("/report");
    const article = await saved("/article");
    await waitForProcessing(first, [report, article]);
    first.close();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run("UPDATE documents SET processing_version = 9");
      // The page without pictures isn't the subject: it stays as this version built it.
      db.run("UPDATE documents SET processing_version = ? WHERE id = ?", [
        BigInt(PROCESSING_VERSION),
        article,
      ]);
    } finally {
      db.close();
    }

    const second = startCore(dataDir, {
      ...web.adapters,
      textRecognizer: recognizer(),
      textRecognitionModelSource: NO_MODEL_FILES,
    });
    const statuses = Object.fromEntries(
      (await second.listDocuments()).map((document) => [document.id, document.status]),
    );
    expect(statuses).toEqual({ [report]: "queued", [article]: "ready" });
    await waitForProcessing(second, [report]);
    expect(await second.searchPassages("44.9", { mode: "keyword" })).toHaveLength(1);
    second.close();

    const third = startCore(dataDir, {
      ...web.adapters,
      textRecognizer: recognizer(),
      textRecognitionModelSource: NO_MODEL_FILES,
    });
    expect((await third.listDocuments()).every((document) => document.status === "ready")).toBe(
      true,
    );
    third.close();
  });

  test("a page whose pictures are being read when the app quits in good order is read again at the next start", async () => {
    const web = await startSite();
    const dataDir = await createTempDataFolder();
    const slow = createFakeTextRecognizer({
      script: { pages: { "1": { lines: CHART_LINES } } },
      delayMs: 5_000,
    });
    const core = startCore(dataDir, {
      ...web.adapters,
      textRecognizer: slow,
      textRecognitionModelSource: NO_MODEL_FILES,
    });
    const result = await core.saveWebPage({ address: `http://127.0.0.1:${web.port}/report` });
    if (result.outcome !== "saved") throw new Error(JSON.stringify(result));
    await waitForDocuments(core, (documents) => {
      expect(documents.find((each) => each.id === result.document.id)?.status).toBe("extracting");
    });
    core.close();
    expect(
      queryDatabase(dataDir, "SELECT status FROM documents WHERE id = ?", [result.document.id]),
    ).toEqual([{ status: "queued" }]);

    const again = startCore(dataDir, {
      ...web.adapters,
      textRecognizer: recognizer(),
      textRecognitionModelSource: NO_MODEL_FILES,
    });
    const [page] = await waitForProcessing(again, [result.document.id]);
    expect(page?.failure).toBeNull();
    expect(await again.searchPassages("44.9", { mode: "keyword" })).toHaveLength(1);
    again.close();
  });
});
