import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  createDataFolder,
  dismissChatSetup,
  enterContent,
  nameMind,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  connectOwnAiStandIn,
  launchWithOwnAi,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * One count for every surface (#1335, #1358): what changed is counted by paragraph, each
 * paragraph once, and what waits is counted by change, the same on the page, on its change card,
 * and on the conversation's Note card. Set INCARNAMIND_SCREENSHOTS to a folder to also save
 * screenshots.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const SPRING = "Spring tides come at new and full moon, when the Sun and the Moon pull together.";
const NEAP = "Neap tides come in between, at the quarter moons.";
const RETOLD = [
  "Spring tides come at new and full moon, when the Sun and the Moon line up.",
  "Neap tides come in between, at the quarter moons, when they pull apart.",
  "Both follow the Moon's cycle.",
];

test("a summary written anew as three paragraphs is 3 changed on the Mind's line and the conversation's card, and Undo takes it back, in English and Chinese", async () => {
  const scenarioDir = await createDataFolder();
  const { app, window } = await launchWithOwnAi(dataDir, {
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setWindowSize(app, window, 1440, 900);
    await newMind(window);
    await nameMind(window, "Summary");

    await writeOwnAiScenario(scenarioDir, {
      mode: "propose-existing",
      changes: [{ paragraph: "¶0+", text: `${SPRING}\n\n${NEAP}` }],
    });
    await askNoteOwnAi(window, "write a summary page");
    const editor = window.getByTestId("mind-editor");
    const paragraphs = editor.locator(":scope > p");
    await expect(paragraphs).toHaveText([SPRING, NEAP]);

    await writeOwnAiScenario(scenarioDir, {
      mode: "propose-existing",
      changes: [
        { paragraph: "¶1", text: RETOLD[0] },
        { paragraph: "¶2", text: `${RETOLD[1]}\n\n${RETOLD[2]}` },
      ],
    });
    await askNoteOwnAi(window, "Retell the summary in three paragraphs", { openReply: true });

    await expect(paragraphs).toHaveText(RETOLD);
    const line = editor.getByTestId("applied-line");
    const appliedCard = window.getByTestId("applied-change-card");
    const madeCard = window.getByTestId("note-column-made").last();
    await expect(line.getByTestId("applied-count")).toHaveText("Changed 3 paragraphs");
    await expect(appliedCard.getByTestId("applied-card-summary")).toHaveText(
      "Changed 3 paragraphs",
    );
    await expect(madeCard).toContainText("Summary");
    await expect(madeCard).toContainText("Changed 3 paragraphs");
    await expect(window.getByTestId("proposals-bar")).toHaveCount(0);
    await screenshot(window, "counts-written-anew-en");
    await setLanguage(window, "zh-CN");
    await expect(line.getByTestId("applied-count")).toHaveText("修改了 3 个段落");
    await expect(appliedCard.getByTestId("applied-card-summary")).toHaveText("修改了 3 个段落");
    await expect(madeCard).toContainText("修改了 3 个段落");
    await screenshot(window, "counts-written-anew-zh");
    await setLanguage(window, "en");

    await pointAndClick(window, appliedCard.getByTestId("applied-card-undo"));
    await expect(paragraphs).toHaveText([SPRING, NEAP]);
    await expect(appliedCard).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataFolder(scenarioDir);
  }
});

const NOTES = [
  "Tides rise twice a day along this coast.",
  "The harbour office posts the times each week.",
];

test("changes that wait are the same number on the change card and the conversation card, after accepting one and after Undo, in English and Chinese", async () => {
  const scenarioDir = await createDataFolder();
  const { app, window } = await launchWithOwnAi(dataDir, {
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setWindowSize(app, window, 1440, 900);
    await newMind(window);
    await nameMind(window, "Harbour notes");
    await enterContent(window);
    await window.keyboard.type(NOTES[0] ?? "");
    await window.keyboard.press("Enter");
    await window.keyboard.type(NOTES[1] ?? "");
    const editor = window.getByTestId("mind-editor");
    const paragraphs = editor.locator(":scope > p");
    await expect(paragraphs).toHaveText(NOTES);

    // Most of the User's own text rewritten waits for them.
    await writeOwnAiScenario(scenarioDir, {
      mode: "propose-existing",
      changes: [
        { paragraph: "¶1", text: "High water arrives twice daily along this shore." },
        { paragraph: "¶2", text: "Weekly schedules are published by the master's desk." },
      ],
    });
    await askNoteOwnAi(window, "Rewrite the intro to be clearer", { openReply: true });
    // Keep the conversation open in the side column so its Note card stays beside the waiting changes.
    await pointAndClick(window, window.getByTestId("conversation-name"));
    await pointAndClick(window, window.getByTestId("conversation-move-left"));
    await expect(window.getByTestId("note-column")).toBeVisible();

    const madeCard = window.getByTestId("note-column-made").last();
    const card = window.getByTestId("change-bar");
    await expect(madeCard).toContainText("Harbour notes");
    await expect(madeCard).toContainText("2 changes wait");
    await expect(window.getByTestId("proposals-bar")).toHaveCount(0);
    await pointAndClick(window, editor.locator("ins.proposal-insert").first());
    await expect(card).toHaveAccessibleName("Change 1 of 2");
    await screenshot(window, "counts-waiting-en");

    await pointAndClick(window, card.getByTestId("change-accept"));
    await expect(madeCard).toContainText("1 change waits");
    await pointAndClick(window, editor.locator("ins.proposal-insert").first());
    await expect(card).toHaveAccessibleName("Change 1 of 1");

    await editor.focus();
    await window.keyboard.press("ControlOrMeta+z");
    await expect(madeCard).toContainText("2 changes wait");
    await pointAndClick(window, editor.locator("ins.proposal-insert").first());
    await expect(card).toHaveAccessibleName("Change 1 of 2");

    await setLanguage(window, "zh-CN");
    await expect(madeCard).toContainText("2 处修改等你确认");
    await expect(card).toHaveAccessibleName("第 1 处修订，共 2 处");
    await screenshot(window, "counts-waiting-zh");
    await setLanguage(window, "en");

    await pointAndClick(window, window.getByTestId("proposals-accept-all"));
    await expect(window.getByTestId("proposal-spoken")).toHaveText("Accepted 2 changes");
    await expect(madeCard).toContainText("Changed 2 paragraphs");
  } finally {
    await app.close();
    await removeDataFolder(scenarioDir);
  }
});
