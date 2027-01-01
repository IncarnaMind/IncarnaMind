import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { formatDateTime } from "../src/shared/dates";
import { translate } from "../src/shared/i18n";
import { encryptedOfficeFile } from "../tests/helpers/office";
import { paragraph, wordFile } from "../tests/helpers/word";
import {
  allItem,
  documentInAll,
  expectDocumentCount,
  openAll,
  openDocumentFromAll,
  openFromAllByKey,
} from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
  writeOwnAiControl,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/**
 * First-hour wrong turns a new User meets with messy files, one AI program, and quitting
 * mid-flow — in English and Chinese: plain words where it happened, one helpful action,
 * recovery without starting over, and nothing left spinning.
 */

const LINES = Array.from(
  { length: 24 },
  (_, at) => `Berth ${at + 1} handled ${300 + at * 7} ship calls in 2025.`,
);

const TRUTH = LINES.map((text) => ({ match: text, verdict: "supported", sourceQuote: text }));

let dataDir: string;
let sources: string;
let bin: string;
let scenario: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  bin = await createDataFolder();
  scenario = await createDataFolder();
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, bin, scenario]) await removeDataFolder(folder);
});

/** Drops files from disk onto the card, as Finder or Explorer does while the sidebar is hidden. */
async function dropOnCard(window: Page, paths: string[]): Promise<void> {
  await window.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.dataset.testid = "drop-source";
    input.hidden = true;
    document.body.append(input);
  });
  await window.getByTestId("drop-source").setInputFiles(paths);
  await window.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="drop-source"]');
    const target = document.querySelector('[data-testid="card"]');
    if (!input?.files || !target) throw new Error("No files or no card to drop on.");
    const transfer = new DataTransfer();
    for (const file of Array.from(input.files)) transfer.items.add(file);
    for (const type of ["dragenter", "dragover", "drop"]) {
      target.dispatchEvent(
        new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
    }
    input.remove();
  });
}

const fileCheckParts = (window: Page) => {
  const card = window.getByTestId("file-check-card");
  return {
    button: window.getByTestId("file-check").getByTestId("note-check"),
    card,
    problem: card.getByTestId("file-check-problem"),
  };
};

const claimResults = (window: Page) =>
  window
    .getByTestId("claim-mark")
    .evaluateAll((all) => all.map((each) => each.getAttribute("data-check")));

// protects=password-protected Office files, 0-byte empty files, and mixed drops (same file twice + unsupported file) while the sidebar is hidden all explain what happened in plain English and Chinese with a working action and recovery; fails_when=raw ZIP/PDF error internals show, an empty file offers no Retry, or dropping a skipped/duplicate file while viewing a Document shows nothing on screen
test("messy first-hour files: locked Word, empty files, and mixed drops while viewing a Document, in English and Chinese", async () => {
  test.setTimeout(120_000);
  const factsPath = join(sources, "Facts.md");
  const lockedPath = join(sources, "Locked.docx");
  const emptyTxtPath = join(sources, "EmptyNote.txt");
  const emptyPdfPath = join(sources, "EmptyScan.pdf");
  const emptyDocxPath = join(sources, "EmptyWord.docx");
  const pagesPath = join(sources, "Report.pages");
  const extraPath = join(sources, "Extra.txt");

  await writeFile(factsPath, "# Harbour facts\n\nMorning ferry leaves at 07:40.\n");
  await writeFile(lockedPath, encryptedOfficeFile());
  await writeFile(emptyTxtPath, "");
  await writeFile(emptyPdfPath, "");
  await writeFile(emptyDocxPath, "");
  await writeFile(pagesPath, "a Pages file");
  await writeFile(extraPath, "Afternoon ferry leaves at 15:20.\n");

  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1280, 840);
    await dismissChatSetup(window);

    await window
      .getByTestId("add-documents-input")
      .setInputFiles([factsPath, lockedPath, emptyTxtPath, emptyPdfPath, emptyDocxPath]);
    await openAll(window);

    const factsRow = documentInAll(window, "Facts");
    const lockedRow = documentInAll(window, "Locked");
    const emptyTxtRow = documentInAll(window, "EmptyNote");
    const emptyPdfRow = documentInAll(window, "EmptyScan");
    const emptyDocxRow = documentInAll(window, "EmptyWord");

    await expect(factsRow).toHaveAttribute("data-status", "ready", { timeout: 30_000 });
    await expect(lockedRow).toHaveAttribute("data-status", "failed", { timeout: 30_000 });
    await expect(emptyTxtRow).toHaveAttribute("data-status", "no-text", { timeout: 30_000 });
    await expect(emptyPdfRow).toHaveAttribute("data-status", "failed", { timeout: 30_000 });
    await expect(emptyDocxRow).toHaveAttribute("data-status", "failed", { timeout: 30_000 });

    // Plain localized statuses with no raw ZIP or pdf.js English internals in All.
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      await expect(lockedRow.getByTestId("document-status").locator(".sr-only")).toHaveText(
        translate(language, "documents.status.failed", {
          reason: translate(language, "documents.failure.passwordProtected"),
        }),
      );
      expect(await lockedRow.getByTestId("document-status").getAttribute("title")).not.toMatch(
        /encrypted with a password|EncryptedPackage/i,
      );
      for (const emptyRow of [emptyPdfRow, emptyDocxRow]) {
        const expected = translate(language, "documents.status.failed", {
          reason: translate(language, "documents.failure.empty"),
        });
        const status = emptyRow.getByTestId("document-status");
        await expect(status.locator(".sr-only")).toHaveText(expected);
        await expect(status).toHaveAttribute("title", expected);
      }
    }

    // Password-protected Word file: plain wording, Open + Retry, recovers once unlocked copy is saved.
    const viewer = window.getByTestId("viewer");
    await lockedRow.getByTestId("all-open").click();
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      await expect(viewer.getByRole("alert")).toContainText(
        translate(language, "library.fix.password"),
      );
      await expect(viewer.getByTestId("viewer-fix-open")).toHaveText(
        translate(language, "library.fix.open"),
      );
      await expect(viewer.getByTestId("viewer-retry")).toHaveText(
        translate(language, "library.fix.retry"),
      );
    }
    await writeFile(lockedPath, wordFile({ body: paragraph("Unlocked contract terms.") }));
    await pointAndClick(window, viewer.getByTestId("viewer-retry"));
    await expect(viewer).toContainText("Unlocked contract terms.", { timeout: 30_000 });

    // Empty 0-byte Word file: says it is empty with Retry, recovers once filled.
    await openDocumentFromAll(window, "EmptyWord");
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      await expect(viewer.getByRole("alert")).toContainText(
        translate(language, "library.fix.empty"),
      );
      await expect(viewer.getByTestId("viewer-retry")).toHaveText(
        translate(language, "library.fix.retry"),
      );
    }
    await writeFile(emptyDocxPath, wordFile({ body: paragraph("Filled Word draft.") }));
    await pointAndClick(window, viewer.getByTestId("viewer-retry"));
    await expect(viewer).toContainText("Filled Word draft.", { timeout: 30_000 });

    // Empty 0-byte text file: says it is empty with Retry, recovers once filled.
    await openDocumentFromAll(window, "EmptyNote");
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      await expect(viewer).toContainText(translate(language, "viewer.textEmpty"));
      await expect(viewer.getByTestId("viewer-retry")).toHaveText(
        translate(language, "library.fix.retry"),
      );
    }
    await writeFile(emptyTxtPath, "Harbour log entry one.\n");
    await pointAndClick(window, viewer.getByTestId("viewer-retry"));
    await expect(viewer).toContainText("Harbour log entry one.", { timeout: 30_000 });

    // With the sidebar hidden (collapsed while viewing a Document), drop a mixed batch:
    // the same file twice + an unsupported .pages file + one new file.
    await openDocumentFromAll(window, "Facts");
    const hiddenSidebar = window.locator('[data-testid="sidebar-panel"][data-hidden="true"]');
    if ((await hiddenSidebar.count()) === 0) {
      await pointAndClick(window, window.getByTestId("sidebar-toggle"));
    }
    await expect(hiddenSidebar).toHaveCount(1);
    await dropOnCard(window, [factsPath, pagesPath, extraPath]);

    const pillPlace = window.getByTestId("undo-pill-place");
    const skipped = pillPlace.getByTestId("skipped-files");
    const already = pillPlace.getByTestId("already-added");
    await expect(skipped).toBeVisible({ timeout: 15_000 });
    await expect(already).toBeVisible({ timeout: 15_000 });

    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      await expect(skipped).toContainText(translate(language, "skipped.count.one"));
      await expect(already).toContainText(translate(language, "status.alreadyAdded.one"));
    }

    // Show skipped details directly from the hidden-sidebar pill, in both languages, then dismiss both.
    await pointAndClick(window, skipped.getByTestId("skipped-files-show"));
    const row = skipped.getByTestId("skipped-file");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Report.pages");
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      await expect(row).toContainText(
        language === "en"
          ? "Export it as PDF from Pages, then add it"
          : "请从 Pages 导出为 PDF，然后再添加",
      );
      await expect(row.getByTestId("skipped-show")).toBeVisible();
    }

    await pointAndClick(
      window,
      skipped.getByRole("button", { name: translate("en", "error.dismiss") }),
    );
    await expect(skipped).toHaveCount(0);
    await pointAndClick(
      window,
      already.getByRole("button", { name: translate("en", "error.dismiss") }),
    );
    await expect(already).toHaveCount(0);
    // Facts was not duplicated; Extra was added (5 original + 1 Extra = 6).
    await expectDocumentCount(window, 6);
  } finally {
    await app.close();
  }
});

// protects=with only one AI program installed (Claude Code), too-old, offline-from-start, and plan-limit failures during a file check and a Note ask explain what happened in plain English and Chinese without offering a nonexistent second AI, and recover on Try again; fails_when=a raw error leaks, a nonexistent second AI is offered, or Try again fails to finish
test("one AI program hitting version too old, offline from start, and plan limit in file check and Note ask, in English and Chinese", async () => {
  test.setTimeout(150_000);
  const berthsPath = join(sources, "Berths.md");
  const draftPath = join(sources, "Draft.docx");
  await writeFile(berthsPath, `# Berths\n\n${LINES.join("\n\n")}\n`);
  await writeFile(draftPath, wordFile({ body: LINES.map((text) => paragraph(text)).join("") }));

  const ownAi = await installOwnAiDriverShim(bin);
  const { app, window } = await launchApp(dataDir, {
    ownAi,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await connectOwnAiStandIn(window);
    await assertNoBuiltInChatModel(window);
    await addDocuments(window, [berthsPath, draftPath]);

    // 1. Version too old during a Word file check.
    await writeOwnAiControl(scenario, { version: "2.0.1" });
    await openDocumentFromAll(window, "Draft");
    const { button, card, problem } = fileCheckParts(window);
    await pointAndClick(window, button);
    await expect(problem).toBeVisible({ timeout: 30_000 });
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      await expect(problem).toContainText("2.0.1");
      await expect(card.getByTestId("file-check-with")).toHaveCount(0);
      await expect(card.getByTestId("file-check-try-again")).toHaveText(
        translate(language, "checks.tryAgain"),
      );
    }
    await writeOwnAiControl(scenario, null);

    // 2. Offline from the start (0 sentences checked) on a file check.
    await writeOwnAiCheckConfig(scenario, {
      truth: TRUTH,
      unreachableAfter: {
        parts: 0,
        status: null,
        says: "API Error: Can't reach <!DOCTYPE html><title>Offline</title>",
      },
    });
    await pointAndClick(window, card.getByTestId("file-check-try-again"));
    await expect(problem).toContainText(
      translate("en", "agents.ownCheck.problem.offline", { agent: "Claude Code" }),
      { timeout: 30_000 },
    );
    await expect(card).not.toContainText(/API Error|DOCTYPE/);
    await setLanguage(window, "zh-CN");
    await expect(problem).toContainText(
      translate("zh-CN", "agents.ownCheck.problem.offline", { agent: "Claude Code" }),
    );
    await expect(card.getByTestId("file-check-try-again")).toHaveText(
      translate("zh-CN", "checks.tryAgain"),
    );

    // 3. Plan limit with ONLY ONE AI installed: keeps marks, shows reset time, no second-AI button,
    //    and Try again finishes the remaining sentences once the limit clears.
    const resetsAt = new Date(Date.now() + 3 * 86_400_000).toISOString();
    await writeOwnAiCheckConfig(scenario, { truth: TRUTH, limitAfter: 1, resetsAt });
    await pointAndClick(window, card.getByTestId("file-check-try-again"));
    await expect(card).toContainText(translate("zh-CN", "checks.head.partly"), { timeout: 60_000 });
    for (const language of ["zh-CN", "en"] as const) {
      await setLanguage(window, language);
      const expected = [true, false].map((twelveHour) =>
        translate(language, "agents.ownCheck.marksStay", {
          why: translate(language, "agents.ownCheck.resetsOn", {
            why: translate(language, "agents.ownCheck.problem.plan-limit.plan", { plan: "Claude" }),
            time: formatDateTime(resetsAt, language, { twelveHour }),
          }),
        }),
      );
      await expect
        .poll(async () => {
          const shown = await problem.innerText();
          return expected.some((each) => shown.includes(each));
        })
        .toBe(true);
      await expect(card).toContainText(translate(language, "checks.head.partly"));
      await expect(card.getByTestId("file-check-with")).toHaveCount(0);
      await expect(card.getByTestId("file-check-try-again")).toHaveText(
        translate(language, "checks.tryAgain"),
      );
    }
    const kept = await claimResults(window);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(LINES.length);

    await writeOwnAiCheckConfig(scenario, { truth: TRUTH });
    await pointAndClick(window, card.getByTestId("file-check-try-again"));
    await expect
      .poll(async () => (await claimResults(window)).length, { timeout: 60_000 })
      .toBe(LINES.length);
    await expect(problem).toBeHidden();

    // 4. Plan limit in a Note ask in Chinese and English, with Try again recovery.
    const mindId = await writeNote(window, "港务笔记", [{ text: LINES[0] as string }]);
    await openFromAllByKey(window, `mind:${mindId}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const askProblem = group.getByTestId("note-ask-problem");
    const askTryAgain = group.getByTestId("note-ask-try-again");

    await setLanguage(window, "zh-CN");
    await writeOwnAiScenario(scenario, { mode: "limit" });
    await pointAndClick(window, input);
    await input.fill("总结这份泊位记录");
    await window.keyboard.press("Enter");
    await expect(askProblem).toContainText(
      translate("zh-CN", "noteAsk.problem.plan-limit", { agent: "Claude Code" }),
      { timeout: 30_000 },
    );
    await expect(askTryAgain).toHaveText(translate("zh-CN", "checks.tryAgain"));
    await setLanguage(window, "en");
    await expect(askProblem).toContainText(
      translate("en", "noteAsk.problem.plan-limit", { agent: "Claude Code" }),
    );
    await expect(askTryAgain).toHaveText(translate("en", "checks.tryAgain"));

    await writeOwnAiScenario(scenario, {
      mode: "cite-script",
      entries: [],
      reply: "Berth 1 handled 300 ship calls in 2025.",
    });
    await pointAndClick(window, askTryAgain);
    await expect(askProblem).toHaveCount(0, { timeout: 30_000 });
  } finally {
    await app.close();
  }
});

// protects=quitting while files are still being read, while a file check is running, and while a Note check is running (with unsent Chinese input) never leaves spinners stuck: files finish reading automatically, partial check marks stay with Check the rest, no Note mark stays checking, and unsent Chinese input stays; fails_when=a document stays queued/extracting, a check spins forever after relaunch, or unsent Chinese text is lost
test("quitting mid-file-read, mid-file-check, and mid-Note-check recovers cleanly on reopen, in English and Chinese", async () => {
  test.setTimeout(150_000);
  const berthsPath = join(sources, "Berths.md");
  const draftPath = join(sources, "Draft.docx");
  const pendingPath = join(sources, "Pending.txt");
  await writeFile(berthsPath, `# Berths\n\n${LINES.join("\n\n")}\n`);
  await writeFile(draftPath, wordFile({ body: LINES.map((text) => paragraph(text)).join("") }));
  await writeFile(pendingPath, "Pending harbour schedule for April.\n");

  const ownAi = await installOwnAiDriverShim(bin);
  const holdFile = join(scenario, "hold");

  // Phase 1: Quit while a newly added Document is still being read (holdReading).
  {
    const { app, window } = await launchApp(dataDir, {
      ownAi,
      holdReading: true,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    try {
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await window.getByTestId("add-documents-input").setInputFiles([pendingPath]);
      await expect
        .poll(async () =>
          window.evaluate(async () => {
            const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            return (await core.listDocuments()).map((each) => each.status);
          }),
        )
        .toEqual(["queued"]);
    } finally {
      await app.close();
    }
  }

  // Phase 2: Reopen without holdReading -> Pending finishes reading automatically;
  // then start a file check and a Note check, leave unsent Chinese words in the Note ask box,
  // and quit while both checks are running.
  let noteId = "";
  const unsentZh = "整理四月泊位吞吐量摘要";
  {
    const { app, window } = await launchApp(dataDir, {
      ownAi,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    try {
      await setWindowSize(app, window, 1440, 900);
      await connectOwnAiStandIn(window);
      await openAll(window);
      await expect(documentInAll(window, "Pending")).toHaveAttribute("data-status", "ready", {
        timeout: 30_000,
      });

      await addDocuments(window, [berthsPath, draftPath]);
      // Land batch 0 of Draft's check, then hold batch 1 on holdFile so we quit mid-check with marks kept.
      await writeFile(holdFile, "");
      await writeOwnAiCheckConfig(scenario, { truth: TRUTH, holdFile, holdAfter: 1 });
      await openDocumentFromAll(window, "Draft");
      const { button } = fileCheckParts(window);
      await pointAndClick(window, button);
      await expect(button).toHaveAttribute("data-state", "checking", { timeout: 20_000 });
      await expect
        .poll(async () => (await claimResults(window)).length, { timeout: 30_000 })
        .toBeGreaterThan(0);
      await expect(button).toHaveAttribute("data-state", "checking");
      // Now hold round 0 as well so the Note's 2-sentence check also stays running on quit.
      await writeOwnAiCheckConfig(scenario, { truth: TRUTH, holdFile });

      // Also start a Note check that stays held mid-run, and type unsent Chinese text into its box.
      noteId = await writeNote(
        window,
        "港口记录",
        LINES.slice(0, 2).map((text) => ({ text })),
      );
      await openFromAllByKey(window, `mind:${noteId}`);
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", noteId);
      await setLanguage(window, "zh-CN");
      const group = window.locator('[data-testid="tab-group"][data-focused]');
      const input = group.getByTestId("note-ask-input");
      await pointAndClick(window, input);
      await input.fill(unsentZh);
      await expect(input).toHaveValue(unsentZh);
      await pointAndClick(window, noteCheck(window));
      await expect(noteCheck(window)).toHaveAttribute("data-state", "checking", {
        timeout: 20_000,
      });
      // Give the unsent draft a moment to persist before closing cleanly.
      await window.waitForTimeout(800);
    } finally {
      await app.close();
    }
  }

  // Phase 3: Remove hold, reopen, and confirm nothing spins and everything continues cleanly.
  await rm(holdFile, { force: true });
  await writeOwnAiCheckConfig(scenario, { truth: TRUTH });
  {
    const { app, window } = await launchApp(dataDir, {
      ownAi,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    try {
      await setWindowSize(app, window, 1440, 900);
      // Note was in front when closed: no checking marks stuck, button not checking, unsent Chinese kept.
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", noteId, { timeout: 20_000 });
      const group = window.locator('[data-testid="tab-group"][data-focused]');
      await expect(noteCheck(window)).not.toHaveAttribute("data-state", "checking");
      await expect(
        frontMind(window).locator('[data-testid="claim-mark"][data-check="checking"]'),
      ).toHaveCount(0);
      await expect(group.getByTestId("note-ask-input")).toHaveValue(unsentZh);

      // Draft kept its earlier marks, reads Partly checked in both languages, and Check the rest finishes it.
      await openAll(window);
      await expect(allItem(window, "Draft").getByTestId("all-check")).toHaveText(
        translate("zh-CN", "checks.head.partly"),
      );
      await openDocumentFromAll(window, "Draft");
      const { button, card } = fileCheckParts(window);
      await expect(button).not.toHaveAttribute("data-state", "checking");
      await expect
        .poll(async () => (await claimResults(window)).length, { timeout: 15_000 })
        .toBeGreaterThan(0);
      const kept = await claimResults(window);
      expect(kept.length).toBeLessThan(LINES.length);

      await pointAndClick(window, button);
      const rest = card.getByTestId("file-check-again");
      for (const language of ["zh-CN", "en"] as const) {
        await setLanguage(window, language);
        await expect(button).toContainText(translate(language, "checks.head.partly"));
        await expect(rest).toHaveText(translate(language, "steps.check.checkTheRest"));
      }
      await pointAndClick(window, rest);
      await expect
        .poll(async () => (await claimResults(window)).length, { timeout: 60_000 })
        .toBe(LINES.length);
      await expect(button).not.toContainText(translate("en", "checks.head.partly"));
    } finally {
      await app.close();
    }
  }
});
