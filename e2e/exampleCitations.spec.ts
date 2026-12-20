import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  acceptPlainTextKeys,
  coreOf,
  createDataFolder,
  frontMind,
  launchApp,
  openExample,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  checkAndCiteInNote,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

const mindTitle = (window: Page) => window.getByTestId("mind-editor").locator("h1");

const ENGLISH_QUESTION =
  "What does each Document say about net debt to EBITDA and the leverage limit?";
const CHINESE_QUESTION = "每份文档对净债务与 EBITDA 之比和杠杆率上限怎么说？";

const EN_Q3_QUOTE = "Net debt to EBITDA was 3.1 times at the end of the quarter";
const EN_SFA_QUOTE =
  "The Company shall ensure that Leverage in respect of each Relevant Period does not exceed 3.5:1.";
const ZH_SFA_QUOTE =
  "“EBITDA”指任一相关期间内集团扣除利息、税项、折旧及摊销前的合并经营利润，以该相关期间的合规证明所载数额为准。";
const ZH_Q3_QUOTE = "基础 EBITDA 为 9,600 万英镑，上年同期为 1.18 亿英镑。";

let dataDir: string;
let binDir: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  binDir = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(binDir);
  await removeDataFolder(scenarioDir);
});

async function waitExampleReady(window: Page): Promise<void> {
  const checks = window
    .getByTestId("mind-pane")
    .getByTestId("mind-editor")
    .getByTestId("citation-chip");
  await expect(checks).toHaveCount(2);
  for (const chip of await checks.all()) {
    await expect(chip).toHaveAttribute("data-check", "found", { timeout: 30_000 });
  }
}

async function expectCitedPage(
  window: Page,
  container: Locator,
  index: number,
  document: string,
  quote: string,
): Promise<void> {
  const chip = container.getByTestId("citation-chip").nth(index);
  await expect(chip).toHaveAttribute("data-check", "found", { timeout: 15_000 });
  await pointAndClick(window, chip);
  await expect(window.getByTestId("viewer-removed")).toHaveCount(0);
  await expect(window.getByTestId("viewer-title")).toHaveText(document);
  await expect(window.getByTestId("pdf-page-number")).toHaveValue("1");
  const highlight = window
    .getByTestId("viewer")
    .locator('[data-page-number="1"] [data-quote-highlight]');
  await expect(highlight.first()).toBeInViewport();
  // The PDF's text layer can leave out a space between two words of a quote.
  const unspaced = (text: string) => text.replace(/\s+/g, "");
  await expect
    .poll(async () => unspaced((await highlight.allTextContents()).join("")))
    .toContain(unspaced(quote));
  await window.keyboard.press("Escape");
}

test("an English Conversation's Citations open their original pages after the interface language becomes Chinese, and after a restart (#1794)", async () => {
  const shim = await installOwnAiDriverShim(binDir);
  const first = await launchApp(dataDir, {
    examples: true,
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await acceptPlainTextKeys(first.window);
  await openExample(first.window);
  await setWindowSize(first.app, first.window, 1440, 900);
  await connectOwnAiStandIn(first.window);
  await waitExampleReady(first.window);

  await writeOwnAiScenario(scenarioDir, {
    mode: "cite-script",
    target: "note",
    via: "files",
    entries: [
      {
        text: "Net debt to EBITDA was 3.1 times at quarter end.",
      },
      {
        text: "Leverage shall not exceed 3.5:1 under the senior facilities agreement.",
      },
    ],
  });
  await askNoteOwnAi(first.window, ENGLISH_QUESTION);
  await checkAndCiteInNote(first.window);
  const editor = frontMind(first.window).getByTestId("mind-editor");
  const total = await editor.getByTestId("citation-chip").count();
  expect(total).toBeGreaterThanOrEqual(4);

  await setLanguage(first.window, "zh-CN");
  await expectCitedPage(
    first.window,
    frontMind(first.window).getByTestId("mind-editor"),
    total - 2,
    "Northwind Retail · Q3 2026 results",
    EN_Q3_QUOTE,
  );
  await expectCitedPage(
    first.window,
    frontMind(first.window).getByTestId("mind-editor"),
    total - 1,
    "Northwind Retail · Senior facilities agreement (excerpt)",
    EN_SFA_QUOTE,
  );
  await expect(mindTitle(first.window)).toHaveText("Draft: credit committee paper");
  await first.app.close();

  const again = await launchApp(dataDir, {
    examples: true,
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await setWindowSize(again.app, again.window, 1440, 900);
  await assertNoBuiltInChatModel(again.window);
  const reopened = frontMind(again.window).getByTestId("mind-editor");
  await expect(reopened.getByTestId("citation-chip")).toHaveCount(total);
  await expectCitedPage(
    again.window,
    reopened,
    total - 2,
    "Northwind Retail · Q3 2026 results",
    EN_Q3_QUOTE,
  );
  await expectCitedPage(
    again.window,
    reopened,
    total - 1,
    "Northwind Retail · Senior facilities agreement (excerpt)",
    EN_SFA_QUOTE,
  );
  await again.app.close();
});

test("a Chinese Conversation's Citations open their original pages after the interface language becomes English, and after a restart (#1794)", async () => {
  const shim = await installOwnAiDriverShim(binDir);
  const first = await launchApp(dataDir, {
    examples: true,
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await acceptPlainTextKeys(first.window);
  await openExample(first.window);
  await setWindowSize(first.app, first.window, 1440, 900);
  await setLanguage(first.window, "zh-CN");
  await expect(mindTitle(first.window)).toHaveText("授信委员会报告（草稿）", { timeout: 30_000 });
  await connectOwnAiStandIn(first.window);
  await waitExampleReady(first.window);

  await writeOwnAiScenario(scenarioDir, {
    mode: "cite-script",
    target: "note",
    via: "files",
    entries: [
      {
        text: "“EBITDA”指任一相关期间内集团扣除利息、税项、折旧及摊销前的合并经营利润，以该相关期间的合规证明所载数额为准。",
      },
      {
        text: "第三季度业绩中基础 EBITDA 为 9,600 万英镑。",
      },
    ],
  });
  await askNoteOwnAi(first.window, CHINESE_QUESTION);
  await checkAndCiteInNote(first.window, "核对这篇笔记。");
  const editor = frontMind(first.window).getByTestId("mind-editor");
  const total = await editor.getByTestId("citation-chip").count();
  expect(total).toBeGreaterThanOrEqual(4);

  await setLanguage(first.window, "en");
  await expectCitedPage(
    first.window,
    frontMind(first.window).getByTestId("mind-editor"),
    total - 2,
    "Northwind Retail · 优先级贷款协议（节选）",
    ZH_SFA_QUOTE,
  );
  await expectCitedPage(
    first.window,
    frontMind(first.window).getByTestId("mind-editor"),
    total - 1,
    "Northwind Retail · 2026 年第三季度业绩",
    ZH_Q3_QUOTE,
  );
  await expect(mindTitle(first.window)).toHaveText("授信委员会报告（草稿）");
  await first.app.close();

  const again = await launchApp(dataDir, {
    examples: true,
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await setWindowSize(again.app, again.window, 1440, 900);
  await assertNoBuiltInChatModel(again.window);
  const reopened = frontMind(again.window).getByTestId("mind-editor");
  await expect(reopened.getByTestId("citation-chip")).toHaveCount(total);
  await expectCitedPage(
    again.window,
    reopened,
    total - 2,
    "Northwind Retail · 优先级贷款协议（节选）",
    ZH_SFA_QUOTE,
  );
  await expectCitedPage(
    again.window,
    reopened,
    total - 1,
    "Northwind Retail · 2026 年第三季度业绩",
    ZH_Q3_QUOTE,
  );
  await again.app.close();
});

test("a Citation written into a Note about the example opens its original page after the interface language becomes Chinese (#1830)", async () => {
  const shim = await installOwnAiDriverShim(binDir);
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await acceptPlainTextKeys(window);
  await openExample(window);
  await setWindowSize(app, window, 1440, 900);
  await connectOwnAiStandIn(window);
  await waitExampleReady(window);

  await writeOwnAiScenario(scenarioDir, {
    mode: "cite-script",
    target: "note",
    via: "files",
    entries: [
      {
        text: "Net debt to EBITDA was 3.1 times at quarter end.",
      },
      {
        text: "Leverage shall not exceed 3.5:1 under the senior facilities agreement.",
      },
    ],
  });

  await askNoteOwnAi(window, ENGLISH_QUESTION);
  await checkAndCiteInNote(window);
  const copy = frontMind(window).getByTestId("mind-editor");
  const total = await copy.getByTestId("citation-chip").count();
  expect(total).toBeGreaterThanOrEqual(4);
  await expect(copy.getByTestId("citation-chip").nth(total - 2)).toHaveAttribute(
    "data-check",
    "found",
  );
  await expect(copy.getByTestId("citation-chip").nth(total - 1)).toHaveAttribute(
    "data-check",
    "found",
  );

  // Delete the Note conversation so only the Citations in the Note keep the English example intact.
  await (await coreOf(window)).evaluate(async (core) => {
    for (const conv of await core.listNoteConversations()) {
      await core.deleteNoteConversation(conv.conversationId);
    }
  });

  await setLanguage(window, "zh-CN");
  const titles = await (await coreOf(window)).evaluate(async (core) =>
    (await core.listMinds()).map((mind) => mind.title),
  );
  expect(titles).toContain("Draft: credit committee paper");

  await expectCitedPage(window, copy, total - 2, "Northwind Retail · Q3 2026 results", EN_Q3_QUOTE);
  await expectCitedPage(
    window,
    copy,
    total - 1,
    "Northwind Retail · Senior facilities agreement (excerpt)",
    EN_SFA_QUOTE,
  );
  await app.close();
});
