import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import type { CoreBridge } from "../src/core/api";
import { openFromAll } from "./all";
import { createDataFolder, dismissChatSetup, launchApp, removeDataFolder } from "./app";

/**
 * The composer at the foot of the assistant (DESIGN.md, Composer; #253, #201):
 * asking shows the Question in the assistant's conversation and streams its
 * Answer under it, with checked Citations, and leaves the Mind as it was;
 * Stop keeps what streamed; sending shows at once, and the send button is
 * Stop while an Answer is written, so nothing is asked twice; ⌘J, Enter,
 * Shift+Enter and Esc; the model chip, remembered per Mind; Minds written before. Driven as a person would, with
 * the mouse slid onto what it clicks and the keys typed. Set
 * INCARNAMIND_SCREENSHOTS to a folder to also save screenshots.
 */
const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function screenshot(target: Page | Locator, name: string): Promise<void> {
  if (SCREENSHOTS) await target.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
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

const opacityOf = (locator: Locator) =>
  locator.evaluate((element) => Number(getComputedStyle(element).opacity));

/**
 * A Mind written before the composer, in its stored shape: a Note, a Question
 * with a model, a Search scope and a forced Skill, and its finished Answer.
 */
function oldMind(): Uint8Array {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment("blocks");
  const paragraph = (text: string) => {
    const element = new Y.XmlElement("paragraph");
    element.setAttribute("id", crypto.randomUUID());
    element.insert(0, [new Y.XmlText(text)]);
    return element;
  };
  const question = new Y.XmlElement("question");
  question.setAttribute("id", "question-1");
  question.setAttribute("providerId", "provider-gone");
  question.setAttribute("modelId", "an-older-model");
  question.setAttribute("scopeTagIds", ["tag-gone"] as unknown as string);
  question.insert(0, [new Y.XmlText("What did the tide tables say?")]);
  const answer = new Y.XmlElement("answer");
  answer.setAttribute("id", "answer-1");
  answer.setAttribute("questionId", "question-1");
  answer.setAttribute("modelId", "an-older-model");
  answer.setAttribute("status", "done");
  answer.insert(0, [paragraph("They said high water comes later each day.")]);
  blocks.insert(0, [paragraph("Written before the composer."), question, answer, paragraph("")]);
  return Y.encodeStateAsUpdate(doc);
}

test("a Mind written before opens with its Questions and Answers in the new style, and its stored Blocks unchanged", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  await dismissChatSetup(window);
  const mindId = await window.evaluate(async (update) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const mind = await core.createMind({ title: "From before" });
    await core.applyMindUpdate(mind.id, new Uint8Array(update));
    await core.closeMind(mind.id);
    return mind.id;
  }, Array.from(oldMind()));
  const stored = () =>
    window.evaluate(async (id) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return Array.from((await core.openMind(id)).state);
    }, mindId);
  const beforeState = new Uint8Array(await stored());

  await openFromAll(window, "From before", false);
  const editor = window.getByTestId("mind-editor");
  const question = editor.getByTestId("question");
  await expect(question.locator(".question-text")).toHaveText("What did the tide tables say?");
  await expect(question.locator(".question-text")).toHaveCSS("font-size", "14px");
  await expect(question.getByTestId("question-model")).toHaveText("an-older-model");
  const chip = question.getByTestId("scope-chip");
  await expect(chip).toHaveAttribute("data-deleted", "true");
  const answer = editor.getByTestId("answer");
  await expect(answer).toHaveAttribute("data-status", "done");
  await expect(answer).toContainText("They said high water comes later each day.");
  await expect(answer.getByTestId("answer-model")).toHaveText("an-older-model");
  await window.mouse.move(10, 10);
  await expect.poll(() => opacityOf(answer.getByTestId("answer-meta"))).toBe(0);
  await screenshot(window, "old-mind-en");

  // Its Blocks are as they were stored: opening and showing them wrote nothing.
  const afterState = new Uint8Array(await stored());
  const read = (state: Uint8Array) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    return { vector: Y.encodeStateVector(doc), blocks: doc.getXmlFragment("blocks").toString() };
  };
  expect(read(afterState)).toEqual(read(beforeState));
  await app.close();
});
