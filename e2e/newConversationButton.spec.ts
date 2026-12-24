import { realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import {
  acceptPlainTextKeys,
  connectClaudeCode,
  createDataFolder,
  dismissChatSetup,
  fromConversationMenu,
  frontMind,
  launchApp,
  motionSettled,
  openKestrelNote,
  pointAndClick,
  removeDataFolder,
  runCommandNamed,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";
import { installProgram, programAt } from "./program";

/*
 * The plus button in the conversation's top row, beside the clock (#3939): it starts a new
 * conversation in the box at the Note's foot and in the window's column, says why when it can't,
 * and holds still. With the stand-in for Claude Code (no model, no key).
 */

let dataDir: string;
let sources: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  await installProgram(programAt(bin, "claude"), join(__dirname, "fixtures", "fakeClaudeCode.mjs"));
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

type Language = "en" | "zh-CN";

const COPY = {
  en: {
    note: "Harbour notes",
    paragraphs: [
      "The harbour handled 1,240 ship calls in 2025.",
      "The early crossing from Kestrel Bay runs late most weekdays.",
      "A second ramp is in the harbour plan for 2027.",
    ],
    first: "What does the harbour plan add?",
    second: "Summarise the ferry interviews",
    third: "And when does it open?",
    count: "Count the late crossings",
    last: "Which berths are free on Monday?",
    long: "Summarise what the ferry interviews say about the early crossing, the single ramp at Kestrel Bay, the freight vans, the commuters who miss the 08:15 train and the second ramp in the 2027 harbour plan",
    newName: "New conversation",
    stop: "Stop",
  },
  "zh-CN": {
    note: "港口笔记",
    paragraphs: [
      "2025 年港口接待了 1,240 次靠港。",
      "红隼湾工作日的早班渡轮大多晚点。",
      "2027 年的港口计划里有第二条坡道。",
    ],
    first: "港口计划增加了什么？",
    second: "总结渡轮访谈的内容",
    third: "它什么时候开通？",
    count: "数一数晚点的班次",
    last: "周一哪些泊位空着？",
    long: "总结渡轮访谈里关于早班渡轮、红隼湾唯一的坡道、货车装载、赶不上 08:15 火车的通勤者，以及 2027 年港口计划增加第二条坡道的所有说法",
    newName: "新对话",
    stop: "停止",
  },
} as const;

const modeFile = () => join(bin, "mode");
const setMode = (mode: string) => writeFile(modeFile(), mode);
/** The stand-in's "long" run goes as far as step `n`; 0 holds it where it starts. */
const setStep = (n: number) => writeFile(`${modeFile()}.step`, String(n));

const outcomesOf = (window: Page, mindId: string) =>
  window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.noteTurnsForMind(id)).map((turn) => turn.outcome);
  }, mindId);

async function ended(window: Page, mindId: string, before: number) {
  await expect
    .poll(
      async () => {
        const outcomes = await outcomesOf(window, mindId);
        return outcomes.length > before && outcomes.at(-1) !== "working";
      },
      { timeout: 30_000 },
    )
    .toBe(true);
}

async function opened(language: Language) {
  const copy = COPY[language];
  const launched = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: modeFile() },
  });
  const { app, window } = launched;
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setLanguage(window, language);
    await setWindowSize(app, window, 1440, 900);
    const { folderId } = await connectClaudeCode(window, sources);
    const mindId = await writeNote(
      window,
      copy.note,
      copy.paragraphs.map((text) => ({ text })),
      { folderId },
    );
    await openKestrelNote(window, mindId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    return { ...launched, copy, mindId, group };
  } catch (error) {
    await app.close();
    throw error;
  }
}

async function send(window: Page, input: Locator, words: string, mode: string, step = 99) {
  await setMode(mode);
  await setStep(step);
  await pointAndClick(window, input);
  await window.keyboard.type(words);
  await window.keyboard.press("Enter");
}

const toggle = (group: Locator) => group.getByTestId("note-ask-handle-toggle");

async function history(window: Page, scope: Locator): Promise<string[]> {
  await pointAndClick(window, scope.getByTestId("conversation-history-button"));
  const popover = window.getByTestId("note-history-popover");
  await expect(popover).toBeVisible();
  const rows = await popover.getByTestId("note-history-row").allInnerTexts();
  await window.keyboard.press("Escape");
  await expect(popover).toHaveCount(0);
  return rows;
}

interface Edges {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface Row {
  head: Edges;
  name: Edges;
  cut: boolean;
  plus: Edges;
  clock: Edges;
  icons: { plus: string; clock: string };
}

const rowOf = (scope: Locator): Promise<Row> =>
  scope.evaluate((element) => {
    const edges = (found: Element | null): Edges => {
      const at = found?.getBoundingClientRect();
      if (!at) throw new Error("The conversation's top row is missing a part.");
      const { left, top, right, bottom, width, height } = at;
      return { left, top, right, bottom, width, height };
    };
    const head = element.querySelector('.note-column-head, [data-testid="note-ask-panel-head"]');
    const find = (id: string) => head?.querySelector(`[data-testid="${id}"]`) ?? null;
    const label = find("conversation-name")?.querySelector("span");
    const icon = (id: string) => {
      const svg = find(id)?.querySelector("svg");
      if (!svg) return "";
      const at = svg.getBoundingClientRect();
      return `${at.width}x${at.height} stroke ${getComputedStyle(svg).strokeWidth}`;
    };
    return {
      head: edges(head),
      name: edges(find("conversation-name")),
      cut: (label?.scrollWidth ?? 0) > (label?.clientWidth ?? 0),
      plus: edges(find("conversation-new-button")),
      clock: edges(find("conversation-history-button")),
      icons: {
        plus: icon("conversation-new-button"),
        clock: icon("conversation-history-button"),
      },
    };
  });

const middle = (at: Edges) => (at.top + at.bottom) / 2;

async function expectPair(scope: Locator) {
  const row = await rowOf(scope);
  expect([row.plus.width, row.plus.height]).toEqual([28, 28]);
  expect([row.clock.width, row.clock.height]).toEqual([28, 28]);
  expect(row.icons.plus).toBe(row.icons.clock);
  expect(row.clock.left - row.plus.right).toBeCloseTo(2, 1);
  expect(Math.abs(middle(row.plus) - middle(row.clock))).toBeLessThanOrEqual(0.5);
  expect(Math.abs(middle(row.plus) - middle(row.name))).toBeLessThanOrEqual(0.5);
  expect(row.plus.left).toBeGreaterThanOrEqual(row.name.right);
}

async function expectDimmed(plus: Locator, hint: string) {
  await expect(plus).toHaveAttribute("aria-disabled", "true");
  await expect(plus).not.toHaveAttribute("disabled");
  await expect(plus).toHaveAttribute("title", hint);
  await expect(plus).toHaveAccessibleName(/\S/);
  await expect(plus).toHaveAccessibleDescription(hint);
}

async function expectIdle(plus: Locator, name: string) {
  await expect(plus).not.toHaveAttribute("aria-disabled", "true");
  await expect(plus).toHaveAttribute("title", name);
  await expect(plus).toHaveAccessibleName(name);
}

for (const language of ["en", "zh-CN"] as const) {
  test(`the plus button starts a new conversation in the box and in the column, and says why when it can't, in ${language}`, async () => {
    const { app, window, copy, mindId, group } = await opened(language);
    const busy = translate(language, "noteColumn.newBusy");
    const empty = translate(language, "noteColumn.newEmpty");
    expect(busy).toContain(copy.stop);
    expect(empty).not.toBe(busy);
    try {
      const boxInput = group.getByTestId("note-ask-input");
      const panel = group.getByTestId("note-ask-panel");
      const column = window.getByTestId("note-column");
      const columnInput = column.getByTestId("note-ask-input");

      let before = (await outcomesOf(window, mindId)).length;
      await send(window, boxInput, copy.first, "plan");
      await ended(window, mindId, before);
      await pointAndClick(window, toggle(group));
      await expect(panel).toBeVisible();
      await expect(panel.getByTestId("conversation-name")).toHaveText(copy.first);
      const plus = panel.getByTestId("conversation-new-button");
      await expectIdle(plus, copy.newName);
      await expectPair(panel);

      await boxInput.focus();
      await plus.focus();
      await expect(plus).toBeFocused();
      expect(
        await plus.evaluate((button) => {
          const style = getComputedStyle(button);
          return `${style.outlineStyle} ${style.outlineWidth}`;
        }),
      ).toBe("solid 2px");

      await pointAndClick(window, plus);
      await expect(panel.getByTestId("conversation-name")).toHaveText(copy.newName);
      await expect(panel.getByTestId("note-column-turn")).toHaveCount(0);
      await expect(boxInput).toBeFocused();
      let rows = await history(window, panel);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toContain(copy.first);

      await boxInput.focus();
      await expectDimmed(plus, empty);
      await pointAndClick(window, plus);
      await expect(panel.getByTestId("conversation-name")).toHaveText(copy.newName);
      await expect(boxInput).toBeFocused();
      expect(await history(window, panel)).toHaveLength(1);

      before = (await outcomesOf(window, mindId)).length;
      await send(window, boxInput, copy.second, "long", 0);
      const stop = group.getByTestId("note-ask-stop");
      await expect(stop).toBeVisible();
      await expect(panel.getByTestId("conversation-name")).toHaveText(copy.second);
      // On the Note whose own conversation is running, "+" stays disabled (clicking does nothing),
      // and the running conversation shows a live dot in the sidebar Conversations list (#4226).
      await expectDimmed(plus, busy);
      await pointAndClick(window, plus);
      await expect(panel.getByTestId("conversation-name")).toHaveText(copy.second);
      await expect(panel.locator(".note-column-bubble")).toHaveText([copy.second]);
      await expect(stop).toBeVisible();
      await expect(
        window.getByTestId("sidebar-conversations").getByTestId("conversation-live-dot"),
      ).toHaveCount(1);

      await pointAndClick(window, stop);
      await expect(panel.getByTestId("note-column-interrupted")).toBeVisible();
      await ended(window, mindId, before);
      await expectIdle(plus, copy.newName);

      await fromConversationMenu(window, panel, "conversation-move-left");
      await expect(column).toBeVisible();
      await expect(column.getByTestId("conversation-name")).toHaveText(copy.second);
      const columnPlus = column.getByTestId("conversation-new-button");
      await expectIdle(columnPlus, copy.newName);
      await expectPair(column);
      await pointAndClick(window, columnPlus);
      await expect(column.getByTestId("conversation-name")).toHaveText(copy.newName);
      await expect(column.getByTestId("note-column-turn")).toHaveCount(0);
      await expect(columnInput).toBeFocused();
      rows = await history(window, column);
      expect(rows).toHaveLength(2);
      expect(rows.join("\n")).toContain(copy.first);
      expect(rows.join("\n")).toContain(copy.second);
      await columnInput.focus();
      await expectDimmed(columnPlus, empty);
      await pointAndClick(window, columnPlus);
      await expect(column.getByTestId("conversation-name")).toHaveText(copy.newName);
      await expect(columnInput).toBeFocused();

      before = (await outcomesOf(window, mindId)).length;
      await send(window, columnInput, copy.third, "plan");
      await ended(window, mindId, before);
      await expect(column.getByTestId("conversation-name")).toHaveText(copy.third);
      await expectIdle(columnPlus, copy.newName);
      before = (await outcomesOf(window, mindId)).length;
      await send(window, columnInput, copy.count, "ask-command");
      await expect(column.getByTestId("own-ask-card")).toBeVisible({ timeout: 20_000 });
      await expectDimmed(columnPlus, busy);
      await pointAndClick(window, columnPlus);
      await expect(column.getByTestId("own-ask-card")).toBeVisible();
      await expect(
        window
          .getByTestId("sidebar-conversations")
          .locator('[data-testid="conversation-live-dot"][data-state="waiting"]'),
      ).toHaveCount(1);
      await pointAndClick(window, column.getByTestId("own-ask-deny"));
      await ended(window, mindId, before);
      await expectIdle(columnPlus, copy.newName);

      await columnInput.focus();
      await columnPlus.focus();
      await window.keyboard.press("Enter");
      await expect(column.getByTestId("conversation-name")).toHaveText(copy.newName);
      await expect(columnInput).toBeFocused();
      expect(await history(window, column)).toHaveLength(3);

      // The same from ⌘K: the keyboard goes to the box, a new conversation starts, and the one in
      // view is deleted once the User confirms, leaving the others.
      await pointAndClick(window, frontMind(window).getByTestId("mind-editor"));
      await runCommandNamed(window, "mind.askInNote", "noteAsk.command");
      await expect(columnInput).toBeFocused();
      before = (await outcomesOf(window, mindId)).length;
      await send(window, columnInput, copy.last, "plan");
      await ended(window, mindId, before);
      await expect(column.getByTestId("conversation-name")).toHaveText(copy.last);
      expect(await history(window, column)).toHaveLength(4);
      await runCommandNamed(window, "mind.deleteNoteConversation", "noteColumn.deleteCommand");
      await pointAndClick(window, window.getByTestId("confirm-delete-note-conversation"));
      await expect(column.getByTestId("conversation-name")).not.toHaveText(copy.last);
      const left = await history(window, column);
      expect(left).toHaveLength(3);
      expect(left.join("\n")).not.toContain(copy.last);

      before = (await outcomesOf(window, mindId)).length;
      await send(window, columnInput, copy.last, "plan");
      await ended(window, mindId, before);
      await runCommandNamed(window, "mind.newNoteConversation", "noteColumn.newCommand");
      await expect(column.getByTestId("conversation-name")).toHaveText(copy.newName);
      await expect(columnInput).toBeFocused();
    } finally {
      await app.close();
    }
  });
}

/**
 * Samples the plus and the clock on every frame and on every change to the page, so a move a
 * settled check would miss (a step or a card arriving) is seen.
 */
const watchRow = (window: Page, scope: string) =>
  window.evaluate((selector) => {
    const watch = {
      stop: false,
      samples: 0,
      relative: new Set<string>(),
      absolute: new Set<string>(),
    };
    (globalThis as unknown as { rowWatch: typeof watch }).rowWatch = watch;
    const sample = () => {
      const head = document.querySelector(
        `${selector} .note-column-head, ${selector} [data-testid="note-ask-panel-head"]`,
      );
      if (!head) return;
      const at = head.getBoundingClientRect();
      const parts = ["conversation-new-button", "conversation-history-button"].map((id) => ({
        id,
        rect: head.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect(),
      }));
      if (parts.some((part) => part.rect === undefined)) return;
      watch.samples += 1;
      watch.relative.add(
        parts
          .map(
            ({ id, rect }) =>
              `${id} ${(at.right - (rect?.right ?? 0)).toFixed(1)} ${((rect?.top ?? 0) - at.top).toFixed(1)} ${rect?.width} ${rect?.height}`,
          )
          .join(" | "),
      );
      watch.absolute.add(
        parts.map(({ rect }) => `${rect?.left.toFixed(1)} ${rect?.top.toFixed(1)}`).join(" | "),
      );
    };
    const frame = () => {
      sample();
      if (!watch.stop) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    new MutationObserver(() => {
      if (!watch.stop) sample();
    }).observe(document.body, { subtree: true, childList: true, attributes: true });
    new ResizeObserver(() => {
      if (!watch.stop) sample();
    }).observe(document.body);
  }, scope);

const unwatchRow = (window: Page) =>
  window.evaluate(() => {
    const watch = (
      globalThis as unknown as {
        rowWatch: {
          stop: boolean;
          samples: number;
          relative: Set<string>;
          absolute: Set<string>;
        };
      }
    ).rowWatch;
    watch.stop = true;
    return {
      samples: watch.samples,
      relative: [...watch.relative],
      absolute: [...watch.absolute],
    };
  });

test("the plus and the clock never move as steps, a reply and a card arrive, in the box and in the column", async () => {
  const { app, window, copy, mindId, group } = await opened("en");
  try {
    const boxInput = group.getByTestId("note-ask-input");
    const panel = group.getByTestId("note-ask-panel");
    const column = window.getByTestId("note-column");
    const columnInput = column.getByTestId("note-ask-input");

    let before = (await outcomesOf(window, mindId)).length;
    await send(window, boxInput, copy.first, "plan");
    await ended(window, mindId, before);
    await pointAndClick(window, toggle(group));
    await expect(panel).toBeVisible();

    const arrive = async (scope: Locator, input: Locator, selector: string) => {
      await motionSettled(window);
      const rest = await rowOf(scope);
      await watchRow(window, selector);
      before = (await outcomesOf(window, mindId)).length;
      await send(window, input, copy.second, "long", 0);
      await expect(scope.getByTestId("conversation-new-button")).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await setStep(3);
      await expect(scope.getByTestId("note-column-live")).toBeVisible({ timeout: 20_000 });
      await setStep(99);
      await ended(window, mindId, before);
      await expect(scope.getByTestId("note-column-reply").last()).toContainText(
        "The five interviews agree on one thing",
      );
      before = (await outcomesOf(window, mindId)).length;
      await send(window, input, copy.count, "ask-command");
      await expect(scope.getByTestId("own-ask-card")).toBeVisible({ timeout: 20_000 });
      await pointAndClick(window, scope.getByTestId("own-ask-deny"));
      await ended(window, mindId, before);
      await motionSettled(window);
      const seen = await unwatchRow(window);
      const after = await rowOf(scope);
      expect(seen.samples).toBeGreaterThan(50);
      expect(seen.relative).toHaveLength(1);
      expect(after.plus.width).toBe(rest.plus.width);
      expect(after.plus.right - after.head.right).toBeCloseTo(rest.plus.right - rest.head.right, 1);
      expect(after.clock.right - after.head.right).toBeCloseTo(
        rest.clock.right - rest.head.right,
        1,
      );
      return seen;
    };

    await arrive(panel, boxInput, '[data-testid="note-ask-panel"]');

    await fromConversationMenu(window, panel, "conversation-move-left");
    await expect(column).toBeVisible();
    const seen = await arrive(column, columnInput, '[data-testid="note-column"]');
    expect(seen.absolute).toHaveLength(1);
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  test(`a long name is cut, never the plus or the clock, at 900 × 560 and at 125% and 150% zoom, in ${language}`, async () => {
    const { app, window, copy, mindId, group } = await opened(language);
    try {
      const before = (await outcomesOf(window, mindId)).length;
      await send(window, group.getByTestId("note-ask-input"), copy.long, "plan");
      await ended(window, mindId, before);

      await pointAndClick(window, toggle(group));
      const panel = group.getByTestId("note-ask-panel");
      await fromConversationMenu(window, panel, "conversation-move-left");
      const column = window.getByTestId("note-column");
      await expect(column.getByTestId("conversation-name")).toHaveText(copy.long);
      const wide = await rowOf(column);
      expect(wide.cut).toBe(true);
      expect(wide.plus.right).toBeLessThanOrEqual(wide.head.right);
      expect(wide.name.right).toBeLessThanOrEqual(wide.plus.left);
      expect([wide.plus.width, wide.clock.width]).toEqual([28, 28]);
      await expectPair(column);
      await fromConversationMenu(window, column, "conversation-move-down");
      await expect(panel).toBeVisible();

      await setWindowSize(app, window, 900, 560);
      const browserWindow = await app.browserWindow(window);
      try {
        for (const zoom of [1, 1.25, 1.5]) {
          await browserWindow.evaluate(
            (win, factor) => win.webContents.setZoomFactor(factor),
            zoom,
          );
          await motionSettled(window);
          await expect(panel.getByTestId("conversation-name")).toHaveText(copy.long);
          const plus = panel.getByTestId("conversation-new-button");
          const clock = panel.getByTestId("conversation-history-button");
          await expect(plus).toBeInViewport({ ratio: 1 });
          await expect(clock).toBeInViewport({ ratio: 1 });
          await expect
            .poll(async () => {
              const row = await rowOf(panel);
              return {
                cut: row.cut,
                plusWidth: row.plus.width,
                clockWidth: row.clock.width,
                nameClear: row.name.right <= row.plus.left,
                inside: row.clock.right <= row.head.right,
              };
            })
            .toEqual({ cut: true, plusWidth: 28, clockWidth: 28, nameClear: true, inside: true });
          await expectPair(panel);
        }

        await pointAndClick(window, panel.getByTestId("conversation-new-button"));
        await expect(panel.getByTestId("conversation-name")).toHaveText(copy.newName);
        await expect(panel.getByTestId("note-column-turn")).toHaveCount(0);
        await expect(group.getByTestId("note-ask-input")).toBeFocused();
        const rows = await history(window, panel);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toContain(copy.long.slice(0, 20));
      } finally {
        await browserWindow.evaluate((win) => win.webContents.setZoomFactor(1));
      }
    } finally {
      await app.close();
    }
  });
}
