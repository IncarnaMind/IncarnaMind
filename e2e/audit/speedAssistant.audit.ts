/**
 * Retired built-in-model audit case split from e2e/audit/speed.audit.ts (#4256).
 */
import { expect, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../../src/core/api";
import {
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

async function typeFor(window: Page, chars: number) {
  const text =
    "The harbour survey confirmed that spring tides reach their highest mark two days after the new moon. ";
  for (let i = 0; i < chars; i++) {
    await window.keyboard.type(text[i % text.length] ?? "a");
    await window.waitForTimeout(35);
  }
}

function busy(
  a: Record<string, number> | null,
  b: Record<string, number> | null,
): Record<string, number> | null {
  if (!a || !b) return null;
  const diff = (k: string) => Math.round(((b[k] ?? 0) - (a[k] ?? 0)) * 1000);
  return {
    scriptMs: diff("ScriptDuration"),
    layoutMs: diff("LayoutDuration"),
    recalcStyleMs: diff("RecalcStyleDuration"),
    taskMs: diff("TaskDuration"),
    layouts: Math.round((b.LayoutCount ?? 0) - (a.LayoutCount ?? 0)),
    recalcs: Math.round((b.RecalcStyleCount ?? 0) - (a.RecalcStyleCount ?? 0)),
    jsHeapMb: Math.round((b.JSHeapUsedSize ?? 0) / 1024 / 1024),
  };
}

// Shorten applies at once now, so no changes wait for `changes-foot-position` to count (#2926).
test.fixme("B2b typing with 500 changes from Edit with AI waiting in the Mind (#93)", async () => {
  test.setTimeout(10 * 60_000);
  const dataDir = tempDir("data");
  const app = await launch(dataDir, { fakeChat: true, readyTestId: "plus-menu" });
  const { window } = app;
  try {
    await sealShell(app.app);
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.saveChatProvider({ kind: "ollama", modelId: "fake-model" });
    });
    await click(window, window.getByTestId("plus-menu"));
    await click(window, window.getByTestId("plus-new-mind"));
    await click(window, window.getByTestId("mind-editor"));
    await window.getByTestId("mind-editor").evaluate((dom) => {
      const { view } = (dom as unknown as { editor: Editor }).editor;
      const words = [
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
      ];
      let html = "";
      for (let n = 0; n < 50; n++) {
        html += `<p>${words.map((word, i) => `At site ${n} mark ${i} the tide was very ${word}`).join(", ")}.</p>`;
      }
      view.pasteHTML(html);
    });
    const paragraphs = window.getByTestId("mind-editor").locator(":scope > p");
    for (const [first, end, count] of [
      [0, 24, 250],
      [25, 49, 500],
    ] as const) {
      await paragraphs
        .nth(first)
        .evaluate((element) => element.scrollIntoView({ block: "center" }));
      await click(window, paragraphs.nth(first), { x: 1, y: 12 });
      await paragraphs.nth(end).evaluate((element) => element.scrollIntoView({ block: "center" }));
      const box = await paragraphs.nth(end).boundingBox();
      await window.keyboard.down("Shift");
      await click(window, paragraphs.nth(end), {
        x: (box?.width ?? 2) - 2,
        y: (box?.height ?? 24) - 12,
      });
      await window.keyboard.up("Shift");
      await click(window, window.getByTestId("selection-action-shorten"));
      await expect(window.getByTestId("changes-foot-position")).toContainText(`of ${count}`, {
        timeout: 60_000,
      });
    }
    const session = await cdp(window);
    await installKeyLatency(window);

    const middle = window.getByTestId("mind-editor").locator(":scope > p").nth(25);
    await middle.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await click(window, middle, { x: 20 });
    await window.keyboard.press("End");
    await takeKeyLatency(window);
    const m0 = await cdpMetrics(session);
    const stopFrames = await startFrames(window);
    await typeFor(window, 160);
    const frames = await stopFrames();
    record("speed.typing.proposals500", {
      ...(await takeKeyLatency(window)),
      frames,
      mainThread: busy(m0, await cdpMetrics(session)),
    });
    await shot(window, "B11-proposals-500");

    const started = Date.now();
    await click(window, window.getByTestId("proposals-accept-all"));
    await expect(window.getByTestId("proposals-bar")).toHaveCount(0, { timeout: 30_000 });
    record("speed.proposals500.acceptAllMs", Date.now() - started);
  } finally {
    await close(app);
    removeDir(dataDir);
  }
});
