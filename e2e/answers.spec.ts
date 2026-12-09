import { expect, test } from "@playwright/test";
import { openFirstNote, openFromAll } from "./all";
import {
  assistantAnswers,
  createDataFolder,
  dismissChatSetup,
  dragBlock,
  launchApp,
  mindWrittenBefore,
  newMind,
  openSteps,
  pointAndClick,
  pointAt,
  removeDataFolder,
  slideToHandle,
  useLocalChatModel,
} from "./app";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

test("a Question asked in the assistant gets an Answer that streams in there, and the conversation is still there after reopening the app", async () => {
  const first = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  const { window } = first;
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await expect(window.getByTestId("chat-readiness")).toBeHidden();
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();

  // Cmd/Ctrl+J focuses the composer; Enter asks, and the Question shows in the assistant.
  await window.keyboard.press("ControlOrMeta+j");
  await expect(window.getByTestId("composer-input")).toBeFocused();
  await window.keyboard.type("What is IncarnaMind?");
  await window.keyboard.press("Enter");
  const assistant = window.getByTestId("assistant");
  await expect(assistant.getByTestId("assistant-question")).toContainText("What is IncarnaMind?");

  // The Answer streams in below the Question: part of it shows while the rest is still coming.
  const answer = assistantAnswers(window).first();
  await expect(answer).toHaveAttribute("data-status", "streaming");
  await expect(window.getByTestId("composer-stop")).toBeVisible();
  await expect(answer).toContainText("scripted");
  expect(await answer.textContent()).not.toContain("That is all.");

  await expect(answer).toHaveAttribute("data-status", "done", { timeout: 15_000 });
  await expect(window.getByTestId("composer-stop")).toHaveCount(0);
  await expect(answer).toContainText("That is all.");
  await expect(answer).toContainText("What is IncarnaMind?");
  // Its steps name the model that wrote it.
  await expect(await openSteps(window, answer)).toContainText("Answered by fake-model");
  // Rendered as rich text: bold, a list, a formula and code.
  await expect(answer.locator("strong")).toHaveText("scripted");
  await expect(answer.getByTestId("assistant-answer-text").locator("li")).toHaveCount(2);
  await expect(answer.locator('[data-type="inline-math"] .katex')).toBeVisible();
  await expect(answer.locator("pre code")).toContainText('console.log("IncarnaMind");');
  // The Mind holds no Question and no Answer: asking never writes into it.
  await expect(editor.getByTestId("question")).toHaveCount(0);
  await expect(editor.getByTestId("answer")).toHaveCount(0);

  // Kept in the Mind, with a link back to its conversation.
  await pointAt(window, answer.getByTestId("assistant-answer-text"));
  await pointAndClick(window, answer.getByTestId("answer-add"));
  await expect(editor.locator("strong")).toHaveText("scripted");
  await first.app.close();

  // Reopened: the conversation it was in comes back (#258), and the Block menu opens it too.
  const second = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await openFirstNote(second.window);
  await expect(second.window.getByTestId("assistant-question")).toContainText(
    "What is IncarnaMind?",
  );
  const added = second.window
    .getByTestId("mind-editor")
    .locator(":scope > p", { hasText: "scripted" });
  await (await slideToHandle(second.window, added.first())).click();
  await pointAndClick(second.window, second.window.getByTestId("block.openSource"));
  const restored = assistantAnswers(second.window).first();
  await expect(restored).toHaveAttribute("data-status", "done");
  await expect(restored).toContainText("That is all.");
  await expect(restored.locator('[data-type="inline-math"] .katex')).toBeVisible();
  await expect(second.window.getByTestId("assistant-question")).toContainText(
    "What is IncarnaMind?",
  );
  await second.app.close();
});

test("a Note switched out of Question context looks muted, and asking with no AI says what it needs (#3767)", async () => {
  const { app, window } = await launchApp(dataDir, { assistantPanel: true });
  await dismissChatSetup(window);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type("A side note the Answer shouldn't see.");

  // The Block menu switches the Note out of Question context.
  const sideNote = editor.locator("p").first();
  await (await slideToHandle(window, sideNote)).click();
  const toggle = window.getByTestId("block.includeInContext");
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(sideNote).toHaveClass(/context-off/);

  // With no model and no AI of the User's, there is no assistant to ask in: ⌘J leads to the
  // Note's foot line, which says what asking needs, and nothing is written into the Mind.
  await sideNote.click();
  await window.keyboard.press("ControlOrMeta+j");
  await expect(window.getByTestId("assistant")).toBeHidden();
  await expect(window.getByTestId("composer-input")).toBeHidden();
  await expect(window.getByTestId("note-ask-no-ai")).toHaveText(
    "Asking needs your AI · Connect your AI",
  );
  await expect(window.getByTestId("note-ask-connect")).toBeFocused();
  await expect(editor.getByTestId("question")).toHaveCount(0);
  await app.close();
});

test("in a Mind written before the assistant, a Question and its Answer are dragged and deleted together", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await mindWrittenBefore(window, "Written before", [
    { note: "Intro" },
    { question: "What is IncarnaMind?", answer: "A notebook." },
    { note: "Next thought" },
    { heading: "Later" },
  ]);
  await openFromAll(window, "Written before", false);
  const editor = window.getByTestId("mind-editor");
  const question = editor.getByTestId("question");
  await expect(question.locator(".question-text")).toHaveText("What is IncarnaMind?");
  const intro = editor.locator(":scope > p").first();
  const blocks = editor.locator(":scope > *");
  const order = () =>
    blocks.evaluateAll((all) =>
      all.map((block) =>
        block.matches(".node-question")
          ? "question"
          : block.matches(".node-answer")
            ? "answer"
            : (block.textContent ?? "").trim(),
      ),
    );
  await expect.poll(order).toEqual(["Intro", "question", "answer", "Next thought", "Later"]);

  // Dragging the Question to the top takes its Answer along.
  await dragBlock(window, question, intro);
  await expect.poll(order).toEqual(["question", "answer", "Intro", "Next thought", "Later"]);

  // Deleting the Question from its menu deletes its Answer too.
  await (await slideToHandle(window, question)).click();
  await window.getByTestId("block.delete").click();
  await expect.poll(order).toEqual(["Intro", "Next thought", "Later"]);
  await app.close();
});

test("in a Mind written before the assistant, an Answer the User edited is written again as changes over their version, which stays until they accept them", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await mindWrittenBefore(window, "Written before", [
    { question: "What is IncarnaMind?", answer: "A notebook." },
  ]);
  await openFromAll(window, "Written before", false);
  const editor = window.getByTestId("mind-editor");
  const answer = editor.getByTestId("answer");
  await expect(answer).toContainText("A notebook.");
  const regenerate = async () => {
    await pointAt(window, answer);
    await pointAndClick(window, answer.getByTestId("answer-regenerate"));
  };

  // Written again, unedited, it is replaced where it is.
  await regenerate();
  await expect(answer).toHaveAttribute("data-status", "done", { timeout: 15_000 });
  await expect(answer).toContainText("That is all.");
  await expect(answer).not.toContainText("A notebook.");

  // The User writes in the Answer: it is theirs now.
  await pointAndClick(window, answer.locator("p").last());
  await window.keyboard.press("End");
  await window.keyboard.type(" Mine.");
  await expect(answer).toContainText("That is all. Mine.");

  // Written again, it comes back as a waiting change over their version, which stays until accepted.
  await regenerate();
  const removed = answer.locator("del.proposal-delete");
  await expect(removed).toContainText("Mine.", { timeout: 15_000 });
  await expect(window.getByTestId("proposals-bar")).toHaveCount(0);
  await expect(window.getByTestId("changes-foot-bar")).toHaveCount(0);
  await expect(answer).toContainText("Mine.");
  await expect(answer).toHaveAttribute("data-status", "done");
  await pointAndClick(window, removed.first());
  const bar = window.getByTestId("change-bar");
  await expect(bar).toBeVisible();
  await pointAndClick(window, bar.getByTestId("change-accept"));
  await expect(bar).toHaveCount(0);
  await expect(answer).not.toContainText("Mine.");
  await app.close();
});
