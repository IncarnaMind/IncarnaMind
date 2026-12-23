import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import { listParts, meetingFolder } from "../../src/core/meetings/audioFiles";
import { checkWellFormed, part, textOf, unzip } from "../../tests/helpers/docx";
import { openAll, openDocumentFromAll } from "../all";
import {
  acceptPlainTextKeys,
  checkCard,
  exportFromMenu,
  frontMind,
  frontMindName,
  motionSettled,
  newMind,
  noteCheck,
  openMeetingSheet,
  openPageMenu,
  paletteFound,
  pointAndClick,
  recordMeeting,
  setWindowSize,
  showSettingsPage,
  slideSelect,
  stopMeeting,
  transcriptSaved,
  useOutputLocation,
} from "../app";
import {
  copyModelsIn,
  copyModelsOut,
  launchPackaged,
  packagedExecutable,
  packagedLogLines,
} from "./app";
import { createJourneyCorpus, type JourneyCorpus, type JourneyLanguage } from "./firstHourFixtures";

test.use({ trace: "off" });
test.setTimeout(15 * 60_000);

const ROOT = resolve(__dirname, "../..");
const WORK_TEMP_ROOT = join(ROOT, "test-results", "first-hour-tmp");
const STILLS_ROOT = process.env.INCARNAMIND_FIRST_HOUR_OUT
  ? resolve(process.env.INCARNAMIND_FIRST_HOUR_OUT)
  : "";
const MATRIX_ALL = process.env.INCARNAMIND_FIRST_HOUR_MATRIX === "all";
const MEETING_DURATION_MS = 120_000;

interface StepRecord {
  step: number;
  name: string;
  presses: number;
  seconds: number;
  notes?: string;
}

interface JourneyMetrics {
  language: JourneyLanguage;
  width: number;
  height: number;
  totalSeconds: number;
  steps: StepRecord[];
}

const COPY = {
  en: {
    noteTitle: "Harbour Operations Review",
    draftLines: [
      "Draft notes on morning ferry operations and weekday ramp congestion.",
      "Initial review of south berth capital budget and audit figures.",
    ],
    askQuestion: "How many passengers did the 07:40 crossing carry and why was it late?",
    summaryPrompt:
      "Write a two-page summary of the operations manual, audit report, and budget into this note.",
    replyContains: "412",
    summaryContains: "Operational Bottleneck Analysis",
    reasonContains: "£3.1 million",
    expectedCommentSnippet: "Ardmore Point",
    expectedDocxCommentLabel: "1 check comment",
    expectedMeetingText: "Meeting Summary",
    meetingPolishPrompt: "Add a one-line closing about Friday follow-up dates.",
    expectedPolishText: "Action owners will confirm follow-up dates by Friday afternoon.",
    settingsButton: "Settings",
  },
  "zh-CN": {
    noteTitle: "海港运营复盘",
    draftLines: [
      "关于早班渡轮运行与工作日坡道拥堵情况的初稿记录。",
      "南泊位资本预算与审计报告口径核对的初步整理。",
    ],
    askQuestion: "07:40 早班渡轮日均载客多少人，为什么经常延误？",
    summaryPrompt: "请根据运营手册、审计报告和预算表，在这篇笔记里写一份两页汇总报告。",
    replyContains: "412",
    summaryContains: "运营瓶颈分析",
    reasonContains: "310万英镑",
    expectedCommentSnippet: "阿德莫尔角",
    expectedDocxCommentLabel: "1 条核对批注",
    expectedMeetingText: "会议纪要",
    meetingPolishPrompt: "请补一句关于周五前确认跟进日期的结语。",
    expectedPolishText: "各项行动负责人将在周五下午前确认跟进日期。",
    settingsButton: "设置",
  },
} as const;

const activeFolders: string[] = [];
let activeDataDir: string | null = null;
let activeApp: ElectronApplication | undefined;

test.afterEach(async () => {
  const info = test.info();
  if (activeApp) {
    await activeApp.close().catch(() => undefined);
    activeApp = undefined;
  }
  if (activeDataDir && info.status !== info.expectedStatus) {
    const log = (await packagedLogLines(activeDataDir, /./)).join("\n");
    await mkdir(info.outputDir, { recursive: true });
    const logPath = info.outputPath("packaged-app.log");
    await writeFile(logPath, log);
    await info.attach("packaged-app-log", { path: logPath, contentType: "text/plain" });
  }
  for (const folder of activeFolders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
  activeDataDir = null;
});

async function makeWorkspaceDir(prefix: string): Promise<string> {
  await mkdir(WORK_TEMP_ROOT, { recursive: true });
  const dir = await mkdtemp(join(WORK_TEMP_ROOT, prefix));
  activeFolders.push(dir);
  return dir;
}

async function installStandInClaude(
  home: string,
  bin: string,
  modeFile: string,
  language: JourneyLanguage,
): Promise<Record<string, string>> {
  const script = join(__dirname, "firstHourClaude.mjs");
  if (process.platform === "win32") {
    await writeFile(
      join(bin, "claude.cmd"),
      `@set "INCARNAMIND_TEST_OWN_AI_MODE_FILE=${modeFile}"\r\n@set "INCARNAMIND_TEST_OWN_AI_LANG=${language}"\r\n@"${process.execPath}" "${script}" %*\r\n`,
    );
  } else {
    const wrapper = `#!/bin/sh\nexport INCARNAMIND_TEST_OWN_AI_MODE_FILE="${modeFile}"\nexport INCARNAMIND_TEST_OWN_AI_LANG="${language}"\nexec "${process.execPath}" "${script}" "$@"\n`;
    await writeFile(join(bin, "claude"), wrapper);
    await chmod(join(bin, "claude"), 0o755);
    // Ensure login-shell PATH resolution puts our stand-in first before any system install.
    const profileLine = `export PATH="${bin}:$PATH"\n`;
    await writeFile(join(home, ".zshrc"), profileLine);
    await writeFile(join(home, ".zprofile"), profileLine);
    await writeFile(join(home, ".profile"), profileLine);
  }
  await writeFile(join(home, ".claude.json"), "{}\n");
  await mkdir(join(home, ".claude"), { recursive: true });
  return {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile,
    INCARNAMIND_TEST_OWN_AI_LANG: language,
  };
}

function launchArgsForLanguage(language: JourneyLanguage): string[] {
  if (process.platform === "darwin") {
    return ["-AppleLanguages", language === "zh-CN" ? "(zh-Hans)" : "(en)"];
  }
  return language === "zh-CN" ? ["--lang=zh-CN"] : ["--lang=en-US"];
}

function localeEnvForLanguage(language: JourneyLanguage): Record<string, string> {
  if (language === "zh-CN") {
    return { LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8", LANGUAGE: "zh_CN" };
  }
  return { LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", LANGUAGE: "en_US" };
}

async function sizeWindow(
  app: ElectronApplication,
  window: Page,
  width: number,
  height: number,
): Promise<{ width: number; height: number }> {
  const workArea = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workAreaSize);
  const targetWidth = Math.min(width, workArea.width);
  const targetHeight = Math.min(height, workArea.height);
  await setWindowSize(app, window, targetWidth, targetHeight);
  return { width: targetWidth, height: targetHeight };
}

async function waitForWebAnimations(window: Page): Promise<void> {
  await expect
    .poll(
      () =>
        window.evaluate(
          () =>
            document
              .getAnimations()
              .filter(
                (animation) =>
                  animation.playState === "running" &&
                  animation.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY,
              ).length,
        ),
      { timeout: 5_000 },
    )
    .toBe(0);
}

async function captureStill(
  app: ElectronApplication,
  window: Page,
  runTag: string,
  stepSlug: string,
  primaryWidth: number,
  primaryHeight: number,
  alsoCaptureOtherWidth = false,
): Promise<void> {
  if (!STILLS_ROOT) return;
  const dir = join(STILLS_ROOT, runTag);
  await mkdir(dir, { recursive: true });
  await window.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
  );
  await motionSettled(window);
  await waitForWebAnimations(window);
  await window.screenshot({ path: join(dir, `${stepSlug}-${primaryWidth}.png`) });
  if (alsoCaptureOtherWidth) {
    const otherWidth = primaryWidth === 1600 ? 1100 : 1600;
    const otherHeight = otherWidth === 1600 ? 960 : 800;
    const actual = await sizeWindow(app, window, otherWidth, otherHeight);
    await motionSettled(window);
    await waitForWebAnimations(window);
    await window.screenshot({ path: join(dir, `${stepSlug}-${actual.width}.png`) });
    await sizeWindow(app, window, primaryWidth, primaryHeight);
    await motionSettled(window);
    await waitForWebAnimations(window);
  }
}

async function dropFilesOnWindow(window: Page, paths: readonly string[]): Promise<void> {
  await window.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.dataset.testid = "journey-drop-source";
    input.hidden = true;
    document.body.append(input);
  });
  await window.getByTestId("journey-drop-source").setInputFiles([...paths]);
  await window.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="journey-drop-source"]');
    const target = document.querySelector('[data-testid="tab-groups"]');
    if (!input?.files || !target) throw new Error("Missing drop source or tab-groups target.");
    const transfer = new DataTransfer();
    for (const file of Array.from(input.files)) transfer.items.add(file);
    const box = target.getBoundingClientRect();
    const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
    for (const type of ["dragenter", "dragover"]) {
      target.dispatchEvent(
        new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer, ...at }),
      );
    }
    (globalThis as { __journeyDrop?: DataTransfer }).__journeyDrop = transfer;
  });
  await expect(window.getByTestId("drop-overlay")).toBeVisible();
  await window.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="journey-drop-source"]');
    const target = document.querySelector('[data-testid="tab-groups"]');
    const transfer = (globalThis as { __journeyDrop?: DataTransfer }).__journeyDrop;
    if (!target || !transfer) throw new Error("Missing held drop transfer.");
    target.dispatchEvent(
      new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }),
    );
    delete (globalThis as { __journeyDrop?: DataTransfer }).__journeyDrop;
    input?.remove();
  });
  await expect(window.getByTestId("drop-overlay")).toHaveCount(0);
}

/** Extracts each `<w:commentRangeStart w:id="X"/> ... <w:commentRangeEnd w:id="X"/>` anchored text. */
function anchoredCommentTexts(documentXml: string): Map<string, string> {
  const anchored = new Map<string, string>();
  const starts = [...documentXml.matchAll(/<w:commentRangeStart w:id="(\d+)"\/>/g)];
  for (const start of starts) {
    const id = start[1];
    if (!id) continue;
    const endToken = `<w:commentRangeEnd w:id="${id}"/>`;
    const from = start.index + start[0].length;
    const to = documentXml.indexOf(endToken, from);
    if (to >= from) anchored.set(id, textOf(documentXml.slice(from, to)));
  }
  return anchored;
}

async function waitForDocumentsReady(window: Page, names: readonly string[]): Promise<void> {
  await expect
    .poll(
      () =>
        window.evaluate(async (expectedNames) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const docs = await bridge.listDocuments();
          return expectedNames.map((name) => {
            const doc = docs.find((each) => each.name === name);
            return doc?.status ?? "missing";
          });
        }, names),
      { timeout: 120_000, intervals: [500, 1000, 2000] },
    )
    .toEqual(names.map(() => "ready"));
}

async function ensureLanguage(window: Page, language: JourneyLanguage): Promise<void> {
  const current = await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.getSettings()).language;
  });
  if (current !== language) {
    await window.evaluate(async (chosen) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.updateSettings({ user: { language: chosen } });
    }, language);
  }
}

async function runFullJourney(
  language: JourneyLanguage,
  width: number,
  height: number,
  captureBothWidths: boolean,
): Promise<JourneyMetrics> {
  expect(existsSync(packagedExecutable), `${packagedExecutable}: run npm run dist:dir first`).toBe(
    true,
  );
  const copy = COPY[language];
  const runTag = `${language}-${width}`;
  const home = await makeWorkspaceDir(`home-${runTag}-`);
  const data = await makeWorkspaceDir(`data-${runTag}-`);
  const sources = await makeWorkspaceDir(`sources-${runTag}-`);
  const bin = await makeWorkspaceDir(`bin-${runTag}-`);
  const exportsDir = await makeWorkspaceDir(`exports-${runTag}-`);
  activeDataDir = data;

  await copyModelsIn(data);
  const corpus: JourneyCorpus = await createJourneyCorpus(sources, language);
  const modeFile = join(bin, "mode");
  await writeFile(modeFile, "check");
  const claudeEnv = await installStandInClaude(home, bin, modeFile, language);
  const commonLaunchOptions = {
    speech: corpus.meetingWavPath,
    skipFirstRun: false,
    extraArgs: launchArgsForLanguage(language),
    env: {
      ...localeEnvForLanguage(language),
      ...claudeEnv,
    },
  };

  const steps: StepRecord[] = [];
  const journeyStarted = Date.now();
  const recordStep = async (
    step: number,
    name: string,
    body: (press: (n?: number) => void) => Promise<void>,
  ) => {
    let presses = 0;
    const press = (n = 1) => {
      presses += n;
    };
    const started = Date.now();
    await body(press);
    const seconds = Number(((Date.now() - started) / 1000).toFixed(2));
    steps.push({ step, name, presses, seconds });
    console.info(`[first-hour ${runTag}] step ${step} (${name}): ${presses} presses, ${seconds}s`);
  };

  let app = await launchPackaged(home, data, commonLaunchOptions);
  activeApp = app;
  let window = await app.firstWindow();
  await sizeWindow(app, window, width, height);
  await acceptPlainTextKeys(window);
  await ensureLanguage(window, language);

  // Step 1 & Step 2 (first run): walk every first-run step and connect Claude Code from first run.
  await recordStep(1, "First start through first-run setup to usable window", async (press) => {
    const setup = window.getByTestId("first-run-setup");
    await expect(setup).toBeVisible({ timeout: 30_000 });
    const panel = window.getByTestId("setup-panel");
    await expect(panel).toHaveAttribute("data-step", "work");
    await captureStill(app, window, runTag, "01a-setup-work", width, height, captureBothWidths);

    // Choose Reports and Meetings and continue without sending usage data when the build has PostHog configured.
    await panel.locator('[data-testid="setup-work"][data-value="reports"]').click();
    press();
    await panel.locator('[data-testid="setup-work"][data-value="meetings"]').click();
    press();
    const dontSend = panel.getByTestId("setup-work-dont-send");
    if (await dontSend.isVisible()) {
      await dontSend.click();
    } else {
      await panel.getByTestId("setup-next").click();
    }
    press();
    await expect(panel).toHaveAttribute("data-step", "ai");
  });

  await recordStep(2, "Connect AI from first run and finish Meetings step", async (press) => {
    const panel = window.getByTestId("setup-panel");
    await expect(panel).toHaveAttribute("data-step", "ai");
    const claudeRow = panel.locator('[data-testid="setup-app"][data-value="claude-code"]');
    await expect(claudeRow).toBeVisible({ timeout: 20_000 });
    await expect(claudeRow.getByTestId("setup-app-tick")).toBeChecked();
    await captureStill(app, window, runTag, "02a-setup-ai", width, height, captureBothWidths);

    await panel.getByTestId("setup-connect").click();
    press();
    await expect(panel).toHaveAttribute("data-step", "meetings", { timeout: 20_000 });
    await captureStill(app, window, runTag, "02b-setup-meetings", width, height, captureBothWidths);

    // Pick "On this computer" so local meeting transcription runs without a cloud key.
    await panel.locator('[data-testid="setup-transcription"][data-value="local"] input').check();
    press();
    await panel.getByTestId("setup-next").click();
    press();
    await expect(window.getByTestId("setup-panel")).toHaveCount(0, { timeout: 30_000 });
    await expect(window.getByTestId("plus-menu")).toBeVisible({ timeout: 30_000 });
    await expect(window.getByTestId("note-ask-input")).toBeVisible({ timeout: 20_000 });
    await captureStill(
      app,
      window,
      runTag,
      "02c-first-usable-window",
      width,
      height,
      captureBothWidths,
    );
  });

  // Step 3: Bring in real-sized work — 300-page PDF + workbook via add control, 50-page Word via drop.
  await recordStep(3, "Add 300-page PDF, 50-page Word report, and workbook", async (press) => {
    await window
      .getByTestId("add-documents-input")
      .setInputFiles([corpus.pdfPath, corpus.xlsxPath]);
    press(2); // Open add + confirm files
    await dropFilesOnWindow(window, [corpus.docxPath]);
    press(); // Drop Word report onto window
    await waitForDocumentsReady(window, [corpus.pdfName, corpus.docxName, corpus.xlsxName]);
    await openAll(window);
    press();
    for (const name of [corpus.pdfName, corpus.docxName, corpus.xlsxName]) {
      await expect(window.getByTestId("all-open").filter({ hasText: name }).first()).toBeVisible({
        timeout: 20_000,
      });
    }
    await captureStill(
      app,
      window,
      runTag,
      "03-library-real-files",
      width,
      height,
      captureBothWidths,
    );
  });

  // Step 4: New Note, ask a question about them, get a cited answer, press Citation to page 148, and verify range 146-148 -> 148.
  let summaryMindId = "";
  await recordStep(
    4,
    "New Note, cited answer, click Citation to PDF page 148 (and range 146-148 -> 148)",
    async (press) => {
      await newMind(window);
      press();
      const editor = frontMind(window).getByTestId("mind-editor");
      await expect(editor).toBeVisible();
      await window.keyboard.type(copy.noteTitle);
      await window.keyboard.press("Enter");
      await window.keyboard.type(copy.draftLines[0]);
      await window.keyboard.press("Enter");
      await window.keyboard.type(copy.draftLines[1]);
      await expect(frontMindName(window)).toHaveText(copy.noteTitle);
      summaryMindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";
      expect(summaryMindId).not.toBe("");

      await writeFile(modeFile, "ask-cited");
      const askInput = window.locator(
        '[data-testid="tab-group"][data-focused] [data-testid="note-ask-input"]',
      );
      await pointAndClick(window, askInput);
      press();
      await window.keyboard.type(copy.askQuestion);
      await window.keyboard.press("Enter");
      press();

      const pill = window.getByTestId("note-ask-pill");
      await expect(pill).toHaveAttribute("data-state", "landed", { timeout: 60_000 });
      await expect(pill).toContainText(copy.replyContains);
      await pointAndClick(window, pill.getByTestId("note-ask-pill-open"));
      press();
      const conversation = window.getByTestId("note-conversation-body");
      await expect(conversation).toContainText(copy.replyContains, { timeout: 30_000 });
      await captureStill(app, window, runTag, "04a-cited-answer", width, height, captureBothWidths);

      // Verify a multi-page Citation range (pages 146-148, quote on 148) lands on 148
      // rather than stalling on 146 with no highlight drawn.
      const highlight = window
        .getByTestId("viewer")
        .locator(`[data-page-number="${corpus.pdfPageFact}"] [data-quote-highlight]`);
      const pdfDocumentId = await window.evaluate(async (name) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const docs = await bridge.listDocuments();
        return docs.find((each) => each.name === name)?.id ?? "";
      }, corpus.pdfName);
      expect(pdfDocumentId).not.toBe("");
      await window.evaluate(
        async ({ documentId, pageFrom, pageTo, quote }) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await bridge.changeLayout("main", {
            type: "open",
            item: { kind: "document", documentId },
            where: { in: "beside" },
            preview: true,
            place: { pageFrom, pageTo, quote },
          });
        },
        {
          documentId: pdfDocumentId,
          pageFrom: corpus.pdfPageFact - 2,
          pageTo: corpus.pdfPageFact,
          quote: corpus.pdfFactQuote,
        },
      );
      await expect(window.getByTestId("pdf-page-number")).toHaveValue(String(corpus.pdfPageFact), {
        timeout: 30_000,
      });
      await expect(highlight.first()).toBeInViewport({ timeout: 30_000 });
      await captureStill(
        app,
        window,
        runTag,
        "04b-citation-page-148",
        width,
        height,
        captureBothWidths,
      );

      // Return to the summary Note tab.
      const noteTab = window.locator(`[data-testid="mind-tab"][data-mind-id="${summaryMindId}"]`);
      await pointAndClick(window, noteTab);
      press();
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", summaryMindId);
    },
  );

  // Step 5: Ask for a two-page summary written into the Note; accept the changes.
  await recordStep(5, "Write two-page summary into Note and accept changes", async (press) => {
    await writeFile(modeFile, "write-summary");
    const askInput = window.locator(
      '[data-testid="tab-group"][data-focused] [data-testid="note-ask-input"]',
    );
    await pointAndClick(window, askInput);
    press();
    await window.keyboard.type(copy.summaryPrompt);
    await window.keyboard.press("Enter");
    press();

    const editor = frontMind(window).getByTestId("mind-editor");
    const acceptAll = window.getByTestId("proposals-accept-all");
    const changeAccept = window.getByTestId("change-accept").first();
    const changeCard = window.getByTestId("change-card").first();
    await expect(acceptAll.or(changeAccept).or(changeCard).first()).toBeVisible({
      timeout: 60_000,
    });
    await captureStill(
      app,
      window,
      runTag,
      "05a-summary-proposed",
      width,
      height,
      captureBothWidths,
    );

    if (await acceptAll.isVisible()) {
      await pointAndClick(window, acceptAll);
      press();
    } else if (await changeAccept.isVisible()) {
      await pointAndClick(window, changeAccept);
      press();
    } else {
      await pointAndClick(window, changeCard);
      press();
      await expect(changeAccept).toBeVisible();
      await pointAndClick(window, changeAccept);
      press();
    }
    await expect(window.getByTestId("proposals-accept-all")).toHaveCount(0);
    await expect(window.getByTestId("change-accept")).toHaveCount(0);
    await expect(editor).toContainText(copy.summaryContains, { timeout: 30_000 });
    await expect(editor).toContainText(corpus.wrongFigure);
    await expect(editor).toContainText(corpus.unsupportedSentence);
    expect(await editor.locator(":scope > p, :scope > h2").count()).toBeGreaterThanOrEqual(12);
    await captureStill(
      app,
      window,
      runTag,
      "05b-summary-accepted",
      width,
      height,
      captureBothWidths,
    );
  });

  // Step 6: Press Check; open a sentence that needs a look; read reason; fix by hand; Check again.
  await recordStep(
    6,
    "Check Note, read reason, fix contradicted figure, Check again",
    async (press) => {
      await writeFile(modeFile, "check");
      const focusedGroup = window.locator('[data-testid="tab-group"][data-focused]');
      const button = noteCheck(focusedGroup);
      await pointAndClick(window, button);
      press();
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 60_000 });
      const contradictedMark = frontMind(window)
        .locator('[data-testid="claim-mark"][data-check="contradicted"]')
        .first();
      await expect(contradictedMark).toBeVisible({ timeout: 30_000 });
      await captureStill(
        app,
        window,
        runTag,
        "06a-note-checked-look",
        width,
        height,
        captureBothWidths,
      );

      await pointAndClick(window, contradictedMark);
      press();
      const card = window.getByTestId("claim-card");
      await expect(card).toBeVisible();
      await expect(card.getByTestId("claim-says")).toContainText(copy.reasonContains);
      await captureStill(
        app,
        window,
        runTag,
        "06b-claim-reason-card",
        width,
        height,
        captureBothWidths,
      );
      // Move the pointer off the left-margin mark to the top-right before dismissing so the drag path can't hover-reopen the card.
      await window.mouse.move(width - 20, 16);
      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0);

      // Fix the contradicted figure by hand in the editor.
      const wrongParagraph = frontMind(window)
        .getByTestId("mind-editor")
        .locator("p")
        .filter({ hasText: corpus.wrongFigure })
        .first();
      await wrongParagraph.scrollIntoViewIfNeeded();
      await slideSelect(window, wrongParagraph, corpus.wrongFigure);
      press();
      await window.keyboard.insertText(corpus.rightFigure);
      await expect(frontMind(window).getByTestId("mind-editor")).not.toContainText(
        corpus.wrongFigure,
      );
      await expect(frontMind(window).getByTestId("mind-editor")).toContainText(corpus.rightFigure);

      // Check again (checks the edited sentence).
      const checkPopover = await checkCard(window, focusedGroup);
      press();
      const again = checkPopover.getByTestId("check-card-again");
      await expect(again).toBeVisible();
      await pointAndClick(window, again);
      press();
      // Wait for the edited sentence's mark to clear and Check to finish (not merely before it starts).
      await expect(
        frontMind(window).locator('[data-testid="claim-mark"][data-check="needs-recheck"]'),
      ).toHaveCount(0, { timeout: 60_000 });
      await expect(
        frontMind(window).locator('[data-testid="claim-mark"][data-check="checking"]'),
      ).toHaveCount(0, { timeout: 60_000 });
      await expect(focusedGroup.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 60_000 });
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 60_000 });
      await expect(
        frontMind(window).locator('[data-testid="claim-mark"][data-check="contradicted"]'),
      ).toHaveCount(0, { timeout: 30_000 });
      await expect(
        frontMind(window).locator('[data-testid="claim-mark"][data-check="unsupported"]'),
      ).toHaveCount(1);
      // Add the Citations Check found so the Note holds live Citations for Step 8's Word footnotes,
      // then turn Citation numbers on through the Style menu to verify the first Citation is visible (#4818, #4840).
      const addAllCard = await checkCard(window, focusedGroup);
      const addAll = addAllCard.getByTestId("found-passages-add");
      await expect(addAll).toBeVisible({ timeout: 30_000 });
      await pointAndClick(window, addAll);
      press();
      await expect(addAll).toHaveCount(0, { timeout: 30_000 });
      await window.keyboard.press("Escape");
      const pageMenu = await openPageMenu(window);
      await pointAndClick(window, pageMenu.getByTestId("page-style"));
      const citationNumbersChoice = window.locator(
        '[data-testid="mind-style-citation-numbers"]:visible',
      );
      await expect(citationNumbersChoice).toHaveAttribute("aria-checked", "false");
      await pointAndClick(window, citationNumbersChoice);
      press(3);
      await expect(citationNumbersChoice).toHaveAttribute("aria-checked", "true");
      await window.keyboard.press("Escape");
      if (await pageMenu.isVisible()) await window.keyboard.press("Escape");
      await expect(pageMenu).toBeHidden();
      const firstCitation = frontMind(window).getByTestId("citation").first();
      await expect(firstCitation).toBeVisible({ timeout: 30_000 });
      await expect(firstCitation.getByTestId("citation-chip")).toHaveText(/\d/);
      await captureStill(
        app,
        window,
        runTag,
        "06c-note-rechecked",
        width,
        height,
        captureBothWidths,
      );
      // Turn Citation numbers back off through the Style menu so later steps and stills stay unchanged.
      const restoreMenu = await openPageMenu(window);
      await pointAndClick(window, restoreMenu.getByTestId("page-style"));
      await expect(citationNumbersChoice).toHaveAttribute("aria-checked", "true");
      await pointAndClick(window, citationNumbersChoice);
      press(3);
      await expect(citationNumbersChoice).toHaveAttribute("aria-checked", "false");
      await window.keyboard.press("Escape");
      if (await restoreMenu.isVisible()) await window.keyboard.press("Escape");
      await expect(restoreMenu).toBeHidden();
    },
  );

  // Step 7: Check the 50-page Word report itself (a file somebody else wrote).
  await recordStep(7, "Check the 50-page Word report itself", async (press) => {
    await writeFile(modeFile, "check");
    await openDocumentFromAll(window, corpus.docxName);
    press(2); // Open All + open Word document
    const focusedGroup = window.locator('[data-testid="tab-group"][data-focused]');
    const fileBtn = focusedGroup.getByTestId("file-check").getByTestId("note-check");
    await expect(fileBtn).toBeVisible({ timeout: 30_000 });
    await pointAndClick(window, fileBtn);
    press();
    await expect(fileBtn).toHaveAttribute("data-state", "look", { timeout: 90_000 });
    const fileCard = window.getByTestId("file-check-card");
    if (!(await fileCard.isVisible())) {
      await pointAndClick(window, fileBtn);
      press();
    }
    await expect(fileCard).toBeVisible({ timeout: 20_000 });
    const lookRow = fileCard.getByTestId("file-health-look");
    await expect(lookRow).toBeVisible({ timeout: 20_000 });
    await expect(lookRow).toHaveAttribute("data-count", "1");
    await waitForWebAnimations(window);
    const cardSurface = await fileCard.evaluate((el) => {
      const style = getComputedStyle(el);
      return { opacity: style.opacity, backgroundColor: style.backgroundColor };
    });
    expect(cardSurface.opacity).toBe("1");
    expect(cardSurface.backgroundColor).toMatch(/^rgb\(\d+,\s*\d+,\s*\d+\)$/);
    await captureStill(
      app,
      window,
      runTag,
      "07-word-file-checked",
      width,
      height,
      captureBothWidths,
    );
    await window.keyboard.press("Escape");

    // Verify viewer Check and ⋯ controls are never clipped or scrolled out of sight at 1100px with sidebar open + two panes.
    const assertViewerHeadersUnclipped = async () => {
      const headers = window.locator('[data-testid="viewer-header"]:visible');
      const count = await headers.count();
      expect(count).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < count; i++) {
        const header = headers.nth(i);
        const overflow = await header.evaluate((el) => el.scrollWidth - el.clientWidth);
        expect(overflow, `viewer-header[${i}] must not overflow horizontally`).toBeLessThanOrEqual(
          0,
        );
        const hBox = await header.boundingBox();
        const cBox = await header.getByTestId("note-check").boundingBox();
        const mBox = await header.getByTestId("document-file-menu").boundingBox();
        expect(hBox && cBox && mBox).toBeTruthy();
        if (hBox && cBox && mBox) {
          expect(cBox.x).toBeGreaterThanOrEqual(hBox.x - 0.5);
          expect(cBox.x + cBox.width).toBeLessThanOrEqual(hBox.x + hBox.width + 0.5);
          expect(mBox.x).toBeGreaterThanOrEqual(hBox.x - 0.5);
          expect(mBox.x + mBox.width).toBeLessThanOrEqual(hBox.x + hBox.width + 0.5);
        }
      }
    };
    if (width !== 1100) await sizeWindow(app, window, 1100, 800);
    await assertViewerHeadersUnclipped();
    if (width !== 1100) await sizeWindow(app, window, width, height);

    // Return to our summary Note tab for export.
    const noteTab = window.locator(`[data-testid="mind-tab"][data-mind-id="${summaryMindId}"]`);
    await pointAndClick(window, noteTab);
    press();
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", summaryMindId);
  });

  // Step 8: Export Note as Word and PDF with marks; verify .docx comment anchors on right sentences.
  await recordStep(
    8,
    "Export Note as Word and PDF with marks, verify .docx package",
    async (press) => {
      await useOutputLocation(window, exportsDir);
      await exportFromMenu(window, "docx");
      press(2);
      const result = window.getByTestId("export-result");
      await expect(result.getByTestId("export-comments")).toHaveText(
        copy.expectedDocxCommentLabel,
        {
          timeout: 30_000,
        },
      );
      await captureStill(app, window, runTag, "08a-export-word", width, height, captureBothWidths);

      const docxExportPath = join(exportsDir, `${copy.noteTitle}.docx`);
      expect(existsSync(docxExportPath)).toBe(true);
      const files = unzip(await readFile(docxExportPath));
      const documentXml = part(files, "word/document.xml");
      const commentsXml = part(files, "word/comments.xml");
      const footnotesXml = part(files, "word/footnotes.xml");
      checkWellFormed(documentXml);
      checkWellFormed(commentsXml);
      checkWellFormed(footnotesXml);

      const commentBlocks = [
        ...commentsXml.matchAll(/<w:comment w:id="(\d+)"[^>]*>([\s\S]*?)<\/w:comment>/g),
      ];
      const checkComment = commentBlocks.find((m) => /Not found|未找到/.test(m[2] ?? ""));
      expect(checkComment).toBeDefined();
      const checkCommentId = checkComment?.[1] ?? "";
      const anchored = anchoredCommentTexts(documentXml);
      const anchoredText = anchored.get(checkCommentId) ?? "";
      expect(anchoredText).toContain(copy.expectedCommentSnippet);
      expect(anchoredText).not.toContain(corpus.rightFigure);
      expect(footnotesXml).toContain(corpus.pdfName);

      await exportFromMenu(window, "pdf");
      press(2);
      await expect(result).toHaveAttribute("data-state", "saved", { timeout: 30_000 });
      const pdfExportPath = join(exportsDir, `${copy.noteTitle}.pdf`);
      expect(existsSync(pdfExportPath)).toBe(true);
      const pdfBytes = await readFile(pdfExportPath);
      expect(pdfBytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      expect((await stat(pdfExportPath)).size).toBeGreaterThan(5_000);
      await captureStill(app, window, runTag, "08b-export-pdf", width, height, captureBothWidths);
    },
  );

  // Step 9: Record a two-minute meeting with fake microphone, stop, fill the Note, Check it.
  let meetingMindId = "";
  await recordStep(9, "Record 2-minute meeting, stop, fill Note, and Check", async (press) => {
    // Microphone-only so CI/headless environments without computer loopback audio still record.
    await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
        device: { meetingSystemAudio: false },
      }),
    );
    await recordMeeting(window);
    press(2);
    const sheet = await openMeetingSheet(window);
    press();

    const stoppedLine = window
      .getByTestId("meeting-transcript-line")
      .filter({ hasText: /Transcription stopped|couldn’t|转写已停止|无法/ });
    const firstLineReady = () =>
      window.evaluate(async () =>
        (
          await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMeetings()
        ).some((each) => each.status !== "stopped" && (each.transcript?.lines ?? 0) > 0),
      );
    await expect
      .poll(async () => (await stoppedLine.count()) > 0 || (await firstLineReady()), {
        timeout: 10 * 60_000,
        intervals: [1000, 2000],
      })
      .toBe(true);
    await expect(stoppedLine).toHaveCount(0);
    await captureStill(
      app,
      window,
      runTag,
      "09a-meeting-recording-live",
      width,
      height,
      captureBothWidths,
    );

    const meetingId = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.listMeetings()).find((each) => each.status !== "stopped")?.id ?? "";
    });
    expect(meetingId).not.toBe("");
    const folder = meetingFolder(data, meetingId);
    // Hold recording until a genuine two-minute (120 s) audio duration is captured on disk.
    await expect
      .poll(
        () =>
          listParts(folder)
            .filter((part) => part.source === "microphone")
            .reduce((total, part) => total + part.durationMs, 0),
        { timeout: 3 * 60_000, intervals: [1000, 2000] },
      )
      .toBeGreaterThanOrEqual(MEETING_DURATION_MS);

    await pointAndClick(window, sheet.getByTestId("meeting-sheet-hide"));
    press();
    await expect(sheet).toBeHidden();

    await stopMeeting(window);
    press();
    await transcriptSaved(window, 5 * 60_000);

    const meetingInfo = await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const found = (await bridge.listMeetings()).find((each) => each.id === id);
      return { mindId: found?.mindId ?? "", transcriptDocId: found?.transcript?.documentId ?? "" };
    }, meetingId);
    expect(meetingInfo.mindId).not.toBe("");
    expect(meetingInfo.transcriptDocId).not.toBe("");
    meetingMindId = meetingInfo.mindId;
    await writeFile(`${modeFile}.transcript`, meetingInfo.transcriptDocId);
    await writeFile(modeFile, "meeting-fill");

    const writeBtn = window.getByTestId("meeting-write-notes");
    // Local speaker diarization ("Telling the speakers apart…") runs after a two-minute recording.
    await expect(writeBtn).toBeVisible({ timeout: 2 * 60_000 });
    await pointAndClick(window, writeBtn);
    press();
    const meetingEditor = frontMind(window).getByTestId("mind-editor");
    await expect(meetingEditor).toContainText(copy.expectedMeetingText, { timeout: 60_000 });

    // Switch mode to check-meeting, press Check unconditionally, and assert the check run executed.
    const meetingCheckedStamp = `${modeFile}.meeting-checked`;
    await rm(meetingCheckedStamp, { force: true });
    await writeFile(modeFile, "check-meeting");
    const focusedGroup = window.locator('[data-testid="tab-group"][data-focused]');
    const checkBtn = noteCheck(focusedGroup);
    const currentState = await checkBtn.getAttribute("data-state");
    if (currentState === "check") {
      await pointAndClick(window, checkBtn);
      press();
    } else {
      const checkPopover = await checkCard(window, focusedGroup);
      press();
      const again = checkPopover.getByTestId("check-card-again");
      await expect(again).toBeVisible();
      await pointAndClick(window, again);
      press();
    }
    await expect(focusedGroup.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 60_000 });
    await expect(checkBtn).toHaveAttribute("data-state", "checked", { timeout: 60_000 });
    expect(existsSync(meetingCheckedStamp)).toBe(true);
    await captureStill(
      app,
      window,
      runTag,
      "09b-meeting-filled-checked",
      width,
      height,
      captureBothWidths,
    );

    // Apply a clean plain-text AI edit so Step 10 can verify the applied card and working Undo survive restart.
    await writeFile(modeFile, "meeting-polish");
    const meetingAsk = window.locator(
      '[data-testid="tab-group"][data-focused] [data-testid="note-ask-input"]',
    );
    await pointAndClick(window, meetingAsk);
    press();
    await window.keyboard.type(copy.meetingPolishPrompt);
    await window.keyboard.press("Enter");
    press();
    await expect(meetingEditor).toContainText(copy.expectedPolishText, { timeout: 60_000 });
    await expect(
      window.getByTestId("applied-card-undo").or(window.getByTestId("note-ask-undo")).first(),
    ).toBeVisible({ timeout: 15_000 });
  });

  // Step 10: Quit, start again, verify persistence and Undo of applied change, and find Note from Home, All, and ⌘K.
  await recordStep(
    10,
    "Quit, restart, verify state, undo applied change, find Note from Home, All, and ⌘K",
    async (press) => {
      await app.close();
      activeApp = undefined;
      await copyModelsOut(data);

      app = await launchPackaged(home, data, commonLaunchOptions);
      activeApp = app;
      window = await app.firstWindow();
      await sizeWindow(app, window, width, height);
      await expect(window.getByTestId("first-run-setup")).toHaveCount(0);
      await expect(window.getByTestId("plus-menu")).toBeVisible({ timeout: 30_000 });
      await waitForDocumentsReady(window, [corpus.pdfName, corpus.docxName, corpus.xlsxName]);
      // Wait for the restored Meeting Note and assert the applied change is still there with a working Undo.
      const restoredEditor = frontMind(window).getByTestId("mind-editor");
      await expect(restoredEditor).toContainText(copy.expectedMeetingText, { timeout: 30_000 });
      await expect(restoredEditor).toContainText(copy.expectedPolishText, { timeout: 30_000 });
      const appliedCard = window.getByTestId("applied-change-card");
      await expect(appliedCard).toBeVisible({ timeout: 15_000 });
      const appliedUndo = appliedCard.getByTestId("applied-card-undo");
      await expect(appliedUndo).toBeVisible({ timeout: 15_000 });
      await captureStill(app, window, runTag, "10a-restarted", width, height, captureBothWidths);
      await pointAndClick(window, appliedUndo);
      press();
      await expect(restoredEditor).not.toContainText(copy.expectedPolishText, { timeout: 15_000 });
      await expect(restoredEditor).toContainText(copy.expectedMeetingText);
      await expect(appliedCard).toHaveCount(0);

      const openHomeFromSidebar = async () => {
        const hidden = window.locator('[data-testid="sidebar-panel"][data-hidden="true"]');
        if ((await hidden.count()) > 0) {
          await pointAndClick(window, window.getByTestId("sidebar-toggle"));
          press();
          await expect(hidden).toHaveCount(0);
        }
        await pointAndClick(window, window.getByTestId("sidebar-home"));
        press();
        await expect(window.getByTestId("home")).toBeVisible();
      };

      // 1) Find from Home.
      await openHomeFromSidebar();
      const homeRow = window
        .getByTestId("home-recent-row")
        .filter({ hasText: copy.noteTitle })
        .first();
      await expect(homeRow).toBeVisible({ timeout: 15_000 });
      await captureStill(
        app,
        window,
        runTag,
        "10b-find-from-home",
        width,
        height,
        captureBothWidths,
      );
      await pointAndClick(window, homeRow.getByTestId("home-recent-open"));
      press();
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", summaryMindId);
      await expect(frontMind(window).getByTestId("mind-editor")).toContainText(corpus.rightFigure);

      // 2) Find from All.
      if ((await window.locator('[data-testid="sidebar-panel"][data-hidden="true"]').count()) > 0) {
        press(); // openAll clicks sidebar-toggle first when the sidebar folded for viewer-beside-note.
      }
      await openAll(window);
      press();
      const allRow = window.getByTestId("all-open").filter({ hasText: copy.noteTitle }).first();
      await expect(allRow).toBeVisible({ timeout: 15_000 });
      await captureStill(
        app,
        window,
        runTag,
        "10c-find-from-all",
        width,
        height,
        captureBothWidths,
      );
      await pointAndClick(window, allRow);
      press();
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", summaryMindId);

      // 3) Find from ⌘K.
      await openHomeFromSidebar();
      await window.keyboard.press("ControlOrMeta+k");
      press();
      const search = window.getByTestId("palette-search");
      await expect(search).toBeFocused();
      await window.keyboard.type(copy.noteTitle);
      const match = paletteFound(window).filter({ hasText: copy.noteTitle }).first();
      await expect(match).toBeVisible({ timeout: 15_000 });
      await captureStill(
        app,
        window,
        runTag,
        "10d-find-from-palette",
        width,
        height,
        captureBothWidths,
      );
      await pointAndClick(window, match);
      press();
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", summaryMindId);

      // Confirm meeting Note persisted too.
      expect(meetingMindId).not.toBe("");
      const persisted = await window.evaluate(async (id) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const minds = await bridge.listMinds();
        return minds.some((m) => m.id === id);
      }, meetingMindId);
      expect(persisted).toBe(true);
    },
  );

  await app.close();
  activeApp = undefined;

  const metrics: JourneyMetrics = {
    language,
    width,
    height,
    totalSeconds: Number(((Date.now() - journeyStarted) / 1000).toFixed(2)),
    steps,
  };
  if (STILLS_ROOT) {
    await mkdir(join(STILLS_ROOT, runTag), { recursive: true });
    await writeFile(
      join(STILLS_ROOT, runTag, "metrics.json"),
      `${JSON.stringify(metrics, null, 2)}\n`,
    );
  }
  return metrics;
}

const RUNS: readonly { language: JourneyLanguage; width: number; height: number }[] = MATRIX_ALL
  ? [
      { language: "en", width: 1600, height: 960 },
      { language: "en", width: 1100, height: 800 },
      { language: "zh-CN", width: 1600, height: 960 },
      { language: "zh-CN", width: 1100, height: 800 },
    ]
  : [
      { language: "en", width: 1600, height: 960 },
      { language: "zh-CN", width: 1100, height: 800 },
    ];

for (const run of RUNS) {
  test(`first-hour packaged journey (${run.language}, ${run.width}px): all 10 steps end to end`, async () => {
    await runFullJourney(run.language, run.width, run.height, !MATRIX_ALL);
  });
}

for (const [language, width, height] of [
  ["en", 1100, 800],
  ["zh-CN", 1600, 960],
] as const) {
  test(`step 2 alternate path (${language}, ${width}px): skip first-run AI, then connect later from Settings › AI`, async () => {
    expect(
      existsSync(packagedExecutable),
      `${packagedExecutable}: run npm run dist:dir first`,
    ).toBe(true);
    const runTag = `settings-connect-${language}-${width}`;
    const home = await makeWorkspaceDir(`home-${runTag}-`);
    const data = await makeWorkspaceDir(`data-${runTag}-`);
    const bin = await makeWorkspaceDir(`bin-${runTag}-`);
    activeDataDir = data;
    await copyModelsIn(data);
    const modeFile = join(bin, "mode");
    await writeFile(modeFile, "check");
    const claudeEnv = await installStandInClaude(home, bin, modeFile, language);

    const app = await launchPackaged(home, data, {
      skipFirstRun: false,
      extraArgs: launchArgsForLanguage(language),
      env: { ...localeEnvForLanguage(language), ...claudeEnv },
    });
    activeApp = app;
    const window = await app.firstWindow();
    await sizeWindow(app, window, width, height);
    await acceptPlainTextKeys(window);
    await ensureLanguage(window, language);

    const panel = window.getByTestId("setup-panel");
    await expect(panel).toHaveAttribute("data-step", "work", { timeout: 30_000 });
    await panel.getByTestId("setup-skip").click();
    await expect(panel).toHaveAttribute("data-step", "ai");
    await panel.getByTestId("setup-skip").click();
    await expect(panel).toHaveCount(0, { timeout: 30_000 });
    await expect(window.getByTestId("note-ask-no-ai")).toBeVisible({ timeout: 20_000 });

    const started = Date.now();
    await window
      .getByTestId("sidebar-footer")
      .getByRole("button", { name: COPY[language].settingsButton, exact: true })
      .click();
    const settings = await showSettingsPage(window, "ai");
    const program = settings.locator('[data-testid="agent-program"][data-client="claude-code"]');
    await expect(program).toBeVisible({ timeout: 20_000 });
    await captureStill(app, window, runTag, "02-settings-ai-before", width, height, false);
    const toggle = program.getByTestId("agent-program-toggle");
    await toggle.click();
    await expect(program).toHaveAttribute("data-ticked", "true", { timeout: 20_000 });
    await expect(toggle).toBeChecked();
    await captureStill(app, window, runTag, "02-settings-ai-connected", width, height, false);
    await window.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    await expect(window.getByTestId("note-ask-input")).toBeVisible({ timeout: 20_000 });
    await expect(window.getByTestId("note-ask-no-ai")).toHaveCount(0);
    // Home must also recognize the Settings-connected hosted AI (clear "Asking needs your AI" and show input).
    await pointAndClick(window, window.getByTestId("sidebar-home"));
    await expect(window.getByTestId("home-ask-input")).toBeVisible({ timeout: 15_000 });
    await expect(window.getByTestId("home-ask-no-ai")).toHaveCount(0);
    await expect(window.getByTestId("home-foot-no-ai")).toHaveCount(0);
    const elapsed = Number(((Date.now() - started) / 1000).toFixed(2));
    console.info(`[first-hour ${runTag}] Settings connect: 3 presses, ${elapsed}s`);
    await app.close();
    activeApp = undefined;
  });
}
