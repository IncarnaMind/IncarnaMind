import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { ScannedQuoteInput } from "../../src/core";
import { createFakeTextRecognizer, type FakeScanScript } from "../../src/core/documents/scan/fake";
import { createTempDataFolder, NO_MODEL_FILES, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { buildPdf, type PdfPage } from "../helpers/pdf";

const picture = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg"));
const FIGURE = "The energy survey counted 472 units across the four cold stores.";
const LINES = [
  "Energy survey 2025, carried out for the depot by the site engineers.",
  FIGURE,
  "Every meter was read twice, in January and again in July of the year.",
];

async function added(pages: PdfPage[], script: FakeScanScript = { pages: {} }) {
  const folder = await createSourceFolder();
  const path = await writeSourceFile(folder, "Energy survey.pdf", buildPdf(pages));
  const core = startCore(await createTempDataFolder(), {
    textRecognizer: createFakeTextRecognizer({ script }),
    textRecognitionModelSource: NO_MODEL_FILES,
  });
  const [document] = await addAndProcess(core, [path]);
  if (!document) throw new Error("not added");
  const quoted = (page: number, more: Partial<ScannedQuoteInput> = {}): ScannedQuoteInput => ({
    documentId: document.id,
    contentHash: document.contentHash,
    pageFrom: page,
    pageTo: page,
    quote: FIGURE,
    ...more,
  });
  return { core, path, quoted };
}

describe("a quote of a scanner's own hidden text (#5038)", () => {
  // protects=a quote from a page that is one picture with hidden text behind it is told as the scanner's own, also under a page number the scanner printed (#5038); fails_when=such a quote reads like any other; no_claim=whether its words are what the page shows.
  test("is told by its page's hidden text over a picture of the page", async () => {
    const { core, quoted } = await added([
      { scan: picture, invisibleText: true, lines: LINES },
      { lines: LINES },
    ]);
    expect(await core.isScannersText(quoted(1))).toBe(true);
    expect(await core.isScannersText(quoted(2))).toBe(false);
    expect(await core.isScannersText(quoted(1, { pageTo: 2 }))).toBe(true);
  });

  // protects=the line stays off a page a program made: words over a background picture, hidden words with no picture (#5038); fails_when=either is called a scanner's text; no_claim=a program that writes its page as a picture with hidden text.
  test.each([
    { page: "shows its words over a background picture", pdf: { scan: picture, lines: LINES } },
    { page: "hides words with no picture", pdf: { invisibleText: true, lines: LINES } },
  ])("is never told of a page that $page", async ({ pdf }) => {
    const { core, quoted } = await added([pdf]);
    expect(await core.isScannersText(quoted(1))).toBe(false);
  });

  // protects=a scan IncarnaMind read itself says so by its own line, never as the scanner's text (#5038); fails_when=both are said of one quote; no_claim=the scan's own line.
  test("isn't told of a scan IncarnaMind read", async () => {
    const { core, quoted } = await added([{ scan: picture }], {
      pages: { 1: { lines: LINES } },
    });
    expect(await core.readScannedQuote(quoted(1))).toMatchObject({ from: "scan" });
    expect(await core.isScannersText(quoted(1))).toBe(false);
  });

  // protects=nothing is said of a version whose file is another by now (#5038); fails_when=an old quote is judged by the new file; no_claim=reading the version that was saved over.
  test("isn't told once the file is another version", async () => {
    const { core, path, quoted } = await added([
      { scan: picture, invisibleText: true, lines: LINES },
    ]);
    await writeFile(path, buildPdf([{ scan: picture, invisibleText: true, lines: ["Changed."] }]));
    expect(await core.isScannersText(quoted(1))).toBe(false);
  });

  // protects=showing a quote of a file that is no PDF leaves its Document at the version the check read, as a Transcript still being written during a call (#5040); fails_when=the card that shows a quote takes in the file's newest lines and puts its own result out of date; no_claim=when the new lines are read.
  test("takes in nothing of a file that is no PDF", async () => {
    const folder = await createSourceFolder();
    const path = await writeSourceFile(folder, "Survey notes.md", `${FIGURE}\n`);
    const core = startCore(await createTempDataFolder());
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("not added");
    await writeFile(path, `${FIGURE}\n\nA line added since.\n`);
    const { id: documentId, contentHash } = document;
    const quoted = { documentId, contentHash, pageFrom: 1, pageTo: 1, quote: FIGURE };
    expect(await core.isScannersText(quoted)).toBe(false);
    expect(await core.listDocuments()).toMatchObject([
      { id: documentId, contentHash, status: "ready" },
    ]);
  });
});
