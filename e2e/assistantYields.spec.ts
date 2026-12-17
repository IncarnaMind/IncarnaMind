import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  addToNote,
  askInAssistant,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setSidebarShown,
  setWindowSize,
  useLocalChatModel,
} from "./app";

/*
 * The assistant yields to a Citation's page opened from the Note (#2270): when the sidebar hides
 * for the viewer at 1,440px, the Note, the viewer and the assistant all fit with the Note at its
 * readable width; at 1,200px with the sidebar already hidden the Note and the page cannot keep
 * their even split beside the open assistant, so it folds to its rail and comes back when the page
 * closes. A Citation clicked inside the assistant leaves it open, and the Note and the page share
 * what is left. The User's own fold or unfold wins, and unfolding it while the page is open gives
 * the page the narrower share, never so narrow that its toolbar is cut. Set INCARNAMIND_SCREENSHOTS
 * to a folder to also save screenshots there.
 */

const TIDES = buildPdf([
  { lines: ["Tides and the Moon", "The Moon raises two bulges of water on the Earth."] },
  { lines: ["Spring and neap tides", "Spring tides happen at new moon and at full moon."] },
]);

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

const editorOf = (window: Page) => window.getByTestId("mind-editor").filter({ visible: true });
const notePane = (window: Page) => window.locator(".mind-tab-page:visible").first();
const assistantOf = (window: Page) => window.getByTestId("assistant");

/** A Note "Draft" citing Tides, with its Answer in the assistant, which is open. */
async function draftCiting(window: Page): Promise<Locator> {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  await newMind(window);
  await nameMind(window, "Draft");
  const answer = await askInAssistant(window, "When do spring tides happen?");
  await addToNote(window, answer);
  return answer;
}

async function widthOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The element isn't visible.");
  return box.width;
}

/** The Note's column and the page beside it, as they stand now. */
async function splitOf(window: Page): Promise<{ note: number; page: number }> {
  return {
    note: await widthOf(notePane(window)),
    page: await widthOf(window.getByTestId("viewer")),
  };
}

/** Whether the page's toolbar shows its ⋯ whole, inside the page's box. */
async function menuWhole(window: Page): Promise<boolean> {
  const page = await window.getByTestId("viewer").boundingBox();
  const menu = await window
    .getByTestId("viewer-header")
    .getByTestId("document-file-menu")
    .boundingBox();
  if (!page || !menu) return false;
  return menu.x >= page.x && menu.x + menu.width <= page.x + page.width + 0.5;
}

/**
 * Unfolds the assistant the User's way while a Citation's page shows: once it has taken its room
 * back, the page, a preview with Keep open, shows its toolbar's ⋯ whole, and the Note has at least
 * its share of the even split.
 */
async function unfoldBesidePage(window: Page): Promise<void> {
  const folded = await splitOf(window);
  await pointAndClick(window, window.getByTestId("assistant-fold"));
  await expect(assistantOf(window)).not.toHaveAttribute("data-folded");
  await expect
    .poll(async () => {
      const split = await splitOf(window);
      return split.note + split.page;
    })
    .toBeLessThan(folded.note + folded.page - 100);
  await motionSettled(window);
  await pointAndClick(window, window.getByTestId("document-file-menu"));
  await expect(window.getByTestId("viewer-menu-keep")).toBeVisible();
  await window.keyboard.press("Escape");
  await expect.poll(() => menuWhole(window)).toBe(true);
  const split = await splitOf(window);
  expect(split.note).toBeGreaterThanOrEqual(split.page - 2);
}

async function closePage(window: Page): Promise<void> {
  await pointAndClick(
    window,
    window.getByRole("tab", { name: "Tides", exact: true }).locator("..").getByTestId("tab-close"),
  );
  await expect(window.getByTestId("viewer")).toHaveCount(0);
}

async function screenshot(window: Page, name: string): Promise<void> {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (folder) await window.screenshot({ path: join(folder, `${name}.png`) });
}

for (const language of ["en", "zh-CN"] as const) {
  for (const folds of [true, false] as const) {
    const width = folds ? 1200 : 1440;
    test(`a Citation's page ${folds ? "folds the assistant" : "leaves the assistant open"} at ${width}px (${language})`, async () => {
      const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
      await dismissChatSetup(window);
      await useLocalChatModel(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, width, 900);
      await draftCiting(window);
      if (folds) await setSidebarShown(window, false);

      await pointAndClick(window, editorOf(window).getByTestId("citation-chip"));
      await expect(window.getByTestId("viewer-title")).toHaveText("Tides");

      if (folds) {
        await expect(assistantOf(window)).toHaveAttribute("data-folded", "true");
        await expect(window.getByTestId("assistant-rail")).toBeVisible();
      } else {
        await expect(assistantOf(window)).not.toHaveAttribute("data-folded");
        await expect(assistantOf(window)).toBeVisible();
      }
      // The Note and the page keep their even split, each at least the width a Note is written at.
      await expect
        .poll(async () => {
          const split = await splitOf(window);
          return Math.abs(split.note - split.page);
        })
        .toBeLessThanOrEqual(2);
      const split = await splitOf(window);
      expect(split.note).toBeGreaterThanOrEqual(480);
      expect(split.page).toBeGreaterThanOrEqual(480);
      await motionSettled(window);
      await screenshot(
        window,
        `assistant-yields-${folds ? "folded" : "open"}-${language}-${width}`,
      );
      await app.close();
    });
  }

  test(`with the sidebar shown at 1200px a Citation opens its card and Open the page opens a tab in the same group (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
    await dismissChatSetup(window);
    await useLocalChatModel(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1200, 900);
    await draftCiting(window);
    await expect(window.getByTestId("sidebar")).toBeVisible();

    await pointAndClick(window, editorOf(window).getByTestId("citation-chip"));
    const card = window.getByTestId("citation-card");
    await expect(card).toBeVisible();
    await expect(window.getByTestId("viewer")).toHaveCount(0);
    await expect(window.getByTestId("sidebar")).toBeVisible();
    await expect(assistantOf(window)).not.toHaveAttribute("data-folded");
    await expect(assistantOf(window)).toBeVisible();

    await pointAndClick(window, card.getByTestId("citation-open"));
    await expect(window.getByTestId("viewer-title")).toHaveText("Tides");
    await expect(window.getByTestId("tab-group")).toHaveCount(1);
    await expect(window.getByRole("tab", { name: "Tides", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(window.getByRole("tab", { name: "Draft", exact: true })).toBeVisible();
    await expect(window.getByTestId("sidebar")).toBeVisible();
    await expect(assistantOf(window)).not.toHaveAttribute("data-folded");
    await expect(assistantOf(window)).toBeVisible();
    await app.close();
  });

  test(`a Citation clicked in the assistant at 1200px leaves it open, its Answer in view, beside the Note and the page (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
    await dismissChatSetup(window);
    await useLocalChatModel(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1200, 900);
    const answer = await draftCiting(window);
    await setSidebarShown(window, false);
    await motionSettled(window);
    await screenshot(window, `assistant-yields-before-click-${language}-1200`);

    await pointAndClick(window, answer.getByTestId("citation-chip").first());
    await expect(window.getByTestId("viewer-title")).toHaveText("Tides");
    await expect(
      window.getByTestId("viewer").locator("[data-quote-highlight]").first(),
    ).toBeVisible();
    // The User is reading in the assistant: it stays open, with the Answer and its Citation's card,
    // and the Note and the page share what is left evenly.
    await expect(assistantOf(window)).not.toHaveAttribute("data-folded");
    const split = await splitOf(window);
    expect(Math.abs(split.note - split.page)).toBeLessThanOrEqual(2);
    await expect(answer).toBeInViewport();
    await expect(window.getByTestId("citation-card")).toBeVisible();
    await motionSettled(window);
    await screenshot(window, `assistant-yields-from-assistant-${language}-1200`);
    await app.close();
  });

  test(`the assistant comes back by itself with the same thread and scroll (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
    await dismissChatSetup(window);
    await useLocalChatModel(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1200, 560);
    const first = await draftCiting(window);
    await setSidebarShown(window, false);
    // More Answers, so the thread scrolls in this short window.
    await askInAssistant(window, "What raises the tides?");
    await askInAssistant(window, "When are spring tides highest?");
    const last = await askInAssistant(window, "Where do the two bulges come from?");
    const answers = assistantOf(window).getByTestId("assistant-answer");
    const count = await answers.count();
    expect(count).toBe(4);

    const thread = window.getByTestId("assistant-thread");
    await thread.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect.poll(() => thread.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    const scrolled = await thread.evaluate((element) => element.scrollTop);

    // A Citation clicked in the Note: its page opens, the quote washed, and the assistant folds.
    const chip = editorOf(window).getByTestId("citation-chip").first();
    await pointAndClick(window, chip);
    await expect(window.getByTestId("viewer-title")).toHaveText("Tides");
    await expect(
      window.getByTestId("viewer").locator("[data-quote-highlight]").first(),
    ).toBeVisible();
    await expect(assistantOf(window)).toHaveAttribute("data-folded", "true");
    await screenshot(window, `assistant-yields-citation-folded-${language}`);

    // Closing the page brings it back as it was.
    await closePage(window);
    await expect(assistantOf(window)).not.toHaveAttribute("data-folded");
    await expect(answers).toHaveCount(count);
    await expect.poll(() => thread.evaluate((element) => element.scrollTop)).toBe(scrolled);
    await expect(first).toBeVisible();
    await expect(last).toBeInViewport();
    await motionSettled(window);
    await screenshot(window, `assistant-yields-restored-${language}`);
    await app.close();
  });

  test(`the User's own fold and unfold win, and a reopen keeps the page's toolbar whole (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
    await dismissChatSetup(window);
    await useLocalChatModel(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1280, 760);
    await draftCiting(window);
    await setSidebarShown(window, false);

    // A Citation in the Note folds it.
    await pointAndClick(window, editorOf(window).getByTestId("citation-chip"));
    await expect(window.getByTestId("viewer-title")).toHaveText("Tides");
    await expect(assistantOf(window)).toHaveAttribute("data-folded", "true");

    // The User unfolds it: the page gives the Note no share its toolbar can't spare.
    await unfoldBesidePage(window);
    await screenshot(window, `assistant-yields-user-unfolded-${language}`);

    // Closing the page leaves the assistant as the User left it.
    await closePage(window);
    await motionSettled(window);
    await expect(assistantOf(window)).not.toHaveAttribute("data-folded");

    // The User folds it; a Citation's page opens and the assistant stays folded, then after it too.
    await pointAndClick(window, window.getByTestId("assistant-fold"));
    await expect(assistantOf(window)).toHaveAttribute("data-folded", "true");
    await pointAndClick(window, editorOf(window).getByTestId("citation-chip"));
    await expect(window.getByTestId("viewer-title")).toHaveText("Tides");
    await expect(assistantOf(window)).toHaveAttribute("data-folded", "true");
    await closePage(window);
    await motionSettled(window);
    await expect(assistantOf(window)).toHaveAttribute("data-folded", "true");

    // Folded by the User, not by the page, and reopened while the page shows: the same.
    await pointAndClick(window, editorOf(window).getByTestId("citation-chip"));
    await expect(window.getByTestId("viewer-title")).toHaveText("Tides");
    await expect(assistantOf(window)).toHaveAttribute("data-folded", "true");
    await unfoldBesidePage(window);
    await app.close();
  });

  test(`a reopen at 1280px gives the page the narrower share, its toolbar whole (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
    await dismissChatSetup(window);
    await useLocalChatModel(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1280, 760);
    await draftCiting(window);
    await setSidebarShown(window, false);

    await pointAndClick(window, editorOf(window).getByTestId("citation-chip"));
    await expect(window.getByTestId("viewer-title")).toHaveText("Tides");
    await expect(assistantOf(window)).toHaveAttribute("data-folded", "true");
    await unfoldBesidePage(window);
    await expect
      .poll(async () => {
        const split = await splitOf(window);
        return split.note - split.page;
      })
      .toBeGreaterThan(2);
    await motionSettled(window);
    expect(await menuWhole(window)).toBe(true);
    await screenshot(window, `assistant-yields-user-unfolded-${language}-1280`);
    await app.close();
  });
}
