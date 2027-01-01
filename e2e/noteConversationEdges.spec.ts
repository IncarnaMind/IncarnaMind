/**
 * Rough edges around a Note's conversation (#3815):
 * - With the same Note shown in two groups, Export… from one group's ⋯ opens that group's Export
 *   menu, never the other's (both wide and narrow strips).
 * - Menus and submenus with a checked item opened by pointer while an input holds the keyboard
 *   draw no focus ring on their checked item — initially or while hovered — while keyboard
 *   navigation restores it.
 * - An export's message stands over the conversation opened upward, its actions in reach (#5175).
 */
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  askInNote,
  closeSettings,
  createDataFolder,
  dismissChatSetup,
  exportFromMenu,
  frontMind,
  interceptSaveDialog,
  launchApp,
  nameMind,
  newMind,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  showCountWhileWriting,
  splitFromPageMenu,
} from "./app";
import { assertNoBuiltInChatModel, connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

async function expectNoPointerFocusRing(
  window: Page,
  menu: Locator,
  { checkArrow = true }: { checkArrow?: boolean } = {},
) {
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute("data-pointer-open", "");
  const checked = menu.locator('[aria-checked="true"]').first();
  await expect(checked).toBeVisible();
  // No focus ring immediately after opening by pointer while an input held keyboard focus.
  expect(await checked.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");
  // Still no focus ring when hovering directly over the focused checked item.
  await checked.hover();
  expect(await checked.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");
  if (checkArrow) {
    // Keyboard navigation clears data-pointer-open so the focus ring comes back for keyboard users.
    await window.keyboard.press("ArrowDown");
    await expect(menu).not.toHaveAttribute("data-pointer-open", /.*/);
  }
}

test("two groups showing the same Note: Export… from one group's ⋯ opens that group's Export menu, never the other's (#3815)", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setWindowSize(app, window, 1440, 900);
    await newMind(window);
    await nameMind(window, "Shared harbour note");
    await window.keyboard.type("The ferry runs daily at dawn.");
    const groups = window.getByTestId("tab-group");
    await expect(groups).toHaveCount(1);

    // Split the Note so both Group 1 and Group 2 show the exact same Note.
    await splitFromPageMenu(window, groups.nth(0));
    await expect(groups).toHaveCount(2);
    const left = groups.nth(0);
    const right = groups.nth(1);
    await expect(left.getByTestId("page-menu")).toBeVisible();
    await expect(right.getByTestId("page-menu")).toBeVisible();

    const exportFromMore = async (target: Locator, other: Locator) => {
      await pointAndClick(window, target.getByTestId("page-menu"));
      const actions = target.getByTestId("page-actions");
      await expect(actions).toBeVisible();
      await pointAndClick(window, actions.getByTestId("mind.exportMenu"));
      await expect(target.getByTestId("export-menu")).toBeVisible();
      await expect(other.getByTestId("export-menu")).toBeHidden();
      await window.keyboard.press("Escape");
      await expect(target.getByTestId("export-menu")).toBeHidden();
    };

    // Wide strip: Group 2's ⋯ → Export… opens Group 2's Export menu, never Group 1's; and vice versa.
    await exportFromMore(right, left);
    await exportFromMore(left, right);

    // Narrow strip in Group 2 where Export is tucked inside ⋯ while both groups stay visible:
    // Group 2's ⋯ → Export… still opens Group 2's menu, never Group 1's.
    await setWindowSize(app, window, 1200, 900);
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.changeLayout("main", { type: "resize", widths: [0.76, 0.24] });
    });
    await expect(groups).toHaveCount(2);
    await expect(right.getByTestId("tab-strip")).toHaveAttribute("data-tight", "");
    await expect(right.getByTestId("export-mind")).toBeHidden();
    await expect(left.getByTestId("export-mind")).toBeVisible();
    await exportFromMore(right, left);
  } finally {
    await app.close();
  }
});

test("pointer-opened menus and submenus with checked items draw no focus ring while an input has keyboard focus (#3815)", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setWindowSize(app, window, 1440, 900);
    await newMind(window);
    await nameMind(window, "Focus ring check");
    await window.keyboard.type("The harbour wall was rebuilt in 1924.");

    const group = window.locator('[data-testid="tab-group"][data-focused]');

    // Type in the Note so keyboard focus-visible state is active before opening menus by pointer.
    const focusEditor = async () => {
      await pointAndClick(window, frontMind(window).locator(".ProseMirror"));
      await window.keyboard.type(" ");
      await window.keyboard.press("Backspace");
    };

    // Word count menu (usePopoverMenu, focus: checked); shown once enabled from ⌘K.
    await showCountWhileWriting(window);
    await expect(group.getByTestId("mind-count-button")).toBeVisible();
    await focusEditor();
    await pointAndClick(window, group.getByTestId("mind-count-button"));
    await expectNoPointerFocusRing(window, group.getByTestId("mind-count-menu"));
    await window.keyboard.press("Escape");

    // Page ⋯ → Style submenu (useSubmenu with checked item).
    await focusEditor();
    await pointAndClick(window, group.getByTestId("page-menu"));
    const styleTrigger = group.getByTestId("page-style");
    await expect(styleTrigger).toBeVisible();
    await styleTrigger.hover();
    await expectNoPointerFocusRing(window, group.getByTestId("page-style-menu"), {
      checkArrow: false,
    });
    await window.keyboard.press("Escape");
    await window.keyboard.press("Escape");

    // Settings PopUpButton (Language picker — usePopoverMenu, focus: checked).
    const settings = await openSettings(window, "general");
    await window.keyboard.press("Tab");
    const langTrigger = settings.getByTestId("language-choice");
    await expect(langTrigger).toBeVisible();
    await pointAndClick(window, langTrigger);
    await expectNoPointerFocusRing(window, settings.getByTestId("language-choice-menu"));
    await window.keyboard.press("Escape");
    await closeSettings(window);

    // Show all tabs menu (overflow tabs so the button appears, then open by pointer).
    await setWindowSize(app, window, 900, 760);
    for (let i = 0; i < 6; i++) {
      await pointAndClick(window, group.getByTestId("new-tab"));
    }
    await expect(group.getByTestId("show-all-tabs")).toBeVisible();
    await focusEditor();
    await pointAndClick(window, group.getByTestId("show-all-tabs"));
    await expectNoPointerFocusRing(window, group.getByTestId("show-all-tabs-menu"));
    await window.keyboard.press("Escape");
  } finally {
    await app.close();
  }
});

test("an export's message stands over the conversation opened upward, its actions in reach (#5175)", async () => {
  const { app, window } = await launchWithOwnAi(dataDir);
  try {
    await setWindowSize(app, window, 1280, 800);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await newMind(window);
    await nameMind(window, "Harbour brief");
    await window.keyboard.type("The ferry runs daily at dawn.");
    const { box } = await askInNote(window, "When does the ferry run?");
    await expect(box.getByTestId("note-ask-stop")).toHaveCount(0, { timeout: 30_000 });
    await interceptSaveDialog(app, join(dataDir, "Harbour brief.docx"));
    await exportFromMenu(window, "docx");
    const said = window.getByTestId("export-result");
    await expect(said).toHaveAttribute("data-state", "saved", { timeout: 30_000 });
    await pointAndClick(window, box.getByTestId("note-ask-handle-toggle"));
    await expect(box).toHaveAttribute("data-upward-open", /.*/);
    await expect(said.locator("button:visible")).not.toHaveCount(0);
    const covered = () =>
      said.locator("button:visible").evaluateAll((buttons) =>
        buttons
          .filter((button) => {
            const { x, y, width, height } = button.getBoundingClientRect();
            return !button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
          })
          .map((button) => button.textContent),
      );
    expect(await covered()).toEqual([]);
  } finally {
    await app.close();
  }
});
