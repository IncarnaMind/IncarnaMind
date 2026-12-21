import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ElectronApplication, expect, test } from "@playwright/test";
import type { CoreBridge, Meeting } from "../../src/core/api";
import { openDatabase } from "../../src/core/storage";
import { part, unzip } from "../../tests/helpers/docx";
import { WorkbookBuilder } from "../../tests/helpers/financeWorkbooks";
import { docxOf } from "../../tests/helpers/office";
import { buildPdf } from "../../tests/helpers/pdf";
import { plainDeck } from "../../tests/helpers/pptx";
import { openFromAllByKey } from "../all";
import { blocksUpdate, coreOf, mindNode } from "../app";
import { launchPackaged, packagedExecutable, packagedLogLines } from "./app";

test.use({ trace: "off" });

const folders: string[] = [];
let activeApp: ElectronApplication | undefined;
let activeDataDir = "";

test.afterEach(async () => {
  const info = test.info();
  if (activeApp) {
    await activeApp.close().catch(() => undefined);
    activeApp = undefined;
  }
  if (info.status !== info.expectedStatus && activeDataDir) {
    const lines = await packagedLogLines(activeDataDir, /ERROR|WARN/);
    await info.attach("app log", { body: lines.join("\n"), contentType: "text/plain" });
    console.log(lines.slice(-30).join("\n"));
  }
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

// protects=every lazily-loaded feature in the packaged app works without window-only packages packed in app.asar (#2006): PDF (pdf.js worker and data), Word (docx-preview + jszip), workbook, slides, Note formulas (KaTeX), code blocks (lowlight + highlight.js), Word export with OMML equations (KaTeX in main), and meeting pages with edited summaries (bundled meetingSummaryContent in main); fails_when=any lazy viewer, editor extension, Word math export, or meeting summary validator breaks after moving window-only packages to devDependencies; no_claim=real ML engines (covered by engines.packaged.ts and transcription.packaged.ts).
test("packaged app opens PDF, Word, workbook, slides, formulas, code blocks, Word math export, and a meeting page", async () => {
  test.setTimeout(3 * 60_000);
  expect(existsSync(packagedExecutable), `${packagedExecutable}: run npm run dist:dir first`).toBe(
    true,
  );

  const home = await mkdtemp(join(tmpdir(), "incarnamind-features-home-"));
  const dataDir = await mkdtemp(join(tmpdir(), "incarnamind-features-data-"));
  const sources = await mkdtemp(join(tmpdir(), "incarnamind-features-src-"));
  folders.push(home, dataDir, sources);
  activeDataDir = dataDir;

  const pdfPath = join(sources, "Harbour-Note.pdf");
  const docxPath = join(sources, "Audit-Brief.docx");
  const xlsxPath = join(sources, "Budget-Sheet.xlsx");
  const pptxPath = join(sources, "Board-Deck.pptx");

  const book = new WorkbookBuilder();
  book
    .sheet("Summary")
    .text("A1", "Item")
    .text("B1", "Amount")
    .text("A2", "Berth")
    .number("B2", 412);

  await mkdir(sources, { recursive: true });
  await Promise.all([
    writeFile(pdfPath, buildPdf([{ lines: ["Harbour PDF line 412"] }])),
    writeFile(docxPath, docxOf([{ text: "Audit brief paragraph 907" }])),
    writeFile(xlsxPath, book.xlsx()),
    writeFile(pptxPath, plainDeck([{ title: "Board Deck Overview", lines: ["Slide bullet 318"] }])),
  ]);

  let meeting: Meeting;
  activeApp = await launchPackaged(home, dataDir);
  try {
    const window = await activeApp.firstWindow();
    const core = await coreOf(window);

    // Import PDF, Word, workbook, and slides; wait until indexed.
    const added = await core.evaluate(
      async (bridge, paths) => (await bridge.addDocuments(paths)).added,
      [pdfPath, docxPath, xlsxPath, pptxPath],
    );
    expect(added).toHaveLength(4);
    await expect
      .poll(
        () =>
          core.evaluate(
            async (bridge, ids) =>
              (await bridge.listDocuments())
                .filter((doc) => ids.includes(doc.id))
                .map((doc) => doc.status),
            added,
          ),
        { timeout: 30_000 },
      )
      .toEqual(["ready", "ready", "ready", "ready"]);

    const docs = await core.evaluate(
      async (bridge, ids) =>
        (await bridge.listDocuments())
          .filter((doc) => ids.includes(doc.id))
          .map((doc) => ({ id: doc.id, name: doc.name })),
      added,
    );
    const byName = new Map(docs.map((doc) => [doc.name, doc.id]));

    // 1. Open PDF (pdfjs-dist worker + data files).
    await openFromAllByKey(window, `document:${byName.get("Harbour-Note")}`);
    await expect(window.getByTestId("pdf-scroller")).toBeVisible();
    await expect(window.getByTestId("pdf-page-count")).toContainText("1");
    await expect(window.getByTestId("pdf-scroller")).toContainText("Harbour PDF line 412");

    // 2. Open Word file (docx-preview + jszip).
    await openFromAllByKey(window, `document:${byName.get("Audit-Brief")}`);
    await expect(window.getByTestId("viewer-docx")).toHaveAttribute("data-rendered", "yes");
    await expect(window.getByTestId("viewer-docx")).toContainText("Audit brief paragraph 907");

    // 3. Open workbook (SheetView).
    await openFromAllByKey(window, `document:${byName.get("Budget-Sheet")}`);
    await expect(window.getByTestId("viewer-sheet")).toBeVisible();
    await expect(window.getByTestId("viewer-sheet-tab").first()).toContainText("Summary");
    await expect(window.getByTestId("viewer-grid")).toContainText("Berth");

    // 4. Open slides (SlidesView).
    await openFromAllByKey(window, `document:${byName.get("Board-Deck")}`);
    await expect(window.getByTestId("viewer-slides")).toHaveAttribute("data-drawn", "yes");
    await expect(window.getByTestId("viewer-slides")).toContainText("Board Deck Overview");

    // 5 & 6. Note with formula (KaTeX) + code block (lowlight + highlight.js).
    const mindId = await core.evaluate(
      async (bridge) => (await bridge.createMind({ title: "Formula & Code" })).id,
    );
    const update = Array.from(
      blocksUpdate([
        mindNode("paragraph", { id: randomUUID() }, [
          "Inline energy ",
          mindNode("inlineMath", { latex: "E = mc^2" }),
          ".",
        ]),
        mindNode("blockMath", { id: randomUUID(), latex: "\\frac{a+b}{c}" }),
        mindNode("codeBlock", { id: randomUUID(), language: "python" }, [
          "def harbour_total(n):\n    return n + 1",
        ]),
      ]),
    );
    await window.evaluate(
      ({ id, bytes }) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.applyMindUpdate(
          id,
          new Uint8Array(bytes),
        ),
      { id: mindId, bytes: update },
    );
    await openFromAllByKey(window, `mind:${mindId}`);
    const editor = window.getByTestId("mind-editor");
    await expect(editor.locator(".katex").first()).toBeVisible();
    await expect(editor.locator("pre code .hljs-keyword").first()).toContainText("def");

    // 7. Export Note to Word with a formula (katex OMML in main process).
    const exportedBytes = await core.evaluate(async (bridge, id) => {
      const result = await bridge.exportMind(id, { format: "docx" });
      return Array.from(result.data);
    }, mindId);
    const docXml = part(unzip(new Uint8Array(exportedBytes)), "word/document.xml");
    expect(docXml).toContain("<m:oMath>");

    // Create a meeting for the meeting-page + summary-edit check below.
    meeting = await core.evaluate(async (bridge) => {
      const folder = await bridge.createLibraryGroup({ name: "Packaged meeting", description: "" });
      return bridge.createMeeting({ folderId: folder.id });
    });
  } finally {
    await activeApp.close();
    activeApp = undefined;
  }

  // Mark the meeting stopped with a ready summary, then reopen and edit its summary content.
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  try {
    db.run("UPDATE meetings SET status='stopped',summary=? WHERE id=?", [
      JSON.stringify({
        route: "fixture",
        count: 1,
        digest: "fixture",
        summary: { state: "ready", text: "Initial packaged summary.", throughMs: 2000 },
      }),
      meeting.id,
    ]);
  } finally {
    db.close();
  }

  // 8. Open meeting page and exercise bundled meetingSummaryContent in main process.
  activeApp = await launchPackaged(home, dataDir);
  const window = await activeApp.firstWindow();
  await openFromAllByKey(window, `mind:${meeting.mindId}`);
  const summaryText = window.getByTestId("meeting-summary-text");
  await expect(summaryText).toBeVisible();
  await expect(summaryText).toContainText("Initial packaged summary.");

  const edited = await (await coreOf(window)).evaluate(
    async (bridge, id) =>
      bridge.updateMeetingSummaryContent(id, null, {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Updated packaged summary." }] },
        ],
      }),
    meeting.id,
  );
  expect(edited.summary?.text).toBe("Updated packaged summary.");
  await expect(summaryText).toContainText("Updated packaged summary.");
});
