/**
 * Choosing a service is the consent for what it sends (ADR-0022, #718): the
 * provider's page says what goes to it, and no dialog follows, neither before
 * the first Answer nor for Tags. No provider is added in IncarnaMind (#3767): the
 * profile's provider is saved through the bridge. Tagging,
 * background work, never asks: it waits and says so where its status shows.
 * Set INCARNAMIND_SCREENSHOTS to a folder to keep screenshots of each step.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { expectDocumentAdded } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openProviderRow,
  removeDataFolder,
  saveProvider,
  setLanguage,
} from "./app";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

async function screenshot(window: Page, name: string): Promise<void> {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

const SENDS_EN = {
  lead: "What you check, edit or ask in a call, with the notes and the parts of your Documents it needs, goes to OpenAI. · Details",
  items: [
    "for call help, meeting notes and meeting briefs: the meeting note’s text, earlier call-help replies, matching passages with their Document names and pages, the names, Folders and Tags of up to 50 searchable Documents, a Meeting’s Transcript, and, while you share a window, the text of up to three of its screens and, for a visual question, one frame of it",
    "each sentence you check, with its paragraph, the lines of the note above it that say what it is about (the headings it is under and its section so far, up to about 2,000 characters, never text you excluded), the first words of the clauses, sections or tables of the same text it names (five at most, up to about 150 characters each, never text you excluded) and its figures, and for a worked-out figure, how it was worked out: its label, formula and inputs with their quotes and Document names (for a workbook’s figure, the cells and formulas it was worked out through), or an Analysis’s label and unit, the columns and rows it read and the heading above it; the passages it’s checked against with their Document names, pages or locations and which of a workbook’s rows hold values its formulas worked out; for a figure a check you start works out again over a sheet or a CSV file, the capped report of the code that worked it out (the file’s name and size, the figures and table rows it gave, what it printed, its warnings and errors); for a sentence about your Library itself, which a check you start, or the one on what your own AI writes, counts on this computer from IncarnaMind’s own lists, only the numbers its code gives, never the lists; every sentence of a note or file you check whole, to find its claims, and with each claim how the note or file begins and ends (up to about 400 characters, never text you excluded); the claims of a document you verify, once more with their numbers and pages, to write what it concludes; the heading above a sentence your own AI wrote; and after a new version of a Document, the cited sentences of the notes in its Folder, without how their figures were worked out",
    "the paragraph you pause on and up to 8 matching passages, each with its Document name and location, for writing suggestions",
    "the text you ask Edit with AI to change, the paragraphs it is in and, when the change rewrites or removes cited text, that Citation’s quote",
  ],
};
const SENDS_ZH = {
  lead: "你核对、编辑或在通话中提问的内容，连同所需的笔记和文档内容，会发送给 OpenAI。 · 详情",
  items: [
    "用于通话助手、会议笔记和会前简报：会议笔记正文、此前的通话助手回复、匹配的段落及其文档名称和页码、最多 50 个可搜索文档的名称、文件夹和标签、会议转写稿；共享窗口时，还有其中最多三个画面上的文字，针对画面提问时再加一张截图",
    "你核对的每一句话及其所在段落、笔记中它上方说明它在讲什么的内容（所属的标题和本节前文，最多约 2,000 个字符，不含已排除的内容）、句中提到的同一份文字里的条款、章节或表格的开头文字（最多五处，每处最多约 150 个字符，不含已排除的内容）和数字；句中算出的数字的算法：标签、公式及其输入的引文和文档名称（工作簿中的数字为其经过的单元格和公式），或数据分析的标签和单位、读取的列和行以及上方的标题；以及用于核对的段落、其文档名称、页码或位置和工作簿中哪些行的数值由公式算出；你发起的核对根据表格或 CSV 文件重算数字时，重算代码的报告（有上限）：文件名称和大小、算出的数字和表格行、打印的结果、警告和错误；句子讲的是资料库本身时，你发起的核对和对你的 AI 所写句子的核对会在这台电脑上按 IncarnaMind 自己的清单来数，只发送代码数出的数字，不发送清单；整篇核对笔记或文件时，其中每一句话（用于找出说法），每个说法还会带上笔记或文件开头和结尾的文字（最多约 400 个字符，不含已排除的内容）；核对别人的文件时，找出的说法再带着编号和页码发送一次（用于写出文件的结论）；你的 AI 所写句子上方的标题；文档有新版本后，所在文件夹中笔记里带引用的句子（不含其中数字的算法）",
    "写作建议时你停下的那一段，以及最多 8 个匹配的段落（含文档名称和位置）",
    "你让“用 AI 编辑”修改的文字及其所在段落；修改会改写或删除带引用的文字时，还有该引用的引文",
  ],
};

/** The one line, then Details opening and closing the full list by keyboard. */
async function expectSends(sends: Locator, words: typeof SENDS_EN): Promise<void> {
  await expect(sends.locator("p")).toHaveText(words.lead);
  await expect(sends.getByRole("listitem")).toHaveCount(0);
  const details = sends.getByTestId("provider-sends-details");
  await details.focus();
  await details.press("Enter");
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await expect(sends.getByRole("listitem")).toHaveText(words.items);
  await details.press("Enter");
  await expect(sends.getByRole("listitem")).toHaveCount(0);
}

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

/** Keeps every consent request the core raises from now on, whether or not a dialog shows it. */
async function recordConsentRequests(window: Page): Promise<() => Promise<string[]>> {
  await window.evaluate(() => {
    const scope = globalThis as unknown as { incarnamind: CoreBridge; consentAsked: string[] };
    scope.consentAsked = [];
    scope.incarnamind.on("consent.requested", (request) => {
      scope.consentAsked.push(request.flow.id);
    });
  });
  return () =>
    window.evaluate(() => (globalThis as unknown as { consentAsked: string[] }).consentAsked);
}

/** Saves an OpenAI key through the bridge (#3767), and opens its page in Settings › AI. */
async function openSavedOpenAi(window: Page): Promise<Locator> {
  const providerId = await saveProvider(window, {
    kind: "openai",
    apiKey: "sk-proj-not-a-real-key",
    modelId: "gpt-5.4-mini",
  });
  const settings = await openProviderRow(window, providerId);
  const page = settings.getByTestId("provider-page");
  await expect(page).toBeVisible();
  return page;
}

/** A text file in the sources folder, which the scripted tagger tags "Invoice". */
async function invoice(name: string): Promise<string> {
  const path = join(sources, `${name}.txt`);
  await writeFile(path, `${name}. Amount due: 120 EUR.\n`);
  return path;
}

test("before a model is chosen, no line asks for a model for a new Document, and nothing asks", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  await dismissChatSetup(window);
  const consentAsked = await recordConsentRequests(window);

  await addDocuments(window, [await invoice("Invoice 43")]);

  await expectDocumentAdded(window, "Invoice 43");
  // With no model and no AI, the sidebar has no Tags line (#3767).
  await expect(window.getByTestId("tagging-waiting")).toHaveCount(0);
  await expect(window.getByTestId("consent-dialog")).toBeHidden();
  expect(await consentAsked()).toEqual([]);
  await app.close();
});

test("Settings › AI says in one line what a saved ChatGPT plan sends, with the full list behind Details", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  const providerId = await saveProvider(window, { kind: "chatgpt", modelId: "gpt-5.5" });
  const settings = await openProviderRow(window, providerId);
  const plan = settings.getByTestId("chatgpt-settings");
  await expect(plan).toContainText("No key needed. Counts toward your plan’s limits.");
  const sends = plan.getByTestId("provider-sends");
  await expect(sends.locator("p")).toHaveText(SENDS_EN.lead);
  await sends.getByTestId("provider-sends-details").click();
  await expect(sends.getByRole("listitem")).toHaveText(SENDS_EN.items);
  await plan.scrollIntoViewIfNeeded();
  await screenshot(window, "choosing-line-chatgpt-en");
  await app.close();
});

test("in Chinese, a provider's page in Settings › AI says what goes to it", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  const providerPage = await openSavedOpenAi(window);
  await setLanguage(window, "zh-CN");

  const line = providerPage.getByTestId("provider-sends");
  await expectSends(line, SENDS_ZH);
  await line.scrollIntoViewIfNeeded();
  await screenshot(window, "choosing-line-settings-zh");
  await app.close();
});
