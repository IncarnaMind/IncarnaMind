import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { openAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  removeDataFolder,
  setWindowSize,
} from "./app";

/*
 * Right-click menus (#4236):
 * - Stay open on release for holds of 0, 80, 250 and 1000 ms across Home Note cards, All rows
 *   and words in the editor.
 * - Stay open after a right-click followed by a drag outside the menu before release, release
 *   pointer capture on pointerup, and let the very next left click reach its own target.
 * - Never place a menu item under the pointer (including when flipped above the pointer in the
 *   lower third of a short window, flipped left 20 px from the right edge, or scrolled in a
 *   520 px high window), so a plain click at the same spot afterwards activates nothing.
 * - A second right-click elsewhere while a menu is open moves/opens the menu at the new spot and
 *   stays open on release.
 */

let dataDir: string;
let app: ElectronApplication | null = null;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
});

test.afterEach(async () => {
  await app?.close();
  app = null;
  await removeDataFolder(dataDir);
});

async function seedNotes(window: Page, names: readonly string[]): Promise<void> {
  await window.evaluate(async (titles) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    for (const title of titles) {
      await core.createMind({ title, headed: true });
    }
  }, names);
}

async function writeTwoParagraphs(window: Page): Promise<void> {
  const heading = window.getByTestId("mind-editor").locator("h1").first();
  await expect(heading).toBeVisible();
  await heading.click();
  await window.keyboard.press("End");
  await window.keyboard.press("Enter");
  await window.keyboard.type("First paragraph with clear words.");
  await window.keyboard.press("Enter");
  await window.keyboard.type("Second paragraph for right-click.");
}

/** Presses and holds the right mouse button for `holdMs` at `(x, y)` before releasing. */
async function rightHold(
  window: Page,
  x: number,
  y: number,
  holdMs: number,
  dragBy?: { dx: number; dy: number },
): Promise<void> {
  await window.mouse.move(x, y);
  await window.mouse.down({ button: "right" });
  if (holdMs > 0) await window.waitForTimeout(holdMs);
  if (dragBy) {
    await window.mouse.move(x + dragBy.dx, y + dragBy.dy, { steps: 6 });
  }
  await window.mouse.up({ button: "right" });
}

/** Checks that `(x, y)` hits the menu container padding, never a menuitem inside it. */
async function expectPaddingNotItemAt(menu: Locator, x: number, y: number) {
  await expect(menu).toBeVisible();
  const hit = await menu.evaluate(
    (el, pt) => {
      const at = document.elementFromPoint(pt.x, pt.y);
      const item = at?.closest('[role^="menuitem"]') ?? null;
      return {
        inMenu: at !== null && el.contains(at),
        hitItem: item?.getAttribute("data-testid") ?? item?.textContent?.trim() ?? null,
        corner: el.getAttribute("data-menu-corner"),
      };
    },
    { x, y },
  );
  expect(hit.inMenu).toBe(true);
  expect(hit.hitItem).toBeNull();
  return hit.corner;
}

async function centerOf(locator: Locator): Promise<{ x: number; y: number }> {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error("Target locator is not visible");
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

/** Windows opens the menu when the button goes up, where the pointer is by then, so a drag has none here. */
const MENU_ON_PRESS = process.platform !== "win32";

test("right-click menu stays open on release for 0, 80, 250 and 1000 ms holds on Note card, All row and editor word, and on right-click drag", async () => {
  const launched = await launchApp(dataDir);
  app = launched.app;
  const { window } = launched;
  await setWindowSize(app, window, 1100, 760);
  await dismissChatSetup(window);
  await seedNotes(window, ["Alpha Note", "Beta Note", "Gamma Note"]);

  // 1. Home Note card (recent row / card)
  await window.getByTestId("sidebar-home").click();
  const card = window
    .locator('[data-testid="home-recent-row"], [data-testid="home-folder-card"]')
    .filter({ hasText: "Alpha Note" })
    .first();
  await expect(card).toBeVisible();
  const cardPt = await centerOf(card);
  const cardMenu = card.getByTestId("mind-actions");

  for (const holdMs of [0, 80, 250, 1000]) {
    await rightHold(window, cardPt.x, cardPt.y, holdMs);
    await expect(cardMenu).toBeVisible();
    await expectPaddingNotItemAt(cardMenu, cardPt.x, cardPt.y);
    await window.keyboard.press("Escape");
    await expect(cardMenu).toBeHidden();
  }

  // Right-click + drag outside before release on Home card: menu must stay open.
  if (MENU_ON_PRESS) {
    await rightHold(window, cardPt.x, cardPt.y, 120, { dx: -80, dy: -40 });
    await expect(cardMenu).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(cardMenu).toBeHidden();
  }

  // 2. Row in All
  await openAll(window);
  const allRow = window.locator('[data-testid="all-page"] [data-item]').filter({
    hasText: "Beta Note",
  });
  await expect(allRow).toBeVisible();
  const rowPt = await centerOf(allRow.getByTestId("all-open"));
  const rowMenu = allRow.getByTestId("mind-actions");

  for (const holdMs of [0, 80, 250, 1000]) {
    await rightHold(window, rowPt.x, rowPt.y, holdMs);
    await expect(rowMenu).toBeVisible();
    await expectPaddingNotItemAt(rowMenu, rowPt.x, rowPt.y);
    await window.keyboard.press("Escape");
    await expect(rowMenu).toBeHidden();
  }

  if (MENU_ON_PRESS) {
    // Right-click + drag outside before release on All row: menu must stay open, pointer capture
    // must be released once the button goes up, and the very next left click must reach its target.
    await window.evaluate(() => {
      (globalThis as { lastRightPointerId?: number | null }).lastRightPointerId = null;
      document.addEventListener(
        "pointerdown",
        (event) => {
          if (event.button === 2) {
            (globalThis as { lastRightPointerId?: number | null }).lastRightPointerId =
              event.pointerId;
          }
        },
        { capture: true, once: true },
      );
    });
    await rightHold(window, rowPt.x, rowPt.y, 120, { dx: -80, dy: 40 });
    await expect(rowMenu).toBeVisible();
    const capturedAfterRelease = await window.evaluate(() => {
      const pointerId = (globalThis as { lastRightPointerId?: number | null }).lastRightPointerId;
      if (pointerId == null) return ["missing-pointer-id"];
      return Array.from(document.querySelectorAll("*"))
        .filter((el) => el.hasPointerCapture(pointerId))
        .map((el) => el.getAttribute("data-testid") ?? el.tagName);
    });
    expect(capturedAfterRelease).toEqual([]);
  }
  const homeButton = window.getByTestId("sidebar-home");
  await homeButton.click();
  await expect(rowMenu).toBeHidden();
  await expect(homeButton).toHaveAttribute("aria-current", "page");

  // 3. Word in the editor
  await openAll(window);
  await allRow.getByTestId("all-open").click();
  await writeTwoParagraphs(window);
  const firstPara = window
    .getByTestId("mind-editor")
    .locator("p")
    .filter({ hasText: "First paragraph" });
  await expect(firstPara).toBeVisible();
  const wordPt = await centerOf(firstPara);
  const blockMenu = window.getByTestId("block-actions");

  for (const holdMs of [0, 80, 250, 1000]) {
    await rightHold(window, wordPt.x, wordPt.y, holdMs);
    await expect(blockMenu).toBeVisible();
    await expectPaddingNotItemAt(blockMenu, wordPt.x, wordPt.y);
    await window.keyboard.press("Escape");
    await expect(blockMenu).toBeHidden();
  }

  // Right-click + drag outside before release on editor word: menu must stay open.
  if (MENU_ON_PRESS) {
    await rightHold(window, wordPt.x, wordPt.y, 120, { dx: -80, dy: -40 });
    await expect(blockMenu).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(blockMenu).toBeHidden();
  }
});

test("right-click in the lower third of a short window flips above with no item under pointer, so a plain click at the same spot activates nothing", async () => {
  const launched = await launchApp(dataDir);
  app = launched.app;
  const { window } = launched;
  await setWindowSize(app, window, 1100, 560);
  await dismissChatSetup(window);
  await seedNotes(
    window,
    Array.from({ length: 14 }, (_, i) => `Lower Note ${String(i + 1).padStart(2, "0")}`),
  );

  await openAll(window);
  // Pick a row whose vertical centre sits in the lower third of the 560 px window (y > 373).
  const target = await window.evaluate(() => {
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="all-page"] [data-item]'),
    );
    for (const row of rows) {
      const box = row.getBoundingClientRect();
      const y = box.top + box.height / 2;
      if (y > globalThis.innerHeight * 0.68 && y < globalThis.innerHeight - 16) {
        return {
          key: row.getAttribute("data-item") ?? "",
          x: Math.round(box.left + 80),
          y: Math.round(y),
        };
      }
    }
    return null;
  });
  expect(target).not.toBeNull();
  if (!target) return;

  const mindsBefore = await window.evaluate(
    async () =>
      (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMinds()).length,
  );
  const tabsBefore = await window.getByRole("tab").count();

  const row = window.locator(`[data-testid="all-page"] [data-item="${target.key}"]`);
  const menu = row.getByTestId("mind-actions");
  await rightHold(window, target.x, target.y, 250);
  const corner = await expectPaddingNotItemAt(menu, target.x, target.y);
  expect(corner).toBe("bottom-left");
  const menuBox = await menu.boundingBox();
  expect(menuBox).not.toBeNull();
  if (menuBox) {
    // Menu flipped above the pointer with the 1 px overlap at the bottom-left corner.
    expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(target.y + 3);
  }

  // Plain left click at the exact same coordinates must activate nothing (no open, no delete).
  await window.mouse.click(target.x, target.y);
  const mindsAfter = await window.evaluate(
    async () =>
      (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMinds()).length,
  );
  expect(mindsAfter).toBe(mindsBefore);
  expect(await window.getByRole("tab").count()).toBe(tabsBefore);
  await window.keyboard.press("Escape");
});

test("a second right-click elsewhere while a menu is open opens the new menu at the new spot and stays open on release", async () => {
  const launched = await launchApp(dataDir);
  app = launched.app;
  const { window } = launched;
  await setWindowSize(app, window, 1100, 760);
  await dismissChatSetup(window);
  await seedNotes(window, ["First Row", "Second Row"]);

  // 1. Two different rows in All: right-click row 1, then right-click row 2 while menu 1 is open.
  await openAll(window);
  const row1 = window.locator('[data-testid="all-page"] [data-item]').filter({
    hasText: "First Row",
  });
  const row2 = window.locator('[data-testid="all-page"] [data-item]').filter({
    hasText: "Second Row",
  });
  const pt1 = await centerOf(row1.getByTestId("all-open"));
  const pt2 = await centerOf(row2.getByTestId("all-open"));
  const menu1 = row1.getByTestId("mind-actions");
  const menu2 = row2.getByTestId("mind-actions");

  await rightHold(window, pt1.x, pt1.y, 250);
  await expect(menu1).toBeVisible();
  await rightHold(window, pt2.x, pt2.y, 250);
  await expect(menu1).toBeHidden();
  await expect(menu2).toBeVisible();
  await expectPaddingNotItemAt(menu2, pt2.x, pt2.y);
  await window.keyboard.press("Escape");

  // 2. Two paragraphs in the same editor (shared block-actions menu): second right-click outside the open menu moves it.
  await row1.getByTestId("all-open").click();
  await writeTwoParagraphs(window);
  const p1 = window.getByTestId("mind-editor").locator("p").filter({ hasText: "First paragraph" });
  const p2 = window.getByTestId("mind-editor").locator("p").filter({ hasText: "Second paragraph" });
  await expect(p1).toBeVisible();
  await expect(p2).toBeVisible();
  const p1Box = await p1.boundingBox();
  const p2Box = await p2.boundingBox();
  if (!p1Box || !p2Box) throw new Error("Editor paragraphs not visible");
  // Right-click right side of p1, then left side of p2 (outside menu 1's bounding box).
  const e1 = { x: Math.round(p1Box.x + 260), y: Math.round(p1Box.y + p1Box.height / 2) };
  const e2 = { x: Math.round(p2Box.x + 24), y: Math.round(p2Box.y + p2Box.height / 2) };
  const blockMenu = window.getByTestId("block-actions");

  await rightHold(window, e1.x, e1.y, 250);
  await expect(blockMenu).toBeVisible();
  const box1 = await blockMenu.boundingBox();
  expect(box1).not.toBeNull();
  if (box1) expect(e2.x).toBeLessThan(box1.x);

  await rightHold(window, e2.x, e2.y, 250);
  await expect(blockMenu).toBeVisible();
  const box2 = await blockMenu.boundingBox();
  expect(box1 && box2 && Math.abs(box2.x - box1.x) > 100 && Math.abs(box2.y - box1.y) > 8).toBe(
    true,
  );
  await expectPaddingNotItemAt(blockMenu, e2.x, e2.y);
  await window.keyboard.press("Escape");

  // 3. A menu opened from its button keeps rounded corners (no squared pointer corner).
  await window.getByTestId("plus-menu").click();
  const plusMenu = window.getByTestId("plus-menu-items");
  await expect(plusMenu).toBeVisible();
  expect(await plusMenu.getAttribute("data-menu-corner")).toBeNull();
  await window.keyboard.press("Escape");
});

test("right-click 20 px from the right window edge flips left, keeps the pointer in padding and squares the top-right corner", async () => {
  const launched = await launchApp(dataDir);
  app = launched.app;
  const { window } = launched;
  await setWindowSize(app, window, 1100, 760);
  await dismissChatSetup(window);

  const docPath = join(dataDir, "EdgeDoc.txt");
  await writeFile(docPath, "Edge document content for right-edge context menu.\n", "utf8");
  await addDocuments(window, [docPath]);
  await openAll(window);
  const docRow = window.locator('[data-testid="all-page"] [data-item]').filter({
    hasText: "EdgeDoc",
  });
  await expect(docRow).toBeVisible();
  await docRow.getByTestId("all-open").click();

  const header = window.getByTestId("viewer-header");
  await expect(header).toBeVisible();
  const innerWidth = await window.evaluate(() => globalThis.innerWidth);
  const headerBox = await header.boundingBox();
  expect(headerBox).not.toBeNull();
  if (!headerBox) return;

  const x = innerWidth - 20;
  const y = Math.round(headerBox.y + headerBox.height / 2);
  expect(x).toBeGreaterThanOrEqual(headerBox.x);
  expect(x).toBeLessThanOrEqual(headerBox.x + headerBox.width);

  const docsBefore = await window.evaluate(
    async () =>
      (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments())
        .length,
  );
  const tabsBefore = await window.getByRole("tab").count();

  const menu = header.getByTestId("document-file-actions");
  await rightHold(window, x, y, 250);
  const corner = await expectPaddingNotItemAt(menu, x, y);
  expect(corner).toBe("top-right");

  const radii = await menu.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      topRight: style.borderTopRightRadius,
      topLeft: style.borderTopLeftRadius,
    };
  });
  expect(radii.topRight).toBe("0px");
  expect(radii.topLeft).not.toBe("0px");

  const menuBox = await menu.boundingBox();
  expect(menuBox).not.toBeNull();
  if (menuBox) {
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(x + 3);
    expect(menuBox.x).toBeLessThan(x - 40);
  }

  // Plain left click at the same spot must activate nothing.
  await window.mouse.click(x, y);
  const docsAfter = await window.evaluate(
    async () =>
      (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments())
        .length,
  );
  expect(docsAfter).toBe(docsBefore);
  expect(await window.getByRole("tab").count()).toBe(tabsBefore);
  await window.keyboard.press("Escape");
});

test("in a 520 px high window, a mid-window right-click menu scrolls instead of placing an item under the pointer", async () => {
  const launched = await launchApp(dataDir);
  app = launched.app;
  const { window } = launched;
  await setWindowSize(app, window, 1100, 520);
  await dismissChatSetup(window);
  await seedNotes(
    window,
    Array.from({ length: 14 }, (_, i) => `Short Window Note ${String(i + 1).padStart(2, "0")}`),
  );

  await openAll(window);
  await window.getByRole("button", { name: "Show as list" }).click();
  await expect(window.locator('[data-testid="all-page"] [data-item]').first()).toBeVisible();
  const target = await window.evaluate(() => {
    const midY = Math.round(globalThis.innerHeight / 2);
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="all-page"] [data-item]'),
    );
    for (const row of rows) {
      const box = row.getBoundingClientRect();
      if (box.top <= midY && box.bottom >= midY) {
        return {
          key: row.getAttribute("data-item") ?? "",
          x: Math.round(box.left + 80),
          y: midY,
        };
      }
    }
    return null;
  });
  expect(target).not.toBeNull();
  if (!target) return;

  const mindsBefore = await window.evaluate(
    async () =>
      (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMinds()).length,
  );
  const tabsBefore = await window.getByRole("tab").count();

  const row = window.locator(`[data-testid="all-page"] [data-item="${target.key}"]`);
  const menu = row.getByTestId("mind-actions");
  await rightHold(window, target.x, target.y, 250);
  await expectPaddingNotItemAt(menu, target.x, target.y);

  const metrics = await menu.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    maxHeight: el.style.maxHeight,
  }));
  expect(metrics.maxHeight).not.toBe("");
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);

  // Plain left click at the exact same coordinates must activate nothing.
  await window.mouse.click(target.x, target.y);
  const mindsAfter = await window.evaluate(
    async () =>
      (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMinds()).length,
  );
  expect(mindsAfter).toBe(mindsBefore);
  expect(await window.getByRole("tab").count()).toBe(tabsBefore);
  await window.keyboard.press("Escape");
});
