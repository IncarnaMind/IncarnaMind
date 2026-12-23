import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import { buildPdf } from "../tests/helpers/pdf";
import { paragraph, wordFile } from "../tests/helpers/word";
import { openDocumentFromAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim } from "./ownAiStandIn";

/*
 * Checking a Word draft on an ordinary office laptop: small windows, the app's zoom at 150%, the
 * keyboard alone, and Windows' contrast themes.
 */

const TIDES = buildPdf([
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
]);

const DRAFT = wordFile({
  body: [
    paragraph("Harbour report", { style: "Heading1" }),
    paragraph("Harbours publish the times of high water every 6 months."),
    paragraph("Penguins nest on the harbour cliffs."),
  ].join(""),
});

const LOOK = { en: "2 need a look", "zh-CN": "需要留意 2 处" } as const;

let folders: string[];
test.beforeEach(async () => {
  folders = await Promise.all(Array.from({ length: 4 }, () => createDataFolder()));
});
test.afterEach(async () => {
  await Promise.all(folders.map((each) => removeDataFolder(each)));
});

async function zoom(app: ElectronApplication, window: Page, factor: number, width: number) {
  await (await app.browserWindow(window)).evaluate(
    (win, to) => win.webContents.setZoomFactor(to),
    factor,
  );
  await expect
    .poll(() => window.evaluate((to) => Math.abs(innerWidth - to), width))
    .toBeLessThanOrEqual(1);
}

/** The app with a Word draft and its source, the draft open and checked by keyboard. */
async function checkedDraft(language: "en" | "zh-CN") {
  const [dataDir = "", sources = "", bin = "", scenario = ""] = folders;
  const files = { "Tides.pdf": TIDES, "Harbour report.docx": DRAFT };
  for (const [name, bytes] of Object.entries(files)) await writeFile(join(sources, name), bytes);
  const { app, window } = await launchApp(dataDir, {
    ownAi: await installOwnAiDriverShim(bin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  await dismissChatSetup(window);
  await setLanguage(window, language);
  await connectOwnAiStandIn(window);
  await addDocuments(
    window,
    Object.keys(files).map((name) => join(sources, name)),
  );
  await openDocumentFromAll(window, "Harbour report");
  const place = window.getByTestId("file-check");
  const said = place.getByTestId("note-check-said");
  await expect(said).toBeEmpty();
  await place.getByTestId("note-check").press("Enter");
  await expect(said).toContainText(LOOK[language], { timeout: 30_000 });
  await window.getByTestId("file-check-item").first().press("Enter");
  return { app, window, check: place.getByTestId("note-check") };
}

const box = async (each: Locator) => {
  const { x, y, width, height } = (await each.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  return { left: x, top: y, right: x + width, bottom: y + height };
};

for (const language of ["en", "zh-CN"] as const) {
  // protects=the results of a checked Word file can be gone through by keyboard in a small window
  // at 150%, a screen reader hears what the check found, and a contrast theme leaves the page
  // readable; fails_when=Next is out of sight in the card, the focus falls to the page body after
  // Escape or after the source opens, nothing announces the end of a run, or the page's ink takes
  // the theme's colour; no_claim=a real screen reader, a real contrast theme on Windows.
  test(`a Word draft checked by keyboard in a small window at 150% (${language})`, async () => {
    const { app, window, check } = await checkedDraft(language);
    try {
      const card = window.getByTestId("claim-card");
      const next = card.getByTestId("claim-next");
      await expect(next).toBeFocused();
      await setWindowSize(app, window, 900, 560);
      await zoom(app, window, 1.5, 600);
      await expect(next).toBeInViewport({ ratio: 1 });
      const mark = window.getByTestId("claim-mark").first();
      await next.press("Escape");
      await expect(card).toBeHidden();
      await expect(mark).toBeFocused();

      await mark.press("Enter");
      await card.getByTestId("claim-open-quote").first().press("Enter");
      await expect(window.getByTestId("document-tab").filter({ hasText: "Tides" })).toBeVisible();
      await expect(window.locator("body")).not.toBeFocused();

      await openDocumentFromAll(window, "Harbour report");
      await window.emulateMedia({ colorScheme: "dark", forcedColors: "active" });
      const page = window.locator(".docx-view section.docx").first();
      await expect(page).toHaveCSS("background-color", "rgb(255, 255, 255)");
      await expect(page.getByText("Penguins nest on the harbour cliffs.")).not.toHaveCSS(
        "color",
        "rgb(255, 255, 255)",
      );
      await expect(check).not.toHaveCSS("border-top-width", "0px");
    } finally {
      await app.close();
    }
  });

  // protects=at the width of a laptop at 125%, the source a result quotes and the checked file share
  // the window, with the card on neither the source nor its own sentence, and at 640 × 460 a file, a
  // Note, their Check, a result, Settings and a recording are all in reach; fails_when=the sidebar keeps its room
  // beside the two, the card crosses into the source or over the sentence, the sidebar stays away
  // once the source closes, a control is cut off, a menu stays outside the window as it shrinks, a long
  // question pushes the Transcript's buttons out, or the focus is lost, or moves unnamed, after Stop or Write notes from the keyboard; no_claim=zoom on top of the smallest window.
  test(`a source beside the checked draft, then the smallest window (${language})`, async () => {
    const { app, window, check } = await checkedDraft(language);
    try {
      const card = window.getByTestId("claim-card");
      const workbench = window.getByTestId("workbench");
      await setWindowSize(app, window, 1093, 566);
      await expect(workbench).not.toHaveAttribute("data-sidebar-hidden", "true");
      await card.getByTestId("claim-open-quote").first().press("Enter");
      const halves = window.getByTestId("tab-group");
      await expect(halves).toHaveCount(2);
      await expect(workbench).toHaveAttribute("data-sidebar-hidden", "true");
      await expect(card).toBeHidden();
      const mark = window.getByTestId("claim-mark").first();
      await mark.press("Enter");
      await expect(card.getByTestId("claim-next")).toBeInViewport({ ratio: 1 });
      const sentence = window.locator(
        `[data-file-check~="${await mark.getAttribute("data-claim")}"]`,
      );
      await expect(async () => {
        const [shown, source, words] = [
          await box(card),
          await box(halves.first()),
          await box(sentence.first()),
        ];
        expect(shown.left).toBeGreaterThanOrEqual(source.right);
        expect(shown.top >= words.bottom - 1 || shown.bottom <= words.top + 1).toBe(true);
      }).toPass();
      await window.keyboard.press("Escape");
      const source = window.getByTestId("document-tab").filter({ hasText: "Tides" });
      await source.locator("..").getByTestId("tab-close").click();
      await expect(halves).toHaveCount(1);
      await expect(workbench).not.toHaveAttribute("data-sidebar-hidden", "true");

      await setWindowSize(app, window, 640, 460);
      await expect(check).toBeInViewport({ ratio: 1 });
      await mark.press("Enter");
      await expect(card.getByTestId("claim-next")).toBeInViewport({ ratio: 1 });
      await expect(card.getByTestId("claim-badge")).toBeInViewport({ ratio: 1 });
      await window.keyboard.press("Escape");
      await window.getByTestId("sidebar-footer").getByRole("button").first().click();
      await window.getByTestId("settings-nav-privacy").click();
      await expect(window.getByTestId("settings-close")).toBeInViewport({ ratio: 1 });
      await window.keyboard.press("Escape");
      await window.getByTestId("new-tab").click();
      await expect(window.getByTestId("mind-editor")).toBeFocused();
      await window.keyboard.type("Harbours publish the times of high water.");
      for (const control of ["note-check", "note-ask-input", "page-menu"]) {
        await expect(window.getByTestId(control).last()).toBeInViewport({ ratio: 1 });
      }

      await setWindowSize(app, window, 1093, 566);
      await window.getByTestId("page-menu").last().click();
      const rows = window.locator('[role="menu"]:popover-open [role^="menuitem"]');
      await expect(rows.first()).toBeInViewport({ ratio: 1 });
      await setWindowSize(app, window, 640, 460);
      await expect(async () => {
        const menu = await box(window.locator('[role="menu"]:popover-open'));
        expect(menu.left).toBeGreaterThanOrEqual(0);
        expect(menu.right).toBeLessThanOrEqual(640);
        expect(menu.bottom).toBeLessThanOrEqual(460);
      }).toPass();
      await window.keyboard.press("Escape");
      await expect(rows).toHaveCount(0);

      const recorder = await recordMeeting(window);
      const chip = window.getByTestId("note-ask-scope-chip");
      await expect(chip.getByTestId("note-ask-scope-remove")).toBeInViewport({ ratio: 1 });
      const askBox = await box(window.getByTestId("note-ask-box"));
      expect((await box(chip)).right).toBeLessThan(askBox.right);
      await expect(recorder.getByTestId("meeting-foot-stop")).toBeInViewport({ ratio: 1 });
      const transcript = recorder.getByTestId("meeting-foot-transcript");
      await transcript.press("Enter");
      const input = window.getByTestId("note-ask-input");
      await input.fill("What was decided about the harbour, and who takes it on? ".repeat(6));
      const sheet = window.getByTestId("meeting-sheet");
      for (const control of ["hide", "pause", "more"]) {
        await expect(sheet.getByTestId(`meeting-sheet-${control}`)).toBeInViewport({ ratio: 1 });
      }
      await input.fill("");
      await recorder.getByTestId("meeting-foot-stop").press("Enter");
      await expect(recorder).toHaveAttribute("data-status", "stopped");
      await expect(transcript).toBeFocused();
      const tooltip = window.getByRole("tooltip");
      const name = (await transcript.getAttribute("aria-label")) ?? "";
      await expect(tooltip).toHaveText(name);
      await window.getByTestId("meeting-write-notes").press("Enter");
      await expect(window.getByTestId("meeting-write-notes")).toHaveCount(0);
      await expect(transcript).toBeFocused();
    } finally {
      await app.close();
    }
  });
}
