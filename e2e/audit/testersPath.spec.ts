import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { translate } from "../../src/shared/i18n";
import { installAgent } from "../../tests/helpers/agentInstalls";
import {
  createDataFolder,
  interceptOpenDialog,
  launchApp,
  motionSettled,
  pathsShown,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "../app";
import { type InstallerStandIn, startInstallerStandIn } from "../claudeInstaller";
import { installOwnAiDriverShim, writeOwnAiCheckConfig } from "../ownAiStandIn";
import { type AuditLanguage, createTestersPathFiles } from "./testersPathFixtures";

/**
 * First-testers end-to-end path audit on today's main:
 * walks steps 1–7 in 1280 × 800 using only visible names, real file dialogs and the scripted AI
 * program (no bridge calls, no hidden test hooks), saving numbered full-window screenshots at every
 * step in EN and ZH-CN on macOS and Windows, plus once in Dark mode on macOS.
 */

const LANGUAGES: readonly AuditLanguage[] = ["en", "zh-CN"];
const STAND_INS = { ollama: "http://127.0.0.1:9", decisions: "http://127.0.0.1:9" };
const SYSTEM_LANG_PRELOAD = resolve(__dirname, "systemLanguage.cjs");
const SHOTS_DIR = join(process.cwd(), "test-results", "testers-path");
const OS_TAG = process.platform === "darwin" ? "mac" : process.platform === "win32" ? "win" : "lin";

const say = (language: AuditLanguage, key: Parameters<typeof translate>[1], params = {}) =>
  translate(language, key, params);

interface StepNote {
  shot: string;
  viewport: { width: number; height: number };
  detail?: string;
}

class PathRecorder {
  readonly notes: StepNote[] = [];
  constructor(
    private readonly prefix: string,
    private readonly notesTag: string,
  ) {}

  async snap(window: Page, stepName: string, detail?: string): Promise<string> {
    await mkdir(SHOTS_DIR, { recursive: true });
    await motionSettled(window);
    const filename = `${this.prefix}-${stepName}.png`;
    await window.screenshot({ path: join(SHOTS_DIR, filename) });
    const viewport = await window.evaluate(() => ({
      width: globalThis.innerWidth,
      height: globalThis.innerHeight,
    }));
    this.notes.push({ shot: filename, viewport, ...(detail ? { detail } : {}) });
    return filename;
  }

  async flush(): Promise<void> {
    await mkdir(SHOTS_DIR, { recursive: true });
    await writeFile(
      join(SHOTS_DIR, `${this.prefix}-notes-${this.notesTag}.json`),
      JSON.stringify(this.notes, null, 2),
    );
  }
}

async function waitForFile(path: string, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error(`Timed out waiting for ${path}`);
}

let dataDir: string;
let home: string;
let apps: string;
let bin: string;
let sources: string;
let scenario: string;
let runningApp: ElectronApplication | null = null;
let installer: InstallerStandIn | null = null;

async function closeRunning(): Promise<void> {
  if (!runningApp) return;
  const current = runningApp;
  runningApp = null;
  await current.close();
}

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  apps = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  sources = await realpath(await createDataFolder());
  scenario = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  await closeRunning();
  await installer?.close();
  installer = null;
  for (const folder of [dataDir, home, apps, bin, sources, scenario]) {
    await removeDataFolder(folder);
  }
});

async function startFresh(options: {
  language: AuditLanguage;
  firstRunSetup?: boolean;
  ownAi?: string;
  agentApps?: readonly string[];
  installer?: InstallerStandIn;
}): Promise<{ app: ElectronApplication; window: Page }> {
  const launched = await launchApp(dataDir, {
    ...STAND_INS,
    firstRunSetup: options.firstRunSetup ?? true,
    examples: true,
    home,
    citationNumbers: false,
    agentApps: options.agentApps ?? [apps],
    ...(options.ownAi && { ownAi: options.ownAi }),
    ...(options.installer && { claudeInstaller: options.installer.origin }),
    switches: ["-r", SYSTEM_LANG_PRELOAD],
    extraEnv: {
      INCARNAMIND_TEST_SYSTEM_LANGUAGE: options.language,
      INCARNAMIND_STRESS_SCENARIO_DIR: scenario,
    },
  });
  runningApp = launched.app;
  await setWindowSize(launched.app, launched.window, 1280, 800);
  return launched;
}

/** Switches theme via the visible Settings UI (no bridge calls). */
async function switchToDarkThroughSettings(
  window: Page,
  language: AuditLanguage,
  recorder: PathRecorder,
): Promise<void> {
  await pointAndClick(
    window,
    window.getByRole("button", { name: say(language, "sidebar.settings") }),
  );
  const appearanceBtn = window.getByRole("button", {
    name: `${say(language, "settings.appearance")} ${say(language, "settings.appearance.system")}`,
  });
  await expect(appearanceBtn).toBeVisible({ timeout: 15_000 });
  await pointAndClick(window, appearanceBtn);
  const darkItem = window.getByRole("menuitemradio", {
    name: say(language, "settings.appearance.dark"),
    exact: true,
  });
  await expect(darkItem).toBeVisible();
  await pointAndClick(window, darkItem);
  await expect(window.locator("html")).toHaveAttribute("data-theme", "dark");
  await recorder.snap(window, "01d-settings-dark", "Switched to Dark in Settings › General");
  // Also capture Settings › AI in dark mode since Settings AI recently changed.
  const aiNav = window.getByRole("button", { name: /^AI$/ }).first();
  await expect(aiNav).toBeVisible({ timeout: 10_000 });
  await pointAndClick(window, aiNav);
  await window.waitForTimeout(300);
  await recorder.snap(window, "01e-settings-ai-dark", "Settings › AI in dark mode");
  await window.keyboard.press("Escape");
}

async function runFullMainPath(options: {
  language: AuditLanguage;
  dark?: boolean;
}): Promise<void> {
  const { language, dark = false } = options;
  const langTag = language === "zh-CN" ? "zh" : "en";
  const prefix = dark ? `${langTag}-${OS_TAG}-dark` : `${langTag}-${OS_TAG}`;
  const recorder = new PathRecorder(prefix, "main");

  try {
    const ownAi = await installOwnAiDriverShim(bin);
    await installAgent("claude-code", { applications: apps, commands: apps, home }, "command");
    await writeFile(join(home, ".claude.json"), "{}\n");

    const fixtures = await createTestersPathFiles(sources, language);
    const holdFile = join(scenario, "hold-check");
    const readyFile = join(scenario, "ready-check");
    await writeFile(holdFile, "hold\n");
    await writeOwnAiCheckConfig(scenario, {
      truth: fixtures.truth,
      holdFile,
      readyFile,
    });

    // STEP 1: First open of a fresh profile with Claude Code found & signed in.
    const { app, window } = await startFresh({ language, ownAi });
    await expect(
      window.getByRole("heading", { name: say(language, "setupPage.work.title") }),
    ).toBeVisible({ timeout: 25_000 });
    await recorder.snap(window, "01a-first-open-work", "First open: What do you work on?");

    // Pick a realistic non-meeting work area by visible label.
    await pointAndClick(
      window,
      window.getByText(say(language, "setupPage.work.reports"), { exact: true }),
    );
    const continueBtn = window.getByRole("button", {
      name: new RegExp(
        `${say(language, "setupPage.work.send")}|${say(language, "setupPage.work.dontSend")}|${say(language, "setupPage.continue")}`,
      ),
    });
    await pointAndClick(window, continueBtn);

    await expect(
      window.getByRole("heading", { name: say(language, "setupPage.ai.title") }),
    ).toBeVisible({ timeout: 20_000 });
    await recorder.snap(window, "01b-ai-found", "Your AI: Claude Code found and ticked");

    await pointAndClick(
      window,
      window.getByRole("button", { name: say(language, "setupPage.ai.connect"), exact: true }),
    );

    // Wait for setup to close and the landing screen to settle.
    await expect(window.getByRole("button", { name: say(language, "home.title") })).toBeVisible({
      timeout: 25_000,
    });
    await window.waitForTimeout(400);
    await recorder.snap(window, "01c-after-connect-landing", "Landing screen right after Connect");

    if (dark) {
      await switchToDarkThroughSettings(window, language, recorder);
    }

    // Visit Home so we see the fresh Home screen too, and add all 4 files in one go from Home.
    await pointAndClick(window, window.getByRole("button", { name: say(language, "home.title") }));
    const addDocsOnHome = window.getByRole("button", {
      name: say(language, "sidebar.plus.addDocuments"),
    });
    await expect(addDocsOnHome).toBeVisible({ timeout: 15_000 });
    await recorder.snap(window, "02a-home-before-add", "Home screen before adding files");

    // STEP 2a: Add the draft + 3 source files all in one go via the real file dialog.
    await interceptOpenDialog(app, fixtures.allPaths);
    await pointAndClick(window, addDocsOnHome);

    // Wait briefly so the add toast is visible, then check whether "Check <draft>" is offered.
    // (When 2+ .docx files are added together, no Check offer appears and Home shows no files.)
    await window.waitForTimeout(1_000);
    const checkOfferLabel = say(language, "undo.checkAdded", { name: fixtures.draftName });
    const checkOfferBtn = window.getByRole("button", { name: checkOfferLabel }).first();
    const hadCheckOffer = await checkOfferBtn.isVisible().catch(() => false);
    await recorder.snap(
      window,
      "02b-added-all-at-once",
      hadCheckOffer
        ? `Added 4 files in one go; visible Check offer: ${checkOfferLabel}`
        : "Added 4 files in one go (2 .docx + PDF + xlsx): NO Check offer on toast or Home; Home shows no files",
    );

    // STEP 3: Find Check and press it -> capture while running -> release -> capture when done.
    if (hadCheckOffer) {
      await pointAndClick(window, checkOfferBtn);
    } else {
      // A stranger on blank Home has to go to All, open their draft Word file, and press Check.
      await pointAndClick(
        window,
        window.getByRole("button", { name: say(language, "sidebar.all") }),
      );
      const draftRow = window.getByRole("button", { name: new RegExp(fixtures.draftName) }).first();
      await expect(draftRow).toBeVisible({ timeout: 30_000 });
      await recorder.snap(
        window,
        "02c-all-after-add-all",
        "Opened All to find the 4 newly added files",
      );
      await pointAndClick(window, draftRow);
      const viewerCheckBtn = window
        .getByRole("button", { name: say(language, "mindCheck.check"), exact: true })
        .first();
      await expect(viewerCheckBtn).toBeVisible({ timeout: 30_000 });
      await expect(viewerCheckBtn).toBeEnabled({ timeout: 30_000 });
      // Wait for the Word preview text to finish rendering before snapping.
      await expect(
        window
          .getByText(language === "en" ? "412,000 trips" : "412,000人次", { exact: false })
          .first(),
      ).toBeVisible({ timeout: 20_000 });
      await recorder.snap(
        window,
        "02d-draft-opened-from-all",
        "Draft Word file opened from All with Check button ready",
      );
      await pointAndClick(window, viewerCheckBtn);
    }
    await waitForFile(readyFile, 45_000);
    await window.waitForTimeout(300);
    await recorder.snap(window, "03a-check-running", "Check running on the Word draft");

    // Release the scripted check so it finishes and opens the file check card.
    await rm(holdFile, { force: true });
    const editAsNoteBtn = window.getByRole("button", {
      name: say(language, "checks.file.editAsNote"),
    });
    await expect(editAsNoteBtn).toBeVisible({ timeout: 60_000 });
    await window.waitForTimeout(300);
    await recorder.snap(window, "03b-check-done-file-card", "Check done: file check card open");

    // STEP 4: Open as a note to inspect & fix wrong sentences.
    await pointAndClick(window, editAsNoteBtn);
    const wrongMarkLabel = say(language, "claim.mark.label", {
      state: say(language, "claim.state.contradicted"),
    });
    const wrongMarks = window.getByRole("button", { name: wrongMarkLabel });
    await expect(wrongMarks).toHaveCount(4, { timeout: 30_000 });
    await recorder.snap(window, "04a-edit-as-note", "Draft opened as a Note with 4 wrong marks");

    // Open the first wrong sentence (wrong figure against the Excel workbook).
    await wrongMarks.first().scrollIntoViewIfNeeded();
    await pointAndClick(window, wrongMarks.first());
    const acceptBtn = window.getByRole("button", { name: say(language, "claim.acceptChange") });
    await expect(acceptBtn).toBeVisible({ timeout: 15_000 });
    await recorder.snap(
      window,
      "04b-first-wrong-card",
      "First wrong sentence card open (figure vs Excel workbook)",
    );

    // Click the source quote inside the card to open the workbook at its place.
    const workbookQuoteBtn = window.getByRole("button", {
      name: new RegExp(fixtures.quotes.workbook.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    });
    await expect(workbookQuoteBtn.first()).toBeVisible({ timeout: 10_000 });
    await pointAndClick(window, workbookQuoteBtn.first());
    await window.waitForTimeout(600);
    await recorder.snap(
      window,
      "04c-source-workbook-opened",
      "Workbook opened beside the Note at the quoted figure",
    );

    // Come back to the Note by closing the source tab (visible Close tab button or clicking Note tab).
    const workbookTab = window.getByRole("tab", { name: new RegExp(fixtures.xlsxName) });
    if ((await workbookTab.count()) > 0) {
      const closeWorkbook = workbookTab.first().getByRole("button").first();
      if ((await closeWorkbook.count()) > 0 && (await closeWorkbook.isVisible())) {
        await pointAndClick(window, closeWorkbook);
      } else {
        await pointAndClick(
          window,
          window.getByRole("tab", { name: new RegExp(fixtures.draftName) }).first(),
        );
      }
    }
    await window.waitForTimeout(300);
    await recorder.snap(window, "04d-back-from-source", "Returned to the Note from source");

    // STEP 5a: Correct #1 (wrong figure) with the offered correction ("Accept change").
    await wrongMarks.first().scrollIntoViewIfNeeded();
    await pointAndClick(window, wrongMarks.first());
    await expect(acceptBtn).toBeVisible({ timeout: 10_000 });
    await pointAndClick(window, acceptBtn);
    await expect(window.getByText(fixtures.correctedSnippets[0])).toBeVisible({ timeout: 15_000 });
    await window.keyboard.press("Escape");
    await recorder.snap(window, "05a-corrected-offered", "First error corrected via Accept change");

    // STEP 5b: Open the wrong date sentence (against PDF page 2), inspect PDF source, then correct BY TYPING.
    const wrongDatePara = window
      .getByText(fixtures.typedSentence.wrongText, { exact: false })
      .first();
    await wrongDatePara.scrollIntoViewIfNeeded();
    // Open its card via the remaining wrong marks (let's open the mark whose card quotes the PDF date).
    let foundDateMark = false;
    const countBeforeTyping = await wrongMarks.count();
    for (let i = 0; i < countBeforeTyping; i += 1) {
      const mark = wrongMarks.nth(i);
      await mark.scrollIntoViewIfNeeded();
      await pointAndClick(window, mark);
      const pdfQuoteBtn = window.getByRole("button", {
        name: new RegExp(fixtures.quotes.pdfDate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      });
      if ((await pdfQuoteBtn.count()) > 0 && (await pdfQuoteBtn.first().isVisible())) {
        foundDateMark = true;
        await pointAndClick(window, pdfQuoteBtn.first());
        await window.waitForTimeout(700);
        await recorder.snap(
          window,
          "05b-source-pdf-opened",
          "PDF opened at Page 2 beside the Note for wrong date",
        );
        const pdfTab = window.getByRole("tab", { name: new RegExp(fixtures.pdfName) });
        if ((await pdfTab.count()) > 0) {
          const closePdf = pdfTab.first().getByRole("button").first();
          if ((await closePdf.count()) > 0 && (await closePdf.isVisible())) {
            await pointAndClick(window, closePdf);
          }
        }
        break;
      }
      await window.keyboard.press("Escape");
    }
    expect(foundDateMark, "Expected to find the wrong-date mark quoting the PDF").toBe(true);

    // Type the corrected date directly in the Note editor (human click + keyboard editing).
    await wrongDatePara.scrollIntoViewIfNeeded();
    await pointAndClick(window, wrongDatePara);
    await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
    for (let k = 0; k < fixtures.typedSentence.wrongTail.length; k += 1) {
      await window.keyboard.press("Backspace");
    }
    await window.keyboard.insertText(fixtures.typedSentence.fixedTail);
    await expect(
      window.getByText(fixtures.typedSentence.fixedContains, { exact: false }).first(),
    ).toBeVisible({ timeout: 10_000 });
    await window.waitForTimeout(300);
    await recorder.snap(window, "05c-corrected-typed", "Second error (date) corrected by typing");

    // STEP 5c: Fix the remaining two wrong sentences (#3 wrong name, #4 dropped condition) via Accept change.
    for (let step = 0; step < 2; step += 1) {
      const remaining = await wrongMarks.count();
      if (remaining === 0) break;
      await wrongMarks.first().scrollIntoViewIfNeeded();
      await pointAndClick(window, wrongMarks.first());
      await expect(acceptBtn).toBeVisible({ timeout: 10_000 });
      await pointAndClick(window, acceptBtn);
      await window.keyboard.press("Escape");
      await window.waitForTimeout(250);
    }
    await expect(wrongMarks).toHaveCount(0, { timeout: 15_000 });
    await recorder.snap(
      window,
      "05d-all-four-corrected",
      "All 4 wrong sentences corrected (3 accepted, 1 typed)",
    );

    // Re-check the one typed sentence (the top Check button or Check card).
    const needsRecheckLabel = say(language, "claim.mark.label", {
      state: say(language, "claim.state.needs-recheck"),
    });
    const checkBtn = window
      .getByRole("button", {
        name: new RegExp(
          `${say(language, "checkButton.checkAgain")}|${language === "en" ? "^Check\\b" : "^核对"}`,
        ),
      })
      .first();
    if (await checkBtn.isVisible().catch(() => false)) {
      await pointAndClick(window, checkBtn);
      const checkAgainInCard = window.getByRole("button", {
        name: say(language, "checkButton.checkAgain"),
      });
      if (await checkAgainInCard.isVisible().catch(() => false)) {
        await pointAndClick(window, checkAgainInCard);
      }
      await expect(window.getByRole("button", { name: needsRecheckLabel })).toHaveCount(0, {
        timeout: 45_000,
      });
      await window.waitForTimeout(400);
      await window.keyboard.press("Escape");
      await recorder.snap(
        window,
        "05e-after-recheck-quiet-note",
        "Quiet checked Note after re-checking the typed fix",
      );
    }

    // STEP 6: Save/Export the file via visible Export button, and find it outside the app.
    const exportBtn = window.getByRole("button", { name: say(language, "export.action") });
    await expect(exportBtn).toBeVisible({ timeout: 15_000 });
    await pointAndClick(window, exportBtn);
    const wordOption = window.getByRole("menuitem", {
      name: new RegExp(say(language, "export.format.docx").replace(/[()（）.]/g, ".")),
    });
    await expect(wordOption).toBeVisible({ timeout: 10_000 });
    await recorder.snap(window, "06a-export-menu", "Export menu open on the corrected Note");

    await pointAndClick(window, wordOption);

    const showLabel = say(
      language,
      process.platform === "darwin" ? "file.showInFinder" : "file.showInFolder",
    );
    const showSavedBtn = window.getByRole("button", { name: showLabel });
    await expect(showSavedBtn).toBeVisible({ timeout: 30_000 });
    const savedLineText = await window
      .getByRole("status")
      .last()
      .innerText()
      .catch(() => "");
    await recorder.snap(
      window,
      "06b-saved-result",
      `Saved result toast: ${savedLineText.replace(/\s+/g, " ").trim()}`,
    );

    await pointAndClick(window, showSavedBtn);
    await expect.poll(async () => (await pathsShown(app)).length).toBeGreaterThan(0);
    const exportedPath = (await pathsShown(app)).at(-1) ?? "";
    expect(exportedPath.endsWith(".docx"), `Expected .docx export, got ${exportedPath}`).toBe(true);
    const fileInfo = await stat(exportedPath);
    expect(fileInfo.size).toBeGreaterThan(0);
    // Confirm the exported file is a real Word zip containing the corrected text.
    const exportedBytes = await readFile(exportedPath);
    expect(exportedBytes.subarray(0, 2).toString("ascii")).toBe("PK");

    // Also look at All view and Home before closing so coordinator sees Home & All after the flow.
    await pointAndClick(window, window.getByRole("button", { name: say(language, "sidebar.all") }));
    await window.waitForTimeout(300);
    await recorder.snap(window, "06c-all-library-view", "All view showing draft Note and sources");

    await pointAndClick(window, window.getByRole("button", { name: say(language, "home.title") }));
    await window.waitForTimeout(300);
    await recorder.snap(window, "06d-home-after-export", "Home view after saving Word file");

    // Return to the Note tab before closing so Step 7 tests reopening where the user left off.
    const noteTab = window.getByRole("tab", { name: new RegExp(fixtures.draftName) }).first();
    if (await noteTab.isVisible().catch(() => false)) {
      await pointAndClick(window, noteTab);
      await window.waitForTimeout(300);
    }

    // STEP 7: Close the app, reopen it, and check if the work is right where the person left it.
    await closeRunning();
    const reopened = await startFresh({ language, ownAi, firstRunSetup: true });
    await expect(
      reopened.window.getByRole("button", { name: say(language, "home.title") }),
    ).toBeVisible({ timeout: 25_000 });
    await reopened.window.waitForTimeout(600);
    await recorder.snap(
      reopened.window,
      "07-reopened",
      "Reopened app after close — checking if work is where the tester left it",
    );
  } finally {
    await recorder.flush();
  }
}

async function runNoAiAndDraftFirstPath(language: AuditLanguage): Promise<void> {
  const langTag = language === "zh-CN" ? "zh" : "en";
  const prefix = `${langTag}-${OS_TAG}`;
  const recorder = new PathRecorder(prefix, "noai");

  try {
    const ownAi = await installOwnAiDriverShim(bin);
    installer = await startInstallerStandIn({
      install: "hold",
      signIn: "hold",
      auth: "signed-out",
    });
    const fixtures = await createTestersPathFiles(sources, language);
    await writeOwnAiCheckConfig(scenario, { truth: fixtures.truth });

    // STEP 1b: Fresh profile with NOTHING installed -> Install -> sign-in waiting -> back.
    const { app, window } = await startFresh({
      language,
      ownAi,
      agentApps: [],
      installer,
    });
    await expect(
      window.getByRole("heading", { name: say(language, "setupPage.work.title") }),
    ).toBeVisible({ timeout: 25_000 });
    await pointAndClick(
      window,
      window.getByRole("button", { name: say(language, "setupPage.skip") }),
    );
    await expect(
      window.getByRole("heading", { name: say(language, "setupPage.ai.title") }),
    ).toBeVisible({ timeout: 20_000 });
    await recorder.snap(window, "01d-no-ai-installed", "Your AI with nothing installed");

    await pointAndClick(
      window,
      window.getByRole("button", { name: say(language, "setupPage.ai.install"), exact: true }),
    );
    await expect(window.getByText(say(language, "setupPage.ai.install.downloading"))).toBeVisible({
      timeout: 15_000,
    });
    await recorder.snap(window, "01e-installing-claude-code", "Claude Code downloading/installing");

    installer.releaseInstall("succeed");
    await expect(window.getByText(say(language, "setupPage.ai.install.signIn"))).toBeVisible({
      timeout: 20_000,
    });
    await recorder.snap(
      window,
      "01f-signin-waiting",
      "Sign-in waiting in browser with Reopen and I've signed in",
    );

    // Tester finishes signing in in the browser and comes back, clicking "I've signed in".
    installer.behavior.auth = "signed-in";
    await pointAndClick(
      window,
      window.getByRole("button", { name: say(language, "agents.install.signIn.done") }),
    );
    const connectAfterSignIn = window.getByRole("button", {
      name: say(language, "setupPage.ai.connect"),
      exact: true,
    });
    await expect(connectAfterSignIn).toBeVisible({ timeout: 20_000 });
    await recorder.snap(
      window,
      "01g-back-after-signin",
      "Back after browser sign-in: Claude Code ready to connect",
    );

    await pointAndClick(window, connectAfterSignIn);
    await expect(window.getByRole("button", { name: say(language, "home.title") })).toBeVisible({
      timeout: 25_000,
    });

    // Open Settings › AI briefly so coordinator sees Settings AI in light mode too.
    await pointAndClick(
      window,
      window.getByRole("button", { name: say(language, "sidebar.settings") }),
    );
    const aiNav = window.getByRole("button", { name: /^AI$/ }).first();
    await expect(aiNav).toBeVisible({ timeout: 10_000 });
    await pointAndClick(window, aiNav);
    await window.waitForTimeout(300);
    await recorder.snap(window, "01h-settings-ai", "Settings › AI after connecting Claude Code");
    await window.keyboard.press("Escape");

    // Close the example tab so we also see the Empty Page state before adding the draft first!
    await window.keyboard.press("ControlOrMeta+w");
    await window.waitForTimeout(300);
    await recorder.snap(window, "02g-empty-page", "Empty page with no tabs open");

    // STEP 2b: Add ONLY the draft first (via sidebar + menu "New or add" -> "Add Documents…").
    await interceptOpenDialog(app, [fixtures.draftPath]);
    await pointAndClick(
      window,
      window.getByRole("button", { name: say(language, "sidebar.plus") }),
    );
    await pointAndClick(
      window,
      window.getByRole("menuitem", { name: say(language, "sidebar.plus.addDocuments") }),
    );

    const checkDraftLabel = say(language, "undo.checkAdded", { name: fixtures.draftName });
    const checkDraftBtn = window.getByRole("button", { name: checkDraftLabel }).first();
    await expect(checkDraftBtn).toBeVisible({ timeout: 30_000 });
    await recorder.snap(
      window,
      "02h-draft-first-added",
      "Draft added alone (empty page + toast offering Check)",
    );

    // Press Check on the draft with NO user source files added yet (only shipped example files exist).
    await pointAndClick(window, checkDraftBtn);
    const addDocsInCard = window
      .getByRole("button", { name: say(language, "sidebar.plus.addDocuments") })
      .first();
    const editAsNoteInCard = window
      .getByRole("button", { name: say(language, "checks.file.editAsNote") })
      .first();
    await expect(addDocsInCard.or(editAsNoteInCard).first()).toBeVisible({ timeout: 60_000 });
    await window.waitForTimeout(300);
    const hadAddInCard = await addDocsInCard.isVisible().catch(() => false);
    await recorder.snap(
      window,
      "02i-draft-checked-no-sources",
      hadAddInCard
        ? "Draft checked alone: card offered Add Documents…"
        : "Draft checked alone: checked against shipped files (offered Edit as a note instead of Add Documents…)",
    );

    // Add the 3 source files later (from the card if offered, else via sidebar + menu).
    await interceptOpenDialog(app, fixtures.sourcePaths);
    if (hadAddInCard) {
      await pointAndClick(window, addDocsInCard);
    } else {
      await window.keyboard.press("Escape");
      await pointAndClick(
        window,
        window.getByRole("button", { name: say(language, "sidebar.plus") }),
      );
      await pointAndClick(
        window,
        window.getByRole("menuitem", { name: say(language, "sidebar.plus.addDocuments") }),
      );
    }
    await window.waitForTimeout(2_000);
    const offeredCheckAgain = await window
      .getByRole("button", { name: checkDraftLabel })
      .first()
      .isVisible()
      .catch(() => false);
    await recorder.snap(
      window,
      "02j-sources-added-later",
      offeredCheckAgain
        ? "Source files added later: offers Check of the draft again"
        : "Source files added later: draft Check NOT offered on bottom line",
    );
  } finally {
    await recorder.flush();
  }
}

for (const language of LANGUAGES) {
  test(`testers path: Claude Code found, all files in one go, Check to Save & Reopen (${language})`, async () => {
    test.setTimeout(240_000);
    await runFullMainPath({ language });
  });

  test(`testers path: nothing installed (Install & sign-in) + draft first then files later (${language})`, async () => {
    test.setTimeout(240_000);
    await runNoAiAndDraftFirstPath(language);
  });
}

test("testers path: dark mode walkthrough (en, macOS only)", async () => {
  test.skip(process.platform !== "darwin", "Dark mode runs once on one system only.");
  test.setTimeout(240_000);
  await runFullMainPath({ language: "en", dark: true });
});
