import { expect, test } from "@playwright/test";
import { openFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  dragBlock,
  launchApp,
  mindWrittenBefore,
  newMind,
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

test("a Note switched out of Question context looks muted, and asking with no AI says what it needs (#3767)", async () => {
  const { app, window } = await launchApp(dataDir);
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
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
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

test("in a Mind written before the assistant, a Question is read and edited, not asked again", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await mindWrittenBefore(window, "Written before", [
    { question: "What is IncarnaMind?", answer: "A notebook." },
    { note: "Next thought" },
  ]);
  await openFromAll(window, "Written before", false);
  const editor = window.getByTestId("mind-editor");
  const question = editor.getByTestId("question");
  const answer = editor.getByTestId("answer");
  await expect(answer).toContainText("A notebook.");

  // Neither offers to write the Answer again, and the Question names no model or Search scope.
  await pointAt(window, answer);
  await expect(answer.getByTestId("answer-menu")).toBeVisible();
  await expect(answer.getByTestId("answer-regenerate")).toHaveCount(0);
  await expect(answer.getByTestId("answer-stop")).toHaveCount(0);
  await expect(question.getByTestId("question-meta")).toHaveCount(0);

  // Enter in the Question leaves it for a new line under its Answer, and asks nothing.
  await pointAndClick(window, question.locator(".question-text"));
  await window.keyboard.press("End");
  await window.keyboard.type(" Really?");
  await window.keyboard.press("Enter");
  await window.keyboard.type("Typed below");
  const blocks = editor.locator(":scope > *");
  await expect
    .poll(() =>
      blocks.evaluateAll((all) =>
        all.map((block) =>
          block.matches(".node-question")
            ? "question"
            : block.matches(".node-answer")
              ? "answer"
              : (block.textContent ?? "").trim(),
        ),
      ),
    )
    .toEqual(["question", "answer", "Typed below", "Next thought"]);
  await expect(question.locator(".question-text")).toHaveText("What is IncarnaMind? Really?");
  await expect(editor.getByTestId("answer")).toHaveCount(1);
  await expect(answer).toHaveAttribute("data-status", "done");
  await expect(answer).toContainText("A notebook.");
  await app.close();
});
