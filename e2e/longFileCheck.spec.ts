import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { longSources, longTruth, longWord } from "../tests/helpers/longFiles";
import { openDocumentFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  linkFolderFromSidebar,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  launchWithOwnAi,
  writeOwnAiCheckConfig,
} from "./ownAiStandIn";

/*
 * Going through a long file's check (#5040), as a person does over two days: a report of about 80
 * pages with 40 places that need a look, at 1280 x 800. On the file, the card says where each place
 * is and keeps its buttons in view, the sentence's card says how far one is, and after a restart
 * the count goes on after the last place gone to. In the Note made from it, a decision opens the
 * next place with the focus on the card itself, Undo brings the decision's place back, and closing
 * the card by hand ends it.
 */

const REPORT = { en: "Review of fifteen waterworks", "zh-CN": "十五座水厂年度评估报告" } as const;
const PLACES = 40;
const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";

const claimCard = (window: Page) => window.getByTestId("claim-card");
const fileCard = (window: Page) => window.getByTestId("file-check-card");
const fileButton = (window: Page) => window.getByTestId("file-check").getByTestId("note-check");
const lookRow = (window: Page) => window.getByTestId("check-card").getByTestId("health-look");
const focusOnCard = (window: Page) =>
  window.evaluate(() => {
    const card = document.querySelector('[data-testid="claim-card"]');
    return card !== null && document.activeElement === card.closest("[popover]");
  });

for (const language of ["en", "zh-CN"] as const) {
  test(`goes through the places a long report's check found, ${language}`, async () => {
    test.setTimeout(420_000);
    const at = (place: number, count: number) => translate(language, "badge.at", { place, count });
    const root = await mkdtemp(join(tmpdir(), "incarnamind-long-file-"));
    const [sources, bin, scenario] = [join(root, "s"), join(root, "b"), join(root, "c")];
    await Promise.all([sources, bin, scenario].map((folder) => mkdir(folder)));
    await writeFile(join(sources, `${REPORT[language]}.docx`), longWord(language));
    for (const { name, text } of longSources(language)) await writeFile(join(sources, name), text);
    await writeOwnAiCheckConfig(scenario, { truth: longTruth(language) });
    const dataDir = await createDataFolder();
    const launch = async () =>
      launchWithOwnAi(dataDir, {
        ownAi: await installOwnAiDriverShim(bin),
        extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
      });
    let { app, window } = await launch();
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1280, 800);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await linkFolderFromSidebar(app, window, sources);
      await expectReadyDocuments(window, 16);

      await test.step("the card says where the places are and keeps its buttons in view", async () => {
        await openDocumentFromAll(window, REPORT[language]);
        await pointAndClick(window, fileButton(window));
        await expect(fileButton(window)).toHaveAttribute("data-state", "look", {
          timeout: 180_000,
        });
        if (!(await fileCard(window).isVisible())) await fileButton(window).click();
        await expect(fileCard(window).getByTestId("file-check-item")).toHaveCount(PLACES);
        await expect(fileCard(window).getByTestId("file-check-heading").first()).toBeVisible();
        await expect(fileCard(window).getByTestId("file-check-again")).toBeInViewport({ ratio: 1 });
      });

      await test.step("the sentence's card says how far one is", async () => {
        await fileCard(window).getByTestId("file-health-look").click();
        const place = claimCard(window).getByTestId("claim-at");
        await expect(place).toHaveText(at(1, PLACES));
        for (const next of [2, 3, 4]) {
          await expect(claimCard(window).getByTestId("claim-next")).toBeFocused();
          await window.keyboard.press("Enter");
          await expect(place).toHaveText(at(next, PLACES));
        }
        await window.keyboard.press("Escape");
        await expect(claimCard(window)).toHaveCount(0);
      });

      await test.step("the day after, the count goes on after the last place gone to", async () => {
        await app.close();
        ({ app, window } = await launch());
        await setWindowSize(app, window, 1280, 800);
        await expect(fileButton(window)).toHaveAttribute("data-state", "look");
        await fileButton(window).click();
        await fileCard(window).getByTestId("file-health-look").click();
        await expect(claimCard(window).getByTestId("claim-at")).toHaveText(at(5, PLACES));
        await claimCard(window).getByTestId("claim-previous").click();
        await expect(claimCard(window).getByTestId("claim-at")).toHaveText(at(4, PLACES));
        await window.keyboard.press("Escape");
      });

      await fileButton(window).click();
      await fileCard(window).getByTestId("file-check-edit-as-note").click();
      const note = frontMind(window);
      await expect(note.getByTestId("claim-mark").first()).toBeVisible({ timeout: 60_000 });
      const button = window.locator('[data-testid="note-check"]:visible');
      const place = claimCard(window).getByTestId("claim-at");
      await expect(button).toHaveAttribute("data-state", "look", { timeout: 60_000 });

      await test.step("a decision in the Note opens the next place, never a decision's button", async () => {
        await button.focus();
        await window.keyboard.press("Enter");
        await lookRow(window).focus();
        await window.keyboard.press("Enter");
        await expect(place).toHaveText(at(1, PLACES));
        await expect.poll(() => focusOnCard(window)).toBe(true);
        await motionSettled(window);
        await expect(claimCard(window).getByTestId("claim-next")).toBeInViewport({ ratio: 1 });
        await claimCard(window).getByTestId("claim-accept-change").click();
        await expect(place).toHaveText(at(1, PLACES - 1));
        await expect.poll(() => focusOnCard(window)).toBe(true);
        const second = await claimCard(window).innerText();
        await window.keyboard.press("Enter");
        await motionSettled(window);
        expect(await claimCard(window).innerText()).toBe(second);
      });

      await test.step("Undo takes the decision back and returns to its place", async () => {
        await window.keyboard.press(undoKey);
        await expect(place).toHaveText(at(1, PLACES));
        await expect(claimCard(window).getByTestId("claim-accept-change")).toBeVisible();
        await claimCard(window).getByTestId("claim-keep").click();
        await expect(place).toHaveText(at(1, PLACES - 1));
        await window.keyboard.press(undoKey);
        await expect(place).toHaveText(at(1, PLACES));
      });

      await test.step("a place passed over stays in the count", async () => {
        await claimCard(window).getByTestId("claim-next").focus();
        await window.keyboard.press("Enter");
        await expect(place).toHaveText(at(2, PLACES));
        await expect(claimCard(window).getByTestId("claim-next")).toBeFocused();
        await claimCard(window).getByTestId("claim-previous").click();
        await expect(place).toHaveText(at(1, PLACES));
        await claimCard(window).getByTestId("claim-previous").click();
        await expect(place).toHaveText(at(PLACES, PLACES));
      });

      await test.step("closing the card by hand ends it", async () => {
        await window.keyboard.press("Escape");
        await expect(claimCard(window)).toHaveCount(0);
        const mark = note.locator(
          '[data-testid="claim-mark"]:is([data-check="contradicted"], [data-check="unsupported"])',
        );
        await mark.nth(1).click();
        await expect(claimCard(window)).toBeVisible();
        await claimCard(window).getByTestId("claim-keep").click();
        await expect(claimCard(window)).toHaveCount(0);
      });
    } finally {
      await app.close();
      await removeDataFolder(dataDir);
      await rm(root, { recursive: true, force: true });
    }
  });
}
