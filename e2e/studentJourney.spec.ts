import { readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { part, textOf, unzip } from "../tests/helpers/docx";
import { buildPdf } from "../tests/helpers/pdf";
import { commented, paragraph, run, tracked, wordFile } from "../tests/helpers/word";
import { expectDocumentStatus, openDocumentFromAll, openFromAll } from "./all";
import {
  checkCard,
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  focusSettled,
  frontMind,
  importWordFromMenu,
  interceptOpenDialog,
  launchApp,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setWindowSize,
  slideSelect,
} from "./app";
import {
  addFilesToOpenFolderInUi,
  connectClaudeCodeInUi,
  createFolderInUi,
  createStepTimer,
  prepareClaudeCodeShim,
  setAuthorNameInUi,
  setLanguageInUi,
  setOutputFolderInUi,
} from "./journeyHelpers";
import { assertNoBuiltInChatModel, ensureReplyOpen, writeOwnAiScenario } from "./ownAiStandIn";

/*
 * Whole-task journey 1 — Student, Simplified Chinese (#332):
 * In the Chinese interface, imports a Zotero BibTeX export and Chinese PDFs, reads and highlights
 * a PDF with a note, adds the highlight into a thesis chapter Note with its Citation, adds a
 * footnote and asks the scripted own AI in the Note to write and check a second cited paragraph,
 * formats the Note in GB/T 7714 and exports to Word; restarts the app, brings the supervisor's
 * commented Word file back in, replies to the supervisor's comment, edits the chapter, and exports
 * again. Every exported Word file is opened on disk and asserted in Chinese.
 */

const PAPER_1_QUOTE = "城市绿地在夏季夜间平均降低地表温度";
const PAPER_1_PDF = buildPdf([
  {
    printed: [
      { text: "地理学报 2024 年第 79 卷第 3 期", size: 10 },
      { text: "城市绿地对热岛效应的缓解作用", size: 18 },
      { text: "张三，李四", size: 12 },
      { text: "DOI: 10.5555/greenspace-2024", size: 10 },
    ],
    chineseLines: [
      `${PAPER_1_QUOTE}约 1.8 摄氏度，对中心城区热岛效应具有显著缓解作用。`,
      "高郁闭度公园绿地的降温效应可向外延伸三百米以上。",
    ],
  },
]);

const PAPER_2_LINE =
  "河岸带乔灌草复合植被可在午后高峰时段降低局地气温 2.3 摄氏度并提高相对湿度 11%。";
const PAPER_2_PDF = buildPdf([
  {
    printed: [
      { text: "生态学报 2025 年第 45 卷第 6 期", size: 10 },
      { text: "河岸带植被对夏季微气候的调节效应", size: 18 },
      { text: "林明，陈静", size: 12 },
      { text: "DOI: 10.5555/riparian-2025", size: 10 },
    ],
    chineseLines: [PAPER_2_LINE, "水体与植被协同作用显著改善了滨水步道热舒适度。"],
  },
]);

const ZOTERO_BIB = [
  "% Exported from Zotero",
  "@article{zhang2024,",
  "  title = {城市绿地对热岛效应的缓解作用},",
  "  author = {{张三} and {李四}},",
  "  journal = {地理学报},",
  "  volume = {79},",
  "  number = {3},",
  "  pages = {512--526},",
  "  year = {2024},",
  "  doi = {10.5555/greenspace-2024},",
  "  language = {chinese},",
  "}",
  "",
  "@article{lin2025,",
  "  title = {河岸带植被对夏季微气候的调节效应},",
  "  author = {{林明} and {陈静}},",
  "  journal = {生态学报},",
  "  volume = {45},",
  "  number = {6},",
  "  pages = {110--124},",
  "  year = {2025},",
  "  doi = {10.5555/riparian-2025},",
  "  language = {chinese},",
  "}",
  "",
].join("\n");

const FOOTNOTE_TEXT = "注：本文统计口径以华东地区夏季实测数据为准。";
const SUPERVISOR_NAME = "王建国教授";
const SUPERVISOR_COMMENT = "请补充说明样本观测年份范围，并核对河岸带降温数据。";
const STUDENT_NAME = "林小雨";
const STUDENT_REPLY = "已补充 2022 至 2024 年夏季连续观测样本说明，降温幅度已对照原文献复核。";
const STUDENT_ADDITION = "样本覆盖 2022 至 2024 年夏季连续观测。";

let dataDir: string;
let sources: string;
let out: string;
let home: string;
let bin: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  out = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  scenarioDir = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  for (const dir of [dataDir, sources, out, home, bin, scenarioDir]) {
    await removeDataFolder(dir);
  }
});

/** Sends a prompt through the visible Note own-AI input and waits for the reply to finish. */
async function askInNoteByKeyboard(
  window: Page,
  prompt: string,
  expectedReply: string,
): Promise<void> {
  const input = window
    .locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask-input"]:visible')
    .or(window.locator('[data-testid="note-ask-input"]:visible'))
    .first();
  await expect(input).toBeVisible();
  await pointAndClick(window, input);
  await input.fill(prompt);
  await input.press("Enter");
  await ensureReplyOpen(window);
  await expect(window.getByTestId("note-column-reply").last()).toContainText(expectedReply, {
    timeout: 60_000,
  });
  await expect(window.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 30_000 });
}

test("Journey 1 — Student (Chinese): Zotero + PDFs, highlight, own AI Note with Citations and footnote, GB/T 7714 Word export, restart, supervisor comments answered and exported again", async () => {
  test.setTimeout(360_000);
  const timer = createStepTimer("student");

  const paper1Path = join(sources, "城市绿地热岛缓解2024.pdf");
  const paper2Path = join(sources, "河岸带微气候2025.pdf");
  const zoteroPath = join(sources, "zotero-thesis.bib");
  await writeFile(paper1Path, PAPER_1_PDF);
  await writeFile(paper2Path, PAPER_2_PDF);
  await writeFile(zoteroPath, ZOTERO_BIB, "utf8");
  const claude = await prepareClaudeCodeShim(home, bin);

  const launchOpts = {
    home,
    ownAi: claude,
    agentApps: [bin],
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  };

  let running = await timer.step("launch app", async () => {
    const started = await launchApp(dataDir, launchOpts);
    await setWindowSize(started.app, started.window, 1440, 900);
    await dismissChatSetup(started.window);
    await assertNoBuiltInChatModel(started.window);
    return started;
  });

  try {
    await timer.step(
      "switch to Simplified Chinese, set author name, connect Claude Code, set output folder",
      async () => {
        await setLanguageInUi(running.window, "zh-CN");
        await setAuthorNameInUi(running.window, STUDENT_NAME);
        await connectClaudeCodeInUi(running.window);
        await setOutputFolderInUi(running.app, running.window, out);
      },
    );

    await timer.step(
      "create Folder, add first PDF, import Zotero BibTeX, and attach second PDF",
      async () => {
        await createFolderInUi(running.window, "毕业论文");
        await addFilesToOpenFolderInUi(running.app, running.window, [paper1Path]);
        await expectDocumentStatus(running.window, "城市绿地热岛缓解2024", "ready", {
          timeout: 45_000,
        });

        await interceptOpenDialog(running.app, zoteroPath);
        await pointAndClick(running.window, running.window.getByTestId("plus-menu"));
        await pointAndClick(running.window, running.window.getByTestId("plus-more"));
        await expect(running.window.getByTestId("plus-import-references")).toHaveText(
          "导入引用信息…",
        );
        await pointAndClick(running.window, running.window.getByTestId("plus-import-references"));

        const panel = running.window.getByTestId("reference-import");
        await expect(running.window.getByTestId("import-summary")).toHaveText(
          "已从“zotero-thesis.bib”导入",
        );
        await expect(running.window.getByTestId("import-matched").locator("summary")).toHaveText(
          "已匹配到文档：1",
        );
        await expect(
          running.window.getByTestId("import-unmatched").locator("summary"),
        ).toContainText("还没有文档：1");

        await pointAndClick(
          running.window,
          running.window.getByTestId("import-unmatched").locator("summary"),
        );
        const addPdf = running.window.getByTestId("import-add-pdf").first();
        await expect(addPdf).toHaveText("添加 PDF…");
        await interceptOpenDialog(running.app, paper2Path);
        await pointAndClick(running.window, addPdf);
        await expect(running.window.getByTestId("import-unmatched-row")).toHaveCount(0);
        await pointAndClick(running.window, running.window.getByTestId("import-dismiss"));
        await expect(panel).toHaveCount(0);
        await expectDocumentStatus(running.window, "河岸带微气候2025", "ready", {
          timeout: 45_000,
        });
      },
    );

    await timer.step(
      "read and highlight first PDF, add a reading note, and send highlight to a Note",
      async () => {
        await openDocumentFromAll(running.window, "城市绿地热岛缓解2024");
        const viewer = running.window.getByTestId("viewer");
        const page1 = viewer.locator('[data-page-number="1"] .textLayer');
        await expect(page1).toContainText(PAPER_1_QUOTE, { timeout: 30_000 });

        await slideSelect(running.window, page1, PAPER_1_QUOTE);
        await expect(running.window.getByTestId("viewer-selection-menu")).toBeVisible();
        await pointAndClick(
          running.window,
          running.window.getByTestId("viewer-selection-highlight-yellow"),
        );
        await expect(viewer.locator("[data-annotation-id]").first()).toContainText(PAPER_1_QUOTE);

        await pointAndClick(running.window, viewer.locator("[data-annotation-note]").first());
        const popover = running.window.getByTestId("annotation-note");
        await pointAndClick(running.window, popover.getByTestId("annotation-note-start"));
        await running.window.keyboard.insertText("第一章核心降温数据");
        await pointAndClick(running.window, popover.getByTestId("annotation-note-save"));
        await expect(popover).toContainText("第一章核心降温数据");
        await running.window.keyboard.press("Escape");

        const more = viewer.getByTestId("document-file-menu").first();
        await pointAndClick(running.window, more);
        await pointAndClick(
          running.window,
          running.window.getByTestId("document.showAnnotations").first(),
        );
        const annotations = running.window.getByTestId("annotations-panel");
        await expect(annotations).toBeVisible();
        const row = annotations.getByTestId("annotation-row").first();
        await expect(row).toContainText(PAPER_1_QUOTE);
        await row.click({ button: "right" });
        await pointAndClick(
          running.window,
          row.locator('[data-testid="annotation.addToNote"]').first(),
        );

        const note = frontMind(running.window);
        const quote = note.locator("blockquote").first();
        await expect(quote).toContainText(PAPER_1_QUOTE, { timeout: 20_000 });
        await expect(quote.getByTestId("citation-chip")).toHaveAttribute("data-check", "found");
      },
    );

    await timer.step(
      "name the thesis chapter Note, write with a footnote, and ask own AI to write and cite",
      async () => {
        // Rename the active Note tab via double-click + keyboard.
        const activeTab = running.window.locator(
          '[data-testid="tab-group"][data-focused] [data-testid="mind-tab"][aria-selected="true"]',
        );
        await activeTab.dblclick();
        const rename = running.window.getByTestId("tab-rename");
        await expect(rename).toBeVisible();
        await rename.fill("第一章 文献综述");
        await rename.press("Enter");
        await expect(activeTab).toContainText("第一章 文献综述");

        // Write a body paragraph and insert a Chinese footnote through ⌘K.
        const note = frontMind(running.window);
        const editor = note.getByTestId("mind-editor");
        await pointAndClick(running.window, editor.locator("blockquote p").first());
        await running.window.keyboard.press("End");
        await running.window.keyboard.press("Enter");
        await running.window.keyboard.press("Enter");
        await running.window.keyboard.insertText("综上，城市绿地布局对缓解夜间热岛效应至关重要。");
        await runCommand(running.window, "footnote.insert", "插入脚注");
        const fnPopover = running.window.getByTestId("footnote-popover");
        const fnField = fnPopover.getByTestId("footnote-text");
        await expect(fnField).toBeFocused();
        await running.window.keyboard.insertText(FOOTNOTE_TEXT);
        await running.window.keyboard.press("Enter");
        await expect(fnPopover).toHaveCount(0);
        await expect(editor.getByTestId("footnote-marker")).toHaveCount(1);
        await expect(running.window.getByTestId("footnote-area")).toContainText(
          FOOTNOTE_TEXT.slice(0, -1),
        );

        // Ask the User's own AI in the Note to draft the second cited paragraph, then check and add its Citation.
        await writeOwnAiScenario(scenarioDir, {
          mode: "cite-script",
          via: "files",
          target: "both",
          paragraph: "¶end+",
          entries: [{ text: PAPER_2_LINE }],
          reply: "已结合河岸带植被文献补充了第二段综述内容。",
        });
        await askInNoteByKeyboard(
          running.window,
          "请结合河岸带植被文献，帮我补充第二段综述。",
          "已结合河岸带植被文献补充了第二段综述内容。",
        );
        await expect(editor).toContainText(PAPER_2_LINE, { timeout: 30_000 });

        await askInNoteByKeyboard(running.window, "核对这篇笔记", "已核对");
        const card = await checkCard(running.window);
        const addAll = card.getByTestId("found-passages-add");
        await expect(addAll).toBeVisible({ timeout: 30_000 });
        await pointAndClick(running.window, addAll);
        await expect(card.getByTestId("health-notYetCited")).toHaveCount(0, { timeout: 20_000 });
        await running.window.keyboard.press("Escape");
        await expect(noteCheck(running.window)).toBeVisible();
        await expect(editor.getByTestId("citation").nth(1)).toBeVisible({ timeout: 20_000 });
      },
    );

    let firstWordExport = "";
    await timer.step("verify GB/T 7714 formatting and export chapter to Word", async () => {
      const prompt = running.window.getByTestId("citation-style-prompt");
      const references = running.window.getByTestId("references");
      if (await prompt.isVisible()) {
        await pointAndClick(
          running.window,
          prompt.getByTestId("citation-style-prompt-choice").first(),
        );
      } else if ((await references.count()) === 0) {
        await runCommand(running.window, "mind.citationStyle", "引用格式");
        const picker = running.window.getByTestId("citation-style-picker");
        await expect(picker.getByTestId("citation-style-search")).toBeFocused();
        await running.window.keyboard.insertText("国标");
        await running.window.keyboard.press("Enter");
        await expect(picker).toBeHidden();
      }
      await expect(references).toHaveAttribute("data-style", "gb-t-7714-2015-numeric", {
        timeout: 20_000,
      });
      await expect(references.getByRole("heading")).toHaveText("参考文献");
      await expect(references.getByTestId("references-style")).toHaveText(
        "GB/T 7714—2015（顺序编码制）",
      );
      await expect(references).toContainText("张三");
      await expect(references).toContainText("地理学报");
      await expect(references).toContainText("林明");
      await expect(references).toContainText("生态学报");

      await exportFromMenu(running.window);
      const result = running.window.getByTestId("export-result");
      await expect(result).toHaveAttribute("data-state", "saved", { timeout: 30_000 });
      firstWordExport = (await result.getByTestId("export-done").getAttribute("title")) ?? "";
      expect(firstWordExport).toMatch(/\.docx$/);

      const docx = unzip(await readFile(firstWordExport));
      const docText = textOf(part(docx, "word/document.xml"));
      const footnotesXml = part(docx, "word/footnotes.xml");
      expect(docText).toContain(PAPER_1_QUOTE);
      expect(docText).toContain(PAPER_2_LINE.slice(0, -1));
      expect(docText).toContain("参考文献");
      expect(docText).toContain("张三");
      expect(docText).toContain("地理学报");
      expect(docText).toContain("林明");
      expect(docText).toContain("生态学报");
      expect(docText).toContain("[J/OL]");
      expect(docText).toContain("DOI:10.5555/greenspace-2024");
      expect(docText).toContain("DOI:10.5555/riparian-2025");
      const footnoteText = textOf(footnotesXml).trim();
      expect(footnoteText).toContain(FOOTNOTE_TEXT.slice(0, -1));
      expect(footnoteText).toMatch(/。$/);
    });

    await timer.step("restart app in the middle and verify Chinese state persists", async () => {
      await running.app.close();
      running = await launchApp(dataDir, launchOpts);
      await setWindowSize(running.app, running.window, 1440, 900);
      await dismissChatSetup(running.window);
      await assertNoBuiltInChatModel(running.window);
      await expect(running.window.locator("html")).toHaveAttribute("lang", "zh-CN");

      await openFromAll(running.window, "第一章 文献综述", false);
      const note = frontMind(running.window);
      await expect(note.getByTestId("mind-editor")).toContainText(PAPER_1_QUOTE, {
        timeout: 30_000,
      });
      await expect(note.getByTestId("mind-editor")).toContainText(PAPER_2_LINE.slice(0, -1));
      await expect(running.window.getByTestId("footnote-area")).toContainText(
        FOOTNOTE_TEXT.slice(0, -1),
      );
      const references = running.window.getByTestId("references");
      await expect(references).toHaveAttribute("data-style", "gb-t-7714-2015-numeric");
      await expect(references).toContainText("张三");
      await expect(references).toContainText("林明");
    });

    await timer.step(
      "bring supervisor's commented Word file back in, answer comments, edit, and export again",
      async () => {
        const supervisorComment = commented(
          0,
          SUPERVISOR_NAME,
          SUPERVISOR_COMMENT,
          run(PAPER_2_LINE),
        );
        const commentedPath = join(sources, "第一章 文献综述（导师批注）.docx");
        await writeFile(
          commentedPath,
          wordFile({
            body: [
              paragraph(`城市绿地综述：${PAPER_1_QUOTE}。`),
              paragraph(
                `${supervisorComment.inline}${tracked("ins", 2, SUPERVISOR_NAME, "（建议补充图表）")}`,
              ),
              paragraph("结语：绿地与水体协同配置可有效改善夏季热环境。"),
            ].join(""),
            comments: supervisorComment.comment,
          }),
        );

        await interceptOpenDialog(running.app, commentedPath);
        const dialog = await importWordFromMenu(running.window);
        await dialog.getByTestId("word-import-origin-own").check();
        await dialog.getByTestId("word-import-add-original").uncheck();
        await pointAndClick(running.window, dialog.getByTestId("word-import-confirm"));
        await expect(dialog).toBeHidden({ timeout: 30_000 });

        const editor = frontMind(running.window).getByTestId("mind-editor");
        await expect(editor).toContainText(PAPER_2_LINE, { timeout: 30_000 });
        const commentsCount = running.window.locator(
          '[data-testid="tab-group"][data-focused] [data-testid="comments-count"]',
        );
        await expect(commentsCount).toBeVisible({ timeout: 20_000 });
        await expect(commentsCount).toContainText("1");
        let commentCard = running.window.locator('[data-testid^="comment-card-"]').first();
        if (!(await commentCard.isVisible())) {
          await pointAndClick(running.window, commentsCount);
          const list = running.window.getByTestId("comments-list");
          await expect(list).toBeVisible();
          await expect(list).toContainText(SUPERVISOR_NAME);
          await expect(list).toContainText(SUPERVISOR_COMMENT);
          await pointAndClick(
            running.window,
            list.locator('[data-testid^="comments-row-"]').first(),
          );
          commentCard = running.window
            .locator('.comment-card-place--asked [data-testid^="comment-card-"]')
            .first();
        }
        await expect(commentCard).toBeVisible({ timeout: 20_000 });
        await expect(commentCard).toContainText(SUPERVISOR_NAME);
        await expect(commentCard).toContainText(SUPERVISOR_COMMENT);

        // Answer the supervisor's comment in Chinese.
        const replyButton = commentCard.locator('[data-testid^="comment-reply-"]').first();
        await expect(replyButton).toHaveText("回复");
        await pointAndClick(running.window, replyButton);
        await expect(commentCard.locator(".comment-field").first()).toBeFocused();
        await running.window.keyboard.insertText(STUDENT_REPLY);
        await pointAndClick(
          running.window,
          commentCard.locator('[data-testid^="comment-reply-send-"]').first(),
        );
        await expect(commentCard).toContainText(STUDENT_REPLY);
        const askedCard = running.window.locator(
          '.comment-card-place--asked [data-testid^="comment-card-"]',
        );
        if (await askedCard.isVisible()) {
          await running.window.keyboard.press("Escape");
          await expect(askedCard).toHaveCount(0);
        }

        // Revise the chapter body text in Chinese.
        const lastParagraph = editor.locator("p", { hasText: "结语：" }).first();
        await pointAndClick(running.window, lastParagraph);
        await focusSettled(running.window, editor);
        await running.window.keyboard.press(
          process.platform === "darwin" ? "Meta+ArrowRight" : "End",
        );
        await running.window.keyboard.insertText(STUDENT_ADDITION);
        await expect(editor).toContainText(STUDENT_ADDITION);

        // Export the answered Word file again and verify its contents on disk.
        await exportFromMenu(running.window);
        const result = running.window.getByTestId("export-result");
        await expect(result).toHaveAttribute("data-state", "saved", { timeout: 30_000 });
        const secondWordExport =
          (await result.getByTestId("export-done").getAttribute("title")) ?? "";
        expect(secondWordExport).toMatch(/\.docx$/);
        expect(secondWordExport).not.toBe(firstWordExport);

        const returned = unzip(await readFile(secondWordExport));
        const returnedDoc = part(returned, "word/document.xml");
        const returnedText = textOf(returnedDoc);
        const returnedComments = part(returned, "word/comments.xml");
        expect(returnedText).toContain(PAPER_2_LINE.slice(0, -1));
        expect(returnedText).toContain(STUDENT_ADDITION);
        expect(returnedDoc).toContain(`w:author="${STUDENT_NAME}"`);
        expect(returnedComments).toContain(SUPERVISOR_NAME);
        expect(returnedComments).toContain(SUPERVISOR_COMMENT);
        expect(returnedComments).toContain(STUDENT_NAME);
        expect(returnedComments).toContain(STUDENT_REPLY);
      },
    );

    timer.summary();
  } finally {
    await running.app.close();
  }
});
