import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { unzip } from "../tests/helpers/docx";
import { WorkbookBuilder } from "../tests/helpers/financeWorkbooks";
import { buildPdf } from "../tests/helpers/pdf";
import { plainDeck } from "../tests/helpers/pptx";
import { note, noteMark, paragraph, run, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  interceptOpenDialog,
  interceptOpenExternal,
  interceptOpenPath,
  launchApp,
  motionSettled,
  pathsOpened,
  pointAndClick,
  releaseReading,
  removeDataFolder,
  setLanguage,
  useOutputLocation as setOutputLocation,
  setWindowSize,
  urlsOpened,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
} from "./ownAiStandIn";

/*
 * A file's Check (#4170): the button at the right of the file's tab checks it in one press, and the
 * check is kept with the file's version, not in a Note. A PDF's and a Word file's results are marks
 * beside their text; a deck's and a workbook's are a list in the card, whose rows go to the slide or
 * the cell. The own-AI stand-in (e2e/stress/noteOwnAiDriver.mjs) finds a claim supported when it shares three
 * words with a line of a Document, contradicted when it also has a number the line doesn't,
 * unsupported otherwise. Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const TIDES = buildPdf([
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
]);

const SUPPORTED = "Spring tides happen at new and full moon.";
const CONTRADICTED = "Harbours publish the times of high water every 6 months.";
const UNSUPPORTED = "Penguins nest on the harbour cliffs.";

/** The report someone else wrote: a title and three claims over two pages. */
const REPORT = buildPdf([
  { lines: ["Harbour report", SUPPORTED, CONTRADICTED] },
  { lines: [UNSUPPORTED] },
]);

const WORD_REPORT = wordFile({
  body: [
    paragraph("Harbour report", { style: "Heading1" }),
    paragraph(SUPPORTED),
    paragraph(CONTRADICTED),
    paragraph(UNSUPPORTED),
  ].join(""),
});

/** Its claims as a list whose bullets hang left of the text, the way Word sets one. */
const LISTED_REPORT = wordFile({
  body: [
    paragraph("Harbour report", { style: "Heading1" }),
    paragraph(CONTRADICTED, { numId: 1 }),
    paragraph(UNSUPPORTED, { numId: 1 }),
  ].join(""),
  numbering:
    '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>',
});

const row = (...cells: string[]) =>
  `<w:tr>${cells.map((cell) => `<w:tc><w:p>${run(cell)}</w:p></w:tc>`).join("")}</w:tr>`;

/** A report with footnotes and a table, whose first cells' words also stand in its text. */
const FOOTNOTED_REPORT = wordFile({
  body: [
    paragraph("Harbour report", { style: "Heading1" }),
    paragraph("Spring and Autumn are counted below."),
    paragraph(`${run(CONTRADICTED)}${noteMark("footnote", 1)}`),
    paragraph(`${run("Penguins nest")}${noteMark("footnote", 2)}${run(" on the harbour cliffs.")}`),
    `<w:tbl>${row("Season", "Boats", "Crews")}${row("Spring", "120", "31")}${row("Autumn", "90", "24")}</w:tbl>`,
    paragraph(""),
  ].join(""),
  footnotes: [
    note("footnote", 1, ["Harbour times, p. 2."]),
    note("footnote", 2, ["Bird survey, p. 1."]),
  ].join(""),
});

/** A title slide, two claims as bullets, and one in a slide's speaker notes. */
const DECK = plainDeck([
  { title: "Harbour review" },
  { title: "Tides", lines: [SUPPORTED, UNSUPPORTED] },
  { title: "Moorings", lines: ["The north quay has berths."], notes: [CONTRADICTED] },
]);

const FINANCE = [
  "# Finance notes",
  "",
  "Rent for 2026 is 14000 and for 2027 14000.",
  "",
  "Office insurance for 2026 is 2200 and for 2027 2500.",
  "",
].join("\n");

/** Typed-in numbers and a total row of formulas, the 2027 total saved wrong. */
function budget(): Buffer {
  const book = new WorkbookBuilder();
  book
    .sheet("Plan")
    .text("A1", "Item")
    .text("B1", "2026")
    .text("C1", "2027")
    .text("A2", "Rent")
    .number("B2", 14000)
    .number("C2", 14000)
    .text("A3", "Office insurance")
    .number("B3", 2200)
    .number("C3", 2300)
    .text("A4", "Total")
    .formula("B4", "SUM(B2:B3)", 16200)
    .formula("C4", "SUM(C2:C3)", 16800);
  return book.xlsx();
}

let dataDir: string;
let sources: string;
let ownBin: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  ownBin = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(ownBin);
  await removeDataFolder(scenarioDir);
});

/** Launches with the own-AI stand-in (no built-in chat model), and adds the files. */
async function launch(files: Record<string, Uint8Array | string>, language: "en" | "zh-CN") {
  for (const [name, bytes] of Object.entries(files)) await writeFile(join(sources, name), bytes);
  const claude = await installOwnAiDriverShim(ownBin);
  const running = await launchApp(dataDir, {
    ownAi: claude,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await dismissChatSetup(running.window);
  await setWindowSize(running.app, running.window, 1440, 900);
  await setLanguage(running.window, language);
  await connectOwnAiStandIn(running.window);
  await assertNoBuiltInChatModel(running.window);
  await addDocuments(
    running.window,
    Object.keys(files).map((name) => join(sources, name)),
  );
  return running;
}

/** Opens the Document named so from All, and returns its Check button. */
async function openFile(window: Page, name: string): Promise<Locator> {
  await openDocumentFromAll(window, name);
  const check = window.getByTestId("file-check").getByTestId("note-check");
  await expect(check).toBeVisible();
  return check;
}

/** Presses the file's Check: once it ends with something needing a look, its card opens by itself. */
async function checkFile(window: Page, check: Locator): Promise<Locator> {
  await expect(check).toHaveAttribute("data-state", "check");
  await pointAndClick(window, check);
  await expect(check).toHaveAttribute("data-state", "look", { timeout: 30_000 });
  const card = window.getByTestId("file-check-card");
  await expect(card).toBeVisible();
  return card;
}

test("a Word file's marks stand left of a list's bullets, not over them (#5175)", async () => {
  const { app, window } = await launch(
    { "Tides.pdf": TIDES, "Harbour report.docx": LISTED_REPORT },
    "en",
  );
  try {
    await checkFile(window, await openFile(window, "Harbour report"));
    const marks = window.getByTestId("file-check-marks").getByTestId("claim-mark");
    await expect(marks).toHaveCount(2);
    await window.keyboard.press("Escape");
    await screenshot(window, "5175-word-list-marks");
    const over = await window.evaluate(() => {
      const line = [...document.querySelectorAll<HTMLElement>(".docx-view p")].find((each) =>
        each.textContent?.includes("Penguins nest"),
      );
      if (!line) throw new Error("The list is not drawn.");
      const box = line.getBoundingClientRect();
      const hangs = Number.parseFloat(getComputedStyle(line).textIndent);
      const bullet = box.left + hangs * (box.width / line.offsetWidth);
      return {
        hangs: hangs < 0,
        over: [
          ...document.querySelectorAll(
            '[data-testid="file-check-marks"] [data-testid="claim-mark"]',
          ),
        ].filter((mark) => mark.getBoundingClientRect().right > bullet).length,
      };
    });
    expect(over).toEqual({ hangs: true, over: 0 });
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  test(`a PDF (${language}): one press checks it, the marks stand beside its sentences, and the card counts them`, async () => {
    const { app, window } = await launch(
      { "Tides.pdf": TIDES, "Harbour report.pdf": REPORT },
      language,
    );
    try {
      const check = await openFile(window, "Harbour report");
      const card = await checkFile(window, check);
      await expect(card.getByTestId("file-health-look")).toBeVisible();
      // The ⋯ Word-export menu shows only for Word files, never a PDF.
      await expect(card.getByTestId("file-check-more")).toHaveCount(0);
      const marks = window.getByTestId("file-check-marks").getByTestId("claim-mark");
      await expect(marks).toHaveCount(3);
      await expect(marks.and(window.locator('[data-check="contradicted"]'))).toHaveCount(1);
      // No Note was made for it: the check is kept with the file.
      await expect(window.getByTestId("mind-tab")).toHaveCount(0);
      await screenshot(window, `4170-pdf-card-${language}`);

      // A mark opens the sentence's card, read only.
      await window.keyboard.press("Escape");
      await pointAndClick(window, marks.and(window.locator('[data-check="contradicted"]')));
      const claimCard = window.getByTestId("claim-card");
      await expect(claimCard).toBeVisible();
      await expect(claimCard.getByTestId("claim-keep")).toHaveCount(0);
      await screenshot(window, `4170-pdf-mark-${language}`);
    } finally {
      await app.close();
    }
  });

  test(`a Word file (${language}): its marks stand beside its paragraphs and ⋯ exports it with check comments`, async () => {
    const { app, window } = await launch(
      { "Tides.pdf": TIDES, "Harbour report.docx": WORD_REPORT },
      language,
    );
    const out = join(sources, "Exports");
    await mkdir(out, { recursive: true });
    try {
      await setOutputLocation(window, out);
      const check = await openFile(window, "Harbour report");
      const card = await checkFile(window, check);
      await expect(card.getByTestId("file-health-look")).toBeVisible();
      const marks = window.getByTestId("file-check-marks").getByTestId("claim-mark");
      await expect(marks).toHaveCount(3);
      await screenshot(window, `4170-word-card-${language}`);

      await pointAndClick(window, card.getByTestId("file-check-more"));
      const exportItem = window.getByTestId("file-check-export-word");
      await expect(exportItem).toBeVisible();
      await pointAndClick(window, exportItem);
      const saved = window.getByTestId("export-result");
      await expect(saved).toHaveAttribute("data-state", "saved", { timeout: 15_000 });
      const commentsXml =
        unzip(await readFile(join(out, "Harbour report.docx")))
          .get("word/comments.xml")
          ?.toString("utf8") ?? "";
      expect(commentsXml).toContain('w:author="IncarnaMind"');
      expect(commentsXml).toContain(language === "zh-CN" ? "与文档矛盾" : "Contradicted");

      // The file goes back to whoever wrote it: the line names the Document its comments quote, and writes it again without (#110).
      expect(commentsXml).toContain("Tides");
      await expect(saved.getByTestId("export-tells")).toContainText("“Tides”");
      await screenshot(window, `word-sent-back-${language}`);
      await pointAndClick(window, saved.getByTestId("export-without-sources"));
      await expect(saved.getByTestId("export-tells")).toHaveCount(0);
      const without =
        unzip(await readFile(join(out, "Harbour report.docx")))
          .get("word/comments.xml")
          ?.toString("utf8") ?? "";
      expect(without).toContain(language === "zh-CN" ? "与文档矛盾" : "Contradicted");
      expect(without).not.toContain("Tides");
    } finally {
      await app.close();
    }
  });

  test(`a Word file with footnotes and a table (${language}): every sentence has its mark, the card goes from one to the next, and Check again reads what was added since`, async () => {
    const { app, window } = await launch(
      { "Tides.pdf": TIDES, "Harbour report.docx": FOOTNOTED_REPORT },
      language,
    );
    const boats = "Spring: 120 boats and 31 crews.";
    const truth = [
      { match: "Harbour report", verdict: "nothing to check" },
      { match: "Spring and Autumn are counted", verdict: "nothing to check" },
      { match: "Season", verdict: "nothing to check" },
      {
        match: "every 6 months",
        verdict: "contradicted",
        sourceQuote: "Harbours publish the times of high water every 12 months.",
      },
      { match: "Penguins", verdict: "not found" },
      { match: "120", verdict: "not found" },
      { match: "90", verdict: "not found" },
    ];
    try {
      await writeOwnAiCheckConfig(scenarioDir, { truth });
      await interceptOpenExternal(app);
      const check = await openFile(window, "Harbour report");
      const card = await checkFile(window, check);
      const look = card.getByTestId("file-health-look");
      await expect(look).toHaveAttribute("data-count", "4");
      await expect(card.getByTestId("file-health-toCheck")).toHaveCount(0);
      const marks = window.getByTestId("file-check-marks").getByTestId("claim-mark");
      await expect(marks).toHaveCount(4);
      const washed = window.locator("mark.claim-wash");
      await expect(washed.filter({ hasText: "every 6 months" })).toHaveCount(1);
      await expect(window.locator("td mark.claim-wash")).toHaveText(["Spring", "Autumn"]);
      await screenshot(window, `4170-word-footnotes-${language}`);

      await pointAndClick(window, look);
      await expect(card).toBeHidden();
      const sentence = window.getByTestId("claim-card");
      await expect(sentence).toHaveAttribute("data-check", "contradicted");
      await pointAndClick(window, sentence.getByTestId("claim-next"));
      await expect(sentence).toHaveAttribute("data-check", "unsupported");
      await pointAndClick(window, sentence.getByTestId("claim-previous"));
      await expect(sentence).toHaveAttribute("data-check", "contradicted");

      await writeFile(join(sources, "Boats.md"), `# Boats\n\n${boats}\n`);
      await addDocuments(window, [join(sources, "Boats.md")]);
      await writeOwnAiCheckConfig(scenarioDir, {
        truth: truth.map((each) =>
          each.match === "120" ? { ...each, verdict: "supported", sourceQuote: boats } : each,
        ),
      });
      if (!(await card.isVisible())) await pointAndClick(window, check);
      await pointAndClick(window, card.getByTestId("file-check-again"));
      await expect(look).toHaveAttribute("data-count", "3", { timeout: 30_000 });

      await pointAndClick(window, card.getByTestId("badge-ask-agent-all"));
      await expect.poll(() => urlsOpened(app)).toEqual([expect.stringMatching(/^claude/)]);
    } finally {
      await app.close();
    }
  });

  test(`a deck (${language}): the card lists what needs a look, and a row turns the deck to its slide`, async () => {
    const { app, window } = await launch(
      { "Tides.pdf": TIDES, "Harbour review.pptx": DECK },
      language,
    );
    try {
      const check = await openFile(window, "Harbour review");
      const card = await checkFile(window, check);
      const rows = card.getByTestId("file-check-list").getByTestId("file-check-item");
      await expect(rows.first()).toBeVisible();
      const contradicted = rows.and(window.locator('[data-state="contradicted"]'));
      await expect(contradicted).toHaveCount(1);
      await screenshot(window, `4170-deck-card-${language}`);
      await pointAndClick(window, contradicted);
      await expect(window.locator('[data-testid="viewer-slide"][data-slide="3"]')).toBeInViewport();
    } finally {
      await app.close();
    }
  });
}

test("a workbook: its formulas are worked out again, and its typed-in numbers checked", async () => {
  const { app, window } = await launch(
    { "Finance notes.md": FINANCE, "Budget.xlsx": budget() },
    "en",
  );
  try {
    const check = await openFile(window, "Budget");
    const card = await checkFile(window, check);
    const differs = card.getByTestId("file-check-formula");
    await expect(differs).toHaveCount(1);
    await expect(differs).toContainText("16,800");
    await expect(
      card.getByTestId("file-check-list").getByTestId("file-check-item").first(),
    ).toBeVisible();
    await screenshot(window, "4170-workbook-card-en");
  } finally {
    await app.close();
  }
});

const STATIONS = {
  en: {
    names: ["Airport", "Harbour", "Railway Station", "All stations"],
    cost: "Build cost",
    row: "All stations · Build cost leaves out Railway Station (52000)",
    fine: "none differ",
  },
  "zh-CN": {
    names: ["机场", "港口", "火车站", "全部站点"],
    cost: "建设费用",
    row: "全部站点 · 建设费用没有算进火车站（52000）",
    fine: "结果都一致",
  },
} as const;

/** The costs of three stations on the second sheet, whose total stops short of the third. */
function stationCosts({ names, cost }: (typeof STATIONS)["en" | "zh-CN"]): Buffer {
  const book = new WorkbookBuilder();
  book.sheet("Trips").text("A1", "2026").number("B1", 84300);
  const costs = book.sheet("Costs").text("B1", cost);
  names.forEach((name, at) => {
    costs.text(`A${at + 2}`, name);
  });
  costs.number("B2", 41000).number("B3", 38000).number("B4", 52000);
  costs.formula("B5", "SUM(B2:B3)", 79000);
  return book.xlsx();
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a workbook (${language}): a sum that leaves a row out is named, and its row opens the card of its cell`, async () => {
    const words = STATIONS[language];
    const { app, window } = await launch(
      { "Finance notes.md": FINANCE, "Station costs.xlsx": stationCosts(words) },
      language,
    );
    try {
      const check = await openFile(window, "Station costs");
      const card = await checkFile(window, check);
      const leftOut = card.getByTestId("file-check-formula");
      await expect(leftOut).toHaveText([words.row]);
      await expect(card.getByTestId("file-check-formulas")).not.toContainText(words.fine);
      // The card and the button count the formula with the cells it lists.
      const listed = await card.getByTestId("file-check-item").count();
      await expect(card.getByTestId("file-health-look")).toHaveAttribute(
        "data-count",
        String(listed + 1),
      );
      await expect(check.locator(".note-check-words")).toContainText(String(listed + 1));
      await screenshot(window, `4972-left-out-card-${language}`);

      await pointAndClick(window, leftOut);
      await expect(
        window.locator('td[data-check="look"]').filter({ hasText: "79000" }),
      ).toBeVisible();
      await expect(window.getByTestId("claim-card").getByTestId("claim-formula")).toHaveText(
        words.row,
      );
      await screenshot(window, `4972-left-out-cell-${language}`);

      await interceptOpenPath(app);
      const inExcel = window.getByTestId("claim-card").getByTestId("claim-open-in");
      await expect(inExcel).toHaveText(translate(language, "viewer.sheet.openInExcel"));
      await pointAndClick(window, inExcel);
      await expect
        .poll(() => pathsOpened(app))
        .toEqual([expect.stringMatching(/Station costs.*\.xlsx$/)]);
    } finally {
      await app.close();
    }
  });
}

const NOTHING_TO_CHECK_AGAINST = {
  en: "Nothing to check against: add Documents first.",
  "zh-CN": "没有可核对的文档：请先添加文档。",
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`a Word file that is the only Document (${language}): the card says there is nothing to check it against and offers Add Documents`, async () => {
    const { app, window } = await launch({ "Harbour report.docx": WORD_REPORT }, language);
    try {
      const check = await openFile(window, "Harbour report");
      await pointAndClick(window, check);
      const card = window.getByTestId("file-check-card");
      await expect(card).toContainText(NOTHING_TO_CHECK_AGAINST[language], { timeout: 30_000 });
      await expect(card).not.toContainText(language === "en" ? /\bnotes?\b/i : /笔记/);
      await expect(card.getByTestId("file-check-try-again")).toHaveCount(0);
      await expect(check).toHaveAttribute("data-state", "check");
      await expect(card).toHaveCSS("opacity", "1");
      await screenshot(window, `4244-nothing-to-check-against-${language}`);
      await window.screenshot({ path: test.info().outputPath(`card-${language}.png`) });

      await writeFile(join(sources, "Tides.pdf"), TIDES);
      await interceptOpenDialog(app, join(sources, "Tides.pdf"));
      await pointAndClick(window, card.getByTestId("file-check-add-documents"));
      await expect(card).toHaveCount(0);
      await expect
        .poll(() =>
          window.evaluate(async () => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            return (await bridge.listDocuments()).length;
          }),
        )
        .toBe(2);
      await expect(check).toHaveAttribute("data-state", "check");
    } finally {
      await app.close();
    }
  });
}

const STILL_BEING_READ = {
  en: "Nothing to check against yet: the Documents are still being read.",
  "zh-CN": "还没有可核对的文档：文档仍在读取中。",
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`a Word file whose other Document is still being read (${language}): the card says so and keeps the Check pill`, async () => {
    const first = await launch({ "Harbour report.docx": WORD_REPORT }, language);
    await first.app.close();
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    const { app, window } = await launchApp(dataDir, {
      ownAi: await installOwnAiDriverShim(ownBin),
      holdReading: true,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await setWindowSize(app, window, 1440, 900);
      // Added while reading is held: listed, never read.
      await window.getByTestId("add-documents-input").setInputFiles(join(sources, "Tides.pdf"));
      await expect
        .poll(() =>
          window.evaluate(async () => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            return (await bridge.listDocuments()).map((each) => each.status);
          }),
        )
        .toHaveLength(2);
      const check = await openFile(window, "Harbour report");
      await pointAndClick(window, check);
      const card = window.getByTestId("file-check-card");
      await expect(card).toContainText(STILL_BEING_READ[language], { timeout: 30_000 });
      await expect(card.getByTestId("file-check-try-again")).toBeVisible();
      await expect(check).toHaveAttribute("data-state", "check");
      await expect(card).toHaveCSS("opacity", "1");
      await screenshot(window, `4244-still-being-read-${language}`);
      await releaseReading(app);
    } finally {
      await app.close();
    }
  });
}
