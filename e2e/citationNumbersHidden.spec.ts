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
