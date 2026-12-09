import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { buildPdf } from "../tests/helpers/pdf";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkNote,
  createDataFolder,
  exportFromMenu,
  frontMind,
  launchApp,
  newMind,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * The newcomer path runs unaided (#763): a first run, a first Answer from the User's own AI,
 * files added, a draft checked against the Documents, an Answer written into the Note, and an
 * export, each with a way on and none of the glossary's left-column words. The example's own
 * Documents are in place, as on a first run.
 */

let dataDir: string;
let sources: string;
let binDir: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  binDir = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(binDir);
  await removeDataFolder(scenarioDir);
});

const TIDES = buildPdf([
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
]);
const CLAIM = "Harbours publish the times of high water every 12 months.";

/**
 * The words a newcomer must never meet on these screens (glossary's left column, #763). A
 * Passage in lowercase is allowed in a sentence, so only its capital form fails.
 */
const CAPITAL_JARGON = /\bPassages?\b/;
const JARGON = {
  en: /\bIndex(?:ing|ed)?\b|\bembeddings?\b|\bre-?rank(?:ing|ed)?\b|chat model|\bmodel ID\b|\bMCP\b|\bstdio\b|OAuth client|\bOCR\b|\bRevoke\b|\bproviders?\b|local mode/i,
  "zh-CN":
    /段落|\b索引\b|嵌入|向量|重排|聊天模型|对话模型|模型 ID|\bMCP\b|\bstdio\b|OAuth|OCR|撤销授权|提供商|服务商|本地模式/i,
};

/** What each screen of the path says, read from the window. */
async function screens(window: Page): Promise<string> {
  const ids = ["sidebar", "mind-editor", "note-ask", "note-column"];
  const parts: string[] = [];
  for (const id of ids) {
    const locator = window.getByTestId(id);
    if ((await locator.count()) === 0) continue;
    parts.push((await locator.first().innerText()).trim());
  }
  return parts.join("\n");
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a newcomer walks the hero path unaided, with no refusal and no jargon, in ${language}`, async () => {
    test.setTimeout(240_000);
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    const shim = await installOwnAiDriverShim(binDir);
    await writeOwnAiScenario(scenarioDir, {
      mode: "cite-script",
      target: "reply",
      entries: [{ text: "Your Documents include the example credit files." }],
      reply: "Your Documents include the example credit files.",
    });
    const { app, window } = await launchApp(dataDir, {
      examples: true,
      home: sources,
      ollama: "http://127.0.0.1:9",
      ownAi: shim,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await setWindowSize(app, window, 1440, 900);
      await acceptPlainTextKeys(window);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await assertNoBuiltInChatModel(window);

      // 1. First run: the first own Question is answered; nothing more is asked of the newcomer.
      await newMind(window);
      await askNoteOwnAi(window, "What is in my Documents?", { openReply: true });
      await expect(window.getByTestId("note-ask-input")).toBeVisible();

      // 2. Add Documents, then check a draft against them.
      await addDocuments(window, [join(sources, "Tides.pdf")]);
      const tidesDocId = await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await core.listDocuments()).find((d) => d.name === "Tides")?.id ?? "";
      });
      expect(tidesDocId).not.toBe("");

      await writeOwnAiCheckConfig(scenarioDir, {
        mode: "normal",
        truth: [
          {
            match: "Harbours publish the times of high water",
            verdict: "supported",
            sourceQuote: CLAIM,
          },
        ],
      });

      // 3. Checking a draft: the sentence the Document states is found.
      await newMind(window);
      const editor = frontMind(window).getByTestId("mind-editor");
      await editor.click();
      await window.keyboard.type(CLAIM);
      await checkNote(window);
      await expect(window.getByTestId("claim-mark")).toHaveAttribute("data-check", "supported", {
        timeout: 30_000,
      });

      // 4. An Answer about the file, written into the Note.
      await writeOwnAiScenario(scenarioDir, {
        mode: "cite-script",
        target: "note",
        entries: [
          {
            docId: tidesDocId,
            quoteMatch: "high water every 12 months",
            text: "High water times are published annually {{H}}.",
          },
        ],
        reply: "Added the tide table summary to the Note.",
      });
      await askNoteOwnAi(window, "What do the tide tables say?");
      await expect(editor).toContainText("High water times are published annually");
      await expect(window.getByTestId("note-ask-undo")).toBeVisible();

      // 5. Export: the first save asks nothing, and its line says it is saved.
      await exportFromMenu(window, "docx");
      await expect(window.getByTestId("export-result").getByTestId("export-saved")).toContainText(
        ".docx",
        { timeout: 30_000 },
      );

      // No refusal without a button, and no word the glossary says to leave out, on the screens walked.
      const text = await screens(window);
      expect(text, `${language}: ${text}`).not.toMatch(JARGON[language]);
      if (language === "en") expect(text, `en: ${text}`).not.toMatch(CAPITAL_JARGON);
      const alerts = window.locator('[data-testid="mind-editor"], [data-testid="note-column"]');
      for (const alert of await alerts.all()) {
        const lines = alert.locator('[role="alert"]');
        for (const alertLine of await lines.all()) {
          if (!(await alertLine.isVisible())) continue;
          await expect(alertLine.locator("button")).not.toHaveCount(0);
        }
      }
    } finally {
      await app.close();
    }
  });
}
