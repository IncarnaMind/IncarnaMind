import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { unzip } from "../tests/helpers/docx";
import { commented, paragraph, run, tracked, wordFile } from "../tests/helpers/word";
import {
  capture,
  closeSettings,
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  importWordFromMenu,
  interceptOpenDialog,
  launchApp,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  useOutputLocation,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/*
 * What a Word file of the User's own carries (#5017): their remarks stay out until included,
 * Change turns their edits plain, and a clean copy holds no comments and leaves only someone
 * else's undecided changes tracked. Set INCARNAMIND_SCREENSHOTS to a folder to save screenshots.
 */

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

const REMARK = "Is this figure right?";

test("a Word file of the User's own leaves their remarks out until included, Change writes their edits plain, and a clean copy holds no comments, in English and Chinese", async () => {
  test.setTimeout(180_000);
  const comment = commented(0, "Dana Kim", "Which year?", run("Sales rose 12%"));
  const path = join(files, "Chapter 2.docx");
  await writeFile(
    path,
    wordFile({
      body: [
        paragraph("Keep this paragraph as it is."),
        paragraph(`${comment.inline}${tracked("ins", 4, "Priya Nair", " in May")}${run(".")}`),
        paragraph("The end."),
      ].join(""),
      comments: comment.comment,
    }),
  );
  const { app, window } = await launchApp(dataDir, { home });
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  const settings = await openSettings(window, "general");
  const name = settings.getByTestId("author-name");
  await name.fill("Sam Lee");
  await name.press("Enter");
  await expect(name).toHaveValue("Sam Lee");
  await closeSettings(window);
  const output = join(files, "Exports");
  await mkdir(output);
  await useOutputLocation(window, output);
  await interceptOpenDialog(app, path);
  const dialog = await importWordFromMenu(window);
  await dialog.getByTestId("word-import-origin-own").check();
  await dialog.getByTestId("word-import-add-original").uncheck();
  await dialog.getByTestId("word-import-confirm").click();
  await expect(dialog).toBeHidden();

  const editor = window.getByTestId("mind-editor");
  await editor.locator("p", { hasText: "Keep this paragraph" }).first().click({ clickCount: 3 });
  await expect(window.getByTestId("selection-menu")).toBeVisible();
  await pointAndClick(window, window.getByTestId("selection-comment"));
  await expect(window.locator(".comment-field").first()).toBeFocused();
  await window.keyboard.type(REMARK);
  await pointAndClick(window, window.getByTestId("comment-save"));
  await expect(window.locator('[data-testid^="comment-card-"]', { hasText: REMARK })).toHaveCount(
    1,
  );
  await editor.locator("p", { hasText: "The end." }).first().click();
  await window.keyboard.press("End");
  await window.keyboard.type(" Truly.");

  const result = window.getByTestId("export-result");
  const saved = async () => {
    const at = await result.getByTestId("export-done").getAttribute("title");
    if (!at) throw new Error("The Saved line names no file.");
    const parts = unzip(await readFile(at));
    const part = (each: string) => parts.get(each)?.toString("utf8") ?? "";
    return { comments: part("word/comments.xml"), document: part("word/document.xml") };
  };

  await exportFromMenu(window);
  const mine = result.getByTestId("export-my-comments");
  await expect(mine).toHaveText(/^Your comment was left out\s*·\s*Include them$/);
  await expect(result.getByTestId("export-edits-tracked")).toHaveText("Your edits tracked");
  let file = await saved();
  expect(file.comments).toContain("Which year?");
  expect(file.comments).not.toContain(REMARK);
  expect(file.document).toContain('w:author="Sam Lee"');
  await capture(window, "word-own-comments-out");

  await pointAndClick(window, result.getByTestId("export-my-comments-include"));
  await expect(mine).toHaveText("with 1 comment");
  expect((await saved()).comments).toContain(REMARK);

  // Change offers the edits the line names; the same file is written again.
  const change = result.getByTestId("export-change");
  await pointAndClick(window, change);
  await expect(result.getByTestId("export-edits-question")).toBeVisible();
  await capture(window, "word-change-edits");
  await pointAndClick(window, result.getByTestId("export-edits-plain"));
  await expect(result.getByTestId("export-edits-tracked")).toHaveCount(0);
  file = await saved();
  expect(file.document).not.toContain('w:author="Sam Lee"');
  expect(file.document).toContain(" Truly.");
  expect(file.document).toContain('w:author="Priya Nair"');
  expect(await readdir(output)).toHaveLength(1);

  // The remarks stay in for this Note's next file; a clean copy holds none all the same.
  await pointAndClick(window, window.getByTestId("export-mind"));
  const clean = window.getByTestId("export-as-clean");
  await expect(clean).toHaveText("Word, clean copyNo comments, tracked edits or AI marks");
  await capture(window, "word-clean-copy-menu");
  await pointAndClick(window, clean);
  await expect(result.getByTestId("export-clean")).toHaveText("clean copy");
  await expect(result.getByTestId("export-tracked")).toHaveText(
    "1 change by Priya Nair is still tracked",
  );
  await expect(mine).toHaveCount(0);
  await expect(change).toHaveCount(0);
  await capture(window, "word-clean-copy-saved");
  file = await saved();
  expect(file.comments).not.toMatch(/<w:comment[ >]/);
  expect(file.document).not.toContain("w:commentReference");
  expect(file.document).toContain('w:author="Priya Nair"');

  await setLanguage(window, "zh-CN");
  await expect(result.getByTestId("export-clean")).toHaveText("清稿");
  await expect(result.getByTestId("export-tracked")).toHaveText(
    "Priya Nair 的 1 处修改仍显示为修订",
  );
  await pointAndClick(window, window.getByTestId("export-mind"));
  await expect(clean).toHaveText("Word 清稿不含批注、修订和 AI 标记");
  await capture(window, "word-clean-copy-menu-zh");
  await window.keyboard.press("Escape");
  await exportFromMenu(window);
  await expect(mine).toHaveText("含 1 条批注");
  await app.close();
});
