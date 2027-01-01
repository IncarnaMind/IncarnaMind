import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import { createFakeCalendars } from "../tests/helpers/fakeCalendars";
import { paragraph, wordFile } from "../tests/helpers/word";
import { auditAccessibilityTree, inspectFocus } from "./a11yAudit";
import { openAll, openDocumentFromAll } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  interceptOpenDialog,
  launchApp,
  noteCheck,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  showCountWhileWriting,
  showSettingsPage,
} from "./app";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiScenario } from "./ownAiStandIn";
import { calendarsOf, makeLibrary, type Places, Walk } from "./stress/walkEngine";

const TIDES = {
  en: wordFile({
    body: [
      paragraph("Harbour times", { style: "Heading1" }),
      paragraph("Harbours publish the times of high water every 12 months."),
      paragraph("Spring tides occur at new moon and full moon."),
    ].join(""),
  }),
  "zh-CN": wordFile({
    body: [
      paragraph("港口潮汐表", { style: "Heading1" }),
      paragraph("港口每 12 个月公布一次高潮时间。"),
      paragraph("春潮发生在新月和满月。"),
    ].join(""),
  }),
} as const;

const DRAFT = {
  en: wordFile({
    body: [
      paragraph("Harbour report", { style: "Heading1" }),
      paragraph("Harbours publish the times of high water every 6 months."),
      paragraph("Spring tides occur at new moon and full moon."),
    ].join(""),
  }),
  "zh-CN": wordFile({
    body: [
      paragraph("港口报告", { style: "Heading1" }),
      paragraph("港口每 6 个月公布一次高潮时间。"),
      paragraph("春潮发生在新月和满月。"),
    ].join(""),
  }),
} as const;

const NOTE_TEXT = {
  en: {
    title: "Harbour check note",
    contradicted: "Harbours publish the times of high water every 6 months.",
    corrected: "Harbours publish the times of high water every 12 months.",
    ask: "Summarize the harbour schedule.",
    reply: "High water times are published every 12 months.",
    searchQuery: "Tides",
  },
  "zh-CN": {
    title: "港口核对笔记",
    contradicted: "港口每 6 个月公布一次高潮时间。",
    corrected: "港口每 12 个月公布一次高潮时间。",
    ask: "总结港口潮汐安排。",
    reply: "港口每 12 个月公布一次高潮时间。",
    searchQuery: "Tides",
  },
} as const;

let folders: string[];
test.beforeEach(async () => {
  folders = await Promise.all(Array.from({ length: 6 }, () => createDataFolder()));
});
test.afterEach(async () => {
  await Promise.all(folders.map((each) => removeDataFolder(each)));
});

async function setZoom(app: ElectronApplication, window: Page, factor: number, width: number) {
  await (await app.browserWindow(window)).evaluate(
    (win, to) => win.webContents.setZoomFactor(to),
    factor,
  );
  await expect
    .poll(() => window.evaluate((to) => Math.abs(innerWidth - to), width))
    .toBeLessThanOrEqual(2);
}

/** Runs a command through ⌘K using keyboard only, and audits the palette's AX tree while open. */
async function keyboardCommand(window: Page, query: string, label: string): Promise<void> {
  await window.keyboard.press("ControlOrMeta+k");
  const palette = window.getByTestId("palette");
  await expect(palette).toBeVisible();
  const axFaults = await auditAccessibilityTree(window);
  expect(axFaults, `AX tree faults in palette (${label})`).toEqual([]);
  await window.keyboard.type(query);
  await expect(palette.getByTestId("palette-item").first()).toBeVisible({ timeout: 10_000 });
  await window.keyboard.press("Enter");
  await expect(palette).toBeHidden();
}

/** Asserts every visible interactive control in an open layer is reachable (in view or scrollable). */
async function expectLayerControlsReachable(window: Page, where: string): Promise<void> {
  const unreachable = await window.evaluate(() => {
    const LAYERS =
      'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [popover]:popover-open';
    const CONTROLS =
      'button, a[href], input, textarea, select, summary, [role="button"], [role^="menuitem"], [role="option"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"]';
    const layers = [...document.querySelectorAll<HTMLElement>(LAYERS)].filter(
      (each) =>
        each.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !each.inert,
    );
    const top = layers.at(-1);
    if (!top) return [];
    const bad: string[] = [];
    const topRect = top.getBoundingClientRect();
    for (const el of top.querySelectorAll<HTMLElement>(CONTROLS)) {
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      if ((el as HTMLButtonElement).disabled || el.closest('[aria-disabled="true"]')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      const inView =
        rect.left >= -2 &&
        rect.right <= innerWidth + 2 &&
        rect.top >= -2 &&
        rect.bottom <= innerHeight + 2;
      if (inView) continue;
      // Check whether a scrollable ancestor inside the layer (or the layer itself) can reach it.
      let canScrollY = false;
      let canScrollX = false;
      for (let up: HTMLElement | null = el.parentElement; up; up = up.parentElement) {
        const style = getComputedStyle(up);
        if (/auto|scroll/.test(style.overflowY) && up.scrollHeight > up.clientHeight + 1) {
          canScrollY = true;
        }
        if (/auto|scroll/.test(style.overflowX) && up.scrollWidth > up.clientWidth + 1) {
          canScrollX = true;
        }
        if (up === top) break;
      }
      const needsY = rect.top < -2 || rect.bottom > innerHeight + 2;
      const needsX = rect.left < -2 || rect.right > innerWidth + 2;
      if ((needsY && !canScrollY) || (needsX && !canScrollX)) {
        const id = el.closest("[data-testid]")?.getAttribute("data-testid") ?? el.tagName;
        bad.push(
          `${id} (${Math.round(rect.left)},${Math.round(rect.top)}..${Math.round(rect.right)},${Math.round(rect.bottom)} in ${innerWidth}x${innerHeight}, layer ${Math.round(topRect.width)}x${Math.round(topRect.height)})`,
        );
      }
    }
    return bad;
  });
  expect(unreachable, `unreachable controls in open layer (${where})`).toEqual([]);
}

for (const language of ["en", "zh-CN"] as const) {
  test(`whole tasks by keyboard alone and Chromium AX tree audit (${language})`, async () => {
    test.setTimeout(180_000);
    const [dataDir = "", sources = "", bin = "", scenario = ""] = folders;
    const tidesPath = join(sources, "Tides.docx");
    await writeFile(tidesPath, TIDES[language]);
    const copy = NOTE_TEXT[language];

    const { app, window } = await launchApp(dataDir, {
      ownAi: await installOwnAiDriverShim(bin),
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    try {
      await setWindowSize(app, window, 1280, 800);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);

      // Audit initial screen AX tree.
      expect(await auditAccessibilityTree(window), "AX tree on initial screen").toEqual([]);

      // 1. Add a file by keyboard alone (⌘K -> Add files…).
      await interceptOpenDialog(app, tidesPath);
      await keyboardCommand(window, translate(language, "sidebar.plus.addDocuments"), "add files");
      await expect
        .poll(
          async () =>
            window.evaluate(async () => {
              const core = (
                globalThis as unknown as {
                  incarnamind: { listDocuments(): Promise<{ status: string }[]> };
                }
              ).incarnamind;
              const docs = await core.listDocuments();
              return docs.length > 0 && docs.every((doc) => doc.status === "ready");
            }),
          { timeout: 30_000 },
        )
        .toBe(true);

      // 2. Write in a Note by keyboard alone (⌘N).
      await window.keyboard.press("ControlOrMeta+n");
      const editor = window.getByTestId("mind-editor").last();
      await expect(editor).toBeVisible();
      await expect(editor).toBeFocused();
      await window.keyboard.type(copy.title);
      await window.keyboard.press("Enter");
      await window.keyboard.type(copy.contradicted);
      await expect(editor).toContainText(copy.contradicted);

      // Focus check while writing.
      const editFocus = await inspectFocus(window);
      expect(editFocus.onBody).toBe(false);
      expect(editFocus.visible && editFocus.inViewport && editFocus.hasRing).toBe(true);

      // 3. Ask the AI by keyboard alone (⌘J -> Note ask input -> Enter).
      await writeOwnAiScenario(scenario, {
        mode: "cite-script",
        target: "reply",
        entries: [],
        reply: copy.reply,
      });
      await window.keyboard.press("ControlOrMeta+j");
      const askInput = window.getByTestId("note-ask-input").last();
      await expect(askInput).toBeFocused();
      await window.keyboard.type(copy.ask);
      await window.keyboard.press("Enter");
      await expect(window.getByTestId("note-ask-pill-open").last()).toContainText(copy.reply, {
        timeout: 30_000,
      });
      expect(await auditAccessibilityTree(window), "AX tree after asking AI").toEqual([]);

      // 4. Run a check by keyboard alone and verify Check button progress + end announcement in AX tree.
      const checkBtn = noteCheck(window);
      const checkSaid = window.getByTestId("note-check-said").last();
      await expect(checkSaid).toBeEmpty();
      const holdFile = join(scenario, "hold-check");
      await writeFile(holdFile, "hold");
      await writeOwnAiScenario(scenario, { holdFile });
      try {
        await keyboardCommand(window, translate(language, "mindCheck.command"), "run check");
        await expect(checkBtn).toHaveAttribute("data-state", "checking", { timeout: 15_000 });
        const progressLabel = (await checkBtn.innerText()).trim();
        expect(progressLabel, "Check button must announce progress while checking").toMatch(
          language === "zh-CN" ? /核对/ : /Checking/i,
        );
        expect(await auditAccessibilityTree(window), "AX tree while checking").toEqual([]);
      } finally {
        await rm(holdFile, { force: true });
      }
      await expect(checkSaid).not.toBeEmpty({ timeout: 30_000 });
      const mark = window.locator('[data-testid="claim-mark"][data-check="contradicted"]').first();
      await expect(mark).toBeVisible({ timeout: 30_000 });

      // Verify mark accessible name, Check button name, and status live region in Chromium AX tree.
      const markLabel = (await mark.getAttribute("aria-label")) ?? "";
      expect(markLabel.length, "claim mark must have a descriptive aria-label").toBeGreaterThan(5);
      const checkLabel =
        (await checkBtn.getAttribute("aria-label")) || (await checkBtn.innerText());
      expect(checkLabel.trim().length).toBeGreaterThan(0);
      expect(await auditAccessibilityTree(window), "AX tree after check").toEqual([]);

      // 5. Open a mark's card by keyboard alone, audit card AX tree, Esc returns focus, then reopen and apply correction.
      await mark.focus();
      await window.keyboard.press("Enter");
      const card = window.getByTestId("claim-card");
      await expect(card).toBeVisible();
      expect(await auditAccessibilityTree(window), "AX tree with claim card open").toEqual([]);
      const cardFocus = await inspectFocus(window);
      expect(cardFocus.onBody).toBe(false);
      expect(cardFocus.visible && cardFocus.inViewport).toBe(true);

      // Escape inside a card opened from the mark returns focus to the mark first (#3102),
      // and a second Escape on the mark closes the card while keeping focus on the mark.
      await window.keyboard.press("Escape");
      await expect(mark).toBeFocused();
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();
      await expect(mark).toBeFocused();

      // Reopen card by keyboard and apply the correction via keyboard.
      await window.keyboard.press("Enter");
      await expect(card).toBeVisible();
      const correctBtn = card
        .getByTestId("claim-accept-change")
        .or(card.getByTestId("claim-correct"))
        .first();
      await expect(correctBtn).toBeVisible();
      await correctBtn.focus();
      await window.keyboard.press("Enter");
      await expect(editor).toContainText(copy.corrected, { timeout: 15_000 });

      // 6. Undo the correction by keyboard alone and verify focus did not drop to body.
      const afterCorrectFocus = await inspectFocus(window);
      expect(
        afterCorrectFocus.onBody,
        "focus must not drop to body after applying correction",
      ).toBe(false);
      await editor.focus();
      await window.keyboard.press("ControlOrMeta+z");
      await expect(editor).toContainText(copy.contradicted, { timeout: 10_000 });
      const afterUndoFocus = await inspectFocus(window);
      expect(afterUndoFocus.onBody, "focus must not drop to body after Undo").toBe(false);

      // 7. Export by keyboard alone (⌘K -> Export as Word).
      await keyboardCommand(
        window,
        translate(language, "export.as", { format: translate(language, "export.format.docx") }),
        "export docx",
      );
      await expect(window.getByTestId("export-result").getByTestId("export-done")).toBeVisible({
        timeout: 20_000,
      });

      // 8. Open Settings by keyboard alone (⌘,), navigate pages by keyboard, audit AX tree, Esc back.
      await editor.focus();
      await window.keyboard.press("ControlOrMeta+,");
      const settings = window.getByTestId("settings");
      await expect(settings).toBeVisible();
      expect(await auditAccessibilityTree(window), "AX tree in Settings General").toEqual([]);
      const settingsFocus = await inspectFocus(window);
      expect(settingsFocus.onBody).toBe(false);
      expect(settingsFocus.behindLayer).toBe(false);

      // Navigate Settings tabs with keyboard.
      const aiTab = settings.getByTestId("settings-nav-ai");
      await aiTab.focus();
      await window.keyboard.press("Enter");
      expect(await auditAccessibilityTree(window), "AX tree in Settings AI").toEqual([]);
      const privacyTab = settings.getByTestId("settings-nav-privacy");
      await privacyTab.focus();
      await window.keyboard.press("Enter");
      expect(await auditAccessibilityTree(window), "AX tree in Settings Privacy").toEqual([]);

      // Esc closes Settings and returns focus (never drops to body).
      await window.keyboard.press("Escape");
      await expect(settings).toBeHidden();
      const backFocus = await inspectFocus(window);
      expect(backFocus.onBody, "Esc from Settings must not drop focus to body").toBe(false);

      // 9. Search and open a result by keyboard alone (⌘K -> query -> Enter).
      await keyboardCommand(window, copy.searchQuery, "search Tides");
      await expect(window.getByTestId("document-tab").filter({ hasText: "Tides" })).toBeVisible({
        timeout: 15_000,
      });
      expect(await auditAccessibilityTree(window), "AX tree after opening search result").toEqual(
        [],
      );
    } finally {
      await app.close();
    }
  });

  test(`contrast themes (dark and light) keep every meaning-carrying cue visible (${language})`, async () => {
    test.setTimeout(180_000);
    const [dataDir = "", sources = "", bin = "", scenario = ""] = folders;
    await writeFile(join(sources, "Tides.docx"), TIDES[language]);
    await writeFile(join(sources, "Harbour report.docx"), DRAFT[language]);

    const { app, window } = await launchApp(dataDir, {
      ownAi: await installOwnAiDriverShim(bin),
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    try {
      await setWindowSize(app, window, 1280, 800);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await connectOwnAiStandIn(window);
      await addDocuments(window, [
        join(sources, "Tides.docx"),
        join(sources, "Harbour report.docx"),
      ]);

      // Open and check the Word draft so we have claim marks, claim card, and checked state.
      await openDocumentFromAll(window, "Harbour report");
      await pointAndClick(window, window.getByTestId("file-check").getByTestId("note-check"));
      const mark = window.locator('[data-testid="claim-mark"][data-check="contradicted"]').first();
      await expect(mark).toBeVisible({ timeout: 30_000 });

      // Also create and check a Note so contrast themes cover a Note, its ask box, marks, and word-count progress.
      await pointAndClick(window, window.getByTestId("new-tab").first());
      const noteEditor = window.getByTestId("mind-editor").last();
      await expect(noteEditor).toBeVisible();
      await pointAndClick(window, noteEditor);
      await window.keyboard.type(NOTE_TEXT[language].title);
      await window.keyboard.press("Enter");
      // Use a distinct wrong figure ("4") so the Note contradicts both Tides ("12") and Harbour report ("6").
      const noteClaim = NOTE_TEXT[language].contradicted.replace("6", "4");
      await window.keyboard.type(noteClaim);
      await expect(noteEditor).toContainText(noteClaim);
      const visibleCheck = window
        .locator('[data-testid="note-check-place"]:visible [data-testid="note-check"]')
        .first();
      await expect(visibleCheck).toHaveAttribute("data-state", "check", { timeout: 15_000 });
      await pointAndClick(window, visibleCheck);
      await expect(
        window.locator('[data-testid="claim-mark"][data-check="contradicted"]:visible').first(),
      ).toBeVisible({
        timeout: 30_000,
      });

      // Set a word-count target so a real [role="progressbar"] is visible on the Note.
      await showCountWhileWriting(window);
      await pointAndClick(window, window.getByTestId("mind-count-button").last());
      await window.getByTestId("mind-count-target").fill("50");
      await pointAndClick(window, window.getByTestId("mind-count-set"));
      await expect(window.getByTestId("mind-count-progress").last()).toBeVisible();

      for (const scheme of ["dark", "light"] as const) {
        await window.emulateMedia({ colorScheme: scheme, forcedColors: "active" });

        // 0. Note view: progress bar, pressed button, ask box border, focus ring, and menu border.
        const progressAudit = await window.evaluate(() => {
          const bar = document.querySelector<HTMLElement>('[data-testid="mind-count-progress"]');
          const fill = bar?.querySelector<HTMLElement>(".mind-count-fill") ?? null;
          if (!bar || !fill) return null;
          const probe = document.createElement("span");
          probe.style.backgroundColor = "Canvas";
          document.body.append(probe);
          const canvas = getComputedStyle(probe).backgroundColor;
          probe.remove();
          const barStyle = getComputedStyle(bar);
          const fillStyle = getComputedStyle(fill);
          return {
            barBorder: Number.parseFloat(barStyle.borderTopWidth),
            fillBg: fillStyle.backgroundColor,
            canvas,
            fillVisible:
              fillStyle.backgroundColor !== canvas ||
              Number.parseFloat(fillStyle.borderTopWidth) > 0,
          };
        });
        expect(progressAudit, `${scheme} contrast: progress bar exists`).not.toBeNull();
        expect(
          progressAudit && progressAudit.barBorder > 0 && progressAudit.fillVisible,
          `${scheme} contrast: progress bar track border and fill stay visible (${JSON.stringify(progressAudit)})`,
        ).toBe(true);

        // Open Find bar in Note and verify pressed button ([aria-pressed="true"]) differs from unpressed.
        await window.keyboard.press("ControlOrMeta+f");
        const findBar = window.getByTestId("find-bar").last();
        await expect(findBar).toBeVisible();
        const matchCase = findBar.locator("button[aria-pressed]").first();
        if ((await matchCase.getAttribute("aria-pressed")) !== "true") {
          await pointAndClick(window, matchCase);
        }
        const findPressed = await findBar.evaluate((root) => {
          const pressed = root.querySelector<HTMLElement>('button[aria-pressed="true"]');
          const unpressed = root.querySelector<HTMLElement>('button[aria-pressed="false"]');
          if (!pressed || !unpressed) return null;
          const p = getComputedStyle(pressed);
          const u = getComputedStyle(unpressed);
          return {
            differs:
              p.backgroundColor !== u.backgroundColor ||
              p.color !== u.color ||
              p.borderTopColor !== u.borderTopColor ||
              p.borderTopWidth !== u.borderTopWidth,
            pBg: p.backgroundColor,
            uBg: u.backgroundColor,
            pBorder: `${p.borderTopWidth} ${p.borderTopColor}`,
            uBorder: `${u.borderTopWidth} ${u.borderTopColor}`,
          };
        });
        expect(
          findPressed,
          `${scheme} contrast: pressed & unpressed buttons in Find bar`,
        ).not.toBeNull();
        expect(
          findPressed?.differs,
          `${scheme} contrast: pressed button must differ from unpressed (${JSON.stringify(findPressed)})`,
        ).toBe(true);
        await window.keyboard.press("Escape");
        await expect(findBar).toBeHidden();
        const askInput = window.getByTestId("note-ask-input").last();
        await askInput.focus();
        const noteContrast = await window.evaluate(() => {
          const askBox = document.querySelector<HTMLElement>(".note-ask-box");
          const askStyle = askBox ? getComputedStyle(askBox) : null;
          const askBorder = askStyle ? Number.parseFloat(askStyle.borderTopWidth) : 0;
          const askOutline = askStyle ? Number.parseFloat(askStyle.outlineWidth) : 0;
          const active = document.activeElement as HTMLElement | null;
          const activeOutline = active
            ? Number.parseFloat(getComputedStyle(active).outlineWidth)
            : 0;
          const activeBorder = active
            ? Number.parseFloat(getComputedStyle(active).borderTopWidth)
            : 0;
          return {
            hasAskBox: askBox !== null,
            askBorder,
            hasFocusRing:
              askOutline >= 1 || activeOutline >= 1 || askBorder >= 1 || activeBorder >= 1,
          };
        });
        expect(noteContrast.hasAskBox, `${scheme} contrast: Note ask box exists`).toBe(true);
        expect(
          noteContrast.askBorder > 0,
          `${scheme} contrast: Note ask box keeps a visible border`,
        ).toBe(true);
        expect(
          noteContrast.hasFocusRing,
          `${scheme} contrast: focused Note ask input keeps a visible focus cue`,
        ).toBe(true);

        // Open page menu popover and verify box border in forced-colors.
        await pointAndClick(window, window.getByTestId("page-menu").last());
        const openMenu = window.locator('[role="menu"]:popover-open').first();
        await expect(openMenu).toBeVisible();
        await expect(openMenu).not.toHaveCSS("border-top-width", "0px");
        await window.keyboard.press("Escape");
        await expect(openMenu).toBeHidden();

        // Check Word draft tab: Word paper stays legible, check button & claim mark stay visible.
        await openDocumentFromAll(window, "Harbour report");
        const page = window.locator(".docx-view section.docx").first();
        await expect(page).toHaveCSS("background-color", "rgb(255, 255, 255)");
        const checkBtn = window.getByTestId("file-check").getByTestId("note-check");
        await expect(checkBtn).not.toHaveCSS("border-top-width", "0px");

        // Focus ring on a regular button in forced-colors (press Tab first so Chromium enters keyboard modality).
        await window.keyboard.press("Tab");
        await checkBtn.focus();
        const btnFocus = await checkBtn.evaluate((el) => {
          const st = getComputedStyle(el);
          return st.outlineStyle !== "none" && Number.parseFloat(st.outlineWidth) >= 1;
        });
        expect(btnFocus, `${scheme} contrast: focused Check button has outline`).toBe(true);

        // Mark visibility & focus ring.
        const draftMark = window
          .locator('[data-testid="claim-mark"][data-check="contradicted"]:visible')
          .first();
        await draftMark.focus();
        const markCheck = await window.evaluate(() => {
          const probe = document.createElement("span");
          probe.style.backgroundColor = "Canvas";
          probe.style.color = "CanvasText";
          document.body.append(probe);
          const canvasBg = getComputedStyle(probe).backgroundColor;
          probe.remove();

          const el = document.querySelector<HTMLElement>('[data-testid="claim-mark"]');
          if (!el) return { found: false };
          const style = getComputedStyle(el);
          const icon = el.querySelector("svg");
          const iconStyle = icon ? getComputedStyle(icon) : null;
          const hasStrokeOrFill =
            iconStyle !== null &&
            ((iconStyle.color !== canvasBg && iconStyle.color !== "rgba(0, 0, 0, 0)") ||
              (iconStyle.stroke !== "none" && iconStyle.stroke !== canvasBg));
          const hasBorder =
            style.borderTopStyle !== "none" && Number.parseFloat(style.borderTopWidth) > 0;
          const hasOutline =
            style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) >= 1;
          return { found: true, hasStrokeOrFill, hasBorder, hasOutline, canvasBg };
        });
        expect(markCheck.found, `${scheme} contrast: claim mark exists`).toBe(true);
        expect(
          markCheck.hasStrokeOrFill || markCheck.hasBorder,
          `${scheme} contrast: claim mark visible against Canvas`,
        ).toBe(true);
        expect(markCheck.hasOutline, `${scheme} contrast: focused claim mark has outline`).toBe(
          true,
        );

        // Open claim card: inner card box border visible, double Escape closes card (#3102).
        await draftMark.press("Enter");
        const card = window.getByTestId("claim-card");
        await expect(card).toBeVisible();
        await expect(card.locator("> *").first()).not.toHaveCSS("border-top-width", "0px");
        await window.keyboard.press("Escape");
        await window.keyboard.press("Escape");
        await expect(card).toBeHidden();

        // 2. Chosen tab vs unselected tab distinct.
        const tabCheck = await window.evaluate(() => {
          const selected =
            document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"] .tab-inner') ??
            document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
          if (!selected) return null;
          const probe = document.createElement("span");
          probe.style.backgroundColor = "Canvas";
          document.body.append(probe);
          const canvas = getComputedStyle(probe).backgroundColor;
          probe.remove();
          const st = getComputedStyle(selected);
          return {
            bg: st.backgroundColor,
            canvas,
            border: Number.parseFloat(st.borderTopWidth),
          };
        });
        expect(tabCheck).not.toBeNull();
        expect(
          tabCheck && (tabCheck.bg !== tabCheck.canvas || tabCheck.border > 0),
          `${scheme} contrast: chosen tab distinct from Canvas`,
        ).toBe(true);

        // 3. All list: chosen filter tab and chosen row/card distinct from unselected.
        await openAll(window);
        const firstAllItem = window
          .getByTestId("all-row")
          .or(window.getByTestId("all-card"))
          .first();
        await expect(firstAllItem).toBeVisible();
        if ((await firstAllItem.getAttribute("aria-selected")) !== "true") {
          await pointAndClick(window, firstAllItem, { modifiers: ["ControlOrMeta"] });
        }
        const allAudit = await window.evaluate(() => {
          const allPage = document.querySelector<HTMLElement>('[data-testid="all-page"]');
          const selTab = allPage?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
          const unselTab = allPage?.querySelector<HTMLElement>(
            '[role="tab"][aria-selected="false"]',
          );
          const tabResult =
            selTab && unselTab
              ? (() => {
                  const s = getComputedStyle(selTab);
                  const u = getComputedStyle(unselTab);
                  return {
                    differs:
                      s.backgroundColor !== u.backgroundColor ||
                      s.color !== u.color ||
                      s.borderBottomColor !== u.borderBottomColor ||
                      s.borderTopWidth !== u.borderTopWidth,
                    sBg: s.backgroundColor,
                    uBg: u.backgroundColor,
                  };
                })()
              : null;

          const selRow = allPage?.querySelector<HTMLElement>(
            '[role="row"][aria-selected="true"], [role="gridcell"][aria-selected="true"]',
          );
          const unselRow = allPage?.querySelector<HTMLElement>(
            '[role="row"][aria-selected="false"], [role="gridcell"][aria-selected="false"]',
          );
          const rowResult =
            selRow && unselRow
              ? (() => {
                  const s = getComputedStyle(selRow);
                  const u = getComputedStyle(unselRow);
                  return {
                    differs:
                      s.backgroundColor !== u.backgroundColor ||
                      s.color !== u.color ||
                      s.outlineStyle !== u.outlineStyle ||
                      s.borderTopColor !== u.borderTopColor,
                    sBg: s.backgroundColor,
                    uBg: u.backgroundColor,
                  };
                })()
              : null;

          const current = document.querySelector<HTMLElement>('[aria-current="page"]');
          const probe = document.createElement("span");
          probe.style.backgroundColor = "Canvas";
          document.body.append(probe);
          const canvas = getComputedStyle(probe).backgroundColor;
          probe.remove();
          const currentResult = current
            ? (() => {
                const st = getComputedStyle(current);
                return {
                  bg: st.backgroundColor,
                  canvas,
                  differs:
                    st.backgroundColor !== canvas || Number.parseFloat(st.borderTopWidth) > 0,
                };
              })()
            : null;
          return { tabResult, rowResult, currentResult };
        });
        expect(
          allAudit.tabResult?.differs,
          `${scheme} contrast: chosen All filter tab must differ from unselected (${JSON.stringify(allAudit.tabResult)})`,
        ).toBe(true);
        expect(
          allAudit.rowResult?.differs,
          `${scheme} contrast: chosen All row must differ from unselected (${JSON.stringify(allAudit.rowResult)})`,
        ).toBe(true);
        if (allAudit.currentResult) {
          expect(
            allAudit.currentResult.differs,
            `${scheme} contrast: chosen sidebar nav item ([aria-current="page"]) must differ from Canvas`,
          ).toBe(true);
        }

        // 4. Settings: dialog border, chosen nav item distinct, switches on vs off distinct.
        const settings = await openSettings(window, "privacy");
        await expect(settings).toBeVisible();
        await expect(settings).not.toHaveCSS("border-top-width", "0px");
        const navSelected = await settings.getByTestId("settings-nav-privacy").evaluate((el) => {
          const probe = document.createElement("span");
          probe.style.backgroundColor = "Canvas";
          document.body.append(probe);
          const canvas = getComputedStyle(probe).backgroundColor;
          probe.remove();
          const st = getComputedStyle(el);
          return {
            bg: st.backgroundColor,
            canvas,
            differs: st.backgroundColor !== canvas || Number.parseFloat(st.borderTopWidth) > 0,
          };
        });
        expect(
          navSelected.differs,
          `${scheme} contrast: chosen Settings nav item must differ from Canvas`,
        ).toBe(true);
        const switchCheck = await window.evaluate(() => {
          const sw = document.querySelector<HTMLInputElement>('input.switch[type="checkbox"]');
          if (!sw) return null;
          const before = getComputedStyle(sw).backgroundColor;
          return { found: true, checked: sw.checked, before };
        });
        expect(switchCheck?.found, `${scheme} contrast: switch exists in Privacy settings`).toBe(
          true,
        );
        const sw = settings.locator('input.switch[type="checkbox"]').first();
        const bgOff = await sw.evaluate((el) => getComputedStyle(el).backgroundColor);
        await sw.click();
        const bgOn = await sw.evaluate((el) => getComputedStyle(el).backgroundColor);
        expect(
          bgOn,
          `${scheme} contrast: switch on vs off must have different background colors`,
        ).not.toBe(bgOff);
        // Toggle back so state is clean.
        await sw.click();
        await showSettingsPage(window, "general");
        await window.keyboard.press("Escape");
        await expect(settings).toBeHidden();

        // Return to Note tab for next scheme.
        await pointAndClick(window, window.getByTestId("mind-tab").first());
      }
    } finally {
      await app.close();
    }
  });

  for (const layout of [
    { name: "1366x768 at 175%", width: 1366, height: 768, zoom: 1.75, cssWidth: 781 },
    { name: "683x768 at 100%", width: 683, height: 768, zoom: 1, cssWidth: 683 },
  ] as const) {
    test(`whole tasks by mouse and layer reachability at ${layout.name} (${language})`, async () => {
      test.setTimeout(180_000);
      const [dataDir = "", sources = "", bin = "", scenario = ""] = folders;
      const tidesPath = join(sources, "Tides.docx");
      await writeFile(tidesPath, TIDES[language]);
      const copy = NOTE_TEXT[language];

      const { app, window } = await launchApp(dataDir, {
        ownAi: await installOwnAiDriverShim(bin),
        extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
      });
      try {
        await setWindowSize(app, window, layout.width, layout.height);
        if (layout.zoom !== 1) await setZoom(app, window, layout.zoom, layout.cssWidth);
        await dismissChatSetup(window);
        await setLanguage(window, language);
        await connectOwnAiStandIn(window);

        // 1. Add a file.
        await addDocuments(window, [tidesPath]);

        // 2. Write in a Note by mouse.
        await pointAndClick(window, window.getByTestId("new-tab").first());
        const editor = window.getByTestId("mind-editor").last();
        await expect(editor).toBeVisible();
        await pointAndClick(window, editor);
        await window.keyboard.type(copy.title);
        await window.keyboard.press("Enter");
        await window.keyboard.type(copy.contradicted);
        await expect(editor).toContainText(copy.contradicted);

        // 3. Ask the AI by mouse.
        await writeOwnAiScenario(scenario, {
          mode: "cite-script",
          target: "reply",
          entries: [],
          reply: copy.reply,
        });
        const askInput = window.getByTestId("note-ask-input").last();
        await pointAndClick(window, askInput);
        await window.keyboard.type(copy.ask);
        await window.keyboard.press("Enter");
        await expect(window.getByTestId("note-ask-pill-open").last()).toContainText(copy.reply, {
          timeout: 30_000,
        });

        // 4. Run a check by mouse.
        await pointAndClick(window, noteCheck(window));
        const mark = window
          .locator('[data-testid="claim-mark"][data-check="contradicted"]:visible')
          .first();
        await expect(mark).toBeVisible({ timeout: 30_000 });

        // 5. Open a mark's card by mouse, check every control is reachable, apply correction, undo.
        await pointAndClick(window, mark);
        const card = window.getByTestId("claim-card");
        await expect(card).toBeVisible();
        await expectLayerControlsReachable(window, `claim card at ${layout.name}`);
        await pointAndClick(
          window,
          card.getByTestId("claim-accept-change").or(card.getByTestId("claim-correct")).first(),
        );
        await expect(editor).toContainText(copy.corrected, { timeout: 15_000 });

        await pointAndClick(window, editor);
        await window.keyboard.press("ControlOrMeta+z");
        await expect(editor).toContainText(copy.contradicted, { timeout: 10_000 });

        // 6. Export menu reachability + export.
        const exportBtn = window.locator('[data-testid="export-mind"]:visible');
        if ((await exportBtn.count()) > 0) {
          await pointAndClick(window, exportBtn.first());
        } else {
          await pointAndClick(window, window.getByTestId("page-menu").last());
          await expectLayerControlsReachable(window, `page menu at ${layout.name}`);
          await pointAndClick(window, window.getByTestId("mind.exportMenu"));
        }
        await expect(window.getByTestId("export-menu")).toBeVisible();
        await expectLayerControlsReachable(window, `export menu at ${layout.name}`);
        await pointAndClick(window, window.getByTestId("export-as-docx"));
        await expect(window.getByTestId("export-result").getByTestId("export-done")).toBeVisible({
          timeout: 20_000,
        });

        // 7. Settings and back + reachability on General, AI, Privacy.
        const settings = await openSettings(window, "general");
        await expect(settings).toBeVisible();
        await expectLayerControlsReachable(window, `Settings general at ${layout.name}`);
        await showSettingsPage(window, "ai");
        await expectLayerControlsReachable(window, `Settings AI at ${layout.name}`);
        await showSettingsPage(window, "privacy");
        await expectLayerControlsReachable(window, `Settings privacy at ${layout.name}`);
        await pointAndClick(window, settings.getByTestId("settings-close"));
        await expect(settings).toBeHidden();

        // 8. Search (⌘K) and open a result.
        await window.keyboard.press("ControlOrMeta+k");
        const palette = window.getByTestId("palette");
        await expect(palette).toBeVisible();
        await expectLayerControlsReachable(window, `palette at ${layout.name}`);
        await window.keyboard.type(copy.searchQuery);
        await pointAndClick(window, palette.getByTestId("palette-item").first());
        await expect(window.getByTestId("document-tab").filter({ hasText: "Tides" })).toBeVisible({
          timeout: 15_000,
        });
      } finally {
        await app.close();
      }
    });
  }
}

for (const [seed, language] of [
  [101, "en"],
  [102, "zh-CN"],
] as const) {
  test(`seeded keyboard-only walk (seed ${seed}, ${language}, 50 steps)`, async () => {
    test.setTimeout(5 * 60_000);
    const [data = "", sources = "", home = "", bin = "", script = "", out = ""] = await Promise.all(
      folders.map((dir) => realpath(dir)),
    );
    const fake = await createFakeCalendars(calendarsOf());
    const places: Places = { data, sources, home, bin, script, out, calendars: fake.origin };
    try {
      await mkdir(sources, { recursive: true });
      await makeLibrary(places, language);
      const walk = new Walk(places, language, `kb-seed-${seed}`, null, { keyboardOnly: true });
      await walk.random(seed, 50);
      const faults = [...walk.faults].map(
        ([key, fault]) => `step ${fault.step}: ${key} — ${fault.text}`,
      );
      expect(faults, `keyboard-only walk faults:\n${faults.join("\n")}`).toEqual([]);
    } finally {
      await fake.close();
    }
  });
}
