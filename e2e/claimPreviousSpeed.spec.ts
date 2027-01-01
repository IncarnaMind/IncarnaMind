import { expect, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { openFromAllByKey } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";
import { withRendererWork } from "./rendererWork";
import { noteUpdate, type PlannedBlock, type Run } from "./upgrade/notes";

/*
 * Stepping through a 280-claim Note with Previous in a split (folded-margin) window:
 * measures the click-to-card latency for `claim-previous` so folded inline marks never stall
 * for seconds on layout thrashing (Seed 90).
 */

const TOTAL_CLAIMS = 280;
const SENTENCES_PER_PARAGRAPH = 10;

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

function buildCheckedBlocks(): PlannedBlock[] {
  const blocks: PlannedBlock[] = [{ heading: "North quay survey" }];
  const paragraphs = TOTAL_CLAIMS / SENTENCES_PER_PARAGRAPH;
  for (let p = 0; p < paragraphs; p += 1) {
    const runs: Run[] = [];
    for (let k = 0; k < SENTENCES_PER_PARAGRAPH; k += 1) {
      const n = p * SENTENCES_PER_PARAGRAPH + k + 1;
      runs.push({
        check: {
          id: `speed-claim-${n}`,
          state: n % 2 === 0 ? "contradicted" : "unsupported",
          text: `Sentence ${n}: berth ${(n % 8) + 1} logged ${120 + (n % 40)} calls in week ${(n % 12) + 1}.`,
          evidence: null,
        },
      });
      runs.push({ text: " " });
    }
    blocks.push({ runs });
  }
  return blocks;
}

test("claim-previous stays under 200 ms on a 280-claim Note in folded split panes", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1280, 760);

    const update = Array.from(noteUpdate(buildCheckedBlocks()));
    const mindId = await window.evaluate(async (bytes) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const mind = await core.createMind({ title: "North quay survey" });
      await core.applyMindUpdate(mind.id, new Uint8Array(bytes));
      await core.closeMind(mind.id);
      return mind.id;
    }, update);

    await openFromAllByKey(window, `mind:${mindId}`);
    await expect(frontMind(window).locator('[data-testid="claim-mark"]').first()).toBeVisible();

    // Split into two panes at 1280×760 so both panes fold check marks inline.
    await window.keyboard.press("ControlOrMeta+Alt+\\");
    await expect(window.getByTestId("tab-group")).toHaveCount(2);
    await expect(frontMind(window).locator(".claim-mark--inline").first()).toBeVisible();

    const firstMark = frontMind(window)
      .locator('[data-testid="claim-mark"]:not([data-quiet])')
      .first();
    await pointAndClick(window, firstMark);
    const card = window.getByTestId("claim-card");
    await expect(card).toBeVisible();
    await expect(card.getByTestId("claim-at")).toHaveText(`1 of ${TOTAL_CLAIMS}`);

    const previous = card.getByTestId("claim-previous");
    await expect(previous).toBeVisible();

    // Count ProseMirror `coordsAtPos` calls so regressions to O(N) layout walks show up directly.
    await frontMind(window)
      .getByTestId("mind-editor")
      .evaluate((dom) => {
        const w = window as unknown as { __speedMeasures?: number };
        if (w.__speedMeasures !== undefined) return;
        w.__speedMeasures = 0;
        const { view } = (dom as unknown as { editor: Editor }).editor;
        const proto = Object.getPrototypeOf(view) as typeof view;
        const orig = proto.coordsAtPos;
        proto.coordsAtPos = function (this: typeof view, ...args) {
          w.__speedMeasures = (w.__speedMeasures ?? 0) + 1;
          return orig.apply(this, args);
        };
      });

    // Measure click-to-card latency and renderer CPU work after motion settles.
    const measureStep = async (
      expectedAt: string,
    ): Promise<{
      clickMs: number;
      domMs: number;
      wallMs: number;
      workMs: number;
      measures: number;
    }> => {
      await motionSettled(window);
      const { value, workMs } = await withRendererWork(window, () =>
        window.evaluate(async (target) => {
          const w = window as unknown as { __speedMeasures?: number };
          const beforeMeasures = w.__speedMeasures ?? 0;
          const btn = document.querySelector<HTMLButtonElement>('[data-testid="claim-previous"]');
          if (!btn) throw new Error("Missing claim-previous button.");
          const started = performance.now();
          btn.click();
          const clickMs = Math.round(performance.now() - started);
          while (true) {
            const at = document.querySelector('[data-testid="claim-at"]')?.textContent?.trim();
            if (at === target) break;
            if (performance.now() - started > 5_000) {
              throw new Error(`Timed out waiting for claim-at=${target}, saw ${at ?? "none"}.`);
            }
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          }
          const domMs = Math.round(performance.now() - started);
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          return {
            clickMs,
            domMs,
            wallMs: Math.round(performance.now() - started),
            measures: (w.__speedMeasures ?? 0) - beforeMeasures,
          };
        }, expectedAt),
      );
      return { ...value, workMs: Math.round(workMs) };
    };

    const wrap = await measureStep(`${TOTAL_CLAIMS} of ${TOTAL_CLAIMS}`);
    const step = await measureStep(`${TOTAL_CLAIMS - 1} of ${TOTAL_CLAIMS}`);
    console.log(
      `claim-previous on ${TOTAL_CLAIMS}-claim folded split Note: wrap=${JSON.stringify(wrap)}, step=${JSON.stringify(step)}`,
    );
    expect(wrap.workMs, "first claim-previous renderer work in folded split panes").toBeLessThan(
      200,
    );
    expect(step.workMs, "second claim-previous renderer work in folded split panes").toBeLessThan(
      200,
    );
    expect(wrap.wallMs, "first claim-previous wall time in folded split panes").toBeLessThan(500);
    expect(step.wallMs, "second claim-previous wall time in folded split panes").toBeLessThan(500);
  } finally {
    await app.close();
  }
});
