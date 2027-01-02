import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { bookOf, chartFrame, chartOf, diagram, picture, shape } from "../tests/helpers/overSheets";
import { openDocumentFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const CASES = [
  {
    language: "en",
    line: "Harbour dues rose to 9 pounds in May.",
    hidden: "Harbour dues were 7 pounds before.",
    over: "Dues are due in advance.",
    note: "Agreed by phone.",
    title: "Dues by month",
    notRead:
      "Not read: 1 hidden sheet, 1 text box, 1 chart, 1 diagram, and 1 cell note · 1 picture not looked at",
    left: "Not read: 1 text box, 1 chart, 1 diagram, and 1 cell note · 1 picture not looked at",
  },
  {
    language: "zh-CN",
    line: "港口收费在五月升到9英镑。",
    hidden: "此前港口收费为7英镑。",
    over: "费用须预付。",
    note: "已电话确认。",
    title: "各月收费",
    notRead:
      "未读取：1 个隐藏工作表、1 个文本框、1 个图表、1 个示意图和 1 条单元格备注 · 1 张图片未查看",
    left: "未读取：1 个文本框、1 个图表、1 个示意图和 1 条单元格备注 · 1 张图片未查看",
  },
] as const;

const folders: string[] = [];
const folder = async () => {
  folders.push(await createDataFolder());
  return folders.at(-1) ?? "";
};
test.afterEach(async () => {
  await Promise.all(folders.splice(0).map(removeDataFolder));
});

for (const { language, ...words } of CASES) {
  // protects=#5099: a workbook's card names what no line of it holds, a press shows the sheet, and its hidden sheets are read from the card; fails_when=a kind is missing from the row, the row leads nowhere, or the hidden sheet is still named after it is read; no_claim=what the AI says of the hidden sheet's lines.
  test(`a workbook's card names what wasn't read and reads its hidden sheets (${language})`, async () => {
    test.setTimeout(120_000);
    if (SCREENSHOTS) await mkdir(SCREENSHOTS, { recursive: true });
    const [dataDir, files, bin, scenario] = [
      await folder(),
      await folder(),
      await folder(),
      await folder(),
    ];
    const path = join(files, "Harbour dues.xlsx");
    const source = join(files, "Tides.md");
    await writeFile(source, `# Tides\n\n${words.over}\n`);
    await writeFile(
      path,
      bookOf({
        line: words.line,
        hidden: words.hidden,
        over: [shape(words.over), chartFrame("rChart1"), picture, diagram],
        notes: [["Kim", words.note]],
        charts: [chartOf(words.title)],
        diagram: words.over,
      }),
    );
    await writeOwnAiCheckConfig(scenario, { truth: [{ match: "", verdict: "not found" }] });
    const { app, window } = await launchApp(dataDir, {
      ownAi: await installOwnAiDriverShim(bin),
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await window.getByTestId("add-documents-input").setInputFiles([source, path]);
      await openDocumentFromAll(window, "Harbour dues");
      const button = window.getByTestId("file-check").getByTestId("note-check");
      await expect(button).toHaveAttribute("data-state", "check", { timeout: 30_000 });
      await pointAndClick(window, button);
      await expect(button).toHaveAttribute("data-state", "checked", { timeout: 60_000 });
      await expect(button).toContainText(
        translate(language, "health.state.notFound", { count: "2" }),
      );
      await expect(button).not.toContainText(translate(language, "health.state.checked.noTime"));
      const card = window.getByTestId("file-check-card");
      await expect(card).toBeVisible();
      const row = card.getByTestId("file-unread-places");
      await expect(row).toHaveText(words.notRead);
      await screenshot(window, `${language}-card`);

      const read = card.getByTestId("file-check-read-hidden-sheets");
      await expect(read).toHaveText(translate(language, "documents.readHiddenSheets"));
      await pointAndClick(window, read);
      await expect(read).toHaveCount(0);
      if (!(await card.isVisible())) await pointAndClick(window, button);
      await expect(row).toHaveText(words.left, { timeout: 60_000 });
      await screenshot(window, `${language}-read`);
    } finally {
      await app.close();
    }
  });
}
