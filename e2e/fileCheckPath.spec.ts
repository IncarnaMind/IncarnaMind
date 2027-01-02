import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { xlsxOf } from "../tests/helpers/office";
import { buildPdf } from "../tests/helpers/pdf";
import { plainDeck } from "../tests/helpers/pptx";
import { paragraph, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  clickEditItem,
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  frontMind,
  launchApp,
  linkFolderFromSidebar,
  openExample,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
  writeOwnAiControl,
} from "./ownAiStandIn";

/*
 * From files just added to the Word file sent on (#4956): the check offered on the add's own line,
 * the file's card, a sentence's card in a short window, and the written file's line. The scripted
 * stand-in for Claude Code checks; no model, no key.
 */

const TRIPS = "The ferry carried 412,000 passengers in 2025.";
const COST = "Dredging took 42% of annual capital spend.";
const VANS = "Every freight van uses the north ramp.";
const RAMPS = `Most freight vans use the south ramp, ${"because the north ramp floods at spring tide and the gate there stays shut until the water has gone down again, ".repeat(3)}and the rest wait.`;

const REPORT = wordFile({ body: [TRIPS, COST, VANS].map((text) => paragraph(text)).join("") });

const screenshot = async (window: Page, name: string) => {
  const folder = process.env["INCARNAMIND_SCREENSHOTS"];
  if (folder) await window.screenshot({ path: join(folder, `${name}.png`) });
};

const added = (window: Page, paths: string[]) =>
  window.getByTestId("add-documents-input").setInputFiles(paths);

let folders: string[];
let dataDir: string;
let sources: string;
let ownBin: string;
let scenarioDir: string;
test.beforeEach(async () => {
  folders = [];
  for (let n = 0; n < 4; n++) folders.push(await createDataFolder());
  [dataDir, sources, ownBin, scenarioDir] = folders as [string, string, string, string];
  await writeOwnAiCheckConfig(scenarioDir, {
    truth: [
      {
        match: "ferry carried",
        verdict: "contradicted",
        sourceQuote: "214,000 passengers",
        change: { replace: "412,000", with: "214,000" },
      },
      { match: "412", verdict: "contradicted", sourceQuote: "214,000 passengers" },
      { match: "Dredging", verdict: "supported", sourceQuote: "42%" },
      { match: "freight van", verdict: "contradicted", sourceQuote: RAMPS },
      { match: "", verdict: "nothing to check" },
    ],
  });
  await writeFile(
    join(sources, "Harbour facts.md"),
    `# Harbour facts\n\nThe ferry carried 214,000 passengers in 2025.\n\n${COST}\n`,
  );
  await writeFile(join(sources, "Ramps.md"), `# Ramps\n\n${RAMPS}\n`);
  await writeFile(join(sources, "Harbour report.docx"), REPORT);
});
test.afterEach(async () => {
  for (const folder of folders) await removeDataFolder(folder);
});

const launched = async (language: "en" | "zh-CN", examples = false) => {
  const { app, window } = await launchApp(dataDir, {
    examples,
    ownAi: await installOwnAiDriverShim(ownBin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);
  await setLanguage(window, language);
  await connectOwnAiStandIn(window);
  return { app, window };
};

const files = (...names: string[]) => names.map((name) => join(sources, name));

for (const language of ["en", "zh-CN"] as const) {
  // protects=the one Word file among those just added is checked from the add's own line against the files that came with it, its card opens by itself when the check ends and counts the supported ones as supported, a sentence's card in a short window shows at least three lines of its quote, and the written file's line says the edits are tracked (#4956); fails_when=the line offers only Ask, the card waits for another press, a sentence reads Not found for a file still being read, "35 supported" turns into "not yet cited", the quote is squeezed to nothing, or the export doesn't say what it did
  test(`the Word file among those added is checked in one press, corrected and written back (${language})`, async () => {
    test.setTimeout(180_000);
    const output = join(sources, "Exports");
    await mkdir(output);
    const { app, window } = await launched(language);
    try {
      await window.evaluate(async (path) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.setOutputLocation(path);
      }, output);
      await added(window, files("Harbour facts.md", "Ramps.md", "Harbour report.docx"));
      const line = window.getByTestId("undo-line");
      const check = line.getByTestId("check-added-document");
      await expect(check).toHaveText(
        translate(language, "undo.checkAdded", { name: "Harbour report" }),
      );
      await expect(line.getByTestId("ask-added-documents")).toHaveCount(0);
      await pointAndClick(window, check);

      const button = window.getByTestId("file-check").getByTestId("note-check");
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 60_000 });
      await expect(button).toContainText("2");
      const card = window.getByTestId("file-check-card");
      await expect(card).toBeVisible();
      await expect(card.getByTestId("file-health-supported")).toContainText("1");
      await expect(card.getByTestId("file-health-notYetCited")).toHaveCount(0);
      await pointAndClick(window, card.getByTestId("file-check-edit-as-note"));

      const note = frontMind(window);
      const wrong = note.locator('[data-testid="claim-mark"][data-check="contradicted"]');
      await expect(wrong).toHaveCount(2);
      await setWindowSize(app, window, 900, 560);
      await pointAndClick(window, wrong.last());
      const quote = window.getByTestId("claim-card").locator(".citation-card-wash").first();
      await quote.scrollIntoViewIfNeeded();
      await expect
        .poll(() =>
          quote.evaluate((wash) => {
            const own = wash.getBoundingClientRect();
            let [top, bottom] = [own.top, own.bottom];
            for (let each = wash.parentElement; each; each = each.parentElement) {
              if (getComputedStyle(each).overflowY === "visible") continue;
              const box = each.getBoundingClientRect();
              top = Math.max(top, box.top);
              bottom = Math.min(bottom, box.bottom);
            }
            return (bottom - top) / Number.parseFloat(getComputedStyle(wash).lineHeight);
          }),
        )
        .toBeGreaterThanOrEqual(3);
      await window.keyboard.press("Escape");
      await setWindowSize(app, window, 1440, 900);

      await pointAndClick(window, wrong.first());
      await pointAndClick(
        window,
        window.getByTestId("claim-card").getByTestId("claim-accept-change"),
      );
      await expect(note.getByTestId("mind-editor")).toContainText("carried 214,000 passengers");
      await window.keyboard.press("Escape");
      await exportFromMenu(window);
      const result = window.getByTestId("export-result");
      await expect(result.getByTestId("export-done")).toBeVisible();
      await expect(result.getByTestId("export-edits-tracked")).toHaveText(
        translate(language, "export.editsTracked"),
      );
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  // protects=the empty page offers to check the one Word file just added, first, with New note beside it, also after files added later and after the add's line has gone; its press checks the file and ends with the card open, and the page is itself again once the file was opened (#4956); fails_when=the page still says only Start a note, forgets the file with the line, or keeps offering it after it was opened
  test(`the empty page checks the one Word file just added (${language})`, async () => {
    const testInfo = test.info();
    test.setTimeout(120_000);
    const { app, window } = await launched(language);
    try {
      const page = window.getByTestId("mind-none-open");
      const heading = page.getByRole("heading");
      const newNote = translate(language, "sidebar.newMind");
      await expect(heading).toHaveText(translate(language, "mind.noneOpen.title"));
      await added(window, files("Harbour report.docx"));
      await expect(heading).toHaveText(translate(language, "mind.noneOpen.check.title"));
      await added(window, files("Harbour facts.md", "Ramps.md"));
      await expect(window.getByTestId("undo-line")).toContainText("2");
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("undo-message")).toHaveCount(0);
      await expect(page.getByRole("button")).toHaveText([
        translate(language, "undo.checkAdded", { name: "Harbour report" }),
        newNote,
      ]);
      if (language === "en" && process.env.INCARNAMIND_KEEP_ARTIFACTS === "1") {
        for (const [stillLang, appearance] of [
          ["en", "light"],
          ["zh-CN", "light"],
          ["en", "dark"],
          ["zh-CN", "dark"],
        ] as const) {
          await setLanguage(window, stillLang);
          await window.evaluate(
            (mode) =>
              (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
                device: { appearance: mode },
              }),
            appearance,
          );
          await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
          for (const [width, height] of [
            [1440, 900],
            [640, 460],
          ] as const) {
            await setWindowSize(app, window, width, height);
            await window.screenshot({
              path: testInfo.outputPath(`empty-page-word-${stillLang}-${appearance}-${width}.png`),
            });
          }
        }
        await setLanguage(window, "en");
        await window.evaluate(() =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
            device: { appearance: "light" },
          }),
        );
        await expect(window.locator("html")).toHaveAttribute("data-theme", "light");
        await setWindowSize(app, window, 1280, 820);
      }
      await pointAndClick(window, page.getByTestId("empty-page-check"));
      const button = window.getByTestId("file-check").getByTestId("note-check");
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 60_000 });
      await expect(button).toContainText("2");
      await expect(window.getByTestId("file-check-card")).toBeVisible();

      await window.keyboard.press("Escape");
      await window.keyboard.press("ControlOrMeta+w");
      await expect(heading).toHaveText(translate(language, "mind.noneOpen.title"));
      await expect(page.getByTestId("empty-page-check")).toHaveCount(0);
      await expect(page.getByTestId("empty-page-add-files")).toHaveText(
        translate(language, "startGuide.documents.addFiles"),
      );
      await expect(page.getByTestId("empty-page-link-folder")).toHaveText(
        translate(language, "startGuide.documents.linkFolder"),
      );
      await expect(page.getByTestId("empty-page-new-mind")).toHaveText(newNote);
      await expect(page.getByTestId("empty-page-new-mind")).toHaveClass(/\bbg-ink\b/);
    } finally {
      await app.close();
    }
  });
}

// protects=with only Home open, the draft just added is Home's next step (Check, then what the check found) in place of the welcome, and it opens over Home in the whole window (#4956); fails_when=Home still says to add files, offers no Check, or the file gets half the window beside Home
test("the draft just added is Home's next step, and opens over Home", async () => {
  const { app, window } = await launched("en");
  try {
    await window.getByTestId("sidebar-home").click();
    const line = window.getByTestId("home-line");
    await expect(line).toHaveText(translate("en", "home.welcome"));
    await added(window, files("Harbour facts.md", "Ramps.md", "Harbour report.docx"));
    await expect(line).not.toContainText(translate("en", "home.welcome"));
    const addedRow = window.getByTestId("home-just-added");
    await expect(addedRow.getByTestId("home-just-added-count")).toHaveText(
      translate("en", "undo.documentsAdded", { count: "3" }),
    );
    await expect(addedRow.getByTestId("home-just-added-check")).toHaveText(
      translate("en", "undo.checkAdded", { name: "Harbour report" }),
    );
    await expect(window.getByTestId("home-next-step")).toHaveCount(0);

    await pointAndClick(window, window.getByTestId("check-added-document"));
    const button = window.getByTestId("file-check").getByTestId("note-check");
    await expect(button).toHaveAttribute("data-state", "look", { timeout: 60_000 });
    await expect(window.getByTestId("tab-group")).toHaveCount(1);

    await window.keyboard.press("Escape");
    await window.getByTestId("sidebar-home").click();
    const next = window.getByTestId("home-next-step");
    await expect(next).toHaveAttribute("data-step", "look");
    await expect(next).toHaveText(
      translate("en", "home.next.look", { mind: "Harbour report", count: "2" }),
    );
  } finally {
    await app.close();
  }
});

// protects=a draft added and checked alone has nothing to check against, and the files added next are offered for its check, on the line and on Home (#4956); fails_when=the workbook among them is offered as the draft, or Home names it
test("files added after a draft with nothing to check against are offered for its check", async () => {
  await writeFile(join(sources, "Harbour budget.xlsx"), BUDGET);
  const { app, window } = await launched("en");
  try {
    await window.getByTestId("sidebar-home").click();
    await added(window, files("Harbour report.docx"));
    await pointAndClick(window, window.getByTestId("check-added-document"));
    const card = window.getByTestId("file-check-card");
    await expect(card.getByTestId("file-check-add-documents")).toBeVisible({ timeout: 60_000 });
    await window.keyboard.press("Escape");

    await added(window, files("Harbour facts.md", "Ramps.md", "Harbour budget.xlsx"));
    const check = translate("en", "undo.checkAdded", { name: "Harbour report" });
    const line = window.getByTestId("undo-line").getByTestId("check-added-document");
    await expect(line).toHaveText(check);
    await window.getByTestId("sidebar-home").click();
    const addedCheck = window.getByTestId("home-just-added").getByTestId("home-just-added-check");
    await expect(addedCheck).toHaveText(check);
    await expect(window.getByTestId("home-next-step")).toHaveCount(0);
    await pointAndClick(window, addedCheck);
    const button = window.getByTestId("file-check").getByTestId("note-check");
    await expect(button).toHaveAttribute("data-state", "look", { timeout: 60_000 });
    await window.keyboard.press("Escape");
    await window.getByTestId("sidebar-home").click();
    const next = window.getByTestId("home-next-step");
    await expect(next).toHaveText(
      translate("en", "home.next.look", { mind: "Harbour report", count: "2" }),
    );
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  // protects=a corrected draft added beside the file it corrects is offered as that file's new version, and one press gives the checked file its text and name, keeps the results of the lines that didn't change and offers the check of what is left, with Undo (#5011); fails_when=the line only offers to check the draft as a file of its own, the results are lost, both files stay after the press, or Undo leaves one of them out
  test(`a corrected draft becomes the checked file's new version, and Undo puts both back (${language})`, async () => {
    const same = [
      COST,
      VANS,
      "The harbour office opens at eight and closes at six on every working day of the year.",
      "Visitors pay their fee there before they leave the pier, in cash or by card.",
      "The pilot boats are painted each spring, before the first cruise ship of the season calls.",
    ];
    const draft = (first: string) =>
      wordFile({ body: [first, ...same].map((text) => paragraph(text)).join("") });
    await writeFile(join(sources, "Harbour report.docx"), draft(TRIPS));
    await writeFile(
      join(sources, "Harbour report v2.docx"),
      draft("The boats took 214,000 people across in 2025."),
    );
    const { app, window } = await launched(language);
    try {
      await added(window, files("Harbour facts.md", "Ramps.md", "Harbour report.docx"));
      await pointAndClick(window, window.getByTestId("check-added-document"));
      const button = window.getByTestId("file-check").getByTestId("note-check");
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 60_000 });
      await expect(button).toContainText("2");
      await window.keyboard.press("Escape");

      await added(window, files("Harbour report v2.docx"));
      const line = window.getByTestId("undo-line");
      const offer = line.getByTestId("make-new-version");
      const name = "Harbour report";
      await expect(offer).toHaveText(translate(language, "undo.newVersionOf", { name }));
      await pointAndClick(window, offer);
      await expect(line.getByTestId("undo-message")).toHaveText(
        translate(language, "undo.newVersion.renamed", { name, document: "Harbour report v2" }),
      );
      const tabs = window.getByRole("tab");
      await expect(tabs).toHaveText(["Harbour report v2"]);
      await expect(button).toContainText("1");

      await pointAndClick(window, line.getByTestId("check-new-version"));
      const card = window.getByTestId("file-check-card");
      await expect(card).toBeVisible({ timeout: 60_000 });
      await expect(card.getByTestId("file-health-supported")).toContainText("1");
      await expect(button).toHaveAttribute("data-state", "look");
      await expect(button).toContainText("1");
      await window.keyboard.press("Escape");

      await clickEditItem(app, "edit.undo");
      await expect(tabs).toHaveText(["Harbour report"]);
      await expect(button).toContainText("2");
      await openDocumentFromAll(window, "Harbour report v2");
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  // protects=a folder linked with one draft in it offers that draft's check on its own line, before Undo, and the check runs against the folder's files; fails_when=the line offers only Undo, names a source, or the check can't start
  test(`a new Linked folder's line offers to check its one draft (${language})`, async () => {
    test.setTimeout(120_000);
    const { app, window } = await launched(language);
    try {
      await linkFolderFromSidebar(app, window, sources);
      const line = window.getByTestId("undo-line");
      const check = line.getByTestId("check-added-document");
      await expect(check).toHaveText(
        translate(language, "undo.checkAdded", { name: "Harbour report" }),
      );
      await expect(line).toContainText(translate(language, "move.undo"));
      await pointAndClick(window, check);
      const button = window.getByTestId("file-check").getByTestId("note-check");
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 60_000 });
      await expect(button).toContainText("2");
    } finally {
      await app.close();
    }
  });

  // protects=the User's first file, opened with the example Note in front, has the whole window with the sidebar kept and the example still a tab, while a source of the example opens beside it; fails_when=the file gets half the window, the sidebar folds away, the example is closed, or its source covers it
  test(`a file added with the example in front opens over it (${language})`, async () => {
    test.setTimeout(120_000);
    const { app, window } = await launched(language, true);
    try {
      await openExample(window);
      const mindId = await frontMind(window).getAttribute("data-mind-id");
      const example = window.locator(`[data-testid="mind-pane"][data-mind-id="${mindId}"]`);
      const tab = window.locator(`[data-testid="mind-tab"][data-mind-id="${mindId}"]`);
      const sidebar = window.getByTestId("sidebar");
      await expect(sidebar).toBeVisible();
      await added(window, files("Harbour facts.md", "Ramps.md", "Harbour report.docx"));
      await pointAndClick(window, window.getByTestId("check-added-document"));
      const button = window.getByTestId("file-check").getByTestId("note-check");
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 60_000 });
      await expect(window.getByTestId("tab-group")).toHaveCount(1);
      await expect(sidebar).toBeVisible();
      await expect(example).toBeHidden();

      await window.keyboard.press("Escape");
      await pointAndClick(window, tab);
      await expect(example).toBeVisible();
      await pointAndClick(window, example.getByTestId("citation-chip").first());
      await pointAndClick(window, window.getByTestId("citation-open"));
      await expect(window.getByTestId("tab-group")).toHaveCount(2);
      await expect(example).toBeVisible();
    } finally {
      await app.close();
    }
  });
}

for (const { language, letter } of [
  { language: "en", letter: "Harbour letter" },
  { language: "zh-CN", letter: "港口说明" },
] as const) {
  // protects=with several Word files among those added neither the line nor the empty page makes a guess: both let the User pick, from the files just added, the one to check, and its check runs (#5023); fails_when=one names a Word file itself, there is no way to check from either, or the pick checks another file
  test(`with two Word files added the User picks the one to check (${language})`, async () => {
    test.setTimeout(120_000);
    await writeFile(join(sources, `${letter}.docx`), wordFile({ body: paragraph(TRIPS) }));
    const { app, window } = await launched(language);
    try {
      await added(window, files("Harbour facts.md", `${letter}.docx`, "Harbour report.docx"));
      const pick = translate(language, "undo.checkOneAdded");
      const line = window.getByTestId("undo-line");
      await expect(line.getByTestId("ask-added-documents")).toBeVisible();
      await expect(line.getByTestId("check-added-document")).toHaveCount(0);
      const page = window.getByTestId("mind-none-open");
      await expect(page.getByRole("heading")).toHaveText(
        translate(language, "mind.noneOpen.checkOne.title"),
      );
      await expect(page.getByRole("button")).toHaveText([
        pick,
        translate(language, "sidebar.newMind"),
      ]);
      await screenshot(window, `several-word-${language}`);
      await pointAndClick(window, line.getByRole("button", { name: pick }));
      const items = line.getByRole("menuitem");
      await expect(items).toHaveCount(3);
      await screenshot(window, `several-word-${language}-menu`);
      await pointAndClick(window, items.filter({ hasText: letter }));
      await expect(window.getByRole("tab", { name: letter })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(window.getByTestId("file-check").getByTestId("note-check")).toHaveAttribute(
        "data-state",
        "look",
        { timeout: 60_000 },
      );
    } finally {
      await app.close();
    }
  });
}

const DECK = plainDeck([
  { title: "Harbour in 2025", lines: [TRIPS, COST] },
  { title: "Vans", lines: [VANS] },
]);
const BUDGET = xlsxOf([
  {
    name: "Harbour",
    rows: [
      ["Item", "2025"],
      ["Passengers the ferry carried", 412_000],
      ["Dredging, % of capital spend", 42],
    ],
  },
]);

for (const { draft, bytes, beside, title, asks, language } of [
  {
    draft: "Harbour deck.pptx",
    bytes: DECK,
    beside: { name: "Berths.xlsx", bytes: BUDGET },
    title: "mind.noneOpen.checkDeck.title",
    asks: false,
    language: "en",
  },
  {
    draft: "Harbour budget.xlsx",
    bytes: BUDGET,
    beside: { name: "Notes.md", bytes: "# Notes\n\nNothing about figures.\n" },
    title: "mind.noneOpen.checkWorkbook.title",
    asks: true,
    language: "zh-CN",
  },
] as const) {
  const name = draft.replace(/\.\w+$/, "");
  // protects=a deck added without a Word file, and a workbook that is the one Office file added, are offered for Check on the add's line and the empty page, Ask staying on the line for a workbook, and the check ends with the file's card open (#4972); fails_when=either says only Ask or Start a note, the workbook loses its Ask, or the card waits for another press
  test(`the draft among those added is offered for Check: ${draft}`, async () => {
    test.setTimeout(120_000);
    await writeFile(join(sources, draft), bytes);
    await writeFile(join(sources, beside.name), beside.bytes);
    const { app, window } = await launched(language);
    try {
      const check = translate(language, "undo.checkAdded", { name });
      await added(window, files("Harbour facts.md", beside.name, draft));
      const line = window.getByTestId("undo-line");
      await expect(line.getByTestId("check-added-document")).toHaveText(check);
      await expect(line.getByTestId("ask-added-documents")).toHaveCount(asks ? 1 : 0);
      const page = window.getByTestId("mind-none-open");
      await expect(page.getByRole("heading")).toHaveText(translate(language, title));
      await expect(page.getByRole("button")).toHaveText([
        check,
        translate(language, "sidebar.newMind"),
      ]);
      await pointAndClick(window, page.getByTestId("empty-page-check"));
      const button = window.getByTestId("file-check").getByTestId("note-check");
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 60_000 });
      await expect(window.getByTestId("file-check-card")).toBeVisible();
    } finally {
      await app.close();
    }
  });
}

// protects=when Claude Code isn't signed in, the file's card gives the way to sign in before Try again (#4956); fails_when=it offers only Try again, which gives the same answer
test("a file's card with Claude Code signed out offers Sign in, then Try again", async () => {
  const { app, window } = await launched("en");
  try {
    await added(window, files("Harbour facts.md", "Harbour report.docx"));
    await openDocumentFromAll(window, "Harbour report");
    await writeOwnAiControl(scenarioDir, { signedOut: true });
    await pointAndClick(window, window.getByTestId("file-check").getByTestId("note-check"));
    const problem = window.getByTestId("file-check-problem");
    await expect(problem).toContainText("Claude Code isn’t signed in on this computer.");
    await expect(problem.getByRole("button")).toHaveText(["Sign in", "Try again", "Close"]);
    await setLanguage(window, "zh-CN");
    await expect(problem.getByTestId("file-check-sign-in")).toHaveText("登录");
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  // protects=a PDF added by itself can be checked from its own line, and after a Word file the empty page guesses neither and lists the newest first; fails_when=the line offers only Ask, or the page still offers the contract when the quote is what came to be checked
  test(`a PDF added after a Word file is checked from its line or picked (${language})`, async () => {
    await writeFile(join(sources, "Harbour quote.pdf"), buildPdf([{ lines: ["Quote", TRIPS] }]));
    const { app, window } = await launched(language);
    try {
      const line = window.getByTestId("undo-line");
      const page = window.getByTestId("mind-none-open");
      await added(window, files("Harbour report.docx"));
      await expect(line.getByTestId("open-added-documents")).toContainText("Harbour report");
      await expect(page.getByRole("heading")).toHaveText(
        translate(language, "mind.noneOpen.check.title"),
      );
      await added(window, files("Harbour quote.pdf"));
      await expect(line.getByTestId("open-added-documents")).toContainText("Harbour quote");
      await expect(line.getByTestId("ask-added-documents")).toBeVisible();
      await expect(page.getByRole("heading")).toHaveText(
        translate(language, "mind.noneOpen.checkOne.title"),
      );
      await pointAndClick(
        window,
        page.getByRole("button", { name: translate(language, "undo.checkOneAdded") }),
      );
      await expect(page.getByRole("menuitem")).toHaveText([/Harbour quote/, /Harbour report/]);
      await screenshot(window, `pdf-after-word-${language}`);
      await window.keyboard.press("Escape");
      await pointAndClick(window, line.getByTestId("check-added-document"));
      await expect(window.getByRole("tab", { name: "Harbour quote" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(window.getByTestId("file-check").getByTestId("note-check")).toHaveAttribute(
        "data-state",
        "look",
        { timeout: 60_000 },
      );
    } finally {
      await app.close();
    }
  });
}
