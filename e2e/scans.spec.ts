import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import type { FakeScanScript } from "../src/core/documents/scan/fake";
import { buildPdf } from "../tests/helpers/pdf";
import { paragraph, wordFile } from "../tests/helpers/word";
import { documentsInAll, expectDocumentStatus, openAll, openDocumentFromAll } from "./all";
import {
  addDocuments,
  capture,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  markShownFor,
  motionSettled,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "./ownAiStandIn";

const SCANS = join(__dirname, "../tests/fixtures/scans");
const picture = (id: string) => readFileSync(join(SCANS, `${id}.jpg`));
/** What the real model read on each page of the set, with each line's box (see eval/ocr/record.check.ts). */
const read = JSON.parse(readFileSync(join(SCANS, "read.json"), "utf8")) as FakeScanScript;
/** Its lines and their boxes, without the words the model happened to be unsure of. */
const linesOf = (id: string) =>
  (read.pages[id]?.lines ?? []).map((line) =>
    typeof line === "string" ? line : { text: line.text, quad: line.quad },
  );

/** Each language's scan, the Question about it, and the words the app shows. */
const CASES = {
  en: {
    pages: ["en-clean", "en-noisy"],
    unsure: ["convenience"],
    marked: ["convenience"],
    washed: "Either party may terminate this Agreement for convenience",
    question: "Can either party terminate for convenience?",
    reading: "Reading 2 scanned pages…",
    scan: "Text read from a scan · 1 word may be misread",
    badge: "Check the page",
    matches: "Matches the page",
    checked: "Checked on the page by you",
    where: "(scan), p. 1",
  },
  "zh-CN": {
    pages: ["zh-clean", "zh-noisy"],
    unsure: ["租赁"],
    // Each Chinese character is a word of its own.
    marked: ["租", "赁"],
    washed: "房屋租赁合同",
    question: "押金什么时候退还？",
    reading: "正在识别 2 页扫描件…",
    scan: "从扫描件识别的文字 · 2 处可能识别有误",
    badge: "请核对原页",
    matches: "原页无误",
    checked: "已由你对照原页核对",
    where: "（扫描件），第 1 页",
  },
} as const;

/** Each language's scan of a figure a word may have misread, the Questions, and what the app shows. */
const FIGURES = {
  en: {
    page: "en-noisy",
    line: "Ferry passengers rose to 74,450 between June and August, against 61,200 a year earlier.",
    state: "How many ferry passengers were there? State the figure.",
    stated: "Ferry passengers rose to 74,450 {{H}}.",
    card: "It comes from “74,450”",
    badge: "Check the page",
  },
  "zh-CN": {
    page: "zh-noisy",
    line: "夏季渡轮乘客增至 74,450 人次，上年为 61,200 人次。",
    state: "夏季渡轮乘客有多少人？写出数字。",
    stated: "夏季渡轮乘客增至 74,450 人次 {{H}}。",
    card: "它来自“74,450”",
    badge: "请核对原页",
  },
} as const;

let dataDir: string;
let sources: string;
let binDir: string;
let scenarioDir: string;
let claudeBin: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  binDir = await createDataFolder();
  scenarioDir = await createDataFolder();
  claudeBin = await installOwnAiDriverShim(binDir);
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(binDir);
  await removeDataFolder(scenarioDir);
});

/** Sets the app's appearance and waits until the window takes it. */
async function setAppearance(window: Page, theme: "light" | "dark"): Promise<void> {
  await window.evaluate(async (chosenTheme) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance: chosenTheme } });
  }, theme);
  await expect(window.locator("html")).toHaveAttribute("data-theme", theme);
}

/** The washes a check's state gives a scanned quote's band, by the state. */
const WASHES = {
  found: "var(--color-success-wash)",
  "not-found": "var(--color-warning-wash)",
  "cant-check": "var(--color-chip)",
  contradicted: "var(--color-danger-wash)",
} as const;

/**
 * Stills of a card's page picture with its band in each state's wash, in light and dark: the
 * picture is paper in both themes, so the print under the band must read the same in both.
 */
async function bandStills(window: Page, picture: Locator, name: string): Promise<void> {
  for (const theme of ["light", "dark"] as const) {
    await setAppearance(window, theme);
    for (const [state, wash] of Object.entries(WASHES)) {
      await picture.evaluate((element, chosen) => {
        (element as HTMLElement).style.setProperty("--check-wash", chosen);
      }, wash);
      await picture.screenshot({ path: test.info().outputPath(`${name}-${state}-${theme}.png`) });
    }
    await picture.evaluate((element) =>
      (element as HTMLElement).style.removeProperty("--check-wash"),
    );
  }
  await setAppearance(window, "light");
}

/** Opens a scanned Citation's card, from its chip in `where`. */
async function cardOf(window: Page, chip: Locator): Promise<Locator> {
  await chip.hover();
  const card = window.getByTestId("citation-card");
  await expect(card).toBeVisible();
  return card;
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a scanned PDF is read page by page, and a quote with a word it may have misread asks for a look at the page (${language})`, async () => {
    const chosen = CASES[language];
    // What the stand-in for the text recognition model reads on each page.
    const script = join(sources, "scans.json");
    await writeFile(
      script,
      JSON.stringify({
        pages: Object.fromEntries(
          chosen.pages.map((id, index) => [
            index + 1,
            { lines: linesOf(id), unsure: [...chosen.unsure] },
          ]),
        ),
      }),
    );
    const file = join(sources, "Scan.pdf");
    await writeFile(file, buildPdf(chosen.pages.map((id) => ({ scan: picture(id) }))));
    const { app, window } = await launchApp(dataDir, {
      scans: script,
      ownAi: claudeBin,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    await dismissChatSetup(window);
    await window.evaluate(async (chosenLanguage) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.updateSettings({ user: { language: chosenLanguage } });
    }, language);
    await connectOwnAiStandIn(window);
    await setWindowSize(app, window, 1440, 900);

    // Its status says its scanned pages are being read, then it is ready.
    await window.getByTestId("add-documents-input").setInputFiles([file]);
    await openAll(window);
    const row = documentsInAll(window);
    await expect(row.getByTestId("document-status")).toContainText(chosen.reading);
    await expect(row).toHaveAttribute("data-status", "ready", { timeout: 20_000 });
    const scanId = await documentIdOf(window, "Scan");

    await newMind(window);
    await window.getByTestId("mind-editor").click();
    await writeOwnAiScenario(scenarioDir, {
      mode: "cite-script",
      target: "note",
      entries: [
        {
          docId: scanId,
          quoteMatch: chosen.washed,
          text: `${chosen.washed} {{H}}.`,
        },
      ],
    });
    await askNoteOwnAi(window, chosen.question);
    const citation = window.getByTestId("mind-editor").getByTestId("citation").last();
    // The quote is in the text the scan gave, but a word of it may be misread: it asks for a look
    // at the page instead of the found check.
    await expect(citation).toHaveAttribute("data-check", "cant-check");

    // Its card says what to check, names the Document as a scan, and marks the word that may be
    // misread, over the picture of the page with the quote washed and the word outlined.
    const card = await cardOf(window, citation.getByTestId("citation-chip"));
    await expect(card.getByTestId("citation-badge")).toContainText(chosen.badge);
    await expect(card.getByTestId("citation-scan")).toHaveText(chosen.scan);
    await expect(card.getByTestId("citation-unsure-word")).toHaveText([...chosen.marked]);
    await expect(card.getByTestId("citation-card-head")).toContainText(chosen.where);
    await expect(card.getByTestId("citation-scan-picture")).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId("citation-scan-page")).toBeVisible();
    await expect(card.getByTestId("citation-scan-unsure").first()).toBeAttached();
    await expect(card.getByTestId("citation-matches-page")).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);

    // Opened, the viewer washes the quote on the page's picture, over the line it was read from.
    await citation.getByTestId("citation-chip").click();
    const viewer = window.getByTestId("viewer");
    const page = viewer.locator('[data-page-number="1"]');
    const highlights = page.locator("[data-quote-highlight]");
    await expect(highlights.first()).toBeVisible();
    await expect(highlights.first()).toBeInViewport();
    const box = await highlights.first().boundingBox();
    const pageBox = await page.boundingBox();
    expect(box && pageBox).toBeTruthy();
    if (box && pageBox) {
      expect(box.x).toBeGreaterThanOrEqual(pageBox.x);
      expect(box.y).toBeGreaterThanOrEqual(pageBox.y);
      expect(box.x + box.width).toBeLessThanOrEqual(pageBox.x + pageBox.width + 1);
    }
    // It lies over the line read, as the model placed it on the picture.
    expect((await highlights.allTextContents()).join("")).toContain(chosen.washed);
    // The margin mark asks for the page too, in the same quiet grey.
    const margin = viewer.getByTestId("viewer-quote-mark");
    await expect(margin).toHaveAttribute("data-check", "cant-check");
    // The text read lies over the picture as a PDF's own text does: it can be selected.
    await highlights.first().dblclick();
    const selected = await window.evaluate(() => globalThis.getSelection()?.toString() ?? "");
    expect(selected.trim().length).toBeGreaterThan(0);
    expect(chosen.washed).toContain(selected.trim());
    for (const theme of ["dark", "light"] as const) {
      await setAppearance(window, theme);
      await page.screenshot({
        path: test.info().outputPath(`viewer-band-${language}-${theme}.png`),
      });
    }

    // The card's own Open brings the page back with the quote washed, as the chip does.
    await window.getByTestId("document-tab").locator("..").getByTestId("tab-close").first().click();
    await expect(viewer).toHaveCount(0);
    const openCard = await cardOf(window, citation.getByTestId("citation-chip"));
    await openCard.getByTestId("citation-open").click();
    await expect(window.getByTestId("viewer")).toBeVisible();
    await expect(
      window.getByTestId("viewer").locator("[data-quote-highlight]").first(),
    ).toBeVisible();

    // In a Note, the User compares the quote with the page: Matches the page makes it found, and
    // ⌘Z takes that back.
    const inNote = window.getByTestId("mind-editor").getByTestId("citation").last();
    await expect(inNote).toHaveAttribute("data-check", "cant-check");
    const noteCard = await cardOf(window, inNote.getByTestId("citation-chip"));
    await noteCard.getByTestId("citation-matches-page").click();
    await expect(inNote).toHaveAttribute("data-check", "found");
    const checked = await cardOf(window, inNote.getByTestId("citation-chip"));
    await expect(checked.getByTestId("citation-page-checked")).toHaveText(chosen.checked);
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("citation-card")).toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(inNote).toHaveAttribute("data-check", "cant-check");
    // The Citation's right-click menu says the same.
    await window.mouse.move(0, 0);
    await pointAndClick(window, inNote.getByTestId("citation-chip"), { button: "right" });
    await pointAndClick(window, inNote.getByTestId("citation.pageChecked"));
    await expect(inNote).toHaveAttribute("data-check", "found");
    await app.close();
  });

  test(`a figure read from a scan's unsure word is marked as unchecked in the Note (${language})`, async () => {
    const chosen = FIGURES[language];
    const lines = [{ text: chosen.line }, ...linesOf(chosen.page).slice(1)];
    const script = join(sources, "scans.json");
    await writeFile(script, JSON.stringify({ pages: { 1: { lines, unsure: ["74,450"] } } }));
    const file = join(sources, "Harbour report.pdf");
    await writeFile(file, buildPdf([{ scan: picture(chosen.page) }]));
    const { app, window } = await launchApp(dataDir, {
      scans: script,
      ownAi: claudeBin,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    await dismissChatSetup(window);
    await window.evaluate(async (chosenLanguage) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.updateSettings({ user: { language: chosenLanguage } });
    }, language);
    await connectOwnAiStandIn(window);
    await window.getByTestId("add-documents-input").setInputFiles([file]);
    await expectDocumentStatus(window, undefined, "ready", {
      timeout: 20_000,
    });
    const reportId = await documentIdOf(window, "Harbour report");

    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    await writeOwnAiScenario(scenarioDir, {
      mode: "cite-script",
      target: "note",
      entries: [
        {
          docId: reportId,
          quoteMatch: "74,450",
          text: chosen.stated,
        },
      ],
    });
    await askNoteOwnAi(window, chosen.state);
    const citation = editor.getByTestId("citation");
    await expect(citation).toHaveAttribute("data-check", "cant-check");
    const mark = editor.getByTestId("unchecked-figure-mark");
    await expect(mark).toHaveAttribute("data-word", "74,450");
    await expect(editor.getByTestId("unchecked-figure")).toHaveCount(1);

    // Its card says which word it came from, and opens the page to check it.
    await mark.click();
    const card = window.getByTestId("unchecked-figure-card");
    await expect(card).toBeVisible();
    await expect(card).toContainText(chosen.card);
    await expect(card.getByTestId("unchecked-figure-open")).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await app.close();
  });
}

/** The first scan is read for longer than a slow runner needs to find the two behind it. */
const FIRST_SCAN_PAGES = 30;

const LANE = {
  en: { line: "Reading 1 scan, 2 waiting", one: "Reading 1 scan…" },
  "zh-CN": { line: "正在识别 1 个扫描件，2 个排队中", one: "正在识别 1 个扫描件…" },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  // protects=a text PDF added after three scans is ready while they are still read, and the sidebar says how many scans are read and how many wait, in English and Chinese (#1502); fails_when=the text PDF waits behind the scans, or the line counts pages or Documents instead of scans; no_claim=how many scans a computer reads at once, which the unit tests cover.
  test(`a text PDF is ready while scans are still read, and the sidebar says how many scans wait (${language})`, async () => {
    test.setTimeout(120_000);
    const script = join(sources, "scans.json");
    const lines = { lines: linesOf("en-clean") };
    const pagesOf = (count: number) => Array.from({ length: count }, (_, index) => index + 1);
    await writeFile(
      script,
      JSON.stringify({
        pages: Object.fromEntries(pagesOf(FIRST_SCAN_PAGES).map((page) => [page, lines])),
      }),
    );
    const scanOf = (pages: number) =>
      buildPdf(pagesOf(pages).map(() => ({ scan: picture("en-clean") })));
    const files: string[] = [];
    for (const [name, pages] of [
      ["Scan A.pdf", FIRST_SCAN_PAGES],
      ["Scan B.pdf", 8],
      ["Scan C.pdf", 8],
    ] as const) {
      const file = join(sources, name);
      await writeFile(file, scanOf(pages));
      files.push(file);
    }
    const text = join(sources, "Board minutes.pdf");
    await writeFile(
      text,
      buildPdf([{ lines: ["The board approved the draft budget for 2026-27."] }]),
    );
    const { app, window } = await launchApp(dataDir, {
      scans: script,
      scansAtOnce: 1,
    });
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await window.evaluate(async (chosenLanguage) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.updateSettings({ user: { language: chosenLanguage } });
    }, language);

    await window.getByTestId("add-documents-input").setInputFiles([...files, text]);
    await openAll(window);
    const rows = documentsInAll(window);
    const status = window.getByTestId("processing-status");
    await expect(status).toHaveAttribute("title", LANE[language].line, { timeout: 30_000 });
    const minutes = rows.filter({ hasText: "Board minutes" });
    await expect(minutes).toHaveAttribute("data-status", "ready");
    // Ready while the scans are still read: the last of them is still queued.
    await expect(rows.filter({ hasText: "Scan C" })).toHaveAttribute("data-status", "queued");

    await expect(status).toHaveAttribute("title", LANE[language].one, { timeout: 30_000 });
    for (const name of ["Scan A", "Scan B", "Scan C"]) {
      await expect(rows.filter({ hasText: name })).toHaveAttribute("data-status", "ready", {
        timeout: 30_000,
      });
    }
    await expect(status).toHaveCount(0);
    await app.close();
  });
}

/** A Check's words on a sentence whose quote sits on a scan's unsure word (#4346). */
const SCAN_CHECK = {
  en: {
    matches: "Matches the page",
    checked: "Checked on the page by you",
    done: "Checked",
    reason:
      "Can’t check this quote: “74,450, 61,200” was read from a scan or picture. Compare it with the original.",
  },
  "zh-CN": {
    matches: "原页无误",
    checked: "已由你对照原页核对",
    done: "已核对",
    reason: "无法核对这段引文：“74,450、61,200”识别自扫描件或图片，请对照原件核对。",
  },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  // protects=a Check whose quote sits on a scan's unsure word shows Not checked naming the word with Matches the page; pressing it shows the verdict the Check gave, the card says it was checked on the page, and one undo takes it back, in English and Chinese (#4346); fails_when=the card offers only a new Check, the press asks the AI again, or undo needs more than one step; no_claim=which quotes hold a verdict, which the unit tests cover.
  test(`a Check on a scan's unsure word shows its verdict once the page is confirmed (${language})`, async () => {
    test.setTimeout(150_000);
    const chosen = FIGURES[language];
    const words = SCAN_CHECK[language];
    const lines = [{ text: chosen.line }, ...linesOf(chosen.page).slice(1)];
    const script = join(sources, "scans.json");
    // Two unsure words: in English the quote wraps between them, so the stills show the wavy line
    // on its first line and on its last.
    const unsure = ["74,450", "61,200"];
    await writeFile(script, JSON.stringify({ pages: { 1: { lines, unsure } } }));
    const file = join(sources, "Harbour report.pdf");
    await writeFile(file, buildPdf([{ scan: picture(chosen.page) }]));
    await writeOwnAiCheckConfig(scenarioDir, {
      truth: [{ match: chosen.line, verdict: "supported", sourceQuote: chosen.line }],
    });
    const { app, window } = await launchApp(dataDir, {
      scans: script,
      ownAi: claudeBin,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    const still = async (name: string) => {
      await motionSettled(window);
      await window.screenshot({ path: test.info().outputPath(`${name}-${language}.png`) });
    };
    const appearance = (theme: "light" | "dark") => setAppearance(window, theme);
    await dismissChatSetup(window);
    await window.evaluate(async (chosenLanguage) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.updateSettings({ user: { language: chosenLanguage } });
    }, language);
    await connectOwnAiStandIn(window);
    await setWindowSize(app, window, 1440, 900);
    await window.getByTestId("add-documents-input").setInputFiles([file]);
    await expectDocumentStatus(window, undefined, "ready", { timeout: 20_000 });

    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    await window.keyboard.insertText(chosen.line);
    await checkNote(window);
    const mark = window.getByTestId("claim-mark");
    await expect(mark).toHaveAttribute("data-check", "not-checked", { timeout: 60_000 });

    // Not checked for the word, with the verdict the Check gave kept for the User's look.
    await pointAndClick(window, mark);
    const card = window.getByTestId("claim-card");
    await expect(card.getByTestId("claim-reason")).toHaveText(words.reason);
    await expect(card.getByTestId("citation-unsure-word")).toHaveText(unsure);
    const press = card.getByTestId("claim-matches-page");
    await expect(press).toHaveText(words.matches);
    await still("scan-check-held-light");
    await appearance("dark");
    await still("scan-check-held-dark");
    await appearance("light");
    await setWindowSize(app, window, 900, 560);
    await still("scan-check-held-narrow");
    await setWindowSize(app, window, 1440, 900);
    await bandStills(
      window,
      card.getByTestId("citation-scan-picture"),
      `scan-check-band-${language}`,
    );

    // Matches the page shows the verdict at once, with no new Check.
    await pointAndClick(window, press);
    await expect(mark).toHaveAttribute("data-check", "supported");
    await window.keyboard.press("Escape");
    await markShownFor(window, mark);
    await pointAndClick(window, mark);
    await expect(card.getByTestId("claim-page-checked")).toHaveText(words.checked);
    await expect(card.getByTestId("claim-matches-page")).toHaveCount(0);
    await still("scan-check-confirmed-light");
    await appearance("dark");
    await still("scan-check-confirmed-dark");
    await appearance("light");
    await setWindowSize(app, window, 900, 560);
    await still("scan-check-confirmed-narrow");
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);

    // One undo takes the User's word back.
    await editor.click();
    await window.keyboard.press("ControlOrMeta+z");
    await expect(mark).toHaveAttribute("data-check", "not-checked");
    await app.close();
  });
}

for (const language of ["en", "zh-CN"] as const) {
  // protects=on a file's card a Check held back for a scan's unsure word offers Matches the page too: pressing it shows the verdict on the file and in its count with no new Check, and Undo takes it back (#5038); fails_when=the card has no way on but a new Check, or the word isn't kept with the file's check; no_claim=what a new version ends, which the unit tests cover.
  test(`Matches the page works on a file's card (${language})`, async () => {
    test.setTimeout(120_000);
    const chosen = FIGURES[language];
    const words = SCAN_CHECK[language];
    const script = join(sources, "scans.json");
    const lines = [{ text: chosen.line }, ...linesOf(chosen.page).slice(1)];
    await writeFile(
      script,
      JSON.stringify({ pages: { 1: { lines, unsure: ["74,450", "61,200"] } } }),
    );
    const files = [join(sources, "Harbour report.pdf"), join(sources, "Summary.docx")];
    await writeFile(files[0] ?? "", buildPdf([{ scan: picture(chosen.page) }]));
    await writeFile(files[1] ?? "", wordFile({ body: paragraph(chosen.line) }));
    await writeOwnAiCheckConfig(scenarioDir, {
      truth: [{ match: chosen.line, verdict: "supported", sourceQuote: chosen.line }],
    });
    const { app, window } = await launchApp(dataDir, {
      scans: script,
      ownAi: claudeBin,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await connectOwnAiStandIn(window);
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, files);
    await openDocumentFromAll(window, "Summary");
    const check = window.getByTestId("file-check").getByTestId("note-check");
    await pointAndClick(window, check);
    const mark = window.getByTestId("file-check-marks").getByTestId("claim-mark");
    const results = window.getByTestId("file-check-card");
    await expect(results).toBeVisible({ timeout: 60_000 });
    await capture(window, `file-matches-results-${language}`);
    await window.keyboard.press("Escape");
    await pointAndClick(window, mark);
    const card = window.getByTestId("claim-card");
    await expect(card.getByTestId("claim-reason")).toHaveText(words.reason);
    const press = card.getByTestId("claim-matches-page");
    await expect(press).toHaveText(words.matches);
    await capture(window, `file-matches-held-${language}`);

    await pointAndClick(window, press);
    await expect(card).toHaveAttribute("data-check", "supported");
    await capture(window, `file-matches-shown-${language}`);
    await expect(card.getByTestId("claim-page-checked")).toHaveText(words.checked);
    await expect(check).toHaveText(words.done);
    await window.keyboard.press("Escape");

    await pointAndClick(window, window.getByTestId("undo-action"));
    await expect(mark).toHaveAttribute("data-check", "not-checked");
    await app.close();
  });
}
