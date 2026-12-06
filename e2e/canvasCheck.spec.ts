import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectCanvasAgent, inCanvas, publishCanvas, showCanvasTab } from "./canvases";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

/*
 * A Canvas's Check (#4170): the Check at the right of its tab's header checks the text its page
 * shows once its scripts have run, and the card lists the results. A row scrolls the page to its
 * sentence and lights it a moment; nothing stays drawn on the page. The scripted model
 * (src/main/fakeChat/) finds a claim supported when it shares three words with a line of a
 * Document, contradicted when it also has a number the line, which has numbers, doesn't, and
 * unsupported otherwise. Set
 * INCARNAMIND_SCREENSHOTS to a folder to also save screenshots.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const TIDES = "Spring tides come 2 times a month, at new and full moon.";
const SUPPORTED = "Spring tides come 2 times a month.";
const CONTRADICTED = "Spring tides come 6 times a month at full moon.";
const UNSUPPORTED = "Penguins nest on the harbour cliffs.";

/** A report its script writes once it runs, a chart, and its last claim far down the page. */
const REPORT = `<!doctype html><meta charset="utf-8"><title>Harbour report</title>
<body style="font-family: system-ui; margin: 32px">
<h1>Harbour report</h1>
<div id="claims"></div>
<canvas id="chart" width="320" height="160"></canvas>
<div style="height: 1400px"></div>
<p id="last">${CONTRADICTED}</p>
<script>
for (const text of ${JSON.stringify([SUPPORTED, UNSUPPORTED])}) {
  const line = document.createElement("p");
  line.textContent = text;
  document.getElementById("claims").append(line);
}
const chart = document.getElementById("chart").getContext("2d");
chart.fillStyle = "#3b82f6";
chart.fillRect(20, 60, 60, 100);
chart.fillRect(120, 20, 60, 140);
</script>`;

let dataDir: string;
let home: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  sources = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(sources);
});

for (const language of ["en", "zh-CN"] as const) {
  test(`a Canvas (${language}): one press checks what its page shows, and a row of the card shows its sentence`, async () => {
    test.setTimeout(120_000);
    const { app, window } = await launchApp(dataDir, { home, sandboxed: true, fakeChat: true });
    try {
      await dismissChatSetup(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      const tides = join(sources, "Tides.md");
      await writeFile(tides, `# Tides\n\n${TIDES}\n`);
      await window.evaluate(async (path) => {
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.addDocuments([
          path,
        ]);
      }, tides);
      await expectReadyDocuments(window, 1);
      await connectLocalChatModel(window);
      const agent = await connectCanvasAgent(window);
      const canvasId = await publishCanvas(agent, "Harbour report", REPORT);
      const url = await showCanvasTab(window, canvasId);
      await expect.poll(() => inCanvas(app, url, "document.readyState")).toBe("complete");
      const drawn = await inCanvas(app, url, "document.body.innerHTML");

      const check = window.getByTestId("canvas-check").getByTestId("note-check");
      await expect(check).toHaveAttribute("data-state", "check");
      await pointAndClick(window, check);
      await expect(check).toHaveAttribute("data-state", "look", { timeout: 30_000 });
      const card = window.getByTestId("file-check-card");
      await expect(card).toBeVisible();
      const rows = card.getByTestId("file-check-list").getByTestId("file-check-item");
      // The sentences its script wrote were read: the page as shown, not its HTML.
      await expect(rows.filter({ hasText: UNSUPPORTED })).toHaveCount(1);
      const contradicted = rows.and(window.locator('[data-state="contradicted"]'));
      await expect(contradicted).toHaveCount(1);
      await expect(card.getByTestId("canvas-check-charts")).toBeVisible();
      await expect(window.getByTestId("canvas-unchecked")).toContainText("Claude Code");
      await screenshot(window, `4170-canvas-card-${language}`);

      expect(await inCanvas(app, url, "window.scrollY")).toBe(0);
      await pointAndClick(window, contradicted);
      await expect(card).toBeHidden();
      await expect.poll(() => inCanvas(app, url, "window.scrollY")).toBeGreaterThan(600);
      // Lit a moment, then nothing stays on the page.
      await expect
        .poll(() => inCanvas(app, url, "document.getAnimations().length"), { timeout: 5000 })
        .toBe(0);
      expect(await inCanvas(app, url, "document.body.innerHTML")).toBe(drawn);
      await agent.close();
    } finally {
      await app.close();
    }
  });
}
