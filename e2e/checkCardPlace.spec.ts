import { expect, test } from "@playwright/test";
import {
  checkCard,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  newMind,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim } from "./ownAiStandIn";

/*
 * A check card that opens with only its title opens down from where the Note's Check button sits,
 * at the Note's top right (#3677, #3794), inside the window, at the smallest window height the app
 * allows (wide and narrow). Runs on the User's own AI stand-in with no built-in model (#4256).
 */

let dataDir: string;
let bin: string;
let home: string;
let scenario: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  bin = await createDataFolder();
  home = await createDataFolder();
  scenario = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(bin);
  await removeDataFolder(home);
  await removeDataFolder(scenario);
});

for (const language of ["en", "zh-CN"] as const) {
  for (const [label, width] of [
    ["wide", 1440],
    ["narrow", 900],
  ] as const) {
    test(`a title-only card opens below the Note's Check button at the smallest window height (${label}, ${language})`, async () => {
      test.setTimeout(120_000);
      const claudeBin = await installOwnAiDriverShim(bin);
      const { app, window } = await launchApp(dataDir, {
        home,
        ownAi: claudeBin,
        extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
      });
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, width, 560);
      await newMind(window);
      const pane = await window.getByTestId("card").boundingBox();
      if (!pane) throw new Error("The Note's pane isn't drawn.");

      // An empty Note has no sentence to check: the card holds only its title, and the Check
      // button's place at the Note's top right is the room it opens from.
      const card = await checkCard(window);
      await motionSettled(window);
      const [shown, place] = await Promise.all([
        card.boundingBox(),
        window.locator(".note-check-frame").boundingBox(),
      ]);
      if (!shown || !place) throw new Error("The card or the Check button's place isn't drawn.");
      await test.info().attach(`pane-${label}-${language}`, {
        body: JSON.stringify({ pane: pane.height, card: shown, place }),
        contentType: "application/json",
      });
      expect(pane.height, "the pane is the smallest the app allows").toBeLessThan(560);
      expect(shown.y, "the card is below the Check button's place").toBeGreaterThanOrEqual(
        place.y + place.height - 0.5,
      );
      expect(shown.y + shown.height, "and inside the window").toBeLessThanOrEqual(560);
      await app.close();
    });
  }
}
