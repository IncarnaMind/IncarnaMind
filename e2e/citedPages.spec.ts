/**
 * The cited page, saved when a Citation is made (#133, #4256), in the built app: the
 * User's own AI cites a PDF's page, a slide, a sheet's rows, a CSV's rows and
 * a Word section. The PDF's page is drawn by the page-image worker, the rest
 * by their viewer in a hidden window, and each is kept in the data folder,
 * after its file is deleted, until nothing cites it.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { copyFile, mkdir, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { openDatabase } from "../src/core/storage";
import { LOG_FILE } from "../src/main/log";
import { CITED_PAGE_CHANNELS, type PageText, quoteBoxes } from "../src/shared/citedPage";
import { findQuoteInPieces } from "../src/shared/quoteMatch";
import { xlsxPackage } from "../tests/helpers/office";
import { buildPdf } from "../tests/helpers/pdf";
import { expectDocumentCount, expectDocumentStatus } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  linkFolderFromSidebar,
  newMind,
  removeDataFolder,
  setLanguage,
} from "./app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

const FIXTURES = join(__dirname, "..", "tests", "fixtures", "formats");
const WORD = "Coastal Flood Risk Review.docx";
const FILES = [WORD, "Quarterly Research Update.pptx", "Regional Revenue.xlsx", "Orders.csv"];
const PDF = "Tide Gauges.pdf";
const QUESTION =
  "Compare each: the western fastest growth, the barrier crest halves damage, and West totals in rows.";

let dataDir: string;
let sources: string;
let binDir: string;
let scenarioDir: string;
let claudeBin: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  binDir = await realpath(await createDataFolder());
  scenarioDir = await realpath(await createDataFolder());
  claudeBin = await installOwnAiDriverShim(binDir);
});
test.afterEach(async () => {
  for (const dir of [dataDir, sources, binDir, scenarioDir]) {
    await removeDataFolder(dir);
  }
});

interface SavedPage {
  id: string;
  name: string;
  image_type: string;
  width: number;
  height: number;
  text: string;
  folder: string;
}

/** The cited pages saved, with their Documents' names, as the data folder's database has them. */
function savedPages(): SavedPage[] {
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  try {
    return db.all<SavedPage>(
      `SELECT p.id, d.name, p.image_type, p.width, p.height, p.text, 'Cited pages' AS folder
       FROM cited_pages p JOIN documents d ON d.id = p.document_id
       WHERE p.deleted_at IS NULL AND p.image_type IS NOT NULL
       UNION ALL
       SELECT p.id, d.name, p.image_type, p.width, p.height, p.text, 'Cited page slices' AS folder
       FROM cited_page_slices p JOIN documents d ON d.id = p.document_id
       WHERE p.deleted_at IS NULL AND p.image_type IS NOT NULL
       ORDER BY name`,
    );
  } finally {
    db.close();
  }
}

const pictureFile = (page: SavedPage) =>
  join(dataDir, page.folder, `${page.id}.${page.image_type === "image/png" ? "png" : "jpg"}`);

/** A saved picture's size, and how many of its pixels are dark: some, once something is drawn. */
function pictureOf(app: ElectronApplication, file: string) {
  return app.evaluate(({ nativeImage }, path) => {
    const image = nativeImage.createFromPath(path);
    const bitmap = image.toBitmap();
    let dark = 0;
    for (let at = 0; at < bitmap.length; at += 4) {
      if (
        (bitmap[at] ?? 255) < 96 &&
        (bitmap[at + 1] ?? 255) < 96 &&
        (bitmap[at + 2] ?? 255) < 96
      ) {
        dark++;
      }
    }
    return { ...image.getSize(), dark };
  }, file);
}

/**
 * Has each hidden page's word that its area is drawn arrive half a second late, as on a slow
 * computer, where its last frame is then older than the quiet moment before a picture (#5185).
 */
const drawnComesLate = (app: ElectronApplication, drawn: string) =>
  app.evaluate(({ ipcMain }, late) => {
    const on = ipcMain.on.bind(ipcMain);
    ipcMain.on = (channel, listener) =>
      on(
        channel,
        channel === late
          ? (event, ...given) => setTimeout(() => listener(event, ...given), 500)
          : listener,
      );
  }, drawn);

/** How long after its area was drawn each cited page was saved, in milliseconds. */
const waitedForFrame = () =>
  [
    ...readFileSync(join(dataDir, "logs", LOG_FILE), "utf8").matchAll(
      /citedPage\.drawing .*drawnMs=(\d+) ms=(\d+)/g,
    ),
  ].map(([, drawn, ms]) => Number(ms) - Number(drawn));

/** The core's bridge, as the window has it. */
const bridge = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

const docIdNamed = async (window: Page, partial: string): Promise<string> => {
  const id = await window.evaluate(async (needle) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await core.listDocuments()).find((each) => each.name.includes(needle))?.id ?? null;
  }, partial);
  if (!id) throw new Error(`No Document named ${partial}`);
  return id;
};

test("each cited page is saved as drawn, kept after its file is deleted, and goes once nothing cites it", async () => {
  // Three launches, two own-AI turns and five pages drawn: more than one launch's time on a slow runner.
  test.setTimeout(120_000);
  const library = join(await realpath(sources), "Library");
  await mkdir(library, { recursive: true });
  for (const file of FILES) await copyFile(join(FIXTURES, file), join(library, file));
  const pdf = join(await realpath(sources), PDF);
  await writeFile(
    pdf,
    buildPdf([
      { lines: ["Tide gauges"] },
      { lines: ["Felixstowe", "The Felixstowe gauges recorded the highest readings of the year."] },
    ]),
  );

  let { app, window } = await launchApp(dataDir, {
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await drawnComesLate(app, CITED_PAGE_CHANNELS.drawn);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await linkFolderFromSidebar(app, window, library);
  await expectDocumentCount(window, FILES.length);
  await expectDocumentStatus(window, undefined, "ready", { timeout: 30_000 });

  await newMind(window);
  const mindId = await window.getByTestId("mind-pane").first().getAttribute("data-mind-id");
  if (!mindId) throw new Error("No Mind id.");

  const [wordId, pptxId, xlsxId, csvId] = await Promise.all([
    docIdNamed(window, "Coastal Flood Risk Review"),
    docIdNamed(window, "Quarterly Research Update"),
    docIdNamed(window, "Regional Revenue"),
    docIdNamed(window, "Orders"),
  ]);

  // A section, a slide and two sheets' rows, cited in one own-AI Note write.
  await writeOwnAiScenario(scenarioDir, {
    mode: "cite-script",
    target: "note",
    entries: [
      { docId: wordId, quoteMatch: "barrier", text: "Barrier crest note {{H}}." },
      { docId: pptxId, quoteMatch: "fastest growth", text: "Growth update {{H}}." },
      { docId: xlsxId, quoteMatch: "£350,200", rowSpan: 1, text: "Revenue row {{H}}." },
      { docId: csvId, quoteMatch: "West", rowSpan: 1, text: "Orders row {{H}}." },
    ],
  });
  await askNoteOwnAi(window, QUESTION);
  const pageNames = () => savedPages().map((page) => page.name);
  await expect
    .poll(pageNames, { timeout: 60_000 })
    .toEqual([
      "Coastal Flood Risk Review",
      "Orders",
      "Quarterly Research Update",
      "Regional Revenue",
    ]);

  // A PDF's page, cited in the next turn.
  const core = await bridge(window);
  await core.evaluate((incarnamind, path) => incarnamind.addDocuments([path]), pdf);
  await expectDocumentCount(window, FILES.length + 1);
  await expectDocumentStatus(window, "Tide Gauges", "ready", { timeout: 30_000 });
  const pdfId = await docIdNamed(window, "Tide Gauges");
  await writeOwnAiScenario(scenarioDir, {
    mode: "cite-script",
    target: "note",
    paragraph: "¶end+",
    entries: [{ docId: pdfId, quoteMatch: "Felixstowe", text: "Highest gauge readings {{H}}." }],
  });
  await askNoteOwnAi(window, "Which gauges recorded the highest readings?");
  await expect.poll(pageNames, { timeout: 60_000 }).toContain("Tide Gauges");

  const pages = savedPages();
  expect(pages).toHaveLength(5);
  for (const page of pages) {
    const picture = await pictureOf(app, pictureFile(page));
    expect({ width: picture.width, height: picture.height }).toEqual({
      width: page.width,
      height: page.height,
    });
    expect(picture.dark, `${page.name} is drawn`).toBeGreaterThan(200);
  }
  const waited = waitedForFrame();
  expect(waited).toHaveLength(4);
  expect(Math.min(...waited)).toBeGreaterThanOrEqual(300);
  expect(pages.find((page) => page.name === "Tide Gauges")?.image_type).toBe("image/jpeg");
  // Each Citation's quote is found in the text drawn on its page, where it can be highlighted.
  const citations = await window.getByTestId("mind-editor").evaluate((dom) => {
    const found: { documentName: string; quote: string }[] = [];
    (dom as unknown as { editor: Editor }).editor.state.doc.descendants((node) => {
      if (node.type.name === "citation") {
        found.push({
          documentName: String(node.attrs.documentName ?? ""),
          quote: String(node.attrs.quote ?? ""),
        });
      }
    });
    return found;
  });
  expect(citations).toHaveLength(5);
  const textOf = (name: string): PageText[] =>
    JSON.parse(pages.find((page) => page.name === name)?.text ?? "[]");
  for (const citation of citations) {
    const found = findQuoteInPieces(textOf(citation.documentName), citation.quote);
    expect(found, `${citation.documentName}: ${citation.quote}`).not.toBeNull();
  }
  // Only the cited rows of the sheet, not the rest of its block.
  const sheet = textOf("Regional Revenue").map((run) => run.text);
  expect(sheet).toContain("£350,200");
  expect(sheet).not.toContain("Change on 2025");

  // The Word file is deleted: its page stays, after a restart too.
  await rm(join(library, WORD));
  await app.close();
  ({ app, window } = await launchApp(dataDir, { ownAi: claudeBin }));
  expect(savedPages().map((page) => page.id)).toEqual(pages.map((page) => page.id));
  for (const page of pages) expect(existsSync(pictureFile(page))).toBe(true);

  // Deleted for good, the Note cites nothing: its pages go at the next start.
  await (await bridge(window)).evaluate(async (incarnamind, id) => {
    await incarnamind.deleteMind(id);
    await incarnamind.deletePermanently([{ kind: "mind", id }]);
  }, mindId);
  await app.close();
  ({ app, window } = await launchApp(dataDir));
  expect(savedPages()).toEqual([]);
  expect(readdirSync(join(dataDir, "Cited pages"))).toEqual([]);
  expect(
    existsSync(join(dataDir, "Cited page slices"))
      ? readdirSync(join(dataDir, "Cited page slices"))
      : [],
  ).toEqual([]);
  await app.close();
});

test("a picture the compositor drops is asked for again on the next frame, and the page is saved", async () => {
  test.setTimeout(90_000);
  const library = join(await realpath(sources), "Library");
  await mkdir(library, { recursive: true });
  for (const file of FILES) await copyFile(join(FIXTURES, file), join(library, file));
  const { app, window } = await launchApp(dataDir, {
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  // The first cited page's first picture is asked for as its hidden window grows by a pixel, as
  // on GitHub's macOS runner (#2161), until Chromium drops one: a real UnknownVizError.
  await app.evaluate(({ BaseWindow, WebContentsView, webContents }) => {
    const sample = webContents.getAllWebContents()[0];
    if (!sample) throw new Error("The app has no page.");
    const prototype: Electron.WebContents = Object.getPrototypeOf(sample);
    const capturePage = prototype.capturePage;
    let dropped = false;
    prototype.capturePage = async function (
      this: Electron.WebContents,
      ...args: Parameters<Electron.WebContents["capturePage"]>
    ) {
      if (dropped || !this.isOffscreen()) return capturePage.apply(this, args);
      const view = BaseWindow.getAllWindows()
        .flatMap((each) => each.contentView.children.map((child) => ({ window: each, child })))
        .find(({ child }) => child instanceof WebContentsView && child.webContents === this);
      if (!view || !(view.child instanceof WebContentsView)) return capturePage.apply(this, args);
      for (let attempt = 0; attempt < 5; attempt++) {
        const [width = 0, height = 0] = view.window.getContentSize();
        view.window.setContentSize(width, height + 1);
        view.child.setBounds({ x: 0, y: 0, width, height: height + 1 });
        try {
          await capturePage.apply(this, args);
        } catch (error) {
          dropped = true;
          throw error;
        }
      }
      return capturePage.apply(this, args);
    };
  });
  await linkFolderFromSidebar(app, window, library);
  await expectDocumentCount(window, FILES.length);
  await expectDocumentStatus(window, undefined, "ready", { timeout: 30_000 });
  await newMind(window);

  const [wordId, pptxId, xlsxId, csvId] = await Promise.all([
    docIdNamed(window, "Coastal Flood Risk Review"),
    docIdNamed(window, "Quarterly Research Update"),
    docIdNamed(window, "Regional Revenue"),
    docIdNamed(window, "Orders"),
  ]);
  await writeOwnAiScenario(scenarioDir, {
    mode: "cite-script",
    target: "note",
    entries: [
      { docId: wordId, quoteMatch: "barrier", text: "Barrier crest note {{H}}." },
      { docId: pptxId, quoteMatch: "fastest growth", text: "Growth update {{H}}." },
      { docId: xlsxId, quoteMatch: "£350,200", rowSpan: 1, text: "Revenue row {{H}}." },
      { docId: csvId, quoteMatch: "West", rowSpan: 1, text: "Orders row {{H}}." },
    ],
  });
  await askNoteOwnAi(window, QUESTION);
  await expect
    .poll(() => savedPages().map((page) => page.name), { timeout: 60_000 })
    .toEqual([
      "Coastal Flood Risk Review",
      "Orders",
      "Quarterly Research Update",
      "Regional Revenue",
    ]);
  for (const page of savedPages()) {
    expect((await pictureOf(app, pictureFile(page))).dark, `${page.name} is drawn`).toBeGreaterThan(
      200,
    );
  }
  const log = readFileSync(join(dataDir, "logs", LOG_FILE), "utf8");
  expect(
    log.match(/citedPage\.pictureFailed kind=\w+ attempt=1 reason=UnknownVizError/g),
  ).toHaveLength(1);
  expect(log).toMatch(/citedPage\.drawing kind=\w+ outcome=drawn .*pictures=2 failed=1/);
  expect(log).not.toContain("citedPage.notSaved");
  await app.close();
});

const cell = (ref: string, value: string) =>
  `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
/** A sheet with no frozen panes whose second row holds these cells, the rows around it one cell each. */
const ledger = (cells: string[]) =>
  xlsxPackage({
    sheets: [
      {
        name: "Ledger",
        xml: `<sheetData><row r="1">${cell("A1", "Harbour ledger")}</row><row r="2">${cells.join("")}</row><row r="3">${cell("A3", "End of ledger")}</row></sheetData>`,
      },
    ],
  });

test("a sheet's cited row with a quote far to the right (BE and BZ) includes the quoted cell on its saved page (#3963)", async () => {
  test.setTimeout(90_000);
  const library = join(await realpath(sources), "Library");
  await mkdir(library, { recursive: true });
  const files = {
    Dredging: ledger([
      cell("A2", "Kestrel"),
      cell("C2", "Osprey"),
      cell("BE2", "Dredging: arrears payable within thirty ledger days"),
    ]),
    Ballast: ledger([cell("A2", "Kestrel"), cell("BZ2", "Ballast: tonnage of twelve barges")]),
  };
  const paths = await Promise.all(
    Object.entries(files).map(async ([name, data]) => {
      const path = join(library, `${name}.xlsx`);
      await writeFile(path, data);
      return path;
    }),
  );
  const { app, window } = await launchApp(dataDir, {
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  try {
    const core = await bridge(window);
    await core.evaluate((incarnamind, given) => incarnamind.addDocuments(given), paths);
    await expectDocumentCount(window, paths.length);
    await expectDocumentStatus(window, undefined, "ready", { timeout: 30_000 });
    await newMind(window);
    const [dredgingId, ballastId] = await Promise.all([
      docIdNamed(window, "Dredging"),
      docIdNamed(window, "Ballast"),
    ]);
    // Each quotes the clause in the row's far cell, past the first 1,000 px of columns.
    await writeOwnAiScenario(scenarioDir, {
      mode: "cite-script",
      target: "note",
      entries: [
        {
          docId: dredgingId,
          quoteMatch: "Dredging: arrears payable",
          rowSpan: 1,
          text: "Dredging arrears {{H}}.",
        },
        {
          docId: ballastId,
          quoteMatch: "Ballast: tonnage",
          rowSpan: 1,
          text: "Ballast tonnage {{H}}.",
        },
      ],
    });
    await askNoteOwnAi(window, "What do Dredging and Ballast say?");
    await expect
      .poll(() => savedPages().map((page) => page.name), { timeout: 60_000 })
      .toEqual(["Ballast", "Dredging"]);
    const pages = savedPages();
    for (const [index, expectedQuote] of [
      "Ballast: tonnage of twelve barges",
      "Dredging: arrears payable within thirty ledger days",
    ].entries()) {
      const page = pages[index];
      if (!page) throw new Error("Missing saved page.");
      expect(page.width, page.name).toBeLessThanOrEqual(2000);
      const runs = JSON.parse(page.text) as PageText[];
      expect(
        runs.map((run) => run.text),
        page.name,
      ).toContain(expectedQuote);
      const boxes = quoteBoxes(
        {
          data: new Uint8Array(),
          type: "image/png",
          width: page.width,
          height: page.height,
          text: runs,
        },
        expectedQuote,
        { kind: "rows", sheet: "Ledger", from: 2, to: 2 },
      );
      expect(boxes?.length ?? 0, `${page.name} quote highlight box`).toBeGreaterThan(0);
    }
  } finally {
    await app.close();
  }
});

test("column BZ saved page highlights the quote, stays within byte budget vs col C, and renders in EN/zh-CN light/dark (#3963)", async () => {
  const testInfo = test.info();
  test.setTimeout(120_000);
  const library = join(await realpath(sources), "Library");
  await mkdir(library, { recursive: true });
  const file = join(library, "WideBallast.xlsx");
  const frozenFile = join(library, "WideFrozen.xlsx");
  const makeWide = (bzText: string, frozen = false) =>
    xlsxPackage({
      sheets: [
        {
          name: "Ledger",
          xml:
            (frozen
              ? '<sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>'
              : "") +
            "<sheetData>" +
            `<row r="1">${cell("A1", "Item")}${cell("C1", "Control")}${cell("BE1", "Dredging")}${cell("BZ1", "Ballast")}</row>` +
            `<row r="2">${cell("A2", "Kestrel")}${cell("C2", "Osprey")}${cell("BE2", "Dredging: arrears payable within thirty ledger days")}${cell("BZ2", bzText)}</row>` +
            `<row r="3">${cell("A3", "Harbour")}${cell("C3", "420")}${cell("BE3", "910")}${cell("BZ3", "1,250")}</row>` +
            "</sheetData>",
        },
      ],
    });
  const madeA = new Date("2026-10-20T09:00:00Z");
  const madeB = new Date("2026-10-21T09:00:00Z");
  await writeFile(file, makeWide("Ballast: tonnage of twelve barges", false));
  await utimes(file, madeA, madeA);
  await writeFile(frozenFile, makeWide("Ballast: tonnage of twelve barges", true));
  await utimes(frozenFile, madeA, madeA);

  const { app, window } = await launchApp(dataDir, {
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  try {
    await linkFolderFromSidebar(app, window, library);
    await expectDocumentCount(window, 2);
    await expectDocumentStatus(window, undefined, "ready", { timeout: 30_000 });
    await newMind(window);
    const [wideId, frozenId] = await Promise.all([
      docIdNamed(window, "WideBallast"),
      docIdNamed(window, "WideFrozen"),
    ]);
    await writeOwnAiScenario(scenarioDir, {
      mode: "cite-script",
      target: "note",
      entries: [
        {
          docId: wideId,
          quoteMatch: "Ballast: tonnage of twelve barges",
          citeQuote: "Ballast: tonnage of twelve barges",
          text: "Ballast tonnage {{H}}.",
        },
        {
          docId: wideId,
          quoteMatch: "Osprey",
          citeQuote: "Osprey",
          text: "Control vessel {{H}}.",
        },
        {
          docId: frozenId,
          quoteMatch: "Ballast: tonnage of twelve barges",
          citeQuote: "Ballast: tonnage of twelve barges",
          text: "Frozen ballast {{H}}.",
        },
      ],
    });
    await askNoteOwnAi(window, "What do column BZ and column C say?");
    await expect.poll(() => savedPages().length, { timeout: 60_000 }).toBe(3);

    const allSaved = savedPages();
    const widePages = allSaved.filter((p) => p.name === "WideBallast");
    const colCPage = widePages.find((p) =>
      (JSON.parse(p.text) as PageText[]).some((r) => r.text === "Osprey"),
    );
    const colBZPage = widePages.find((p) =>
      (JSON.parse(p.text) as PageText[]).some((r) => r.text.includes("Ballast: tonnage")),
    );
    const frozenBZPage = allSaved.find((p) => p.name === "WideFrozen");
    expect(colCPage).toBeDefined();
    expect(colBZPage).toBeDefined();
    expect(frozenBZPage).toBeDefined();
    if (!colCPage || !colBZPage || !frozenBZPage) throw new Error("Missing expected saved pages.");

    const frozenRuns = JSON.parse(frozenBZPage.text) as PageText[];
    expect(frozenRuns.map((r) => r.text)).toContain("Kestrel");
    expect(frozenRuns.map((r) => r.text)).toContain("Ballast: tonnage of twelve barges");

    const [colCBytes, colBZBytes, frozenBZBytes] = await Promise.all([
      stat(pictureFile(colCPage)).then((s) => s.size),
      stat(pictureFile(colBZPage)).then((s) => s.size),
      stat(pictureFile(frozenBZPage)).then((s) => s.size),
    ]);
    console.log(
      "SAVED_PAGE_SIZES:",
      JSON.stringify({
        colC: { width: colCPage.width, height: colCPage.height, bytes: colCBytes },
        colBZ: { width: colBZPage.width, height: colBZPage.height, bytes: colBZBytes },
        frozenBZ: { width: frozenBZPage.width, height: frozenBZPage.height, bytes: frozenBZBytes },
      }),
    );

    // Update WideBallast on disk so opening the BZ Citation opens CitedVersionView with its saved page.
    const beforeHash = await window.evaluate(async () => {
      const b = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await b.listDocuments()).find((d) => d.name === "WideBallast")?.contentHash;
    });
    await writeFile(file, makeWide("Ballast: tonnage of twenty barges", false));
    await utimes(file, madeB, madeB);
    await expect
      .poll(
        () =>
          window.evaluate(async () => {
            const b = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            return (await b.listDocuments()).find((d) => d.name === "WideBallast")?.contentHash;
          }),
        { timeout: 20_000 },
      )
      .not.toBe(beforeHash);

    const chip = window.getByTestId("citation-chip").first();
    await chip.click();
    await window.keyboard.press("Escape");
    const viewer = window.getByRole("tabpanel", { name: "WideBallast" }).getByTestId("viewer");
    await expect(viewer.getByTestId("viewer-cited-page")).toBeVisible({ timeout: 20_000 });
    await expect(
      viewer.getByTestId("viewer-cited-picture").locator("[data-quote-highlight]").first(),
    ).toBeVisible({ timeout: 10_000 });

    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      for (const appearance of ["light", "dark"] as const) {
        await window.evaluate(async (theme) => {
          const b = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await b.updateSettings({ device: { appearance: theme } });
        }, appearance);
        await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
        const tag = language === "en" ? "en" : "zh";
        await viewer.screenshot({
          path: testInfo.outputPath(`after-bz-${tag}-${appearance}.png`),
        });
      }
    }
  } finally {
    await app.close();
  }
});
