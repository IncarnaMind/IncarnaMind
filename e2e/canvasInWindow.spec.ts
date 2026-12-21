import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { allItemByKey, openAll } from "./all";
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

test("a Canvas an agent publishes is listed in All and under Made by AI, and opens from there", async () => {
  const { window } = await launchApp(dataDir, { home });
  await dismissChatSetup(window);
  const agent = await connectCanvasAgent(window);
  try {
    const id = await publishCanvas(agent, "Tide chart", "<p>Spring tides follow the Moon.</p>");

    // All lists it with the Notes, and Made by AI keeps it.
    await newMind(window);
    await openAll(window);
    const item = allItemByKey(window, `canvas:${id}`);
    await expect(item.getByTestId("all-open")).toHaveText("Tide chart");
    await window.locator('[data-testid="all-filter"][data-value="ai"]').click();
    await expect(item).toBeVisible();
    await setLanguage(window, "zh-CN");
    await expect(item.getByTestId("all-meta")).toContainText("页面");
    await setLanguage(window, "en");
    await shot(window, "canvas-in-all-en");

    // A click on it shows its tab, as a Note's does.
    const tab = window.locator(`[data-testid="canvas-tab"][data-canvas-id="${id}"]`);
    await expect(tab).toHaveAttribute("aria-selected", "false");
    await item.getByTestId("all-open").click();
    await expect(tab).toHaveAttribute("aria-selected", "true");

    // Its tab's menu: the tab's own items, then its Delete, none of a Note's.
    await pointAndClick(window, tab, { button: "right" });
    const menu = window.getByTestId("tab-actions").filter({ visible: true });
    await expect(menu.getByRole("menuitem").last()).toHaveAttribute("data-testid", "canvas.delete");
    await expect(menu.locator('[data-testid^="mind."]')).toHaveCount(0);
    await shot(window, "canvas-tab-menu-en");
    await window.keyboard.press("Escape");
  } finally {
    await agent.close();
  }
});

// protects=what an outside agent makes opens its tab while a frame or a Canvas's view in the window is loading (#1741); fails_when=main holds the open for a did-finish-load that only the window's own page sends
test("a Canvas an agent publishes while a frame in the window is still loading opens its tab all the same", async () => {
  const { app, window } = await launchApp(dataDir, { home });
  await dismissChatSetup(window);
  const agent = await connectCanvasAgent(window);
  const frameUrl = new URL("held-frame.html", window.url()).href;
  try {
    // A same-origin frame whose response stays pending until the test releases it, obeying the
    // window's own default-src 'self' CSP without blocking the renderer thread (#1741).
    await app.evaluate(({ net, protocol }) => {
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      (globalThis as { incarnamindReleaseHeldFrame?: () => void }).incarnamindReleaseHeldFrame =
        release;
      protocol.handle("file", (request) => {
        if (request.url.endsWith("/held-frame.html")) {
          return held.then(
            () => new Response("<p>held</p>", { headers: { "Content-Type": "text/html" } }),
          );
        }
        return net.fetch(request, { bypassCustomProtocolHandlers: true });
      });
    });
    await window.evaluate((url) => {
      const frame = document.createElement("iframe");
      frame.src = url;
      frame.hidden = true;
      frame.dataset.heldFrame = "";
      document.body.append(frame);
    }, frameUrl);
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
    await app
      .evaluate(({ protocol }) => {
        (
          globalThis as { incarnamindReleaseHeldFrame?: () => void }
        ).incarnamindReleaseHeldFrame?.();
        delete (globalThis as { incarnamindReleaseHeldFrame?: () => void })
          .incarnamindReleaseHeldFrame;
        protocol.unhandle("file");
      })
      .catch(() => undefined);
    await window
      .evaluate(() => document.querySelector("iframe[data-held-frame]")?.remove())
      .catch(() => undefined);
    await agent.close();
  }
});
