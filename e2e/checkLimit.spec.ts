import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  markShownFor,
  motionSettled,
  newMind,
  openCardMenu,
  pointAt,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim } from "./ownAiStandIn";

/*
 * A Supported sentence's check card says what a check can miss (#1927): runs on
 * the User's own AI stand-in with no built-in model (#4256).
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const TIDES = buildPdf([
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
]);

const SENTENCES = {
  supported: "Spring tides happen at new and full moon.",
  unsupported: "Penguins nest on the harbour cliffs.",
  contradicted: "Harbours publish the times of high water every 6 months.",
} as const;

const SIZES = { narrow: [900, 800], wide: [1440, 900] } as const;

let dataDir: string;
let sources: string;
let bin: string;
let home: string;
let scenario: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  bin = await createDataFolder();
  home = await createDataFolder();
  scenario = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(bin);
  await removeDataFolder(home);
  await removeDataFolder(scenario);
});

const marks = (window: Page) => window.getByTestId("claim-mark");

for (const language of ["en", "zh-CN"] as const) {
  test(`a Supported card says the check can miss a change of obligation, and the line fits (${language})`, async () => {
    test.setTimeout(180_000);
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    const claudeBin = await installOwnAiDriverShim(bin);
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: claudeBin,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, ...SIZES.narrow);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    const sentences = [SENTENCES.supported, SENTENCES.unsupported, SENTENCES.contradicted];
    await window.keyboard.type(sentences.join(" "));
    const line = editor.locator(":scope > p").first();
    await expect(line).toHaveText(sentences.join(" "));
    await checkNote(window);
    await expect(marks(window)).toHaveCount(3, { timeout: 30_000 });
    const checkPopover = window.getByTestId("check-card");
    if (await checkPopover.isVisible()) {
      await window.keyboard.press("Escape");
      await expect(checkPopover).toBeHidden();
    }

    const card = window.getByTestId("claim-card");
    const limit = card.getByTestId("claim-limit");
    const supported = marks(window).and(window.locator('[data-check="supported"]'));
    const contradicted = marks(window).and(window.locator('[data-check="contradicted"]'));
    const unsupported = marks(window).and(window.locator('[data-check="unsupported"]'));
    await expect(supported).toHaveCount(1);

    for (const [size, [width, height]] of Object.entries(SIZES)) {
      if (size === "wide") await setWindowSize(app, window, width, height);
      await markShownFor(window, supported);
      await pointAt(window, supported);
      await expect(card.getByTestId("claim-badge")).toHaveText(
        translate(language, "claim.state.supported"),
      );
      // What a check can miss is said where the check is explained: About this check (#2869).
      await expect(limit).toHaveCount(0);
      const menu = await openCardMenu(window, card);
      await expect(menu.getByTestId("claim-checked-in")).toBeVisible();
      await expect(limit).toHaveText(translate(language, "claim.limit"));
      const box = await limit.boundingBox();
      const menuBox = await menu.boundingBox();
      const cardBox = await card.boundingBox();
      if (!box || !menuBox || !cardBox)
        throw new Error("The line, its menu or its card isn't drawn.");
      expect(box.x).toBeGreaterThanOrEqual(menuBox.x);
      expect(box.x + box.width).toBeLessThanOrEqual(menuBox.x + menuBox.width + 1);
      expect(box.y + box.height).toBeLessThanOrEqual(menuBox.y + menuBox.height);
      for (const each of [menuBox, cardBox]) {
        expect(each.x).toBeGreaterThanOrEqual(0);
        expect(each.x + each.width).toBeLessThanOrEqual(width);
        expect(each.y).toBeGreaterThanOrEqual(0);
        expect(each.y + each.height).toBeLessThanOrEqual(height);
      }
      expect(await limit.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
      expect(await window.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      await screenshot(window, `claim-limit-${language}-${width}`);
      await window.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
    }

    await pointAt(window, contradicted);
    await expect(card.getByTestId("claim-badge")).toHaveText(
      translate(language, "claim.state.contradicted"),
    );
    await openCardMenu(window, card);
    await expect(limit).toHaveCount(0);
    await window.keyboard.press("Escape");
    await expect(card.getByTestId("check-actions")).toBeHidden();
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);

    await pointAt(window, unsupported);
    await expect(card.getByTestId("claim-badge")).toHaveText(
      translate(language, "claim.state.notFound"),
    );
    await openCardMenu(window, card);
    await expect(limit).toHaveCount(0);
  });
}
