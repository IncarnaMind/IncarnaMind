import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  createDataFolder,
  dismissChatSetup,
  motionSettled,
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
 * How what an AI edit did reads on the Note's line (#1028; DESIGN.md, AI edits): a section
 * rewritten counts by its paragraphs (including its heading), and a table counts as one table.
 * Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots.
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

async function mindWith(window: Page, lines: readonly string[]): Promise<Locator> {
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  for (const [index, line] of lines.entries()) {
    if (index > 0) await window.keyboard.press("Enter");
    await window.keyboard.type(line);
  }
  await expect(editor.locator(":scope > p")).toHaveText(lines);
  return editor;
}

test("a résumé's section rewritten as a whole counts by paragraph on the line, the title included", async () => {
  const scenarioDir = await createDataFolder();
  const { app, window } = await launchWithOwnAi(dataDir, {
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setLanguage(window, "zh-CN");
    await setWindowSize(app, window, 1100, 760);
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    await window.keyboard.type("## 履历亮点与待核实事项");
    for (const line of [
      "跨医疗、金融两个行业的数据分析经验。",
      "熟悉财务建模与估值。",
      "英语 CET-6，雅思 7.5。",
      "主导过三个年度预算与经营分析项目，按季度向管理层汇报结果。",
      "独立完成供应链成本归集模型，覆盖华东与华南十二个仓库的数据对账。",
      "曾协助审计团队核对近三年应收账款账龄与坏账计提明细。",
      "熟悉 SQL、Python 数据清洗脚本，能够自动化生成月度财务看板。",
      "持有注册会计师专业阶段合格证，持续关注医疗器械行业并购动态。",
    ]) {
      await window.keyboard.press("Enter");
      await window.keyboard.type(line);
    }
    await expect(editor.locator(":scope > h2")).toHaveText("履历亮点与待核实事项");

    await writeOwnAiScenario(scenarioDir, {
      mode: "propose-existing",
      changes: [
        { matchText: "履历亮点与待核实事项", text: "## 核心优势" },
        {
          matchText: "跨医疗、金融两个行业",
          text: "具备医疗与金融双行业数据分析背景。",
        },
        { matchText: "熟悉财务建模与估值", text: "精通财务建模与企业估值方法。" },
        { matchText: "英语 CET-6", text: "英语水平 CET-6，雅思 7.5 分。" },
      ],
    });
    await window.keyboard.press("ControlOrMeta+j");
    await expect(window.getByTestId("note-ask-input")).toBeFocused();
    await window.keyboard.type("重写这一节");
    await window.keyboard.press("Enter");

    const line = editor.getByTestId("applied-line");
    await expect(line.getByTestId("applied-count")).toHaveText("修改了 4 个段落", {
      timeout: 30_000,
    });
    await expect(editor.locator(":scope > h2")).toHaveText("核心优势");
    await motionSettled(window);
    await screenshot(window, "changes-section-zh");
  } finally {
    await app.close();
    await removeDataFolder(scenarioDir);
  }
});

for (const language of ["en", "zh-CN"] as const) {
  test(`a table added by the User's own AI counts as one table on its line (${language})`, async () => {
    const scenarioDir = await createDataFolder();
    const { app, window } = await launchWithOwnAi(dataDir, {
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1100, 760);
      const [line, instruction, count, table] =
        language === "en"
          ? [
              "Spring tides are strongest at new moon.",
              "add a table",
              "Added a table",
              "| Tide | Phase |\n| --- | --- |\n| Spring | New moon |\n| Neap | Quarter moon |",
            ]
          : [
              "新月时大潮最强。",
              "加一个表格",
              "添加了 1 个表格",
              "| 潮汐 | 月相 |\n| --- | --- |\n| 大潮 | 新月 |\n| 小潮 | 弦月 |",
            ];
      const editor = await mindWith(window, [line]);

      await writeOwnAiScenario(scenarioDir, {
        mode: "propose-existing",
        changes: [{ paragraph: "¶1+", text: table }],
      });
      await askNoteOwnAi(window, instruction);

      const applied = editor.getByTestId("applied-line");
      await expect(editor.locator("table")).toHaveCount(1);
      await expect(applied.getByTestId("applied-count")).toHaveText(count);
      // Its Undo is on the applied line, not at the sidebar's foot.
      await expect(window.getByTestId("undo-message")).toHaveCount(0);
    } finally {
      await app.close();
      await removeDataFolder(scenarioDir);
    }
  });
}
