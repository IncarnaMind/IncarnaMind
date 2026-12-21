import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  mindWrittenBefore,
  removeDataFolder,
  setWindowSize,
} from "../app";

/*
 * A tool, not a bound (#3188): it measures showing the tab of a very long Note and prints what it
 * found, so the measurement can be run again on any machine. Twenty tabs, each a Note of 300
 * paragraphs; sixty switches by Ctrl+Tab, each timed from the key to the Note's text drawn (two
 * animation frames after its words show). It prints the median and the 95th percentile, how many
 * paragraphs each switch drew a second time after the editor was in the page, and the renderer's
 * memory before and after. It asserts only that every switch showed another Note.
 */

const NOTES = 20;
const PARAGRAPHS = 300;
const SWITCHES = 60;
/** A person's pause between two switches. */
const BETWEEN_MS = 150;

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

interface Switch {
  ms: number;
  /** Paragraphs taken out of the shown editor after it was in the page: drawn a second time. */
  redrawn: number;
  /** Animation frames after the key where no visible Note editor had words yet (#1314). */
  emptyFrames: number;
}

/** Times each Ctrl+Tab in the page: from the key to two frames after another Note's words show. */
function installSwitchTimer(window: Page) {
  return window.evaluate(() => {
    const shown = () =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="tab-group"][data-focused] [data-testid="mind-editor"]',
        ),
      ].find((editor) => editor.checkVisibility());
    const state = {
      results: [] as { ms: number; redrawn: number; emptyFrames: number }[],
      pending: false,
    };
    (globalThis as unknown as { switchTimer: typeof state }).switchTimer = state;
    document.addEventListener(
      "keydown",
      (event) => {
        if (!(event.ctrlKey && event.key === "Tab") || state.pending) return;
        const start = performance.now();
        const before = shown()?.textContent?.slice(0, 40) ?? "";
        const removals: MutationRecord[] = [];
        const observer = new MutationObserver((records) => removals.push(...records));
        observer.observe(document.body, { childList: true, subtree: true });
        let emptyFrames = 0;
        state.pending = true;
        const check = () => {
          const editor = shown();
          const words = editor?.textContent?.slice(0, 40) ?? "";
          if (!editor || words === "") {
            emptyFrames++;
            requestAnimationFrame(check);
            return;
          }
          if (words === before) {
            requestAnimationFrame(check);
            return;
          }
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              const ms = performance.now() - start;
              observer.disconnect();
              let redrawn = 0;
              for (const record of removals) {
                if (record.target !== editor) continue;
                for (const node of record.removedNodes) if (node.nodeName === "P") redrawn++;
              }
              state.results.push({ ms, redrawn, emptyFrames });
              state.pending = false;
            }),
          );
        };
        requestAnimationFrame(check);
      },
      true,
    );
  });
}

const percentile = (values: number[], fraction: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)] ?? Number.NaN;
};

test("showing the tab of a 300-paragraph Note, measured", async () => {
  test.setTimeout(240_000);
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1600, 900);
    await dismissChatSetup(window);
    const ids: string[] = [];
    for (let note = 1; note <= NOTES; note++) {
      ids.push(
        await mindWrittenBefore(
          window,
          `Long note ${note}`,
          Array.from({ length: PARAGRAPHS }, (_, index) => ({
            note: `Note ${note}, paragraph ${index + 1}: the harbour log records the berth, the tide and the ships that came in.`,
          })),
        ),
      );
    }
    await window.evaluate(async (minds) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      for (const mindId of minds) {
        await bridge.changeLayout("main", { type: "open", item: { kind: "mind", mindId } });
      }
    }, ids);
    await expect(window.getByTestId("mind-tab")).toHaveCount(NOTES);
    await expect(
      window.locator('[data-testid="tab-group"][data-focused] [data-testid="mind-editor"]:visible'),
    ).toContainText(`Note ${NOTES}, paragraph ${PARAGRAPHS}:`);

    const memory = () =>
      app.evaluate(({ app: electron }) =>
        electron
          .getAppMetrics()
          .filter((metric) => metric.type === "Tab")
          .reduce((sum, metric) => sum + metric.memory.workingSetSize, 0),
      );
    const memoryBefore = await memory();
    await installSwitchTimer(window);
    const results: Switch[] = [];
    for (let index = 0; index < SWITCHES; index++) {
      await window.keyboard.press("Control+Tab");
      await window.waitForFunction(
        (count) =>
          (globalThis as unknown as { switchTimer: { results: unknown[] } }).switchTimer.results
            .length > count,
        index,
      );
      await window.waitForTimeout(BETWEEN_MS);
    }
    results.push(
      ...(await window.evaluate(
        () => (globalThis as unknown as { switchTimer: { results: Switch[] } }).switchTimer.results,
      )),
    );
    const memoryAfter = await memory();
    expect(results).toHaveLength(SWITCHES);

    const times = results.map((each) => each.ms);
    const redrawn = results.map((each) => each.redrawn);
    const emptyFrames = results.reduce((sum, each) => sum + each.emptyFrames, 0);
    const line =
      `Tab of a ${PARAGRAPHS}-paragraph Note, ${SWITCHES} switches over ${NOTES} tabs: ` +
      `median ${percentile(times, 0.5).toFixed(0)} ms, 95th percentile ${percentile(times, 0.95).toFixed(0)} ms; ` +
      `paragraphs drawn a second time per switch: median ${percentile(redrawn, 0.5)}; ` +
      `empty frames: ${emptyFrames}; ` +
      `renderer memory ${(memoryBefore / 1024).toFixed(0)} MB before, ${(memoryAfter / 1024).toFixed(0)} MB after`;
    console.log(line);
    test.info().annotations.push({ type: "measured", description: line });
    expect(emptyFrames).toBe(0);
  } finally {
    await app.close();
  }
});
