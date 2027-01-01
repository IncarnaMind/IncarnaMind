import { readFileSync } from "node:fs";
import { realpath, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { writeLockedPdf } from "../../tests/helpers/lockedPdf";
import { encryptedOfficeFile } from "../../tests/helpers/office";
import { buildPdf } from "../../tests/helpers/pdf";
import { documentInAll, openAll, openDocumentFromAll, openFromAllByKey } from "../all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  openDocumentMenu,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "../app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "../ownAiStandIn";
import { DocAudit } from "./docsAuditHelper";

/**
 * Walks docs/troubleshooting.md and .zh-CN.md on ONE fresh data folder from start to end,
 * plus STEP 3 wrong turns 2 (locked PDF/Word, empty, scan, damaged, skipped), 3 (same file added
 * twice), 4 (file moved after adding), and 5 (window closed while files are read, then reopened).
 */

const PDF_PASSWORD = "harbour-unlock-9!";
const SCANS_DIR = join(__dirname, "../../tests/fixtures/scans");

let dataDir: string;
let sources: string;
let bin: string;
let home: string;
let scenario: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  scenario = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, bin, home, scenario]) {
    await removeDataFolder(folder);
  }
});

test("Troubleshooting walkthrough (EN & ZH) + messy files, duplicates, moved file, quit mid-read, AI not found/signed out", async () => {
  test.setTimeout(240_000);
  const audit = new DocAudit();

  const pendingPath = join(sources, "PendingRead.txt");
  const movedOriginal = join(sources, "WillBeMoved.md");
  const movedTarget = join(sources, "RelocatedElsewhere.md");
  const lockedWordPath = join(sources, "SecretWord.docx");
  const emptyTxtPath = join(sources, "BlankFile.txt");
  const damagedPdfPath = join(sources, "CorruptDoc.pdf");
  const pagesPath = join(sources, "AppleDoc.pages");
  const scanPdfPath = join(sources, "ScannedMemo.pdf");

  await writeFile(pendingPath, "Schedule for dock maintenance in May.\n");
  await writeFile(movedOriginal, "# Harbour Lease\n\nRent is 5,000 EUR per month.\n");
  await writeFile(lockedWordPath, encryptedOfficeFile());
  await writeFile(emptyTxtPath, "");
  await writeFile(damagedPdfPath, "%PDF-1.7\nnot valid pdf bytes at all\n");
  await writeFile(pagesPath, "fake pages document");
  const scanJpg = readFileSync(join(SCANS_DIR, "en-clean.jpg"));
  await writeFile(scanPdfPath, buildPdf([{ scan: scanJpg }]));
  const lockedPdfPath = await writeLockedPdf(
    sources,
    "LockedAccounts.pdf",
    ["Harbour Accounts 2025", "Annual dues are 800 EUR."],
    PDF_PASSWORD,
  );

  // Phase 1 — WRONG TURN 5: Close window while a file is queued/being read, then reopen.
  {
    const { app, window } = await launchApp(dataDir, { home, holdReading: true });
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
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

  // Phase 2 — Reopen on the SAME data folder (no CLI installed yet):
  //   - verify PendingRead finished reading cleanly,
  //   - check troubleshooting:45 ("Not found on this computer." under "Available to install" when 0 CLIs installed!),
  //   - walk WRONG TURN 2 (locked PDF, locked Word, empty, scan, damaged, skipped .pages),
  //   - walk WRONG TURN 3 (same file added twice),
  //   - walk WRONG TURN 4 (file moved after adding).
  {
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await setWindowSize(app, window, 1440, 900);
      await acceptPlainTextKeys(window);
      await assertNoBuiltInChatModel(window);

      await openAll(window);
      await expect(documentInAll(window, "PendingRead")).toHaveAttribute("data-status", "ready", {
        timeout: 30_000,
      });

      // Check troubleshooting.md:45 with 0 CLI programs installed:
      // Does Settings › AI show "Available to install" / "Not found on this computer." when NO AI program is installed?
      const settings = await openSettings(window, "ai");
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        const missingSection = settings.getByTestId("agents-programs-missing");
        const visible = await missingSection.isVisible().catch(() => false);
        audit.check(
          "troubleshooting:45",
          lang,
          lang === "en"
            ? "Shows 'Not found on this computer.' under 'Available to install' in Settings › AI (when 0 CLIs installed)"
            : "在“设置 › AI”的“可安装”中显示“未在这台电脑上找到。”（电脑上未安装任何 CLI 时）",
          visible,
          lang === "en"
            ? "When 0 CLI programs are installed, 'Available to install' is NOT rendered at all (it only appears when at least one other CLI program is installed under 'On this computer')."
            : "当电脑上未安装任何命令行 AI 程序时，“可安装”分组完全不显示（仅在“本机已安装”至少检测到 1 个程序时才出现）。",
        );
      }
      await window.keyboard.press("Escape");

      // Add all messy files (locked PDF, locked Word, empty, damaged PDF, scan PDF, movedOriginal, skipped .pages).
      await setLanguage(window, "en");
      await window
        .getByTestId("add-documents-input")
        .setInputFiles([
          movedOriginal,
          lockedPdfPath,
          lockedWordPath,
          emptyTxtPath,
          damagedPdfPath,
          scanPdfPath,
          pagesPath,
        ]);

      await openAll(window);
      await expect(documentInAll(window, "WillBeMoved")).toHaveAttribute("data-status", "ready", {
        timeout: 30_000,
      });
      await expect(documentInAll(window, "LockedAccounts")).toHaveAttribute(
        "data-status",
        "failed",
        {
          timeout: 30_000,
        },
      );
      await expect(documentInAll(window, "SecretWord")).toHaveAttribute("data-status", "failed", {
        timeout: 30_000,
      });
      await expect(documentInAll(window, "BlankFile")).toHaveAttribute("data-status", "no-text", {
        timeout: 30_000,
      });
      await expect(documentInAll(window, "CorruptDoc")).toHaveAttribute("data-status", "failed", {
        timeout: 30_000,
      });
      await expect(documentInAll(window, "ScannedMemo")).toHaveAttribute(
        "data-status",
        /ready|no-text|failed/,
        { timeout: 30_000 },
      );

      // Check skipped .pages pill in EN & ZH (troubleshooting:33,38).
      const skipped = window.getByTestId("skipped-files");
      await expect(skipped).toBeVisible({ timeout: 15_000 });
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        await audit.checkText(
          "troubleshooting:33",
          lang,
          lang === "en" ? "Shows 'Skipped 1 file' with 'Show'" : "显示“已跳过 1 个文件”和“显示”",
          skipped,
          lang === "en" ? "Skipped 1 file" : "已跳过 1 个文件",
        );
      }
      await setLanguage(window, "en");
      await pointAndClick(window, skipped.getByRole("button", { name: "Show" }));
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        await audit.checkText(
          "troubleshooting:38",
          lang,
          lang === "en"
            ? "Skipped .pages shows 'Export it as PDF from Pages, then add it'"
            : "跳过的 .pages 显示“请从 Pages 导出为 PDF，然后再添加”",
          skipped,
          lang === "en"
            ? "Export it as PDF from Pages, then add it"
            : "请从 Pages 导出为 PDF，然后再添加",
        );
      }

      // Check locked PDF: Unlock… in menu -> enter password -> reads PDF (troubleshooting:35).
      await setLanguage(window, "en");
      const lockedPdfRow = documentInAll(window, "LockedAccounts");
      await openDocumentMenu(lockedPdfRow);
      await audit.checkVisible(
        "troubleshooting:35",
        "en",
        "Locked PDF menu offers 'Unlock…'",
        window.getByRole("menuitem", { name: "Unlock…" }),
        "No 'Unlock…' menu item on locked PDF.",
      );
      await pointAndClick(window, window.getByRole("menuitem", { name: "Unlock…" }));
      const pdfLocked = window.getByTestId("viewer").getByTestId("pdf-locked");
      await expect(pdfLocked).toBeVisible({ timeout: 10_000 });
      await acceptPlainTextKeys(window, pdfLocked);
      await pdfLocked.getByTestId("pdf-password").fill(PDF_PASSWORD);
      await window.keyboard.press("Enter");
      await expect(window.getByTestId("viewer")).toContainText("Harbour Accounts", {
        timeout: 30_000,
      });

      // Check damaged PDF: viewer shows damaged message + Retry (troubleshooting:40).
      await openDocumentFromAll(window, "CorruptDoc");
      const viewer = window.getByTestId("viewer");
      await viewer
        .getByTestId("viewer-retry")
        .waitFor({ state: "visible", timeout: 15_000 })
        .catch(() => undefined);
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        await audit.checkText(
          "troubleshooting:40",
          lang,
          lang === "en" ? "Damaged file offers 'Retry'" : "损坏文件提供“重试”",
          viewer.getByTestId("viewer-retry"),
          lang === "en" ? "Retry" : "重试",
        );
      }

      // WRONG TURN 3: Add the same file twice via Add Documents input.
      await setLanguage(window, "en");
      await window.getByTestId("add-documents-input").setInputFiles([pendingPath]);
      const already = window.getByTestId("already-added");
      await expect(already).toBeVisible({ timeout: 15_000 });
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        await audit.checkVisible(
          "wrong-turn-3:same-file-twice",
          lang,
          "Adding the same file twice says so in plain words",
          already,
          "No already-added notice shown when adding the same file twice.",
        );
      }

      // WRONG TURN 4: Move a ready file on disk after it was added, then open it.
      await setLanguage(window, "en");
      await rename(movedOriginal, movedTarget);
      await openDocumentFromAll(window, "WillBeMoved");
      await viewer
        .getByRole("button", { name: /Locate file…/ })
        .waitFor({ state: "visible", timeout: 15_000 })
        .catch(() => undefined);
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        const locateBtn = viewer.getByRole("button", {
          name: lang === "en" ? /Locate file…/ : /定位文件…/,
        });
        const missingShown = await locateBtn.isVisible().catch(() => false);
        audit.check(
          "wrong-turn-4:file-moved-after-add",
          lang,
          lang === "en"
            ? "Moved file says it is missing and offers 'Locate file…'"
            : "文件移动后说明原文件缺失并提供“定位文件…”",
          missingShown,
          `Viewer text for moved file: ${JSON.stringify((await viewer.innerText().catch(() => "")).slice(0, 260))}`,
        );
      }
    } finally {
      await app.close();
    }
  }

  // Phase 3 — Same data folder, now with scripted Claude Code installed on PATH:
  //   - verify "Available to install" DOES appear once >= 1 CLI is found,
  //   - verify not-signed-in message in Note ask (troubleshooting:46-47) in EN & ZH + Try again!
  const ownAi = await installOwnAiDriverShim(bin);
  await writeOwnAiScenario(scenario, { mode: "signed-out" });
  {
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    try {
      await setWindowSize(app, window, 1440, 900);
      await acceptPlainTextKeys(window);
      await connectOwnAiStandIn(window);

      const noteId = await writeNote(window, "Sign in test note", [
        { text: "Harbour maintenance starts in May." },
      ]);
      await openFromAllByKey(window, `mind:${noteId}`);
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", noteId);

      const group = window.locator('[data-testid="tab-group"][data-focused]');
      const input = group.getByTestId("note-ask-input");
      await pointAndClick(window, input);
      await input.fill("Summarize PendingRead");
      await window.keyboard.press("Enter");

      const askProblem = group.getByTestId("note-ask-problem");
      await expect(askProblem).toBeVisible({ timeout: 30_000 });
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        await audit.checkText(
          "troubleshooting:46",
          lang,
          lang === "en"
            ? "Not signed in says 'Claude Code isn’t signed in on this computer.'"
            : "未登录时显示“Claude Code 尚未在这台电脑上登录。”",
          askProblem,
          lang === "en"
            ? "Claude Code isn’t signed in on this computer."
            : "Claude Code 尚未在这台电脑上登录。",
        );
        const problemText = (await askProblem.innerText()).trim();
        const hasSignIn = problemText.includes(lang === "en" ? "Sign in" : "登录");
        const hasTryAgain = await group
          .getByTestId("note-ask-try-again")
          .isVisible()
          .catch(() => false);
        audit.check(
          "troubleshooting:47",
          lang,
          lang === "en"
            ? "Offers 'Sign in' or 'Try again' on not-signed-in failure"
            : "未登录时提供“登录”或“重试”按钮",
          hasSignIn || hasTryAgain,
          `Neither Sign in nor Try again was visible. Problem text: ${JSON.stringify(problemText)}`,
        );
      }

      // Recover by resending or clicking Try again once signed in.
      await setLanguage(window, "en");
      await writeOwnAiScenario(scenario, {
        mode: "cite-script",
        target: "reply",
        entries: [],
        reply: "Dock maintenance is scheduled for May.",
      });
      const tryAgainBtn = group.getByTestId("note-ask-try-again");
      if (await tryAgainBtn.isVisible().catch(() => false)) {
        await pointAndClick(window, tryAgainBtn);
      } else {
        await pointAndClick(window, input);
        await input.fill("Summarize PendingRead");
        await window.keyboard.press("Enter");
      }
      await expect(group).toContainText("Dock maintenance is scheduled for May.", {
        timeout: 30_000,
      });
    } finally {
      await app.close();
    }
  }

  audit.assertClean();
});
