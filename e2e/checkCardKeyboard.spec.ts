import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { type MessageKey, type MessageParams, translate } from "../src/shared/i18n";
import { comparableSentence } from "../src/shared/sentences";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  focusSettled,
  launchApp,
  markShownFor,
  motionSettled,
  newMind,
  pointAndClick,
  pointAt,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  tokenColor,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/*
 * A sentence's check card is a non-modal dialog (#1762): the "Show the check
 * for this sentence" command in ⌘K opens it with the focus on its first
 * action, Tab and Shift+Tab move through the actions in reading order and
 * wrap inside it, and Esc closes it with the caret back in the sentence. The
 * card's ⋯ opens from the keyboard, and its menu closes when Tab leaves it,
 * so no menu outlives the focus. The checks are written into the page, so no
 * model is involved.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
const screenshot = async (window: Page, name: string) => {
  if (!SCREENSHOTS) return;
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
};

const TIDES = buildPdf([
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
]);

const WORDS = {
  en: {
    supported: "Spring tides happen at new moon and at full moon.",
    partlyStart: "Staff may work from home",
    partlyEnd: " two days a week.",
    partlyCovered: "home working two days a week",
    partlyUncovered: "staff in general",
    citedStart: "Harbours publish the times of high water",
    citedEnd: " every twelve months.",
    citedWhy: "Your Citation covers the yearly figure, not the planning advice.",
    contradicted: "The agreement says the facilities end in 2027.",
    says: "The agreement says the facilities end on 14 February 2029.",
    notChecked: "The model was not able to check this one.",
    nothing: "Penguins nest on the harbour cliffs.",
    alreadyStart: "The harbour records tide tables each",
    alreadyEnd: " year.",
    alreadyCited: "The harbour records tide tables each year.",
    widenStart: "The harbour publishes tide tables every twelve",
    widenEnd: " months for the crews.",
    widenCited: "The harbour publishes tide tables every twelve months",
    widenSentence: "The harbour publishes tide tables every twelve months for the crews.",
    replaceStart: "The harbour files tide tables every",
    replaceEnd: " season.",
    replaceSentence: "The harbour files tide tables every season.",
    checking: "The harbour is checking this sentence now.",
    listFirst: "First point",
    listSecond: "Second point",
    cellA: "Cell A",
    cellB: "Cell B",
  },
  "zh-CN": {
    supported: "春潮发生在新月和满月。",
    partlyStart: "员工每周可以在家办公",
    partlyEnd: "两天。",
    partlyCovered: "每周在家办公两天",
    partlyUncovered: "所有员工",
    citedStart: "港口每 12 个月公布一次高潮时间",
    citedEnd: "，让船员提前计划。",
    citedWhy: "你的引用只支持每年的数据，不支持计划建议。",
    contradicted: "协议规定这些贷款在 2027 年到期。",
    says: "协议规定这些贷款在 2029 年 2 月 14 日到期。",
    notChecked: "模型这次没能核对这一句。",
    nothing: "企鹅在港口悬崖上筑巢。",
    alreadyStart: "港口每年记录潮汐",
    alreadyEnd: "表。",
    alreadyCited: "港口每年记录潮汐表。",
    widenStart: "港口每十二个月为船员",
    widenEnd: "公布一次潮汐表。",
    widenCited: "港口每十二个月",
    widenSentence: "港口每十二个月为船员公布一次潮汐表。",
    replaceStart: "港口每个季度公布潮汐",
    replaceEnd: "表。",
    replaceSentence: "港口每个季度公布潮汐表。",
    checking: "港口正在核对这句话。",
    listFirst: "第一点",
    listSecond: "第二点",
    cellA: "单元格甲",
    cellB: "单元格乙",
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

const claimMark = (
  id: string,
  state: string,
  text: string,
  checkedAt: string,
  extra: Record<string, unknown> = {},
) => ({
  type: "claimCheck",
  attrs: {
    id,
    request: "check-1",
    action: "check-against-documents",
    state,
    text,
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt,
    ...extra,
  },
});
const marked = (text: string, mark: object) => ({ type: "text", text, marks: [mark] });
const paragraph = (...content: object[]) => ({ type: "paragraph", content });

/** The caret of the Mind, as a position in its document. */
const caretOf = (editor: Locator) =>
  editor.evaluate((dom) => (dom as unknown as { editor: Editor }).editor.state.selection.head);

/** The words of the table cell the caret is in. */
const cellAtCaret = (editor: Locator) =>
  editor.evaluate((dom) => {
    const node = dom.ownerDocument.getSelection()?.anchorNode ?? null;
    const element = node instanceof Element ? node : node?.parentElement;
    return element?.closest("td, th")?.textContent?.trim() ?? "";
  });

/** Puts the caret inside the sentence that starts with `wanted`, as the User would have typed it there. */
const cursorIn = (editor: Locator, wanted: string) =>
  editor.evaluate((dom, start) => {
    const note = (dom as unknown as { editor: Editor }).editor;
    let at = -1;
    note.state.doc.descendants((node, pos) => {
      const index = node.isText ? (node.text?.indexOf(start) ?? -1) : -1;
      if (at < 0 && index >= 0) at = pos + index + 1;
    });
    if (at < 0) throw new Error(`No sentence starting “${start}”.`);
    note.chain().focus().setTextSelection(at).run();
  }, wanted);

/** The "Show the check for this sentence" command, typed in ⌘K and run with Enter. */
async function showCheckFromCommand(window: Page, label: string): Promise<void> {
  await window.keyboard.press("ControlOrMeta+k");
  await expect(window.getByTestId("palette-search")).toBeFocused();
  await window.keyboard.type(label);
  const palette = window.getByTestId("palette");
  await expect(palette.locator('[data-key="command:check.showCard"]')).toBeVisible();
  await expect(palette.locator('[role="option"][aria-selected="true"]')).toHaveAttribute(
    "data-key",
    "command:check.showCard",
  );
  await window.keyboard.press("Enter");
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a check card opens from the keyboard, its actions take Tab and wrap, and Esc gives the caret back (${language})`, async () => {
    test.setTimeout(240_000);
    const words = WORDS[language];
    const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);
    const partly = `${words.partlyStart}${words.partlyEnd}`;
    const cited = `${words.citedStart}${words.citedEnd}`;
    await writeFile(join(sources, "Tides.pdf"), TIDES);
    const { app, window } = await launchApp(dataDir);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1100, 900);
    await addDocuments(window, [join(sources, "Tides.pdf")]);
    const [tides] = await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
    );
    const passage = {
      passageId: "passage-1",
      documentId: tides?.id,
      documentName: "Tides",
      contentHash: tides?.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Harbours publish the times of high water every 12 months.",
      check: "found",
      checkReason: null,
    };

    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    // Checked after the Document was added, so the card offers no "added since" line.
    const checkedAt = new Date(Date.now() + 60_000).toISOString();
    const check = (id: string, state: string, text: string, extra: Record<string, unknown> = {}) =>
      claimMark(id, state, text, checkedAt, extra);
    const evidenceOf = (passageId: string, quote: string) => ({ ...passage, passageId, quote });
    const citedMark = check("check-cited", "unsupported", cited, {
      unsupported: { reason: words.citedWhy, covered: null, uncovered: null },
    });
    const alreadyMark = check("check-already", "supported", words.alreadyCited, {
      evidence: evidenceOf("passage-already", words.alreadyCited),
    });
    const widenMark = check("check-widen", "supported", words.widenSentence, {
      evidence: evidenceOf("passage-widen", words.widenSentence),
    });
    const replaceMark = check("check-replace", "supported", words.replaceSentence, {
      evidence: evidenceOf("passage-replace", words.replaceSentence),
    });
    await editor.evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
      },
      [
        paragraph(
          marked(
            words.supported,
            check("check-supported", "supported", words.supported, { evidence: passage }),
          ),
        ),
        paragraph(
          marked(
            partly,
            check("check-partly", "unsupported", partly, {
              unsupported: {
                reason: null,
                covered: words.partlyCovered,
                uncovered: words.partlyUncovered,
                quoted: passage,
              },
            }),
          ),
        ),
        paragraph(
          marked(words.citedStart, citedMark),
          { type: "citation", attrs: passage },
          marked(words.citedEnd, citedMark),
        ),
        paragraph(
          marked(
            words.contradicted,
            check("check-contradicted", "contradicted", words.contradicted, {
              evidence: passage,
              says: words.says,
            }),
          ),
        ),
        paragraph(
          marked(
            words.notChecked,
            check("check-not-checked", "not-checked", words.notChecked, { reason: "refused" }),
          ),
        ),
        paragraph(marked(words.nothing, check("check-nothing", "unsupported", words.nothing))),
        // A Citation on the Passage the check found, one the check found more of, and one that doesn't hold.
        paragraph(
          marked(words.alreadyStart, alreadyMark),
          {
            type: "citation",
            attrs: {
              ...evidenceOf("passage-already-cite", words.alreadyCited),
              check: "found",
            },
          },
          marked(words.alreadyEnd, alreadyMark),
        ),
        paragraph(
          marked(words.widenStart, widenMark),
          {
            type: "citation",
            attrs: { ...evidenceOf("passage-widen-cite", words.widenCited), check: "found" },
          },
          marked(words.widenEnd, widenMark),
        ),
        paragraph(
          marked(words.replaceStart, replaceMark),
          {
            type: "citation",
            attrs: {
              ...evidenceOf("passage-replace-cite", words.replaceSentence),
              check: "not-found",
            },
          },
          marked(words.replaceEnd, replaceMark),
        ),
        paragraph(marked(words.checking, check("check-checking", "checking", words.checking))),
        {
          type: "bulletList",
          content: [words.listFirst, words.listSecond].map((text) => ({
            type: "listItem",
            content: [paragraph({ type: "text", text })],
          })),
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [words.cellA, words.cellB].map((text) => ({
                type: "tableHeader",
                content: [paragraph({ type: "text", text })],
              })),
            },
          ],
        },
      ],
    );
    await expect(window.getByTestId("claim-mark")).toHaveCount(10);
    const card = window.getByTestId("claim-card");

    // A card's quote opens the page and comes first in reading order, before its Location line
    // and its buttons (#2869): it is read out by its words.
    const states = [
      {
        check: "supported",
        sentence: words.supported,
        starts: words.supported.slice(0, 20),
        first: "claim-open-quote" as const,
        name: passage.quote,
      },
      {
        check: "unsupported",
        sentence: partly,
        starts: words.partlyStart,
        first: "claim-open-quote" as const,
        name: passage.quote,
      },
      {
        check: "unsupported",
        sentence: cited,
        starts: words.citedStart.slice(0, 20),
        first: "claim-cited" as const,
        label: "claim.openCitation" as MessageKey,
        number: 1,
      },
      {
        check: "contradicted",
        sentence: words.contradicted,
        starts: words.contradicted.slice(0, 20),
        first: "claim-open-quote" as const,
        name: passage.quote,
      },
      {
        check: "not-checked",
        sentence: words.notChecked,
        starts: words.notChecked.slice(0, 20),
        first: "claim-check-again" as const,
        label: "claim.checkAgain" as MessageKey,
      },
      {
        check: "unsupported",
        // Nothing in its scope was about it (#1608).
        heading: "claim.state.notFound",
        sentence: words.nothing,
        starts: words.nothing.slice(0, 20),
        first: "claim-choose-citation" as const,
        label: "claim.chooseCitation" as MessageKey,
      },
    ] as const;

    for (const [index, state] of states.entries()) {
      await cursorIn(editor, state.starts);
      await focusSettled(window, editor);
      const caret = await caretOf(editor);
      await showCheckFromCommand(window, t("claim.showCard"));
      await expect(card).toHaveAttribute("data-check", state.check);
      await expect(card).toHaveAccessibleName(
        t("claim.card.label", {
          state: t(
            ("heading" in state ? state.heading : `claim.state.${state.check}`) as MessageKey,
          ),
          sentence: comparableSentence(state.sentence),
        }),
      );

      // The buttons the User can reach, in what is seen: the card's ⋯ on the verdict's line first,
      // then the card's own (#2869). A closed menu's items are in the card but not in the Tab order.
      const actions = card.locator("button:visible");
      const count = await actions.count();
      expect(count, "the card has an action").toBeGreaterThan(0);
      // A card with nothing under a ⋯, as Not checked, has none. A group's label, as "Says
      // otherwise", is reached by Tab but the focus starts on its quote (#3715).
      const ids = await actions.evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute("data-testid")),
      );
      const start = ids.findIndex((id) => id !== "check-menu" && id !== "claim-group-label");
      if (start > 0) await expect(actions.first()).toHaveAttribute("data-testid", "check-menu");
      const firstName =
        "name" in state
          ? state.name
          : "number" in state
            ? t(state.label, { number: state.number })
            : t(state.label);
      // The first action after the ⋯ takes the focus, and it is read out by name.
      const first = actions.nth(start);
      await expect(first).toBeFocused();
      await expect(first).toHaveAccessibleName(firstName);
      expect(await first.getAttribute("data-testid")).toBe(state.first);
      if (index === 0) {
        const ring = await first.evaluate((element) => {
          const style = getComputedStyle(element);
          return {
            shown: element.matches(":focus-visible"),
            width: style.outlineWidth,
            line: style.outlineStyle,
            color: style.outlineColor,
          };
        });
        expect(ring).toEqual({
          shown: true,
          width: "2px",
          line: "solid",
          color: await tokenColor(window, "--color-accent"),
        });
      }
      await screenshot(window, `card-keyboard-${index}-${language}`);

      // Tab visits every action in reading order, then wraps to the ⋯ and on to the first action.
      for (let at = 1; at <= count; at++) {
        await window.keyboard.press("Tab");
        await expect(actions.nth((start + at) % count)).toBeFocused();
      }
      // Shift+Tab goes back through them: from the ⋯, or the first, it wraps to the last.
      for (let at = start - 1; at >= 0; at--) {
        await window.keyboard.press("Shift+Tab");
        await expect(actions.nth(at)).toBeFocused();
      }
      await window.keyboard.press("Shift+Tab");
      await expect(actions.last()).toBeFocused();
      await window.keyboard.press("Tab");
      await expect(actions.first()).toBeFocused();

      if (state.first === "claim-choose-citation") {
        // On the card's ⋯, Enter opens its menu; Tab goes through its items to About this check,
        // and past it leaves the menu, closing it, so the focus is on an action and Esc closes the
        // card, never a menu no longer holding the focus.
        await window.keyboard.press("Enter");
        const item = card.getByTestId("check.findSources");
        await expect(item).toBeVisible();
        await screenshot(window, `card-menu-${language}`);
        const stops = await card.getByTestId("check-actions").locator('[role="menuitem"]').count();
        for (let at = 1; at <= stops; at++) await window.keyboard.press("Tab");
        await expect(item).not.toBeVisible();
        await expect(card.locator(":focus")).toHaveCount(1);
        await screenshot(window, `card-menu-after-tab-${language}`);
      }

      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
      await expect(editor).toBeFocused();
      expect(await caretOf(editor), "the caret is where it was").toBe(caret);
    }

    // A Citation already on the Passage, a wider clause to widen to, and a Citation to replace:
    // the quote first, then what its Location line does with its Citation (#2869).
    // A ✓ stands only beside a Citation that holds the Passage the check found, so the last two
    // read Not checked, "Supported, not yet cited", until the Citation is widened or replaced (#3019).
    const variants = [
      {
        check: "supported",
        sentence: words.alreadyCited,
        starts: words.alreadyStart,
        second: "claim-cited",
        label: "claim.alreadyCited.open" as MessageKey,
      },
      {
        check: "not-checked",
        sentence: words.widenSentence,
        starts: words.widenStart,
        second: "claim-widen-citation",
        label: "claim.widenCitation" as MessageKey,
      },
      {
        check: "not-checked",
        sentence: words.replaceSentence,
        starts: words.replaceStart,
        second: "claim-replace-citation",
        label: "claim.replaceCitation" as MessageKey,
      },
    ] as const;
    for (const variant of variants) {
      await cursorIn(editor, variant.starts);
      await focusSettled(window, editor);
      const caret = await caretOf(editor);
      await showCheckFromCommand(window, t("claim.showCard"));
      await expect(card).toHaveAttribute("data-check", variant.check);
      // The buttons the User can reach: a closed menu's items are in the card but not in the Tab order.
      const actions = card.locator("button:visible");
      const count = await actions.count();
      await expect(actions.first()).toHaveAttribute("data-testid", "check-menu");
      await expect(actions.nth(1)).toBeFocused();
      expect(await actions.nth(1).getAttribute("data-testid")).toBe("claim-open-quote");
      await expect(actions.nth(1)).toHaveAccessibleName(variant.sentence);
      expect(await actions.nth(2).getAttribute("data-testid")).toBe(variant.second);
      const name =
        variant.second === "claim-cited"
          ? t(variant.label, {
              number: (await card.getByTestId("claim-already-chip").textContent()) ?? "",
            })
          : t(variant.label);
      await expect(actions.nth(2)).toHaveAccessibleName(name);
      for (let at = 1; at <= count; at++) {
        await window.keyboard.press("Tab");
        await expect(actions.nth((1 + at) % count)).toBeFocused();
      }
      await window.keyboard.press("Shift+Tab");
      await expect(actions.first()).toBeFocused();
      await window.keyboard.press("Shift+Tab");
      await expect(actions.last()).toBeFocused();
      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
      await expect(editor).toBeFocused();
      expect(await caretOf(editor)).toBe(caret);
    }

    // The shortcut opens the card the same way.
    await cursorIn(editor, words.supported.slice(0, 20));
    await focusSettled(window, editor);
    const caret = await caretOf(editor);
    await window.keyboard.press("ControlOrMeta+Shift+KeyK");
    await expect(card).toHaveAttribute("data-check", "supported");
    await expect(card.getByTestId("claim-open-quote")).toBeFocused();

    // ⌘K, on top of the card: Esc closes the palette, the innermost thing open, not the card behind it.
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("palette")).toHaveCount(0);
    await expect(card).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(editor).toBeFocused();
    expect(await caretOf(editor)).toBe(caret);

    // Tab out of the text reaches the margin mark (past the sentence's Citation chip); Enter on it
    // opens the card with the focus on its first action.
    const mark = window.getByTestId("claim-mark").first();
    // A Supported sentence's mark is reached so only with every result shown (#3358).
    await markShownFor(window, mark);
    // The browser starts Tab from where the User last clicked or focused, which a caret set by the
    // page doesn't always move: sometimes it started past the mark and ended in a Citation's card.
    const sentence = await editor.locator(":scope > p").first().boundingBox();
    if (!sentence) throw new Error("The first sentence isn't drawn.");
    await window.mouse.click(sentence.x + 2, sentence.y + sentence.height / 2);
    await focusSettled(window, editor);
    const markCaret = await caretOf(editor);
    for (
      let pressed = 0;
      pressed < 5 && !(await mark.evaluate((each) => each === document.activeElement));
      pressed++
    ) {
      await window.keyboard.press("Tab");
    }
    await expect(mark).toBeFocused();
    // The card is open as the mark takes the focus, and Enter goes into it.
    await expect(card).toHaveAttribute("data-check", "supported");
    await window.keyboard.press("Enter");
    await expect(card.getByTestId("claim-open-quote")).toBeFocused();
    // Esc goes back to the mark, which a second Esc closes the card from (#3102).
    await window.keyboard.press("Escape");
    await expect(mark).toBeFocused();
    await expect(card).toHaveAttribute("data-check", "supported");
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(mark).toBeFocused();
    expect(await caretOf(editor)).toBe(markCaret);

    // A card still checking has no action: its mark keeps the focus, and Tab moves on past the card.
    await cursorIn(editor, words.checking.slice(0, 20));
    await focusSettled(window, editor);
    const checkingCaret = await caretOf(editor);
    await showCheckFromCommand(window, t("claim.showCard"));
    await expect(card).toHaveAttribute("data-check", "checking");
    const checkingMark = window.locator('[data-testid="claim-mark"][data-claim="check-checking"]');
    await expect(checkingMark).toBeFocused();
    // The verdict arrives while its card is open: the mark keeps the focus, and the card its place.
    await editor.evaluate(
      (dom, evidence) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        const { doc, schema } = note.state;
        const mark = schema.marks.claimCheck;
        if (!mark) throw new Error("No claim checks.");
        let from = -1;
        let to = -1;
        let found = false;
        let attrs: Record<string, unknown> = {};
        doc.descendants((node, pos) => {
          const own = node.isText
            ? node.marks.find((each) => each.type.name === "claimCheck")
            : undefined;
          if (!found && own?.attrs.id === "check-checking") {
            found = true;
            from = pos;
            to = pos + node.nodeSize;
            attrs = own.attrs;
          }
        });
        if (!found) throw new Error("No checking sentence.");
        const next = mark.create({ ...attrs, state: "supported", evidence });
        note.view.dispatch(note.state.tr.removeMark(from, to, mark).addMark(from, to, next));
      },
      evidenceOf("passage-checking", words.checking),
    );
    await expect(card).toHaveAttribute("data-check", "supported");
    await expect(checkingMark).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(card.locator(":focus")).toHaveCount(0);
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(editor).toBeFocused();
    expect(await caretOf(editor)).toBe(checkingCaret);

    // A card opened under the mouse takes no focus, and Tab in the text keeps its meanings.
    await pointAndClick(
      window,
      window.locator('[data-testid="claim-mark"][data-claim="check-supported"]'),
    );
    await expect(card).toHaveAttribute("data-check", "supported");
    await expect(card.locator(":focus")).toHaveCount(0);
    await expect(editor).toBeFocused();
    await cursorIn(editor, words.listSecond);
    await window.keyboard.press("Tab");
    await expect(editor.locator("ul ul > li")).toHaveText(words.listSecond);
    await expect(card).toBeVisible();
    await cursorIn(editor, words.cellA);
    await window.keyboard.press("Tab");
    await expect.poll(() => cellAtCaret(editor)).toBe(words.cellB);
    await expect(card).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(editor).toBeFocused();

    // With nothing focused, hovering a mark opens its card without taking the focus either.
    await window.mouse.move(0, 0);
    await window.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await pointAt(
      window,
      window.locator('[data-testid="claim-mark"][data-claim="check-supported"]'),
    );
    await expect(card).toBeVisible();
    await expect(card.locator(":focus")).toHaveCount(0);
    await window.mouse.move(0, 0);
    await expect(card).toHaveCount(0);

    // A narrow window keeps the card and its focused action in view.
    await setWindowSize(app, window, 900, 900);
    await cursorIn(editor, words.supported.slice(0, 20));
    await focusSettled(window, editor);
    await showCheckFromCommand(window, t("claim.showCard"));
    await expect(card.getByTestId("claim-open-quote")).toBeFocused();
    await screenshot(window, `card-keyboard-narrow-${language}`);
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);

    // Choose the Citation… as the card's own button: the Document chosen asks for the sentence's words.
    await cursorIn(editor, words.nothing.slice(0, 20));
    await focusSettled(window, editor);
    await showCheckFromCommand(window, t("claim.showCard"));
    await pointAndClick(window, card.getByTestId("claim-choose-citation"));
    const picker = window.getByTestId("citation-document-picker");
    await expect(picker).toBeVisible();
    await screenshot(window, `card-choose-citation-${language}`);
    await pointAndClick(window, picker.getByText("Tides", { exact: true }));
    const waiting = window.getByTestId("citation-pick-line").filter({ visible: true });
    await expect(waiting).toContainText(words.nothing);
    await screenshot(window, `card-choose-citation-waits-${language}`);
    await pointAndClick(window, waiting.getByTestId("citation-pick-cancel"));
    await expect(waiting).toHaveCount(0);
    await app.close();
  });
}
