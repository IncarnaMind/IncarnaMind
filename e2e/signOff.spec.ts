import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CalculatedFigure, CoreBridge } from "../src/core/api";
import { calculatedFigureNode } from "../src/shared/calculatedFigures";
import { FORMULA_VERSION } from "../src/shared/formula";
import { translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import {
  acceptPlainTextKeys,
  addDocuments,
  checkCard,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  leaveFirstOpen,
  motionSettled,
  newMind,
  noteCheck,
  openExample,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/*
 * The User's own "Checked by me" (#1933): a Citation's card and menu, a calculated figure's
 * card and the figure schedule mark an item as checked by the User, with the time, apart from
 * the app's check; Undo takes it back; an edit to its sentence keeps the mark as changed, with
 * the toggle unticked until ticked again; the badge's card counts the User's checks on a line
 * of their own.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

async function screenshot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const editor = (window: Page) => window.getByTestId("mind-pane").getByTestId("mind-editor");

async function openCard(window: Page, chip: Locator): Promise<Locator> {
  // Clear of the check badge at the page's foot, as a person scrolls it to the middle.
  await chip.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await pointAndClick(window, chip);
  const card = window.getByTestId("citation-card");
  await expect(card).toBeVisible();
  return card;
}

const WORDS = {
  en: {
    action: "Checked by me",
    // The time as the system writes it: "14:02", "2:02 pm", "上午6:27".
    mine: /^Checked by you · .*\d{1,2}:\d{2}/,
    changed: "Checked by you before it changed",
    count: "1 checked by you",
    countChanged: "1 changed since you checked",
  },
  "zh-CN": {
    action: "我已核对",
    mine: /^由你核对 · .*\d{1,2}:\d{2}/,
    changed: "核对后已改动",
    count: "由你核对 1 项",
    countChanged: "核对后已改动 1 项",
  },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`a Citation's card marks it checked by the User, Undo takes it back, and an edit keeps it as changed (${language})`, async () => {
    const words = WORDS[language];
    const { app, window } = await launchApp(dataDir, { examples: true });
    try {
      await openExample(window);
      // A wide window in English, a narrow one in Chinese.
      await setWindowSize(app, window, language === "en" ? 1600 : 900, 900);
      await setLanguage(window, language);
      await leaveFirstOpen(window);
      const chip = editor(window).getByTestId("citation-chip").first();
      await expect(chip).toHaveAttribute("data-check", "found", { timeout: 30_000 });

      const card = await openCard(window, chip);
      const toggle = card.getByTestId("sign-off-toggle");
      await expect(toggle).toHaveText(words.action);
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await expect(card.getByTestId("sign-off-line")).toHaveCount(0);
      await screenshot(window, `sign-off-card-before-${language}`);

      await pointAndClick(window, toggle);
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(card.getByTestId("sign-off-line")).toHaveText(words.mine);
      await screenshot(window, `sign-off-card-checked-${language}`);

      // Undo takes the mark back, as any edit of the note.
      await pointAndClick(window, window.getByTestId("undo-action"));
      await expect(card).toHaveCount(0);
      const undone = await openCard(window, chip);
      await expect(undone.getByTestId("sign-off-toggle")).toHaveAttribute("aria-pressed", "false");
      await expect(undone.getByTestId("sign-off-line")).toHaveCount(0);

      // From the Citation's right-click menu, in the shared order: a toggle that shows ticked.
      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
      await chip.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await pointAndClick(window, chip, { button: "right" });
      const unticked = window.getByRole("menuitemcheckbox", { name: words.action });
      await expect(unticked).toHaveAttribute("aria-checked", "false");
      await pointAndClick(window, unticked);
      await pointAndClick(window, chip, { button: "right" });
      await expect(window.getByRole("menuitemcheckbox", { name: words.action })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await window.keyboard.press("Escape");

      const health = await checkCard(window);
      await expect(health.getByTestId("health-sign-offs")).toHaveText(words.count);
      await window.keyboard.press("Escape");

      // An edit to its sentence keeps the mark, as changed: it no longer counts as checked.
      await chip.evaluate((element) => element.scrollIntoView({ block: "center" }));
      const box = await chip.boundingBox();
      if (!box) throw new Error("The Citation isn't on screen.");
      // The word just before the Citation, written over as a person does.
      await window.mouse.dblclick(box.x - 15, box.y + box.height / 2);
      await window.keyboard.type(language === "en" ? "period" : "期末");
      const changed = await openCard(window, chip);
      await expect(changed.getByTestId("sign-off-line")).toHaveText(words.changed);
      await expect(changed.getByTestId("sign-off-toggle")).toHaveAttribute("aria-pressed", "false");
      await screenshot(window, `sign-off-card-changed-${language}`);
      await window.keyboard.press("Escape");
      await expect((await checkCard(window)).getByTestId("health-sign-offs")).toHaveText(
        words.countChanged,
      );
      await screenshot(window, `sign-off-badge-card-${language}`);
      await window.keyboard.press("Escape");

      // Ticking it again marks it as checked by the User now.
      const again = await openCard(window, chip);
      await pointAndClick(window, again.getByTestId("sign-off-toggle"));
      await expect(again.getByTestId("sign-off-line")).toHaveText(words.mine);
      await expect(again.getByTestId("sign-off-toggle")).toHaveAttribute("aria-pressed", "true");

      // ⌘K reaches it while the card shows, ticked; choosing it takes the mark off.
      await window.keyboard.press("ControlOrMeta+k");
      await expect(window.getByTestId("palette-search")).toBeFocused();
      await window.keyboard.type(words.action);
      const item = window
        .getByTestId("palette")
        .locator('[data-key="command:citation.signOffRemove"]');
      await expect(item.getByTestId("palette-checked")).toBeVisible();
      await pointAndClick(window, item);
      await openCard(window, chip);
      await expect(again.getByTestId("sign-off-toggle")).toHaveAttribute("aria-pressed", "false");
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a checked Citation deleted by editing leaves the counts and Undo brings it back; a restore without it says so, and the next restore brings its mark back (${language})`, async () => {
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    const { app, window } = await launchApp(dataDir, { examples: true });
    try {
      await openExample(window);
      // A wide window in English, a narrow one in Chinese.
      await setWindowSize(app, window, language === "en" ? 1600 : 900, 900);
      await setLanguage(window, language);
      await leaveFirstOpen(window);
      const chips = editor(window).getByTestId("citation-chip");
      const chip = chips.first();
      await expect(chip).toHaveAttribute("data-check", "found", { timeout: 30_000 });
      const card = await openCard(window, chip);
      await pointAndClick(window, card.getByTestId("sign-off-toggle"));
      await expect(card.getByTestId("sign-off-toggle")).toHaveAttribute("aria-pressed", "true");
      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
      const cited = await chips.count();

      // Deleted as a person does: the word before it double-clicked, a Shift-click just after it,
      // and Backspace. The Shift-click sometimes doesn't extend the selection across the Citation
      // (#2279, a known flake under #1741); the counts cover the text.
      await chip.evaluate((element) => element.scrollIntoView({ block: "center" }));
      const box = await chip.boundingBox();
      if (!box) throw new Error("The Citation isn't on screen.");
      await window.mouse.dblclick(box.x - 15, box.y + box.height / 2);
      await window.keyboard.down("Shift");
      await window.mouse.click(box.x + box.width + 4, box.y + box.height / 2);
      await window.keyboard.up("Shift");
      await window.mouse.move(box.x - 15, box.y - 120);
      await expect(window.getByTestId("citation-card")).toHaveCount(0);
      await window.keyboard.press("Backspace");
      await expect.poll(() => chips.count()).toBeLessThan(cited);
      const left = await chips.count();
      await expect((await checkCard(window)).getByTestId("health-sign-offs")).toHaveCount(0);
      await window.keyboard.press("Escape");

      // A version of the Note without it, then ⌘Z brings it back with its mark.
      const mindId =
        (await window.locator("article[data-mind-id]").first().getAttribute("data-mind-id")) ?? "";
      await window.evaluate(async (id) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.saveCheckpoint(id, "accept");
      }, mindId);
      await editor(window).focus();
      await window.keyboard.press("ControlOrMeta+z");
      await expect(chips).toHaveCount(cited);
      const back = await openCard(window, chip);
      await expect(back.getByTestId("sign-off-toggle")).toHaveAttribute("aria-pressed", "true");
      await window.keyboard.press("Escape");

      // Restoring that version says, in the restore's own line, that the Citation isn't in it.
      const mindGroup = window
        .getByTestId("tab-group")
        .filter({ has: window.getByTestId("mind-pane") });
      // At 900 wide the Version control can have left the strip for the ⋯ menu (#4163).
      await pointAndClick(window, mindGroup.getByTestId("page-menu"));
      await pointAndClick(window, window.getByTestId("page-versions"));
      const list = window.getByTestId("version-list-popover");
      await expect(list).toBeVisible();
      await pointAndClick(
        window,
        list.getByTestId("version-row").nth(1).locator("button.version-row"),
      );
      await expect(window.getByTestId("version-top-bar")).toBeVisible();
      await pointAndClick(window, window.getByTestId("version-bar-put-back"));
      await expect(window.getByTestId("version-top-bar")).toBeHidden();
      await expect(chips).toHaveCount(left);
      const [restored, leftOut] = t("versions.putBack.leftOut.one", {
        version: "\u0000",
        count: 1,
      }).split("\u0000");
      await expect(window.getByTestId("undo-message")).toContainText(restored ?? "");
      await expect(window.getByTestId("undo-message")).toContainText(leftOut ?? "");
      await screenshot(window, `sign-off-restored-left-out-${language}`);

      // Undo takes the restore back: the Citation returns, and its mark with it.
      await pointAndClick(window, window.getByTestId("undo-action"));
      await expect(chips).toHaveCount(cited);
      const returned = await openCard(window, chip);
      await expect(returned.getByTestId("sign-off-toggle")).toHaveAttribute("aria-pressed", "true");
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`the figure schedule marks figures checked by the User, shows who and when, and filters the rest (${language})`, async () => {
    const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(language, key, params);
    const { app, window } = await launchApp(dataDir, { examples: true });
    try {
      await openExample(window);
      // A wide window in English, a narrow one in Chinese.
      await setWindowSize(app, window, language === "en" ? 1600 : 900, 900);
      await setLanguage(window, language);
      await leaveFirstOpen(window);
      await expect(editor(window).getByTestId("citation-chip").first()).toHaveAttribute(
        "data-check",
        "found",
        { timeout: 30_000 },
      );
      // The badge's card counts no figures (#2869): ⌘K's Figure schedule opens them as they stand,
      // with no Check started.
      await expect((await checkCard(window)).getByTestId("health-figures")).toHaveCount(0);
      await window.keyboard.press("Escape");
      await runCommand(window, "mind.figures", t("figures.title"));
      const schedule = window.getByTestId("figure-schedule");
      const ask = window.getByTestId("mind-check-ask");
      await expect(schedule).toBeVisible();
      await expect(
        window.getByRole("tab", { name: new RegExp(`^${t("figures.title")}`) }),
      ).toHaveAttribute("aria-selected", "true");
      await expect(ask).toHaveCount(0);
      const rows = schedule.locator("tbody tr[data-figure-id]");
      await expect(rows).toHaveCount(3);
      const rowOf = (index: number) => rows.nth(index);
      const checkedBy = (index: number) => rowOf(index).locator(".figure-checked-by");
      await expect(checkedBy(0)).toHaveText("");

      // One figure, from its row's menu.
      await pointAndClick(window, rowOf(0).locator("[data-tree-row]"));
      await pointAndClick(window, rowOf(0).locator("[data-figure-more]"));
      const menu = rowOf(0).getByRole("menu");
      const toggle = menu.getByRole("menuitemcheckbox", { name: t("signOff.action") });
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await pointAndClick(window, toggle);
      const mine = new RegExp(`^${t("figures.checkedBy.mine", { time: "" }).trim()}`);
      await expect(checkedBy(0)).toHaveText(mine);
      await expect(checkedBy(1)).toHaveText("");
      await screenshot(window, `sign-off-schedule-${language}`);

      // Not checked by me: the figure the User checked leaves the list.
      await pointAndClick(window, schedule.locator('[data-filter="not-mine"]'));
      await expect(rows).toHaveCount(2);
      await pointAndClick(window, schedule.locator('[data-filter="all"]'));
      await expect(rows).toHaveCount(3);

      // Two figures at once from ⌘K.
      await pointAndClick(window, rowOf(1).locator("[data-tree-row]"));
      await pointAndClick(window, rowOf(2).locator("[data-tree-row]"), { modifiers: ["Shift"] });
      await runCommand(window, "figures.signOffChosen", t("signOff.markCount", { count: 2 }));
      await expect(checkedBy(1)).toHaveText(mine);
      await expect(checkedBy(2)).toHaveText(mine);
      // A narrow window shows one tab at a time: the badge is on the note's.
      if (language !== "en") await pointAndClick(window, window.getByTestId("mind-tab").first());
      await expect((await checkCard(window)).getByTestId("health-sign-offs")).toHaveText(
        t("signOff.count.mine", { count: 3 }),
      );

      // Tie out figures starts the Note's Check where figures need one. With no AI model set up
      // none can run, so it asks no price and ends in the Note's card line that says why (#3533),
      // in front as wide or as narrow: the schedule opens beside the Note, or behind it.
      await window.keyboard.press("Escape");
      const figuresTab = window.getByRole("tab", { name: new RegExp(`^${t("figures.title")}`) });
      const tieOut = async (line: Locator) => {
        await pointAndClick(window, figuresTab);
        await pointAndClick(window, figuresTab.locator("..").getByTestId("tab-close"));
        await expect(schedule).toHaveCount(0);
        await runCommand(window, "mind.tieOut", t("figures.command"));
        await expect(line).toBeVisible({ timeout: 30_000 });
        await expect(ask).toHaveCount(0);
        if (language === "en") await expect(schedule).toBeVisible();
        else await expect(figuresTab).toHaveAttribute("aria-selected", "false");
      };
      const alone = window.getByTestId("checks-problem");
      await tieOut(alone);
      await expect(alone).toContainText(t("checks.problem.no-provider"));
      await screenshot(window, `tie-out-no-model-${language}`);

      // Filed with its Documents in a Folder the User's own AI is connected to, one press asks
      // that AI at once and the line says so (#3587): an agent reads only the Notes in the Folders
      // it is let into.
      await acceptPlainTextKeys(window);
      await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const { mindId } = await bridge.getExamples();
        if (!mindId) throw new Error("There is no example Note.");
        const folder = await bridge.createLibraryGroup({ name: "Field work", description: "" });
        await bridge.moveToFolder({
          documentIds: (await bridge.listDocuments()).map((each) => each.id),
          mindIds: [mindId],
          folderId: folder.id,
        });
        await bridge.setAgentsEnabled(true);
        await bridge.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [folder.id],
        });
      });
      // The Note's Check says so where it stands, with no card in the way (#3794); its card, opened
      // from ⌘K, has the line and the way to ask again.
      await tieOut(
        noteCheck(window).filter({
          hasText: t("agents.asked.short.asked", { agent: "Claude Code" }),
        }),
      );
      const asked = window.getByTestId("checks-asked");
      await checkCard(window);
      await expect(asked).toHaveText(t("agents.asked.opened", { agent: "Claude Code" }));
      await expect(window.getByTestId("checks-asked-line-ask")).toHaveText(t("agents.asked.again"));
      await expect(window.getByTestId("checks-asked-set-up")).toHaveCount(0);
      await screenshot(window, `tie-out-own-ai-${language}`);

      // The schedule is a click away in a narrow window.
      if (language !== "en") await pointAndClick(window, figuresTab);
      await expect(schedule).toBeVisible();
      await expect(figuresTab).toHaveAttribute("aria-selected", "true");
    } finally {
      await app.close();
    }
  });
}

for (const [language, width] of [
  ["en", 1600],
  ["zh-CN", 900],
] as const) {
  test(`a calculated figure's card marks it checked by the User, Undo takes it back, and an edit keeps one changed beside one still checked (${language}, ${width}px)`, async () => {
    test.setTimeout(240_000);
    const words = WORDS[language];
    const sources = await createDataFolder();
    await writeFile(
      join(sources, "Acme annual report 2025.pdf"),
      buildPdf([{ lines: ["Revenue was 1,482.6 in 2025, compared with 1,231.0 in 2024."] }]),
    );
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, width, 900);
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await addDocuments(window, [join(sources, "Acme annual report 2025.pdf")]);
      const [report] = await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
      );
      if (!report) throw new Error("The report wasn't added.");
      await setLanguage(window, language);
      await newMind(window);
      const quote = "Revenue was 1,482.6 in 2025, compared with 1,231.0 in 2024.";
      const citation = {
        passageId: "passage-1",
        documentId: report.id,
        documentName: report.name,
        contentHash: report.contentHash,
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote,
        check: "found" as const,
        checkReason: null,
      };
      const inputs = [
        {
          name: "rev_2025",
          label: "2025 revenue",
          citation,
          number: {
            chars: "1,482.6",
            at: quote.indexOf("1,482.6"),
            value: 1482.6,
            scale: 1,
            scaleWord: null,
            unit: { kind: "plain" as const },
            decimals: 1,
            approximate: false,
            reading: null,
          },
          cell: null,
          unitStatement: null,
        },
        {
          name: "rev_2024",
          label: "2024 revenue",
          citation,
          number: {
            chars: "1,231.0",
            at: quote.indexOf("1,231.0"),
            value: 1231.0,
            scale: 1,
            scaleWord: null,
            unit: { kind: "plain" as const },
            decimals: 1,
            approximate: false,
            reading: null,
          },
          cell: null,
          unitStatement: null,
        },
      ];
      const growth: CalculatedFigure = {
        label: "Revenue growth",
        formula: "rev_2025 - rev_2024",
        inputs,
        value: 251.6,
        unit: { kind: "plain" },
        approximate: false,
        shown: "251.6",
        show: { language, as: null, decimals: 1, scale: null },
        literals: [],
        engine: FORMULA_VERSION,
        written: null,
      };
      const share: CalculatedFigure = {
        label: "2024 share",
        formula: "rev_2024 / rev_2025",
        inputs,
        value: 1231.0 / 1482.6,
        unit: { kind: "plain" },
        approximate: false,
        shown: "83.0%",
        show: { language, as: "percent", decimals: 1, scale: null },
        literals: [],
        engine: FORMULA_VERSION,
        written: null,
      };
      // Two paragraphs, so each sentence holds figures of its own: an edit to one leaves a
      // still-checked figure beside the changed one.
      const paragraphs = [0, 1].map((copy) => ({
        type: "paragraph",
        content:
          language === "en"
            ? [
                { type: "text", text: "Revenue grew by " },
                calculatedFigureNode(growth, `growth-${copy}`),
                { type: "text", text: " from the earlier year, leaving 2024 at " },
                calculatedFigureNode(share, `share-${copy}`),
                { type: "text", text: "." },
              ]
            : [
                { type: "text", text: "收入较上年增长 " },
                calculatedFigureNode(growth, `growth-${copy}`),
                { type: "text", text: "，2024年占比 " },
                calculatedFigureNode(share, `share-${copy}`),
                { type: "text", text: "。" },
              ],
      }));
      await editor(window).evaluate((dom, blocks) => {
        (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, blocks);
      }, paragraphs);
      const markers = editor(window).getByTestId("calculated-figure-marker");
      await expect(markers).toHaveCount(4, { timeout: 30_000 });
      const card = window.locator(".calculated-figure-card");
      const line = card.getByTestId("sign-off-line");
      const toggle = card.getByTestId("sign-off-toggle");
      const openAt = async (index: number) => {
        await markers.nth(index).focus();
        await window.keyboard.press("Enter");
        await expect(card).toBeVisible();
      };
      const close = async () => {
        await window.keyboard.press("Escape");
        await expect(card).toBeHidden();
      };
      const mark = async (index: number) => {
        await openAt(index);
        await pointAndClick(window, toggle);
        await expect(toggle).toHaveAttribute("aria-pressed", "true");
        await expect(line).toHaveText(words.mine);
        await close();
      };

      await openAt(0);
      await expect(toggle).toHaveText(words.action);
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await expect(line).toHaveCount(0);
      await pointAndClick(window, toggle);
      await expect(toggle).toHaveAttribute("aria-pressed", "true");
      await expect(line).toHaveText(words.mine);
      await screenshot(window, `sign-off-figure-card-checked-${language}`);
      await close();

      await pointAndClick(window, window.getByTestId("undo-action"));
      await openAt(0);
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await expect(line).toHaveCount(0);
      await close();

      // From the figure's right-click menu, in the shared order: a toggle that shows ticked.
      await pointAndClick(window, markers.nth(0), { button: "right" });
      const menuToggle = window.getByRole("menuitemcheckbox", { name: words.action });
      await expect(menuToggle).toHaveAttribute("aria-checked", "false");
      await pointAndClick(window, menuToggle);
      await pointAndClick(window, markers.nth(0), { button: "right" });
      await expect(window.getByRole("menuitemcheckbox", { name: words.action })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await window.keyboard.press("Escape");

      // ⌘K reaches it too, ticked, and choosing it takes the mark off.
      await openAt(0);
      await window.keyboard.press("ControlOrMeta+k");
      await expect(window.getByTestId("palette-search")).toBeFocused();
      await window.keyboard.type(words.action);
      const item = window
        .getByTestId("palette")
        .locator('[data-key="command:figure.signOffRemove"]');
      await expect(item.getByTestId("palette-checked")).toBeVisible();
      await pointAndClick(window, item);
      await openAt(0);
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await expect(line).toHaveCount(0);
      await close();

      // The first figure of each sentence is checked; the edit below is the first sentence's.
      await mark(0);
      await mark(2);

      // A caret in the sentence's words, away from its figures and Citations, which a click on
      // their marker or chip would take into the node and typing would replace.
      const point = await editor(window)
        .locator(":scope > p")
        .first()
        .evaluate(
          (paragraph, target) => {
            const walker = paragraph.ownerDocument.createTreeWalker(
              paragraph,
              NodeFilter.SHOW_TEXT,
            );
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              const text = node as Text;
              const at = text.data.indexOf(target);
              if (at < 0) continue;
              const range = paragraph.ownerDocument.createRange();
              range.setStart(text, at + 1);
              range.collapse(true);
              const rect = range.getBoundingClientRect();
              return { x: rect.left, y: rect.top + rect.height / 2 };
            }
            return null;
          },
          language === "en" ? "earlier" : "上年",
        );
      if (!point) throw new Error("The figure's sentence isn't on screen.");
      await window.mouse.click(point.x, point.y);
      await window.keyboard.type(language === "en" ? "own " : "上下");

      await openAt(0);
      await expect(line).toHaveText(words.changed);
      await expect(toggle).toHaveAttribute("aria-pressed", "false");
      await screenshot(window, `sign-off-figure-card-changed-${language}`);
      await close();
      await openAt(2);
      await expect(line).toHaveText(words.mine);
      await close();

      const health = await checkCard(window);
      await expect(health.getByTestId("health-sign-offs")).toHaveText(
        `${words.count} · ${words.countChanged}`,
      );
      await window.keyboard.press("Escape");
    } finally {
      await removeDataFolder(sources);
      await app.close();
    }
  });
}
