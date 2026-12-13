import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  launchApp,
  newMind,
  openExample,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * The first run ends at the first checked Answer (#2867): once the User's own AI works and the
 * first Answer lands, nothing asks for more setup, and nothing offers what to try next.
 * Meeting transcription and sorting are set up where they are first used (the record sheet and
 * Organize). In English and Chinese, on a fresh profile.
 */

/** What the two lines said, in each language: the count of steps left, and what to try next. */
const GONE = {
  en: { setup: /more to set up|Skip these steps/, next: /Try next|Compare documents in a table/ },
  "zh-CN": { setup: /项可设置|跳过这些步骤/, next: /接下来可以试试|用表格对比文档/ },
} as const;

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

for (const language of ["en", "zh-CN"] as const) {
  test(`on a fresh profile, after the first checked Answer no setup or Try next line shows (${language})`, async () => {
    test.setTimeout(180_000);
    const notes = join(sources, "Harbour notes.md");
    await writeFile(
      notes,
      "# Harbour notes\n\nThe harbour master publishes the tide tables every January.\n",
    );
    const shim = await installOwnAiDriverShim(binDir);
    await writeOwnAiScenario(scenarioDir, {
      mode: "cite-script",
      target: "reply",
      entries: [{ text: "Your Documents cover the harbour tide tables." }],
      reply: "Your Documents cover the harbour tide tables.",
    });
    const { app, window } = await launchApp(dataDir, {
      examples: true,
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

      await newMind(window);
      await askNoteOwnAi(window, "What is in my Documents?", { openReply: true });
      // The Note input stays, the old assistant panel stays hidden, and nothing asks to set up.
      await expect(window.getByTestId("note-ask-input")).toBeVisible();
      await expect(window.getByTestId("assistant")).toBeHidden();
      await expect(window.getByTestId("mind-pane")).not.toContainText(GONE[language].setup);
      await expect(window.getByTestId("sidebar")).not.toContainText(GONE[language].setup);

      // A file of their own and the example's first checked Citation: still nothing to set up
      // or to try next, in the example or sidebar.
      await addDocuments(window, [notes]);
      await openExample(window);
      const pane = window.getByTestId("mind-pane");
      const citations = pane.getByTestId("mind-editor").getByTestId("citation-chip");
      await expect(citations.nth(0)).toHaveAttribute("data-check", "found", { timeout: 20_000 });
      await pointAndClick(window, citations.nth(0));
      await window.keyboard.press("Escape");
      for (const line of [GONE[language].setup, GONE[language].next]) {
        await expect(pane).not.toContainText(line);
        await expect(window.getByTestId("sidebar")).not.toContainText(line);
      }
    } finally {
      await app.close();
    }
  });
}
