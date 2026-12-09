import { expect, test } from "@playwright/test";
import {
  assistantAnswers,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  newMind,
  removeDataFolder,
  setWindowSize,
  useLocalChatModel,
} from "./app";

// Belongs in List 2 (#4257): split from e2e/smooth.spec.ts during #4256 because it tests
// the old assistant panel's Question and Answer card layout.

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

test("the Question doesn't jump when its Answer starts", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await newMind(window);
  await window.evaluate(() => {
    const frames: { question: number | null; answer: boolean }[] = [];
    (globalThis as unknown as { frames: typeof frames }).frames = frames;
    const tick = () => {
      const question = document.querySelector('[data-testid="assistant-question"]');
      frames.push({
        question: question ? question.getBoundingClientRect().top : null,
        answer: document.querySelector('[data-testid="assistant-answer"]') !== null,
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await window.keyboard.press("ControlOrMeta+j");
  await expect(window.getByTestId("composer-input")).toBeFocused();
  await window.keyboard.type("When do spring tides happen?");
  await window.keyboard.press("Enter");
  await expect(assistantAnswers(window).first()).toHaveAttribute("data-status", "done", {
    timeout: 30_000,
  });
  const frames = await window.evaluate(
    () =>
      (globalThis as unknown as { frames: { question: number | null; answer: boolean }[] }).frames,
  );
  const starts = frames.findIndex((frame) => frame.answer);
  expect(starts).toBeGreaterThan(0);
  // Drawn in the same frame as the Answer, as a busy computer can, the Question has nowhere to jump from.
  const drawn = frames.findIndex((frame) => frame.question !== null);
  if (drawn < starts) {
    const before = frames[starts - 1]?.question;
    const after = frames[starts]?.question;
    expect(before).not.toBeNull();
    expect(Math.abs((after ?? 0) - (before ?? 0))).toBeLessThanOrEqual(1);
  }
  await app.close();
});
