import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  createDataFolder,
  dismissChatSetup,
  motionSettled,
  nameMind,
  newMind,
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
 * What the AI did when it updated its own text (#1488): the page's line and the conversation's
 * Note card give the same count, one for each paragraph it changed or added, and the rest read as
 * they are. A bulleted list updated stays a list. Set INCARNAMIND_SCREENSHOTS to a folder to also
 * save screenshots.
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

const CASES = [
  {
    language: "en",
    write: "Write the tide report",
    longer: "Make the tide report longer",
    title: "Tide report",
    written: [
      "Spring tides come at new and full moon.",
      "Neap tides come at the quarter moons.",
      "The harbour office posts the times each week.",
      "Boats rest on the mud at low water.",
      "Gulls wheel over the quay at dawn.",
      "The ferry runs twice a day in summer.",
      "Storms can raise the water by a metre.",
      "The lifeboat station opens on Sundays.",
    ],
    edits: [
      { paragraph: "¶1", text: "Spring tides come at new and full moon, pulling highest." },
      { paragraph: "¶3", text: "The harbour office posts the tide times every week." },
      { paragraph: "¶4", text: "Boats settle on the mud flats at low water." },
      { paragraph: "¶5", text: "Gulls wheel over the quay at first light." },
    ],
    added: "Fishing boats leave on the first of the ebb.",
    pageLine: "Changed 5 paragraphs",
  },
  {
    language: "zh-CN",
    write: "写一份潮汐报告",
    longer: "把潮汐报告写长一点",
    title: "潮汐报告",
    written: [
      "大潮出现在新月和满月前后。",
      "小潮出现在上弦月和下弦月。",
      "港务处每周公布潮汐时间。",
      "退潮时船只停在泥滩上。",
      "黎明时海鸥在码头上空盘旋。",
      "夏季渡轮每天往返两次。",
      "风暴会让水位升高一米。",
      "救生艇站周日开放。",
    ],
    edits: [
      { paragraph: "¶1", text: "大潮出现在新月和满月前后，潮位最高。" },
      { paragraph: "¶3", text: "港务处每周固定公布潮汐时间。" },
      { paragraph: "¶4", text: "退潮时船只停靠在泥滩上。" },
      { paragraph: "¶5", text: "黎明时海鸥在码头上空低飞盘旋。" },
    ],
    added: "渔船在退潮开始时出海。",
    pageLine: "修改了 5 个段落",
  },
] as const;

for (const each of CASES) {
  test(`a report made longer says one count, 4 changed paragraphs and 1 added, on the page's line and the conversation's card (${each.language})`, async () => {
    const scenarioDir = await createDataFolder();
    const { app, window } = await launchWithOwnAi(dataDir, {
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, each.language);
      await setWindowSize(app, window, 1440, 900);
      await newMind(window);
      await nameMind(window, each.title);
      await writeOwnAiScenario(scenarioDir, {
        mode: "propose-existing",
        changes: [{ paragraph: "¶0+", text: each.written.join("\n\n") }],
      });
      await askNoteOwnAi(window, each.write);
      const editor = window.getByTestId("mind-editor");
      const paragraphs = editor.locator(":scope > p");
      await expect(paragraphs).toHaveText([...each.written]);

      await writeOwnAiScenario(scenarioDir, {
        mode: "propose-existing",
        changes: [...each.edits, { paragraph: "¶5+", text: each.added }],
      });
      await askNoteOwnAi(window, each.longer, { openReply: true });

      await expect(paragraphs).toHaveCount(9);
      await expect(paragraphs.nth(5)).toHaveText(each.added);
      await expect(editor.getByTestId("applied-line").getByTestId("applied-count")).toHaveText(
        each.pageLine,
      );
      const madeCard = window.getByTestId("note-column-made").last();
      await expect(madeCard).toContainText(each.title);
      await expect(madeCard).toContainText(each.pageLine);
      await motionSettled(window);
      await screenshot(window, `review-paragraphs-${each.language}`);
    } finally {
      await app.close();
      await removeDataFolder(scenarioDir);
    }
  });
}

test("a bulleted list given anew stays a list: the item edited, the one left out gone, the new one added", async () => {
  const scenarioDir = await createDataFolder();
  const { app, window } = await launchWithOwnAi(dataDir, {
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setWindowSize(app, window, 1440, 900);
    await newMind(window);
    await writeOwnAiScenario(scenarioDir, {
      mode: "propose-existing",
      changes: [
        { paragraph: "¶0+", text: "- A warm coat\n- Tide tables for May\n- A flask of tea" },
      ],
    });
    await askNoteOwnAi(window, "Write the packing list");
    const editor = window.getByTestId("mind-editor");
    const items = editor.locator(":scope > ul > li");
    await expect(items).toHaveText(["A warm coat", "Tide tables for May", "A flask of tea"]);

    await writeOwnAiScenario(scenarioDir, {
      mode: "propose-existing",
      changes: [
        { paragraph: "¶1", text: "A warm coat with a hood" },
        { paragraph: "¶3", text: "Spare socks" },
      ],
    });
    await askNoteOwnAi(window, "Update the packing list");

    await expect(items).toHaveText([
      "A warm coat with a hood",
      "Tide tables for May",
      "Spare socks",
    ]);
    await expect(editor.locator(":scope > ul")).toHaveCount(1);
    await expect(editor.getByTestId("applied-line").getByTestId("applied-count")).toHaveText(
      "Changed 2 paragraphs",
    );
    await motionSettled(window);
    await screenshot(window, "review-list-en");
  } finally {
    await app.close();
    await removeDataFolder(scenarioDir);
  }
});
