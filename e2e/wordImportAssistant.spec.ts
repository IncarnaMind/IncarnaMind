import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { paragraph, wordFile } from "../tests/helpers/word";
import {
  askInAssistant,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  importWordFromMenu,
  interceptOpenDialog,
  launchApp,
  removeDataFolder,
  setWindowSize,
  useLocalChatModel,
} from "./app";

/*
 * Built-in assistant working-copy injection test split out of e2e/wordImport.spec.ts (#4256):
 * exercises the built-in engine's whole-document prompt injection (#1036, belongs in List 2 for
 * #4257).
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

let dataDir: string;
let home: string;
let files: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await createDataFolder();
  files = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(files);
});

async function screenshot(target: Page | Locator, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await target.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

test("asked “这份简历讲了什么？” and “What is this résumé about?” beside an imported résumé, an Answer cites the original (#1036)", async () => {
  const path = join(files, "ZW-2026.docx");
  await writeFile(
    path,
    wordFile({
      body: [
        paragraph("张伟", { style: "Title" }),
        paragraph("工作经历", { style: "Heading1" }),
        paragraph("2019 年至今在北京一家物流公司担任数据分析师，负责运输成本模型和周报。"),
        paragraph("教育背景", { style: "Heading1" }),
        paragraph("2015 年至 2019 年就读于武汉大学统计学专业，获学士学位。"),
      ].join(""),
    }),
  );
  const { app, window } = await launchApp(dataDir, { home, fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await setWindowSize(app, window, 1440, 860);
  await interceptOpenDialog(app, path);
  const dialog = await importWordFromMenu(window);
  await dialog.getByTestId("word-import-confirm").click();
  await expect(dialog).toBeHidden();
  await expectReadyDocuments(window, 1);

  for (const question of ["这份简历讲了什么？", "What is this résumé about?"]) {
    const answer = await askInAssistant(window, question);
    await expect(answer.getByTestId("citation-chip")).toHaveAttribute(
      "aria-label",
      /ZW-2026.*Quote found/,
    );
    await expect(answer.getByTestId("answer-steps")).not.toContainText("no sources");
  }
  await screenshot(window, "working-copy-cited");
  await app.close();
});
