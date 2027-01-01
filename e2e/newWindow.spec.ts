import { existsSync } from "node:fs";
import { readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, type TestInfo, test } from "@playwright/test";
import { openDatabase } from "../src/core/storage";
import { appLink } from "../src/shared/appLinks";
import { buildPdf } from "../tests/helpers/pdf";
import { processRunning } from "../tests/helpers/processRunning";
import { paragraph, run, tracked, wordFile } from "../tests/helpers/word";
import { allPage, openAll, openFromAll } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  askInNote,
  chooseMacMenuRole,
  claudeCodeInHome,
  connectClaudeCode,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMindName,
  importWordFromMenu,
  interceptOpenDialog,
  isMacMenuRole,
  launchApp,
  nameMind,
  newMind,
  noteCheck,
  openKestrelNote,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  runCommand,
  setLanguage,
  setSidebarWidth,
  setWindowSize,
  stopMeeting,
  toggleConversationFromPageMenu,
} from "./app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
} from "./ownAiStandIn";
import { installProgram, programAt } from "./program";
import { startAnotherCopy } from "./secondCopy";

/*
 * New Window (#3937): opening a second window from File, ⌘K, macOS ⌥⌘N and Dock menu;
 * independent tabs, sidebar, window title and menu state; closing A then B and reopening B;
 * quit and restart restoring both windows; single-instance & MRU link routing; one Note in
 * two windows (typing, waiting change, running Check with Stop in both, conversation); and
 * a Meeting recording surviving the close of the window that started it.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIDES = buildPdf([
  {
    lines: [
      "Tides",
      "Spring tides happen twice a month, at new moon and full moon.",
      "The range of a spring tide is the largest of the month.",
    ],
  },
]);

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  const fakeClaude = join(__dirname, "fixtures", "fakeClaudeCode.mjs");
  if (process.platform === "win32") {
    await writeFile(
      join(bin, "claude.cmd"),
      `@echo off\r\n"${process.execPath}" "${fakeClaude}" %*\r\n`,
    );
  } else {
    await installProgram(programAt(bin, "claude"), fakeClaude);
  }
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const windowIdOf = (page: Page): string => new URL(page.url()).searchParams.get("window") ?? "main";

const appPages = (app: ElectronApplication): Page[] =>
  app.windows().filter((page) => !page.isClosed() && page.url().includes("window="));

async function waitForAppWindow(
  app: ElectronApplication,
  trigger: () => Promise<void>,
): Promise<Page> {
  const before = new Set(app.windows());
  const created = app.waitForEvent("window");
  await trigger();
  const next = await created;
  if (before.has(next)) throw new Error("Expected a newly created window.");
  await next.waitForLoadState("domcontentloaded");
  await expect(next.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
  return next;
}

async function openSidebarMind(window: Page, title: string): Promise<void> {
  await openFromAll(window, title);
  await expect(frontMindName(window)).toHaveText(title);
}

async function fileMenuItems(app: ElectronApplication) {
  return app.evaluate(({ Menu }) => {
    const appMenu = Menu.getApplicationMenu();
    const file = appMenu?.items.find((item) =>
      item.submenu?.items.some((sub) => sub.id === "window.new"),
    );
    return (
      file?.submenu?.items.map((item) => ({
        id: item.id,
        label: item.label,
        accelerator: item.accelerator ?? "",
        enabled: item.enabled,
      })) ?? []
    );
  });
}

async function viewMenuLabels(app: ElectronApplication) {
  return app.evaluate(({ Menu }) => {
    const appMenu = Menu.getApplicationMenu();
    const view = appMenu?.items.find((item) =>
      item.submenu?.items.some(
        (sub) =>
          sub.label === "Hide Sidebar" ||
          sub.label === "Show Sidebar" ||
          sub.label === "隐藏边栏" ||
          sub.label === "显示边栏",
      ),
    );
    return view?.submenu?.items.map((item) => ({ label: item.label, enabled: item.enabled })) ?? [];
  });
}

async function focusNativeWindow(app: ElectronApplication, windowId: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, id) => {
    const target = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.getURL().includes(`window=${id}`),
    );
    if (!target) throw new Error(`Window ${id} not found.`);
    if (target.isFocused()) {
      target.show();
      return;
    }
    return new Promise<void>((resolve, reject) => {
      const onFocus = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        target.off("focus", onFocus);
        reject(new Error(`Window ${id} did not take focus within 5s.`));
      }, 5_000);
      target.once("focus", onFocus);
      target.show();
      target.focus();
    });
  }, windowId);
}

async function boundsOf(app: ElectronApplication, windowId: string) {
  return app.evaluate(({ BrowserWindow }, id) => {
    const target = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.getURL().includes(`window=${id}`),
    );
    if (!target) throw new Error(`Window ${id} not found.`);
    return { bounds: target.getBounds(), title: target.getTitle() };
  }, windowId);
}

async function closeNativeWindow(app: ElectronApplication, windowId: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, id) => {
    const target = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.getURL().includes(`window=${id}`),
    );
    target?.close();
  }, windowId);
}

/**
 * Presses a menu item's keys in the window in front, as they reach the menu from the page off
 * macOS. There the system's own menu takes them before the app, so the item itself is chosen.
 */
async function pressMenuKeys(
  app: ElectronApplication,
  item: { id?: string; role?: string },
  keyCode: string,
  modifiers: ("control" | "alt" | "shift")[],
): Promise<void> {
  if (process.platform === "darwin" && isMacMenuRole(item.role)) {
    await chooseMacMenuRole(app, item.role);
    return;
  }
  await app.evaluate(
    ({ BrowserWindow, Menu }, { item: wanted, keyCode: key, modifiers: held }) => {
      const window = BrowserWindow.getFocusedWindow();
      if (!window) throw new Error("No window is in front.");
      if (process.platform !== "darwin") {
        window.webContents.sendInputEvent({ type: "rawKeyDown", keyCode: key, modifiers: held });
        window.webContents.sendInputEvent({ type: "keyUp", keyCode: key, modifiers: held });
        return;
      }
      const found = Menu.getApplicationMenu()
        ?.items.flatMap((each) => each.submenu?.items ?? [])
        .find((each) => (wanted.id ? each.id === wanted.id : each.role === wanted.role));
      if (!found) throw new Error("The menu item is missing.");
      found.click(undefined, window, window.webContents);
    },
    { item, keyCode, modifiers },
  );
}

async function saveStill(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path, animations: "disabled" });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

test("New Window opens on Home beside the first window, keeps independent tabs/sidebar/menus, captures EN and zh-CN stills, and closing A then B reopens B (#3937)", async () => {
  const testInfo = test.info();
  test.setTimeout(180_000);
  const { app, window: win1 } = await launchApp(dataDir);
  await dismissChatSetup(win1);
  await assertNoBuiltInChatModel(win1);
  await setWindowSize(app, win1, 1180, 780);

  await newMind(win1);
  await nameMind(win1, "Alpha");
  await pointAndClick(win1, win1.getByTestId("mind-editor"));
  await win1.keyboard.type("First window notes.");
  const betaId = await (await coreOf(win1)).evaluate(
    async (api) => (await api.createMind({ title: "Beta" })).id,
  );
  expect(betaId).toBeTruthy();
  await setSidebarWidth(win1, 200);

  // File menu places New Window right after New Folder, with Alt+Cmd+N on macOS only.
  const fileItems = await fileMenuItems(app);
  const folderAt = fileItems.findIndex((item) => item.label === "New Folder");
  expect(folderAt).toBeGreaterThanOrEqual(0);
  expect(fileItems[folderAt + 1]?.id).toBe("window.new");
  expect(fileItems[folderAt + 1]?.label).toBe("New Window");
  expect(fileItems[folderAt + 1]?.accelerator).toBe(
    process.platform === "darwin" ? "Alt+Cmd+N" : "",
  );
  if (process.platform === "darwin") {
    const dockHasNewWindow = await app.evaluate(({ app: electron }) =>
      Boolean(electron.dock?.getMenu()?.items.some((item) => item.id === "dock.newWindow")),
    );
    expect(dockHasNewWindow).toBe(true);
  }

  // Open Window 2 via ⌘K -> New Window.
  const win2 = await waitForAppWindow(app, () => runCommand(win1, "window.new", "New Window"));
  const win1Id = windowIdOf(win1);
  const win2Id = windowIdOf(win2);
  expect(win1Id).toBe("main");
  expect(win2Id).toMatch(UUID_RE);

  // Opens on Home, same Library, takes no tab from Window 1, offset from Window 1.
  await expect(win2.getByTestId("home-scroller")).toBeVisible();
  await expect(win2.getByTestId("home-recent").getByText("Alpha")).toBeVisible();
  await expect(frontMindName(win1)).toHaveText("Alpha");
  const info1 = await boundsOf(app, win1Id);
  const info2 = await boundsOf(app, win2Id);
  expect(info2.bounds.x !== info1.bounds.x || info2.bounds.y !== info1.bounds.y).toBe(true);
  await expect.poll(async () => (await boundsOf(app, win1Id)).title).toBe("Alpha — IncarnaMind");
  await expect.poll(async () => (await boundsOf(app, win2Id)).title).toBe("Home — IncarnaMind");

  // Open Beta in Window 2 and hide Window 2's sidebar; Window 1 stays unchanged.
  await openSidebarMind(win2, "Beta");
  await pointAndClick(win2, win2.getByTestId("mind-editor"));
  await win2.keyboard.type("Second window notes.");
  await win2.getByTestId("sidebar-toggle").click();
  await expect(win2.getByTestId("sidebar-panel")).toHaveAttribute("data-hidden", "true");
  await expect(win1.getByTestId("sidebar-panel")).not.toHaveAttribute("data-hidden", "true");
  await expect
    .poll(async () =>
      Math.abs(((await win1.getByTestId("sidebar").boundingBox())?.width ?? 0) - 200),
    )
    .toBeLessThanOrEqual(2);
  await expect.poll(async () => (await boundsOf(app, win2Id)).title).toBe("Beta — IncarnaMind");

  // Menus reflect whichever window is focused.
  await focusNativeWindow(app, win1Id);
  await expect
    .poll(async () => (await fileMenuItems(app)).find((item) => item.id === "mind.export")?.label)
    .toBe("Export “Alpha”");
  await expect
    .poll(async () => (await viewMenuLabels(app)).some((item) => item.label === "Hide Sidebar"))
    .toBe(true);

  await focusNativeWindow(app, win2Id);
  await expect
    .poll(async () => (await fileMenuItems(app)).find((item) => item.id === "mind.export")?.label)
    .toBe("Export “Beta”");
  await expect
    .poll(async () => (await viewMenuLabels(app)).some((item) => item.label === "Show Sidebar"))
    .toBe(true);

  // Full-window stills of both windows in English.
  await saveStill(win1, testInfo, "two-windows-en-window1");
  await saveStill(win2, testInfo, "two-windows-en-window2");

  // Switch to Simplified Chinese: menus, ⌘K, both windows' UI, and full-window stills in Chinese.
  await setLanguage(win1, "zh-CN");
  await expect
    .poll(async () => (await fileMenuItems(app)).find((item) => item.id === "window.new")?.label)
    .toBe("新建窗口");
  await expect(win1.getByTestId("sidebar-toggle")).toHaveAttribute("aria-label", /边栏/);
  await expect(win2.getByTestId("sidebar-toggle")).toHaveAttribute("aria-label", /边栏/);
  await saveStill(win1, testInfo, "two-windows-zh-window1");
  await saveStill(win2, testInfo, "two-windows-zh-window2");
  await setLanguage(win1, "en");
  await expect(win1.getByTestId("sidebar-toggle")).toHaveAttribute("aria-label", /sidebar/i);
  await expect(win2.getByTestId("sidebar-toggle")).toHaveAttribute("aria-label", /sidebar/i);

  // A tab drag that blurs Window 1 over Window 2 leaves nothing stuck in either window.
  await win1.evaluate(async () => {
    const tab = document.querySelector<HTMLElement>("[data-tab-id]");
    if (!tab) return;
    const dataTransfer = new DataTransfer();
    tab.dispatchEvent(
      new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }),
    );
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  await expect(win1.locator("[data-tab-id][data-dragging]")).toHaveCount(1);
  await win1.evaluate(() => {
    window.dispatchEvent(new FocusEvent("blur"));
  });
  await expect(win1.getByTestId("drag-picture")).toHaveCount(0);
  await expect(win1.locator("[data-tab-id][data-dragging]")).toHaveCount(0);
  await expect(win1.locator('[data-dragging="true"]')).toHaveCount(0);
  await expect(win2.getByTestId("drag-picture")).toHaveCount(0);
  await expect(win2.getByTestId("drop-overlay")).toHaveCount(0);

  // On macOS, verify Option+Cmd+N opens a third window, then close it before testing A->B close.
  if (process.platform === "darwin") {
    await focusNativeWindow(app, win1Id);
    const win3 = await waitForAppWindow(app, () => win1.keyboard.press("Alt+Meta+n"));
    const win3Id = windowIdOf(win3);
    expect(win3Id).toMatch(UUID_RE);
    await closeNativeWindow(app, win3Id);
    await expect.poll(() => appPages(app).length).toBe(2);
  }

  // Close Window 1 (A) while Window 2 (B) stays open: B keeps its tab and hidden sidebar.
  await closeNativeWindow(app, win1Id);
  await expect.poll(() => appPages(app).length).toBe(1);
  await expect(frontMindName(win2)).toHaveText("Beta");
  await expect(win2.getByTestId("sidebar-panel")).toHaveAttribute("data-hidden", "true");

  const savedAfterA = JSON.parse(await readFile(join(dataDir, "window.json"), "utf8")) as {
    version: number;
    windows: Array<{ id: string }>;
  };
  expect(savedAfterA.version).toBe(2);
  expect(savedAfterA.windows.map((entry) => entry.id)).toEqual([win2Id]);

  if (process.platform === "darwin") {
    // Close Window 2 (B): app stays open with 0 windows; New Window stays enabled; Dock activate reopens B.
    await closeNativeWindow(app, win2Id);
    await expect.poll(() => appPages(app).length).toBe(0);
    await expect
      .poll(
        async () => (await fileMenuItems(app)).find((item) => item.id === "window.close")?.enabled,
      )
      .toBe(false);
    await expect
      .poll(
        async () => (await fileMenuItems(app)).find((item) => item.id === "window.new")?.enabled,
      )
      .toBe(true);

    const reopened = await waitForAppWindow(app, () =>
      app.evaluate(({ app: electron }) => {
        electron.emit("activate", {} as Electron.Event, false);
      }),
    );
    expect(windowIdOf(reopened)).toBe(win2Id);
    await expect(frontMindName(reopened)).toHaveText("Beta");
    await expect(reopened.getByTestId("sidebar-panel")).toHaveAttribute("data-hidden", "true");

    // With every window closed on macOS, an app link creates one window with B's last layout + linked Note.
    const alphaId = await (await coreOf(reopened)).evaluate(
      async (api) => (await api.listMinds()).find((mind) => mind.title === "Alpha")?.id ?? "",
    );
    await closeNativeWindow(app, win2Id);
    await expect.poll(() => appPages(app).length).toBe(0);
    const fromLink = await waitForAppWindow(app, () =>
      app.evaluate(
        ({ app: electron }, url) => {
          electron.emit("open-url", { preventDefault: () => undefined }, url);
        },
        appLink({ kind: "note", id: alphaId }),
      ),
    );
    expect(windowIdOf(fromLink)).toBe(win2Id);
    await expect(frontMindName(fromLink)).toHaveText("Alpha");
    await expect(fromLink.getByTestId("mind-tab").filter({ hasText: "Beta" })).toHaveCount(1);
    await app.close();
  } else {
    // Windows and Linux: with Keep running in the tray off (#3758), closing the last window (B)
    // quits, and starting again brings back B's tabs and sidebar.
    await (await coreOf(win2)).evaluate(async (api) => {
      await api.updateSettings({ device: { keepRunning: false } });
    });
    const closed = new Promise<void>((resolve) => app.once("close", () => resolve()));
    await closeNativeWindow(app, win2Id);
    await closed;

    const restarted = await launchApp(dataDir);
    expect(windowIdOf(restarted.window)).toBe(win2Id);
    await expect(frontMindName(restarted.window)).toHaveText("Beta");
    await expect(restarted.window.getByTestId("sidebar-panel")).toHaveAttribute(
      "data-hidden",
      "true",
    );
    await restarted.app.close();
  }
});

test("Quit and restart restores both windows with their tabs and sidebars; second launch opens no new window; link goes only to window used last (#3937)", async () => {
  test.setTimeout(180_000);
  const { app, window: win1 } = await launchApp(dataDir);
  await dismissChatSetup(win1);

  const ids = await (await coreOf(win1)).evaluate(async (api) => {
    const alpha = await api.createMind({ title: "Alpha" });
    const beta = await api.createMind({ title: "Beta" });
    const gamma = await api.createMind({ title: "Gamma" });
    return { alpha: alpha.id, beta: beta.id, gamma: gamma.id };
  });
  await openSidebarMind(win1, "Alpha");

  // Open Window 2 via File menu -> New Window.
  const win2 = await waitForAppWindow(app, () =>
    app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById("window.new");
      if (!item) throw new Error("window.new menu item missing.");
      item.click();
    }),
  );
  const win2Id = windowIdOf(win2);
  await openSidebarMind(win2, "Beta");
  await win2.getByTestId("sidebar-toggle").click();
  await expect(win2.getByTestId("sidebar-panel")).toHaveAttribute("data-hidden", "true");

  // Starting the app a second time brings the existing window forward and opens no third window.
  const second = await startAnotherCopy(app);
  const code = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Second copy did not exit.")), 30_000);
    second.once("exit", (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode);
    });
  });
  expect(code).toBe(0);
  expect(appPages(app)).toHaveLength(2);

  // An app link opens ONLY in the window used last (Window 2), never in Window 1.
  await focusNativeWindow(app, "main");
  await expect
    .poll(async () => (await fileMenuItems(app)).find((item) => item.id === "mind.export")?.label)
    .toBe("Export “Alpha”");
  await focusNativeWindow(app, win2Id);
  await expect
    .poll(async () => (await fileMenuItems(app)).find((item) => item.id === "mind.export")?.label)
    .toBe("Export “Beta”");
  await app.evaluate(
    ({ app: electron }, url) => {
      electron.emit("open-url", { preventDefault: () => undefined }, url);
    },
    appLink({ kind: "note", id: ids.gamma }),
  );
  await expect(frontMindName(win2)).toHaveText("Gamma");
  await expect(frontMindName(win1)).toHaveText("Alpha");
  await expect(win1.getByTestId("mind-tab").filter({ hasText: "Gamma" })).toHaveCount(0);

  // Quit with both windows open, then start again: both windows return with their tabs and sidebars.
  await app.close();

  const restarted = await launchApp(dataDir);
  await expect.poll(() => appPages(restarted.app).length, { timeout: 20_000 }).toBe(2);
  const pages = appPages(restarted.app);
  for (const page of pages)
    await expect(page.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
  const restored1 = pages.find((page) => windowIdOf(page) === "main");
  const restored2 = pages.find((page) => windowIdOf(page) === win2Id);
  expect(restored1).toBeDefined();
  expect(restored2).toBeDefined();
  if (!restored1 || !restored2) throw new Error("Both windows did not restore.");
  await expect(frontMindName(restored1)).toHaveText("Alpha");
  await expect(restored1.getByTestId("sidebar-panel")).not.toHaveAttribute("data-hidden", "true");
  await expect(frontMindName(restored2)).toHaveText("Gamma");
  await expect(restored2.getByTestId("mind-tab").filter({ hasText: "Beta" })).toHaveCount(1);
  await expect(restored2.getByTestId("sidebar-panel")).toHaveAttribute("data-hidden", "true");
  await restarted.app.close();
});

// protects=Zoom In, Zoom Out, Actual Size and Close Window act on the window they are pressed in alone, on Windows and macOS Full Screen and Minimize too, and Close All closes every window, by their keys off macOS; fails_when=a key does nothing, acts on the other window too, or leaves a window open
test("the menu's keys zoom, fill the screen with, minimize and close the window in front alone, and Close All closes every window", async () => {
  test.setTimeout(120_000);
  const { app, window: win1 } = await launchApp(dataDir);
  try {
    await dismissChatSetup(win1);
    const win2 = await waitForAppWindow(app, () => runCommand(win1, "window.new", "New Window"));
    await focusNativeWindow(app, windowIdOf(win2));
    const ratio = (page: Page) => page.evaluate(() => globalThis.devicePixelRatio);
    const [first, second] = [await ratio(win1), await ratio(win2)];
    await pressMenuKeys(app, { id: "view.zoomIn" }, "=", ["control", "shift"]);
    await expect.poll(() => ratio(win2)).toBeGreaterThan(second);
    await saveStill(win2, test.info(), "zoomed-in");
    await pressMenuKeys(app, { id: "view.resetZoom" }, "0", ["control"]);
    await expect.poll(() => ratio(win2)).toBe(second);
    await pressMenuKeys(app, { id: "view.zoomOut" }, "-", ["control"]);
    await expect.poll(() => ratio(win2)).toBeLessThan(second);
    await saveStill(win2, test.info(), "zoomed-out");
    expect(await ratio(win1)).toBe(first);
    // Without a window manager, the Linux test machine has neither of these. On a Mac they take the
    // screen from the User's other apps, so there they run on CI's machine only.
    if (process.platform === "win32" || (process.platform === "darwin" && process.env.CI)) {
      const front = await app.browserWindow(win2);
      const isFull = () => front.evaluate((window) => window.isFullScreen());
      // macOS drops a press that comes while the window is still moving to or from full screen.
      const entered = front.evaluate(
        (window) => new Promise<void>((done) => window.once("enter-full-screen", () => done())),
      );
      await pressMenuKeys(app, { role: "togglefullscreen" }, "F11", []);
      await entered;
      expect(await isFull()).toBe(true);
      const left = front.evaluate(
        (window) => new Promise<void>((done) => window.once("leave-full-screen", () => done())),
      );
      await pressMenuKeys(app, { role: "togglefullscreen" }, "F11", []);
      await left;
      expect(await isFull()).toBe(false);
      await pressMenuKeys(app, { role: "minimize" }, "m", ["control"]);
      await expect.poll(() => front.evaluate((window) => window.isMinimized())).toBe(true);
      await front.evaluate((window) => window.restore());
      await focusNativeWindow(app, windowIdOf(win2));
    }
    await pressMenuKeys(app, { id: "window.close" }, "w", ["control", "shift"]);
    await expect.poll(() => appPages(app).length).toBe(1);
    expect(win1.isClosed()).toBe(false);
    const win3 = await waitForAppWindow(app, () => runCommand(win1, "window.new", "New Window"));
    await focusNativeWindow(app, windowIdOf(win3));
    await pressMenuKeys(app, { id: "window.closeAll" }, "w", ["control", "alt", "shift"]);
    await expect.poll(() => appPages(app).length).toBe(0);
  } finally {
    await app.close();
  }
});

test("One Note in two windows syncs typing, waiting changes, running Checks with Stop in both, Note conversation, and a Meeting recording survives closing its initiating window (#3937)", async () => {
  test.setTimeout(240_000);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const driverBin = await realpath(await createDataFolder());
  const scenarioDir = await realpath(await createDataFolder());
  const shim = await installOwnAiDriverShim(driverBin);
  const { app, window: win1 } = await launchApp(dataDir, {
    home,
    ownAi: shim,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await dismissChatSetup(win1);
    await connectOwnAiStandIn(win1);
    await addDocuments(win1, [join(sources, "Tides.pdf")]);
    await expectReadyDocuments(win1, 1);

    // Create a Note with a waiting tracked change (Proposal) via Word import.
    const docxPath = join(sources, "Shared.docx");
    await writeFile(
      docxPath,
      wordFile({
        body: paragraph(
          `${run("Spring tides happen twice ")}${tracked("del", 1, "Dana Kim", "the")}${tracked("ins", 2, "Dana Kim", "a")}${run(" month, at new moon and full moon.")}`,
        ),
      }),
    );
    await interceptOpenDialog(app, docxPath);
    const dialog = await importWordFromMenu(win1);
    await dialog.getByTestId("word-import-add-original").uncheck();
    await dialog.getByTestId("word-import-confirm").click();
    await expect(dialog).toBeHidden();
    await expect(win1.getByTestId("mind-editor").locator("ins.proposal-insert")).toHaveText(["a"]);

    const sharedTitle = (await frontMindName(win1).textContent())?.trim() ?? "Shared";
    const win2 = await waitForAppWindow(app, () => runCommand(win1, "window.new", "New Window"));
    await openSidebarMind(win2, sharedTitle);

    // Waiting change shows in both windows; accepting in Window 2 resolves it in Window 1 too.
    await expect(win2.getByTestId("mind-editor").locator("ins.proposal-insert")).toHaveText(["a"]);
    await expect(win2.getByTestId("proposals-bar")).toBeVisible();
    await pointAndClick(
      win2,
      win2.getByTestId("mind-editor").locator("ins.proposal-insert").first(),
    );
    await pointAndClick(win2, win2.getByTestId("change-accept"));
    await expect(win2.getByTestId("proposals-bar")).toHaveCount(0);
    await expect(win1.getByTestId("proposals-bar")).toHaveCount(0);
    await expect(win1.getByTestId("mind-editor").locator("ins.proposal-insert")).toHaveCount(0);

    // Live typing syncs in both directions.
    const ed1 = win1.getByTestId("mind-editor");
    const ed2 = win2.getByTestId("mind-editor");
    await pointAndClick(win1, ed1);
    await win1.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
    await win1.keyboard.type(" Typed in W1.");
    await expect(ed2).toContainText("Typed in W1.");

    await pointAndClick(win2, ed2);
    await win2.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
    await win2.keyboard.type(" Typed in W2.");
    await expect(ed1).toContainText("Typed in W2.");

    // Running own-AI Check started in Window 1 shows Stop in BOTH windows; Stop from Window 2 stops it once.
    const holdFile = join(scenarioDir, "hold-check");
    const readyFile = join(scenarioDir, "check-ready");
    await writeFile(holdFile, "hold");
    await writeOwnAiCheckConfig(scenarioDir, { holdFile, readyFile });
    try {
      await expect(noteCheck(win1)).toHaveAttribute("data-state", "check", { timeout: 15_000 });
      await pointAndClick(win1, noteCheck(win1));
      await expect.poll(() => existsSync(readyFile), { timeout: 30_000 }).toBe(true);
      await expect(win1.getByTestId("note-check-stop")).toBeVisible({ timeout: 20_000 });
      await expect(win2.getByTestId("note-check-stop")).toBeVisible({ timeout: 20_000 });
      await pointAndClick(win2, win2.getByTestId("note-check-stop"));
      await expect(win1.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 20_000 });
      await expect(win2.getByTestId("note-check-stop")).toHaveCount(0, { timeout: 20_000 });
    } finally {
      await rm(holdFile, { force: true });
    }

    // A Meeting recording belongs to the app: Window 2 shows it is recording, call-help panel stays single,
    // and closing Window 1 (which started it) does NOT stop the recording.
    await recordMeeting(win1);
    const meetingTitle = (await frontMindName(win1).textContent())?.trim() ?? "";
    await openAll(win2);
    await expect(allPage(win2).getByTestId("all-recording")).toHaveCount(1, { timeout: 15_000 });
    const panelCount = await app.evaluate(
      ({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().filter((win) => win.webContents.getURL().includes("panel"))
          .length,
    );
    expect(panelCount).toBeLessThanOrEqual(1);

    await openSidebarMind(win2, meetingTitle);
    await expect(win2.getByTestId("meeting-foot")).toHaveAttribute("data-status", "recording");

    // Close Window 1 (which started the recording): Window 2 continues recording uninterrupted.
    await closeNativeWindow(app, windowIdOf(win1));
    await expect.poll(() => appPages(app).length).toBe(1);
    await expect(win2.getByTestId("meeting-foot")).toHaveAttribute("data-status", "recording");
    const meetingsStillLive = await (await coreOf(win2)).evaluate(async (api) =>
      (await api.listMeetings()).some((meeting) => meeting.status === "recording"),
    );
    expect(meetingsStillLive).toBe(true);

    await stopMeeting(win2);
    await app.close();
  } finally {
    await removeDataFolder(driverBin);
    await removeDataFolder(scenarioDir);
  }
});

test("A Note's own-AI conversation shows the same turns in two windows (#3937)", async () => {
  test.setTimeout(180_000);
  await claudeCodeInHome(home);
  const { app, window: win1 } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: {
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
    },
  });
  await acceptPlainTextKeys(win1);
  try {
    await dismissChatSetup(win1);
    const { folderId } = await connectClaudeCode(win1, sources);
    const noteId = await (await coreOf(win1)).evaluate(
      async (api, folder) => (await api.createMind({ title: "Harbour memo", folderId: folder })).id,
      folderId,
    );
    await openKestrelNote(win1, noteId);

    const win2 = await waitForAppWindow(app, () => runCommand(win1, "window.new", "New Window"));
    await openKestrelNote(win2, noteId);

    await writeFile(join(bin, "mode"), "plain-greeting");
    await askInNote(win1, "Summarize the harbour calls.");
    const win1View = win1.getByTestId("note-ask-panel").or(win1.getByTestId("note-column")).first();
    if (!(await win1View.isVisible())) await toggleConversationFromPageMenu(win1);
    await expect(win1View.getByTestId("note-column-reply")).toHaveCount(1, { timeout: 30_000 });

    const win2View = win2.getByTestId("note-ask-panel").or(win2.getByTestId("note-column")).first();
    if (!(await win2View.isVisible())) await toggleConversationFromPageMenu(win2);
    await expect(win2View).toBeVisible({ timeout: 20_000 });
    await expect(win2View.getByTestId("note-column-turn")).toHaveCount(1, { timeout: 20_000 });
    await expect(win2View.getByTestId("note-column-reply")).toHaveCount(1, { timeout: 20_000 });
    await expect(win2View.getByTestId("note-column-turn").first()).toContainText(
      "Summarize the harbour calls.",
    );
    expect(await win2View.getByTestId("note-column-reply").first().textContent()).toBe(
      await win1View.getByTestId("note-column-reply").first().textContent(),
    );
  } finally {
    await app.close();
  }
});

test("A Note's OpenCode conversation shares live state across two windows and stops from either (#3937)", async () => {
  test.setTimeout(180_000);
  await installProgram(programAt(bin, "opencode"), join(__dirname, "fixtures", "fakeOpenCode.mjs"));
  const { app, window: win1 } = await launchApp(dataDir, {
    home,
    ownOpenCode: programAt(bin, "opencode"),
    extraEnv: {
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
    },
  });
  await acceptPlainTextKeys(win1);
  try {
    await dismissChatSetup(win1);
    const docPath = join(sources, "Harbour.md");
    await writeFile(docPath, "# Harbour\n\nThe 07:40 crossing runs late most weeks.\n");
    const noteId = await (await coreOf(win1)).evaluate(async (api, file) => {
      const folder = await api.createLibraryGroup({ name: "Kestrel Bay", description: "" });
      await api.addDocuments([file], { groupId: folder.id });
      await api.setAgentsEnabled(true);
      await api.connectAgent({
        name: "OpenCode",
        client: "opencode",
        folderIds: [folder.id],
        propose: true,
      });
      return (await api.createMind({ title: "OpenCode harbour memo", folderId: folder.id })).id;
    }, docPath);
    await expectReadyDocuments(win1, 1);
    await openKestrelNote(win1, noteId);

    const win2 = await waitForAppWindow(app, () => runCommand(win1, "window.new", "New Window"));
    await openKestrelNote(win2, noteId);

    // 1. Pre-#4850 OpenCode pairing (no hosted-agents row): consent approved in Window 1 dismisses in Window 2 too, and both show the same reply.
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      db.run("DELETE FROM data_flow_consents WHERE flow = 'hosted-agents'");
    } finally {
      db.close();
    }
    await writeFile(join(bin, "mode"), "conv-planted");
    await pointAndClick(
      win1,
      win1.locator('[data-testid="tab-group"][data-focused]').getByTestId("note-ask-input"),
    );
    await win1.keyboard.type("Summarize the harbour crossings.");
    await win1.keyboard.press("Enter");
    const consent = win1.getByTestId("consent-dialog");
    await expect(consent).toBeVisible({ timeout: 20_000 });
    await pointAndClick(win1, consent.getByTestId("consent-allow"));
    await expect(consent).toBeHidden({ timeout: 15_000 });
    await expect(win2.getByTestId("consent-dialog")).toBeHidden({ timeout: 15_000 });

    const win1View = win1.getByTestId("note-ask-panel").or(win1.getByTestId("note-column")).first();
    if (!(await win1View.isVisible())) await toggleConversationFromPageMenu(win1);
    await expect(win1View.getByTestId("note-column-reply")).toHaveCount(1, { timeout: 30_000 });

    const win2View = win2.getByTestId("note-ask-panel").or(win2.getByTestId("note-column")).first();
    if (!(await win2View.isVisible())) await toggleConversationFromPageMenu(win2);
    await expect(win2View.getByTestId("note-column-reply")).toHaveCount(1, { timeout: 20_000 });
    expect(await win2View.getByTestId("note-column-reply").first().textContent()).toBe(
      await win1View.getByTestId("note-column-reply").first().textContent(),
    );

    // 2. Live running OpenCode request started in Window 1 shows Stop in both windows; stopping from Window 2 ends it cleanly.
    await writeFile(join(bin, "mode"), "conv-wait-running");
    await pointAndClick(
      win1,
      win1.locator('[data-testid="tab-group"][data-focused]').getByTestId("note-ask-input"),
    );
    await win1.keyboard.type("Hold while we test Stop.");
    await win1.keyboard.press("Enter");
    const win1Stop = win1
      .locator('[data-testid="tab-group"][data-focused]')
      .getByTestId("note-ask-stop");
    const win2Stop = win2
      .locator('[data-testid="tab-group"][data-focused]')
      .getByTestId("note-ask-stop");
    await expect(win1Stop).toBeVisible({ timeout: 20_000 });
    await expect(win2Stop).toBeVisible({ timeout: 20_000 });

    let pids: number[] = [];
    await expect
      .poll(
        async () => {
          try {
            pids = JSON.parse(await readFile(join(bin, "pids.json"), "utf8")) as number[];
            return pids.length;
          } catch {
            return 0;
          }
        },
        { timeout: 20_000 },
      )
      .toBeGreaterThan(0);
    await pointAndClick(win2, win2Stop);
    await expect(win2Stop).toBeHidden({ timeout: 20_000 });
    await expect(win1Stop).toBeHidden({ timeout: 20_000 });
    await expect.poll(() => pids.filter(processRunning), { timeout: 10_000 }).toEqual([]);
  } finally {
    await app.close();
  }
});
