import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  expectReadyDocuments,
  frontMind,
  launchApp,
  markSteps,
  motionSettled,
  nameMind,
  newMind,
  openDocumentAt,
  openExample,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  useOutputLocation as setOutputLocation,
  setWindowSize,
  wordsBox,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  checkAndCiteInNote,
  connectOwnAiStandIn,
  launchWithOwnAi,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * Writing into a Note and exporting (#1940): Add to note from a Document never targets the
 * example Mind and never lists it in the Note picker; an empty note keeps the start guide until
 * the example has been seen, and loses it after; and asking the User's own AI in a Note to write
 * from a Document and exporting the Note to Word takes eight steps or fewer by mouse and keyboard.
 */

const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
]);

const WORDS = {
  en: {
    note: "Harbour notes",
    question: "When do spring tides happen?",
    plain: "Add to note",
    startGuide: "Start in three steps",
    answerGuide: "ask your AI about your Documents. Then press Check to check the note.",
    addDocuments: "Add Documents…",
  },
  "zh-CN": {
    note: "港口笔记",
    question: "大潮 tides 什么时候出现？",
    plain: "添加到笔记",
    startGuide: "三步开始",
    answerGuide: "让你的 AI 基于文档回答，再点“核对”检查整篇笔记。",
    addDocuments: "添加文档…",
  },
} as const;
const LANGUAGES = ["en", "zh-CN"] as const;
const WIDTHS = [900, 1600] as const;

let dataDir: string;
let sources: string;
let outputDir: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  outputDir = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
  await removeDataFolder(outputDir);
  await removeDataFolder(scenarioDir);
});

/** The example's Mind id and tab, once it is opened from its row. */
async function exampleTaken(window: Page) {
  await openExample(window);
  await expect(window.getByTestId("example-line")).toBeVisible();
  const mindId = await frontMind(window).getAttribute("data-mind-id");
  return {
    mindId,
    tab: window.locator(`[data-testid="mind-tab"][data-mind-id="${mindId}"]`),
    editor: window
      .locator(`[data-testid="mind-pane"][data-mind-id="${mindId}"]`)
      .getByTestId("mind-editor"),
  };
}

/** Drags across words of a PDF page's text layer once layout motion has settled. */
async function dragPdfWords(window: Page, pageNumber: number, words: string): Promise<void> {
  const page = window.getByTestId("viewer").locator(`[data-page-number="${pageNumber}"]`);
  const layer = page.locator(".textLayer");
  await expect(page).toHaveAttribute("data-drawn", "true");
  await expect(layer).toContainText(words);
  await motionSettled(window);
  const { start, end } = await wordsBox(layer, words);
  await window.mouse.move(start.x - 8, start.y, { steps: 4 });
  await window.mouse.move(start.x + 1, start.y, { steps: 2 });
  await window.mouse.down();
  await window.mouse.move(end.x + 2, end.y, { steps: 12 });
  await window.mouse.up();
  await expect(window.getByTestId("viewer-selection-menu")).toBeVisible();
}

for (const language of LANGUAGES) {
  const w = WORDS[language];

  for (const width of WIDTHS) {
    test(`Add to note never targets the example, and writes into the User's own note, at ${width} px (${language})`, async () => {
      const { app, window } = await launchApp(dataDir, { examples: true });
      try {
        await dismissChatSetup(window);
        await assertNoBuiltInChatModel(window);
        await setWindowSize(app, window, width, 760);
        await setLanguage(window, language);
        const example = await exampleTaken(window);
        // The example's Citations start unchecked on the same Document and share number 1 until
        // its PDFs finish reading and locate each quote's page.
        await expect(example.editor.getByTestId("citation-chip").first()).toHaveAttribute(
          "data-check",
          "found",
          { timeout: 30_000 },
        );
        await expect(
          example.editor.locator('[data-testid="citation-chip"][data-check="checking"]'),
        ).toHaveCount(0, { timeout: 30_000 });
        const beforeText = (await example.editor.textContent()) ?? "";
        const beforeQuotes = await example.editor.locator("blockquote").count();

        // Add a PDF and open it beside the example Mind.
        const tidesPath = join(sources, "Tides.pdf");
        await writeFile(tidesPath, TIDES);
        await addDocuments(window, [tidesPath]);
        const tidesId = await documentIdOf(window, "Tides");
        await openDocumentAt(window, { documentId: tidesId });

        // Selecting words in the Document with only the example Mind open asks which Note instead
        // of writing into the example, and the picker never lists the example Mind.
        await dragPdfWords(window, 1, "The Moon raises two bulges");
        const addButton = window.getByTestId("viewer-selection-add");
        await expect(addButton).toHaveText(w.plain);
        await expect(addButton).toHaveAttribute("aria-haspopup", "dialog");
        await pointAndClick(window, addButton);

        const picker = window.getByTestId("add-to-picker");
        await expect(picker).toBeVisible();
        const targets = await picker
          .getByTestId("add-to-option")
          .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-target")));
        expect(targets).not.toContain(example.mindId);
        await window.keyboard.press("Escape");
        await expect(picker).toHaveCount(0);

        // Create a Note of the User's own: at 1600 px (side by side) Add to note writes straight
        // into it without the picker; at 900 px (merged tabs) the picker lists the User's own Note
        // and still excludes the example.
        await newMind(window);
        await nameMind(window, w.note);
        const ownId = await frontMind(window).getAttribute("data-mind-id");
        await openDocumentAt(window, { documentId: tidesId });
        await dragPdfWords(window, 1, "The Moon raises two bulges");
        if (width >= 1600) {
          await expect(addButton).not.toHaveAttribute("aria-haspopup", "dialog");
          await pointAndClick(window, addButton);
          await expect(picker).toHaveCount(0);
        } else {
          await pointAndClick(window, addButton);
          await expect(picker).toBeVisible();
          const mergedTargets = await picker
            .getByTestId("add-to-option")
            .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-target")));
          expect(mergedTargets).toContain(ownId);
          expect(mergedTargets).not.toContain(example.mindId);
          await motionSettled(window);
          await pointAndClick(window, picker.locator(`[data-target="${ownId}"]`));
        }

        const ownEditor = window
          .locator(`[data-testid="mind-pane"][data-mind-id="${ownId}"]`)
          .getByTestId("mind-editor");
        await expect(ownEditor.locator("blockquote")).toContainText("The Moon raises two bulges");
        await expect(ownEditor.getByTestId("citation-chip").first()).toHaveAttribute(
          "data-check",
          "found",
        );

        // The example Mind is untouched.
        await pointAndClick(window, example.tab);
        await expect(example.editor.locator("blockquote")).toHaveCount(beforeQuotes);
        expect(await example.editor.textContent()).toBe(beforeText);
      } finally {
        await app.close();
      }
    });

    test(`an empty note keeps the start guide until the example has been seen, and loses it after, at ${width} px (${language})`, async () => {
      const { app, window } = await launchApp(dataDir, { examples: true });
      try {
        await dismissChatSetup(window);
        await assertNoBuiltInChatModel(window);
        await setWindowSize(app, window, width, 760);
        await setLanguage(window, language);
        const example = await exampleTaken(window);
        // The example has been seen, so no second guide in the User's own empty note.
        await newMind(window);
        const guide = window.getByTestId("start-guide");
        await expect(guide).toHaveCount(0);

        // A device where the example never showed keeps the guide; showing it takes the guide away.
        await pointAndClick(window, example.tab.locator("..").getByTestId("tab-close"));
        await markSteps(window, { seen: false });
        await newMind(window);
        const emptyId = await frontMind(window).getAttribute("data-mind-id");
        await expect(guide).toBeVisible();
        await expect(guide).toContainText(w.startGuide);
        await expect(guide).toContainText(w.answerGuide);
        await expect(guide).toContainText(w.addDocuments);
        await openExample(window);
        await expect(window.getByTestId("example-line")).toBeVisible();
        await pointAndClick(
          window,
          window.locator(`[data-testid="mind-tab"][data-mind-id="${emptyId}"]`),
        );
        await expect(guide).toHaveCount(0);
      } finally {
        await app.close();
      }
    });

    test(`from a first request in a Note to a Word file takes eight steps or fewer, by mouse and by keyboard, at ${width} px (${language})`, async () => {
      test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
      const { app, window } = await launchWithOwnAi(dataDir, {
        extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
      });
      try {
        await dismissChatSetup(window);
        await setWindowSize(app, window, width, 760);
        await setLanguage(window, language);
        await connectOwnAiStandIn(window);
        const tidesPath = join(sources, "Tides.pdf");
        await writeFile(tidesPath, TIDES);
        await addDocuments(window, [tidesPath]);
        await expectReadyDocuments(window, 1);
        await setOutputLocation(window, outputDir);

        await writeOwnAiScenario(scenarioDir, {
          mode: "cite-script",
          target: "note",
          via: "files",
          entries: [
            {
              text: "# Spring tides\n\nSpring tides happen at new moon and at full moon.",
            },
          ],
          reply: "Wrote the answer into the note.",
        });

        const done = window.getByTestId("export-result").getByTestId("export-done");

        // By mouse: ask in the Note's own box, Check to add its Citation, then Export -> Word.
        await newMind(window);
        await askNoteOwnAi(window, w.question);
        await expect(frontMind(window).getByTestId("mind-editor")).toContainText(
          "Spring tides happen at new moon and at full moon",
        );
        await checkAndCiteInNote(window);
        await expect(frontMind(window).getByTestId("citation-chip").first()).toHaveAttribute(
          "data-check",
          "found",
        );

        let steps = 0;
        const click = async (target: Locator) => {
          steps++;
          await pointAndClick(window, target);
        };
        await click(window.getByTestId("export-mind"));
        await click(window.getByTestId("export-menu").getByTestId("export-as-docx"));
        await expect(done).toBeVisible();
        expect(steps, "the mouse path's steps").toBeLessThanOrEqual(8);

        // By keyboard: ask in a second Note, then ⇧⌘E exports it as Word.
        await newMind(window);
        await askNoteOwnAi(window, w.question);
        await expect(window.getByTestId("mind-tab")).toHaveCount(2);
        await expect(frontMind(window).getByTestId("mind-editor")).toContainText(
          "Spring tides happen at new moon and at full moon",
        );
        let keys = 0;
        await pointAndClick(window, frontMind(window).getByTestId("mind-editor"));
        keys++;
        await window.keyboard.press("ControlOrMeta+Shift+E");
        keys++;
        await expect(done).toBeVisible();
        expect(keys, "the keyboard path's steps").toBeLessThanOrEqual(8);

        // Both exports wrote their Word file.
        await expect
          .poll(
            async () => (await readdir(outputDir)).filter((name) => name.endsWith(".docx")).length,
          )
          .toBe(2);
      } finally {
        await app.close();
      }
    });
  }
}
