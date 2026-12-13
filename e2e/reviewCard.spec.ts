import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { paragraph, run, wordFile } from "../tests/helpers/word";
import {
  boxBottom,
  boxesOverlap,
  boxOf,
  boxRight,
  changeOnScreen,
  createDataFolder,
  dismissChatSetup,
  enterContent,
  importWordFile,
  launchApp,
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
  launchWithOwnAi,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * A change's review card (#1358, #1826): beside the change in the page's right margin when about
 * 300px are free there, and at the page's foot when there isn't, never over its change or the line
 * after it, at a narrow and a wide window, in English and Chinese. The scripted model rewrites the
 * two paragraphs as two short ones, so the first change is narrow enough for the margin and the
 * second, once its original shows, is as wide as the page.
 */

const SHORT = "Tides rise twice a day.";
const LONG =
  "The harbour office posts the times each week, and the boats leave on the morning tide when there is enough water over the bar to clear it, so the schedule moves with the moon rather than the clock.";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const scrolled = (window: Page) =>
  window.evaluate(() => document.querySelector(".mind-scroller")?.scrollTop ?? 0);

/**
 * A long redline: one paragraph-wide change Dana added near the end, too wide
 * to sit beside, and one short change just under it.
 */
function longRedline(): Buffer {
  const dana = 'w:author="Dana Kim" w:date="2026-10-03T10:00:00Z"';
  const clause = (index: number) =>
    paragraph(`Clause ${index}: the parties keep the schedule for the works.`);
  return wordFile({
    body: [
      ...Array.from({ length: 24 }, (_, index) => clause(index + 1)),
      paragraph(
        `${run("The Landlord insures the building. ")}<w:ins w:id="9" ${dana}>${run(
          "The Tenant must tell the Landlord of any damage at once, in writing, and the Landlord may inspect the works within ten working days.",
        )}</w:ins>`,
      ),
      paragraph(
        `${run("Clause 25: the parties keep the schedule")}<w:ins w:id="10" ${dana}>${run(
          " with written notice",
        )}</w:ins>${run(" for the works.")}`,
      ),
      ...Array.from({ length: 9 }, (_, index) => clause(index + 26)),
    ].join(""),
  });
}

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

test("a change's card sits in the margin beside it, or at the page's foot, never over the change or the next line, in English and Chinese at 900 and 1440", async () => {
  const scenarioDir = await createDataFolder();
  const { app, window } = await launchWithOwnAi(dataDir, {
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await enterContent(window);
    await window.keyboard.type(SHORT);
    await window.keyboard.press("Enter");
    await window.keyboard.type(LONG);
    await expect(editor.locator(":scope > p")).toHaveText([SHORT, LONG]);

    await writeOwnAiScenario(scenarioDir, {
      mode: "propose-existing",
      changes: [
        { paragraph: "¶1", text: "High water comes twice daily." },
        { paragraph: "¶2", text: "Sailings follow the lunar cycle." },
      ],
    });
    await askNoteOwnAi(window, "Rewrite the intro to be clearer");
    const inserts = editor.locator("ins.proposal-insert");
    await expect(inserts).toHaveCount(2);
    await pointAndClick(window, editor.getByTestId("change-was").nth(1));
    await expect(editor.locator("[data-original-shown]")).toHaveCount(1);
    const card = window.getByTestId("change-bar");

    for (const [width, language] of [
      [1440, "en"],
      [900, "en"],
      [1440, "zh-CN"],
      [900, "zh-CN"],
    ] as const) {
      await setWindowSize(app, window, width, 900);
      await setLanguage(window, language);
      const page = await boxOf(window.locator(".mind-tab-page:visible"));

      await inserts.nth(0).hover();
      await expect(card).toHaveAccessibleName(
        language === "en" ? "Change 1 of 2" : "第 1 处修订，共 2 处",
      );
      const beside = await changeOnScreen(editor, inserts.nth(0));
      const atFirst = await boxOf(card);
      expect(boxesOverlap(atFirst, beside.change)).toBe(false);
      expect(atFirst.x).toBeGreaterThanOrEqual(page.x);
      expect(boxRight(atFirst)).toBeLessThanOrEqual(boxRight(page) + 1);
      expect(boxBottom(atFirst)).toBeLessThanOrEqual(boxBottom(page) + 1);
      await screenshot(window, `review-card-margin-${language}-${width}`);

      // Move away from change 1 so a narrow card anchored under it closes before hovering change 2.
      await window.mouse.move(page.x + 8, page.y + 8);
      await expect(card).not.toHaveAccessibleName(
        language === "en" ? "Change 1 of 2" : "第 1 处修订，共 2 处",
      );

      await inserts.nth(1).hover();
      await expect(card).toHaveAccessibleName(
        language === "en" ? "Change 2 of 2" : "第 2 处修订，共 2 处",
      );
      const wide = await changeOnScreen(editor, inserts.nth(1));
      const atSecond = await boxOf(card);
      expect(boxesOverlap(atSecond, wide.change)).toBe(false);
      expect(atSecond.x).toBeGreaterThanOrEqual(page.x);
      expect(boxRight(atSecond)).toBeLessThanOrEqual(boxRight(page) + 1);
      expect(boxBottom(atSecond)).toBeLessThanOrEqual(boxBottom(page) + 1);
      await screenshot(window, `review-card-dock-${language}-${width}`);
    }
  } finally {
    await app.close();
    await removeDataFolder(scenarioDir);
  }
});

test("a docked card scrolls its change above it only while the cursor is in the change", async () => {
  const files = await createDataFolder();
  try {
    const { app, window } = await launchApp(dataDir, { home: files });
    await setWindowSize(app, window, 900, 900);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await importWordFile(app, window, files, "Long redline.docx", longRedline());
    const editor = window.getByTestId("mind-editor");
    const change = editor.locator("ins.proposal-theirs", { hasText: "ten working days" });
    await expect(editor.locator("ins.proposal-theirs")).toHaveCount(2);

    // The change at the page's foot: its card has nowhere to go but the foot, over it.
    await change.scrollIntoViewIfNeeded();
    const scroller = await boxOf(window.getByTestId("mind-scroller"));
    const below = boxBottom(scroller) - 30 - boxBottom(await boxOf(change));
    await window.mouse.move(scroller.x + scroller.width / 2, scroller.y + scroller.height / 2);
    await window.mouse.wheel(0, -below);
    await expect
      .poll(async () => boxBottom(scroller) - boxBottom(await boxOf(change)))
      .toBeLessThanOrEqual(60);

    // Only pointed at, nothing scrolls under the pointer.
    const before = await scrolled(window);
    await change.hover();
    const card = window.getByTestId("change-bar");
    await expect(card).toBeVisible();
    expect(await scrolled(window)).toBe(before);

    // Clicked, the cursor is in the change: the card stays clear of the change it explains (#3655).
    await pointAndClick(window, change);
    await expect.poll(async () => boxesOverlap(await boxOf(card), await boxOf(change))).toBe(false);
  } finally {
    await removeDataFolder(files);
  }
});

test("the card keeps its change while the pointer crosses another change to reach it", async () => {
  const files = await createDataFolder();
  try {
    const { app, window } = await launchApp(dataDir, { home: files });
    await setWindowSize(app, window, 900, 900);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await importWordFile(app, window, files, "Long redline.docx", longRedline());
    const editor = window.getByTestId("mind-editor");
    const wide = editor.locator("ins.proposal-theirs", { hasText: "ten working days" });
    const short = editor.locator("ins.proposal-theirs", { hasText: "with written notice" });
    await expect(short).toHaveCount(1);

    // The wide change in the page's upper half, its docked card at the foot, the short
    // change between them: reaching the card means crossing it.
    await wide.scrollIntoViewIfNeeded();
    const page = await boxOf(window.locator(".mind-tab-page:visible"));
    const middle = await boxOf(wide);
    await window.mouse.move(page.x + page.width / 2, page.y + page.height / 2);
    await window.mouse.wheel(0, middle.y + middle.height / 2 - (page.y + 140));
    await expect.poll(async () => (await boxOf(wide)).y).toBeLessThanOrEqual(page.y + 200);
    const card = window.getByTestId("change-bar");
    await wide.hover();
    await expect(card).toHaveAccessibleName("Change 1 of 2");
    expect(boxesOverlap(await boxOf(card), await boxOf(wide))).toBe(false);

    // Its Accept applies the change the card opened on.
    await pointAndClick(window, card.getByTestId("change-accept"));
    await expect(editor.locator("ins.proposal-theirs")).toHaveText([" with written notice"]);
    await expect(window.getByTestId("their-changes-count")).toHaveText("1 change from Dana Kim");
  } finally {
    await removeDataFolder(files);
  }
});
