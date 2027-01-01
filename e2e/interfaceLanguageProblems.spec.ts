import { mkdir, truncate, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { EmbeddingModelStatus } from "../src/core/api";
import { lockedPdf } from "../tests/helpers/lockedPdf";
import { encryptedOfficeFile, xlsxOf } from "../tests/helpers/office";
import { paragraph, wordFile } from "../tests/helpers/word";
import { documentInAll, openAll, openDocumentFromAll, openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  closeSettings,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  emit,
  frontMind,
  launchApp,
  linkFolderFromSidebar,
  noteCheck,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";
import { scanInterfaceLanguages } from "./interfaceLanguageDetector";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
  writeOwnAiControl,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/**
 * Screens the random walk seldom reaches: puts the app in zh-CN, triggers each problem a User can
 * meet (reader failures, Linked folder issues, model download errors, meeting/mic/template errors,
 * export/share dialogs, update area, and AI failures), and runs the shared interface-language
 * detector on every state.
 */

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

async function expectNoLanguageLeak(window: Page, screen: string): Promise<void> {
  const faults = await scanInterfaceLanguages(window);
  expect(faults, `Language leaks on ${screen}`).toEqual([]);
}

// protects=no English UI text or raw technical parser/core error leaks into the Chinese interface across reader failures, Linked folder problems, model download errors, meeting/template problems, export/share dialogs, and AI failure cards; fails_when=any visible label, tooltip, aria-label, placeholder or alt contains leaked English or raw error text
test("zh-CN problem screens have no leftover English or technical error text", async () => {
  test.setTimeout(150_000);

  // Build every kind of bad file a new User can drop in.
  const factsPath = join(sources, "Facts.md");
  const damagedPdf = join(sources, "DamagedPdf.pdf");
  const damagedDocx = join(sources, "DamagedWord.docx");
  const lockedPdfPath = join(sources, "LockedPdf.pdf");
  const lockedDocx = join(sources, "LockedWord.docx");
  const hugeDocx = join(sources, "HugeWord.docx");
  const hugeTxt = join(sources, "HugeText.txt");
  const emptyTxt = join(sources, "EmptyText.txt");
  const emptyDocx = join(sources, "EmptyWord.docx");
  const hiddenSheet = join(sources, "HiddenSheet.xlsx");
  const missingFile = join(sources, "Moved.txt");
  const pagesFile = join(sources, "Unknown.pages");
  const oldDoc = join(sources, "Legacy.doc");
  const mailFile = join(sources, "Note.eml");
  const draftPath = join(sources, "Draft.docx");
  const emptyFolder = join(sources, "EmptyFolder");
  const unreadableFolder = join(sources, "OnlyUnreadable");

  const lines = Array.from(
    { length: 24 },
    (_, at) => `Berth ${at + 1} handled ${300 + at * 7} ship calls in 2025.`,
  );
  const truth = lines.map((text) => ({ match: text, verdict: "supported", sourceQuote: text }));

  await writeFile(factsPath, `# Berths\n\n${lines.join("\n\n")}\n`);
  await writeFile(damagedPdf, "%PDF-1.4\nnot a valid pdf body");
  await writeFile(damagedDocx, "not a zip archive");
  await writeFile(lockedPdfPath, lockedPdf(["Protected page line."], "secret"));
  await writeFile(lockedDocx, encryptedOfficeFile());
  await writeFile(hugeDocx, "");
  await truncate(hugeDocx, 500 * 1024 * 1024 + 1);
  await writeFile(hugeTxt, "Line one.\n");
  await truncate(hugeTxt, 150 * 1024 * 1024 + 1);
  await writeFile(emptyTxt, "");
  await writeFile(emptyDocx, "");
  await writeFile(
    hiddenSheet,
    xlsxOf([
      {
        name: "Public",
        rows: [
          ["Item", "Value"],
          ["Berth 1", "300"],
        ],
      },
      { name: "Hidden", rows: [["Secret", "999"]], state: "hidden" },
    ]),
  );
  await writeFile(missingFile, "This file will move away.\n");
  await writeFile(pagesFile, "pages");
  await writeFile(oldDoc, "old doc");
  await writeFile(mailFile, "Subject: Harbour mail\n\nBody.");
  await writeFile(draftPath, wordFile({ body: lines.map((text) => paragraph(text)).join("") }));
  await mkdir(emptyFolder, { recursive: true });
  await mkdir(unreadableFolder, { recursive: true });
  await writeFile(join(unreadableFolder, "Only.pages"), "pages");

  const ownAi = await installOwnAiDriverShim(bin);
  const { app, window } = await launchApp(dataDir, {
    ownAi,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1280, 840);
    await setLanguage(window, "zh-CN");
    await assertNoBuiltInChatModel(window);

    // 1. Reader failures + skipped files + missing file.
    await window
      .getByTestId("add-documents-input")
      .setInputFiles([
        factsPath,
        damagedPdf,
        damagedDocx,
        lockedPdfPath,
        lockedDocx,
        hugeDocx,
        hugeTxt,
        emptyTxt,
        emptyDocx,
        hiddenSheet,
        missingFile,
        draftPath,
        pagesFile,
        oldDoc,
        mailFile,
      ]);

    // Expand skipped files list and scan.
    const skipped = window.getByTestId("skipped-files");
    await expect(skipped).toBeVisible({ timeout: 20_000 });
    await pointAndClick(window, skipped.getByTestId("skipped-files-show"));
    await expectNoLanguageLeak(window, "skipped-files expanded");
    await pointAndClick(window, skipped.getByRole("button", { name: "关闭" }));

    // Wait for every added Document to settle in All.
    await openAll(window);
    const settled = [
      ["Facts", "ready"],
      ["DamagedPdf", "failed"],
      ["DamagedWord", "failed"],
      ["LockedPdf", "failed"],
      ["LockedWord", "failed"],
      ["HugeWord", "failed"],
      ["HugeText", "failed"],
      ["EmptyText", "no-text"],
      ["EmptyWord", "failed"],
      ["HiddenSheet", "ready"],
      ["Moved", "ready"],
      ["Draft", "ready"],
    ] as const;
    for (const [name, status] of settled) {
      await expect(documentInAll(window, name)).toHaveAttribute("data-status", status, {
        timeout: 45_000,
      });
    }
    await expectNoLanguageLeak(window, "All page with every reader failure");

    // Open each failed/problem Document in viewer (and unlock wrong-password prompt on Locked PDF).
    for (const name of [
      "DamagedPdf",
      "DamagedWord",
      "LockedWord",
      "HugeWord",
      "HugeText",
      "EmptyText",
      "EmptyWord",
      "HiddenSheet",
    ]) {
      await openDocumentFromAll(window, name);
      await expectNoLanguageLeak(window, `viewer:${name}`);
    }

    // Locked PDF: enter wrong password and scan the password error.
    await openDocumentFromAll(window, "LockedPdf");
    const lockedPanel = window.getByTestId("viewer").getByTestId("pdf-locked");
    await expect(lockedPanel).toBeVisible({ timeout: 15_000 });
    await lockedPanel.locator('input[type="password"]').fill("wrong-password");
    await lockedPanel.locator('input[type="password"]').press("Enter");
    await expect(lockedPanel).toContainText("密码", { timeout: 15_000 });
    await expectNoLanguageLeak(window, "viewer:Locked.pdf wrong password");

    // Missing file on disk: unlink Moved.txt and open it.
    await unlink(missingFile);
    await openDocumentFromAll(window, "Moved");
    await expect(window.getByTestId("viewer")).toBeVisible();
    await expectNoLanguageLeak(window, "viewer:missing file");

    // 2. Linked folder problems (empty folder + unreadable-only folder).
    await linkFolderFromSidebar(app, window, emptyFolder);
    await expectNoLanguageLeak(window, "linked empty folder");
    await linkFolderFromSidebar(app, window, unreadableFolder);
    await expectNoLanguageLeak(window, "linked unreadable-only folder");

    // 3. Search / rerank / text-recognition model download errors + Settings › AI + Meetings + General.
    const core = await coreOf(window);
    const model = await core.evaluate((bridge) => bridge.getEmbeddingModel());
    const rerank = await core.evaluate((bridge) => bridge.getRerankSettings());
    const failedModel: EmbeddingModelStatus = {
      ...model,
      state: "failed",
      error: { kind: "network", message: "The connection was lost." },
    };
    await emit(app, "embeddingModel.status", failedModel);
    await emit(app, "textRecognitionModel.status", failedModel);
    await emit(app, "rerank.changed", {
      ...rerank,
      enabled: true,
      kind: "built-in",
      model: { ...rerank.model, state: "failed", error: failedModel.error },
    });
    await expect(window.getByTestId("embedding-model-failed")).toBeVisible({ timeout: 15_000 });
    await expectNoLanguageLeak(window, "sidebar model download failures");

    const settings = await openSettings(window, "ai");
    await expect(settings).toBeVisible();
    await expectNoLanguageLeak(window, "Settings › AI with failed model");
    await closeSettings(window);

    // Settings › Meetings (template section) and Settings › General (updates area).
    const meetingsSettings = await openSettings(window, "meetings");
    await expect(meetingsSettings).toBeVisible();
    await expectNoLanguageLeak(window, "Settings › Meetings");
    await closeSettings(window);

    const generalSettings = await openSettings(window, "general");
    await expect(generalSettings).toBeVisible();
    await expectNoLanguageLeak(window, "Settings › General");
    await closeSettings(window);

    // 4. Note with no AI connected, plus Export menu & Share dialog in zh-CN.
    const mindId = await writeNote(window, "港务核对笔记", [{ text: lines[0] as string }]);
    await openFromAllByKey(window, `mind:${mindId}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
    await pointAndClick(window, noteCheck(window));
    await expectNoLanguageLeak(window, "Note check with no AI connected");
    await window.keyboard.press("Escape");

    // Export menu + More submenu + Share dialog.
    const exportBtn = window.locator('[data-testid="export-mind"]:visible');
    if ((await exportBtn.count()) > 0) {
      await pointAndClick(window, exportBtn.first());
      await expect(window.getByTestId("export-menu")).toBeVisible();
      await expectNoLanguageLeak(window, "Export menu");
      await pointAndClick(window, window.getByTestId("export-more"));
      await expect(window.getByTestId("export-more-menu")).toBeVisible();
      await expectNoLanguageLeak(window, "Export › More menu");
      await pointAndClick(window, window.getByTestId("export-share-web-page"));
      const shareDialog = window.getByTestId("share-dialog");
      await expect(shareDialog).toBeVisible();
      await expectNoLanguageLeak(window, "Share dialog");
      await pointAndClick(window, shareDialog.getByTestId("share-close"));
      await expect(shareDialog).toBeHidden();
    }

    // 5. Connect 1 AI program and exercise signed-out, too-old, offline, plan-limit, and stopped.
    await connectOwnAiStandIn(window);

    // File check: signed out -> too old -> offline -> plan limit.
    await openDocumentFromAll(window, "Draft");
    const fileBtn = window.getByTestId("file-check").getByTestId("note-check");
    const fileCard = window.getByTestId("file-check-card");
    const fileProblem = fileCard.getByTestId("file-check-problem");

    await writeOwnAiControl(scenario, { signedOut: true });
    await pointAndClick(window, fileBtn);
    await expect(fileProblem).toBeVisible({ timeout: 30_000 });
    await expectNoLanguageLeak(window, "file check: signed-out");

    await writeOwnAiControl(scenario, { version: "2.0.1" });
    await pointAndClick(window, fileCard.getByTestId("file-check-try-again"));
    await expect(fileProblem).toContainText("2.0.1", { timeout: 30_000 });
    await expectNoLanguageLeak(window, "file check: too-old");
    await writeOwnAiControl(scenario, null);

    await writeOwnAiCheckConfig(scenario, {
      truth,
      unreachableAfter: {
        parts: 0,
        status: null,
        says: "API Error: Can't reach <!DOCTYPE html><title>Offline</title>",
      },
    });
    await pointAndClick(window, fileCard.getByTestId("file-check-try-again"));
    await expect(fileProblem).toContainText("网络", { timeout: 30_000 });
    await expectNoLanguageLeak(window, "file check: offline");

    await writeOwnAiCheckConfig(scenario, {
      truth,
      limitAfter: 1,
      resetsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    });
    await pointAndClick(window, fileCard.getByTestId("file-check-try-again"));
    await expect(fileCard).toContainText("部分已核对", { timeout: 60_000 });
    await expectNoLanguageLeak(window, "file check: plan-limit");
    await window.keyboard.press("Escape");

    // Note ask: limit & service error (stopped before finished).
    await openFromAllByKey(window, `mind:${mindId}`);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const askProblem = group.getByTestId("note-ask-problem");

    await writeOwnAiScenario(scenario, { mode: "limit" });
    await pointAndClick(window, input);
    await input.fill("总结这份泊位记录");
    await window.keyboard.press("Enter");
    await expect(askProblem).toContainText("用量上限", { timeout: 30_000 });
    await expectNoLanguageLeak(window, "note ask: plan-limit");

    await writeOwnAiScenario(scenario, { mode: "service-error" });
    await pointAndClick(window, group.getByTestId("note-ask-try-again"));
    await expect(askProblem).toContainText("未完成就停止了", { timeout: 30_000 });
    await expectNoLanguageLeak(window, "note ask: service-error");
  } finally {
    await app.close();
  }
});
