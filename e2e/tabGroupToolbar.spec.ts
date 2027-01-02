import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  createDataFolder,
  launchApp,
  nameMind,
  newMind,
  paletteOffers,
  removeDataFolder,
  setGroupBeside,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * A pane shows one ⋯ (#2868): a Note's own controls and its ⋯ stand in its tab strip, the ⋯ holding
 * the group's items too, so its strip has no other (#3765), while a viewer pane keeps its strip's.
 * Export and split are the Note's alone, and "Export"'s label shows or hides by its group's own
 * width.
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

interface Strip {
  /** The strip's controls, left to right, by name. */
  controls: string[];
  width: number;
  /** Whether Export shows its word, not only its icon (always false: icon-only, #4189). */
  label: boolean;
}

const strips = (window: Page): Promise<Strip[]> =>
  window.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-testid="tab-group"]')].map((group) => {
      const strip = group.querySelector<HTMLElement>('[data-testid="tab-strip"]');
      const named = [
        ...(strip?.querySelectorAll<HTMLElement>(
          '[data-testid="new-tab"], [data-testid="note-controls"], [data-testid="version-chip"], [data-testid="export-mind"], [data-testid="page-menu"], [data-testid="group-menu"]',
        ) ?? []),
      ];
      const export_ = strip?.querySelector<HTMLElement>('[data-testid="export-mind"] > span');
      return {
        controls: named.map((each) => each.dataset.testid ?? ""),
        width: Math.round(group.getBoundingClientRect().width),
        label: export_?.checkVisibility() ?? false,
      };
    }),
  );

const resize = (window: Page, first: number) =>
  window.evaluate(async (share) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.changeLayout("main", { type: "resize", widths: [share, 1 - share] });
  }, first);

for (const language of ["en", "zh-CN"] as const) {
  test(`a Note beside the Library has the same controls in both strips, and Export's label follows each group's own width, in ${language}`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1600, 900);
      await setLanguage(window, language);
      await newMind(window);
      await nameMind(window, "Tides");
      await setGroupBeside(window, true);

      // The Note's strip: Check (note-controls), Version chip, worded Export, and ⋯.
      // The Library's: its own ⋯, no Export and no split.
      await expect(window.getByTestId("version-chip").first()).toBeVisible();
      let [left, right] = await strips(window);
      expect(left?.controls).toEqual([
        "new-tab",
        "note-controls",
        "version-chip",
        "export-mind",
        "page-menu",
      ]);
      expect(left?.label).toBe(true);
      expect(right?.controls).toEqual(["new-tab", "group-menu"]);
      await expect(window.getByTestId("export-mind").first()).toHaveAttribute(
        "title",
        language === "en" ? "Export" : "导出",
      );
      await expect(window.getByTestId("export-mind").first()).toHaveText(
        language === "en" ? "Export" : "导出",
      );

      // Narrow groups hide Export and Version chip under data-tight.
      await resize(window, 0.25);
      const narrow = window.getByTestId("tab-strip").first();
      await expect(narrow).toHaveAttribute("data-tight", "");
      await expect(narrow.getByTestId("export-mind")).toBeHidden();
      await expect(narrow.getByTestId("version-chip")).toBeHidden();
      [left, right] = await strips(window);
      expect(left?.width ?? 999).toBeLessThan(420);
      expect(left?.label).toBe(false);

      await resize(window, 0.75);
      await expect(narrow).not.toHaveAttribute("data-tight");
      await expect(narrow).not.toHaveAttribute("data-export-icon");
      await expect
        .poll(async () => {
          [left, right] = await strips(window);
          return left?.width ?? 0;
        })
        .toBeGreaterThan(600);
      expect(left?.label).toBe(true);
      expect(left?.controls).toEqual([
        "new-tab",
        "note-controls",
        "version-chip",
        "export-mind",
        "page-menu",
      ]);
      expect(right?.controls).toEqual(["new-tab", "group-menu"]);
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a Note beside the Library shows one ⋯ per pane and one Export at 900 and 1,440 px, in ${language}`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await newMind(window);
      await nameMind(window, "Tides");
      await setGroupBeside(window, true);
      await setLanguage(window, language);
      for (const width of [900, 1440]) {
        await setWindowSize(app, window, width, 900);
        // The Note's pane: its ⋯ and its Export, in its strip. The Library's: its strip's ⋯, and
        // neither Export nor split.
        await expect(window.getByTestId("tab-strip").getByTestId("page-menu")).toHaveCount(1);
        await expect(window.getByTestId("export-mind")).toHaveCount(1);
        await expect(window.getByTestId("split-group")).toHaveCount(0);
        // At 900 the strips merge into one, which shows the Note: its ⋯ is the strip's one.
        await expect(window.getByTestId("group-menu")).toHaveCount(width === 900 ? 0 : 1);
        // Each pane keeps its tab's Close.
        await expect(window.getByTestId("tab-close")).toHaveCount(2);
      }
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a Note has no row of its own: its controls stand in its tab strip on one line with Export, its one ⋯ holds its counts first and Delete last, the group's items in ⌘K, and with five tabs the tabs fold before any control goes, at 1,440 and 900 px, in ${language}`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setLanguage(window, language);
      await newMind(window);
      await nameMind(window, "Tides");
      const strip = window.getByTestId("tab-strip").first();
      const middles = () =>
        strip.evaluate((element) =>
          [
            ...element.querySelectorAll<HTMLElement>(
              '[data-testid="note-controls"] > *, [data-testid="export-mind"], [data-testid="page-menu"]',
            ),
          ]
            .filter((each) => each.checkVisibility())
            .map((each) => {
              const box = each.getBoundingClientRect();
              return box.top + box.height / 2;
            }),
        );
      for (const width of [1440, 900]) {
        await setWindowSize(app, window, width, 900);
        const lines = await middles();
        expect(lines.length).toBeGreaterThanOrEqual(2);
        expect(Math.max(...lines) - Math.min(...lines)).toBeLessThanOrEqual(1);
        await expect(window.getByTestId("page-menu")).toHaveCount(1);
        await expect(window.getByTestId("group-menu")).toHaveCount(0);
        await strip.getByTestId("page-menu").click();
        const menu = window.getByTestId("page-actions");
        await expect(menu.locator(":scope > *").first()).toHaveAttribute(
          "data-testid",
          "page-counts",
        );
        // About ten rows (#3766): the group's items are in ⌘K and the tab's own menu.
        await expect(menu.getByTestId("tab-menu-split")).toHaveCount(0);
        await expect(menu.locator('[role="menuitem"]').last()).toHaveAttribute(
          "data-testid",
          "mind.delete",
        );
        await window.keyboard.press("Escape");
        expect(
          await paletteOffers(
            window,
            "tab.split",
            language === "en" ? "Split to the right" : "向右拆分",
          ),
        ).toBe(1);
      }

      for (const name of ["Ramps", "Fares", "Crews", "Docks"]) {
        await newMind(window);
        await nameMind(window, name);
      }
      for (const width of [1440, 900]) {
        await setWindowSize(app, window, width, 900);
        await expect(strip.getByTestId("page-menu")).toBeVisible();
        // Nothing overlaps: the tabs end before the Note's controls start, all of them whole.
        const clear = await strip.evaluate((element) => {
          const list = element.querySelector('[data-testid="tab-list"]')?.getBoundingClientRect();
          const controls = element.querySelector('[data-testid="note-controls"]');
          const more = element.querySelector('[data-testid="page-menu"]')?.getBoundingClientRect();
          const start = controls?.checkVisibility()
            ? controls.getBoundingClientRect().left
            : more?.left;
          const right = element.getBoundingClientRect().right;
          return list && more && start !== undefined
            ? list.right <= start + 0.5 && more.right <= right + 0.5
            : false;
        });
        expect(clear).toBe(true);
      }
    } finally {
      await app.close();
    }
  });
}
