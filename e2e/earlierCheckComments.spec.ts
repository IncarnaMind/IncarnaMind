import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { exportLabels } from "../src/core/exports/labels";
import { unzip } from "../tests/helpers/docx";
import { commented, paragraph, run, wordFile } from "../tests/helpers/word";
import { documentInAll, openAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  importWordFromMenu,
  interceptOpenDialog,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  useOutputLocation,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/*
 * A Word file an earlier check's comments went into comes back (#5011): it's the User's own by
 * default, its comments are counted on one line until Show, in the Note and in the viewer, and the
 * next export takes them out. Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

let dataDir: string;
let home: string;
let files: string;
let saved: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await createDataFolder();
  files = await createDataFolder();
  saved = await createDataFolder();
});
test.afterEach(async () => {
  for (const folder of [dataDir, home, files, saved]) await removeDataFolder(folder);
});

const CASES = [
  {
    ui: "en",
    name: "Board report",
    sentences: ["Revenue was 4.2 million.", "Costs fell 3%."],
    hidden: "2 comments from an earlier check · Show",
    shown: "2 comments from an earlier check · Hide",
    tookOut: "Took out 2 comments from an earlier check",
  },
  {
    ui: "zh-CN",
    name: "董事会报告",
    sentences: ["收入为420万元。", "成本下降了3%。"],
    hidden: "2 条批注来自之前的核对 · 显示",
    shown: "2 条批注来自之前的核对 · 隐藏",
    tookOut: "已移除之前核对留下的 2 条批注",
  },
] as const;

for (const each of CASES) {
  test(`a file that comes back with a check's comments shows them only when asked, and exports without them (${each.ui})`, async () => {
    const said = exportLabels(each.ui).failedSentence({
      id: "s",
      check: "contradicted",
      says: null,
      worked: null,
      quoted: null,
    });
    const parts = each.sentences.map((text, id) => commented(id, "IncarnaMind", said, run(text)));
    const path = join(files, `${each.name}.docx`);
    await writeFile(
      path,
      wordFile({
        body: parts.map(({ inline }) => paragraph(inline)).join(""),
        comments: parts.map(({ comment }) => comment).join(""),
      }),
    );
    const { app, window } = await launchApp(dataDir, { home });
    await assertNoBuiltInChatModel(window);
    await dismissChatSetup(window);
    await setLanguage(window, each.ui);
    await useOutputLocation(window, saved);
    await interceptOpenDialog(app, path);

    const dialog = await importWordFromMenu(window);
    await expect(dialog.getByTestId("word-import-origin-own")).toBeChecked();
    await expect(dialog.getByTestId("word-import-authors")).toHaveCount(0);
    await dialog.getByTestId("word-import-confirm").click();
    const editor = window.getByTestId("mind-editor");
    await expect(editor).toContainText(each.sentences[0]);
    await expect(editor.locator(".comment-mark")).toHaveCount(0);

    await pointAndClick(window, window.getByTestId("comments-count"));
    const list = window.getByTestId("comments-list");
    const line = list.getByTestId("earlier-comments");
    await expect(line).toHaveText(each.hidden);
    await expect(list).not.toContainText(said);
    await screenshot(window, `earlier-comments-${each.ui}`);
    await pointAndClick(window, line.getByTestId("earlier-comments-toggle"));
    await expect(line).toHaveText(each.shown);
    await expect(list).toContainText(said);
    await window.keyboard.press("Escape");

    await exportFromMenu(window, "docx");
    await expect(window.getByTestId("export-earlier-comments")).toHaveText(each.tookOut);
    const parted = unzip(await readFile(join(saved, `${each.name}.docx`)));
    expect(parted.get("word/document.xml")?.toString()).toContain(each.sentences[0]);
    expect([...parted.values()].filter((part) => part.toString().includes(said))).toEqual([]);

    await openAll(window);
    await pointAndClick(window, documentInAll(window, each.name).getByTestId("all-open"));
    const viewer = window.getByTestId("viewer-docx");
    await expect(viewer).toContainText(each.sentences[0]);
    const viewed = window.getByTestId("earlier-comments").filter({ visible: true });
    await expect(viewed).toHaveText(each.hidden);
    await expect(viewer.getByTestId("viewer-docx-comment")).toHaveCount(0);
    await pointAndClick(window, viewed.getByTestId("earlier-comments-toggle"));
    await expect(viewed).toHaveText(each.shown);
    await expect(viewer.getByTestId("viewer-docx-comment")).toHaveCount(2);
    await screenshot(window, `earlier-comments-viewer-${each.ui}`);
    await app.close();
  });
}
