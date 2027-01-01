import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import { part, unzip } from "../tests/helpers/docx";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  capture,
  checkNote,
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  interceptOpenPath,
  nameMind,
  newMind,
  openExportOptions,
  pathsOpened,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  useOutputLocation,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

/**
 * What a file holds of the sentences whose check isn't good, and what the line
 * after saving says of it (#900): a Word file carries each as a comment and
 * says how many, and any other format, or Word with the option off, says that
 * they went out unmarked, with a way to fix it.
 */
let dataDir: string;
let sources: string;
let out: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  out = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(out);
});

const TIDES = buildPdf([
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
]);
const WRONG = "Harbours publish the times of high water every 6 months.";

test("a Contradicted sentence goes into a Word file as a comment and the line says so; a PDF, or Word with the option off, says it went out unmarked, in English and Chinese", async () => {
  test.setTimeout(240_000);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchWithOwnAi(dataDir, { home: sources });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  await newMind(window);
  await nameMind(window, "Memo");
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type(WRONG);
  const openMenu = () => pointAndClick(window, window.getByTestId("export-mind"));
  const docx = window.getByTestId("export-as-docx");
  const pdf = window.getByTestId("export-as-pdf");
  await openMenu();
  await expect(window.getByTestId("export-note-state")).toBeVisible();
  await expect(docx).not.toContainText("Includes check comments");
  await expect(pdf).not.toContainText("Leaves issues unmarked");
  await window.keyboard.press("Escape");
  await checkNote(window);
  await expect(window.getByTestId("claim-mark")).toHaveAttribute("data-check", "contradicted", {
    timeout: 30_000,
  });
  await useOutputLocation(window, out);

  // Word: a comment on the sentence, counted on the line.
  const result = window.getByTestId("export-result");
  await openMenu();
  await expect(docx).toContainText("Includes check comments");
  await expect(pdf).toContainText("Leaves issues unmarked");
  await capture(window, "export-format-checks");
  await pointAndClick(window, docx);
  const comments = result.getByTestId("export-comments");
  await expect(comments).toHaveText("1 check comment");
  const tells = result.getByTestId("export-tells");
  const TELLS = /^Check comments name “Tides”.*Save without quotes and names$/;
  await expect(tells).toHaveText(TELLS);
  await capture(window, "export-note-tells");
  // Without quotes and names, the comment stays and the Document's name goes; Undo gives it back.
  const inWord = async () =>
    part(unzip(await readFile(join(out, "Memo.docx"))), "word/comments.xml");
  expect(await inWord()).toContain("Tides");
  await pointAndClick(window, result.getByTestId("export-without-sources"));
  await expect(tells).toHaveCount(0);
  await expect(comments).toHaveText("1 check comment");
  expect(await inWord()).toContain("Contradicted");
  expect(await inWord()).not.toContain("Tides");
  await pointAndClick(window, window.getByTestId("undo-action"));
  await expect(tells).toHaveText(TELLS);
  // The last parts before Change on the saved line, with the note's check state below it.
  await expect(
    result.getByTestId("export-done").locator(":scope > div > span").first(),
  ).toContainText(
    /1 check comment\s*·\s*Check comments name “Tides”\s*·\s*Save without quotes and names\s*·\s*Change$/,
  );
  await expect(result.getByTestId("export-unchecked")).toHaveText("1 needs a look");
  await expect(result.getByTestId("export-tracked")).toHaveCount(0);
  await expect(result.getByTestId("export-unmarked")).toHaveCount(0);
  const word = unzip(await readFile(join(out, "Memo.docx")));
  expect(part(word, "word/comments.xml")).toContain("Contradicted: ");

  // Change leaves them out of that same file, and Undo puts them back.
  const saved = async () => unzip(await readFile(join(out, "Memo.docx")));
  const change = result.getByTestId("export-change");
  await pointAndClick(window, change);
  await expect(change.getByTestId("export-comments-question")).toBeVisible();
  await capture(window, "export-change-own-comments");
  await pointAndClick(window, change.getByTestId("export-comments-leave"));
  await expect(result.getByTestId("export-unmarked")).toHaveText(
    "1 Contradicted sentence went out unmarked · Export options…",
  );
  await expect(tells).toHaveCount(0);
  expect((await saved()).has("word/comments.xml")).toBe(false);
  expect(await readdir(out)).toEqual(["Memo.docx"]);
  await pointAndClick(window, window.getByTestId("undo-action"));
  await expect(comments).toHaveText("1 check comment");
  expect(part(await saved(), "word/comments.xml")).toContain("Contradicted: ");

  await setLanguage(window, "zh-CN");
  await expect(comments).toHaveText("1 条核对批注");
  await expect(tells).toContainText("核对批注写有文档名“Tides”");
  await openMenu();
  await expect(docx).toContainText("附带核对批注");
  await expect(pdf).toContainText("不标记核对发现的问题");
  await capture(window, "export-format-checks-zh");
  await window.keyboard.press("Escape");
  await setLanguage(window, "en");

  // A narrow window: the line and its parts stay inside the Mind, its buttons whole.
  await setWindowSize(app, window, 900, 660);
  const pane = await window.getByTestId("mind-pane").boundingBox();
  const shown = await result.boundingBox();
  expect(shown && pane && shown.x >= pane.x && shown.x + shown.width <= pane.x + pane.width).toBe(
    true,
  );
  await expect(result.getByTestId("export-open")).toBeVisible();
  await setWindowSize(app, window, 1440, 900);

  // PDF: no comments, so the line warns, and Export as Word instead does it.
  await exportFromMenu(window, "pdf");
  const unmarked = result.getByTestId("export-unmarked");
  await expect(unmarked).toHaveText(
    "1 Contradicted sentence went out unmarked · Export as Word instead",
  );
  await expect(result.getByTestId("export-comments")).toHaveCount(0);
  await expect(result.getByTestId("export-dismiss")).toBeVisible();
  await openMenu();
  await expect(window.getByTestId("export-menu").getByRole("menuitem").first()).toContainText(
    "Leaves issues unmarked",
  );
  await window.keyboard.press("Escape");
  await setLanguage(window, "zh-CN");
  await expect(unmarked).toHaveText("有 1 句与文档矛盾，导出时没有标记 · 改为导出 Word");
  await setLanguage(window, "en");
  await pointAndClick(window, result.getByTestId("export-unmarked-word"));
  await expect(result.getByTestId("export-comments")).toHaveText("1 check comment");
  await expect(result.getByTestId("export-unmarked")).toHaveCount(0);

  // A clean copy never carries comments: Show opens the note's check.
  await openMenu();
  await pointAndClick(window, window.getByTestId("export-as-clean"));
  await expect(unmarked).toHaveText("1 Contradicted sentence went out unmarked · Show");
  await expect(window.getByTestId("check-card")).toHaveCount(0);
  await pointAndClick(window, result.getByTestId("export-unmarked-show"));
  await expect(window.getByTestId("check-card")).toBeVisible();
  await window.keyboard.press("Escape");
  await expect(window.getByTestId("check-card")).toHaveCount(0);

  // Word with the option off: the same warning, and its fix opens the options.
  await openExportOptions(window);
  const sheet = window.getByTestId("export-dialog");
  await sheet.getByTestId("export-comment-failed-checks").uncheck();
  await sheet.getByTestId("export-save").click();
  await expect(sheet).toBeHidden();
  await openMenu();
  await expect(docx).toContainText("Leaves issues unmarked");
  await capture(window, "export-format-checks-off");
  await pointAndClick(window, docx);
  await expect(unmarked).toHaveText("1 Contradicted sentence went out unmarked · Export options…");
  const plain = unzip(await readFile(join(out, "Memo 4.docx")));
  expect(plain.has("word/comments.xml")).toBe(false);
  await pointAndClick(window, result.getByTestId("export-unmarked-options"));
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("export-comment-failed-checks")).not.toBeChecked();

  // A saved file the User changed since stays theirs: Change writes one beside it, and Open opens it.
  await sheet.getByTestId("export-comment-failed-checks").check();
  await sheet.getByTestId("export-save").click();
  await expect(sheet).toBeHidden();
  const earlier = await readdir(out);
  await openMenu();
  await pointAndClick(window, docx);
  await expect(comments).toHaveText("1 check comment");
  const before = await readdir(out);
  const latest = join(out, before.find((name) => !earlier.includes(name)) ?? "");
  await writeFile(latest, "Changed by hand");
  await pointAndClick(window, change);
  await pointAndClick(window, change.getByTestId("export-comments-leave"));
  const added = async () => (await readdir(out)).filter((name) => !before.includes(name));
  await expect.poll(added).toEqual([expect.stringMatching(/^Memo .*\.docx$/)]);
  expect(await readFile(latest, "utf8")).toBe("Changed by hand");
  const [beside] = await added();
  await interceptOpenPath(app);
  await pointAndClick(window, window.getByTestId("undo-open-copy"));
  await expect
    .poll(async () => (await pathsOpened(app)).map((path) => basename(path)))
    .toEqual([beside]);
  await app.close();
});
