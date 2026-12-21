import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  exportFromMenu,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  openDocumentAt,
  removeDataFolder,
  renameInTab,
  setLanguage,
  useOutputLocation as setOutputLocation,
  setSidebarShown,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

/*
 * Layout smoke specs for first-hour alpha.10 fixes (#4853):
 * - Item 2: picture file input stays out of layout and cleans up on cancel.
 * - Item 3: first-run setup steps fit at 900x560 in EN and ZH with nothing clipped in half at rest,
 *   and scroll inside the step body above the fixed foot when taller.
 * - Item 4: Export Saved toast and UndoPill stand above Note and slide deck feet with zero overlap.
 */

const DECK_FIXTURE = join(__dirname, "../tests/fixtures/formats/Quarterly Research Update.pptx");

let dataDir: string;
let sources: string;
let outDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
  outDir = await createDataFolder();
});

test.afterEach(async () => {
  for (const dir of [dataDir, sources, outDir]) await removeDataFolder(dir);
});

const boxOf = async (locator: Locator) => {
  const box = await locator.boundingBox();
  if (!box) throw new Error("Expected element to have a bounding box.");
  return box;
};

/** Controls inside `setup-body` that are partially cut off across its bottom edge at rest. */
async function clippedInSetupBody(window: Page): Promise<string[]> {
  return window.evaluate(() => {
    const body = document.querySelector<HTMLElement>('[data-testid="setup-body"]');
    if (!body) throw new Error("Missing setup-body.");
    const edge = body.getBoundingClientRect();
    const clipped: string[] = [];
    for (const el of body.querySelectorAll<HTMLElement>("input, select, button, label")) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (rect.top < edge.bottom - 1 && rect.bottom > edge.bottom + 1) {
        clipped.push(el.dataset.testid ?? el.tagName.toLowerCase());
      }
    }
    return clipped;
  });
}

// protects=#4853 item 2: choosing a picture via "/" never appends a visible layout-taking <input type="file"> or shifts the window, and cancelling removes it; fails_when=the input takes layout height or stays in document.body after cancel
test("item 2: picture file input stays out of layout and cleans up on cancel", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1280, 800);
    await dismissChatSetup(window);
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    await editor.click();

    // Prevent the native OS dialog from blocking while checking the attached input element.
    const result = await window.evaluate(() => {
      const beforeScrollHeight = document.body.scrollHeight;
      const beforeClientHeight = document.documentElement.clientHeight;
      const origClick = HTMLInputElement.prototype.click;
      type Captured = {
        display: string;
        hidden: boolean;
        width: number;
        height: number;
        duringScrollHeight: number;
        duringClientHeight: number;
        presentBeforeCancel: boolean;
        presentAfterCancel: boolean;
      };
      const results: Captured[] = [];
      HTMLInputElement.prototype.click = function () {
        if (this.type === "file") {
          const rect = this.getBoundingClientRect();
          const presentBeforeCancel = document.body.contains(this);
          const duringScrollHeight = document.body.scrollHeight;
          const duringClientHeight = document.documentElement.clientHeight;
          const display = getComputedStyle(this).display;
          const hidden = this.hidden === true;
          this.dispatchEvent(new Event("cancel"));
          results.push({
            display,
            hidden,
            width: rect.width,
            height: rect.height,
            duringScrollHeight,
            duringClientHeight,
            presentBeforeCancel,
            presentAfterCancel: document.body.contains(this),
          });
          return;
        }
        return origClick.call(this);
      };
      try {
        const dom = document.querySelector<HTMLElement>('[data-testid="mind-editor"]');
        const ed = (dom as unknown as { editor?: { commands: { choosePicture(): void } } })?.editor;
        if (!ed) throw new Error("Missing editor instance.");
        ed.commands.choosePicture();
      } finally {
        HTMLInputElement.prototype.click = origClick;
      }
      return { beforeScrollHeight, beforeClientHeight, captured: results[0] ?? null };
    });

    expect(result.captured).not.toBeNull();
    expect(result.captured?.display).toBe("none");
    expect(result.captured?.hidden).toBe(true);
    expect(result.captured?.width).toBe(0);
    expect(result.captured?.height).toBe(0);
    expect(result.captured?.duringScrollHeight).toBe(result.beforeScrollHeight);
    expect(result.captured?.duringClientHeight).toBe(result.beforeClientHeight);
    expect(result.captured?.presentBeforeCancel).toBe(true);
    expect(result.captured?.presentAfterCancel).toBe(false);
  } finally {
    await app.close();
  }
});

// protects=#4853 item 3: at 900x560 in EN and ZH, all three first-run steps (Work, AI, Meetings) keep the foot fixed below the scrolling body with nothing cut in half at rest, and body scrolls inside itself when expanded; fails_when=a control is clipped in half at rest or the foot overlaps the body
for (const language of ["en", "zh-CN"] as const) {
  test(`item 3: first-run setup fits 900x560 cleanly across all steps (${language})`, async () => {
    test.setTimeout(120_000);
    const { app, window } = await launchApp(dataDir, { firstRunSetup: true });
    try {
      await setWindowSize(app, window, 900, 560);
      await acceptPlainTextKeys(window);
      await window.evaluate(
        (chosen) =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
            user: { language: chosen },
          }),
        language,
      );

      const panel = window.getByTestId("setup-panel");
      const body = window.getByTestId("setup-body");
      const foot = window.getByTestId("setup-foot");

      const assertStepClean = async (stepName: string) => {
        await expect(panel).toHaveAttribute("data-step", stepName, { timeout: 15_000 });
        await motionSettled(window);
        const bodyBox = await boxOf(body);
        const footBox = await boxOf(foot);
        expect(footBox.y + footBox.height, `${stepName} foot inside 560px`).toBeLessThanOrEqual(
          560 + 1,
        );
        expect(bodyBox.y + bodyBox.height, `${stepName} body above foot`).toBeLessThanOrEqual(
          footBox.y + 1,
        );
        expect(await clippedInSetupBody(window), `${stepName} clipped controls`).toEqual([]);
      };

      // Step 1: Work — pick Meetings and reach Continue (setup-next) using the keyboard alone at 900x560.
      await assertStepClean("work");
      const meetingsChoice = panel.locator('[data-testid="setup-work"][data-value="meetings"]');
      await meetingsChoice.focus();
      await window.keyboard.press("Space");
      const nextBtn = panel.getByTestId("setup-next");
      let reachedContinue = false;
      for (let i = 0; i < 20; i += 1) {
        if (await nextBtn.evaluate((el) => document.activeElement === el)) {
          reachedContinue = true;
          break;
        }
        await window.keyboard.press("Tab");
      }
      expect(reachedContinue, `Continue reachable by keyboard (${language})`).toBe(true);
      await window.keyboard.press("Enter");

      // Step 2: Your AI.
      await assertStepClean("ai");
      await panel.getByTestId("setup-skip").click();

      // Step 3: Meetings — wait for transcription services so the cloud service + key box render.
      await expect(panel.getByTestId("setup-transcription-service")).toBeVisible({
        timeout: 15_000,
      });
      await assertStepClean("meetings");

      // Typing a key + unfolding Details makes the body taller: it scrolls inside itself above the fixed foot.
      await panel.getByTestId("setup-transcription-key").fill("test-key-123456");
      await panel.getByTestId("setup-transcription-details").click();
      await expect(panel.getByTestId("setup-transcription-sends")).toBeVisible();
      await expect.poll(() => body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      await expect(foot).toHaveAttribute("data-stuck", "true");
      const footAfter = await boxOf(foot);
      expect(footAfter.y + footAfter.height).toBeLessThanOrEqual(560 + 1);
    } finally {
      await app.close();
    }
  });
}

// protects=#4853 item 4: Export Saved toast stands above the Note's Asking needs your AI footer with zero overlap; fails_when=the Saved toast covers note-foot-ask
test("item 4a: Export Saved toast stands above Note foot", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir);
  try {
    await setWindowSize(app, window, 1280, 800);
    await dismissChatSetup(window);
    await setOutputLocation(window, outDir);
    await setLanguage(window, "en");

    await newMind(window);
    await nameMind(window, "Export Toast Foot Check");
    const editor = window.getByTestId("mind-editor");
    await editor.click();
    await window.keyboard.type("Spring tides arrive twice a month.");
    const noteFoot = window.getByTestId("note-foot-ask");
    await expect(noteFoot).toBeVisible();

    await exportFromMenu(window, "docx");
    const toast = window.getByTestId("export-result");
    await expect(toast).toHaveAttribute("data-state", "saved", { timeout: 30_000 });
    await motionSettled(window);
    const toastBox = await boxOf(toast);
    const noteFootBox = await boxOf(noteFoot);
    expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(noteFootBox.y);
  } finally {
    await app.close();
  }
});

// protects=#4853 item 4: in split view with the sidebar hidden, UndoPill stands above a slide deck's Ask box with zero overlap; fails_when=UndoPill covers DeckAskBox
test("item 4b: UndoPill stands above slide deck Ask box in split view", async () => {
  test.setTimeout(180_000);
  await copyFile(DECK_FIXTURE, join(sources, "Quarterly Research Update.pptx"));
  const { app, window } = await launchWithOwnAi(dataDir);
  try {
    await setWindowSize(app, window, 1280, 800);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setLanguage(window, "en");

    await addDocuments(window, [join(sources, "Quarterly Research Update.pptx")]);
    await window.keyboard.press("Escape");
    // Open the deck first (group 1, bottom-left where UndoPill anchors), then a Note beside it.
    await openDocumentAt(window, {
      documentId: await documentIdOf(window, "Quarterly Research Update"),
    });
    const deckFootInner = window.locator("[data-deck-ask-foot] .viewer-deck-foot-inner");
    await expect(deckFootInner).toBeVisible({ timeout: 30_000 });

    await newMind(window);
    await nameMind(window, "Deck Split Note");
    await window.keyboard.press("ControlOrMeta+Alt+Backslash");
    await expect(window.getByTestId("tab-group")).toHaveCount(2);
    // Keep the deck active in group 1 (left) while group 2 (right) holds the Note.
    await window
      .getByTestId("tab-group")
      .first()
      .getByRole("tab", { name: /Quarterly Research Update/ })
      .click();
    await expect(deckFootInner).toBeVisible();
    await motionSettled(window);

    if ((await window.getByTestId("sidebar-toggle").getAttribute("aria-expanded")) === "true") {
      await setSidebarShown(window, false);
    }
    await expect(window.getByTestId("sidebar-toggle")).toHaveAttribute("aria-expanded", "false");
    await motionSettled(window);

    // Rename the Note tab in group 2 to raise UndoPill at the bottom-left over group 1's deck.
    await window.getByTestId("tab-group").nth(1).getByTestId("mind-tab").first().click();
    await renameInTab(window, "Deck Split Note Renamed");
    const pill = window.getByTestId("undo-pill");
    await expect(pill).toBeVisible();
    await motionSettled(window);

    const pillBox = await boxOf(pill);
    const deckBox = await boxOf(deckFootInner);
    const overlapsDeck =
      pillBox.x < deckBox.x + deckBox.width &&
      deckBox.x < pillBox.x + pillBox.width &&
      pillBox.y < deckBox.y + deckBox.height &&
      deckBox.y < pillBox.y + pillBox.height;
    expect(overlapsDeck).toBe(false);
    expect(pillBox.y + pillBox.height).toBeLessThanOrEqual(deckBox.y + 1);
  } finally {
    await app.close();
  }
});
