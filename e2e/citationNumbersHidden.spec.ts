import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { type MessageKey, type MessageParams, translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  motionSettled,
  newMind,
  openPageMenu,
  pointAndClick,
  removeDataFolder,
  runCommandNamed,
  setLanguage,
  setWindowSize,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * A Note's Citations read as plain text until the User shows their numbers (#4155): the chip of a
 * Citation whose check needs no look takes no room, the pointer over its words underlines them,
 * and a press on them opens its card, or its sentence's check card when the check's mark is drawn.
 * Citations side by side open one card at a time, with the way to the others. A chip that needs a
 * look shows as before. The keyboard reaches a hidden chip by Tab, its words underlined in accent.
 * One control in Style, and its command in ⌘K, shows every Note's numbers, and a restart keeps it.
 * An Answer in the assistant keeps its chips.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

const TIDES = buildPdf([
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
  { lines: ["Tide tables", "The tables come in two parts, one for each half of the year."] },
]);

const WORDS = {
  en: {
    plain: "Notes from the harbour office.",
    cited: "Harbours publish the times of high water.",
    listed: "Crews read the tables.",
    heading: "Tide tables",
    cell: "Printed each year.",
    checked: "The agreement says the tables end in 2027.",
    says: "The tables are printed every year.",
    problem: "The office closes at noon.",
    pair: "Two parts make each table.",
    after: " Ships sail at dawn.",
    typed: "daily",
  },
  "zh-CN": {
    plain: "港务办公室的笔记。",
    cited: "港口公布高潮时间。",
    listed: "船员阅读潮汐表。",
    heading: "涨落时刻",
    cell: "每年印刷一次。",
    checked: "协议规定潮汐表在 2027 年停止。",
    says: "潮汐表每年都会印刷。",
    problem: "办公室中午关门。",
    pair: "潮汐表分为两部分。",
    after: "船只黎明出航。",
    typed: "每天",
  },
} as const;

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

const text = (value: string) => ({ type: "text", text: value });
const paragraph = (...content: object[]) => ({ type: "paragraph", content });

/** Where `phrase`, written once in the Note's text, is drawn: the middle of its first line box. */
const pointOn = (editor: Locator, phrase: string) =>
  editor.evaluate((dom, wanted) => {
    const found: Range[] = [];
    const walker = dom.ownerDocument.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      // A card or a chip drawn in the Note isn't its text.
      if (node.parentElement?.closest('[contenteditable="false"]')) continue;
      const at = node.textContent?.indexOf(wanted) ?? -1;
      if (at < 0) continue;
      const range = dom.ownerDocument.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + wanted.length);
      found.push(range);
    }
    if (found.length !== 1) throw new Error(`“${wanted}” is in the Note ${found.length} times.`);
    const box = found[0]?.getClientRects()[0];
    if (!box) throw new Error(`“${wanted}” isn't drawn.`);
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }, phrase);

/** The words underlined as `name`: under the pointer, or a hidden Citation's with the focus. */
const underlined = (window: Page, name: "cited-words" | "cited-words-focus") =>
  window.evaluate((which) => {
    const drawn = CSS.highlights.get(which);
    return drawn
      ? [...drawn].map((range) => (range instanceof Range ? `${range}` : "")).join("")
      : "";
  }, name);

/** Two frames: what the pointer last did has been drawn. */
const drawn = (window: Page) =>
  window.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

const pressOn = async (window: Page, editor: Locator, phrase: string) => {
  const { x, y } = await pointOn(editor, phrase);
  await window.mouse.click(x, y);
};

/** The chips of the Note that take no room. */
const hiddenChips = (editor: Locator) =>
  editor.locator('[data-testid="citation-chip"].citation-marker--hidden');

const widths = (chips: Locator) =>
  chips.evaluateAll((all) => all.map((each) => each.getBoundingClientRect().width));

/** The pictures the pull request shows, kept with the run's results when no folder is named. */
async function screenshot(window: Page, name: string) {
  await motionSettled(window);
  const file = `${name}.png`;
  await window.screenshot({
    path: SCREENSHOTS ? join(SCREENSHOTS, file) : test.info().outputPath(file),
  });
}

async function openNote(language: "en" | "zh-CN") {
  const words = WORDS[language];
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchApp(dataDir, { citationNumbers: false });
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await setLanguage(window, language);
  await setWindowSize(app, window, 1100, 900);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  const [tides] = await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
  );
  const cite = (page: number, quote: string, check = "found") => ({
    type: "citation",
    attrs: {
      documentId: tides?.id,
      documentName: "Tides",
      contentHash: tides?.contentHash,
      pageFrom: page,
      pageTo: page,
      location: null,
      quote,
      check,
      checkReason: null,
    },
  });
  const first = cite(1, "Harbours publish the times of high water every 12 months.");
  const second = cite(2, "The tables come in two parts, one for each half of the year.");
  const checkedAt = new Date(Date.now() + 60_000).toISOString();
  const contradicted = {
    type: "claimCheck",
    attrs: {
      id: "check-contradicted",
      request: "check-1",
      action: "check-against-documents",
      state: "contradicted",
      text: words.checked,
      scope: { folderId: null, widened: false },
      versions: [],
      excluded: [],
      checkedAt,
      evidence: { ...first.attrs, passageId: "passage-1" },
      says: words.says,
    },
  };

  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.evaluate(
    (dom, content) => {
      (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
    },
    [
      paragraph(text(words.plain)),
      paragraph(text(words.cited), first, text(words.after)),
      {
        type: "bulletList",
        content: [{ type: "listItem", content: [paragraph(text(words.listed), first)] }],
      },
      { type: "heading", attrs: { level: 2 }, content: [text(words.heading), first] },
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [{ type: "tableCell", content: [paragraph(text(words.cell), first)] }],
          },
        ],
      },
      paragraph({ ...text(words.checked), marks: [contradicted] }, first),
      paragraph(text(words.problem), cite(1, "The office closes at noon.", "not-found")),
      paragraph(text(words.pair), first, text(" "), second),
    ],
  );
  await expect(editor.getByTestId("citation")).toHaveCount(8);
  await expect(window.getByTestId("claim-mark")).toHaveCount(1);
  return { app, window, editor };
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a Note's Citations read as text, their words open their cards, and Style shows the numbers (${language})`, async () => {
    test.setTimeout(300_000);
    const words = WORDS[language];
    const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);
    const { app, window, editor } = await openNote(language);
    const card = window.getByTestId("citation-card");
    const claimCard = window.getByTestId("claim-card");

    // Hidden by default in a paragraph, a list, a heading, a table cell, a checked sentence and
    // both of a pair; the chip whose quote wasn't found shows its number as before.
    await expect(hiddenChips(editor)).toHaveCount(7);
    expect(await widths(hiddenChips(editor))).toEqual([0, 0, 0, 0, 0, 0, 0]);
    const problem = editor.locator('[data-testid="citation-chip"][data-check="not-found"]');
    await expect(problem).toBeVisible();
    await expect(problem).not.toHaveClass(/citation-marker--hidden/);
    await expect(problem.getByTestId("citation-chip-text")).toHaveText(/\d/);
    await screenshot(window, `citation-numbers-hidden-${language}-wide`);

    // The pointer over cited words underlines them, and nothing else.
    const { x, y } = await pointOn(editor, words.cited.slice(2, 8));
    await window.mouse.move(x, y);
    await expect.poll(() => underlined(window, "cited-words")).toBe(words.cited);
    await screenshot(window, `citation-numbers-pointed-${language}-wide`);
    await window.mouse.move(0, 0);
    await expect.poll(() => underlined(window, "cited-words")).toBe("");

    // A press opens its card and leaves the caret in the words; Esc closes it.
    await pressOn(window, editor, words.cited.slice(2, 8));
    await expect(card).toBeVisible();
    await expect(card).toContainText("Harbours publish the times of high water");
    await expect(editor).toBeFocused();
    await screenshot(window, `citation-numbers-pressed-${language}-wide`);

    // Typing goes into the Note at the caret while the card stays beside it, and a press on other
    // cited words swaps the card: one is open at a time.
    const caret = await editor.evaluate((dom) => {
      const at = dom.ownerDocument.getSelection();
      if (!at?.anchorNode) throw new Error("No caret after the press.");
      return (dom as unknown as { editor: Editor }).editor.view.posAtDOM(
        at.anchorNode,
        at.anchorOffset,
      );
    });
    await window.keyboard.type(words.typed);
    expect(
      await editor.evaluate(
        (dom, at) =>
          (dom as unknown as { editor: Editor }).editor.state.doc.textBetween(
            at.from,
            at.from + at.length,
          ),
        { from: caret, length: words.typed.length },
      ),
    ).toBe(words.typed);
    expect(
      await editor.evaluate(
        (dom) => (dom as unknown as { editor: Editor }).editor.state.doc.child(1).textContent,
      ),
    ).toContain(words.typed);
    await expect(card).toHaveCount(1);
    for (const _ of words.typed) await window.keyboard.press("Backspace");
    expect(
      await editor.evaluate(
        (dom) => (dom as unknown as { editor: Editor }).editor.state.doc.child(1).textContent,
      ),
    ).toBe(`${words.cited}${words.after}`);
    await pressOn(window, editor, words.heading.slice(1, 4));
    await expect(card).toHaveCount(1);
    await window.keyboard.press("Escape");
    await expect(card).toBeHidden();

    // In a list, a heading and a table cell the same.
    for (const phrase of [words.listed, words.heading, words.cell]) {
      await pressOn(window, editor, phrase.slice(1, 4));
      await expect(card).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();
    }

    // A Shift-press and a drag across the words only select; Esc puts the selection's menu away.
    const selectionMenu = window.getByTestId("selection-menu");
    await window.keyboard.down("Shift");
    await pressOn(window, editor, words.listed.slice(1, 4));
    await window.keyboard.up("Shift");
    await expect(selectionMenu).toBeVisible();
    await expect(card).toBeHidden();
    await window.keyboard.press("Escape");
    await expect(selectionMenu).toBeHidden();
    const from = await pointOn(editor, words.cited.slice(0, 2));
    const to = await pointOn(editor, words.cited.slice(-3));
    await window.mouse.move(from.x, from.y);
    await window.mouse.down();
    await window.mouse.move(to.x, to.y, { steps: 5 });
    await window.mouse.up();
    await expect(selectionMenu).toBeVisible();
    await expect(card).toBeHidden();
    await window.keyboard.press("Escape");
    await expect(selectionMenu).toBeHidden();

    // A sentence whose check's mark is drawn opens one card, the check's, with its Citation's quote.
    await pressOn(window, editor, words.checked.slice(2, 6));
    await expect(claimCard).toBeVisible();
    await expect(card).toBeHidden();
    await window.keyboard.press("Escape");
    await expect(claimCard).toBeHidden();

    // Two Citations side by side: one card at a time, and the way to the other.
    await pressOn(window, editor, words.pair.slice(1, 4));
    await expect(card).toHaveCount(1);
    await expect(card.getByTestId("citation-run-count")).toHaveText(
      t("citation.run.count", { at: 1, total: 2 }),
    );
    await expect(card).toContainText("Harbours publish");
    await pointAndClick(window, card.getByRole("button", { name: t("citation.run.next") }));
    await expect(card.getByTestId("citation-run-count")).toHaveText(
      t("citation.run.count", { at: 2, total: 2 }),
    );
    await expect(card).toContainText("The tables come in two parts");
    await expect(card.getByTestId("citation-run-next")).toBeDisabled();
    await expect(card.getByTestId("citation-run-previous")).toBeFocused();
    // Esc from the card a step showed goes back to the Note, not to the page.
    await window.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await expect(editor).toBeFocused();

    // One press steps past the pair and the space between them, which take no room, and one
    // Backspace takes the full stop before them.
    const pairEnd = await editor.evaluate((dom) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      let end = 0;
      for (let at = 0; at <= 7; at++) end += note.state.doc.child(at).nodeSize;
      note
        .chain()
        .focus()
        .setTextSelection(end - 1)
        .run();
      return end - 1;
    });
    await expect(editor).toBeFocused();
    const beforeCaret = () =>
      editor.evaluate((dom) => {
        const { state } = (dom as unknown as { editor: Editor }).editor;
        return state.doc.textBetween(state.selection.$head.start(), state.selection.head);
      });
    await window.keyboard.press("ArrowLeft");
    await expect.poll(beforeCaret).toBe(words.pair.slice(0, -1));
    await editor.evaluate(
      (dom, end) => (dom as unknown as { editor: Editor }).editor.commands.setTextSelection(end),
      pairEnd,
    );
    await window.keyboard.press("Backspace");
    await expect.poll(beforeCaret).toBe(words.pair.slice(0, -1));
    await window.keyboard.type(words.pair.slice(-1));
    await expect
      .poll(() =>
        editor.evaluate(
          (dom) => (dom as unknown as { editor: Editor }).editor.state.doc.child(7).textContent,
        ),
      )
      .toBe(`${words.pair} `);

    // Backspace after a hidden chip takes the full stop before it, never the Citation unseen.
    await editor.evaluate((dom, wanted) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      let at = -1;
      note.state.doc.descendants((node, pos) => {
        if (
          at < 0 &&
          node.type.name === "citation" &&
          note.state.doc.textBetween(pos - wanted.length, pos) === wanted
        )
          at = pos + 1;
      });
      note.chain().focus().setTextSelection(at).run();
    }, words.cited.slice(-3));
    await expect(editor).toBeFocused();
    await window.keyboard.press("Backspace");
    await expect(editor.getByTestId("citation")).toHaveCount(8);
    expect(
      await editor.evaluate(
        (dom) => (dom as unknown as { editor: Editor }).editor.state.doc.child(1).textContent,
      ),
    ).toBe(`${words.cited.slice(0, -1)}${words.after}`);
    await window.keyboard.type(words.cited.slice(-1));
    expect(
      await editor.evaluate(
        (dom) => (dom as unknown as { editor: Editor }).editor.state.doc.child(1).textContent,
      ),
    ).toBe(`${words.cited}${words.after}`);

    // The keyboard reaches the hidden chip by Tab: its card shows, its words underline in accent,
    // and it says what it is without a number. Space goes into the card, Esc back, Esc closes.
    await pressOn(window, editor, words.plain.slice(1, 4));
    await window.mouse.move(0, 0);
    await window.keyboard.press("Tab");
    const chip = hiddenChips(editor).first();
    await expect(chip).toBeFocused();
    // "Citation: Tides…", not "Citation 1: Tides…".
    const named = t("citation.unnumbered.label", { document: "@", badge: "" }).split("@")[0] ?? "";
    expect((await chip.getAttribute("aria-label"))?.startsWith(named)).toBe(true);
    await expect(card).toBeVisible();
    await expect.poll(() => underlined(window, "cited-words-focus")).toBe(words.cited);
    await window.keyboard.press(" ");
    await expect(chip).not.toBeFocused();
    await window.keyboard.press("Escape");
    await expect(chip).toBeFocused();
    await window.keyboard.press("Escape");
    await expect(card).toBeHidden();

    // Style › Show citation numbers: every chip shows its number again, the menu stays open.
    const menu = await openPageMenu(window);
    await pointAndClick(window, menu.getByTestId("page-style"));
    const choice = window.locator('[data-testid="mind-style-citation-numbers"]:visible');
    await expect(choice).toHaveText(t("citation.numbers.show"));
    await expect(choice).toHaveAttribute("aria-checked", "false");
    await pointAndClick(window, choice);
    await expect(choice).toHaveAttribute("aria-checked", "true");
    await window.keyboard.press("Escape");
    if (await menu.isVisible()) await window.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(hiddenChips(editor)).toHaveCount(0);
    await expect(editor.getByTestId("citation-chip").first()).toHaveText(/\d/);
    await screenshot(window, `citation-numbers-shown-${language}-wide`);

    // With numbers shown the chips open the cards, as before; a press in the words only places the caret.
    await pressOn(window, editor, words.cited.slice(2, 8));
    await drawn(window);
    expect(await underlined(window, "cited-words")).toBe("");
    await expect(card).toBeHidden();

    // Narrow: the same text, hidden and shown.
    await setWindowSize(app, window, 900, 900);
    await screenshot(window, `citation-numbers-shown-${language}-narrow`);
    await runCommandNamed(window, "mind.citationNumbers", "citation.numbers.hide");
    await expect(hiddenChips(editor)).toHaveCount(7);
    await screenshot(window, `citation-numbers-hidden-${language}-narrow`);

    // ⌘K shows them again, and a restart keeps the choice.
    await runCommandNamed(window, "mind.citationNumbers", "citation.numbers.show");
    await expect(hiddenChips(editor)).toHaveCount(0);
    await app.close();
    const again = await launchApp(dataDir, { citationNumbers: false });
    const shown = (
      await again.window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.getSettings(),
      )
    ).user.citationNumbers;
    expect(shown).toBe(true);
    await again.app.close();
  });
}

test("a hidden Citation's accent underline goes with its focus and its hiding (#4155)", async () => {
  test.setTimeout(240_000);
  const words = WORDS.en;
  const { window, editor } = await openNote("en");
  const card = window.getByTestId("citation-card");
  const focusUnderline = () => underlined(window, "cited-words-focus");
  const tabToCited = async () => {
    await window.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await pressOn(window, editor, words.plain.slice(1, 4));
    await window.mouse.move(0, 0);
    await window.keyboard.press("Tab");
    await expect(hiddenChips(editor).first()).toBeFocused();
    await expect.poll(focusUnderline).toBe(words.cited);
  };
  const setCheck = (check: string) =>
    editor.evaluate((dom, wanted) => {
      const note = (dom as unknown as { editor: Editor }).editor;
      let at = -1;
      note.state.doc.child(1).forEach((node, offset) => {
        if (node.type.name === "citation") at = note.state.doc.child(0).nodeSize + 1 + offset;
      });
      const node = note.state.doc.nodeAt(at);
      if (!node) throw new Error("No Citation in the cited sentence.");
      note.view.dispatch(note.state.tr.setNodeMarkup(at, null, { ...node.attrs, check: wanted }));
    }, check);
  const setNumbers = (shown: boolean) =>
    window.evaluate(
      (on) =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
          user: { citationNumbers: on },
        }),
      shown,
    );

  // Its numbers turned on while it has the focus: the chip shows, and the underline goes.
  await tabToCited();
  await setNumbers(true);
  await expect(hiddenChips(editor)).toHaveCount(0);
  await expect.poll(focusUnderline).toBe("");
  await setNumbers(false);
  await expect(hiddenChips(editor)).toHaveCount(7);

  // A problem found while it has the focus: the chip shows its number, and the underline goes.
  await tabToCited();
  await setCheck("not-found");
  await expect(hiddenChips(editor)).toHaveCount(6);
  await expect.poll(focusUnderline).toBe("");
  await setCheck("found");
  await expect(hiddenChips(editor)).toHaveCount(7);

  // One of a pair deleted while it has the focus: nothing is underlined on the one left, nor after Undo.
  await window.keyboard.press("Escape");
  await hiddenChips(editor).nth(5).focus();
  await expect.poll(focusUnderline).toBe(words.pair);
  await editor.evaluate((dom) => {
    const note = (dom as unknown as { editor: Editor }).editor;
    let first = -1;
    note.state.doc.child(7).forEach((node, offset) => {
      if (first < 0 && node.type.name === "citation") first = offset;
    });
    let start = 0;
    for (let index = 0; index < 7; index++) start += note.state.doc.child(index).nodeSize;
    note.commands.deleteRange({ from: start + 1 + first, to: start + 2 + first });
  });
  await expect(editor.getByTestId("citation")).toHaveCount(7);
  await expect.poll(focusUnderline).toBe("");
  await editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.commands.undo());
  await expect(editor.getByTestId("citation")).toHaveCount(8);
  await expect.poll(focusUnderline).toBe("");
  // Undo may take the check's last change back with the deletion.
  await setCheck("found");
  await expect(hiddenChips(editor)).toHaveCount(7);

  // Another Note: the underline stays with the Note it was on, and goes with the focus.
  await tabToCited();
  await window.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect.poll(focusUnderline).toBe(words.cited);
  await newMind(window);
  await expect.poll(focusUnderline).toBe("");
});

test("a Note in an author–date style reads as before: no hidden chips, no underline, no card from its words (#4155)", async () => {
  test.setTimeout(240_000);
  const words = WORDS.en;
  const { window, editor } = await openNote("en");
  await runCommandNamed(window, "mind.citationStyle", "citationStyle.command");
  const picker = window.getByTestId("citation-style-picker");
  await expect(picker.getByTestId("citation-style-search")).toBeFocused();
  await window.keyboard.type("apa");
  await expect(picker.getByTestId("citation-style-option-label").first()).toHaveText("APA 7");
  await window.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await expect(hiddenChips(editor)).toHaveCount(0);
  await expect(editor.getByTestId("citation-chip").first()).toBeVisible();

  const { x, y } = await pointOn(editor, words.cited.slice(2, 8));
  await window.mouse.move(x, y);
  await drawn(window);
  expect(await underlined(window, "cited-words")).toBe("");
  await window.mouse.click(x, y);
  await expect(editor).toBeFocused();
  await drawn(window);
  await expect(window.getByTestId("citation-card")).toHaveCount(0);
  await expect(window.getByTestId("claim-card")).toHaveCount(0);
});

test("a reply in a Note's own-AI conversation keeps its chips while the Note's are hidden", async () => {
  test.setTimeout(240_000);
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const binDir = await createDataFolder();
  const scenarioDir = await createDataFolder();
  const claudeBin = await installOwnAiDriverShim(binDir);
  const { app, window } = await launchApp(dataDir, {
    citationNumbers: false,
    ownAi: claudeBin,
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  });
  try {
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await setWindowSize(app, window, 1440, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    const tidesId = await documentIdOf(window, "Tides");
    await newMind(window);
    await window.getByTestId("mind-editor").click();
    await writeOwnAiScenario(scenarioDir, {
      mode: "cite-script",
      target: "reply",
      entries: [
        {
          docId: tidesId,
          quoteMatch: "Harbours publish",
          text: "Harbours publish the times of high water every 12 months {{H}}.",
        },
      ],
    });
    await askNoteOwnAi(window, "When do harbours publish the times of high water?", {
      openReply: true,
    });
    const reply = window.getByTestId("note-column-reply").last();
    const chip = reply.getByTestId("citation-chip").first();
    await expect(chip).toBeVisible();
    await expect(chip).not.toHaveClass(/citation-marker--hidden/);
    expect(await chip.evaluate((each) => each.getBoundingClientRect().width)).toBeGreaterThan(0);
  } finally {
    await app.close();
    await removeDataFolder(binDir);
    await removeDataFolder(scenarioDir);
  }
});

const HARBOUR_REPORT = buildPdf([
  { lines: ["Harbour Operations Manual", "The South Berth Upgrade cost £3.1 million in 2026."] },
  {
    lines: ["Kestrel Bay Budget", "The budget table lists 3,100,000 for the South Berth Upgrade."],
  },
  { lines: ["North Pier Audit", "The North Pier audit report records £2.4 million spent."] },
]);

const AI_SPACE_COPY = {
  en: {
    oneBeforeComma: "The Harbour Operations Manual says it cost £3.1 million ",
    oneBetween: ", and the North Pier audit report says £2.4 million ",
    comma: ",",
    stop: ".",
    threeBeforeCommaPrefix: "The Kestrel Bay budget table lists ",
    threeBold: "3,100,000 ",
    threeBetween: ", while all three reports confirm £2.4 million ",
    typedBeforeComma: "Typed notes say £3.1 million ",
    typedBetween: ", and typed notes confirm £2.4 million ",
    problemBefore: "An unchecked figure says £9.9 million ",
  },
  "zh-CN": {
    oneBeforeComma: "港口运营手册称其费用为 310 万英镑 ",
    oneBetween: "，而北码头审计报告称为 240 万英镑 ",
    comma: "，",
    stop: "。",
    threeBeforeCommaPrefix: "茶隼湾预算表列出了 ",
    threeBold: "310 万 ",
    threeBetween: "，而三份报告均确认 240 万英镑 ",
    typedBeforeComma: "手动笔记记录为 310 万英镑 ",
    typedBetween: "，手动笔记确认 240 万英镑 ",
    problemBefore: "未核实的数字为 990 万英镑 ",
  },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`AI-written cited text collapses its lead space when numbers are hidden and keeps it when Numbered (${language})`, async () => {
    test.setTimeout(180_000);
    const copy = AI_SPACE_COPY[language];
    await writeFile(join(sources, "Harbour.pdf"), HARBOUR_REPORT);
    const { app, window } = await launchApp(dataDir, { citationNumbers: false });
    try {
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1100, 900);
      await addDocuments(window, [join(sources, "Harbour.pdf")]);
      const [harbour] = await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
      );
      const cite = (page: number, quote: string, check = "found") => ({
        type: "citation",
        attrs: {
          documentId: harbour?.id,
          documentName: "Harbour",
          contentHash: harbour?.contentHash,
          pageFrom: page,
          pageTo: page,
          location: null,
          quote,
          check,
          checkReason: null,
        },
      });
      const c1 = cite(1, "The South Berth Upgrade cost £3.1 million in 2026.");
      const c2 = cite(2, "The budget table lists 3,100,000 for the South Berth Upgrade.");
      const c3 = cite(3, "The North Pier audit report records £2.4 million spent.");
      const problem = cite(1, "The South Berth Upgrade cost £9.9 million.", "not-found");
      const ai = (value: string, extraMarks: object[] = []) => ({
        type: "text",
        text: value,
        marks: [{ type: "generated" }, ...extraMarks],
      });

      await newMind(window);
      const editor = window.getByTestId("mind-editor");
      await editor.evaluate(
        (dom, content) => {
          (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
        },
        [
          // 0: AI-written, one Citation before comma and one before full stop.
          paragraph(ai(copy.oneBeforeComma), c1, ai(copy.oneBetween), c3, ai(copy.stop)),
          // 1: AI-written (with nested bold mark on the first), three side-by-side Citations before comma and before full stop.
          paragraph(
            ai(copy.threeBeforeCommaPrefix),
            ai(copy.threeBold, [{ type: "bold" }]),
            c1,
            ai(" "),
            c2,
            ai(" "),
            c3,
            ai(copy.threeBetween),
            c1,
            ai(" "),
            c2,
            ai(" "),
            c3,
            ai(copy.stop),
          ),
          // 2: Person-typed, one Citation before comma and three side-by-side before full stop.
          paragraph(
            text(copy.typedBeforeComma),
            c1,
            text(copy.typedBetween),
            c1,
            text(" "),
            c2,
            text(" "),
            c3,
            text(copy.stop),
          ),
          // 3: AI-written with a visible problem Citation (stays visible when numbers are hidden).
          paragraph(ai(copy.problemBefore), problem, ai(copy.stop)),
        ],
      );

      await expect(editor.getByTestId("citation")).toHaveCount(13);
      await expect(hiddenChips(editor)).toHaveCount(12);
      await screenshot(window, `ai-citation-space-hidden-${language}`);

      const measureParagraphs = () =>
        editor.evaluate((dom) =>
          [...dom.querySelectorAll("p")].slice(0, 4).map((p) => ({
            lead: [...p.querySelectorAll(".citation-lead-space")].map(
              (el) => el.getBoundingClientRect().width,
            ),
            gap: [...p.querySelectorAll(".citation-gap-space")].map(
              (el) => el.getBoundingClientRect().width,
            ),
          })),
        );

      const hidden = await measureParagraphs();
      // AI-written one Citation before comma and before full stop: both lead spaces collapse to 0.
      expect(hidden[0]?.lead).toEqual([0, 0]);
      // AI-written three side-by-side Citations (including nested bold+generated): lead and gap spaces all 0.
      expect(hidden[1]?.lead).toEqual([0, 0]);
      expect(hidden[1]?.gap).toEqual([0, 0, 0, 0]);
      // Person-typed text behaves identically.
      expect(hidden[2]?.lead).toEqual([0, 0]);
      expect(hidden[2]?.gap).toEqual([0, 0]);
      // A visible problem Citation keeps its lead space even in AI-written text.
      expect(hidden[3]?.lead).toHaveLength(1);
      expect(hidden[3]?.lead[0]).toBeGreaterThan(0);

      // Copying an AI-written cited sentence keeps the numbered footnote markers as today.
      await editor.evaluate((dom) => {
        const instance = (dom as unknown as { editor: Editor }).editor;
        const firstParagraph = instance.state.doc.child(0);
        instance.commands.setTextSelection({ from: 1, to: 1 + firstParagraph.content.size });
      });
      await window.keyboard.press("ControlOrMeta+c");
      const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
      expect(copied).toContain(`${copy.oneBeforeComma}[1]${copy.oneBetween}[2]${copy.stop}`);
      await editor.evaluate((dom) => {
        (dom as unknown as { editor: Editor }).editor.commands.setTextSelection(1);
      });

      // Show Citation numbers (Numbered): every lead space returns while gap spaces stay 0.
      await runCommandNamed(window, "mind.citationNumbers", "citation.numbers.show");
      await expect(hiddenChips(editor)).toHaveCount(0);
      await screenshot(window, `ai-citation-space-numbered-${language}`);

      const numbered = await measureParagraphs();
      for (const widthsOfLine of [
        numbered[0]?.lead ?? [],
        numbered[1]?.lead ?? [],
        numbered[2]?.lead ?? [],
        numbered[3]?.lead ?? [],
      ]) {
        expect(widthsOfLine.length).toBeGreaterThan(0);
        for (const width of widthsOfLine) expect(width).toBeGreaterThan(0);
      }
      expect(numbered[1]?.gap).toEqual([0, 0, 0, 0]);
      expect(numbered[2]?.gap).toEqual([0, 0]);
    } finally {
      await app.close();
    }
  });
}

const WRAP_COPY = {
  en: {
    part1: "The Harbour Operations Manual reports that the South Berth Upgrade cost £3.1 million ",
    part2:
      ", and engineers checked every concrete piling along the outer quay wall throughout the autumn maintenance window before any winter ferries resumed service across the main shipping channel. The Kestrel Bay budget table lists 3,100,000 for the South Berth Upgrade ",
    part3:
      ", while the North Pier audit report records £2.4 million spent across both eastern slips and confirms the final settlement stayed within the harbour authority's approved reserve for the fiscal year.",
    listPart1:
      "Monthly engineering inspections confirmed the South Berth Upgrade cost £3.1 million ",
    listPart2:
      ", and crews documented every tide gauge reading along the breakwater from January through December without finding any structural settlement.",
    cellPart1: "The Kestrel Bay budget table records 3,100,000 for the South Berth Upgrade ",
    cellPart2:
      ", and the North Pier audit report confirms final spending remained within the approved capital reserve throughout every quarterly review across the harbour authority's operating accounts.",
    headingPart1: "Summary of the South Berth Upgrade expenditure and audit ",
    headingPart2: ", across the Kestrel Bay harbour maintenance programme for the full fiscal year",
    quotePart1: "The harbour authority confirmed that the South Berth Upgrade cost £3.1 million ",
    quotePart2:
      ", and every contractor invoice along the outer pier cleared final inspection before the autumn storms arrived in October.",
  },
  "zh-CN": {
    part1: "港口运营手册记录南泊位改造工程共花费 310 万英镑 ",
    part2:
      "，工程团队在秋季维护窗口期逐一检查了外码头防波堤沿线的每一根混凝土桩基，确认冬季渡轮恢复主航道通航前所有设施状态良好。茶隼湾预算表列出了 310 万英镑的南泊位改造经费 ",
    part3:
      "，同时北码头审计报告记录东侧两座船坞共支出 240 万英镑，并确认最终结算金额仍在港务局本财政年度核准的准备金范围之内。",
    listPart1: "月度工程巡检确认南泊位改造工程总计花费 310 万英镑 ",
    listPart2:
      "，技术人员从一月到十二月完整记录了防波堤沿线全部潮位计读数，未发现任何结构沉降或位移异常，同时按季度复核外码头全部混凝土护岸与导航灯桩的维护台账。",
    cellPart1: "茶隼湾预算表记录南泊位改造经费为 310 万英镑 ",
    cellPart2:
      "，北码头审计报告确认最终支出保持在核准的资本准备金范围内，并在港务局运营账目各季度复核中全部核验无误，未产生任何超支或追加拨款事项。",
    headingPart1: "茶隼湾港务局南泊位改造经费支出与年度审计摘要 ",
    headingPart2: "，涵盖外码头维护计划与北码头东侧船坞全年最终结算核查结果及全部季度财务复核明细",
    quotePart1: "港务局在年度公报中确认南泊位改造工程花费 310 万英镑 ",
    quotePart2:
      "，外码头沿线全部承包商账单均已在十月秋季风暴来临前通过终验并完成财务核销归档，港务工程部门随后将全部验收记录纳入下一年度防波堤维护基准。",
  },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`wrapped cited lines keep even line pitch in AI text, typed text, and every container (${language})`, async () => {
    test.setTimeout(180_000);
    const copy = WRAP_COPY[language];
    await writeFile(join(sources, "Harbour.pdf"), HARBOUR_REPORT);
    const { app, window } = await launchApp(dataDir, { citationNumbers: false });
    try {
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1100, 900);
      await addDocuments(window, [join(sources, "Harbour.pdf")]);
      const [harbour] = await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
      );
      const cite = (page: number, quote: string) => ({
        type: "citation",
        attrs: {
          documentId: harbour?.id,
          documentName: "Harbour",
          contentHash: harbour?.contentHash,
          pageFrom: page,
          pageTo: page,
          location: null,
          quote,
          check: "found",
          checkReason: null,
        },
      });
      const c1 = cite(1, "The South Berth Upgrade cost £3.1 million in 2026.");
      const c2 = cite(2, "The budget table lists 3,100,000 for the South Berth Upgrade.");
      const c3 = cite(3, "The North Pier audit report records £2.4 million spent.");
      const ai = (value: string) => ({
        type: "text",
        text: value,
        marks: [{ type: "generated" }],
      });

      await newMind(window);
      const editor = window.getByTestId("mind-editor");
      await editor.evaluate(
        (dom, content) => {
          (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
        },
        [
          // 0: AI-written wrapped paragraph with 1 Citation and 3 side-by-side Citations.
          paragraph(
            ai(copy.part1),
            c1,
            ai(copy.part2),
            c1,
            ai(" "),
            c2,
            ai(" "),
            c3,
            ai(copy.part3),
          ),
          // 1: Person-typed wrapped paragraph with 1 Citation and 3 side-by-side Citations.
          paragraph(
            text(copy.part1),
            c1,
            text(copy.part2),
            c1,
            text(" "),
            c2,
            text(" "),
            c3,
            text(copy.part3),
          ),
          // 2: List item with hidden Citation.
          {
            type: "bulletList",
            content: [
              {
                type: "listItem",
                content: [paragraph(ai(copy.listPart1), c1, ai(copy.listPart2))],
              },
            ],
          },
          // 3: Table cell with hidden Citation.
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [paragraph(ai(copy.cellPart1), c2, ai(copy.cellPart2))],
                  },
                ],
              },
            ],
          },
          // 4: Heading with hidden Citation.
          {
            type: "heading",
            attrs: { level: 2 },
            content: [ai(copy.headingPart1), c1, ai(copy.headingPart2)],
          },
          // 5: Quote Block with hidden Citation.
          {
            type: "blockquote",
            content: [paragraph(ai(copy.quotePart1), c1, ai(copy.quotePart2))],
          },
        ],
      );

      await expect(editor.getByTestId("citation")).toHaveCount(12);
      await expect(hiddenChips(editor)).toHaveCount(12);
      await screenshot(window, `citation-line-pitch-hidden-${language}`);

      const measureBlocks = () =>
        editor.evaluate((dom) => {
          const lineTops = (block: Element | null) => {
            if (!block) return [] as number[];
            const tops: number[] = [];
            const walker = dom.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              const parent = node.parentElement;
              if (
                parent?.closest(
                  '[contenteditable="false"], .citation-lead-space, .citation-gap-space',
                )
              ) {
                continue;
              }
              const range = dom.ownerDocument.createRange();
              range.selectNodeContents(node);
              for (const rect of range.getClientRects()) {
                if (rect.width <= 0 || rect.height <= 0) continue;
                const existing = tops.find((top) => Math.abs(top - rect.top) < 4);
                if (existing === undefined) tops.push(rect.top);
              }
            }
            tops.sort((a, b) => a - b);
            return tops;
          };
          const pitchesOf = (block: Element | null) => {
            const tops = lineTops(block);
            const pitches = tops
              .slice(1)
              .map((top, i) => Number((top - (tops[i] ?? 0)).toFixed(2)));
            const spread =
              pitches.length > 0
                ? Number((Math.max(...pitches) - Math.min(...pitches)).toFixed(2))
                : 0;
            return { lines: tops.length, pitches, spread };
          };
          const paragraphs = [...dom.querySelectorAll(":scope > p")];
          return {
            aiParagraph: pitchesOf(paragraphs[0] ?? null),
            typedParagraph: pitchesOf(paragraphs[1] ?? null),
            listItem: pitchesOf(dom.querySelector("li > p")),
            tableCell: pitchesOf(dom.querySelector("td > p")),
            heading: pitchesOf(dom.querySelector("h2")),
            blockquote: pitchesOf(dom.querySelector("blockquote > p")),
          };
        });

      const assertEven = (measured: Awaited<ReturnType<typeof measureBlocks>>, label: string) => {
        expect(measured.aiParagraph.lines, `${label} aiParagraph lines`).toBeGreaterThanOrEqual(4);
        expect(
          measured.aiParagraph.spread,
          `${label} aiParagraph pitches=${JSON.stringify(measured.aiParagraph.pitches)}`,
        ).toBeLessThanOrEqual(0.5);
        expect(
          measured.typedParagraph.lines,
          `${label} typedParagraph lines`,
        ).toBeGreaterThanOrEqual(4);
        expect(
          measured.typedParagraph.spread,
          `${label} typedParagraph pitches=${JSON.stringify(measured.typedParagraph.pitches)}`,
        ).toBeLessThanOrEqual(0.5);
        for (const [name, block] of [
          ["listItem", measured.listItem],
          ["tableCell", measured.tableCell],
          ["heading", measured.heading],
          ["blockquote", measured.blockquote],
        ] as const) {
          expect(block.lines, `${label} ${name} lines`).toBeGreaterThanOrEqual(3);
          expect(
            block.spread,
            `${label} ${name} pitches=${JSON.stringify(block.pitches)}`,
          ).toBeLessThanOrEqual(0.5);
        }
      };

      assertEven(await measureBlocks(), `hidden (${language})`);

      await runCommandNamed(window, "mind.citationNumbers", "citation.numbers.show");
      await expect(hiddenChips(editor)).toHaveCount(0);
      await screenshot(window, `citation-line-pitch-numbered-${language}`);
      assertEven(await measureBlocks(), `numbered (${language})`);
    } finally {
      await app.close();
    }
  });
}

const CARD_PLACE_COPY = {
  en: {
    topLead:
      "Summary: The 07:40 crossing from North Pier recorded steady channel conditions while the Harbour Operations Manual confirms the South Berth Upgrade cost £3.1 million ",
    topTail: ".",
    topPhrase: "07:40 crossing from North Pier",
    midLead:
      "Engineers inspected every breakwater piling along the outer quay wall throughout autumn, checked each tidal gauge twice a week, reviewed the reserve ledger with the harbour master, and verified that the Harbour Operations Manual says the South Berth Upgrade cost £3.1 million ",
    midTail: ". ",
    midNextLead: "A second filing records that the North Pier audit spent £2.4 million ",
    midNextTail: " before winter ferries returned.",
    midPhrase: "says the South Berth Upgrade cost £3.1 million",
    midNextPhrase: "North Pier audit spent £2.4 million",
    listLead: "Monthly inspections confirm the South Berth Upgrade cost £3.1 million ",
    listTail: " across all slips.",
    listPhrase: "Monthly inspections confirm",
    cellLead: "The North Pier audit report records £2.4 million spent ",
    cellTail: " this year.",
    cellPhrase: "records £2.4 million spent",
    bottomLead:
      "The final closing memorandum reviewed all harbour accounts at year end and confirms that £2.4 million was spent at North Pier ",
    bottomTail: ", leaving the reserve intact.",
    bottomPhrase: "£2.4 million was spent at North Pier",
  },
  "zh-CN": {
    topLead:
      "摘要：北码头 07:40 渡轮航次记录了平稳的航道通行状况，同时港口运营手册与港务局财务备案均确认南泊位改造工程花费 310 万英镑 ",
    topTail: "。",
    topPhrase: "北码头 07:40 渡轮航次",
    midLead:
      "工程团队在秋季逐一检查了外码头防波堤沿线的全部混凝土桩基，每周两次核验潮位仪读数，检查了防浪墙伸缩缝与北侧系缆柱的沉降记录，并与港务主管及财务顾问共同复核了准备金总账，最终确认港口运营手册记录该项改造工程花费 310 万英镑 ",
    midTail: "。",
    midNextLead: "另一份备案文件记录北码头年度审计支出为 240 万英镑 ",
    midNextTail: "，并在冬季渡轮复航前完成收尾。",
    midPhrase: "记录该项改造工程花费 310 万英镑",
    midNextPhrase: "北码头年度审计支出为 240 万英镑",
    listLead: "月度巡检确认南泊位改造经费为 310 万英镑 ",
    listTail: "，覆盖全部船坞。",
    listPhrase: "南泊位改造经费为 310 万英镑",
    cellLead: "北码头审计报告记录年度支出为 240 万英镑 ",
    cellTail: "，未超出预算。",
    cellPhrase: "记录年度支出为 240 万英镑",
    bottomLead:
      "最终结项备忘录在年末全面复核了全部港务账户与泊位维护清单，确认北码头共支出 240 万英镑 ",
    bottomTail: "，准备金余额充足。",
    bottomPhrase: "确认北码头共支出 240 万英镑",
  },
} as const;

for (const language of ["en", "zh-CN"] as const) {
  test(`Citation card clears every line of a wrapped sentence, keeps its stepper inside the card and off the tab strip, in hidden and Numbered styles (${language})`, async () => {
    test.setTimeout(180_000);
    const copy = CARD_PLACE_COPY[language];
    await writeFile(join(sources, "Harbour.pdf"), HARBOUR_REPORT);
    const { app, window } = await launchApp(dataDir, { citationNumbers: false });
    try {
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1280, 820);
      await addDocuments(window, [join(sources, "Harbour.pdf")]);
      const [harbour] = await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
      );
      const cite = (page: number, quote: string) => ({
        type: "citation",
        attrs: {
          documentId: harbour?.id,
          documentName: "Harbour",
          contentHash: harbour?.contentHash,
          pageFrom: page,
          pageTo: page,
          location: null,
          quote,
          check: "found",
          checkReason: null,
        },
      });
      const c1 = cite(1, "The South Berth Upgrade cost £3.1 million in 2026.");
      const c2 = cite(2, "The budget table lists 3,100,000 for the South Berth Upgrade.");
      const c3 = cite(3, "The North Pier audit report records £2.4 million spent.");
      const ai = (value: string) => ({
        type: "text",
        text: value,
        marks: [{ type: "generated" }],
      });
      const fillers = Array.from({ length: 14 }, (_, i) =>
        paragraph(text(`Harbour log entry ${i + 1}: steady channel conditions along the pier.`)),
      );

      await newMind(window);
      const editor = window.getByTestId("mind-editor");
      await editor.evaluate(
        (dom, content) => {
          (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
        },
        [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [text("Harbour review")],
          },
          paragraph(text("Prepared for the quarterly operations meeting.")),
          paragraph(text("All figures below come from the audited harbour filings.")),
          // 2-line wrapped sentence near the top of the Note with three side-by-side Citations (chips 0, 1, 2).
          // At this height (~230 px), the old top-placed card covered line 1 and pushed its stepper onto the tab strip (#4309).
          paragraph(ai(copy.topLead), c1, ai(" "), c2, ai(" "), c3, ai(copy.topTail)),
          paragraph(text("Spacer one between the opening summary and the main body.")),
          // 3-line wrapped sentence in the middle of the window (chip 3), followed by another cited sentence (chip 4).
          paragraph(
            ai(copy.midLead),
            c1,
            ai(copy.midTail),
            ai(copy.midNextLead),
            c3,
            ai(copy.midNextTail),
          ),
          // List item (chip 5).
          {
            type: "bulletList",
            content: [
              {
                type: "listItem",
                content: [paragraph(ai(copy.listLead), c1, ai(copy.listTail))],
              },
            ],
          },
          // Table cell (chip 6).
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [paragraph(ai(copy.cellLead), c3, ai(copy.cellTail))],
                  },
                ],
              },
            ],
          },
          ...fillers,
          // 2-line wrapped sentence near the bottom of the window when scrolled there (chip 7).
          paragraph(ai(copy.bottomLead), c3, ai(copy.bottomTail)),
          ...Array.from({ length: 10 }, (_, i) =>
            paragraph(
              text(`Closing harbour log entry ${i + 1}: routine channel soundings recorded.`),
            ),
          ),
        ],
      );

      await expect(editor.getByTestId("citation")).toHaveCount(8);
      await expect(hiddenChips(editor)).toHaveCount(8);

      const card = window.getByTestId("citation-card");
      const measureLayout = (chipIndex: number, sentenceText: string) =>
        editor.evaluate(
          (dom, { index, snippet }) => {
            const popover = document.querySelector<HTMLElement>('[data-testid="citation-card"]');
            const boxEl = popover?.querySelector<HTMLElement>(".citation-card") ?? popover;
            const pagerEl = popover?.querySelector<HTMLElement>('[data-testid="citation-run"]');
            const stripEl = dom
              .closest('[data-testid="tab-group"]')
              ?.querySelector<HTMLElement>('[data-testid="tab-strip"]');
            const measureEl = dom.closest<HTMLElement>(".mind-measure");
            const chipEl = dom.querySelectorAll<HTMLElement>('[data-testid="citation-chip"]')[
              index
            ];
            if (!popover || !boxEl || !chipEl) return null;
            const block = chipEl.closest("p, h1, h2, h3, h4, h5, h6, td, th, li");
            if (!block) return null;
            const trimmed = snippet.trim();
            const rects: { top: number; bottom: number; left: number; right: number }[] = [];
            const walker = dom.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              if (
                node.parentElement?.closest(
                  '[contenteditable="false"], .citation-lead-space, .citation-gap-space',
                )
              ) {
                continue;
              }
              const content = node.textContent ?? "";
              const at = content.indexOf(trimmed);
              if (at < 0) continue;
              const range = dom.ownerDocument.createRange();
              range.setStart(node, at);
              range.setEnd(node, at + trimmed.length);
              for (const rect of range.getClientRects()) {
                if (rect.width > 0 && rect.height > 0) {
                  rects.push({
                    top: Number(rect.top.toFixed(2)),
                    bottom: Number(rect.bottom.toFixed(2)),
                    left: Number(rect.left.toFixed(2)),
                    right: Number(rect.right.toFixed(2)),
                  });
                }
              }
              break;
            }
            const chipRect = chipEl.getBoundingClientRect();
            const lines: { top: number; bottom: number }[] = [];
            for (const rect of rects) {
              const existing = lines.find((line) => Math.abs(line.top - rect.top) <= 6);
              if (existing) {
                existing.top = Math.min(existing.top, rect.top);
                existing.bottom = Math.max(existing.bottom, rect.bottom);
              } else {
                lines.push({ top: rect.top, bottom: rect.bottom });
              }
            }
            const cardRect = boxEl.getBoundingClientRect();
            const popoverRect = popover.getBoundingClientRect();
            const pagerRect = pagerEl?.getBoundingClientRect() ?? null;
            const stripRect = stripEl?.getBoundingClientRect() ?? null;
            const measureRect = measureEl?.getBoundingClientRect() ?? null;
            return {
              lines,
              chipTop: Number(chipRect.top.toFixed(2)),
              chipBottom: Number(chipRect.bottom.toFixed(2)),
              chipHeight: Number(chipRect.height.toFixed(2)),
              card: {
                left: Number(cardRect.left.toFixed(2)),
                top: Number(cardRect.top.toFixed(2)),
                right: Number(cardRect.right.toFixed(2)),
                bottom: Number(cardRect.bottom.toFixed(2)),
                width: Number(cardRect.width.toFixed(2)),
              },
              popover: {
                left: Number(popoverRect.left.toFixed(2)),
                top: Number(popoverRect.top.toFixed(2)),
                right: Number(popoverRect.right.toFixed(2)),
                bottom: Number(popoverRect.bottom.toFixed(2)),
              },
              pager: pagerRect
                ? {
                    left: Number(pagerRect.left.toFixed(2)),
                    top: Number(pagerRect.top.toFixed(2)),
                    right: Number(pagerRect.right.toFixed(2)),
                    bottom: Number(pagerRect.bottom.toFixed(2)),
                  }
                : null,
              stripBottom: stripRect ? Number(stripRect.bottom.toFixed(2)) : 0,
              measure: measureRect
                ? {
                    left: Number(measureRect.left.toFixed(2)),
                    right: Number(measureRect.right.toFixed(2)),
                    width: Number(measureRect.width.toFixed(2)),
                  }
                : null,
              viewport: { width: globalThis.innerWidth, height: globalThis.innerHeight },
            };
          },
          { index: chipIndex, snippet: sentenceText },
        );

      const assertClear = async (
        chipIndex: number,
        sentenceText: string,
        label: string,
        opts: { side: "above" | "below"; minLines?: number; expectPager?: boolean },
      ) => {
        await expect(card).toBeVisible();
        await motionSettled(window);
        const m = await measureLayout(chipIndex, sentenceText);
        expect(m, `${label}: measured layout`).not.toBeNull();
        if (!m) return;
        expect(m.lines.length, `${label}: sentence line count`).toBeGreaterThanOrEqual(
          opts.minLines ?? 1,
        );
        const firstTop = Math.min(...m.lines.map((line) => line.top));
        const lastBottom = Math.max(
          ...m.lines.map((line) => line.bottom),
          m.chipHeight > 1 ? m.chipBottom : Number.NEGATIVE_INFINITY,
        );
        // No line box of the underlined words overlaps the card or popover.
        for (const [i, line] of m.lines.entries()) {
          const overlaps = m.popover.top < line.bottom && m.popover.bottom > line.top;
          expect(
            overlaps,
            `${label}: popover [${m.popover.top}..${m.popover.bottom}] overlaps line ${i + 1} [${line.top}..${line.bottom}]`,
          ).toBe(false);
        }
        if (opts.side === "below") {
          expect(
            m.card.top,
            `${label}: card top ${m.card.top} should be below last line ${lastBottom}`,
          ).toBeGreaterThanOrEqual(lastBottom + 4);
          expect(m.card.top - lastBottom, `${label}: gap below last line`).toBeLessThanOrEqual(14);
        } else {
          expect(
            m.card.bottom,
            `${label}: card bottom ${m.card.bottom} should be above first line ${firstTop}`,
          ).toBeLessThanOrEqual(firstTop - 4);
          expect(firstTop - m.card.bottom, `${label}: gap above first line`).toBeLessThanOrEqual(
            14,
          );
        }
        // Neither card nor stepper overlaps the tab strip.
        expect(
          m.popover.top,
          `${label}: popover top ${m.popover.top} overlaps tab strip bottom ${m.stripBottom}`,
        ).toBeGreaterThanOrEqual(m.stripBottom);
        expect(
          m.card.top,
          `${label}: card top ${m.card.top} overlaps tab strip bottom ${m.stripBottom}`,
        ).toBeGreaterThanOrEqual(m.stripBottom);
        // Sideways: inside the Note's column when it fits, and inside the window always.
        expect(m.card.left, `${label}: inside viewport left`).toBeGreaterThanOrEqual(0);
        expect(m.card.right, `${label}: inside viewport right`).toBeLessThanOrEqual(
          m.viewport.width,
        );
        if (m.measure && m.measure.width >= m.card.width) {
          expect(
            m.card.left,
            `${label}: card left ${m.card.left} inside Note column left ${m.measure.left}`,
          ).toBeGreaterThanOrEqual(m.measure.left - 0.5);
          expect(
            m.card.right,
            `${label}: card right ${m.card.right} inside Note column right ${m.measure.right}`,
          ).toBeLessThanOrEqual(m.measure.right + 0.5);
        }
        if (opts.expectPager) {
          expect(m.pager, `${label}: stepper present`).not.toBeNull();
          if (m.pager) {
            expect(
              m.pager.top >= m.card.top - 0.5 &&
                m.pager.bottom <= m.card.bottom + 0.5 &&
                m.pager.left >= m.card.left - 0.5 &&
                m.pager.right <= m.card.right + 0.5,
              `${label}: stepper ${JSON.stringify(m.pager)} outside card ${JSON.stringify(m.card)}`,
            ).toBe(true);
            expect(m.pager.top, `${label}: stepper overlaps tab strip`).toBeGreaterThanOrEqual(
              m.stripBottom,
            );
          }
        }
      };

      // 1. 2-line wrapped sentence at the top of the Note with 3 side-by-side Citations ("1 of 3" .. "3 of 3").
      await pressOn(window, editor, copy.topPhrase);
      await expect(card).toBeVisible();
      await motionSettled(window);
      await screenshot(window, `wrapped-citation-top-${language}`);
      await assertClear(0, copy.topLead, `top 2-line 1 of 3 (${language})`, {
        side: "below",
        minLines: 2,
        expectPager: true,
      });
      await pointAndClick(window, card.getByTestId("citation-run-next"));
      await assertClear(1, copy.topLead, `top 2-line 2 of 3 (${language})`, {
        side: "below",
        minLines: 2,
        expectPager: true,
      });
      await pointAndClick(window, card.getByTestId("citation-run-next"));
      await assertClear(2, copy.topLead, `top 2-line 3 of 3 (${language})`, {
        side: "below",
        minLines: 2,
        expectPager: true,
      });
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();

      // 2. 3-line wrapped sentence in the middle of the window: press, keyboard, and next Citation in paragraph.
      await pressOn(window, editor, copy.midPhrase);
      await assertClear(3, copy.midLead, `middle 3-line pressed (${language})`, {
        side: "below",
        minLines: 3,
      });
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();

      await editor.getByTestId("citation-chip").nth(3).focus();
      await assertClear(3, copy.midLead, `middle 3-line keyboard (${language})`, {
        side: "below",
        minLines: 3,
      });
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();

      await pressOn(window, editor, copy.midNextPhrase);
      await assertClear(4, copy.midNextLead, `middle second sentence (${language})`, {
        side: "below",
      });
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();

      // 3. List item and table cell.
      await pressOn(window, editor, copy.listPhrase);
      await assertClear(5, copy.listLead, `list item (${language})`, { side: "below" });
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();

      await pressOn(window, editor, copy.cellPhrase);
      await assertClear(6, copy.cellLead, `table cell (${language})`, { side: "below" });
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();

      const scrollChipNearBottom = async (chipIndex: number) => {
        await editor.evaluate((dom, index) => {
          const scroller = dom.closest(".mind-scroller");
          const chipEl = dom.querySelectorAll<HTMLElement>('[data-testid="citation-chip"]')[index];
          if (!scroller || !chipEl) return;
          const scrollerRect = scroller.getBoundingClientRect();
          const chipRect = chipEl.getBoundingClientRect();
          // Place the chip's line ~80 px above the bottom of the scroller so no 200 px card fits below.
          scroller.scrollTop += chipRect.bottom - (scrollerRect.bottom - 80);
        }, chipIndex);
        await motionSettled(window);
      };

      // 4. 2-line wrapped sentence at the bottom of the window (no room below -> flips above line 1).
      await scrollChipNearBottom(7);
      await pressOn(window, editor, copy.bottomPhrase);
      await expect(card).toBeVisible();
      await motionSettled(window);
      await screenshot(window, `wrapped-citation-bottom-${language}`);
      await assertClear(7, copy.bottomLead, `bottom 2-line (${language})`, {
        side: "above",
        minLines: 2,
      });
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();

      // 5. Numbered style follows the same rule (top 2-line, middle 3-line, bottom 2-line).
      await runCommandNamed(window, "mind.citationNumbers", "citation.numbers.show");
      await expect(hiddenChips(editor)).toHaveCount(0);
      await editor.evaluate((dom) => {
        const scroller = dom.closest(".mind-scroller");
        if (scroller) scroller.scrollTop = 0;
      });
      await motionSettled(window);

      await editor.getByTestId("citation-chip").nth(0).focus();
      await assertClear(0, copy.topLead, `numbered top 2-line (${language})`, {
        side: "below",
        minLines: 2,
      });
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();

      await editor.getByTestId("citation-chip").nth(3).focus();
      await assertClear(3, copy.midLead, `numbered middle 3-line (${language})`, {
        side: "below",
        minLines: 3,
      });
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();

      await scrollChipNearBottom(7);
      await editor.getByTestId("citation-chip").nth(7).focus();
      await assertClear(7, copy.bottomLead, `numbered bottom 2-line (${language})`, {
        side: "above",
        minLines: 2,
      });
      await window.keyboard.press("Escape");
      await expect(card).toBeHidden();
    } finally {
      await app.close();
    }
  });
}
