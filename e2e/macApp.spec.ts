import { existsSync } from "node:fs";
import { realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { buildPdf } from "../tests/helpers/pdf";
import { openFromAll } from "./all";
import {
  addDocuments,
  closeSettings,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  launchApp,
  newMind,
  noteCheck,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  stopMeeting,
  writeNote,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * What only a Mac has (#5185): the application's own menu, an app that stays open with no window
 * while its work goes on and comes back from the Dock, and full screen beside the traffic lights.
 */

test.skip(process.platform !== "darwin", "Only macOS has this menu, the Dock and its full screen.");

const TIDES = buildPdf([
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
]);
const SUPPORTED = "Spring tides happen at new and full moon.";
const UNSUPPORTED = "Penguins nest on the harbour cliffs.";

let dataDir: string;
let sources: string;
let ownBin: string;
let scenarioDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  ownBin = await createDataFolder();
  scenarioDir = await createDataFolder();
});
test.afterEach(async () => {
  for (const folder of [dataDir, sources, ownBin, scenarioDir]) await removeDataFolder(folder);
});

const appPages = (app: ElectronApplication): Page[] =>
  app.windows().filter((page) => !page.isClosed() && page.url().includes("window="));

/** The application's own menu, left of File: each item's words, and "—" for a line. */
const appMenu = (app: ElectronApplication) =>
  app.evaluate(({ Menu }) =>
    (Menu.getApplicationMenu()?.items[0]?.submenu?.items ?? []).map((item) =>
      item.type === "separator" ? "—" : item.label,
    ),
  );

/** Chooses an item of the application's own menu by its words. */
const chooseInAppMenu = (app: ElectronApplication, label: string) =>
  app.evaluate(({ Menu }, words) => {
    const item = Menu.getApplicationMenu()?.items[0]?.submenu?.items.find(
      (each) => each.label === words,
    );
    if (!item?.enabled) throw new Error(`"${words}" can't be chosen.`);
    item.click({ triggeredByAccelerator: false });
  }, label);

async function closeEveryWindow(app: ElectronApplication) {
  await app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()?.getMenuItemById("window.closeAll")?.click(),
  );
  await expect.poll(() => appPages(app).length).toBe(0);
}

/** The window that opens as `act` is done, its sidebar drawn. */
async function windowOpenedBy(app: ElectronApplication, act: () => Promise<unknown>) {
  const opened = app.waitForEvent("window", {
    predicate: (page) => page.url().includes("window="),
  });
  await act();
  const window = await opened;
  await expect(window.getByTestId("sidebar")).toBeVisible({ timeout: 20_000 });
  return window;
}

/** A press on the app's icon in the Dock. */
const pressDockIcon = (app: ElectronApplication) =>
  app.evaluate(({ app: electron }) => {
    electron.emit("activate", {} as Electron.Event, false);
  });

/** A Note of two sentences whose check waits after it began, until `release`. */
async function noteWithCheckGoingOn() {
  const holdFile = join(scenarioDir, "hold");
  const readyFile = join(scenarioDir, "ready");
  await writeFile(holdFile, "1");
  await writeOwnAiCheckConfig(scenarioDir, { holdFile, readyFile });
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const launched = await launchApp(dataDir, {
    ownAi: await installOwnAiDriverShim(ownBin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  const { window } = launched;
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  await expectReadyDocuments(window, 1);
  await writeNote(window, "Tide notes", [{ text: SUPPORTED }, { text: UNSUPPORTED }]);
  await openFromAll(window, "Tide notes");
  await expect(noteCheck(window)).toHaveAttribute("data-state", "check", { timeout: 15_000 });
  await pointAndClick(window, noteCheck(window));
  await expect.poll(() => existsSync(readyFile), { timeout: 30_000 }).toBe(true);
  await expect(window.getByTestId("note-check-stop")).toBeVisible({ timeout: 20_000 });
  return {
    ...launched,
    release: async () => {
      await rm(holdFile, { force: true });
      await writeOwnAiCheckConfig(scenarioDir, null);
    },
  };
}

// protects=#5185: the application's own menu reads as a Mac app's in English and Chinese, and its Settings opens Settings with a window and with none; fails_when=an item is missing, out of order or in the other language, or Settings does nothing once every window is closed
test("the application's own menu, in English and Chinese, opens Settings with a window open and with none", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  expect(await appMenu(app)).toEqual([
    "About IncarnaMind",
    "—",
    "Settings…",
    "—",
    "Services",
    "—",
    "Hide IncarnaMind",
    "Hide Others",
    "Show All",
    "—",
    "Quit IncarnaMind",
  ]);
  await setLanguage(window, "zh-CN");
  await expect
    .poll(() => appMenu(app))
    .toEqual([
      "关于 IncarnaMind",
      "—",
      "设置…",
      "—",
      "服务",
      "—",
      "隐藏 IncarnaMind",
      "隐藏其他",
      "全部显示",
      "—",
      "退出 IncarnaMind",
    ]);
  await setLanguage(window, "en");
  await expect.poll(async () => (await appMenu(app))[2]).toBe("Settings…");

  await chooseInAppMenu(app, "Settings…");
  await expect(window.getByTestId("settings")).toBeVisible();
  await closeSettings(window);

  await closeEveryWindow(app);
  const reopened = await windowOpenedBy(app, () => chooseInAppMenu(app, "Settings…"));
  await expect(reopened.getByTestId("settings")).toBeVisible();
  await app.close();
});

// protects=#5185: closing the last window on a Mac stops nothing: a check going on ends by itself and a meeting goes on recording, and the Dock's icon brings the window back with both; fails_when=the check stops with the window, its result is missing from the window that comes back, or the recording ended
test("the last window closed: the check goes on, the meeting goes on recording, and the Dock brings them back", async () => {
  test.setTimeout(180_000);
  const { app, window, release } = await noteWithCheckGoingOn();
  await closeEveryWindow(app);
  await release();
  let back = await windowOpenedBy(app, () => pressDockIcon(app));
  await expect(noteCheck(back)).toHaveAttribute("data-state", "look", { timeout: 60_000 });
  await expect(back.getByTestId("mind-editor")).toContainText(UNSUPPORTED);
  expect(window.isClosed()).toBe(true);

  await recordMeeting(back);
  await expect(back.getByTestId("meeting-foot")).toHaveAttribute("data-status", "recording");
  await closeEveryWindow(app);
  back = await windowOpenedBy(app, () => pressDockIcon(app));
  await expect(back.getByTestId("meeting-foot")).toHaveAttribute("data-status", "recording");
  await stopMeeting(back);
  await app.close();
});

// protects=#5185: Quit in the application's menu with a check going on ends the app, and the next start has the Note's words and offers to check the sentences left; fails_when=the app hangs, words are lost, or the sentences read as still being checked
test("Quit in the application's menu while a check goes on: the Note is whole at the next start and can be checked", async () => {
  test.setTimeout(180_000);
  const { app, release } = await noteWithCheckGoingOn();
  const closed = app.waitForEvent("close", { timeout: 30_000 });
  await chooseInAppMenu(app, "Quit IncarnaMind").catch((error: Error) => {
    // The app can be gone before it answers the test that chose Quit.
    if (!/closed/i.test(error.message)) throw error;
  });
  await closed;
  await release();
  const { app: again, window } = await launchApp(dataDir, {
    ownAi: await installOwnAiDriverShim(ownBin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  await expect(window.getByTestId("mind-editor")).toContainText(SUPPORTED);
  await expect(window.getByTestId("mind-editor")).toContainText(UNSUPPORTED);
  await expect(noteCheck(window)).toHaveAttribute("data-state", "check", { timeout: 20_000 });
  await pointAndClick(window, noteCheck(window));
  await expect(noteCheck(window)).toHaveAttribute("data-state", "look", { timeout: 60_000 });
  await again.close();
});

// protects=#5185: in macOS's own full screen the traffic lights' room goes back to the page and the tabs still work, and leaving brings it back; fails_when=the header keeps an empty corner, or the window stays drawn as in full screen after leaving
test("full screen from the View menu gives the traffic lights' room to the page, and leaving takes it back", async () => {
  test.skip(!process.env.CI, "It takes the screen from the User's other apps.");
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await newMind(window);
  const native = await app.browserWindow(window);
  const toggle = async () => {
    await app.evaluate(({ app: electron }) => electron.focus({ steal: true }));
    await native.evaluate((each) => each.focus());
    await expect.poll(() => native.evaluate((each) => each.isFocused())).toBe(true);
    await app.evaluate(({ BrowserWindow, Menu }) => {
      const front = BrowserWindow.getFocusedWindow() ?? undefined;
      const item = Menu.getApplicationMenu()
        ?.items.flatMap((each) => each.submenu?.items ?? [])
        .find((each) => each.role === "togglefullscreen");
      if (!item) throw new Error("The menu has no full screen.");
      item.click(undefined, front, front?.webContents);
    });
  };
  const isFull = () => native.evaluate((each) => each.isFullScreen());
  const headerRoom = () =>
    window.getByTestId("sidebar-header").evaluate((each) => getComputedStyle(each).paddingLeft);
  expect(await headerRoom()).toBe("84px");

  await toggle();
  await expect.poll(isFull, { timeout: 15_000 }).toBe(true);
  await expect.poll(headerRoom, { timeout: 15_000 }).toBe("16px");
  const size = await window.evaluate(() => [innerWidth, screen.width]);
  expect(size[0]).toBe(size[1]);
  await pointAndClick(window, window.getByTestId("new-tab").first());
  await expect(window.getByTestId("tab-strip").getByRole("tab")).toHaveCount(2);

  await toggle();
  await expect.poll(isFull, { timeout: 15_000 }).toBe(false);
  await expect.poll(headerRoom, { timeout: 15_000 }).toBe("84px");
  await app.close();
});
