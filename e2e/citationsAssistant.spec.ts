import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  askInAssistant,
  assistantAnswers,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  openSteps,
  pointAndClick,
  pointAt,
  removeDataFolder,
  useLocalChatModel,
} from "./app";

/**
 * Assistant-panel-only assertions split from `e2e/citations.spec.ts` (#4256, List 2):
 * built-in Answer search steps / "Add to note" button, and "Regenerate" from a not-found Citation card.
 */
const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
  { lines: ["Tide tables", "Harbours publish the times of high water every year."] },
]);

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

async function ask(window: Page, text: string) {
  await newMind(window);
  await window.getByTestId("mind-editor").click();
  return askInAssistant(window, text);
}

test("an assistant Answer's steps name its search and Add to note keeps its checked Citation", async () => {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await addDocuments(window, [join(sources, "Tides.pdf")]);

  const answer = await ask(window, "When do spring tides happen?");

  await expect(answer.getByTestId("answer-steps")).toContainText("Searched");
  const steps = await openSteps(window, answer);
  await expect(steps.locator('[data-step="search"]')).toContainText(
    "for “When do spring tides happen?”",
  );

  const editor = window.getByTestId("mind-editor");
  await pointAt(window, answer.getByTestId("assistant-answer-text"));
  await pointAndClick(window, answer.getByTestId("answer-add"));
  const note = editor.locator(":scope > p").first();
  await expect(note).toContainText("Your Documents answer this");
  await expect(note.getByTestId("citation")).toHaveAttribute("data-check", "found");
  await expect(editor.getByTestId("answer")).toHaveCount(0);
  await app.close();
});

test("regenerating from a not-found Citation card in an assistant Answer writes the Answer again in place", async () => {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await addDocuments(window, [join(sources, "Tides.pdf")]);

  const answer = await ask(window, "When do spring tides happen? Misquote it.");

  const citation = answer.getByTestId("citation");
  await expect(citation).toHaveAttribute("data-check", "not-found");
  await citation.getByTestId("citation-chip").click();
  const card = window.getByTestId("citation-card");
  await card.getByTestId("citation-menu").click();
  await card.getByTestId("citation-actions").getByTestId("answer.regenerate").click();
  await expect(answer).toHaveAttribute("data-status", "streaming");
  await expect(answer).toHaveAttribute("data-status", "done", { timeout: 15_000 });
  await expect(assistantAnswers(window)).toHaveCount(1);
  await app.close();
});
