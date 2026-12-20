import { readdir } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  frontMind,
  frontMindName,
  launchApp,
  newMind,
  removeDataFolder,
  savedLine,
  setWindowSize,
  useLocalChatModel,
  useOutputLocation,
  WINDOW_SIZE,
} from "./app";

/*
 * Built-in assistant conversation-origin naming tests split out of e2e/export.spec.ts (#4256):
 * exercises core.askInConversation / core.addToNote and the old assistant panel's Add to note →
 * New note picker (belongs in List 2 for #4257).
 */

const bridge = (window: Page) => ({
  language: (language: "en" | "zh-CN") =>
    window.evaluate(
      (value) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
          user: { language: value },
        }),
      language,
    ),
});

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

const MEMBERSHIP = {
  en: {
    answer: "The membership costs 48 pounds a month. To cancel, write to the club.",
    firstLine: "The membership costs 48 pounds a month. To cancel",
    question: "How much is the membership, and how do I cancel it?",
  },
  "zh-CN": {
    answer: "会员费每月 48 英镑，取消请写信给俱乐部。",
    firstLine: "会员费每月 48 英镑，取消请写信给俱乐部",
    question: "会员费是多少，怎么取消？",
  },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  const words = MEMBERSHIP[language];

  test(`a Note's Word and PDF files take its own name, never the Question that made its first line, and the Saved line says it (${language}) (#2418)`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true });
    await dismissChatSetup(window);
    await useLocalChatModel(window);
    await bridge(window).language(language);
    await setWindowSize(app, window, WINDOW_SIZE.width, WINDOW_SIZE.height);
    await useOutputLocation(window, sources);
    await newMind(window);
    const mindId = await frontMind(window).getAttribute("data-mind-id");

    // The Note's first line an Answer wrote, with the Question that made it kept as its origin.
    const asked = await window.evaluate(async (question) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const result = await core.askInConversation({ text: question });
      if (!result.asked) throw new Error(`The Question wasn't asked: ${result.reason}`);
      return { conversationId: result.conversation.id, answerId: result.answerId };
    }, words.question);
    await window.evaluate(
      async ({ mindId, asked, answer, question }) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.addToNote({
          mindId,
          blocks: [{ type: "paragraph", content: [{ type: "text", text: answer }] }],
          origin: {
            from: {
              artifactKind: "conversation",
              artifactId: asked.conversationId,
              anchor: { kind: "message", messageId: asked.answerId },
            },
            question,
          },
          model: null,
        });
      },
      { mindId: mindId ?? "", asked, answer: words.answer, question: words.question },
    );

    // The Note is named by its own first line on screen, and so are its files.
    await expect(frontMindName(window)).toHaveText(words.firstLine);
    const done = window.getByTestId("export-result").getByTestId("export-done");
    for (const format of ["docx", "pdf"] as const) {
      await exportFromMenu(window, format);
      // The line cuts a long name in the middle; its accessible name gives the whole one.
      await expect(done).toHaveAccessibleName(
        savedLine(`${words.firstLine}.${format}`, sources, language),
      );
    }
    // On disk: the Note's two files, and no file named after the Question.
    expect((await readdir(sources)).toSorted()).toEqual(
      [`${words.firstLine}.docx`, `${words.firstLine}.pdf`].toSorted(),
    );
    await app.close();
  });
}
