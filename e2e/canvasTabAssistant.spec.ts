import { realpath } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  dismissChatSetup,
  enterContent,
  launchApp,
  newMind,
  removeDataFolder,
} from "./app";
import {
  connectCanvasAgent,
  inCanvas,
  MOD,
  pointInCanvas,
  pressInCanvas,
  publishCanvas,
  showCanvasTab,
} from "./canvases";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

/*
 * Built-in assistant composer shortcut test split out of e2e/canvasTab.spec.ts (#4256): exercises
 * ⌘J from a standalone Canvas tab focusing the old assistant composer (belongs in List 2 for #4257).
 */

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

test("with the focus in a Canvas, the window's own shortcuts work, other keys are the page's, and Tab leaves it at its ends", async () => {
  test.setTimeout(90_000);
  const { app, window } = await launchApp(dataDir, { home, sandboxed: true, assistantPanel: true });
  try {
    await dismissChatSetup(window);
    // A model set up, so ⌘J has Ask's composer to focus: with only the User's own AI, the
    // assistant is folded and ⌘J asks that AI instead (#3612).
    await connectLocalChatModel(window);
    await newMind(window);
    await enterContent(window);
    const agent = await connectCanvasAgent(window);
    const canvasId = await publishCanvas(
      agent,
      "Keys",
      `<!doctype html><meta charset="utf-8"><p id="here">Keys</p>
<button id="first">First</button> <button id="last">Last</button>
<script>
window.keys = [];
addEventListener("keydown", (event) => window.keys.push((event.metaKey || event.ctrlKey ? "mod+" : "") + event.key));
</script>`,
    );
    // Each showing of the tab draws the page afresh, at an address of its own.
    let url = await showCanvasTab(window, canvasId);
    const inside = () => inCanvas(app, url, "document.hasFocus() && document.activeElement?.id");
    let here = await pointInCanvas(app, window, canvasId, url, "#here");
    const focusPage = async () => {
      await window.mouse.move(here.x, here.y);
      await window.mouse.down();
      await window.mouse.up();
      await expect.poll(() => inCanvas(app, url, "document.hasFocus()")).toBe(true);
    };

    await focusPage();
    await pressInCanvas(app, url, "x");
    await expect.poll(() => inCanvas(app, url, "window.keys.join(' ')")).toBe("x");

    // The command palette, and Esc, which the palette takes once it has the focus.
    await pressInCanvas(app, url, "K", [MOD]);
    await expect(window.getByTestId("palette")).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("palette")).toBeHidden();

    // Ask's composer.
    await focusPage();
    await pressInCanvas(app, url, "J", [MOD]);
    await expect(window.getByTestId("composer-input")).toBeFocused();
    expect(await inCanvas(app, url, "window.keys.join(' ')")).toBe("x");

    // The next tab, the Note, and back.
    await focusPage();
    await pressInCanvas(app, url, "Tab", ["control"]);
    await expect(window.locator('[data-testid="mind-tab"][aria-selected="true"]')).toBeVisible();
    url = await showCanvasTab(window, canvasId);
    here = await pointInCanvas(app, window, canvasId, url, "#here");

    // Tab through the page's two buttons, and out of it; Shift+Tab back in, and out at its start.
    // Back from outside the page, Shift+Tab is the window's key.
    await focusPage();
    await pressInCanvas(app, url, "Tab");
    await expect.poll(inside).toBe("first");
    await pressInCanvas(app, url, "Tab");
    await expect.poll(inside).toBe("last");
    await pressInCanvas(app, url, "Tab");
    await expect.poll(() => inCanvas(app, url, "document.hasFocus()")).toBe(false);
    await window.keyboard.press("Shift+Tab");
    await expect.poll(inside).toBe("last");
    await pressInCanvas(app, url, "Tab", ["shift"]);
    await expect.poll(inside).toBe("first");
    await pressInCanvas(app, url, "Tab", ["shift"]);
    await expect.poll(() => inCanvas(app, url, "document.hasFocus()")).toBe(false);
    await agent.close();
  } finally {
    await app.close();
  }
});
