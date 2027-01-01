import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { createDataFolder, dismissChatSetup, launchApp, removeDataFolder } from "./app";
import { feelOf } from "./feel";

/*
 * Self-test of the feel check itself (#1331):
 * - A planted shift with no input (>500 ms after the last input) is reported as failing.
 * - A shift during recent input (<500 ms after a key) outside `actedOn` is reported as failing,
 *   while a shift strictly inside `actedOn` is ignored.
 * - Focus left on `document.body` is reported as failing.
 * - A clicked control records a non-null `inputMs`.
 */

test("feel check self-test: reports planted shift, typing-time outside shift, body focus, and click timing", async () => {
  const dataDir = await createDataFolder();
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    const feel = await feelOf(window, "feel-self-test");

    await window.evaluate(() => {
      const root = document.createElement("div");
      root.dataset.testid = "self-test-root";
      root.style.cssText =
        "position:fixed;inset:40px;z-index:99999;background:#fff;padding:16px;display:flex;flex-direction:column;gap:12px";

      const clickBtn = document.createElement("button");
      clickBtn.type = "button";
      clickBtn.dataset.testid = "self-test-click";
      clickBtn.textContent = "Click target";
      clickBtn.addEventListener("click", () => {
        // Busy-wait >20 ms so Event Timing (threshold 16 ms) records this interaction without nearing 500 ms.
        const until = performance.now() + 30;
        while (performance.now() < until);
      });

      const shifted = document.createElement("div");
      shifted.dataset.testid = "self-test-shifted";
      shifted.textContent = "Planted shift block";
      shifted.style.cssText = "width:320px;height:120px;background:#ddd;margin-top:0px";

      const editor = document.createElement("div");
      editor.dataset.testid = "self-test-editor";
      editor.contentEditable = "true";
      editor.style.cssText = "width:320px;min-height:80px;border:1px solid #888;padding:8px";
      const line1 = document.createElement("p");
      line1.textContent = "First line";
      const line2 = document.createElement("p");
      line2.dataset.testid = "self-test-inner";
      line2.textContent = "Second line";
      line2.style.marginTop = "0px";
      editor.append(line1, line2);

      const outside = document.createElement("div");
      outside.dataset.testid = "self-test-outside";
      outside.textContent = "Outside sibling";
      outside.style.cssText = "width:320px;height:120px;background:#eee;margin-top:0px";

      editor.addEventListener("input", () => {
        const mode = root.dataset.shiftMode;
        if (mode === "outside") outside.style.marginTop = "140px";
        if (mode === "inside") line2.style.marginTop = "80px";
      });

      root.append(clickBtn, shifted, editor, outside);
      document.body.append(root);
    });

    await feel.step("clicked control", async () => {
      await window.getByTestId("self-test-click").click();
    });

    // Wait >600 ms with no input so Chromium marks the planted shift as hadRecentInput: false.
    await feel.step("planted shift", async () => {
      await window.waitForTimeout(650);
      await window.evaluate(() => {
        const block = document.querySelector<HTMLElement>('[data-testid="self-test-shifted"]');
        if (block) block.style.marginTop = "160px";
      });
    });

    await feel.step(
      "typing shifts outside",
      async () => {
        await window.evaluate(() => {
          const root = document.querySelector<HTMLElement>('[data-testid="self-test-root"]');
          if (root) root.dataset.shiftMode = "outside";
        });
        await window.getByTestId("self-test-editor").click();
        await window.keyboard.type("a");
      },
      { actedOn: "self-test-editor" },
    );

    await feel.step(
      "typing shifts inside",
      async () => {
        await window.evaluate(() => {
          const root = document.querySelector<HTMLElement>('[data-testid="self-test-root"]');
          if (root) root.dataset.shiftMode = "inside";
        });
        await window.keyboard.type("b");
      },
      { actedOn: "self-test-editor" },
    );

    await feel.step("focus left on body", async () => {
      await window.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
    });
    await feel.expectFocus("focus left on body", window.getByTestId("self-test-click"));

    const { failing, meta } = await feel.finish({ attach: false });
    const report = JSON.parse(await readFile(meta.jsonPath, "utf8")) as {
      steps: { name: string; inputMs: number | null }[];
    };

    const clickedStep = report.steps.find((each) => each.name === "clicked control");
    expect(clickedStep?.inputMs).not.toBeNull();
    expect(clickedStep?.inputMs ?? 0).toBeGreaterThan(0);

    expect(failing).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^planted shift: shift .*self-test-shifted/),
        expect.stringMatching(/^typing shifts outside: shift .*self-test-outside/),
        expect.stringMatching(/^focus left on body: focus on body, not the expected /),
      ]),
    );
    expect(failing.some((line) => line.startsWith("typing shifts inside: shift"))).toBe(false);
  } finally {
    await app.close();
    await removeDataFolder(dataDir);
  }
});
