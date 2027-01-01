import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { GROUP_MIN_WIDTH } from "../src/renderer/src/groupWidths";
import { nameInLine } from "../src/shared/naming";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  exportFromMenu,
  frontMindName,
  lastLineBoxOf,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  noteCheck,
  openDocumentAt,
  pointAndClick,
  pointAt,
  removeDataFolder,
  renameInTab,
  setLanguage,
  setSidebarShown,
  setWindowSize,
  slideSelect,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  launchWithOwnAi,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * The undo line with the sidebar out of sight (#1776): a User working with the
 * mouse still has Undo, the same line in the same words, as a small pill at
 * the window's bottom left. It takes the change back, stays clear of the Note's Check
 * button and the assistant's composer, goes back to the sidebar's foot when the
 * sidebar shows, and the pointer resting on it keeps it.
 *
 * It covers no text (#1914): in a card with room it sits in the gutter left of
 * the page's text, and otherwise the page's scroll area ends above it, so a
 * press or a drag on the page never lands on the pill and never takes a change
 * back. Set INCARNAMIND_SCREENSHOTS to a folder to save screenshots of each
 * step.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const WORDS = {
  en: {
    renamed: "Renamed to “",
    undid: "Undid: ",
    undo: "Undo",
    page: "The tide turns at night under the moon.",
    word: "moon",
    first: "Reef",
  },
  "zh-CN": {
    renamed: "已重命名为“",
    undid: "已撤销：",
    undo: "撤销",
    page: "夜里潮水随月亮转向，越过礁石。",
    word: "月亮",
    first: "礁石",
  },
} as const;

const TIDES = buildPdf([
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
]);

const boxOf = async (target: Locator) => {
  const box = await target.boundingBox();
  if (!box) throw new Error("The element isn't drawn.");
  return box;
};

const overlaps = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const editorOf = (window: Page) => window.getByTestId("mind-editor");
const scrollerOf = (window: Page) => window.getByTestId("mind-scroller");
const measureOf = (window: Page) =>
  window.getByTestId("mind-pane").locator(".mind-measure").first();

/** The Mind's text, long enough that lines run the whole height of the page's view. */
async function fillPage(window: Page, sentence: string): Promise<void> {
  const editor = editorOf(window);
  await editor.evaluate(
    (dom, content) => {
      (
        dom as unknown as {
          editor: { commands: { insertContentAt: (at: number, content: unknown) => void } };
        }
      ).editor.commands.insertContentAt(0, content);
    },
    Array.from({ length: 80 }, () => ({
      type: "paragraph",
      content: [{ type: "text", text: sentence }],
    })),
  );
}

const scrollTo = (window: Page, top: number) =>
  scrollerOf(window).evaluate((element, at) => {
    element.scrollTop = at;
  }, top);

/** The editor's paragraph that a line at `y` in the window falls in, or the nearest above it. */
async function lineIn(editor: Locator, y: number): Promise<Locator> {
  for (const offset of [0, -6, -12, -18, -24]) {
    const index = await editor.evaluate((dom, at) => {
      return Array.from(dom.children).findIndex((child) => {
        const box = child.getBoundingClientRect();
        return box.height > 0 && at >= box.top + 2 && at <= box.bottom - 2;
      });
    }, y + offset);
    if (index >= 0) return editor.locator(":scope > *").nth(index);
  }
  throw new Error(`No line of the Mind is at ${y}.`);
}

const lineAt = (window: Page, y: number) => lineIn(editorOf(window), y);

/** A press on text at `x`, `y` places the caret in the Mind and leaves the selection empty. */
async function pressAt(window: Page, x: number, y: number): Promise<void> {
  await window.mouse.move(x, y, { steps: 6 });
  await window.mouse.click(x, y);
  await expect(editorOf(window)).toBeFocused();
  expect(await window.evaluate(() => globalThis.getSelection()?.toString())).toBe("");
}

const selectedText = (window: Page) => window.evaluate(() => globalThis.getSelection()?.toString());

/** The whole layout of the page below the toolbar, for "nothing moves, the view gets shorter". */
const viewOf = async (window: Page) => {
  const scroller = await boxOf(scrollerOf(window));
  return { top: scroller.y, bottom: scroller.y + scroller.height, height: scroller.height };
};

for (const language of ["en", "zh-CN"] as const) {
  test(`${language}: with the sidebar hidden, Undo is a pill at the window's bottom left at 1,600 and 900 px, and takes the change back`, async () => {
    test.setTimeout(180_000);
    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      const words = WORDS[language];
      const pill = window.getByTestId("undo-pill");
      const foot = window.getByTestId("undo-line");

      for (const [width, height] of [
        [1600, 900],
        [900, 700],
      ] as const) {
        await setWindowSize(app, window, width, height);
        await newMind(window);
        const original = `Tides ${language} ${width}`;
        await nameMind(window, original);
        await setSidebarShown(window, false);

        // A change made with the mouse while the sidebar is out of sight: the Mind renamed in its tab.
        const renamed = `Tides ${language} ${width} renamed`;
        await renameInTab(window, renamed);
        await expect(pill).toBeVisible();
        await expect(pill.getByTestId("undo-message")).toContainText(words.renamed);
        await expect(pill.getByTestId("undo-action")).toHaveText(words.undo);
        // One line, not two: the sidebar's foot, out of sight, draws nothing.
        await expect(foot.getByTestId("undo-message")).toHaveCount(0);
        await motionSettled(window);

        // In the card's bottom left corner: 16px from the window's left, and clear of the composer, the
        // Check button, any overlapping page foot (#4853), and the Mind's text.
        const size = await window.evaluate(() => ({ width: innerWidth, height: innerHeight }));
        const box = await boxOf(pill);
        const card = await boxOf(window.getByTestId("card"));
        expect(Math.round(box.x)).toBe(16);
        const askFoot = window.locator(".note-ask-foot:visible").first();
        const askFootChild = askFoot.locator(":scope > *:visible").first();
        const footOverlapsX =
          (await askFootChild.count()) > 0 &&
          (await (async () => {
            const c = await boxOf(askFootChild);
            return c.height > 0 && c.x < box.x + box.width && box.x < c.x + c.width;
          })());
        if (footOverlapsX) {
          const footBox = await boxOf(askFoot);
          expect(Math.round(box.y + box.height)).toBe(Math.round(footBox.y - 8));
        } else {
          expect(Math.round(box.y + box.height)).toBe(Math.round(card.y + card.height - 8));
        }
        // Below the Mind's last line: the card keeps that line clear of its foot.
        const lastLine = await lastLineBoxOf(
          window.getByTestId("mind-editor").locator(":scope > *").last(),
        );
        expect(box.y).toBeGreaterThanOrEqual(lastLine.y + lastLine.height);
        const check = noteCheck(window);
        if ((await check.count()) > 0) expect(overlaps(box, await boxOf(check))).toBe(false);
        // The assistant docked at the bottom leaves the card above its composer; docked on a side
        // with no overlapping page foot, the pill is 16px from the window's bottom edge too.
        const dock = await window.getByTestId("workbench").getAttribute("data-dock");
        if (dock !== "bottom" && !footOverlapsX)
          expect(Math.round(size.height - (box.y + box.height))).toBe(16);
        if (SCREENSHOTS) {
          await window.screenshot({
            path: join(SCREENSHOTS, `undo-pill-${language}-${width}.png`),
          });
        }

        // The sidebar peeked out (the pointer on the window's left edge) has the line at its foot,
        // and the pill is back when it slides away.
        const panel = window.getByTestId("sidebar-panel");
        await window.mouse.move(3, 300, { steps: 6 });
        await expect(panel).toHaveAttribute("data-open", "true");
        await expect(pill).toHaveCount(0);
        await expect(foot.getByTestId("undo-message")).toContainText(words.renamed);
        await window.mouse.move(600, 300, { steps: 10 });
        await expect(panel).not.toHaveAttribute("data-open", "true");
        await expect(pill).toBeVisible();

        await pointAndClick(window, pill.getByTestId("undo-action"));
        await expect(frontMindName(window)).toHaveText(original);
        await expect(pill.getByTestId("undo-message")).toHaveText(
          `${words.undid}${words.renamed}${renamed}”`,
        );
        await expect(pill.getByTestId("redo-action")).toBeVisible();

        // Shown again while the line is up, the sidebar takes it back to its foot.
        await renameInTab(window, `${renamed} again`);
        await expect(pill).toBeVisible();
        await setSidebarShown(window, true);
        await expect(pill).toHaveCount(0);
        await expect(foot.getByTestId("undo-message")).toContainText(words.renamed);
        await motionSettled(window);
        await window.keyboard.press("Escape");
        await expect(foot.getByTestId("undo-message")).toHaveCount(0);
      }

      // The pointer on Undo, or the focus in it, keeps it open; it goes a few seconds after they leave.
      await setWindowSize(app, window, 1600, 900);
      await newMind(window);
      await nameMind(window, `Tides ${language} held`);
      await setSidebarShown(window, false);
      await window.clock.install();
      await renameInTab(window, `Tides ${language} held on`);
      await expect(pill).toBeVisible();
      await pointAt(window, pill.getByTestId("undo-action"));
      await window.clock.fastForward("00:30");
      await expect(pill).toBeVisible();
      await window.mouse.move(4, 4);
      await window.clock.fastForward("00:09");
      await expect(pill).toBeVisible();
      await window.clock.fastForward("00:02");
      await expect(pill).toHaveCount(0);

      // The keyboard focus in it keeps it too, with the pointer elsewhere: Tab reaches its Undo.
      await renameInTab(window, `Tides ${language} held again`);
      await expect(pill).toBeVisible();
      await pill.getByTestId("undo-action").focus();
      await window.clock.fastForward("00:30");
      await expect(pill).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(pill).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`${language}: a press or a drag on the text under the pill places the caret or selects, and nothing is undone, in both placements at 1,600 and 900 px, with the viewer open and closed`, async () => {
    test.setTimeout(300_000);
    const sources = await createDataFolder();
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      const words = WORDS[language];
      await setWindowSize(app, window, 1600, 900);
      await addDocuments(window, [join(sources, "Tides.pdf")]);
      await window.keyboard.press("Escape");
      await newMind(window);
      await nameMind(window, "Tides");
      await fillPage(window, words.page);
      await setSidebarShown(window, false);
      const pill = window.getByTestId("undo-pill");
      const undo = pill.getByTestId("undo-action");
      const measure = measureOf(window);
      const name = words.first;

      for (const viewer of [false, true]) {
        if (viewer) {
          await openDocumentAt(window, { documentId: await documentIdOf(window, "Tides") });
          await expect(window.getByTestId("viewer")).toBeVisible();
        }
        for (const [width, height] of [
          [1600, 900],
          [900, 700],
        ] as const) {
          await setWindowSize(app, window, width, height);
          await motionSettled(window);
          // The Mind is the page in front, in its own group or beside the viewer's.
          await window.getByTestId("mind-tab").first().click();
          await window.keyboard.press("Escape");
          await motionSettled(window);
          await scrollTo(window, 500);
          const before = await viewOf(window);
          const anchored = await lineAt(window, before.top + 120);
          const anchoredBox = await boxOf(anchored);

          await renameInTab(window, name);
          await expect(pill).toBeVisible();
          // Resting on Undo keeps the real timer from expiring during the layout measurements (#1741).
          await undo.hover();
          await motionSettled(window);
          const pillBox = await boxOf(pill);
          const card = await boxOf(window.getByTestId("card"));
          const column = await boxOf(measure);
          const scroller = await boxOf(scrollerOf(window));
          const gutter = column.x - card.x;
          const fits = gutter >= pillBox.width + 8;
          const foot = window.locator(".note-ask-foot:visible").first();
          const footBox = (await foot.count()) > 0 ? await foot.boundingBox() : null;
          const footTop = footBox ? footBox.y : Number.POSITIVE_INFINITY;
          // 16px from the window's bottom left, or lifted above any overlapping Note foot (#4853).
          expect(Math.round(pillBox.x)).toBe(16);
          if (!fits && footBox && footBox.height > 0) {
            expect(Math.round(pillBox.y + pillBox.height)).toBe(Math.round(footTop - 8));
          } else {
            expect(Math.round(pillBox.y + pillBox.height)).toBe(
              Math.round(card.y + card.height - 8),
            );
          }
          // The shell and its words let presses through; only Undo takes them.
          expect(await pill.evaluate((element) => getComputedStyle(element).pointerEvents)).toBe(
            "none",
          );
          expect(await undo.evaluate((element) => getComputedStyle(element).pointerEvents)).toBe(
            "auto",
          );
          // The button adds nothing beyond its own padding: its hit box is its label's box.
          const beyondPadding = await undo.evaluate((element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            const style = getComputedStyle(element);
            return (
              element.getBoundingClientRect().width -
              range.getBoundingClientRect().width -
              Number.parseFloat(style.paddingLeft) -
              Number.parseFloat(style.paddingRight)
            );
          });
          expect(Math.abs(beyondPadding)).toBeLessThanOrEqual(1);

          // In the gutter, no text starts under the pill; otherwise the page ends above it (or at the Note's foot if higher).
          if (fits) {
            expect(pillBox.x + pillBox.width).toBeLessThanOrEqual(column.x + 0.5);
            expect(Math.abs(scroller.height - before.height)).toBeLessThanOrEqual(1);
          } else {
            expect(scroller.y + scroller.height).toBeLessThanOrEqual(pillBox.y + 1);
            expect(
              Math.abs(scroller.y + scroller.height - Math.min(footTop, pillBox.y)),
            ).toBeLessThanOrEqual(1);
            expect(Math.abs(scroller.y - before.top)).toBeLessThanOrEqual(1);
            expect(scroller.height).toBeLessThanOrEqual(before.height);
            // Nothing moves with the shorter view: the line that was in the middle is where it was.
            expect(Math.abs((await boxOf(anchored)).y - anchoredBox.y)).toBeLessThanOrEqual(1);
          }

          // A press and a drag where a line under the pill would be: the caret, then a selection,
          // and the change stays. The line is the lowest one the shortened view shows, or the one at
          // the pill's own height in the gutter (clamped inside the scroller above the Note's foot).
          const at = fits
            ? Math.min(pillBox.y + pillBox.height / 2, scroller.y + scroller.height - 6)
            : scroller.y + scroller.height - 6;
          const line = await lineAt(window, at);
          const lineBox = await boxOf(line);
          await pressAt(window, lineBox.x + 3, at);
          await expect(frontMindName(window)).toHaveText(name);
          await expect(pill).toBeVisible();
          if (SCREENSHOTS) {
            await window.screenshot({
              path: join(
                SCREENSHOTS,
                `undo-pill-passes-${language}-${width}${viewer ? "-viewer" : ""}.png`,
              ),
            });
          }
          // Stay clear of Chromium's bottom-edge drag autoscroll zone (~15 px) so a slow drag
          // cannot scroll lower paragraphs under the pointer (#1741).
          const dragLine = await lineAt(window, Math.min(at, scroller.y + scroller.height - 48));
          await undo.hover();
          await slideSelect(window, dragLine, words.word);
          expect(await selectedText(window)).toBe(words.word);
          await expect(frontMindName(window)).toHaveText(name);
          await expect(pill).toBeVisible();
          // Collapse the selection, so its menu closes and doesn't sit over the next view.
          await window.keyboard.press("ArrowRight");

          // A press on the pill's own words, not its button, does nothing either.
          // When the Document viewer is open on the left, clicking through the pill focuses its group.
          const mindName = window.locator(
            '[data-testid="mind-tab"][aria-selected="true"] [data-testid="tab-title"]',
          );
          await undo.hover();
          const message = await boxOf(pill.getByTestId("undo-message"));
          await window.mouse.click(message.x + message.width / 2, message.y + message.height / 2);
          await expect(mindName).toHaveText(name);
          await expect(pill).toBeVisible();

          await pointAndClick(window, undo);
          await expect(mindName).toHaveText("Tides");
          await expect(pill.getByTestId("undo-message")).toHaveText(
            `${words.undid}${words.renamed}${name}”`,
          );
          await expect(pill.getByTestId("redo-action")).toBeVisible();
          await window.keyboard.press("Escape");
          await expect(pill).toHaveCount(0);
          if (!fits)
            await expect
              .poll(async () => Math.abs((await viewOf(window)).height - before.height))
              .toBeLessThanOrEqual(1);

          // And by keyboard: the focus reaches it and Enter takes the change back.
          await window.getByTestId("mind-tab").first().click();
          await renameInTab(window, name);
          await expect(pill).toBeVisible();
          await undo.focus();
          await window.keyboard.press("Enter");
          await expect(frontMindName(window)).toHaveText("Tides");
          await expect(pill.getByTestId("undo-message")).toHaveText(
            `${words.undid}${words.renamed}${name}”`,
          );
          await expect(pill.getByTestId("redo-action")).toBeVisible();
          await window.keyboard.press("Escape");
          await expect(pill).toHaveCount(0);
          if (!fits)
            await expect
              .poll(async () => Math.abs((await viewOf(window)).height - before.height))
              .toBeLessThanOrEqual(1);
        }
      }
    } finally {
      await app.close();
      await removeDataFolder(sources);
    }
  });
}

test("with groups merged, the band follows the page the focus moves to, not the first group's", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setWindowSize(app, window, 1600, 900);
    await newMind(window);
    await nameMind(window, "Tides");
    await fillPage(window, WORDS.en.page);
    await setSidebarShown(window, false);
    // A copy of the Mind in a second group, which the split focuses.
    await window.keyboard.press("ControlOrMeta+Alt+Backslash");
    await expect(window.getByTestId("tab-group")).toHaveCount(2);
    // Narrowed, the groups merge: one strip, and only the focused group's page is drawn.
    await setWindowSize(app, window, 900, 700);
    await motionSettled(window);
    const group = window.getByTestId("tab-group");
    const tabs = window.getByTestId("mind-tab");
    await expect(group).toHaveCount(1);
    await expect(tabs).toHaveCount(2);
    await window.keyboard.press("ControlOrMeta+1");
    await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
    const firstGroupId = await group.getAttribute("data-group-id");
    expect(firstGroupId).toBeTruthy();
    const pill = window.getByTestId("undo-pill");
    await window.clock.install();
    await renameInTab(window, "Reef");
    await expect(pill).toBeVisible();
    const pillBox = await boxOf(pill);
    const abovePill = async () => {
      const scroller = await scrollerOf(window).boundingBox();
      const foot = window.locator(".note-ask-foot:visible").first();
      const footTop =
        (await foot.count()) > 0
          ? ((await foot.boundingBox())?.y ?? Number.POSITIVE_INFINITY)
          : Number.POSITIVE_INFINITY;
      return scroller
        ? Math.abs(scroller.y + scroller.height - Math.min(footTop, pillBox.y))
        : Number.POSITIVE_INFINITY;
    };
    await expect.poll(abovePill).toBeLessThanOrEqual(1);
    // The merged strip lists both groups' tabs: the second moves the focus to a non-first group.
    await tabs.nth(1).click();
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(group).not.toHaveAttribute("data-group-id", firstGroupId ?? "");
    await expect.poll(abovePill).toBeLessThanOrEqual(1);
    // Back to the first group: its page is measured again, never the band left on the other.
    await window.keyboard.press("ControlOrMeta+1");
    await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
    await expect(group).toHaveAttribute("data-group-id", firstGroupId ?? "");
    await expect.poll(abovePill).toBeLessThanOrEqual(1);
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  test(`${language}: in three narrow groups, a long rename's pill keeps every page it reaches clear of its text`, async () => {
    test.setTimeout(240_000);
    const { app, window } = await launchApp(dataDir);
    try {
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      const words = WORDS[language];
      await setWindowSize(app, window, 1600, 900);
      await newMind(window);
      await nameMind(window, "Tides");
      await fillPage(window, words.page);
      await setSidebarShown(window, false);
      const groups = window.getByTestId("tab-group");
      await window.keyboard.press("ControlOrMeta+Alt+Backslash");
      await expect(groups).toHaveCount(2);
      await window.keyboard.press("ControlOrMeta+Alt+Backslash");
      await expect(groups).toHaveCount(3);
      // The split moves the focus to the new group's tab once it is drawn: a key before it goes there.
      await expect(groups.nth(2).getByTestId("mind-tab")).toBeFocused();
      for (const index of [0, 1]) {
        const divider = window.getByTestId("group-divider").nth(index);
        await divider.focus();
        for (let press = 0; press < 30; press++) await window.keyboard.press("Shift+ArrowLeft");
        // At the least width a group takes, the first's with the sidebar's button before its tabs.
        const least = await divider.getAttribute("aria-valuemin");
        expect(Number(least)).toBeGreaterThanOrEqual(GROUP_MIN_WIDTH);
        await expect.poll(() => divider.getAttribute("aria-valuenow")).toBe(least);
      }
      // The second group wider than its least width, so its tab keeps its title as the window
      // narrows; narrowed, the groups keep their shares, and the first ends at the least it is
      // drawn at.
      await window.getByTestId("group-divider").nth(1).focus();
      for (let press = 0; press < 3; press++) await window.keyboard.press("Shift+ArrowRight");
      await motionSettled(window);
      const shared = (await boxOf(window.getByTestId("tab-groups"))).width;
      const firstWidth = (await boxOf(groups.nth(0))).width;
      const least = Number(
        await window.getByTestId("group-divider").first().getAttribute("aria-valuemin"),
      );
      const narrowed = shared * (1 - (least - 6) / firstWidth);
      await setWindowSize(app, window, Math.floor(1600 - narrowed), 900);
      await expect.poll(async () => Math.round((await boxOf(groups.nth(0))).width)).toBe(least);

      const second = groups.nth(1);
      await second.getByTestId("mind-tab").click();
      await motionSettled(window);
      await second.getByTestId("mind-scroller").evaluate((element) => {
        element.scrollTop = 500;
      });
      const renamed =
        language === "en"
          ? "A sufficiently long renamed title to span both groups and test the letter"
          : "一个足够长的重命名笔记标题用来覆盖两栏之间的边缘以及右边文字";
      await renameInTab(window, renamed);
      const pill = window.getByTestId("undo-pill");
      await expect(pill).toBeVisible();
      await motionSettled(window);

      const pillBox = await boxOf(pill);
      const firstBox = await boxOf(groups.nth(0));
      // The pill is wider than the group it starts in, so it reaches into the second page (#1914);
      // on macOS the window's own buttons before the first group's tabs make that group wider.
      if (process.platform !== "darwin")
        expect(pillBox.x + pillBox.width).toBeGreaterThan(firstBox.x + firstBox.width);

      // Each letter clipped to the page that shows it: what a band shortens away is not under the pill.
      const under = await window.evaluate((box) => {
        const letters: string[] = [];
        for (const editor of document.querySelectorAll('[data-testid="mind-editor"]')) {
          const page = editor.closest(".mind-scroller")?.getBoundingClientRect();
          if (!page) continue;
          const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            for (let at = 0; at < (node.textContent?.length ?? 0); at++) {
              const range = document.createRange();
              range.setStart(node, at);
              range.setEnd(node, at + 1);
              const letter = range.getBoundingClientRect();
              const left = Math.max(letter.left, page.left, box.x);
              const right = Math.min(letter.right, page.right, box.x + box.width);
              const top = Math.max(letter.top, page.top, box.y);
              const bottom = Math.min(letter.bottom, page.bottom, box.y + box.height);
              if (right - left > 1 && bottom - top > 1) letters.push(range.toString());
            }
          }
        }
        return letters;
      }, pillBox);
      expect(under).toEqual([]);
      // The pill ends before the second page's words, so that page keeps its height down to the foot.
      const scroller = await boxOf(second.getByTestId("mind-scroller"));
      const footTop = (await boxOf(second.locator(".note-ask-foot"))).y;
      expect(Math.abs(scroller.y + scroller.height - footTop)).toBeLessThan(1);

      // Its lowest line is still reachable: a press there places the caret, and the rename stays.
      const at = scroller.y + scroller.height - 4;
      const line = await lineIn(second.getByTestId("mind-editor"), at);
      const lineBox = await boxOf(line);
      await window.mouse.move(lineBox.x + 3, at, { steps: 6 });
      await window.mouse.click(lineBox.x + 3, at);
      await expect(second.getByTestId("mind-editor")).toBeFocused();
      expect(await selectedText(window)).toBe("");
      await expect(second.getByTestId("mind-tab")).toContainText(renamed);
      await expect(pill).toBeVisible();

      await pointAndClick(window, pill.getByTestId("undo-action"));
      await expect(second.getByTestId("mind-tab")).toHaveText("Tides");
      await expect(pill.getByTestId("undo-message")).toHaveText(
        `${WORDS[language].undid}${WORDS[language].renamed}${nameInLine(renamed)}”`,
      );
      await expect(pill.getByTestId("redo-action")).toBeVisible();
      if (SCREENSHOTS) {
        await window.screenshot({
          path: join(SCREENSHOTS, `undo-pill-three-groups-${language}.png`),
        });
      }
    } finally {
      await app.close();
    }
  });
}

test("the pill at 900 px stays clear of the Note's Check button", async () => {
  test.setTimeout(180_000);
  const sources = await createDataFolder();
  const scenarioDir = await createDataFolder();
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchWithOwnAi(dataDir, {
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    const tidesId = await documentIdOf(window, "Tides");
    await setWindowSize(app, window, 900, 700);
    await newMind(window);
    await nameMind(window, "Tides");
    // A cited claim no check has looked at puts the Check button in the Note's row, at the other end from the pill.
    await writeOwnAiScenario(scenarioDir, {
      mode: "cite-script",
      target: "note",
      entries: [
        {
          docId: tidesId,
          quoteMatch: "Spring tides happen at new moon and at full moon.",
          text: "Spring tides happen at new moon and at full moon {{H}}.",
        },
      ],
    });
    await askNoteOwnAi(window, "When do spring tides happen?");
    const button = noteCheck(window);
    await expect(button).toBeVisible();

    await setSidebarShown(window, false);
    await renameInTab(window, "Tides renamed");
    const pill = window.getByTestId("undo-pill");
    await expect(pill).toBeVisible();
    await motionSettled(window);
    const [pillBox, buttonBox] = await Promise.all([boxOf(pill), boxOf(button)]);
    expect(overlaps(pillBox, buttonBox)).toBe(false);
    expect(pillBox.x + pillBox.width).toBeLessThan(buttonBox.x);
    if (SCREENSHOTS) {
      await window.screenshot({ path: join(SCREENSHOTS, "undo-pill-en-900-check.png") });
    }
  } finally {
    await app.close();
    await removeDataFolder(sources);
    await removeDataFolder(scenarioDir);
  }
});

test("at 1024 px an export's message stands above the pill, and comes down once the pill is gone (#5175)", async () => {
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1024, 700);
    await newMind(window);
    await nameMind(window, "Notes for the harbour board on the winter repairs");
    await fillPage(window, WORDS.en.page);
    await setSidebarShown(window, false);
    await exportFromMenu(window, "docx");
    const message = window.getByTestId("export-result");
    await expect(message.getByTestId("export-done")).toBeVisible({ timeout: 30_000 });
    await motionSettled(window);
    const alone = await boxOf(message);

    await renameInTab(window, "Notes for the harbour board on the winter repairs and the lights");
    const pill = window.getByTestId("undo-pill");
    await expect(pill).toBeVisible();
    await motionSettled(window);
    const [pillBox, above] = await Promise.all([boxOf(pill), boxOf(message)]);
    expect(pillBox.x + pillBox.width).toBeGreaterThan(above.x);
    expect(above.y + above.height).toBeLessThan(pillBox.y);

    await pointAndClick(window, pill.getByTestId("undo-action"));
    await expect(pill.getByTestId("undo-message")).toContainText(
      `${WORDS.en.undid}${WORDS.en.renamed}`,
    );
    await expect(pill.getByTestId("redo-action")).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(pill).toHaveCount(0);
    await expect.poll(async () => (await boxOf(message)).y).toBeCloseTo(alone.y, 0);
  } finally {
    await app.close();
  }
});
