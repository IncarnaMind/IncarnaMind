import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  createDataFolder,
  dismissChatSetup,
  enterContent,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  openPageMenu,
  pointAndClick,
  pointAt,
  removeDataFolder,
  savedLine,
  setLanguage,
  setWindowSize,
  useOutputLocation,
  WINDOW_SIZE,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/*
 * A submenu stays open while the pointer slides toward it, across the rows
 * beside its item (#1237), as in the menus of macOS and Windows. Every move
 * here is a slid one, as a person's hand makes it.
 */

let dataDir: string;
let output: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  output = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(output);
});

/** From now on, the ids of the menu rows the pointer comes onto. */
const watchRows = (window: Page) =>
  window.evaluate(() => {
    const rows: string[] = [];
    (globalThis as { rowsEntered?: string[] }).rowsEntered = rows;
    document.addEventListener("pointerover", (event) => {
      const row =
        event.target instanceof Element ? event.target.closest('[role^="menuitem"]') : null;
      const id = row?.getAttribute("data-testid");
      if (id && rows.at(-1) !== id) rows.push(id);
    });
  });
const rowsEntered = (window: Page) =>
  window.evaluate(() => (globalThis as { rowsEntered?: string[] }).rowsEntered ?? []);

test("Export › More formats stays open while the pointer slides across the rows under it to its last format; resting on a row it crossed lets that row take over", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, WINDOW_SIZE.width, WINDOW_SIZE.height);
  await newMind(window);
  await nameMind(window, "Tides");
  await window.getByTestId("mind-editor").click();
  await window.keyboard.type("Spring tides come twice a month.");
  await useOutputLocation(window, output);
  const menu = window.getByTestId("export-menu");
  const more = window.getByTestId("export-more-menu");

  await pointAndClick(window, window.getByTestId("export-mind"));
  await expect(menu).toBeVisible();
  await motionSettled(window);
  await pointAt(window, menu.getByTestId("export-more"));
  await expect(more).toBeVisible();
  await motionSettled(window);

  // Start on the far side of More formats from its submenu so the diagonal slide crosses the rows
  // under it (Citation style / Export options…) onto Markdown, whichever side the submenu opened on.
  const [moreRow, moreMenu] = await Promise.all([
    menu.getByTestId("export-more").boundingBox(),
    more.boundingBox(),
  ]);
  if (!moreRow || !moreMenu) throw new Error("The menu isn't laid out.");
  const startX = moreMenu.x < moreRow.x ? moreRow.x + moreRow.width - 10 : moreRow.x + 10;
  await window.mouse.move(startX, moreRow.y + moreRow.height / 2, { steps: 4 });
  await watchRows(window);
  await pointAndClick(window, more.getByTestId("export-as-markdown"));
  expect(await rowsEntered(window)).toEqual(
    expect.arrayContaining([expect.stringMatching(/^export-(citation-style-menu|options)$/)]),
  );
  await expect(window.getByTestId("export-result").getByTestId("export-done")).toContainText(
    savedLine("Tides.md", output),
  );

  // A window held up part of the way hears no moves then: that is no rest on the row under it.
  await pointAndClick(window, window.getByTestId("export-mind"));
  await motionSettled(window);
  await pointAt(window, menu.getByTestId("export-more"));
  await expect(more).toBeVisible();
  await motionSettled(window);
  const [crossed, wanted] = await Promise.all([
    menu.getByTestId("export-citation-style-menu").boundingBox(),
    more.getByTestId("export-check-record").boundingBox(),
  ]);
  if (!crossed || !wanted) throw new Error("The menu isn't laid out.");
  const reached = { x: wanted.x + wanted.width / 2, y: wanted.y + wanted.height / 2 };
  await window.mouse.move(crossed.x + 20, crossed.y + 4);
  await window.evaluate(() => {
    const until = performance.now() + 450;
    while (performance.now() < until);
  });
  await window.mouse.move(reached.x, reached.y, { steps: 4 });
  await expect(more).toBeVisible();
  await window.keyboard.press("Escape");
  await window.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // Stopping on a row it crossed, it takes over: More formats closes.
  await pointAndClick(window, window.getByTestId("export-mind"));
  await expect(menu).toBeVisible();
  await motionSettled(window);
  await pointAt(window, menu.getByTestId("export-more"));
  await expect(more).toBeVisible();
  await motionSettled(window);
  const options = await menu.getByTestId("export-citation-style-menu").boundingBox();
  if (!options) throw new Error("The menu isn't laid out.");
  await window.mouse.move(options.x + options.width / 2, options.y + options.height / 2, {
    steps: 8,
  });
  await expect(more).toBeHidden();
  await expect(menu).toBeVisible();
  await app.close();
});

test("Style › in the page's ⋯ stays open while the pointer slides down to a lower choice, and the choice is made", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, 1440, 900);
  await newMind(window);
  await enterContent(window);
  await window.keyboard.type("Spring tides come at new moon");
  const paragraph = window.getByTestId("mind-editor").locator("p").first();
  const familyOf = () => paragraph.evaluate((element) => getComputedStyle(element).fontFamily);

  const menu = await openPageMenu(window);
  await pointAt(window, menu.getByTestId("page-style"));
  const choices = window.getByTestId("page-style-menu");
  await expect(choices).toBeVisible();
  await motionSettled(window);
  await pointAndClick(window, choices.getByTestId("mind-style-font-mono"));
  await expect.poll(familyOf).toMatch(/JetBrains Mono/);
  await expect(choices).toBeVisible();
  await app.close();
});

/** Slides the pointer from `from` to `to` either quickly or like a slow hand (>300ms total). */
async function slideHand(
  window: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  speed: "quick" | "slow",
  midway?: () => Promise<void>,
): Promise<void> {
  await window.mouse.move(from.x, from.y, { steps: 2 });
  const steps = speed === "slow" ? 18 : 4;
  const pauseMs = speed === "slow" ? 24 : 0;
  const midwayAt = Math.floor(steps / 2);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await window.mouse.move(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t);
    if (midway && i === midwayAt) await midway();
    if (pauseMs > 0) await window.waitForTimeout(pauseMs);
  }
}

/** Verifies sliding from `trigger` to the first, middle and last items of `submenu` in both speeds. */
async function checkSubmenuTravel(
  window: Page,
  trigger: Locator,
  submenu: Locator,
  side: "right" | "left",
  otherSubmenu?: Locator,
): Promise<void> {
  await pointAt(window, trigger);
  await expect(submenu).toBeVisible();
  const [rowBox, subBox] = await Promise.all([trigger.boundingBox(), submenu.boundingBox()]);
  if (!rowBox || !subBox) throw new Error("Submenu not laid out.");
  if (side === "right") expect(subBox.x).toBeGreaterThan(rowBox.x);
  else expect(subBox.x + subBox.width).toBeLessThanOrEqual(rowBox.x + 1);

  const items = submenu.locator('[role^="menuitem"]');
  const count = await items.count();
  expect(count).toBeGreaterThanOrEqual(3);
  const picks = [0, Math.floor(count / 2), count - 1];
  // Start on the far side of the trigger from the submenu so diagonal travel crosses parent rows.
  const start = {
    x: side === "right" ? rowBox.x + 10 : rowBox.x + rowBox.width - 10,
    y: rowBox.y + rowBox.height / 2,
  };

  for (const speed of ["quick", "slow"] as const) {
    for (const index of picks) {
      // Return directly onto the trigger row (no sibling rows crossed on the reset) before each slide.
      await window.mouse.move(start.x, start.y);
      await expect(submenu).toBeVisible();
      const targetBox = await items.nth(index).boundingBox();
      if (!targetBox) throw new Error(`Submenu item ${index} not visible.`);
      const end = { x: targetBox.x + targetBox.width / 2, y: targetBox.y + targetBox.height / 2 };
      await slideHand(window, start, end, speed);
      await expect(submenu).toBeVisible();
      if (otherSubmenu) await expect(otherSubmenu).toBeHidden();
    }
  }
}

for (const language of ["en", "zh-CN"] as const) {
  // protects=a submenu stays open while a hand moves quickly or slowly to its first, middle, or last item on both right- and left-opening edges, crossing sibling submenu triggers and parent rows that arrive mid-move, in English and Chinese; fails_when=the submenu closes under a moving pointer or a crossed sibling submenu steals it
  test(`submenus hold under quick and slow pointer travel, right and left edges, and arriving parent rows (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setWindowSize(app, window, 1440, 900);
      await setLanguage(window, language);
      await newMind(window);

      // 1. Opening to the right (sidebar + menu -> More ›).
      await pointAndClick(window, window.getByTestId("plus-menu"));
      const plusMenu = window.getByTestId("plus-menu-items");
      await expect(plusMenu).toBeVisible();
      await checkSubmenuTravel(
        window,
        plusMenu.getByTestId("plus-more"),
        window.getByTestId("plus-more-menu"),
        "right",
      );
      await window.keyboard.press("Escape");
      await window.keyboard.press("Escape");
      await expect(plusMenu).toBeHidden();

      // 2. Opening to the left (window right edge: Page ⋯ -> More › and Style ›, crossing each other).
      const pageMenu = await openPageMenu(window);
      const moreSub = window.getByTestId("page-more-menu");
      const styleSub = window.getByTestId("page-style-menu");
      await checkSubmenuTravel(
        window,
        pageMenu.getByTestId("page-more"),
        moreSub,
        "left",
        styleSub,
      );
      await checkSubmenuTravel(
        window,
        pageMenu.getByTestId("page-style"),
        styleSub,
        "left",
        moreSub,
      );

      // 3. A new row arrives in the parent menu during the pointer move to More ›'s last item.
      const moreRow = pageMenu.getByTestId("page-more");
      await pointAt(window, moreRow);
      await expect(moreSub).toBeVisible();
      const [rowBox, lastBox] = await Promise.all([
        moreRow.boundingBox(),
        moreSub.locator('[role^="menuitem"]').last().boundingBox(),
      ]);
      if (!rowBox || !lastBox) throw new Error("Page menu not laid out.");
      const start = { x: rowBox.x + rowBox.width - 10, y: rowBox.y + rowBox.height / 2 };
      const end = { x: lastBox.x + lastBox.width / 2, y: lastBox.y + lastBox.height / 2 };
      await slideHand(window, start, end, "slow", async () => {
        await pageMenu.evaluate((el) => {
          const row = document.createElement("button");
          row.type = "button";
          row.setAttribute("role", "menuitem");
          row.dataset.testid = "arrived-mid-move";
          row.className = "flex min-h-7 w-full items-center gap-2 rounded-md py-1 pr-2 pl-2";
          row.textContent = "Arrived row";
          el.prepend(row);
        });
      });
      await expect(moreSub).toBeVisible();
      await expect(styleSub).toBeHidden();

      await window.keyboard.press("Escape");
      await window.keyboard.press("Escape");
    } finally {
      await app.close();
    }
  });
}
