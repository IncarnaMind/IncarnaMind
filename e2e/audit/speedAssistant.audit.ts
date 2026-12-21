/**
 * UI audit B2b: typing, stepping through Review, accepting all, and undoing
 * with 500 changes waiting in the Note through the current User's own AI
 * proposal flow (#93, #1741).
 */
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "../ownAiStandIn";
import {
  busy,
  cdp,
  cdpMetrics,
  click,
  close,
  installKeyLatency,
  launch,
  record,
  removeDir,
  sealShell,
  shot,
  startFrames,
  takeKeyLatency,
  tempDir,
} from "./harness";

const WORDS = [
  "high",
  "strong",
  "wet",
  "cold",
  "late",
  "calm",
  "deep",
  "grey",
  "loud",
  "slow",
] as const;

const PARAGRAPH_COUNT = 500;
const TARGET_CHANGES = PARAGRAPH_COUNT;

function paragraphBefore(index: number): string {
  const word = WORDS[index % WORDS.length] ?? "high";
  return `S${index}: old tide ${word}.`;
}

function paragraphAfter(index: number): string {
  const word = WORDS[(index + 1) % WORDS.length] ?? "strong";
  return `S${index}: new wave ${word}!`;
}

async function typeFor(window: Page, chars: number) {
  const text =
    "The harbour survey confirmed that spring tides reach their highest mark two days after the new moon. ";
  for (let i = 0; i < chars; i++) {
    await window.keyboard.type(text[i % text.length] ?? "a");
    await window.waitForTimeout(35);
  }
}

test("B2b typing and review with 500 changes waiting in the Note (#93, #1741)", async () => {
  test.setTimeout(10 * 60_000);
  const dataDir = tempDir("data");
  const binDir = tempDir("bin");
  const scenarioDir = tempDir("scenario");
  const shim = await installOwnAiDriverShim(binDir);
  const app = await launch(dataDir, {
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    readyTestId: "plus-menu",
  });
  const { window } = app;
  try {
    await sealShell(app.app);
    await assertNoBuiltInChatModel(window);
    await connectOwnAiStandIn(window);
    await click(window, window.getByTestId("plus-menu"));
    await click(window, window.getByTestId("plus-new-mind"));
    const editor = window.getByTestId("mind-editor");
    await click(window, editor.locator("h1"));
    await window.keyboard.type("Harbour tide survey");
    await window.keyboard.press("Enter");
    await editor.evaluate(
      (dom, paragraphs) => {
        const { view } = (dom as unknown as { editor: Editor }).editor;
        view.pasteHTML(paragraphs.map((text) => `<p>${text}</p>`).join(""));
      },
      Array.from({ length: PARAGRAPH_COUNT }, (_, n) => paragraphBefore(n)),
    );
    await expect(editor.locator(":scope > p")).toHaveCount(PARAGRAPH_COUNT, { timeout: 15_000 });

    // Propose 500 paragraph changes (>50% of the Note's words rewritten in one turn, so all
    // 500 changes wait in Review with the changes foot bar visible).
    const changes = Array.from({ length: PARAGRAPH_COUNT }, (_, idx) => ({
      paragraph: `¶${idx + 1}`,
      text: paragraphAfter(idx),
    }));
    await writeOwnAiScenario(scenarioDir, {
      mode: "propose-existing",
      changes,
    });
    await askNoteOwnAi(window, "Rewrite all 500 survey paragraphs with the updated gauge wording");

    await expect(window.getByTestId("changes-foot-bar")).toBeVisible({ timeout: 60_000 });
    await expect(window.getByTestId("changes-foot-position")).toHaveText(
      new RegExp(`(of |\\/)${TARGET_CHANGES}$`),
      { timeout: 60_000 },
    );
    const inlineDeletes = await editor.locator("del.proposal-delete").count();
    const inlineInserts = await editor.locator("ins.proposal-insert").count();
    const footPosition = (await window.getByTestId("changes-foot-position").textContent()) ?? "";
    expect(inlineInserts).toBeGreaterThanOrEqual(TARGET_CHANGES);

    const session = await cdp(window);
    await installKeyLatency(window);

    // Type in the middle of the Note while all 500 changes are drawn and waiting.
    const middle = editor.locator(":scope > p").nth(Math.floor(PARAGRAPH_COUNT / 2));
    await middle.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await click(window, middle, { x: 20 });
    await window.keyboard.press("End");
    await takeKeyLatency(window);
    const m0 = await cdpMetrics(session);
    const stopFrames = await startFrames(window);
    await typeFor(window, 160);
    const frames = await stopFrames();
    record("speed.typing.proposals500", {
      changeCount: inlineInserts,
      inlineDeletes,
      footPosition,
      ...(await takeKeyLatency(window)),
      frames,
      mainThread: busy(m0, await cdpMetrics(session)),
    });
    await shot(window, "B11-proposals-500");

    // Step through Review in the changes foot bar.
    const beforeStep = (await window.getByTestId("changes-foot-position").textContent()) ?? "";
    const stepStarted = Date.now();
    await click(window, window.getByTestId("changes-foot-next"));
    await expect(window.getByTestId("changes-foot-position")).not.toHaveText(beforeStep, {
      timeout: 15_000,
    });
    record("speed.proposals500.reviewStepMs", Date.now() - stepStarted);

    // Accept all waiting changes, then Undo to verify the restore path under the same load.
    const acceptStarted = Date.now();
    await click(window, window.getByTestId("proposals-accept-all"));
    await expect(window.getByTestId("changes-foot-bar")).toHaveCount(0, { timeout: 30_000 });
    record("speed.proposals500.acceptAllMs", Date.now() - acceptStarted);

    const undoStarted = Date.now();
    await click(window, editor);
    await window.keyboard.press("ControlOrMeta+z");
    await expect(window.getByTestId("changes-foot-bar")).toBeVisible({ timeout: 30_000 });
    record("speed.proposals500.undoMs", Date.now() - undoStarted);
  } finally {
    await close(app);
    removeDir(dataDir);
    removeDir(binDir);
    removeDir(scenarioDir);
  }
});
