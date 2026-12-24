import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { EXAMPLE_SETS } from "../src/core/exampleSets";
import { translate } from "../src/shared/i18n";
import { openAll } from "./all";
import {
  acceptPlainTextKeys,
  capture,
  createDataFolder,
  exampleRow,
  expectExampleInFront,
  flushUsageData,
  frontMindName,
  interceptOpenExternal,
  launchApp,
  openExample,
  openSettings,
  paletteOffers,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  startFakePostHog,
  urlsOpened,
} from "./app";
import { chooseMeetings } from "./firstRunSetup";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/*
 * The first run's setup (#3296): a fresh profile opens on two or three short steps before the example
 * (what the User works on, their AI and, for Meetings, transcription), every one skippable. No step
 * sets up a model in IncarnaMind, and Settings › AI with nothing set offers none (#3767). Every launch
 * runs with no model set up in the app (#4256), and Ollama and the decision model hosts are pointed
 * nowhere, so no key reaches a service. Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function shot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

/** Nowhere: a request to it fails at once. */
const NOWHERE = "http://127.0.0.1:9";
const STAND_INS = { ollama: NOWHERE, decisions: NOWHERE } as const;

const bridge = (window: Page) => ({
  settings: () =>
    window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.getSettings(),
    ),
  setLanguage: (language: "en" | "zh-CN") =>
    window.evaluate(
      (value) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
          user: { language: value },
        }),
      language,
    ),
  setAppearance: (appearance: "light" | "dark") =>
    window.evaluate(
      (value) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
          device: { appearance: value },
        }),
      appearance,
    ),
});

let dataDir: string;
let app: ElectronApplication | null = null;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
async function closeApp(): Promise<void> {
  await app?.close();
  app = null;
}

test.afterEach(async () => {
  await closeApp();
  await removeDataFolder(dataDir);
});

async function launch(options: Parameters<typeof launchApp>[1] = {}, width = 1440) {
  const launched = await launchApp(dataDir, { ...STAND_INS, firstRunSetup: true, ...options });
  app = launched.app;
  await setWindowSize(launched.app, launched.window, width, 900);
  await assertNoBuiltInChatModel(launched.window);
  return launched.window;
}

const setupOf = (window: Page) => window.getByTestId("first-run-setup");
/** The step shown, on the first run's page or in the dialog: one at a time. */
const panelOf = (window: Page) => window.getByTestId("setup-panel");

/** Waits for the step to show, and returns its panel. */
async function atStep(window: Page, step: string): Promise<Locator> {
  const panel = panelOf(window);
  await expect(panel).toHaveAttribute("data-step", step);
  return panel;
}

async function skipAiAndFinish(window: Page) {
  const panel = await atStep(window, "ai");
  await expect(panel.getByTestId("setup-progress-step")).toHaveCount(2);
  await panel.getByTestId("setup-skip").click();
  await expect(panelOf(window)).toHaveCount(0);
}

// protects=a fresh profile opens on the setup's first step, its order kept with Something else last and every choice a pick of its own; two picks lead to the first pick's example with both listed, the card in that work's words with no empty band under it, and the picks sent once on Send and continue, the step offering no second send when the User comes back to it; fails_when=the example opens first, Something else can be picked with another, the wrong example leads, a pick is lost, nothing reaches PostHog, the picks go twice, or the card keeps room it never fills; no_claim=PostHog itself.
test("a fresh profile opens on the setup: two picks, sent once, lead to their examples", async () => {
  test.setTimeout(120_000);
  const posthog = await startFakePostHog();
  try {
    const window = await launch({ usageData: { host: posthog.host } });
    await expect(setupOf(window)).toBeVisible();
    await expect(window.getByTestId("plus-menu")).toHaveCount(0);
    const panel = await atStep(window, "work");
    await expect(panel.getByTestId("setup-progress-step")).toHaveText(["Your work", "Your AI"]);
    const choices = panel.getByTestId("setup-work");
    await expect(choices).toHaveCount(6);
    await expect(choices.last()).toHaveAttribute("data-value", "other");
    // The focus is on the first choice, and nothing picked offers Skip.
    await expect(choices.first().locator("input")).toBeFocused();
    await expect(panel.getByTestId("setup-skip")).toBeVisible();
    await expect(panel.getByTestId("setup-next")).toBeDisabled();
    await shot(window, "setup-work-en-1440");

    const pick = (value: string) =>
      panel.locator(`[data-testid="setup-work"][data-value="${value}"] input`);
    // Every choice is a pick of its own: Something else sits beside another.
    await pick("legal").check();
    await pick("meetings").check();
    await expect(panel.getByTestId("setup-progress-step")).toHaveText([
      "Your work",
      "Your AI",
      "Meetings",
    ]);
    await pick("meetings").uncheck();
    await expect(panel.getByTestId("setup-progress-step")).toHaveCount(2);
    await pick("other").check();
    await expect(pick("legal")).toBeChecked();
    await pick("other").uncheck();
    await pick("research").check();
    await expect(pick("legal")).toBeChecked();
    await expect(panel.getByTestId("setup-work-sent")).toHaveText(
      "Sent with no name and no files, to help us decide what to build.",
    );
    await expect(panel.getByTestId("setup-skip")).toHaveCount(0);
    await expect(panel.getByTestId("setup-work-dont-send")).toHaveText("Continue without sending");
    await expect(panel.getByTestId("setup-next")).toHaveText("Send and continue");
    await shot(window, "setup-work-picked-en-1440");
    await panel.getByTestId("setup-next").click();

    // Sent once by itself, holding only which kinds were picked; usage data stays off.
    await expect
      .poll(() => posthog.events().filter((each) => each.event === "work_picked"), {
        timeout: 15_000,
      })
      .toHaveLength(1);
    const [sent] = posthog.events().filter((each) => each.event === "work_picked");
    expect(sent?.properties).toMatchObject({
      finance: false,
      legal: true,
      research: true,
      reports: false,
      meetings: false,
      other: false,
    });
    const privacy = await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.getPrivacySettings(),
    );
    expect(privacy.usageData.enabled).toBe(false);

    // Back on the first step, the picks went already: it only continues.
    await (await atStep(window, "ai")).getByTestId("setup-back").click();
    const again = await atStep(window, "work");
    await expect(pick("legal")).toBeChecked();
    await expect(again.getByTestId("setup-next")).toHaveText("Continue");
    await expect(again.getByTestId("setup-work-dont-send")).toHaveCount(0);
    await expect(again.getByTestId("setup-work-sent")).toHaveCount(0);
    await again.getByTestId("setup-next").click();

    await skipAiAndFinish(window);
    // The first pick's example is in front (#3791), and both examples are listed in All, its first.
    await expectExampleInFront(window, "contracts");
    await expect(frontMindName(window)).toHaveText(EXAMPLE_SETS.contracts.en.title);
    await expect(window.getByTestId("example-line")).toContainText("Add your own files");
    expect((await bridge(window).settings()).device).toMatchObject({
      work: ["legal", "research"],
      setupFinished: true,
    });
    await shot(window, "after-setup-legal-en-1440");
    await openAll(window);
    await expect(exampleRow(window).getByTestId("all-open")).toHaveText([
      EXAMPLE_SETS.contracts.en.title,
      EXAMPLE_SETS.papers.en.title,
    ]);
    expect(posthog.events().map((each) => each.event)).toEqual(["work_picked"]);
  } finally {
    await posthog.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  // protects=each way on that sends or keeps nothing does so: Continue without sending sends no pick, Get a key opens the service's own page, and Set up when I record leaves a typed key unsaved; fails_when=a pick reaches PostHog, the link leads elsewhere or nowhere, or the key or the route is kept; no_claim=the service's page.
  test(`Continue without sending, Get a key and Set up when I record (${language})`, async () => {
    test.setTimeout(120_000);
    const posthog = await startFakePostHog();
    try {
      const window = await launch({ usageData: { host: posthog.host } }, 1024);
      const running = app;
      if (!running) throw new Error("The app isn't running.");
      await interceptOpenExternal(running);
      await bridge(window).setLanguage(language);
      const work = await atStep(window, "work");
      await work.locator('[data-testid="setup-work"][data-value="meetings"] input').check();
      await capture(window, `work-picked-${language}`);
      await pointAndClick(window, work.getByTestId("setup-work-dont-send"));
      await (await atStep(window, "ai")).getByTestId("setup-skip").click();

      const meetings = await atStep(window, "meetings");
      await pointAndClick(
        window,
        meetings.getByRole("link", { name: translate(language, "meetings.key.get") }),
      );
      await expect.poll(async () => (await urlsOpened(running)).length).toBe(1);
      expect((await urlsOpened(running))[0]).toMatch(/^https:\/\/([\w-]+\.)*soniox\.com\//);
      await acceptPlainTextKeys(window, meetings);
      const service = meetings.getByTestId("setup-transcription-service");
      await service.selectOption("deepgram");
      await expect(service).toHaveValue("deepgram");
      await expect(meetings.getByTestId("setup-cloud")).toContainText("Deepgram");
      await meetings.getByTestId("setup-transcription-key").fill("sk-fake-12345");
      await capture(window, `meetings-key-${language}`);
      await pointAndClick(window, meetings.getByTestId("setup-skip"));
      await expect(panelOf(window)).toHaveCount(0);

      expect((await bridge(window).settings()).device).toMatchObject({
        work: ["meetings"],
        setupFinished: true,
        transcriptionRoute: null,
      });
      expect(
        await window.evaluate(async () => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const { services } = await core.listTranscriptionServices();
          return services.filter((each) => each.hasKey);
        }),
      ).toEqual([]);
      await flushUsageData(running);
      expect(posthog.events()).toEqual([]);
    } finally {
      await posthog.close();
    }
  });
}

// protects=Skip on every step reaches the credit paper with nothing set up, a setup quit halfway returns to the same step, a finished one never shows again, and ⌘J with no AI connected leads to Connect your AI, with no assistant column (#3819, #3767); fails_when=a step sets something up when skipped, the example is made before the end, the setup loses its step or shows again once ended, or ⌘J opens the assistant; no_claim=Connect your AI's own page.
test("Skip on every step: nothing set, the setup gone for good, and ⌘J leads to Connect your AI", async () => {
  test.setTimeout(120_000);
  let window = await launch();
  await (await atStep(window, "work")).getByTestId("setup-skip").click();
  await atStep(window, "ai");
  // Quit halfway: nothing was made, and the next launch returns to the Your AI step (#3819).
  expect(
    await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMinds(),
    ),
  ).toEqual([]);
  await app?.close();
  window = await launch();
  await atStep(window, "ai");
  await skipAiAndFinish(window);

  await expectExampleInFront(window, "credit");
  await expect(frontMindName(window)).toHaveText(EXAMPLE_SETS.credit.en.title);
  // With no AI connected and no model, the example's foot says how to ask (#3791).
  await expect(window.getByTestId("note-ask-no-ai")).toHaveText(/Connect your AI to ask/);
  const { device, user } = await bridge(window).settings();
  expect(device).toMatchObject({ work: [], setupFinished: true, transcriptionRoute: null });
  expect(user.chatModel).toBeNull();

  const show = window.getByTestId("example-show-mismatch");
  await show.click();
  await window.getByTestId("claim-card").getByTestId("claim-correct").click();
  await expect(show).toHaveCount(0);
  await expect(window.getByTestId("example-add-own")).toBeVisible();

  // ⌘J with no AI app connected focuses Connect your AI, and no assistant opens (#3819, #3767).
  await window.getByTestId("mind-editor").click();
  await window.keyboard.press("ControlOrMeta+j");
  await expect(window.getByTestId("note-ask-connect")).toBeFocused();
  await expect(window.getByTestId("assistant")).toBeHidden();

  await app?.close();
  window = await launch();
  await expect(window.getByTestId("plus-menu")).toBeVisible();
  await expect(setupOf(window)).toHaveCount(0);
});

// protects=an earlier install left on Meetings without picking it resumes on the last relevant step; fails_when=the panel has no current step or still asks about transcription
test("a saved Meetings step only resumes for people who picked Meetings", async () => {
  const window = await launch();
  await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.saveFirstRunProgress({
      step: "meetings",
      work: ["legal"],
    }),
  );
  await window.reload();
  const ai = await atStep(window, "ai");
  await ai.getByTestId("setup-back").click();
  const work = await atStep(window, "work");
  await expect(work.locator('[data-testid="setup-work"][data-value="legal"] input')).toBeChecked();
  await chooseMeetings(window);
  await (await atStep(window, "ai")).getByTestId("setup-skip").click();
  await atStep(window, "meetings");
  await window.reload();
  const meetings = await atStep(window, "meetings");
  await expect(meetings.getByTestId("setup-progress-step")).toHaveCount(3);
});

// protects=the Meetings step leads with Cloud, folds where audio goes and hourly cost behind Details, shows one main "Set up when I record" button when no key is typed (#3893, #3536), switches to Finish beside quiet skip once a key is typed/added or On this computer is chosen, and suppresses stray focus rings until Tab in English and Chinese; fails_when=a duplicate skip button or Finish shows with an empty key, Details fails to toggle CloudLine + price, empty key doesn't pass cleanly, saved key/local doesn't keep choice, or a focus ring shows at launch/mouse entry or stays hidden after Tab; no_claim=the first recording's sheet (firstRecording.spec.ts).
test("Meetings step: quiet Details fold, single button on empty key, Finish on key/local, and quiet focus ring (en & zh-CN)", async () => {
  test.setTimeout(180_000);
  const window = await launch();

  // Launch (Work step): DOM focus lands on the first checkbox with no stray blue ring until Tab.
  const work = await atStep(window, "work");
  const firstWork = work.getByTestId("setup-work").first().locator("input");
  await expect(firstWork).toBeFocused();
  await expect(work).toHaveAttribute("data-quiet-focus", "true");
  expect(await firstWork.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");
  await window.keyboard.press("Tab");
  await expect(work).not.toHaveAttribute("data-quiet-focus");
  const afterWorkTab = await window.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (!active) return null;
    const style = getComputedStyle(active);
    return { style: style.outlineStyle, width: style.outlineWidth };
  });
  expect(afterWorkTab).toEqual({ style: "solid", width: "2px" });

  // Mouse entry into Meetings keeps DOM focus on Cloud radio without a stray focus ring until Tab.
  // A Linux CI runner has no keyring, so accept plain-text keys before mounting the key field.
  await acceptPlainTextKeys(window);
  await chooseMeetings(window);
  await (await atStep(window, "ai")).getByTestId("setup-skip").click();
  const meetings = await atStep(window, "meetings");
  const cloudRadio = meetings.getByTestId("setup-transcription").first().locator("input");
  await expect(cloudRadio).toBeChecked();
  await expect(cloudRadio).toBeFocused();
  await expect(meetings.getByTestId("setup-transcription-key")).toBeVisible();
  await expect(meetings).toHaveAttribute("data-quiet-focus", "true");
  expect(await cloudRadio.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");
  await window.keyboard.press("Tab");
  await expect(meetings).not.toHaveAttribute("data-quiet-focus");
  await window.keyboard.press("Shift+Tab");
  await expect(cloudRadio).toBeFocused();
  expect(
    await cloudRadio.evaluate((el) => {
      const style = getComputedStyle(el);
      return { style: style.outlineStyle, width: style.outlineWidth };
    }),
  ).toEqual({ style: "solid", width: "2px" });

  for (const language of ["en", "zh-CN"] as const) {
    await bridge(window).setLanguage(language);
    const later = language === "en" ? "Set up when I record" : "录制时再设置";
    const finish = language === "en" ? "Finish" : "完成";
    const detailsLabel = language === "en" ? "Details" : "详情";

    // Cloud default with empty key -> one main button "Set up when I record", no duplicate skip.
    await expect(meetings.getByTestId("setup-transcription").first()).toHaveAttribute(
      "data-value",
      "cloud",
    );
    await expect(cloudRadio).toBeChecked();
    const keyField = meetings.getByTestId("setup-transcription-key");
    await expect(keyField).toHaveValue("");
    await expect(meetings.getByTestId("setup-keys-stay")).toBeVisible();
    await expect(meetings.getByTestId("setup-skip")).toHaveCount(0);
    await expect(meetings.getByTestId("setup-next")).toHaveText(later);
    await expect(meetings.getByTestId("setup-next")).toBeEnabled();

    // Audio line stays hidden until a key is entered, then Details folds closed by default.
    await expect(meetings.getByTestId("setup-transcription-summary")).toHaveCount(0);
    await expect(meetings.getByTestId("setup-transcription-details")).toHaveCount(0);

    // Key typed: switches to Finish + quiet skip and reveals audio line; stray char disables Finish; clearing resets.
    await keyField.fill("sk-fake-12345");
    await expect(meetings.getByTestId("setup-next")).toHaveText(finish);
    await expect(meetings.getByTestId("setup-next")).toBeEnabled();
    await expect(meetings.getByTestId("setup-skip")).toHaveText(later);
    await expect(meetings.getByTestId("setup-transcription-summary")).toContainText(
      language === "en"
        ? "Audio goes to Soniox while you record."
        : "录音期间，音频会发送给 Soniox。",
    );
    const toggle = meetings.getByTestId("setup-transcription-details");
    await expect(toggle).toHaveText(detailsLabel);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(meetings.getByTestId("setup-transcription-sends")).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const sends = meetings.getByTestId("setup-transcription-sends");
    await expect(sends).toBeVisible();
    await expect(sends).toContainText(language === "en" ? "Words to know" : "要识别的词");
    await expect(sends).toContainText(language === "en" ? "About $0.12 an hour" : "约每小时 $0.12");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(meetings.getByTestId("setup-transcription-sends")).toHaveCount(0);
    await keyField.fill("sk-bad🔑");
    await expect(meetings.getByTestId("setup-next")).toHaveText(finish);
    await expect(meetings.getByTestId("setup-next")).toBeDisabled();
    await expect(meetings.getByTestId("setup-skip")).toBeEnabled();
    await keyField.fill("");
    await expect(meetings.getByTestId("setup-transcription-summary")).toHaveCount(0);
    await expect(meetings.getByTestId("setup-skip")).toHaveCount(0);
    await expect(meetings.getByTestId("setup-next")).toHaveText(later);
    await expect(meetings.getByTestId("setup-next")).toBeEnabled();

    // On this computer: hides cloud key/Details and shows Finish beside quiet skip.
    const localRadio = meetings
      .locator('[data-testid="setup-transcription"][data-value="local"]')
      .locator("input");
    await localRadio.check();
    await expect(meetings.getByTestId("setup-cloud")).toHaveCount(0);
    await expect(meetings.getByTestId("setup-next")).toHaveText(finish);
    await expect(meetings.getByTestId("setup-next")).toBeEnabled();
    await expect(meetings.getByTestId("setup-skip")).toHaveText(later);
    await cloudRadio.check();
    await expect(meetings.getByTestId("setup-skip")).toHaveCount(0);
    await expect(meetings.getByTestId("setup-next")).toHaveText(later);
  }

  // Empty-key pass ends setup cleanly with transcriptionRoute: null (#3536, #3893).
  await meetings.getByTestId("setup-next").click();
  await expect(panelOf(window)).toHaveCount(0);
  expect((await bridge(window).settings()).device).toMatchObject({
    setupFinished: true,
    transcriptionRoute: null,
  });
});

// protects=with a cloud transcription key already added or On this computer chosen, Finish keeps the chosen transcription route and leaves quiet skip alongside it (#3893); fails_when=a saved key doesn't show Finish or Details, or Finish doesn't save the route; no_claim=network key checks.
test("Meetings step: saved key and On this computer keep the choice on Finish", async () => {
  test.setTimeout(150_000);
  // Saved cloud transcription key (no built-in chat model) -> WorksRow + Details fold + Finish keeps "soniox".
  const firstWindow = await launch();
  await acceptPlainTextKeys(firstWindow);
  await firstWindow.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await core.setTranscriptionKey({ route: "soniox", apiKey: "soniox-test-key" });
  });
  await assertNoBuiltInChatModel(firstWindow);
  await chooseMeetings(firstWindow);
  await (await atStep(firstWindow, "ai")).getByTestId("setup-skip").click();
  const saved = await atStep(firstWindow, "meetings");
  await expect(saved.getByTestId("setup-transcription-works")).toBeVisible();
  await expect(saved.getByTestId("setup-transcription-key")).toHaveCount(0);
  await expect(saved.getByTestId("setup-transcription-summary")).toContainText(
    "Audio goes to Soniox while you record.",
  );
  await expect(saved.getByTestId("setup-transcription-sends")).toHaveCount(0);
  await expect(saved.getByTestId("setup-skip")).toHaveText("Set up when I record");
  await expect(saved.getByTestId("setup-next")).toHaveText("Finish");
  await saved.getByTestId("setup-next").click();
  await expect(panelOf(firstWindow)).toHaveCount(0);
  expect((await bridge(firstWindow).settings()).device).toMatchObject({
    setupFinished: true,
    transcriptionRoute: "soniox",
  });
  await closeApp();

  // Choosing On this computer and pressing Finish saves "local".
  const secondDir = await createDataFolder();
  const prevDir = dataDir;
  dataDir = secondDir;
  try {
    const secondWindow = await launch();
    await chooseMeetings(secondWindow);
    await (await atStep(secondWindow, "ai")).getByTestId("setup-skip").click();
    const localStep = await atStep(secondWindow, "meetings");
    await localStep
      .locator('[data-testid="setup-transcription"][data-value="local"] input')
      .check();
    await expect(localStep.getByTestId("setup-next")).toHaveText("Finish");
    await localStep.getByTestId("setup-next").click();
    await expect(panelOf(secondWindow)).toHaveCount(0);
    expect((await bridge(secondWindow).settings()).device).toMatchObject({
      setupFinished: true,
      transcriptionRoute: "local",
    });
  } finally {
    await closeApp();
    dataDir = prevDir;
    await removeDataFolder(secondDir);
  }
});

// protects=Settings › AI with nothing set up leads with Your AI (its line, then the agents to connect) at 900 and 1,440, in English and Chinese, lists no job that needs a model (#3645), and offers no way to set up a model in IncarnaMind, neither a row nor ⌘K's Set up step by step (#3767); fails_when=a job that needs a model is listed, the Use a model in IncarnaMind row shows, or ⌘K offers the steps; no_claim=the add sheet itself (aiSettings.spec.ts).
test("Settings › AI with nothing set: Your AI, and no way to set up a model in IncarnaMind", async () => {
  test.setTimeout(120_000);
  const { app: launched, window } = await launchApp(dataDir, { ...STAND_INS, examples: true });
  app = launched;
  await assertNoBuiltInChatModel(window);
  await openExample(window);
  const settings = await openSettings(window, "ai");
  for (const [language, width] of [
    ["en", 1440],
    ["en", 900],
    ["zh-CN", 900],
    ["zh-CN", 1440],
  ] as const) {
    await setWindowSize(launched, window, width, 900);
    await bridge(window).setLanguage(language);
    await expect(settings.getByTestId("ai-lede")).toHaveText(
      language === "en"
        ? "Let the AI tool you use read your Documents."
        : "让你常用的 AI 工具读取你的文档。",
    );
    await expect(settings.getByTestId("agents-list")).toBeVisible();
    await expect(settings.getByTestId("ai-use-model-open")).toHaveCount(0);
    await expect(
      settings.getByText(
        language === "en" ? "Use a model in IncarnaMind" : "在 IncarnaMind 里用一个模型",
      ),
    ).toHaveCount(0);
    await expect(settings.getByTestId("model-default-row-chatModel")).toHaveCount(0);
    await expect(settings.getByTestId("web-search-settings")).toHaveCount(0);
    await expect(settings.getByTestId("check-writes-settings")).toContainText(
      language === "en" ? "Check what your own AI writes" : "自动核对你自己的 AI 写入的内容",
    );
    await shot(window, `settings-ai-empty-${language}-${width}`);
  }
  await bridge(window).setLanguage("en");
  await window.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  expect(await paletteOffers(window, "settings.setUpStepByStep", "Set up step by step")).toBe(0);
  expect(await paletteOffers(window, "settings.addProvider", "Add an account or key")).toBe(0);
});

// protects=the setup holds its layout at 900 and 1,440 px, in English and Chinese, light and dark: one panel, no sideways scroll, the title where it was from step to step and the foot's buttons in view; fails_when=the panel overflows the window, the foot covers the last choices, the title moves between steps, or a button is cut off; no_claim=the steps' behaviour, tested above.
test("the setup holds at 900 and 1,440 px, in English and Chinese, light and dark", async () => {
  test.setTimeout(180_000);
  const window = await launch();
  for (const [language, appearance] of [
    ["en", "light"],
    ["zh-CN", "light"],
    ["zh-CN", "dark"],
    ["en", "dark"],
  ] as const) {
    await bridge(window).setLanguage(language);
    await bridge(window).setAppearance(appearance);
    for (const [width, height] of [
      [900, 560],
      [900, 900],
      [1440, 900],
    ] as const) {
      await setWindowSize(app as ElectronApplication, window, width, height);
      const tops: number[] = [];
      for (const step of ["work", "ai", "meetings"]) {
        const panel = await atStep(window, step);
        const fits = await window.evaluate(
          () => document.documentElement.scrollWidth <= globalThis.innerWidth,
        );
        expect(fits, `${language} ${appearance} ${width} ${step}`).toBe(true);
        // With no AI app found, Your AI's way on is Set up later (#3791).
        const wayOn = panel.getByTestId(step === "ai" ? "setup-skip" : "setup-next");
        await expect(wayOn).toBeInViewport();
        tops.push((await panel.locator("#setup-title").boundingBox())?.y ?? -1);
        await shot(window, `setup-${step}-${language}-${appearance}-${width}x${height}`);
        if (step === "work") {
          const last = panel.getByTestId("setup-work").last();
          await expect(last).toBeInViewport({ ratio: 1 });
          const bottom = await last.evaluate((tile) => tile.getBoundingClientRect().bottom);
          const foot = await panel
            .getByTestId("setup-foot")
            .evaluate((el) => el.getBoundingClientRect().top);
          expect(bottom, `${language} ${appearance} ${width}x${height}`).toBeLessThanOrEqual(foot);
          await chooseMeetings(window);
        }
        if (step === "ai") await panel.getByTestId("setup-skip").click();
      }
      expect(new Set(tops).size, `${language} ${appearance} ${width}`).toBe(1);
      // Back to the first step for the next size.
      for (let at = 0; at < 2; at++) await panelOf(window).getByTestId("setup-back").click();
    }
  }
});
