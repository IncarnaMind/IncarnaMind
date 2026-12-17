import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import type { FilesBridge } from "../src/shared/bridge";
import { translate } from "../src/shared/i18n";
import {
  createDataFolder,
  launchApp,
  motionSettled,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  runCommand,
  setLanguage,
  setSidebarWidth,
  setWindowSize,
  stopMeeting,
  urlsOpened,
} from "./app";

/*
 * A new version waits in one quiet card at the foot of the sidebar, never in a dialog (#1042). A
 * test build's stubbed updater stands in for GitHub: its check finds the version the test names,
 * and its install leaves `update-installed` in the data folder before the app quits.
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const bridge = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

/** A copy past its first open: the steps wait in front of every card. */
async function stepsClosed(window: Page): Promise<void> {
  await (await bridge(window)).evaluate(async (core) => {
    const { device } = await core.getSettings();
    await core.updateSettings({
      device: { gettingStarted: { ...device.gettingStarted, hidden: true } },
    });
  });
}

async function launch(update: { version: string; installable: boolean }) {
  const launched = await launchApp(dataDir, { update });
  await setWindowSize(launched.app, launched.window, 1440, 900);
  await stepsClosed(launched.window);
  return launched;
}

const card = (window: Page) => window.getByTestId("update-card");

async function newWindow(app: ElectronApplication, window: Page): Promise<Page> {
  const created = app.waitForEvent("window");
  await runCommand(window, "window.new", "New Window");
  const next = await created;
  await expect(next.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
  return next;
}

async function still(window: Page, name: string): Promise<void> {
  await window.mouse.move(800, 300);
  await motionSettled(window);
  await window.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

/** The action sits on the line's last row, so "· Download" is never a row of its own. */
async function actionKeepsToLine(window: Page): Promise<void> {
  const gap = await card(window).evaluate((section) => {
    const rows = section.querySelector("p > span[id]")?.getClientRects();
    const action = section.querySelector("[data-testid=update-action]")?.getBoundingClientRect();
    const last = rows?.[rows.length - 1];
    return last && action
      ? Math.abs(last.top + last.height / 2 - (action.top + action.height / 2))
      : null;
  });
  expect(gap).not.toBeNull();
  expect(gap).toBeLessThan(4);
}

/** What the main process offers this window, once it has offered something: the check has run. */
const offered = (window: Page) =>
  window.evaluate(
    () =>
      new Promise((resolve) => {
        const files = (globalThis as unknown as { incarnamindFiles: FilesBridge }).incarnamindFiles;
        const stop = files.onUpdateOffer((offer) => {
          if (!offer) return;
          resolve(offer);
          queueMicrotask(() => stop());
        });
      }),
  );

// A version that can't install itself, so that quitting leaves no install for the next start.
test("a new version shows in every window with no dialog, ✕ hides that version for good, a newer one shows again", async () => {
  const first = await launch({ version: "9.9.0", installable: false });
  try {
    const { app, window } = first;
    await expect(card(window)).toHaveText("IncarnaMind 9.9.0 is out\u00A0·\u00A0Download");
    const other = await newWindow(app, window);
    await expect(card(other)).toHaveText("IncarnaMind 9.9.0 is out\u00A0·\u00A0Download");

    await pointAndClick(other, card(other).getByTestId("update-hide"));
    await expect(card(other)).toHaveCount(0);
    await expect(card(window)).toHaveCount(0);
  } finally {
    await first.app.close();
  }

  const again = await launchApp(dataDir, { update: { version: "9.9.0", installable: false } });
  try {
    expect(await offered(again.window)).toEqual({ kind: "download", version: "9.9.0" });
    await expect(card(again.window)).toHaveCount(0);
  } finally {
    await again.app.close();
  }

  const newer = await launchApp(dataDir, { update: { version: "9.10.0", installable: false } });
  try {
    await expect(card(newer.window)).toContainText("IncarnaMind 9.10.0 is out");
  } finally {
    await newer.app.close();
  }
});

test("the card waits while a Meeting records and shows once it stops", async () => {
  const { app, window } = await launch({ version: "9.9.0", installable: true });
  try {
    await expect(card(window)).toBeVisible();
    await recordMeeting(window);
    await expect(card(window)).toHaveCount(0);
    await stopMeeting(window);
    await expect(card(window)).toContainText("IncarnaMind 9.9.0 is ready");
  } finally {
    await app.close();
  }
});

test("Restart quits the app and installs the update", async () => {
  const { app, window } = await launch({ version: "9.9.0", installable: true });
  const electron = app.process();
  const exited = new Promise<void>((resolve) => {
    if (electron.exitCode !== null || electron.signalCode !== null) resolve();
    else electron.once("exit", () => resolve());
  });
  const restart = card(window).getByTestId("update-action");
  await expect(restart).toHaveText("Restart");
  await restart.hover();
  // The window goes as the app quits: nothing after the click waits on the page.
  await restart.click({ noWaitAfter: true });
  await exited;
  expect(await readFile(join(dataDir, "update-installed"), "utf8")).toBe("9.9.0");
  await app.close();
});

test("a copy that can't install itself offers the new version's page", async () => {
  const { app, window } = await launch({ version: "9.9.0", installable: false });
  try {
    await expect(card(window)).toHaveText("IncarnaMind 9.9.0 is out · Download");
    await pointAndClick(window, card(window).getByTestId("update-action"));
    await expect
      .poll(() => urlsOpened(app))
      .toEqual(["https://github.com/IncarnaMind/IncarnaMind/releases/tag/v9.9.0"]);
    await expect(card(window)).toBeVisible();
    await setSidebarWidth(window, 165);
    await actionKeepsToLine(window);
    await still(window, "update-card-out-en-light-narrowest");
    await setLanguage(window, "zh-CN");
    await expect(card(window)).toHaveText("IncarnaMind 9.9.0 已发布\u00A0·\u00A0下载");
    await actionKeepsToLine(window);
    await still(window, "update-card-out-zh-CN-light-narrowest");
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  test(`the card's stills at 1,440 × 900 and at the narrowest sidebar, light and dark (${language})`, async () => {
    const { app, window } = await launch({ version: "9.9.0", installable: true });
    try {
      await setLanguage(window, language);
      await expect(card(window)).toContainText(
        translate(language, "update.card.ready", { version: "9.9.0" }),
      );
      for (const appearance of ["light", "dark"] as const) {
        await (await bridge(window)).evaluate(
          (core, theme) => core.updateSettings({ device: { appearance: theme } }),
          appearance,
        );
        await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
        await setSidebarWidth(window, 248);
        await still(window, `update-card-${language}-${appearance}-1440`);
        await setSidebarWidth(window, 165);
        const box = await card(window).boundingBox();
        const sidebar = await window.getByTestId("sidebar").boundingBox();
        expect(box && sidebar && box.x + box.width <= sidebar.x + sidebar.width).toBe(true);
        await actionKeepsToLine(window);
        await still(window, `update-card-${language}-${appearance}-narrowest`);
      }
    } finally {
      await app.close();
    }
  });
}
