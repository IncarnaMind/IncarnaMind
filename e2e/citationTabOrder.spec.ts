import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  documentIdOf,
  launchApp,
  motionSettled,
  newMind,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  tokenColor,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/*
 * A card that shows from a control on keyboard focus (#3102, docs/agents/interaction.md): focus on
 * the control shows it at once; it is no Tab stop, so Tab and Shift+Tab go from control to control
 * the same at a person's pace and all at once; Space on the control goes into the card, whose Tab
 * and Shift+Tab go back to the control past either end; Esc goes back to the control, and Esc on
 * the control hides the card. A "Space to use" keycap shows only when the card has a control.
 */

const TIDES = buildPdf([
  { lines: ["Harbour times", "Harbours publish the times of high water every 12 months."] },
]);

const SENTENCES = {
  en: [
    "Harbours publish the times of high water.",
    " Tide tables are printed each year.",
    " The pilots read them before sailing.",
  ],
  "zh-CN": ["港口公布高潮的时间。", "潮汐表每年印制一次。", "领航员出航前会查阅它们。"],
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

/**
 * A log of every element the focus lands on, by name: inside a card as `card`, a margin mark or
 * a chart value by its test id and what it is for, anything else by its test id.
 */
const logFocus = (window: Page) =>
  window.evaluate(() => {
    const holder = globalThis as unknown as { landed: string[]; logging?: boolean };
    holder.landed = [];
    if (holder.logging) return;
    holder.logging = true;
    document.addEventListener(
      "focusin",
      (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        holder.landed.push(
          target.closest("[popover]")
            ? "card"
            : [
                target.getAttribute("data-testid") ?? target.tagName,
                target.getAttribute("data-claim") ?? target.getAttribute("data-point"),
              ]
                .filter(Boolean)
                .join(" "),
        );
      },
      true,
    );
  });

const landed = (window: Page) =>
  window.evaluate(() => (globalThis as unknown as { landed: string[] }).landed);

/** Where the focus is now, named as `logFocus` names it. */
const whereIsFocus = (window: Page) =>
  window.evaluate(() => {
    const target = document.activeElement;
    if (!target) return "nothing";
    if (target.closest("[popover]")) return "card";
    return [
      target.getAttribute("data-testid") ?? target.tagName,
      target.getAttribute("data-claim") ?? target.getAttribute("data-point"),
    ]
      .filter(Boolean)
      .join(" ");
  });

/** The focus's places with a run inside one card taken as one. */
const places = (log: readonly string[]) =>
  log.filter((place, at) => place !== "card" || log[at - 1] !== "card");

/**
 * The caret at the start of the first sentence, put there by a click as a person does, with the
 * pointer then put out of the way: a card that grows under a pointer at rest is the pointer's,
 * and stays until it moves.
 */
async function caretAtStart(window: Page, editor: Locator) {
  const first = await editor.locator(":scope > p").first().boundingBox();
  if (!first) throw new Error("The first sentence isn't drawn.");
  await window.mouse.click(first.x + 2, first.y + first.height / 2);
  await expect(editor).toBeFocused();
  await window.mouse.move(0, 0);
}

/** The pointer has rested: a few frames have been drawn since it last moved. */
const rested = (window: Page) =>
  window.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let frames = 0;
        const tick = () => (++frames < 5 ? requestAnimationFrame(tick) : resolve());
        requestAnimationFrame(tick);
      }),
  );

/** A dialog opens over the focused control and closes: the browser puts the focus back on it. */
async function dialogOver(window: Page, control: Locator, how: "palette" | "settings") {
  if (how === "palette") {
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("palette")).toHaveCount(0);
  } else {
    await window.keyboard.press("ControlOrMeta+,");
    await expect(window.locator("dialog[open]")).toHaveCount(1);
    await window.keyboard.press("Escape");
    await expect(window.locator("dialog[open]")).toHaveCount(0);
  }
  await expect(control).toBeFocused();
}

/**
 * Coming back shows no card (#3102): the focus a dialog gives back to `control` opens nothing, so
 * nothing covers the page; Space shows the card and goes in, so does the pointer on the control,
 * and so does moving the focus away (`away`) and back (`back`). A card Space went into is kept as
 * it is left by Esc.
 */
async function comesBackQuietly(
  window: Page,
  control: Locator,
  card: Locator,
  keys: { away: string; back: string },
) {
  const nothingShows = async () => {
    await expect(control).toBeFocused();
    await rested(window);
    await expect(card).toHaveCount(0);
    await rested(window);
    await expect(card).toHaveCount(0);
  };
  await dialogOver(window, control, "palette");
  await nothingShows();

  await window.keyboard.press("Space");
  await expect(card).toHaveCount(1);
  await expect.poll(() => whereIsFocus(window)).toBe("card");
  await window.keyboard.press("Escape");
  await expect(control).toBeFocused();
  await expect(card).toHaveCount(1);
  await window.keyboard.press("Escape");
  await expect(card).toHaveCount(0);

  await dialogOver(window, control, "settings");
  await nothingShows();
  await control.hover();
  await expect(card).toHaveCount(1);
  await window.mouse.move(0, 0);
  await expect(card).toHaveCount(0);

  await dialogOver(window, control, "palette");
  await nothingShows();
  await window.keyboard.press(keys.away);
  await expect(control).not.toBeFocused();
  await window.keyboard.press(keys.back);
  await expect(control).toBeFocused();
  await expect(card).toHaveCount(1);
}

/** The Note as it is stored, so a key that typed into it shows. */
const noteOf = (editor: Locator) =>
  editor.evaluate((dom) => JSON.stringify((dom as unknown as { editor: Editor }).editor.getJSON()));

/**
 * The ring on the focused stop: drawn for a key's focus, in the accent colour. A plot's bar is
 * ringed by its fill going to the accent; everything else by an outline or a shadow in it.
 */
async function expectRing(window: Page, accent: string) {
  const ring = await window.evaluate(() => {
    const target = document.activeElement;
    if (!target) return null;
    const style = getComputedStyle(target);
    return {
      keyboard: target.matches(":focus-visible"),
      svg: target instanceof SVGElement,
      fill: style.fill,
      line: style.outlineStyle,
      width: Number.parseFloat(style.outlineWidth),
      color: style.outlineColor,
      shadow: style.boxShadow,
    };
  });
  expect(ring?.keyboard, "the focus is a key's").toBe(true);
  const drawn = ring?.svg
    ? ring.fill === accent
    : (ring?.line !== "none" && (ring?.width ?? 0) > 0 && ring?.color === accent) ||
      (ring?.shadow ?? "").includes(accent);
  expect(drawn, `the focus ring is drawn in the accent (${JSON.stringify(ring)})`).toBe(true);
}

const CHIP = "citation-chip";

/** A Note with three Citations in one paragraph, in a window wide enough for two groups (below 1,000 px, or a Note area under 736 px, the groups share one strip). */
async function openThreeChips(language: "en" | "zh-CN") {
  await writeFile(join(sources, "Tides.pdf"), TIDES);
  const { app, window } = await launchApp(dataDir, { systemColours: true });
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await setLanguage(window, language);
  await setWindowSize(app, window, 1600, 900);
  await addDocuments(window, [join(sources, "Tides.pdf")]);
  const [tides] = await window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listDocuments(),
  );
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  const cite = (at: number) => ({
    type: "citation",
    attrs: {
      passageId: `passage-${at}`,
      documentId: tides?.id,
      documentName: "Tides",
      contentHash: tides?.contentHash,
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Harbours publish the times of high water every 12 months.",
      check: "found",
      checkReason: null,
    },
  });
  const [first, second, third] = SENTENCES[language];
  await editor.evaluate(
    (dom, content) => {
      (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
    },
    [
      {
        type: "paragraph",
        content: [
          { type: "text", text: first },
          cite(1),
          { type: "text", text: second },
          cite(2),
          { type: "text", text: third },
          cite(3),
        ],
      },
      { type: "paragraph", content: [{ type: "text", text: "·" }] },
    ],
  );
  await expect(window.getByTestId(CHIP)).toHaveCount(3);
  return { app, window, editor };
}

for (const language of ["en", "zh-CN"] as const) {
  test(`three Citations in a paragraph: Tab goes from chip to chip the same at a person's pace and all at once, Space goes into a card and Tab and Esc come back, and Shift+Tab goes back (${language})`, async () => {
    test.setTimeout(240_000);
    const t = (key: Parameters<typeof translate>[1]) => translate(language, key);
    const { app, window, editor } = await openThreeChips(language);
    const card = window.getByTestId("citation-card");
    const hint = window.getByTestId("card-key-hint");
    const chips = window.getByTestId(CHIP);

    // The card has opened by the next key: one card, and it has stopped growing.
    const settle = async () => {
      if ((await whereIsFocus(window)).startsWith(CHIP)) await expect(card).toHaveCount(1);
      await motionSettled(window);
    };

    for (const scheme of ["light", "dark"] as const) {
      await window.emulateMedia({ colorScheme: scheme });
      const accent = await tokenColor(window, "--color-accent");

      // At a person's pace: the card of each chip is open before the next key.
      await caretAtStart(window, editor);
      await logFocus(window);
      for (let key = 0; key < 3; key++) {
        await window.keyboard.press("Tab");
        await settle();
        await expectRing(window, accent);
      }
      const paced = await landed(window);
      expect(paced).toEqual([CHIP, CHIP, CHIP]);
      expect(await whereIsFocus(window)).toBe(CHIP);

      // All at once: the keys come faster than a card could open.
      await window.keyboard.press("Escape");
      await caretAtStart(window, editor);
      await logFocus(window);
      await Promise.all([1, 2, 3].map(() => window.keyboard.press("Tab")));
      await motionSettled(window);
      expect(await landed(window)).toEqual(paced);
    }

    // One more Tab is the page's next stop after the last chip: a stop of the page, not a card and not a chip.
    await window.keyboard.press("Tab");
    await settle();
    const after = await window.evaluate(() => ({
      card: document.activeElement?.closest("[popover]") !== null,
      page: document.activeElement !== document.body && document.activeElement !== null,
    }));
    expect(after).toEqual({ card: false, page: true });
    expect(await whereIsFocus(window)).not.toBe(CHIP);

    // Shift+Tab goes back through the chips, not into a card: the last chip, the one before, the first.
    await logFocus(window);
    for (let key = 0; key < 3; key++) {
      await window.keyboard.press("Shift+Tab");
      await settle();
    }
    expect(await landed(window)).toEqual([CHIP, CHIP, CHIP]);

    // The card shown by the focus says which key goes into it, and Space goes in without typing.
    await window.keyboard.press("Escape");
    await caretAtStart(window, editor);
    await window.keyboard.press("Tab");
    await settle();
    await expect(chips.first()).toHaveAttribute("aria-keyshortcuts", "Space");
    await expect(hint).toBeVisible();
    await expect(hint).toContainText("Space");
    await expect(hint).toContainText(t("card.useKey"));
    const note = await noteOf(editor);
    await logFocus(window);
    await window.keyboard.press("Space");
    await expect.poll(() => whereIsFocus(window)).toBe("card");
    expect(await noteOf(editor), "Space typed nothing into the Note").toBe(note);
    await expect(window.getByTestId("viewer"), "Space opened no page").toHaveCount(0);
    await expect(hint).toBeHidden();
    const controls = await card.locator('button:visible:not([tabindex="-1"])').count();
    expect(controls, "the card has controls").toBeGreaterThan(0);

    // Inside, Tab goes through the controls, and past the last one back to the chip: no wrap, no
    // other chip, no top of the page.
    await logFocus(window);
    for (let key = 1; key < controls; key++) {
      await window.keyboard.press("Tab");
      expect(await whereIsFocus(window)).toBe("card");
    }
    await window.keyboard.press("Tab");
    expect(await whereIsFocus(window)).toBe(CHIP);
    await expect(chips.first()).toBeFocused();
    await expect(card).toHaveCount(1);
    await expect(hint).toBeVisible();

    // Shift+Tab from the first control goes back to the chip too.
    await window.keyboard.press("Space");
    await expect.poll(() => whereIsFocus(window)).toBe("card");
    await window.keyboard.press("Shift+Tab");
    await expect(chips.first()).toBeFocused();

    // Esc from inside goes back to the chip and keeps the card; Esc on the chip hides it, and the
    // next Tab goes on to the next chip.
    await window.keyboard.press("Space");
    await expect.poll(() => whereIsFocus(window)).toBe("card");
    await window.keyboard.press("Tab");
    await window.keyboard.press("Escape");
    await expect(chips.first()).toBeFocused();
    await expect(card).toHaveCount(1);
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(chips.first()).toBeFocused();
    // Space on the chip after Esc shows its card again and goes in.
    await window.keyboard.press("Space");
    await expect(card).toHaveCount(1);
    await expect.poll(() => whereIsFocus(window)).toBe("card");
    await window.keyboard.press("Escape");
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(chips.first()).toBeFocused();
    await window.keyboard.press("Tab");
    await expect(chips.nth(1)).toBeFocused();
    await expect(card).toHaveCount(1);

    // Space while an input method composes does nothing.
    const untouched = await chips.nth(1).evaluate((chip) =>
      chip.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: " ",
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(untouched, "the key was left to the input method").toBe(true);
    await expect(chips.nth(1)).toBeFocused();

    // Coming back from a dialog or a menu shows no card.
    await window.keyboard.press("Shift+Tab");
    await expect(chips.first()).toBeFocused();
    await comesBackQuietly(window, chips.first(), card, { away: "Tab", back: "Shift+Tab" });
    await window.keyboard.press("Tab");
    await expect(chips.nth(1)).toBeFocused();

    // Enter on a chip still opens its page, beside the Note in a window this wide.
    await window.keyboard.press("Enter");
    await expect(window.getByTestId("viewer-title")).toHaveText("Tides");

    // Showing the Note's tab again shows no card over its lines.
    await pointAndClick(window, window.getByTestId("mind-tab").first());
    await rested(window);
    await expect(card).toHaveCount(0);
    for (let at = 0; at < 3; at++) {
      await expect(chips.nth(at)).toHaveAttribute("aria-expanded", "false");
    }
    await app.close();
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a card opened from the keyboard keeps Open under the pointer from its press to its release, and Open opens the source (${language})`, async () => {
    const { app, window, editor } = await openThreeChips(language);
    try {
      // Low in the view, the card opens above its chip and grows upward from it, so a line that
      // goes from its foot would carry Open down.
      await editor.evaluate((dom) => {
        const note = (dom as unknown as { editor: Editor }).editor;
        const filler = Array.from({ length: 40 }, () => ({
          type: "paragraph",
          content: [{ type: "text", text: "·" }],
        }));
        note.commands.insertContentAt(0, filler);
        note.commands.insertContentAt(note.state.doc.content.size, filler.slice(0, 12));
        const chipEl = dom.querySelector<HTMLElement>('[data-testid="citation-chip"]');
        const scroller = dom.closest(".mind-scroller");
        if (chipEl && scroller) {
          // Put the caret just before the chip and scroll the chip near the foot of the viewport so
          // Tab keeps it there (instead of centring it) and the card flips above its chip (#4309).
          const pos = note.view.posAtDOM(chipEl, 0);
          note.commands.setTextSelection(Math.max(1, pos - 1));
          const s = scroller.getBoundingClientRect();
          const c = chipEl.getBoundingClientRect();
          scroller.scrollTop += c.bottom - (s.bottom - 80);
        }
      });
      await editor.focus();
      const card = window.getByTestId("citation-card");
      await window.keyboard.press("Tab");
      await expect(card).toHaveCount(1);
      const chip = await window.getByTestId(CHIP).first().boundingBox();
      const opened = await card.boundingBox();
      expect(
        chip && opened && opened.y + opened.height <= chip.y,
        "the card opens above its chip",
      ).toBe(true);
      await expect(window.getByTestId("card-key-hint")).toBeVisible();
      await motionSettled(window);
      const open = card.getByTestId("citation-open");
      const before = await open.boundingBox();
      if (!before) throw new Error("The card's Open isn't drawn.");
      await window.mouse.move(before.x + before.width / 2, before.y + before.height / 2, {
        steps: 4,
      });
      await window.mouse.down();
      // Whatever the press changes in the card (its focus, its key hint), Open stays where it was
      // until the release, however long a person holds it.
      await window.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      const pressed = await open.boundingBox();
      const hint = await window.evaluate(() => {
        const line = document.querySelector('[data-testid="card-key-hint"]');
        return line
          ? { shown: getComputedStyle(line).visibility !== "hidden", room: line.clientHeight }
          : "gone";
      });
      await window.mouse.up();
      expect(pressed, `Open moved under the press (the key hint: ${JSON.stringify(hint)})`).toEqual(
        before,
      );
      await expect(window.getByTestId("viewer")).toBeVisible();
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  test(`a card the pointer only rests over gives way to the keyboard's focus, and a pointer that moves takes over again (${language})`, async () => {
    test.setTimeout(240_000);
    const { app, window, editor } = await openThreeChips(language);
    const card = window.getByTestId("citation-card");
    const chips = window.getByTestId(CHIP);
    // Exactly this chip's card shows, and it has stopped growing.
    const shown = async (index: number) => {
      for (let at = 0; at < 3; at++) {
        await expect(chips.nth(at)).toHaveAttribute(
          "aria-expanded",
          at === index ? "true" : "false",
        );
      }
      await expect(card).toHaveCount(1);
      await motionSettled(window);
    };
    const centre = async () => {
      const box = await card.boundingBox();
      if (!box) throw new Error("No card is drawn.");
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };

    // Where each chip's card goes, with the keyboard alone.
    await caretAtStart(window, editor);
    const where = [];
    for (let at = 0; at < 3; at++) {
      await window.keyboard.press("Tab");
      await shown(at);
      where.push(await centre());
    }

    // The pointer rests over the first card while its chip has the focus; Tab to the next chip
    // shows that chip's card, and the first goes though the pointer still rests over its place.
    await window.keyboard.press("Escape");
    await caretAtStart(window, editor);
    await window.keyboard.press("Tab");
    await shown(0);
    await window.mouse.move(where[0]?.x ?? 0, where[0]?.y ?? 0);
    await shown(0);
    await rested(window);
    await window.keyboard.press("Tab");
    await shown(1);

    // The next card lands under the pointer at rest: the pointer takes nothing, so the card goes
    // with the focus, and the card before does not come back.
    await window.mouse.move(where[2]?.x ?? 0, where[2]?.y ?? 0);
    await rested(window);
    await window.keyboard.press("Tab");
    await shown(2);
    await rested(window);
    await shown(2);
    await window.keyboard.press("Tab");
    await expect(card).toHaveCount(0);
    for (let at = 0; at < 3; at++)
      await expect(chips.nth(at)).toHaveAttribute("aria-expanded", "false");

    // One move of the pointer inside the card holds it as it always did: it stays when the focus
    // goes, and goes when the pointer leaves.
    await window.keyboard.press("Shift+Tab");
    await shown(2);
    await rested(window);
    await window.mouse.move((where[2]?.x ?? 0) + 1, where[2]?.y ?? 0);
    await window.keyboard.press("Tab");
    await shown(2);
    await window.mouse.move(0, 0);
    await expect(card).toHaveCount(0);
    await app.close();
  });
}

const MARK = "claim-mark";

for (const language of ["en", "zh-CN"] as const) {
  test(`two margin marks: Tab goes from mark to mark the same at a person's pace and all at once, Space or Enter goes into a card and Tab and Esc come back (${language})`, async () => {
    test.setTimeout(240_000);
    const t = (key: Parameters<typeof translate>[1]) => translate(language, key);
    const { app, window } = await launchApp(dataDir, { systemColours: true });
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1600, 900);
    await newMind(window);
    const editor = window.getByTestId("mind-editor");
    const checkedAt = new Date(Date.now() + 60_000).toISOString();
    const mark = (id: string, text: string) => ({
      type: "claimCheck",
      attrs: {
        id,
        request: "check-1",
        action: "check-against-documents",
        state: "unsupported",
        text,
        scope: { folderId: null, widened: false },
        versions: [],
        excluded: [],
        checkedAt,
      },
    });
    const [first, second] = SENTENCES[language];
    await editor.evaluate(
      (dom, content) => {
        (dom as unknown as { editor: Editor }).editor.commands.insertContentAt(0, content);
      },
      [first, second.trim()].map((text, at) => ({
        type: "paragraph",
        content: [{ type: "text", text, marks: [mark(`check-${at + 1}`, text)] }],
      })),
    );
    await expect(window.getByTestId(MARK)).toHaveCount(2);
    const marks = window.getByTestId(MARK);
    const card = window.getByTestId("claim-card");
    const hint = window.getByTestId("card-key-hint");
    const settle = async () => {
      if ((await whereIsFocus(window)).startsWith(MARK)) await expect(card).toHaveCount(1);
      await motionSettled(window);
    };

    // At a person's pace, from the first sentence to the first mark, the second, and past it, with
    // a ring on each mark in both themes.
    let paced: string[] = [];
    for (const scheme of ["light", "dark"] as const) {
      await window.emulateMedia({ colorScheme: scheme });
      const accent = await tokenColor(window, "--color-accent");
      await window.keyboard.press("Escape");
      await caretAtStart(window, editor);
      await logFocus(window);
      for (let key = 0; key < 6 && (await whereIsFocus(window)) !== `${MARK} check-1`; key++) {
        await window.keyboard.press("Tab");
        await settle();
      }
      await expect(marks.first()).toBeFocused();
      await expectRing(window, accent);
      await window.keyboard.press("Tab");
      await settle();
      await expect(marks.nth(1)).toBeFocused();
      await expectRing(window, accent);
      await window.keyboard.press("Tab");
      await settle();
      paced = await landed(window);
    }
    expect(paced.slice(-3, -1), "the two marks, with no card between").toEqual([
      `${MARK} check-1`,
      `${MARK} check-2`,
    ]);
    expect(places(paced)).not.toContain("card");
    expect(await whereIsFocus(window)).not.toBe("card");

    // All at once.
    await window.keyboard.press("Escape");
    await caretAtStart(window, editor);
    await logFocus(window);
    await Promise.all(paced.map(() => window.keyboard.press("Tab")));
    await motionSettled(window);
    expect(await landed(window)).toEqual(paced);

    // Shift+Tab goes from the second mark to the first, not into the first mark's card.
    await expect(marks.first()).not.toBeFocused();
    await marks.nth(1).focus();
    await settle();
    await logFocus(window);
    await window.keyboard.press("Shift+Tab");
    await settle();
    expect(await landed(window)).toEqual([`${MARK} check-1`]);

    // The focus shows the card at once, with the key that goes into it.
    await expect(marks.first()).toHaveAttribute("aria-keyshortcuts", "Space Enter");
    await expect(hint).toBeVisible();
    await expect(hint).toContainText("Space");
    await expect(hint).toContainText(t("card.useKey"));
    const note = await noteOf(editor);
    for (const key of ["Space", "Enter"]) {
      await marks.first().evaluate((button) => button.blur());
      await marks.first().focus();
      await settle();
      await window.keyboard.press(key);
      await expect.poll(() => whereIsFocus(window)).toBe("card");
      expect(await noteOf(editor), `${key} typed nothing into the Note`).toBe(note);
      await expect(hint).toBeHidden();
      const stops = card.locator('button:visible:not([tabindex="-1"])');
      const controls = await stops.count();
      expect(controls, "the card has controls").toBeGreaterThan(0);
      // The check card's ⋯ is its first stop, and going in starts on the action after it (#2869).
      const start = await stops.evaluateAll((all) =>
        all.findIndex((each) => each.matches(":focus")),
      );
      expect(start, "the focus is on one of the card's controls").toBeGreaterThanOrEqual(0);

      // Tab goes through the controls and, past the last one, back to the mark: it doesn't wrap.
      for (let step = start + 1; step < controls; step++) {
        await window.keyboard.press("Tab");
        expect(await whereIsFocus(window)).toBe("card");
      }
      await window.keyboard.press("Tab");
      await expect(marks.first()).toBeFocused();
      await expect(card).toHaveCount(1);
      // Back on the mark by Tab, Esc there hides the card and leaves the focus on the mark; the
      // key that goes in shows it again.
      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
      await expect(marks.first()).toBeFocused();
      await window.keyboard.press(key);
      await expect(card).toHaveCount(1);
      await expect.poll(() => whereIsFocus(window)).toBe("card");
      await window.keyboard.press("Escape");
      await expect(marks.first()).toBeFocused();

      // Shift+Tab goes back through the controls before it and, past the first, to the mark.
      await window.keyboard.press(key);
      await expect.poll(() => whereIsFocus(window)).toBe("card");
      for (let step = 0; step < start; step++) {
        await window.keyboard.press("Shift+Tab");
        expect(await whereIsFocus(window)).toBe("card");
      }
      await window.keyboard.press("Shift+Tab");
      await expect(marks.first()).toBeFocused();

      // Esc from inside goes back to the mark and keeps the card; Esc on the mark hides it.
      await window.keyboard.press(key);
      await expect.poll(() => whereIsFocus(window)).toBe("card");
      await window.keyboard.press("Escape");
      await expect(marks.first()).toBeFocused();
      await expect(card).toHaveCount(1);
      await window.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
      await expect(marks.first()).toBeFocused();
    }

    // The next Tab goes on to the second mark, whose card shows.
    await window.keyboard.press("Tab");
    await expect(marks.nth(1)).toBeFocused();
    await expect(card).toHaveCount(1);

    // Space while an input method composes does nothing.
    const untouched = await marks.nth(1).evaluate((button) =>
      button.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: " ",
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(untouched, "the key was left to the input method").toBe(true);
    await expect(marks.nth(1)).toBeFocused();

    // A pointer at rest over the first mark's card loses it to the focus moving to the next mark.
    await window.keyboard.press("Shift+Tab");
    await expect(marks.first()).toBeFocused();
    await expect(card).toHaveCount(1);
    await motionSettled(window);
    const shownCard = await card.boundingBox();
    if (!shownCard) throw new Error("No card is drawn.");
    await window.mouse.move(shownCard.x + shownCard.width / 2, shownCard.y + shownCard.height / 2);
    await rested(window);
    await window.keyboard.press("Tab");
    await expect(marks.nth(1)).toBeFocused();
    await expect(marks.first()).toHaveAttribute("aria-expanded", "false");
    await expect(marks.nth(1)).toHaveAttribute("aria-expanded", "true");
    await expect(card).toHaveCount(1);

    // Coming back from a dialog or a menu shows no card.
    await window.mouse.move(0, 0);
    await comesBackQuietly(window, marks.nth(1), card, { away: "Shift+Tab", back: "Tab" });
    await app.close();
  });
}

/** Acme's quarterly revenue, as `charts.spec.ts` has it: a chart of its cited table has values with a card. */
const REPORT = buildPdf([
  { lines: ["Revenue by quarter, 2024", "Quarterly revenue was 289.4, 301.2, 309.8 and 330.6."] },
  { lines: ["Revenue by quarter, 2025", "Quarterly revenue was 341.5, 362.0 and 377.9."] },
]);

for (const language of ["en", "zh-CN"] as const) {
  test(`a chart value's card: Tab goes on from value to value the same at a person's pace and all at once, Space goes into it to Open and Tab and Esc come back, Enter opens the page (${language})`, async () => {
    test.setTimeout(240_000);
    const t = (key: Parameters<typeof translate>[1]) => translate(language, key);
    await writeFile(join(sources, "Acme.pdf"), REPORT);
    const binDir = await createDataFolder();
    const scenarioDir = await createDataFolder();
    const claudeBin = await installOwnAiDriverShim(binDir);
    const { app, window } = await launchApp(dataDir, {
      systemColours: true,
      ownAi: claudeBin,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 1600, 900);
      await addDocuments(window, [join(sources, "Acme.pdf")]);
      const acmeId = await documentIdOf(window, "Acme");
      await newMind(window);
      const editor = window.getByTestId("mind-editor");
      await pointAndClick(window, editor);
      await writeOwnAiScenario(scenarioDir, {
        mode: "cite-script",
        target: "note",
        join: "inline",
        entries: [
          {
            docId: acmeId,
            quoteMatch: "289.4",
            text: "| Quarter | 2024 | 2025 |\n| --- | --- | --- |\n| Q1 | 289.4 {{H}} | ",
          },
          { docId: acmeId, quoteMatch: "341.5", text: "341.5 {{H}} |\n" },
          { docId: acmeId, quoteMatch: "289.4", text: "| Q2 | 301.2 {{H}} | " },
          { docId: acmeId, quoteMatch: "341.5", text: "362.0 {{H}} |\n" },
          { docId: acmeId, quoteMatch: "289.4", text: "| Q3 | 309.8 {{H}} | " },
          { docId: acmeId, quoteMatch: "341.5", text: "377.9 {{H}} |\n" },
          { docId: acmeId, quoteMatch: "289.4", text: "| Q4 | 330.6 {{H}} | 390.0 |" },
        ],
      });
      await askNoteOwnAi(
        window,
        language === "en" ? "Revenue by quarter?" : "按季度列出营业收入 revenue quarter",
      );
      const table = editor.locator("table");
      await expect(table.getByTestId("citation")).toHaveCount(7);
      await pointAndClick(window, table.locator("td").filter({ hasText: /^Q2$/ }));
      await pointAndClick(window, table.locator("td").filter({ hasText: /^Q2$/ }), {
        button: "right",
      });
      await pointAndClick(
        window,
        window.getByTestId("block-actions").getByTestId("chart.fromTable"),
      );
      const chart = editor.getByTestId("chart");
      await expect(chart.getByTestId("chart-point")).toHaveCount(8);
      const card = window.getByTestId("chart-card");
      const hint = window.getByTestId("card-key-hint");
      const viewers = window.getByTestId("viewer");
      const before = await viewers.count();

      const exercise = async (cited: Locator, uncited: Locator) => {
        // The ring on a value the keys reach, in both themes.
        for (const scheme of ["light", "dark"] as const) {
          await window.emulateMedia({ colorScheme: scheme });
          const accent = await tokenColor(window, "--color-accent");
          await cited.focus();
          await window.keyboard.press("ArrowRight");
          await expectRing(window, accent);
          await window.keyboard.press("ArrowLeft");
          await expect(cited).toBeFocused();
          await expectRing(window, accent);
        }
        // The card is open as the focus lands, with no wait; Tab goes on past it, to the page's next stop.
        await window.mouse.move(0, 0);
        await logFocus(window);
        await cited.focus();
        await expect(card).toHaveCount(1);
        await motionSettled(window);
        await expect(cited).toHaveAttribute("aria-keyshortcuts", "Space");
        await expect(cited).toHaveAttribute("aria-expanded", "true");
        await expect(hint).toBeVisible();
        await expect(hint).toContainText("Space");
        await expect(hint).toContainText(t("card.useKey"));
        await window.keyboard.press("Tab");
        expect(await whereIsFocus(window)).not.toBe("card");
        expect(places(await landed(window))).not.toContain("card");

        // Space goes into the card, to Open, and opens nothing itself.
        await cited.focus();
        await expect(card).toHaveCount(1);
        await window.keyboard.press("Space");
        await expect.poll(() => whereIsFocus(window)).toBe("card");
        await expect(card.getByTestId("chart-card-open")).toBeFocused();
        await expect(viewers, "Space opened no page").toHaveCount(before);
        await expect(hint).toBeHidden();

        // Tab from its last control, and Shift+Tab from its first, go back to the value.
        await window.keyboard.press("Tab");
        await expect(cited).toBeFocused();
        await window.keyboard.press("Space");
        await expect(card.getByTestId("chart-card-open")).toBeFocused();
        await window.keyboard.press("Shift+Tab");
        await expect(cited).toBeFocused();

        // Esc from inside goes back to the value and keeps the card; Esc on the value hides it.
        await window.keyboard.press("Space");
        await expect(card.getByTestId("chart-card-open")).toBeFocused();
        await window.keyboard.press("Escape");
        await expect(cited).toBeFocused();
        await expect(card).toHaveCount(1);
        await window.keyboard.press("Escape");
        await expect(card).toHaveCount(0);
        await expect(cited).toBeFocused();

        // Coming back from a dialog or a menu shows no card.
        await window.keyboard.press("ArrowRight");
        await window.keyboard.press("ArrowLeft");
        await expect(cited).toBeFocused();
        await expect(card).toHaveCount(1);
        await comesBackQuietly(window, cited, card, { away: "ArrowRight", back: "ArrowLeft" });
        await window.keyboard.press("Escape");
        await expect(card).toHaveCount(0);

        // A value with no Citation has no control: no key hint, and Space keeps its card as it was.
        await uncited.focus();
        await expect(card).toHaveCount(1);
        await expect(hint).toBeHidden();
        await expect(uncited).not.toHaveAttribute("aria-keyshortcuts", /.+/);
        await window.keyboard.press("Space");
        await expect(uncited).toBeFocused();
        await expect(card).toHaveCount(1);
        await window.keyboard.press("Escape");
        await expect(card).toHaveCount(0);
      };

      // A value that quotes Acme has its Open; the one that quotes nothing has no control.
      const plotCited = chart.locator('[data-testid="chart-point"][aria-keyshortcuts="Space"]');
      const plotUncited = chart.locator(
        '[data-testid="chart-point"]:not([aria-keyshortcuts="Space"])',
      );
      await expect(plotUncited.first()).toBeAttached();
      await exercise(plotCited.first(), plotUncited.first());

      // The same on the chart's table of values.
      await pointAndClick(window, chart.getByTestId("chart-show-table"));
      const listCited = chart.locator('[data-testid="chart-value"][aria-keyshortcuts="Space"]');
      const listUncited = chart.locator(
        '[data-testid="chart-value"]:not([aria-keyshortcuts="Space"])',
      );
      await expect(listUncited.first()).toBeAttached();
      await exercise(listCited.first(), listUncited.first());

      // Enter keeps opening the page.
      await listCited.first().focus();
      await window.keyboard.press("Enter");
      await expect(viewers.first()).toBeVisible();
    } finally {
      await app.close();
      await removeDataFolder(binDir);
      await removeDataFolder(scenarioDir);
    }
  });
}
