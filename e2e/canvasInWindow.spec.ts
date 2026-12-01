import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
} from "./app";
import { connectCanvasAgent, publishCanvas } from "./canvases";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

/*
 * A Canvas the User's own agent publishes (#3406) shows where Notes do: its row is under Canvases
 * until there is a Folder, and under Not in a Folder after; a click on it shows its tab; its tab's
 * menu ends with its Delete. Its row's menu, ⌘K and Delete with Undo are conformance.spec.ts's.
 * Set INCARNAMIND_SCREENSHOTS to a folder to also save stills there.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function shot(window: Page, name: string) {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

let dataDir: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
});

test("a Canvas an agent publishes is listed where Notes are, and opens from its row", async () => {
  const { window } = await launchApp(dataDir, { home });
  await dismissChatSetup(window);
  // Day one: no Canvas, so no Canvases heading.
  await expect(window.getByTestId("canvases-section")).toHaveCount(0);
  await shot(window, "sidebar-day-one-en");
  const agent = await connectCanvasAgent(window);
  try {
    const id = await publishCanvas(agent, "Tide chart", "<p>Spring tides follow the Moon.</p>");

    // Until there is a Folder, a list of its own between Notes and Documents, counting its rows.
    const section = window.getByTestId("canvases-section");
    await expect(section.getByTestId("canvases-title")).toContainText("Canvases");
    const row = section.locator(`[data-testid="canvas-row"][data-canvas-id="${id}"]`);
    await expect(row).toHaveText("Tide chart");
    await setLanguage(window, "zh-CN");
    await expect(section.getByTestId("canvases-title")).toContainText("页面");
    await setLanguage(window, "en");

    // A Note in front, then a click on its row shows its tab, and the row lights, as a Note's does.
    await newMind(window);
    const tab = window.locator(`[data-testid="canvas-tab"][data-canvas-id="${id}"]`);
    await expect(tab).toHaveAttribute("aria-selected", "false");
    await pointAndClick(window, row.getByTestId("canvas-list-item"));
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(row.getByTestId("canvas-list-item")).toHaveAttribute("aria-selected", "true");
    await shot(window, "canvas-row-en");

    // Its tab's menu: the tab's own items, then its Delete, none of a Note's.
    await pointAndClick(window, tab, { button: "right" });
    const menu = window.getByTestId("tab-actions").filter({ visible: true });
    await expect(menu.getByRole("menuitem").last()).toHaveAttribute("data-testid", "canvas.delete");
    await expect(menu.locator('[data-testid^="mind."]')).toHaveCount(0);
    await shot(window, "canvas-tab-menu-en");
    await window.keyboard.press("Escape");

    // Once there is a Folder, Not in a Folder holds it, after the Notes.
    await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.createLibraryGroup({ name: "Coast", description: "" });
    });
    await expect(section).toHaveCount(0);
    await expect(
      window
        .getByTestId("not-in-a-folder-section")
        .locator(`[data-testid="canvas-row"][data-canvas-id="${id}"]`),
    ).toBeVisible();
    await shot(window, "canvas-not-in-a-folder-en");
  } finally {
    await agent.close();
  }
});

// protects=what an outside agent makes opens its tab while a frame or a Canvas's view in the window is loading (#1741); fails_when=main holds the open for a did-finish-load that only the window's own page sends
test("a Canvas an agent publishes while a frame in the window is still loading opens its tab all the same", async () => {
  const { app, window } = await launchApp(dataDir, { home });
  await dismissChatSetup(window);
  const agent = await connectCanvasAgent(window);
  try {
    // A frame the window's page added, held loading by a busy page, as a Canvas's page is for a
    // moment while it is added: the window says it is loading, though its own page loaded long
    // before (#1741).
    await window.evaluate(() => {
      setTimeout(() => {
        const frame = document.createElement("iframe");
        frame.srcdoc = "<p>held</p>";
        frame.hidden = true;
        document.body.append(frame);
        const until = performance.now() + 3000;
        while (performance.now() < until);
        frame.remove();
      });
    });
    const loading = () =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((each) => each.webContents.isLoading()),
      );
    await expect.poll(loading, { intervals: [20] }).toBe(true);
    const id = await publishCanvas(agent, "Tide chart", "<p>Spring tides follow the Moon.</p>");
    expect(await loading(), "published while the frame was loading").toBe(true);
    await expect(window.locator(`[data-testid="canvas-tab"][data-canvas-id="${id}"]`)).toBeVisible({
      timeout: 15_000,
    });
  } finally {
    await agent.close();
  }
});
