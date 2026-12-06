import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { documentsInAll, openAll } from "./all";
import {
  addDocuments,
  clickEditItem,
  useLocalChatModel as connectLocalChatModel,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  openManageTags,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  showSettingsPage,
} from "./app";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

type Route = "menu" | "keyboard";

// Playwright's key dispatch can bypass the macOS menu that takes ⌘A (#1351).
const chooseSelectAll = (app: ElectronApplication, window: Page, route: Route) =>
  route === "menu"
    ? clickEditItem(app, "edit.selectAll")
    : window.keyboard.press("ControlOrMeta+a");

async function selectAllIn(app: ElectronApplication, window: Page, route: Route, field: Locator) {
  const value = await field.inputValue();
  await chooseSelectAll(app, window, route);
  await expect
    .poll(() =>
      field.evaluate((element) => {
        if (!(element instanceof HTMLInputElement)) throw new Error("Not an input.");
        return element.selectionStart === null
          ? document.getSelection()?.toString()
          : element.value.slice(element.selectionStart, element.selectionEnd ?? 0);
      }),
    )
    .toBe(value);
}

for (const language of ["en", "zh-CN"] as const) {
  for (const route of ["menu", "keyboard"] as const) {
    test(`${route} Select All replaces text in the palette, Tags and monthly cap (${language})`, async () => {
      const { app, window } = await launchApp(dataDir);
      try {
        await setWindowSize(app, window, language === "en" ? 1280 : 900, 660);
        await dismissChatSetup(window);
        // A model set up, so the monthly cap is listed (#3645).
        await connectLocalChatModel(window);
        await setLanguage(window, language);
        const core = await coreOf(window);
        const selectAll = (field: Locator) => selectAllIn(app, window, route, field);
        const shot = async (name: string) => {
          const folder = process.env.INCARNAMIND_SCREENSHOTS;
          if (route === "menu" && folder) {
            await motionSettled(window);
            await window.screenshot({ path: join(folder, `${name}-${language}.png`) });
          }
        };

        await window.keyboard.press("ControlOrMeta+k");
        const palette = window.getByTestId("palette-search");
        await expect(palette).toBeFocused();
        await window.keyboard.type("abc def");
        await selectAll(palette);
        await window.keyboard.type("Z");
        await expect(palette).toHaveValue("Z");
        await selectAll(palette);
        await window.keyboard.type("财务 review 🧾");
        await selectAll(palette);
        await window.keyboard.type("财务");
        await expect(palette).toHaveValue("财务");
        await shot("palette-after");

        const minds = await core.evaluate(async (bridge) => (await bridge.listMinds()).length);
        await window.keyboard.press("ControlOrMeta+t");
        await expect(palette).toBeFocused();
        expect(await core.evaluate(async (bridge) => (await bridge.listMinds()).length)).toBe(
          minds,
        );
        await window.keyboard.press("Escape");

        await openManageTags(window, language);
        const tags = window.getByTestId("tags-dialog");
        const search = tags.getByTestId("tag-search");
        await pointAndClick(window, search);
        await window.keyboard.type("caiwu");
        await selectAll(search);
        await window.keyboard.type("cw");
        await expect(search).toHaveValue("cw");
        await selectAll(search);
        await window.keyboard.press("Backspace");
        await expect(search).toHaveValue("");
        await pointAndClick(
          window,
          tags.getByRole("button", { name: translate(language, "tags.dialog.done"), exact: true }),
        );
        await expect(tags).toBeHidden();

        await window.keyboard.press("ControlOrMeta+,");
        const settings = await showSettingsPage(window, "ai");
        const toggle = settings.getByTestId("spending-cap-switch");
        await pointAndClick(window, toggle);
        const amount = settings.getByTestId("spending-cap-amount");
        await amount.fill("150");
        await window.keyboard.press("Enter");
        await expect
          .poll(() => core.evaluate(async (bridge) => (await bridge.getSettings()).user.monthlyCap))
          .toMatchObject({ amount: 150 });
        await pointAndClick(window, amount);
        await window.keyboard.press("End");
        await selectAll(amount);
        await window.keyboard.type("7");
        await window.keyboard.press("Tab");
        await expect(amount).toHaveValue("7");
        await expect
          .poll(() => core.evaluate(async (bridge) => (await bridge.getSettings()).user.monthlyCap))
          .toMatchObject({ amount: 7 });
        await shot("cap-after");
      } finally {
        await app.close();
      }
    });
  }
}

for (const route of ["menu", "keyboard"] as const) {
  test(`${route} Select All in All selects every item and no page text (#1350)`, async () => {
    const sources = await createDataFolder();
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1280, 660);
      await dismissChatSetup(window);
      await setLanguage(window, "en");
      const paths = ["Tides", "Currents", "Waves"].map((name) => join(sources, `${name}.txt`));
      for (const path of paths) await writeFile(path, "The sea.\n");
      await addDocuments(window, paths);
      await openAll(window);
      const rows = documentsInAll(window);
      const bar = window.getByTestId("all-selection");
      await expect(rows).toHaveCount(3);
      const everyRowSelected = async () => {
        for (const row of await rows.all()) {
          await expect(row).toHaveAttribute("aria-selected", "true");
        }
      };
      const textSelected = () => window.evaluate(() => globalThis.getSelection()?.toString() ?? "");

      // One item is chosen by ⌘-click, and its name holds the focus.
      await rows
        .first()
        .getByTestId("all-open")
        .click({ modifiers: ["ControlOrMeta"] });
      await chooseSelectAll(app, window, route);
      await expect(bar).toContainText("3 selected");
      await everyRowSelected();
      expect(await textSelected()).toBe("");

      // The bar's own Move holds the focus, as Tab reaches it: ⌘A is still the items'.
      await bar.getByTestId("all-selection-move").focus();
      await chooseSelectAll(app, window, route);
      await expect(bar).toContainText("3 selected");
      await everyRowSelected();
      expect(await textSelected()).toBe("");
    } finally {
      await app.close();
      await removeDataFolder(sources);
    }
  });

  test(`${route} Select All in an item's name field selects its text, and on an item every item (#1518)`, async () => {
    const sources = await createDataFolder();
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1280, 660);
      await dismissChatSetup(window);
      const paths = ["Tides", "Currents", "Waves"].map((name) => join(sources, `${name}.txt`));
      for (const path of paths) await writeFile(path, "The sea.\n");
      await addDocuments(window, paths);
      await openAll(window);
      const rows = documentsInAll(window);
      const selected = window.getByTestId("all-selection");

      // The field sits in the list, where ⌘A otherwise selects items.
      await rows.first().getByTestId("all-open").focus();
      await window.keyboard.press("F2");
      const field = window.getByTestId("all-rename");
      await expect(field).toBeFocused();
      await window.keyboard.press("End");
      await window.keyboard.type(" 文件");
      await selectAllIn(app, window, route, field);
      await expect(selected).toHaveCount(0);
      await window.keyboard.type("采购 caigou");
      await expect(field).toHaveValue("采购 caigou");
      await window.keyboard.press("Enter");
      await expect(rows.filter({ hasText: "采购 caigou" })).toHaveCount(1);

      await rows.first().getByTestId("all-open").focus();
      await chooseSelectAll(app, window, route);
      await expect(selected).toContainText("3 selected");
    } finally {
      await app.close();
      await removeDataFolder(sources);
    }
  });
}
