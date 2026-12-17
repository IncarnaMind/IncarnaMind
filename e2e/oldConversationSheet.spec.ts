import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { buildPdf } from "../tests/helpers/pdf";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  askInAssistant,
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  frontMind,
  launchApp,
  openPageMenu,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideToHandle,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
  { lines: ["Tide tables", "Harbours publish the times of high water every year."] },
]);

let dataDir: string;
let sources: string;
let app: ElectronApplication | null = null;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

async function shot(window: Page, name: string): Promise<void> {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await window.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
}

async function setAppearance(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(async (theme) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance: theme } });
  }, appearance);
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

/** Nothing of the retired assistant panel is mounted or reserving space. */
async function noOldAssistant(window: Page): Promise<void> {
  await expect(window.getByTestId("assistant")).toHaveCount(0);
  await expect(window.getByTestId("assistant-rail")).toHaveCount(0);
  await expect(window.getByTestId("assistant-resize")).toHaveCount(0);
  await expect(window.getByTestId("workbench-gap")).toHaveCount(0);
}

/** Verifies the open sheet stays strictly read-only and never leaks model names or ask controls. */
async function expectStrictlyReadOnly(
  window: Page,
  modelFragments: readonly string[],
): Promise<void> {
  const sheet = window.getByTestId("old-conversation-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.locator("textarea, input")).toHaveCount(0);
  await expect(sheet.getByTestId("answer-regenerate")).toHaveCount(0);
  await expect(sheet.getByTestId("citation-regenerate")).toHaveCount(0);
  await expect(sheet.getByTestId("citation-check-again")).toHaveCount(0);
  await expect(sheet.getByTestId("answer-search-all")).toHaveCount(0);
  await expect(sheet.getByTestId("answer-error")).toHaveCount(0);
  await expect(sheet.getByTestId("composer-input")).toHaveCount(0);
  const text = (await sheet.textContent()) ?? "";
  for (const fragment of modelFragments) {
    if (fragment) expect(text.toLowerCase()).not.toContain(fragment.toLowerCase());
  }
  await noOldAssistant(window);
}

test("old assistant conversations open in a plain read-only sheet from ⌘K and Note origins across profiles, languages, themes and widths (#4273)", async () => {
  test.setTimeout(180_000);

  // Seed a profile with two old conversations (one long and scrollable) and a Note holding an Answer Block.
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const seeded = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  app = seeded.app;
  const wSeed = seeded.window;
  await setWindowSize(seeded.app, wSeed, 1440, 900);
  await connectLocalChatModel(wSeed);
  await addDocuments(wSeed, [join(sources, "Tides.pdf")]);

  const modelFragments = await wSeed.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const providers = await bridge.listChatProviders();
    const settings = await bridge.getSettings();
    return [
      settings.user.chatModel?.modelId ?? "",
      ...providers.flatMap((provider) => [
        provider.service?.name ?? "",
        provider.catalogId ?? "",
        provider.kind,
      ]),
    ].filter(Boolean);
  });

  // Conversation 1: verified Citation, then Write as note so a Note holds a Block with conversation origin.
  const firstAnswer = await askInAssistant(wSeed, "When do spring tides happen?");
  await expect(firstAnswer.getByTestId("citation-chip").first()).toHaveAttribute(
    "data-check",
    "found",
  );
  await pointAndClick(wSeed, firstAnswer.getByTestId("answer-write-note"));
  await expect(frontMind(wSeed)).toBeVisible();
  const noteId = (await frontMind(wSeed).getAttribute("data-mind-id")) ?? "";
  expect(noteId).not.toBe("");

  // Conversation 2: six turns so the read-only sheet overflows vertically and scrolls.
  await wSeed.keyboard.press("ControlOrMeta+Shift+o");
  await expect(wSeed.getByTestId("assistant-empty")).toBeVisible();
  const longQuestions = [
    "What raises tidal bulges on Earth?",
    "How often do harbours publish tide tables?",
    "Which lunar phases align with spring tides?",
    "How do tide tables help coastal navigation?",
    "What happens to water levels at new moon?",
    "Why do harbours revise annual tide schedules?",
  ];
  for (const question of longQuestions) {
    await askInAssistant(wSeed, question);
  }
  await seeded.app.close();
  app = null;

  // Relaunch in normal production mode (no testAssistantPanel switch).
  const launched = await launchApp(dataDir, { fakeChat: true });
  app = launched.app;
  const window = launched.window;
  await setWindowSize(launched.app, window, 1280, 820);
  await noOldAssistant(window);

  const layoutBefore = await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return JSON.stringify(await bridge.getLayout("main"));
  });
  const tabCountBefore = await window.locator('[role="tab"]').count();

  // 1. ⌘K finds both old conversations by title and by matching line, with no Ask row.
  const openPalette = async (query: string) => {
    await window.keyboard.press("ControlOrMeta+k");
    const search = window.getByTestId("palette-search");
    await expect(search).toBeVisible();
    await search.fill(query);
  };

  await openPalette("spring tides");
  const convGroup = window.locator('[data-testid="palette-group"][data-group="conversations"]');
  await expect(convGroup).toBeVisible();
  await expect(convGroup).toContainText("When do spring tides happen");
  const saidGroup = window.locator('[data-testid="palette-group"][data-group="conversationText"]');
  await expect(saidGroup).toBeVisible();
  await expect(window.locator('[data-testid="palette-group"][data-group="ask"]')).toHaveCount(0);

  // Open Conversation 1 via keyboard from ⌘K.
  const convOption = convGroup.getByTestId("palette-item").first();
  await pointAndClick(window, convOption);
  const sheet = window.getByTestId("old-conversation-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("old-conversation-title")).toContainText(
    "When do spring tides happen",
  );
  await expect(sheet.getByTestId("old-conversation-readonly")).toHaveText(
    "Earlier conversation · Read only",
  );
  await expect(sheet.getByTestId("old-conversation-question")).toContainText(
    "When do spring tides happen?",
  );
  await expect(sheet.getByTestId("old-conversation-answer")).toContainText("Your Documents");
  await expectStrictlyReadOnly(window, modelFragments);

  // Opening the sheet creates no tab and leaves the saved layout untouched.
  expect(await window.locator('[role="tab"]').count()).toBe(tabCountBefore);
  const layoutWhileOpen = await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return JSON.stringify(await bridge.getLayout("main"));
  });
  expect(layoutWhileOpen).toBe(layoutBefore);

  // 2. Citations show their card cleanly inside the sheet (no regenerate/check-again/model name)
  //    and open the Document at the Passage, closing the sheet.
  const chip = sheet.getByTestId("citation-chip").first();
  await expect(chip).toHaveAttribute("data-check", "found");
  await chip.hover();
  const citationCard = window.getByTestId("citation-card");
  await expect(citationCard).toBeVisible();
  await expect(citationCard.getByTestId("citation-regenerate")).toHaveCount(0);
  await expect(citationCard.getByTestId("citation-check-again")).toHaveCount(0);
  await citationCard.getByTestId("citation-menu").click();
  await expect(
    citationCard.getByTestId("citation-actions").getByTestId("answer.regenerate"),
  ).toHaveCount(0);
  await citationCard.getByTestId("citation-menu").click();
  const cardText = (await citationCard.textContent()) ?? "";
  for (const fragment of modelFragments) {
    if (fragment) expect(cardText.toLowerCase()).not.toContain(fragment.toLowerCase());
  }
  await pointAndClick(window, chip);
  await expect(sheet).toBeHidden();
  const viewer = window.getByRole("region", { name: "Document viewer" });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole("textbox", { name: "Page number" })).toHaveValue("2");
  await expect(viewer.getByRole("img", { name: /Citation 1: quote found, p\. 2/ })).toBeVisible({
    timeout: 10_000,
  });

  // 3. Long conversation found by title and matching line, scrolls, closes with Escape and Close button.
  await openPalette("tidal bulges");
  await expect(convGroup).toContainText("What raises tidal bulges on Earth");
  await expect(saidGroup).toBeVisible();
  await expect(window.locator('[data-testid="palette-group"][data-group="ask"]')).toHaveCount(0);
  await window.keyboard.press("Enter");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("old-conversation-title")).toContainText(
    "What raises tidal bulges on Earth",
  );
  await expect(sheet.getByTestId("old-conversation-question")).toHaveCount(longQuestions.length);
  await expect(sheet.getByTestId("old-conversation-answer")).toHaveCount(longQuestions.length);
  await expectStrictlyReadOnly(window, modelFragments);

  const log = sheet.getByTestId("old-conversation-log");
  const metrics = await log.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }));
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
  await log.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  expect(await log.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  // At least 24 px of breathing room after the last Answer at the foot of the thread.
  const bottomSpace = await log.evaluate((el) => {
    const lastAnswer = el.querySelector<HTMLElement>(
      '[data-testid="old-conversation-answer"]:last-of-type',
    );
    if (!lastAnswer) return 0;
    return Math.round(
      el.getBoundingClientRect().bottom - lastAnswer.getBoundingClientRect().bottom,
    );
  });
  expect(bottomSpace).toBeGreaterThanOrEqual(24);

  // Responsive & theme/locale verification + coordinator stills (en & zh-CN, light & dark, 900 & 1600 px + 1100 px).
  await log.evaluate((el) => {
    el.scrollTop = 0;
  });
  for (const language of ["en", "zh-CN"] as const) {
    await setLanguage(window, language);
    await expect(sheet.getByTestId("old-conversation-readonly")).toHaveText(
      language === "en" ? "Earlier conversation · Read only" : "较早的对话 · 只读",
    );
    for (const theme of ["light", "dark"] as const) {
      await setAppearance(window, theme);
      for (const width of [900, 1100, 1600] as const) {
        await setWindowSize(launched.app, window, width, 820);
        await expect(sheet).toBeVisible();
        await noOldAssistant(window);
        const box = await sheet.boundingBox();
        expect(box).not.toBeNull();
        if (box) {
          expect(Math.round(box.width)).toBe(760);
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
          expect(box.y).toBeGreaterThanOrEqual(0);
          expect(box.y + box.height).toBeLessThanOrEqual(821);
        }
        if (width === 900 || width === 1600) {
          await shot(window, `${language}-${theme}-${width}`);
        }
      }
    }
  }
  await setAppearance(window, "light");
  await setLanguage(window, "en");
  await setWindowSize(launched.app, window, 1280, 820);

  // Escape closes the sheet.
  await window.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  // Re-open via palette and close via the Close button.
  await openPalette("tidal bulges");
  await expect(convGroup).toContainText("What raises tidal bulges on Earth");
  await window.keyboard.press("Enter");
  await expect(sheet).toBeVisible();
  await pointAndClick(window, sheet.getByTestId("old-conversation-close"));
  await expect(sheet).toBeHidden();

  // 4. Note origins ("Open the source conversation" on Block and "This note's chat" in page ⋯) open Conversation 1.
  const verifyOriginsAndPalette = async () => {
    await openFromAllByKey(window, `mind:${noteId}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", noteId);
    const editor = window.getByTestId("mind-editor");
    const firstBlock = editor.locator(":scope > p").first();
    await (await slideToHandle(window, firstBlock)).click();
    const openSource = window.getByTestId("block.openSource");
    await expect(openSource).toHaveText("Open the source conversation");
    await pointAndClick(window, openSource);
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId("old-conversation-title")).toContainText(
      "When do spring tides happen",
    );
    await expect(sheet.getByTestId("old-conversation-answer").first()).toHaveAttribute(
      "data-sought",
      "true",
    );
    await expectStrictlyReadOnly(window, modelFragments);
    await window.keyboard.press("Escape");
    await expect(sheet).toBeHidden();

    const pageMenu = await openPageMenu(window);
    const openChat = pageMenu.getByTestId("mind.openChat");
    await expect(openChat).toHaveText("This note’s chat");
    await pointAndClick(window, openChat);
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId("old-conversation-title")).toContainText(
      "When do spring tides happen",
    );
    await expectStrictlyReadOnly(window, modelFragments);
    await window.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
  };

  // Profile A: with a model and no own AI.
  await verifyOriginsAndPalette();

  // Profile B: without a model and without own AI.
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    for (const provider of await bridge.listChatProviders()) {
      await bridge.deleteChatProvider(provider.id);
    }
  });
  await verifyOriginsAndPalette();

  // Profile C: without a model and WITH the User's own AI connected.
  await acceptPlainTextKeys(window);
  await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.setAgentsEnabled(true);
    await bridge.connectAgent({ name: "Claude", folderIds: [], propose: true });
  });
  await verifyOriginsAndPalette();
  await openPalette("spring tides");
  await expect(convGroup).toContainText("When do spring tides happen");
  await expect(saidGroup).toBeVisible();
  await expect(window.locator('[data-testid="palette-group"][data-group="ask"]')).toHaveCount(0);
  await window.keyboard.press("Escape");
});
