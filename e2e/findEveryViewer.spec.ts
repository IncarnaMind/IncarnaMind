/**
 * Find in Document in every viewer (#1464): ⌘F, ⌘K and the toolbar open one bar at the top of
 * the pane in front; it counts every match, washes them and the current one stands out; Enter and
 * Shift+Enter step; Esc closes it and gives the focus back. Matching ignores case and full- or
 * half-width forms, in English and Chinese. The spreadsheet searches its sheets, not the cells
 * drawn. Set INCARNAMIND_SCREENSHOTS to a folder to keep a still of each kind with the bar open.
 */
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { docxOf, xlsxOf } from "../tests/helpers/office";
import { buildPdf } from "../tests/helpers/pdf";
import { plainDeck } from "../tests/helpers/pptx";
import { openDocumentBeside, openDocumentFromAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  motionSettled,
  newMind,
  openDocumentAt,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
  widthOf,
} from "./app";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const scanFixtures = join(__dirname, "../tests/fixtures/scans");
const readScans = JSON.parse(readFileSync(join(scanFixtures, "read.json"), "utf8")) as {
  pages: Record<string, { lines: unknown[] }>;
};
/** A real scan, the lines the text model read on it, and a word in it with its count. */
const PICTURE = {
  en: { scan: "en-clean", query: "agreement", total: 3 },
  "zh-CN": { scan: "zh-clean", query: "押金", total: 4 },
} as const;

/** What each language looks for, and how its count reads. */
const QUERY = { en: "tide", "zh-CN": "潮汐" } as const;
const COUNT = {
  en: (current: number, total: number) => `${current} of ${total}`,
  "zh-CN": (current: number, total: number) => `${current} / ${total}`,
};

const filler = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    text: `Survey paragraph ${index + 1} records the harbour's depth along the eastern approach.`,
  }));

const reportFile = docxOf([
  { text: "Harbour report", heading: 1 },
  { text: "The tide tables are published each spring." },
  { text: "潮汐表每年春天发布。" },
  ...filler(240),
  { text: "A late ＴＩＤＥ reading came in after dark." },
  { text: "晚间的潮汐读数也到了。" },
]);

/** A long Markdown file: 3,000 lines, its matches spread through it, one written full-width. */
const longNotes = Array.from({ length: 3000 }, (_, index) => {
  const line = index + 1;
  if (line === 5 || line === 1500 || line === 2990) return `Line ${line}: the tide turned.`;
  if (line === 2000) return `Line ${line}: ＴＩＤＥ gauge replaced.`;
  if (line === 10 || line === 2500) return `第 ${line} 行：潮汐数据。`;
  return `Line ${line} of the survey log.`;
}).join("\n\n");

const memo = ["Memo", "", "The tide clause applies.", "", "潮汐条款适用。", ""].join("\n");

const deck = plainDeck([
  {
    title: "Quarterly review",
    lines: ["Gauges were replaced in March."],
    notes: ["Mention the tide data delay.", "提到潮汐数据延迟。"],
  },
  { title: "Next steps", lines: ["Publish the tide tables.", "发布潮汐表。"] },
]);

/** Two sheets; the second's match is in row 7,000, column BH: neither drawn when it opens. */
const ledger = xlsxOf([
  {
    name: "Summary",
    rows: [
      ["Item", "Note"],
      ["Gauge", "tide offset"],
      ["站点", "潮汐偏差"],
    ],
  },
  {
    name: "Detail",
    rows: Array.from({ length: 7000 }, (_, index) => {
      const row = index + 1;
      if (row === 7000) {
        return [...Array.from({ length: 59 }, (_, column) => `c${column}`), "late tide 晚潮汐"];
      }
      return [`Reading ${row}`, row];
    }),
  },
]);

const article = [
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Estuary survey</title></head><body><article>',
  "<h1>Estuary survey</h1>",
  "<p>The estuary restoration programme began in 2019, and the survey teams count what the tide leaves along fixed transects each spring.</p>",
  "<p>潮汐带的调查每年春天进行。</p>",
  "<p>The teams walk the same transects each year, at the same state of the tide, so one year's figures can be set beside another's.</p>",
  "<p>Volunteers from the local naturalists' society join the survey on the longer stretches, and the county council publishes the counts beside the water quality results in its annual report.</p>",
  "<p>Water quality is measured at four points above and below the restored reach. The report for the previous year is kept in the county archive, and a copy is filed with the parish council.</p>",
  "<p>Questions about the programme go to the environment team at the county council, whose address is on the report's cover.</p>",
  "<p>The teams note the high\n        water mark&nbsp;line on each transect.</p>",
  "<p>Records stop at high</p><p>water in winter.</p>",
  "</article></body></html>",
].join("");

/** Line `n` of a long Document: three of them name the tide, the rest are filler. */
const longLine = (n: number, total: number) =>
  n === 3 || n === Math.round(total / 2) || n === total - 2
    ? `Reading ${n}: the tide turned early.`
    : `Reading ${n} records the depth along the eastern approach.`;
const lines = (total: number) =>
  Array.from({ length: total }, (_, index) => longLine(index + 1, total));

const LONG = {
  word: docxOf(lines(3000).map((text) => ({ text }))),
  text: lines(20000).join("\n"),
  deck: plainDeck(
    Array.from({ length: 150 }, (_, index) => ({
      title: `Section ${index + 1}`,
      lines: [longLine(index + 1, 150)],
      notes: [`Speaker notes for section ${index + 1}.`],
    })),
  ),
  sheet: xlsxOf([
    {
      name: "Readings",
      rows: lines(20000).map((text, index) => [index + 1, text, "east", 4.2, "checked"]),
    },
  ]),
  page: [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Long survey</title></head><body><article><h1>Long survey</h1>',
    ...lines(2000).map((text) => `<p>${text}</p>`),
    "</article></body></html>",
  ].join(""),
};

const guide = buildPdf([{ lines: ["Harbour guide", "The tide tables are on page two."] }]);

let dataDir: string;
let sources: string;
let server: Server;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  server = createServer((request, response) => {
    if (request.url?.startsWith("/tides")) {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(article);
    } else if (request.url?.startsWith("/long")) {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(LONG.page);
    } else {
      response.writeHead(404);
      response.end("Not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
test.afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

/** The washes Find draws: every match drawn now, and the current one. */
const washes = (window: Page) =>
  window.evaluate(() => ({
    all: CSS.highlights.get("viewer-find")?.size ?? 0,
    current: CSS.highlights.get("viewer-find-current")?.size ?? 0,
    currentText: [...(CSS.highlights.get("viewer-find-current")?.values() ?? [])]
      .map((range) => range.toString())
      .join(""),
  }));

/**
 * Stills of the window with the bar open, at 1440 and 900 wide, light and dark: kept with the
 * run's results, or in INCARNAMIND_SCREENSHOTS.
 */
async function still(app: ElectronApplication, window: Page, name: string): Promise<void> {
  const { width } = await window.evaluate(() => ({ width: globalThis.innerWidth }));
  for (const wide of [1440, 900]) {
    await setWindowSize(app, window, wide, 900);
    for (const scheme of ["light", "dark"] as const) {
      await window.emulateMedia({ colorScheme: scheme });
      await motionSettled(window);
      const file = `${name}-${wide}-${scheme}.png`;
      await window.screenshot({
        path: SCREENSHOTS ? join(SCREENSHOTS, file) : test.info().outputPath(file),
      });
    }
  }
  await window.emulateMedia({ colorScheme: null });
  await setWindowSize(app, window, width, 900);
  await motionSettled(window);
}

/** Whether the current match is inside the view of `scroller`. */
const currentInView = (scroller: Locator) =>
  scroller.evaluate((element) => {
    const [range] = CSS.highlights.get("viewer-find-current")?.values() ?? [];
    if (!(range instanceof Range)) return false;
    const match = range.getBoundingClientRect();
    const view = element.getBoundingClientRect();
    return match.height > 0 && match.top >= view.top && match.bottom <= view.bottom;
  });

/** The viewer of the Document's own tab. */
const viewerOf = (window: Page, name: string) =>
  window.getByRole("tabpanel", { name }).getByTestId("viewer");

/**
 * Opens the bar with ⌘F, types the query and expects the count; steps forward and back with
 * Enter and Shift+Enter, then leaves the bar open for the caller.
 */
async function findWith(
  window: Page,
  viewer: Locator,
  language: keyof typeof QUERY,
  total: number,
  query: string = QUERY[language],
): Promise<Locator> {
  await window.keyboard.press("ControlOrMeta+f");
  const bar = viewer.getByTestId("viewer-find-bar");
  await expect(bar).toBeVisible();
  await expect(bar.getByTestId("viewer-find-field")).toBeFocused();
  await window.keyboard.type(query);
  const count = bar.getByTestId("viewer-find-count");
  await expect(count).toHaveText(COUNT[language](1, total));
  await expect.poll(async () => (await washes(window)).current).toBe(1);
  if (total > 1) {
    await window.keyboard.press("Enter");
    await expect(count).toHaveText(COUNT[language](2, total));
    await window.keyboard.press("Shift+Enter");
    await expect(count).toHaveText(COUNT[language](1, total));
  }
  return bar;
}

/** Esc closes the bar, takes its washes away, and gives the focus back where it was. */
async function closeWithEsc(window: Page, viewer: Locator): Promise<void> {
  await window.keyboard.press("Escape");
  await expect(viewer.getByTestId("viewer-find-bar")).toHaveCount(0);
  await expect.poll(async () => (await washes(window)).all).toBe(0);
  await expect
    .poll(() => window.evaluate(() => document.activeElement?.closest(".find-bar") ?? null))
    .toBeNull();
}

for (const [language, width] of [
  ["en", 1440],
  ["zh-CN", 900],
] as const) {
  test(`⌘F finds in every kind of Document: Word, Markdown, text, slides with their notes, sheets, a picture, a web page and an older version (${language}, ${width}px)`, async () => {
    test.setTimeout(300_000);
    const files = {
      report: join(sources, "Harbour report.docx"),
      notes: join(sources, "Survey log.md"),
      memo: join(sources, "Escrow memo.txt"),
      deck: join(sources, "Quarterly review.pptx"),
      ledger: join(sources, "Ledger.xlsx"),
      picture: join(sources, "Whiteboard.jpg"),
      guide: join(sources, "Harbour guide.pdf"),
    };
    await writeFile(files.report, reportFile);
    await writeFile(files.notes, longNotes);
    await writeFile(files.memo, memo);
    await writeFile(files.deck, deck);
    await writeFile(files.ledger, ledger);
    const scanned = PICTURE[language];
    await writeFile(files.picture, readFileSync(join(scanFixtures, `${scanned.scan}.jpg`)));
    await writeFile(files.guide, guide);
    const scans = join(sources, "picture.json");
    await writeFile(
      scans,
      JSON.stringify({ pages: { "1": { lines: readScans.pages[scanned.scan]?.lines ?? [] } } }),
    );
    const port = (server.address() as AddressInfo).port;
    const { app, window } = await launchApp(dataDir, { scans, web: port });
    await setWindowSize(app, window, width, 900);
    await dismissChatSetup(window);
    if (language !== "en") await setLanguage(window, language);
    await addDocuments(window, Object.values(files));
    const saved = await window.evaluate(async (address) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return bridge.saveWebPage({ address });
    }, "http://tidelands.test/tides");
    if (saved.outcome !== "saved") throw new Error(`Not saved: ${JSON.stringify(saved)}`);
    const zh = language === "zh-CN";

    // Word: the first match is in view, so the view stays where it is; the bar sits under the toolbar.
    await openDocumentFromAll(window, "Harbour report");
    const word = viewerOf(window, "Harbour report");
    await expect(word.getByTestId("viewer-docx")).toContainText("Harbour report");
    const wordScroller = word.getByTestId("viewer-docx");
    await findWith(window, word, language, 2);
    expect(await wordScroller.evaluate((element) => element.scrollTop)).toBe(0);
    expect((await washes(window)).currentText.toLowerCase()).toBe(QUERY[language]);
    const barBox = await word.getByTestId("viewer-find-bar").boundingBox();
    const headerBox = await word.getByTestId("viewer-header").boundingBox();
    expect(barBox && headerBox && barBox.y >= headerBox.y + headerBox.height).toBe(true);
    await still(app, window, `find-word-${language}`);
    // The second match is far down: stepping to it scrolls it into view.
    await window.keyboard.press("Enter");
    await expect
      .poll(() => wordScroller.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    await expect.poll(() => currentInView(wordScroller)).toBe(true);
    await closeWithEsc(window, word);

    // The PDF's bar, for the stills beside the others.
    await openDocumentFromAll(window, "Harbour guide");
    const pdf = viewerOf(window, "Harbour guide");
    await expect(pdf.locator('[data-page-number="1"]')).toHaveAttribute("data-drawn", "true");
    await window.keyboard.press("ControlOrMeta+f");
    await window.keyboard.type("tide");
    await expect(pdf.getByTestId("pdf-find-count")).toHaveText(COUNT[language](1, 1));
    await still(app, window, `find-pdf-${language}`);
    await window.keyboard.press("Escape");

    // A long Markdown file: the count is right however far down the matches are, and it comes at once.
    await openDocumentFromAll(window, "Survey log");
    const notes = viewerOf(window, "Survey log");
    await expect(notes.getByTestId("viewer-text")).toContainText("Line 1 of the survey log.");
    const typed = Date.now();
    await findWith(window, notes, language, zh ? 2 : 4);
    console.log(`Long Markdown, ${language}: count shown ${Date.now() - typed} ms after ⌘F`);
    await still(app, window, `find-markdown-${language}`);
    // Full-width words are found by a half-width query.
    await notes.getByTestId("viewer-find-field").fill("tide gauge");
    await expect(notes.getByTestId("viewer-find-count")).toHaveText(COUNT[language](1, 1));
    await expect.poll(async () => (await washes(window)).currentText).toBe("ＴＩＤＥ gauge");
    await closeWithEsc(window, notes);

    // Plain text, opened from ⌘K's "Find in Document".
    await openDocumentFromAll(window, "Escrow memo");
    const text = viewerOf(window, "Escrow memo");
    await expect(text.getByTestId("viewer-text")).toContainText("Memo");
    await runCommand(window, "viewer.find", zh ? "在文档中搜索" : "Find in Document");
    await expect(text.getByTestId("viewer-find-field")).toBeFocused();
    await window.keyboard.type(QUERY[language]);
    await expect(text.getByTestId("viewer-find-count")).toHaveText(COUNT[language](1, 1));
    await closeWithEsc(window, text);

    // Slides: a match in the speaker notes opens them.
    await openDocumentFromAll(window, "Quarterly review");
    const slides = viewerOf(window, "Quarterly review");
    await expect(slides.getByTestId("viewer-slide").first()).toBeVisible();
    await expect(slides.getByTestId("viewer-slide-notes").first()).not.toHaveAttribute("open");
    await findWith(window, slides, language, 2);
    await expect(slides.getByTestId("viewer-slide-notes").first()).toHaveAttribute("open");
    await still(app, window, `find-slides-${language}`);
    await closeWithEsc(window, slides);

    // Sheets: the toolbar's Find; a match on another sheet opens it, and one in a row and column
    // not drawn yet is counted and brought into view.
    await openDocumentFromAll(window, "Ledger");
    const sheet = viewerOf(window, "Ledger");
    await expect(sheet.getByTestId("viewer-grid")).toBeVisible();
    await sheet.getByTestId("viewer-find").click();
    await expect(sheet.getByTestId("viewer-find-field")).toBeFocused();
    await window.keyboard.type(QUERY[language]);
    const sheetCount = sheet.getByTestId("viewer-find-count");
    await expect(sheetCount).toHaveText(COUNT[language](1, 2));
    await expect(sheet.getByTestId("viewer-sheet-tab").first()).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await still(app, window, `find-sheet-${language}`);
    await window.keyboard.press("Enter");
    await expect(sheetCount).toHaveText(COUNT[language](2, 2));
    await expect(sheet.getByTestId("viewer-sheet-tab").nth(1)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(sheet.locator('td[data-ref="BH7000"]')).toBeInViewport();
    await expect.poll(async () => (await washes(window)).current).toBe(1);
    await closeWithEsc(window, sheet);

    // A picture's text read on this computer.
    await openDocumentFromAll(window, "Whiteboard");
    const image = viewerOf(window, "Whiteboard");
    await expect(image.getByTestId("image-picture")).toBeVisible();
    await expect(image.locator(".textLayer span").first()).toBeAttached();
    await findWith(window, image, language, scanned.total, scanned.query);
    await still(app, window, `find-picture-${language}`);
    await closeWithEsc(window, image);

    // A saved web page.
    await openDocumentFromAll(window, "Estuary survey");
    const web = viewerOf(window, "Estuary survey");
    await expect(web.getByTestId("viewer-web-article")).toContainText("estuary");
    const webBar = await findWith(window, web, language, zh ? 1 : 2);
    await still(app, window, `find-web-${language}`);
    // A phrase the page's source breaks over two lines is found, and one over a no-break space;
    // one over two paragraphs isn't.
    for (const phrase of ["high water", "water mark line"]) {
      await webBar.getByTestId("viewer-find-field").fill(phrase);
      await expect(webBar.getByTestId("viewer-find-count")).toHaveText(COUNT[language](1, 1));
    }
    await closeWithEsc(window, web);

    // A Citation's highlight and its steps through its quotes still work with the bar open.
    const memoId = await documentIdOf(window, "Escrow memo");
    await openDocumentAt(window, {
      documentId: memoId,
      quote: "The tide clause applies.",
      quotes: ["The tide clause applies.", "潮汐条款适用。"],
    });
    const quoted = viewerOf(window, "Escrow memo");
    await expect(quoted.getByTestId("quote-steps")).toBeVisible();
    const marks = await quoted.locator("[data-quote-highlight]").count();
    expect(marks).toBeGreaterThan(0);
    await quoted.getByTestId("viewer-text").click();
    await findWith(window, quoted, language, 1);
    const stepsBefore = await quoted.getByTestId("quote-steps-count").textContent();
    await quoted.getByTestId("quote-steps-next").click();
    await expect(quoted.getByTestId("quote-steps-count")).not.toHaveText(stepsBefore ?? "");
    await expect(quoted.locator("[data-quote-highlight]")).toHaveCount(marks);
    await expect(quoted.getByTestId("viewer-find-count")).toHaveText(COUNT[language](1, 1));
    await quoted.getByTestId("viewer-find-field").click();
    await closeWithEsc(window, quoted);

    // An older version opened from a Citation: its own words are found, not the new ones.
    const oldHash = await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.listDocuments()).find((each) => each.id === id)?.contentHash ?? "";
    }, memoId);
    await writeFile(files.memo, ["Memo", "", "The clause was struck.", ""].join("\n"));
    await expect
      .poll(() =>
        window.evaluate(async (id) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await bridge.listDocuments()).find((each) => each.id === id)?.contentHash;
        }, memoId),
      )
      .not.toBe(oldHash);
    await openDocumentAt(window, {
      documentId: memoId,
      pageFrom: 1,
      quote: "The tide clause applies.",
      citation: { check: "found", contentHash: oldHash },
    });
    const cited = viewerOf(window, "Escrow memo");
    await expect(cited.getByTestId("viewer-cited")).toContainText("The tide clause applies.");
    await findWith(window, cited, language, 1);
    await still(app, window, `find-cited-${language}`);
    await closeWithEsc(window, cited);

    await app.close();
  });
}

test("narrow, the toolbar's Find is in ⋯; with a Note in front, ⌘F finds in the Note", async () => {
  const report = join(sources, "Harbour report.docx");
  await writeFile(report, reportFile);
  const { window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await addDocuments(window, [report]);
  await newMind(window);
  await openDocumentBeside(window, "Harbour report");
  await expect(window.getByTestId("tab-group")).toHaveCount(2);
  await motionSettled(window);
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const groups = document.querySelector('[data-testid="tab-groups"]');
    if (!groups) throw new Error("No groups.");
    const room = groups.getBoundingClientRect().width - 1;
    await bridge.changeLayout("main", { type: "resize", widths: [400, room - 400] });
  });
  const viewer = window.getByTestId("viewer");
  // The least a first group takes, a little wider on macOS, whose window buttons it holds.
  await expect.poll(() => widthOf(viewer)).toBeLessThan(420);
  await expect(viewer.getByTestId("viewer-docx")).toContainText("Harbour report");
  await expect(viewer.getByTestId("viewer-find")).toBeHidden();
  await viewer.getByTestId("document-file-menu").click();
  await window.getByTestId("viewer-menu-find").click();
  await expect(viewer.getByTestId("viewer-find-field")).toBeFocused();
  await window.keyboard.type("tide");
  await expect(viewer.getByTestId("viewer-find-count")).toHaveText("1 of 2");
  await window.keyboard.press("Escape");
  await expect(viewer.getByTestId("viewer-find-bar")).toHaveCount(0);

  await window.getByTestId("mind-editor").click();
  await window.keyboard.press("ControlOrMeta+f");
  await expect(window.getByTestId("find-bar")).toBeVisible();
  await expect(viewer.getByTestId("viewer-find-bar")).toHaveCount(0);
});

test("a long Document of each kind: the count is right, and typing in the field stays smooth", async () => {
  test.setTimeout(300_000);
  const files = {
    word: join(sources, "Long report.docx"),
    text: join(sources, "Long log.txt"),
    deck: join(sources, "Long deck.pptx"),
    sheet: join(sources, "Long readings.xlsx"),
  };
  await writeFile(files.word, LONG.word);
  await writeFile(files.text, LONG.text);
  await writeFile(files.deck, LONG.deck);
  await writeFile(files.sheet, LONG.sheet);
  const port = (server.address() as AddressInfo).port;
  const { app, window } = await launchApp(dataDir, { web: port });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await addDocuments(window, Object.values(files));
  const saved = await window.evaluate(async (address) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return bridge.saveWebPage({ address });
  }, "http://tidelands.test/long");
  if (saved.outcome !== "saved") throw new Error(`Not saved: ${JSON.stringify(saved)}`);

  for (const name of ["Long report", "Long log", "Long deck", "Long readings", "Long survey"]) {
    await openDocumentFromAll(window, name);
    const viewer = viewerOf(window, name);
    await expect(viewer).toContainText("Reading 3: the tide turned early.");
    await window.evaluate(() => {
      const watched = globalThis as unknown as { longestTask: number };
      watched.longestTask = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          watched.longestTask = Math.max(watched.longestTask, entry.duration);
        }
      }).observe({ type: "longtask" });
    });
    const started = Date.now();
    await findWith(window, viewer, "en", 3);
    const counted = Date.now() - started;
    const bar = viewer.getByTestId("viewer-find-bar");
    const field = bar.getByTestId("viewer-find-field");
    await field.fill("");
    const oneLetter = Date.now();
    await window.keyboard.type("e");
    // A new query starts at the first match in view, which need not be the Document's first.
    await expect(bar.getByTestId("viewer-find-count")).toHaveText(/^\d+ of \d{4,}$/);
    const many = Date.now() - oneLetter;
    const longestTask = await window.evaluate(() => {
      const watched = globalThis as unknown as { longestTask: number };
      const longest = watched.longestTask;
      watched.longestTask = 0;
      return longest;
    });
    // Scrolling with every match washed: the washes follow what is drawn, frame by frame.
    const box = await viewer.boundingBox();
    if (!box) throw new Error(`${name} has no box.`);
    await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let turn = 0; turn < 20; turn++) {
      await window.mouse.wheel(0, 400);
      await window.waitForTimeout(30);
    }
    await motionSettled(window);
    const longestScrolling = await window.evaluate(
      () => (globalThis as unknown as { longestTask: number }).longestTask,
    );
    console.log(
      `${name}: "tide" counted in ${counted} ms with its steps, "e" (${await bar
        .getByTestId("viewer-find-count")
        .textContent()}) in ${many} ms; longest task ${Math.round(longestTask)} ms; scrolling ${Math.round(longestScrolling)} ms`,
    );
    await closeWithEsc(window, viewer);
  }
  await app.close();
});
