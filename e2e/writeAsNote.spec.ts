import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  markSteps,
  newMind,
  openExample,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * "Write as a note" (#1940): the first, labelled button under every Answer makes a note,
 * opens it beside, writes the Answer in with Undo; Add to note never targets the example,
 * by the picker, ⌘⇧A or a viewer selection; the composer says what it can write; a note
 * lists its chat in its ⋯ and History names that chat by its first Question, also after the
 * tab closes and after a restart (#2310); an empty note keeps no second start guide once the
 * first-run card was seen, and keeps it until then. The scripted model answers from the
 * Document, with a Citation.
 */

const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
]);

const WORDS = {
  en: {
    note: "Harbour notes",
    question: "When do spring tides happen?",
    write: "Write as a note",
    plain: "Add to note",
    choose: "Choose a note to add it to",
    named: (note: string) => `Add to “${note}”`,
    added: (note: string) => `Added to “${note}”`,
    wrote: (note: string) => `Wrote “${note}”`,
    kept: "Kept the Block you edited",
    placeholder: "Ask, or say ‘write a note on…’",
    chat: "This note’s chat",
    startGuide: "Start in three steps",
    answerGuide: "add the Answer to your note with one click.",
    addDocuments: "Add Documents…",
  },
  "zh-CN": {
    note: "港口笔记",
    question: "大潮 tides 什么时候出现？",
    write: "写成笔记",
    plain: "添加到笔记",
    choose: "选择要添加到的笔记",
    named: (note: string) => `添加到“${note}”`,
    added: (note: string) => `已添加到“${note}”`,
    wrote: (note: string) => `已写入“${note}”`,
    kept: "保留了 1 个你编辑过的块",
    placeholder: "提问，或说“写一篇关于……的笔记”",
    chat: "这篇笔记的对话",
    startGuide: "三步开始",
    answerGuide: "一键把回答加入笔记。",
    addDocuments: "添加文档…",
  },
} as const;
const LANGUAGES = ["en", "zh-CN"] as const;
const WIDTHS = [900, 1600] as const;
type Language = (typeof LANGUAGES)[number];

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

/** The app with the scripted model, a PDF to answer from, and the window and language asked for. */
async function start(language: Language, width: number, { examples = false } = {}) {
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    examples,
  });
  await dismissChatSetup(window);
  await connectLocalChatModel(window);
  await setWindowSize(app, window, width, 760);
  await setLanguage(window, language);
  if (!examples) {
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
  }
  return { app, window };
}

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

for (const language of LANGUAGES) {
  const w = WORDS[language];

  for (const width of WIDTHS) {
    test(`an empty note keeps the start guide until the example has been seen, and loses it after, at ${width} px (${language})`, async () => {
      const { window } = await start(language, width, { examples: true });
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
    });
  }
}
