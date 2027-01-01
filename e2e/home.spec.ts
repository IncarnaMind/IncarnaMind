import { mkdir, realpath, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { ALL_SHARED_ID, type CoreBridge } from "../src/core/api";
import { EXAMPLE_SETS } from "../src/core/exampleSets";
import { formatLongDay } from "../src/shared/dates";
import { translate } from "../src/shared/i18n";
import type { MessageKey, MessageParams } from "../src/shared/i18n/types";
import type { TestHooks } from "../src/shared/testHooks";
import { allItem, openAll } from "./all";
import {
  acceptPlainTextKeys,
  capture,
  closeSettings,
  confirmLink,
  controlReads,
  createDataFolder,
  dismissChatSetup,
  exampleRow,
  expectHomeInFront,
  focusSettled,
  frontMindName,
  interceptOpenDialog,
  launchApp,
  newMind,
  openExample,
  openSettings,
  pointAndClick,
  pointAt,
  previewLink,
  releaseReading,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  showSettingsPage,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";
import { installProgram, programAt } from "./program";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

async function screenshot(window: Page, name: string): Promise<void> {
  if (SCREENSHOTS) await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

const bridge = (window: Page) =>
  window.evaluateHandle(() => (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind);

async function makeMinds(window: Page, titles: string[], folderId?: string): Promise<void> {
  const core = await bridge(window);
  for (const title of titles) {
    await core.evaluate((each, input) => each.createMind(input), {
      title,
      headed: true,
      folderId: folderId ?? null,
    });
  }
}

const makeFolder = async (window: Page, name: string): Promise<string> =>
  (await bridge(window)).evaluate(
    async (core, folderName) =>
      (await core.createLibraryGroup({ name: folderName, description: "" })).id,
    name,
  );

const meetingsComingUp = (window: Page, meetings: { id: string; title: string; start: string }[]) =>
  window.evaluate(
    (given) =>
      (globalThis as { incarnamindTestHooks?: TestHooks }).incarnamindTestHooks?.setComingUp(given),
    meetings,
  );

const homeTab = (window: Page) => window.getByTestId("home-tab");
const recentRows = (window: Page) => window.getByTestId("home-recent-row");
const recentRow = (window: Page, title: string) =>
  recentRows(window).filter({
    has: window.getByTestId("row-text").getByText(title, { exact: true }),
  });
const shownMindName = (window: Page) =>
  window.locator('[data-testid="mind-tab"][aria-selected="true"] [data-testid="tab-title"]');

async function goHome(window: Page): Promise<void> {
  await window.getByTestId("sidebar-home").click();
  await expectHomeInFront(window);
}

const iconLeft = async (row: Locator) => (await row.locator("svg").first().boundingBox())?.x ?? 0;

for (const [language, width] of [
  ["en", 1440],
  ["en", 900],
  ["zh-CN", 1440],
  ["zh-CN", 900],
] as const) {
  test(`a first run opens on Home, the example Mind made and one press away in a sidebar of Home and Search; the next launch opens on Home with a welcome, and Coming up only once a meeting is coming (${language}, ${width}px)`, async () => {
    const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);
    let { app, window } = await launchApp(dataDir, { examples: true });
    try {
      await setWindowSize(app, window, width, 760);
      await setLanguage(window, language);
      await assertNoBuiltInChatModel(window);
      const sidebar = window.getByTestId("sidebar");
      await expectHomeInFront(window);
      await expect(window.getByTestId("mind-pane")).toHaveCount(0);

      await expect(sidebar.getByTestId("plus-menu")).toBeVisible();
      await expect(sidebar.getByTestId("sidebar-home")).toHaveText(t("home.title"));
      await expect(sidebar.getByTestId("sidebar-search")).toContainText(t("sidebar.search"));
      await expect(sidebar.getByTestId("sidebar-all")).toBeVisible();
      const settings = sidebar
        .getByTestId("sidebar-footer")
        .getByRole("button", { name: t("sidebar.settings") });
      const left = await iconLeft(sidebar.getByTestId("sidebar-home"));
      expect(await iconLeft(sidebar.getByTestId("sidebar-search"))).toBeCloseTo(left, 0);
      expect(await iconLeft(settings)).toBeCloseTo(left, 0);
      const homeBox = await sidebar.getByTestId("sidebar-home").boundingBox();
      const searchBox = await sidebar.getByTestId("sidebar-search").boundingBox();
      expect(homeBox?.y ?? 0).toBeLessThan(searchBox?.y ?? 0);
      await screenshot(window, `home-first-run-${language}-${width}`);

      // The example is made, and opens from its row with its one line above its foot.
      await openAll(window);
      await expect(exampleRow(window)).toHaveCount(1);
      await openExample(window);
      await expect(window.getByTestId("example-line")).toContainText(t("examples.line.credit"));
      await app.close();

      ({ app, window } = await launchApp(dataDir, { examples: true }));
      await setWindowSize(app, window, width, 760);
      // Reopening keeps the open Note in front (#3819); Home opens from the sidebar.
      await expect(window.getByTestId("mind-pane")).toBeVisible();
      await expect(window.getByTestId("mind-tab")).toHaveCount(1);
      await goHome(window);
      await expect(window.getByRole("tab").first()).toHaveAttribute("data-kind", "home");
      await expect(window.getByTestId("home-greeting")).toHaveText(
        new RegExp(
          `^(${["morning", "afternoon", "evening"].map((part) => t(`home.greeting.${part}` as MessageKey)).join("|")})$`,
        ),
      );
      await expect(window.getByTestId("home-line")).toHaveText(t("home.welcome"));
      await expect(window.getByTestId("home-recent")).toHaveCount(0);
      await expect(window.getByTestId("home").getByRole("textbox")).toHaveCount(0);
      await expect(window.getByTestId("home-coming-up")).toHaveCount(0);
      await screenshot(window, `home-welcome-${language}-${width}`);

      const inAnHour = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      await meetingsComingUp(window, [{ id: "board", title: "Harbour board", start: inAnHour }]);
      const comingUp = window.getByTestId("home-coming-up");
      await expect(comingUp).toContainText(t("home.comingUp"));
      await expect(comingUp.getByTestId("home-meeting")).toHaveCount(1);
      await expect(comingUp.getByTestId("home-meeting")).toContainText("Harbour board");
      await expect(comingUp.getByTestId("home-meeting-time")).not.toHaveText("");
      await meetingsComingUp(window, []);
      await expect(comingUp).toHaveCount(0);

      await window.getByTestId("mind-tab").click();
      await expect(window.getByTestId("mind-pane")).toBeVisible();
      await expect(window.getByTestId("sidebar-home")).not.toHaveAttribute("aria-current", "page");
      await goHome(window);
    } finally {
      await app.close();
    }
  });

  test(`New note on Home makes a Mind in one click, the cursor in its title; its ▾ opens the sidebar's New menu by mouse and keyboard; ⌘J focuses Connect your AI on Home and Home stays (${language}, ${width}px)`, async () => {
    const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);
    let { app, window } = await launchApp(dataDir);
    await makeMinds(window, ["Ledger"]);
    await app.close();
    ({ app, window } = await launchApp(dataDir));
    try {
      await setWindowSize(app, window, width, 760);
      await setLanguage(window, language);
      await assertNoBuiltInChatModel(window);
      await expectHomeInFront(window);

      const morning = new Date(2026, 9, 19, 9, 30);
      await window.clock.setFixedTime(morning);
      await homeTab(window).locator("..").getByTestId("tab-close").click();
      await expect(window.getByTestId("home")).toHaveCount(0);
      await goHome(window);
      await expect(window.getByTestId("home-greeting")).toHaveText(t("home.greeting.morning"));
      await expect(window.getByTestId("home-line")).toHaveText(
        formatLongDay(morning, language, { now: morning }),
      );
      await expect(window.getByTestId("home-line")).toHaveText(
        language === "en" ? "Monday 19 October" : "10月19日 星期一",
      );
      await expect(window.getByTestId("home-line").getByRole("button")).toHaveCount(0);

      await window.getByTestId("home-new-mind").click();
      const pane = window.locator('[data-testid="mind-pane"]:visible');
      await expect(pane).toHaveCount(1);
      const first = pane.locator(".mind-editor > :first-child");
      await expect(first).toHaveJSProperty("tagName", "H1");
      await expect
        .poll(() => window.evaluate(() => document.activeElement?.closest(".mind-editor") !== null))
        .toBe(true);
      await window.keyboard.type("Harbour plan");
      await window.keyboard.press("Enter");
      await window.keyboard.type("Tide tables for the spring.");
      await expect(first).toHaveText("Harbour plan");
      await expect(pane.locator(".mind-editor > :nth-child(2)")).toHaveText(
        "Tide tables for the spring.",
      );
      await expect(homeTab(window)).toHaveCount(1);

      await goHome(window);
      await expect(recentRows(window).first().getByTestId("row-text")).toHaveText("Harbour plan");
      // A note under its title says where it stands (D266): nothing has checked it yet.
      await expect(recentRows(window).first().getByTestId("home-recent-state")).toHaveText(
        t("health.toCheck.one"),
      );

      await window.getByTestId("plus-menu").click();
      const sidebarMenu = window.getByTestId("plus-menu-items");
      const sidebarItems = await sidebarMenu.getByRole("menuitem").allTextContents();
      const sidebarIds = await sidebarMenu
        .getByRole("menuitem")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid")));
      await window.keyboard.press("Escape");
      expect(sidebarItems).toHaveLength(7);
      expect(sidebarIds.indexOf("plus-link-folder")).toBe(
        sidebarIds.indexOf("plus-add-documents") + 1,
      );
      expect(sidebarItems[sidebarIds.indexOf("plus-link-folder")]).toContain(
        t("sidebar.plus.linkFolder"),
      );
      const trigger = window.getByTestId("home-new-menu");
      await expect(trigger).toHaveAccessibleName(t("home.newMind.more"));
      const items = window.getByTestId("home-plus-menu-items").getByRole("menuitem");
      await pointAt(window, trigger);
      await window.mouse.down();
      await window.mouse.up();
      await expect(items).toHaveText(sidebarItems);
      const menuBox = await window.getByTestId("home-plus-menu-items").boundingBox();
      const triggerBox = await trigger.boundingBox();
      expect(menuBox?.y ?? 0).toBeGreaterThan(triggerBox?.y ?? 0);
      expect((menuBox?.x ?? 0) + (menuBox?.width ?? 0)).toBeCloseTo(
        (triggerBox?.x ?? 0) + (triggerBox?.width ?? 0),
        -1,
      );
      await screenshot(window, `home-new-menu-${language}-${width}`);
      await window.keyboard.press("Escape");
      await expect(items).toHaveCount(0);
      await expect(trigger).toBeFocused();

      await window.keyboard.press("Enter");
      await expect(window.getByTestId("home-plus-new-mind")).toBeFocused();
      await window.keyboard.press("ArrowDown");
      await expect(window.getByTestId("home-plus-add-documents")).toBeFocused();
      await window.keyboard.press("ArrowDown");
      await expect(window.getByTestId("home-plus-link-folder")).toBeFocused();
      await window.keyboard.press("ArrowDown");
      await expect(window.getByTestId("home-plus-new-folder")).toBeFocused();
      await window.keyboard.press("Enter");
      // All shows the new Folder, with its name to type.
      const field = window.getByTestId("all-folder-line").locator("input");
      await expect(field).toBeFocused();
      await field.fill("Finance");
      await field.press("Enter");
      await expect(window.getByTestId("all-folder-line")).toContainText("Finance");
      await goHome(window);
      await expect(
        window.getByTestId("home-folder-card").filter({ hasText: "Finance" }),
      ).toBeVisible();
      await expectHomeInFront(window);

      await window.getByTestId("home-greeting").click();
      await window.keyboard.press("ControlOrMeta+j");
      await expect(window.getByTestId("home-foot-connect")).toBeFocused();
      await expectHomeInFront(window);
      await expect(window.getByTestId("assistant")).toBeHidden();
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`on a first run's Home, a new Note's Get started guide opens the example Note (${language})`, async () => {
    const t = (key: MessageKey) => translate(language, key);
    const { app, window } = await launchApp(dataDir, { examples: true });
    try {
      await setWindowSize(app, window, 1440, 800);
      await setLanguage(window, language);
      await assertNoBuiltInChatModel(window);
      await expectHomeInFront(window);
      await expect(window.getByTestId("mind-tab")).toHaveCount(0);

      await newMind(window);
      const guide = window.getByTestId("start-guide");
      await expect(guide).toBeVisible();
      await expect(guide).toContainText(t("startGuide.example.lead"));
      await guide.getByTestId("start-open-example").click();
      await expect(window.getByTestId("example-line")).toBeVisible();
      await expect(frontMindName(window)).toHaveText(EXAMPLE_SETS.credit[language].title, {
        timeout: 30_000,
      });
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  // protects=Home and the start guide each link a folder and add files, and Home's count of what is being read opens All; fails_when=a press opens nothing, adds nothing, or leads elsewhere.
  test(`a folder and files are added from Home and from the start guide, and Home says what is being read (${language})`, async () => {
    const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);
    const folders = ["Harbour", "Quay"].map((name) => join(sources, name));
    for (const folder of folders) {
      await mkdir(folder);
      await writeFile(join(folder, `${basename(folder)} survey.txt`), "The quay is sound.\n");
    }
    const loose = join(sources, "Tender.txt");
    await writeFile(loose, "The tender closes on Friday.\n");
    const { app, window } = await launchApp(dataDir, { examples: true, holdReading: true });
    try {
      await setWindowSize(app, window, 1024, 700);
      await setLanguage(window, language);
      await expectHomeInFront(window);
      const linked = async () =>
        (await bridge(window)).evaluate(async (core) =>
          (await core.listLinkedFolders()).map((each) => each.path).sort(),
        );
      const names = async () =>
        (await bridge(window)).evaluate(async (core) =>
          (await core.listDocuments()).map((each) => each.name).sort(),
        );
      await confirmLink(
        await previewLink(app, window, folders[0] ?? "", window.getByTestId("home-link-folder")),
      );
      await expect.poll(linked).toContain(await realpath(folders[0] ?? ""));
      await window.getByTestId("sidebar-home").click();
      await expectHomeInFront(window);
      const reading = window.getByTestId("home-need-reading");
      await expect(reading).toHaveText(t("home.reading", { count: 3 }));
      await capture(window, `home-reading-${language}`);
      await pointAndClick(window, reading);
      await expect(window.getByTestId("all-page")).toBeVisible();
      await expect(allItem(window, "Harbour survey")).toBeVisible();

      await newMind(window);
      const guide = window.getByTestId("start-guide");
      await expect(guide).toBeVisible();
      await capture(window, `start-guide-${language}`);
      await confirmLink(
        await previewLink(app, window, folders[1] ?? "", guide.getByTestId("start-link-folder")),
      );
      await expect.poll(linked).toContain(await realpath(folders[1] ?? ""));
      await expect.poll(names).toContain("Quay survey");
      if (!(await guide.isVisible())) await window.getByTestId("mind-tab").first().click();
      await interceptOpenDialog(app, loose);
      await pointAndClick(window, guide.getByTestId("start-add-files"));
      await expect.poll(names).toContain("Tender");
      await releaseReading(app);
      await window.getByTestId("sidebar-home").click();
      await expect(reading).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}

for (const [language, width] of [
  ["en", 1440],
  ["zh-CN", 900],
] as const) {
  test(`Recent lists the User's Minds newest first, six and then See all, kept with the scroll when Home comes back; each Folder is a card in the sidebar's order; rows and cards open by mouse and keyboard, rename with F2 and have the shared menu (${language}, ${width}px)`, async () => {
    const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);
    await writeFile(join(sources, "Budget.txt"), "Budget for the harbour project.\n");
    let { app, window } = await launchApp(dataDir);
    const finance = await makeFolder(window, "Finance");
    await makeMinds(window, ["Q3 review"], finance);
    await makeMinds(window, ["Ideas", "Tides", "Moorings", "Dredging", "Pilots", "Ferries"]);
    await (await bridge(window)).evaluate(
      (core, files) => core.addDocuments(files),
      [join(sources, "Budget.txt")],
    );
    await expect
      .poll(async () =>
        (await (await bridge(window)).evaluate((core) => core.listDocuments())).map(
          (each) => each.status,
        ),
      )
      .toEqual(["ready"]);
    await (await bridge(window)).evaluate(async (core, folderId) => {
      const [budget] = await core.listDocuments();
      if (budget) await core.assignDocumentGroup(budget.id, folderId);
    }, finance);
    await app.close();
    ({ app, window } = await launchApp(dataDir));
    try {
      await setWindowSize(app, window, width, 760);
      await setLanguage(window, language);
      await expectHomeInFront(window);

      await expect(recentRows(window)).toHaveCount(6);
      await expect(recentRows(window).first().getByTestId("row-text")).toHaveText("Ferries");
      const all = window.getByTestId("home-recent-all");
      await expect(all).toHaveText(t("home.seeAll", { count: 7 }));
      await all.click();
      await expect(recentRows(window)).toHaveCount(7);
      await expect(recentRows(window).last().getByTestId("row-text")).toHaveText("Q3 review");
      await expect(all).toHaveText(t("home.showFewer"));
      await all.click();
      await expect(recentRows(window)).toHaveCount(6);
      await all.click();

      const folderColumn = recentRow(window, "Q3 review").getByTestId("home-recent-folder");
      if (width >= 1100) await expect(folderColumn).toHaveText("Finance");
      else await expect(folderColumn).toBeHidden();
      await expect(recentRow(window, "Q3 review").getByTestId("home-recent-time")).toHaveText(
        t("date.justNow"),
      );
      await screenshot(window, `home-recent-${language}-${width}`);

      const scroller = window.getByTestId("home-scroller");
      const scrolled = await scroller.evaluate((element) => {
        element.scrollTop = Math.min(160, element.scrollHeight - element.clientHeight);
        return element.scrollTop;
      });
      expect(scrolled).toBeGreaterThan(0);
      await recentRow(window, "Tides").getByTestId("home-recent-open").click();
      await expect(shownMindName(window)).toHaveText("Tides");
      await expect(window.getByTestId("home")).toHaveCount(0);
      await expect(homeTab(window)).toHaveCount(1);
      await goHome(window);
      await expect(recentRows(window)).toHaveCount(7);
      await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(scrolled);

      await recentRow(window, "Ideas").getByTestId("home-recent-open").focus();
      await window.keyboard.press("Enter");
      await expect(shownMindName(window)).toHaveText("Ideas");
      await goHome(window);
      await recentRow(window, "Moorings").getByTestId("home-recent-open").focus();
      await window.keyboard.press("F2");
      const name = recentRows(window).getByRole("textbox");
      await expect(name).toBeFocused();
      await name.fill("Mooring fees");
      await name.press("Enter");
      await expect(recentRow(window, "Mooring fees")).toHaveCount(1);
      await expect(
        recentRow(window, "Mooring fees").getByTestId("home-recent-snippet"),
      ).toHaveCount(0);

      const pilots = recentRow(window, "Pilots");
      await pilots.click({ button: "right" });
      const menu = pilots.getByTestId("mind-actions");
      await expect(menu).toBeVisible();
      await expect(menu.getByTestId("mind.open")).toBeVisible();
      await expect(menu.getByTestId("mind.delete")).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await pilots.getByTestId("home-recent-open").focus();
      await window.keyboard.press("Shift+F10");
      await expect(menu.getByTestId("mind.open")).toBeFocused();
      await window.keyboard.press("Escape");
      await expect(pilots.getByTestId("home-recent-open")).toBeFocused();

      const card = window.getByTestId("home-folder-card").filter({ hasText: "Finance" });
      await expect(card.getByTestId("home-folder-counts")).toHaveText(
        `${t("home.minds.one")} · ${t("library.count.one")}`,
      );
      await expect(card.getByTestId("home-folder-item")).toHaveCount(2);
      await expect(card.getByTestId("home-folder-active")).toHaveText(
        t("home.active", { time: t("date.justNow") }),
      );
      const newFolder = window.getByTestId("home-new-folder");
      await expect(newFolder).toHaveText(t("menu.newFolder"));
      const cardBox = await card.boundingBox();
      const newBox = await newFolder.boundingBox();
      expect(newBox?.y ?? 0).toBeCloseTo(cardBox?.y ?? 0, 0);
      expect(newBox?.x ?? 0).toBeGreaterThan((cardBox?.x ?? 0) + (cardBox?.width ?? 0));
      await screenshot(window, `home-folders-${language}-${width}`);

      await card.getByTestId("home-folder-open").click();
      await expect(window.getByTestId("all-folder-line")).toBeVisible();
      await goHome(window);
      await card.getByTestId("home-folder-open").focus();
      await window.keyboard.press("Enter");
      await expect(window.getByTestId("all-folder-line")).toBeVisible();
      await goHome(window);

      await card.getByTestId("home-folder-open").focus();
      await window.keyboard.press("F2");
      const folderName = window.getByTestId("home-folder-card").getByRole("textbox");
      await expect(folderName).toBeFocused();
      await folderName.fill("Accounts");
      await folderName.press("Enter");
      const renamed = window.getByTestId("home-folder-card").filter({ hasText: "Accounts" });
      await expect(renamed).toHaveCount(1);
      await renamed.click({ button: "right", position: { x: 40, y: 90 } });
      await expect(renamed.getByTestId("folder-actions")).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(renamed.getByTestId("folder-actions")).toBeHidden();

      await newFolder.click();
      const field = window.getByTestId("all-folder-line").locator("input");
      await expect(field).toBeFocused();
      await field.fill("Research");
      await field.press("Enter");
      await expect(window.getByTestId("all-folder-line")).toContainText("Research");
      await goHome(window);
      await expect(
        window.getByTestId("home-folder-card").filter({ hasText: "Research" }),
      ).toBeVisible();
      // Home lists the Folders in the order All's Filter and sort does.
      const homeOrder = await window.getByTestId("home-folder-open").allTextContents();
      expect(homeOrder).toHaveLength(2);
      await openAll(window);
      await window.getByTestId("all-filter-button").click();
      await expect(window.getByTestId("all-filter-folder")).toHaveText([
        ...homeOrder,
        t("library.unsorted"),
      ]);
      await window.keyboard.press("Escape");
    } finally {
      await app.close();
    }
  });
}

const menuIds = (menu: Locator) =>
  menu
    .getByRole("menuitem")
    .evaluateAll((items) => items.map((item) => item.getAttribute("data-testid") ?? ""));

for (const [language, width] of [
  ["en", 1440],
  ["en", 900],
  ["zh-CN", 1440],
  ["zh-CN", 900],
] as const) {
  test(`Recent rows and Folder cards select as the sidebar's rows do: ⌘-click, Shift-click, ⌘A and Esc, the count in the menu, and a middle click opening a tab behind Home (${language}, ${width}px)`, async () => {
    const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);
    let { app, window } = await launchApp(dataDir);
    await makeFolder(window, "Finance");
    await makeFolder(window, "Research");
    await makeMinds(window, ["Ideas", "Tides", "Moorings"]);
    await app.close();
    ({ app, window } = await launchApp(dataDir));
    try {
      await setWindowSize(app, window, width, 900);
      await setLanguage(window, language);
      await expectHomeInFront(window);
      const selected = window.locator('[data-surface="home"] [aria-selected="true"]');
      const card = (name: string) =>
        window.getByTestId("home-folder-card").filter({ hasText: name });

      await recentRow(window, "Moorings")
        .getByTestId("home-recent-open")
        .click({
          modifiers: ["ControlOrMeta"],
        });
      await recentRow(window, "Ideas")
        .getByTestId("home-recent-open")
        .click({
          modifiers: ["ControlOrMeta"],
        });
      await expect(selected).toHaveCount(2);
      await expect(recentRow(window, "Moorings")).toHaveAttribute("aria-selected", "true");
      await expect(window.getByTestId("home")).toBeVisible();
      await recentRow(window, "Ideas").click({ button: "right" });
      const rowMenu = recentRow(window, "Ideas").getByTestId("mind-actions");
      await expect(rowMenu.getByTestId("folder.newWith")).toContainText(
        t("folder.newWith.minds", { count: 2 }),
      );
      await window.keyboard.press("Escape");
      await expect(rowMenu).toBeHidden();

      await card("Research")
        .getByTestId("home-folder-open")
        .click({ modifiers: ["ControlOrMeta"] });
      await expect(selected).toHaveCount(3);
      await card("Research").click({ button: "right", position: { x: 40, y: 90 } });
      const cardMenu = card("Research").getByTestId("folder-actions");
      await expect(cardMenu.getByTestId("selection.delete")).toContainText(
        t("selection.delete", { count: 3 }),
      );
      await window.keyboard.press("Escape");
      await card("Research")
        .getByTestId("home-folder-open")
        .click({ modifiers: ["ControlOrMeta"] });
      await expect(card("Research")).toHaveAttribute("aria-selected", "false");
      await expect(selected).toHaveCount(2);
      await window.keyboard.press("Escape");
      await expect(selected).toHaveCount(0);

      await recentRow(window, "Moorings")
        .getByTestId("home-recent-open")
        .click({
          modifiers: ["ControlOrMeta"],
        });
      await recentRow(window, "Ideas")
        .getByTestId("home-recent-open")
        .click({
          modifiers: ["Shift"],
        });
      await expect(selected).toHaveCount(3);
      await window.keyboard.press("Escape");
      await expect(selected).toHaveCount(0);
      await recentRow(window, "Tides").getByTestId("home-recent-open").focus();
      await window.keyboard.press("ControlOrMeta+a");
      await expect(selected).toHaveCount(3);
      await expect(
        window.locator('[data-testid="home-folder-card"][aria-selected="true"]'),
      ).toHaveCount(0);

      await window.keyboard.press("Escape");
      await expect(selected).toHaveCount(0);
      await recentRow(window, "Tides")
        .getByTestId("home-recent-open")
        .click({
          modifiers: ["ControlOrMeta"],
        });
      await expect(selected).toHaveCount(1);
      await window.keyboard.press("Escape");

      await recentRow(window, "Moorings").click({ button: "right" });
      expect(
        (await menuIds(recentRow(window, "Moorings").getByTestId("mind-actions"))).slice(0, 2),
      ).toEqual(["mind.open", "mind.openTab"]);
      await window.keyboard.press("Escape");
      await card("Finance").click({ button: "right", position: { x: 40, y: 90 } });
      expect((await menuIds(card("Finance").getByTestId("folder-actions"))).slice(0, 2)).toEqual([
        "folder.open",
        "folder.newMind",
      ]);
      await window.keyboard.press("Escape");

      await recentRow(window, "Tides").getByTestId("home-recent-open").click({ button: "middle" });
      await expect(window.getByTestId("mind-tab").filter({ hasText: "Tides" })).toHaveCount(1);
      await expectHomeInFront(window);
      await card("Finance").getByTestId("home-folder-open").click({ button: "middle" });
      await expect(window.getByTestId("library-tab")).toHaveCount(1);
      await expectHomeInFront(window);
      await screenshot(window, `home-selection-${language}-${width}`);
    } finally {
      await app.close();
    }
  });
}

test("Home beside a Mind follows it as it is saved, and tabs opened behind Home keep the order they were clicked in", async () => {
  let { app, window } = await launchApp(dataDir);
  await makeMinds(window, ["Ideas", "Tides", "Moorings"]);
  await app.close();
  ({ app, window } = await launchApp(dataDir));
  try {
    await setWindowSize(app, window, 1440, 900);
    await expectHomeInFront(window);
    for (const title of ["Moorings", "Tides", "Ideas"]) {
      await recentRow(window, title).getByTestId("home-recent-open").click({ button: "middle" });
    }
    await expect(window.getByRole("tab").getByTestId("tab-title")).toHaveText([
      "Home",
      "Moorings",
      "Tides",
      "Ideas",
    ]);
    await expectHomeInFront(window);

    // The strip's Split button is a Note's (#2868): with Home shown, Split is in the strip's ⋯.
    await window.getByTestId("group-menu").click();
    await window.getByTestId("tab-menu-split").click();
    await expect(window.getByTestId("tab-group")).toHaveCount(2);
    await expect(window.getByTestId("home")).toBeVisible();
    const editor = window.locator('[data-testid="mind-pane"]:visible .mind-editor');
    await expect(editor).toHaveCount(1);
    const title = editor.locator("h1");
    const titleBox = await title.boundingBox();
    await title.click({
      position: { x: (titleBox?.width ?? 2) - 2, y: (titleBox?.height ?? 2) / 2 },
    });
    await focusSettled(window, editor);
    await window.keyboard.press("Enter");
    await window.keyboard.type("Harbour dues are due on the first of June.");
    const shownTitle = await window
      .locator('[data-testid="mind-tab"][aria-selected="true"] [data-testid="tab-title"]')
      .textContent();
    await expect(recentRow(window, shownTitle ?? "").getByTestId("home-recent-state")).toHaveText(
      "1 sentence not checked yet",
    );
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  // protects=Home's one input asks the User's own AI and the answer lands in a new Note in this window, with Add files…, Link a folder… and New note under it (#3791); fails_when=Home has no input with an AI connected, asking opens another app, or the answer isn't in a Note
  test(`Home's input asks the User's AI and starts a Note with the answer in it (${language})`, async () => {
    const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);
    const bin = await realpath(await createDataFolder());
    await installProgram(
      programAt(bin, "claude"),
      join(__dirname, "fixtures", "fakeClaudeCode.mjs"),
    );
    const { app, window } = await launchApp(dataDir, {
      ownAi: programAt(bin, "claude"),
      extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
    });
    try {
      await acceptPlainTextKeys(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      await assertNoBuiltInChatModel(window);
      await window.evaluate(async (all) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.setAgentsEnabled(true);
        await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [all],
          propose: true,
        });
      }, ALL_SHARED_ID);
      await goHome(window);
      const ask = window.getByTestId("home-ask");
      const input = ask.getByTestId("home-ask-input");
      await expect(input).toHaveAttribute(
        "placeholder",
        t("home.ask.placeholder", { agent: "Claude Code" }),
      );
      await expect(ask.getByTestId("home-add-files")).toHaveText(
        t("startGuide.documents.addFiles"),
      );
      await expect(ask.getByTestId("home-link-folder")).toHaveText(
        t("startGuide.documents.linkFolder"),
      );
      await expect(ask.getByTestId("home-new-mind")).toHaveText(t("menu.newMind"));
      await expect(window.getByTestId("home-next-step")).toHaveCount(0);

      await window.getByTestId("home-greeting").click();
      await window.keyboard.press("ControlOrMeta+j");
      await expect(input).toBeFocused();

      await writeFile(join(bin, "mode"), "summary");
      await pointAt(window, input);
      await window.mouse.down();
      await window.mouse.up();
      await window.keyboard.type(
        language === "en" ? "Summarize the ferry interviews" : "总结渡轮访谈",
      );
      await window.keyboard.press("Enter");
      const pane = window.locator(
        '[data-testid="tab-group"][data-focused] [data-testid="mind-pane"]:visible',
      );
      await expect(pane).toContainText(
        language === "en"
          ? "The 07:40 crossing from Kestrel Bay leaves late"
          : "红隼湾工作日 07:40 的班次大多晚点",
        { timeout: 30_000 },
      );
      await expect(window.getByTestId("home")).toBeHidden();
    } finally {
      await app.close();
      await removeDataFolder(bin);
    }
  });
}

// protects=Home never loses a question: with an AI that reads chosen Folders only, Home says it can't read a new note instead of offering an input, and an ask that fails keeps the words and makes no empty Note; fails_when=the words are cleared before the ask went, an empty Note is left behind, or a question is typed where no AI can read it
test("Home's input keeps the question: no AI to read a new note is said, and a failed ask keeps the words", async () => {
  const bin = await realpath(await createDataFolder());
  await installProgram(programAt(bin, "claude"), join(__dirname, "fixtures", "fakeClaudeCode.mjs"));
  const { app, window } = await launchApp(dataDir, {
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  try {
    await acceptPlainTextKeys(window);
    await setWindowSize(app, window, 1440, 900);
    await assertNoBuiltInChatModel(window);
    const connect = (folderIds: string[]) =>
      window.evaluate(async (ids) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.setAgentsEnabled(true);
        const { pairing } = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: ids,
          propose: true,
        });
        return pairing.id;
      }, folderIds);
    const coast = await window.evaluate(
      async () =>
        (
          await (
            globalThis as unknown as { incarnamind: CoreBridge }
          ).incarnamind.createLibraryGroup({ name: "Coast", description: "" })
        ).id,
    );
    const chosen = await connect([coast]);
    await goHome(window);
    const ask = window.getByTestId("home-ask");
    // Given one Folder, the AI can't read a Note Home would start in none: said, with Settings.
    await expect(ask.getByTestId("home-ask-cant-read")).toContainText(
      translate("en", "home.ask.cantRead.one", { agent: "Claude Code" }),
    );
    await expect(ask.getByTestId("home-ask-settings")).toBeVisible();
    await expect(ask.getByTestId("home-ask-input")).toHaveCount(0);

    await window.evaluate(
      (id) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.disconnectAgent(id),
      chosen,
    );
    await connect([ALL_SHARED_ID]);
    const input = ask.getByTestId("home-ask-input");
    await expect(input).toBeVisible();
    await expect(ask.getByTestId("home-ask-cant-read")).toHaveCount(0);
    const notes = () =>
      window.evaluate(
        async () =>
          (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMinds())
            .length,
      );
    const before = await notes();
    await controlReads(app, "core:askInNote", { failNext: 1 });
    await pointAt(window, input);
    await window.mouse.down();
    await window.mouse.up();
    await window.keyboard.type("Summarize the ferry interviews");
    await window.keyboard.press("Enter");
    await expect(window.getByTestId("error-notice")).toBeVisible();
    await expect(input).toHaveValue("Summarize the ferry interviews");
    await expect.poll(notes).toBe(before);
    // The User never made that Note: nothing of it waits in Recently deleted either.
    await expect
      .poll(() =>
        window.evaluate(async () =>
          (
            await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDeleted()
          ).map((each) => each.kind),
        ),
      )
      .toEqual([]);
    await expect(window.getByTestId("home")).toBeVisible();
  } finally {
    await app.close();
    await removeDataFolder(bin);
  }
});

// protects=switching on a hosted command-line AI later from Settings › AI immediately enables Home's input and clears Note readiness/no-AI notices while leaving Settings › Meetings on its outside-only read; fails_when=Home or Note readers stay behind external-only useAgentsToAskRead (#4239)
test("connecting a hosted AI later from Settings › AI enables Home's input and clears Note notices immediately (#4239)", async () => {
  const home = await realpath(await createDataFolder());
  const bin = await realpath(await createDataFolder());
  await writeFile(join(home, ".claude.json"), "{}\n");
  await installProgram(programAt(bin, "claude"), join(__dirname, "fixtures", "fakeClaudeCode.mjs"));
  const { app, window } = await launchApp(dataDir, {
    home,
    agentApps: [bin],
    ownAi: programAt(bin, "claude"),
    extraEnv: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
    },
  });
  try {
    await dismissChatSetup(window);
    await acceptPlainTextKeys(window);
    await setWindowSize(app, window, 1440, 900);
    await goHome(window);
    const ask = window.getByTestId("home-ask");
    await expect(ask.getByTestId("home-ask-connect")).toBeVisible();
    await expect(ask.getByTestId("home-ask-input")).toHaveCount(0);

    // Switch on hosted Claude Code in Settings › AI (no outside AI connected).
    const aiPage = await openSettings(window, "ai");
    const claudeRow = aiPage.locator('[data-testid="agent-program"][data-client="claude-code"]');
    await expect(claudeRow).toBeVisible();
    await expect(claudeRow).toHaveAttribute("data-ticked", "false");
    await claudeRow.getByRole("switch").click();
    await expect(claudeRow).toHaveAttribute("data-ticked", "true", { timeout: 10_000 });

    // Settings › Meetings stays on the outside-only read: a ticked-only AI is not offered there.
    const meetingsAfter = await showSettingsPage(window, "meetings");
    await expect(meetingsAfter.getByTestId("meeting-summary-connect-ai")).toBeVisible();
    await expect(meetingsAfter.getByTestId("call-help-agent-no-ai")).toBeVisible();

    // Closing Settings immediately enables Home's input and clears stale Note no-AI notices.
    await closeSettings(window);
    await expect(ask.getByTestId("home-ask-input")).toBeVisible({ timeout: 10_000 });
    await expect(ask.getByTestId("home-ask-connect")).toHaveCount(0);

    await newMind(window);
    await expect(window.getByTestId("note-ask-input")).toBeVisible({ timeout: 10_000 });
    await expect(window.getByTestId("chat-readiness")).toHaveCount(0);
    await expect(window.getByTestId("note-no-ai")).toHaveCount(0);
  } finally {
    await app.close();
    await removeDataFolder(bin);
    await removeDataFolder(home);
  }
});

// protects=Home Folder cards show sub-Folders with their path ("Thesis › Chapter 2") and parent cards count what is in their sub-Folders (#1930); fails_when=a sub-Folder shows only its own name or a parent card ignores items in its sub-Folders
test("sub-Folder cards on Home show their path and parent cards count their sub-Folders", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await acceptPlainTextKeys(window);
    await setWindowSize(app, window, 1280, 900);
    const doc = join(sources, "Chapter2.md");
    await writeFile(doc, "# Chapter 2\n\nSpring tides happen at new moon.\n");
    await window.evaluate(async (path) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const thesis = await core.createLibraryGroup({ name: "Thesis", description: "" });
      const chapter = await core.createLibraryGroup({
        name: "Chapter 2",
        description: "",
        parentId: thesis.id,
      });
      await core.createMind({ title: "Outline", folderId: thesis.id });
      await core.createMind({ title: "Draft", folderId: chapter.id });
      const { documents } = await core.addDocuments([path]);
      if (documents[0]) await core.assignDocumentGroup(documents[0].id, chapter.id);
    }, doc);
    await goHome(window);
    const parent = window
      .getByTestId("home-folder-card")
      .filter({ has: window.getByTestId("home-folder-open").filter({ hasText: /^Thesis$/ }) });
    const child = window.getByTestId("home-folder-card").filter({ hasText: "Thesis › Chapter 2" });
    await expect(parent).toBeVisible();
    await expect(child).toBeVisible();
    await expect(parent.getByTestId("home-folder-counts")).toHaveText("2 notes · 1 Document");
    await expect(child.getByTestId("home-folder-counts")).toHaveText("1 note · 1 Document");
  } finally {
    await app.close();
  }
});
