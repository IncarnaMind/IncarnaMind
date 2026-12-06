import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import type { MessageKey, MessageParams } from "../src/shared/i18n/types";
import { allItem, documentInAll, openAll, showAllAs } from "./all";
import {
  coreOf,
  createDataFolder,
  dismissChatSetup,
  dragOnto,
  launchApp,
  leaveText,
  leavingCopies,
  motionSettled,
  paintOf,
  pointAt,
  removeDataFolder,
  scaleOf,
  setLanguage,
  setMotionSpeed,
  setWindowSize,
  tokenColor,
} from "./app";

/*
 * The one drag-and-drop layer (#229), as people use it with a slid mouse:
 * each target says what its drop would do and lights only for what it would
 * take; Esc mid-drag cancels; each drop is one ⌘Z. An item a drag carries in
 * All looks quieter, not pointed at (#1401); Home's Recent rows drag onto its
 * Folder cards (#1406); a drop nothing takes ends as the button is let go, its
 * picture fading there (#1513), and a Folder dropped on another nests while one
 * let go where it can't go loses its picture and words at once (#1513). Files
 * dropped on the window still reach the add. Set INCARNAMIND_SCREENSHOTS to a
 * folder to also save screenshots there.
 */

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

/** What the core holds: each Mind's and Document's Folder, and each Document's Tags, by name. */
async function where(window: Page) {
  return (await coreOf(window)).evaluate(async (core: CoreBridge) => {
    const [minds, documents, library, tags] = await Promise.all([
      core.listMinds(),
      core.listDocuments(),
      core.getLibrary(),
      core.listTags(),
    ]);
    const folderName = (id: string | null | undefined) =>
      library.groups.find((group) => group.id === id)?.name ?? null;
    return {
      minds: Object.fromEntries(minds.map((mind) => [mind.title, folderName(mind.folderId)])),
      documents: Object.fromEntries(
        documents.map((document) => [
          document.name,
          folderName(library.assignments.find((each) => each.documentId === document.id)?.groupId),
        ]),
      ),
      tags: Object.fromEntries(
        documents.map((document) => [
          document.name,
          document.tags.flatMap((link) => tags.find((tag) => tag.id === link.tagId)?.name ?? []),
        ]),
      ),
    };
  });
}

async function undo(window: Page): Promise<void> {
  await leaveText(window);
  await window.keyboard.press("ControlOrMeta+z");
}

/** Holds a drag over `to` while `whileOver` looks, then cancels it with Esc before letting go. */
async function dragThenEscape(
  window: Page,
  from: Locator,
  to: Locator,
  whileOver: () => Promise<void>,
): Promise<void> {
  const start = await pointAt(window, from);
  await window.mouse.down();
  // Past the drag threshold first, as a hand does, so the drag has begun before the long slide.
  await window.mouse.move(start.x + 8, start.y + 4, { steps: 4 });
  const point = await pointAt(window, to);
  await window.mouse.move(point.x + 2, point.y);
  await whileOver();
  await window.keyboard.press("Escape");
  await window.mouse.up();
}

test("files dropped on the window still reach the add, through the layer, with its overlay while over it", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    const card = window.getByTestId("tab-groups");
    await card.evaluate((element) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(["x"], "Notes.txt", { type: "text/plain" }));
      const box = element.getBoundingClientRect();
      const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
      for (const type of ["dragenter", "dragover"]) {
        element.dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer, ...at }),
        );
      }
      (globalThis as { heldDrop?: DataTransfer }).heldDrop = transfer;
    });
    await expect(window.getByTestId("drop-overlay")).toBeVisible();
    await card.evaluate((element) => {
      const transfer = (globalThis as { heldDrop?: DataTransfer }).heldDrop;
      element.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
    });
    await expect(window.getByTestId("drop-overlay")).toHaveCount(0);
    // A File made in the page has no path on disk, so the add says it skipped it, by name.
    await expect(window.getByTestId("skipped-files")).toContainText("Notes.txt");
  } finally {
    await app.close();
  }
});

for (const [language, width] of [
  ["en", 1440],
  ["zh-CN", 900],
] as const) {
  test(`an item a drag carries in All looks quieter and not pointed at, and goes back when Esc cancels (${language}, ${width}px)`, async () => {
    await writeFile(join(sources, "Budget.txt"), "Budget for the harbour project.\n");
    await writeFile(join(sources, "Ledger.txt"), "Ledger for the harbour project.\n");
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, width, 760);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await (await coreOf(window)).evaluate(
        async (core: CoreBridge, paths) => {
          await core.addDocuments(paths);
        },
        ["Budget", "Ledger"].map((name) => join(sources, `${name}.txt`)),
      );
      await openAll(window);
      await showAllAs(window, "list");
      const row = documentInAll(window, "Budget");
      const ledger = documentInAll(window, "Ledger");
      await expect(row).toBeVisible();
      const hover = await tokenColor(window, "--color-row-hover");

      // While the drag is under way the item is quieter and not washed; Esc cancels it, and it
      // looks as it did, with nothing moved.
      await dragThenEscape(window, row.getByTestId("all-open"), ledger, async () => {
        await expect(row).toHaveAttribute("data-dragging", "true");
        await expect(row).toHaveCSS("opacity", "0.45");
        expect((await paintOf(row)).background).toBe("rgba(0, 0, 0, 0)");
        await screenshot(window, `drag-row-carried-${language}-${width}`);
      });
      await expect(row).not.toHaveAttribute("data-dragging", "true");
      await expect(row).toHaveCSS("opacity", "1");
      await pointAt(window, row.getByTestId("all-open"));
      await expect.poll(async () => (await paintOf(row)).background).toBe(hover);
      await screenshot(window, `drag-row-back-${language}-${width}`);
      expect((await where(window)).documents.Budget).toBeNull();
    } finally {
      await app.close();
    }
  });
}

for (const [language, width] of [
  ["en", 1600],
  ["en", 900],
  ["zh-CN", 1600],
  ["zh-CN", 900],
] as const) {
  test(`Home's Recent rows drag onto Home's Folder cards: one dropped on a card moves there, with the same label, lit card and one ⌘Z (${language}, ${width}px)`, async () => {
    const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);
    let { app, window } = await launchApp(dataDir);
    await (await coreOf(window)).evaluate(async (core: CoreBridge) => {
      await core.createLibraryGroup({ name: "Finance", description: "" });
      await core.createMind({ title: "Plan" });
    });
    // The next launch opens on Home, as it does once there is something to come back to.
    await app.close();
    ({ app, window } = await launchApp(dataDir));
    try {
      await setWindowSize(app, window, width, 760);
      await setLanguage(window, language);
      await expect(window.getByTestId("home")).toBeVisible();
      const row = window.getByTestId("home-recent-row").filter({ hasText: "Plan" });
      const card = window.getByTestId("home-folder-card").filter({ hasText: "Finance" });
      const label = window.getByTestId("drop-label");
      await expect(row).toBeVisible();
      await expect(card).toBeVisible();
      // Home's input and its buttons stand above Recent (#3791): in a short window the User scrolls
      // the card into view first, the row still in view above it.
      await card.scrollIntoViewIfNeeded();
      await expect(row).toBeInViewport({ ratio: 1 });
      await dragOnto(window, row.getByTestId("home-recent-open"), card, async () => {
        await expect(card).toHaveAttribute("data-drop-target", "true");
        await expect(label).toHaveText(t("drop.moveTo", { folder: "Finance" }));
        await expect(row).toHaveAttribute("data-dragging", "true");
        await screenshot(window, `drag-home-row-${language}-${width}`);
      });
      await expect(label).toHaveCount(0);
      await expect(window.getByTestId("undo-message")).toHaveText(
        t("move.done", { name: "Plan", folder: "Finance" }),
      );
      await expect.poll(async () => (await where(window)).minds.Plan).toBe("Finance");
      await undo(window);
      await expect.poll(async () => (await where(window)).minds.Plan).toBeNull();
    } finally {
      await app.close();
    }
  });
}

async function pictureLeaving(window: Page, row: Locator, into: boolean): Promise<boolean> {
  const box = await row.boundingBox();
  if (!box) return false;
  return (await leavingCopies(window)).some(
    (copy) =>
      copy.opacity < 1 &&
      scaleOf(copy.transform) < 1 === into &&
      copy.box.left < box.x + box.width &&
      copy.box.left + copy.box.width > box.x &&
      copy.box.top < box.y + box.height &&
      copy.box.top + copy.box.height > box.y,
  );
}

// The layer reads navigator.platform as a drag moves, so a test can run the macOS path anywhere.
const reportPlatform = (window: Page, platform: string) =>
  window.evaluate((value) => {
    Object.defineProperty(Navigator.prototype, "platform", {
      get: () => value,
      configurable: true,
    });
  }, platform);

const watchDragOver = (window: Page) =>
  window.evaluate(() => {
    const seen = globalThis as { dragOverTaken?: boolean };
    globalThis.addEventListener("dragover", (event) =>
      setTimeout(() => {
        seen.dragOverTaken = event.defaultPrevented;
      }),
    );
  });

const dragOverTaken = (window: Page) =>
  window.evaluate(() => (globalThis as { dragOverTaken?: boolean }).dragOverTaken);

for (const [system, platform] of [
  ["macOS", "MacIntel"],
  ["Windows and Linux", "Win32"],
] as const) {
  const macOS = platform === "MacIntel";
  test(`on ${system}, a drop nothing takes ends at the release, its own picture fading where it was${macOS ? ", the window taking the drop" : " while the system still refuses it"}, for an item in All`, async () => {
    await writeFile(join(sources, "Budget.txt"), "Budget for the harbour project.\n");
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1200, 760);
      await dismissChatSetup(window);
      await reportPlatform(window, platform);
      await watchDragOver(window);
      await (await coreOf(window)).evaluate(
        async (core: CoreBridge, path) => {
          await core.createLibraryGroup({ name: "内部文件 Archive", description: "" });
          await core.createMind({ title: "Plan" });
          await core.addDocuments([path]);
        },
        join(sources, "Budget.txt"),
      );
      await openAll(window);
      await expect(documentInAll(window, "Budget")).toBeVisible();
      await expect(window.locator("html")).toHaveAttribute("data-motion", "on");
      // Slowed, so the test sees the picture leave; it waits for it to settle, not for a time.
      await setMotionSpeed(window, 0.1);
      const label = window.getByTestId("drop-label");
      const before = await where(window);
      // What is dragged and where it is let go: neither takes a drop.
      const refused: [Locator, Locator][] = [
        [documentInAll(window, "Budget").getByTestId("all-open"), allItem(window, "Plan")],
        [allItem(window, "Plan").getByTestId("all-open"), window.getByTestId("all-heading")],
      ];
      for (const [from, onto] of refused) {
        await motionSettled(window);
        await dragOnto(window, from, onto, async () => {
          await expect(onto).not.toHaveAttribute("data-drop-target", "true");
          await expect(label).toHaveCount(0);
        });
        // The picture is the layer's own, so it goes with the drag on every platform; on macOS
        // the window took the drop itself, so the system's own image had nothing to hold.
        await expect.poll(() => pictureLeaving(window, onto, false)).toBe(true);
        await motionSettled(window);
        expect(await leavingCopies(window)).toEqual([]);
        expect(await where(window)).toEqual(before);
        expect(await dragOverTaken(window)).toBe(macOS);
      }
    } finally {
      await app.close();
    }
  });
}

test("All scrolls while a drag rests near its edge", async () => {
  await writeFile(join(sources, "Budget.txt"), "Budget for the harbour project.\n");
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1200, 560);
    await dismissChatSetup(window);
    // Budget first, then forty Notes: the newest first, Budget is at the foot of All.
    await (await coreOf(window)).evaluate(
      async (core: CoreBridge, path) => {
        await core.addDocuments([path]);
        for (let n = 1; n <= 40; n++) {
          await core.createMind({ title: `Note ${String(n).padStart(2, "0")}` });
        }
      },
      join(sources, "Budget.txt"),
    );
    await openAll(window);
    await showAllAs(window, "list");
    // Newest added first: Budget, read while the Notes were made, stays at the foot.
    await window.getByTestId("all-filter-button").click();
    await window.locator('[data-testid="all-sort"][data-value="added"]').click();
    await window.keyboard.press("Escape");
    const scroller = window.getByTestId("all-scroller");
    await scroller.evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
    const bottom = await scroller.evaluate((element) => element.scrollTop);
    expect(bottom).toBeGreaterThan(0);
    const box = await scroller.boundingBox();
    if (!box) throw new Error("All isn't showing.");
    await pointAt(window, documentInAll(window, "Budget").getByTestId("all-open"));
    await window.mouse.down();
    await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
    await window.mouse.move(box.x + box.width / 2, box.y + 6, { steps: 8 });
    await expect
      .poll(() => scroller.evaluate((element) => element.scrollTop), { timeout: 5000 })
      .toBeLessThan(bottom);
    await window.keyboard.press("Escape");
    await window.mouse.up();
  } finally {
    await app.close();
  }
});
