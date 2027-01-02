import { readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import * as Y from "yjs";
import { AGENT_FLOW_SENDS, HOSTED_FLOW_SENDS } from "../src/core/agents";
import {
  type CoreBridge,
  MIND_CONTENT_FIELD,
  PROPOSAL_INSERT_MARK,
  type TabItem,
} from "../src/core/api";
import { migrate, openDatabase } from "../src/core/storage";
import { migrations } from "../src/core/storage/migrations";
import { ensureWorkspace } from "../src/core/workspace";
import { recordProposalRequest, targetHash } from "../src/shared/proposals";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  capture,
  checkCard,
  createDataFolder,
  cutIn,
  dismissChatSetup,
  expectReadyDocuments,
  fromConversationMenu,
  frontMind,
  launchApp,
  motionSettled,
  newMind,
  noteCheck,
  openConversationMenu,
  pointAndClick,
  removeDataFolder,
  secondWindow,
  setLanguage,
  setSidebarShown,
  setWindowSize,
  slideSelect,
  toggleConversationFromPageMenu,
  writeNote,
} from "./app";
import { installProgram, programAt } from "./program";

/*
 * The Note's conversation in its two places (#3677): upward inside the input's box at the Note's
 * foot, and the window's column left of the tab groups (#3759), one control moving it between them with the
 * conversation, a run going on, and the input's words and focus; the Note's Check button with its
 * own controls at its top right. With the stand-in for Claude Code (no model, no key). Set
 * INCARNAMIND_SCREENSHOTS to a folder to also save screenshots (Run named specs keeps them).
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

const nextRun = (mode: string) => writeFile(join(bin, "mode"), mode);
/** A Claude Code put in place of the one before, as an update or a downgrade does. */
const replaceClaude = async () => {
  const command = programAt(bin, "claude");
  await writeFile(command, await readFile(command, "utf8"));
};
/** Each start of the stand-in so far: "--version", "auth status", "run", "run --model haiku". */
const starts = () =>
  readFile(join(bin, "mode.starts"), "utf8").then(
    (text) => text.split("\n").filter(Boolean),
    () => [],
  );
/** How many requests the stand-in began, in a run started for one or kept from the one before. */
const requestsBegun = () =>
  readFile(join(bin, "mode.requests"), "utf8").then(
    (text) => text.split("\n").filter(Boolean).length,
    () => 0,
  );
const stepTo = (n: number) => writeFile(join(bin, "mode.step"), String(n));

const INTERVIEWS: [string, string][] = [
  [
    "Ferry interview 1 – deckhand",
    "Interview with a deckhand on the Kestrel Bay ferry crossing, 3 October 2025.\n\nThe 07:40 crossing leaves late most weeks. Loading the freight vans takes too long.",
  ],
  [
    "Ferry interview 2 – harbour master",
    "Interview with the Kestrel Bay harbour master, 6 October 2025.\n\nThe single ramp at Kestrel Bay is the bottleneck on the early crossing. A second ramp is in the harbour plan for 2027.",
  ],
  [
    "Ferry interview 3 – commuter",
    "Interview with a commuter, 8 October 2025.\n\nI have missed the 08:15 train four times since September because the 07:40 ferry was late.",
  ],
];

/** "Kestrel Bay" with three ferry interviews, and Claude Code connected to it. */
async function connected(window: Page): Promise<string> {
  const paths: string[] = [];
  for (const [name, text] of INTERVIEWS) {
    const path = join(sources, `${name}.md`);
    await writeFile(path, `# ${name}\n\n${text}\n`);
    paths.push(path);
  }
  const folderId = await window.evaluate(async (files) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
    await bridge.addDocuments(files, { groupId: folder.id });
    await bridge.setAgentsEnabled(true);
    await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    return folder.id;
  }, paths);
  await expectReadyDocuments(window, INTERVIEWS.length);
  return folderId;
}

async function open(window: Page, mindId: string) {
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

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

const P1 = "The early ferry crossing from Kestrel Bay runs late most weekdays.";
const P2 = "Commuters miss the 08:15 train when it does.";
const P3 = "The harbour plan adds a second ramp in 2027.";

test("the Note's conversation opens upward in its input's box and moves to the window's column at the left and back, keeping a run and the words typed; the Check button stands with the Note's own controls", async () => {
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const folderId = await connected(window);
    const mindId = await writeNote(
      window,
      "Harbour notes",
      [{ text: P1 }, { text: P2 }, { text: P3 }],
      {
        folderId,
      },
    );
    await open(window, mindId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const box = group.getByTestId("note-ask-box");
    const input = group.getByTestId("note-ask-input");
    const handle = group.getByTestId("note-ask-handle-toggle");
    const panel = group.getByTestId("note-ask-panel");
    const column = window.getByTestId("note-column");
    const button = noteCheck(group);

    // The Check button stands with the Note's own controls, left of Show conversation and ⋯: the
    // word Check and the count of sentences waiting, the Note's state in full in its tooltip; the
    // box is the input row alone.
    await expect(group.getByTestId("note-head-badge").getByTestId("note-check")).toBeVisible();
    await expect(button).toHaveAttribute("data-state", "check");
    await expect(button.locator(".note-check-count")).toHaveCount(0);
    await expect(button).toHaveAttribute("title", "3 sentences not checked yet");
    await expect(box.getByTestId("note-ask-top")).toHaveCount(0);
    const [buttonBox, exportBox] = [
      await button.boundingBox(),
      await group.getByTestId("export-mind").boundingBox(),
    ];
    expect((buttonBox?.x ?? 0) + (buttonBox?.width ?? 0)).toBeLessThanOrEqual(exportBox?.x ?? 0);
    await capture(window, "conversation-badge-rest-en");
    // Its card opens downward from it, from ⌘K while the button would check instead.
    const card = await checkCard(window, group);
    await expect(card).toBeVisible();
    expect((await card.boundingBox())?.y ?? 0).toBeGreaterThan(buttonBox?.y ?? 0);
    await capture(window, "conversation-badge-card-en");
    await window.keyboard.press("Escape");
    await expect(card).toHaveCount(0);

    // A first request: its line, and the handle that opens the conversation upward.
    await nextRun("plan");
    let before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, input);
    await window.keyboard.type("What does the harbour plan add?");
    await window.keyboard.press("Enter");
    await ended(window, mindId, before);
    await expect(group.getByTestId("note-ask-pill-open")).toHaveText(
      "A second ramp at Kestrel Bay, in 2027, so the vans and the foot passengers can board at once.",
    );

    // Upward: the same box grows over the Note's foot, as tall as the conversation needs, its turns
    // no taller than 40% of the window, the reply never again in a row of its own. Its top row is the
    // conversation's name with the move to the left and the fold at its end, and the turns start
    // under it, never behind them (#3765); the conversation ends 12px above the input.
    await pointAndClick(window, handle);
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("note-column-turn")).toHaveCount(1);
    await expect(box.getByTestId("note-ask-pill")).toHaveCount(0);
    await expect(box.getByTestId("note-ask-top")).toHaveCount(0);
    expect(
      (await panel.getByTestId("note-conversation-body").boundingBox())?.height ?? 999,
    ).toBeLessThanOrEqual(900 * 0.4 + 1);
    // Its top row is its name, whose menu holds what the row's icons did (#3765).
    expect(await conversationMenu(window, panel)).toEqual([
      "New conversation",
      "Move to the left",
      "Hide conversation",
    ]);
    await expectPanelEdges(group);
    await capture(window, "conversation-upward-en");

    // Moved to the left with words half-typed and the focus in the input: the window's column, the
    // tab area's full height, holds the conversation and the one input, the words and the focus kept.
    await pointAndClick(window, input);
    await window.keyboard.type("Who asked for a sec");
    await fromConversationMenu(window, panel, "conversation-move-left");
    await expect(column).toBeVisible();
    await expect(panel).toHaveCount(0);
    await expect(window.getByTestId("note-ask-input")).toHaveCount(1);
    const inColumn = column.getByTestId("note-ask-input");
    await expect(inColumn).toHaveValue("Who asked for a sec");
    await expect(inColumn).toBeFocused();
    await expect(column.getByTestId("note-column-turn")).toHaveCount(1);
    const [columnBox, groupBox] = [await column.boundingBox(), await group.boundingBox()];
    expect(Math.abs((columnBox?.y ?? 0) - (groupBox?.y ?? 99))).toBeLessThanOrEqual(1);
    expect(await conversationMenu(window, column)).toEqual([
      "New conversation",
      "Move back under the note",
      "Hide conversation",
    ]);
    await pointAndClick(window, inColumn);
    await capture(window, "conversation-column-en");

    // And back: upward and open again, the words and the focus kept.
    await fromConversationMenu(window, column, "conversation-move-down");
    await expect(panel).toBeVisible();
    await expect(column).toHaveCount(0);
    await expect(input).toHaveValue("Who asked for a sec");
    await expect(input).toBeFocused();
    await input.fill("");

    // With a run going: it moves with it, and Stop stays in the one input.
    await stepTo(0);
    await nextRun("long");
    before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, input);
    await window.keyboard.type("Summarise the ferry interviews");
    await window.keyboard.press("Enter");
    await expect(group.getByTestId("note-ask-stop")).toBeVisible();
    await stepTo(3);
    await expect(panel.getByTestId("note-column-live-toggle")).toContainText("Thinking", {
      timeout: 20_000,
    });
    await capture(window, "conversation-running-upward-en");
    await fromConversationMenu(window, panel, "conversation-move-left");
    await expect(column.getByTestId("note-column-live-toggle")).toContainText("Thinking");
    await expect(column.getByTestId("note-ask-stop")).toBeVisible();
    await capture(window, "conversation-running-column-en");
    await stepTo(99);
    await ended(window, mindId, before);
    await expect(column.getByTestId("note-column-turn")).toHaveCount(2);
    await expect(column.getByTestId("note-column-reply").last()).toContainText(
      "The five interviews agree on one thing",
    );

    // In Chinese, the controls say so in Chinese; in a window too narrow for the column the
    // conversation opens upward in the box, with no move to a column that can't stand there.
    await setLanguage(window, "zh-CN");
    expect(await conversationMenu(window, column)).toEqual(["新对话", "移回笔记下方", "隐藏对话"]);
    await capture(window, "conversation-column-zh-CN");
    await setWindowSize(app, window, 900, 760);
    await expect(panel).toBeVisible();
    await expect(window.getByTestId("note-column")).toHaveCount(0);
    expect(await conversationMenu(window, panel)).toEqual(["新对话", "隐藏对话"]);
    await expectPanelEdges(group);
    await capture(window, "conversation-narrow-zh-CN");
    await setWindowSize(app, window, 1440, 900);
    await fromConversationMenu(window, column, "conversation-move-down");
    expect(await conversationMenu(window, panel)).toEqual(["新对话", "移到左侧", "隐藏对话"]);
    await expectPanelEdges(group);
    await expect(button).toHaveAttribute("title", "3 句未核对");
    await capture(window, "conversation-upward-zh-CN");

    // Esc folds it to the line; with no request running it doesn't stop anything.
    await pointAndClick(window, input);
    await window.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(group.getByTestId("note-ask-pill")).toHaveCount(1);
  } finally {
    await app.close();
  }
});

test("the model in the box comes with the first request's run, and the one chosen is the one the next request runs on", async () => {
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const folderId = await connected(window);
    const mindId = await writeNote(window, "Harbour notes", [{ text: P1 }, { text: P3 }], {
      folderId,
    });
    await open(window, mindId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const model = group.getByTestId("note-ask-model");
    await expect(input).toBeVisible();
    // Nothing of Claude Code is started to list its models: before a request, none started at all.
    await window.waitForTimeout(2000);
    expect(await starts()).toEqual([]);
    await expect(model).toHaveCount(0);

    await nextRun("plan");
    let before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, input);
    await window.keyboard.type("What does the harbour plan add?");
    await window.keyboard.press("Enter");
    await ended(window, mindId, before);
    // The request's own run brought the list: its default first, as Claude Code names it. What
    // started is the request's checks and its one run, nothing else.
    await expect(model).toHaveText("Sonnet 5.5");
    expect(await starts()).toEqual(["--version", "auth status", "run"]);
    await pointAndClick(window, model);
    const menu = window.getByTestId("note-ask-models");
    await expect(menu.getByRole("menuitemradio")).toHaveCount(4);
    await pointAndClick(window, menu.getByRole("menuitemradio").filter({ hasText: "Haiku" }));
    await expect(model).toHaveText("Haiku 5.5");

    before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, input);
    await window.keyboard.type("And when?");
    await window.keyboard.press("Enter");
    await ended(window, mindId, before);
    // The same Claude Code: neither its sign-in nor its version is asked again (#4088), and the model
    // chosen starts a run of its own.
    expect((await starts()).slice(3)).toEqual(["run --model haiku"]);
    // Claude Code named the model it answered on: the one chosen.
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    const reply = group.getByTestId("note-column-reply").last();
    await expect(reply.locator(".note-column-reply-meta")).toHaveText("Haiku 5.5");
    // Copy is reached from the keyboard alone, shown once it has the focus, and puts the reply's
    // words on the clipboard.
    await pointAndClick(window, input);
    await window.mouse.move(0, 0);
    const copy = reply.getByTestId("note-column-copy");
    for (
      let n = 0;
      n < 12 && !(await copy.evaluate((button) => button === document.activeElement));
      n++
    )
      await window.keyboard.press("Shift+Tab");
    await expect(copy).toBeFocused();
    await expect
      .poll(() =>
        reply.locator(".note-column-reply-meta").evaluate((meta) => getComputedStyle(meta).opacity),
      )
      .toBe("1");
    await window.keyboard.press("Enter");
    const [last] = (
      await window.evaluate(
        (id) =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.noteTurnsForMind(id),
        mindId,
      )
    ).slice(-1);
    await expect
      .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe((last?.reply ?? "").replace(/\s?\[cite:[a-z0-9]{1,32}\]/g, ""));
  } finally {
    await app.close();
  }
});

test("a Chinese IME composition open as the conversation moves ends in its new place, its letters never left behind", async () => {
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await setLanguage(window, "zh-CN");
    const folderId = await connected(window);
    const mindId = await writeNote(window, "港口笔记", [{ text: P3 }], { folderId });
    await open(window, mindId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = window.getByTestId("note-ask-input");
    await nextRun("plan");
    const before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, input);
    await window.keyboard.type("规划加了什么？");
    await window.keyboard.press("Enter");
    await ended(window, mindId, before);
    // The conversation's place set to the column, then hidden: Show conversation moves the input
    // between the Note's foot and the column, keeping the keyboard in it.
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await fromConversationMenu(
      window,
      group.getByTestId("note-ask-panel"),
      "conversation-move-left",
    );
    await toggleConversationFromPageMenu(window, group);
    await expect(window.getByTestId("note-column")).toHaveCount(0);
    await pointAndClick(window, input);
    await window.keyboard.type("坡道");
    // The IME as Chromium hears it: letters composing, then the characters they end as.
    const ime = await window.context().newCDPSession(window);
    await ime.send("Input.imeSetComposition", { text: "gang", selectionStart: 4, selectionEnd: 4 });
    await expect(input).toHaveValue("坡道gang");
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await expect(window.getByTestId("note-column")).toBeVisible();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("坡道");
    await ime.send("Input.insertText", { text: "港" });
    await expect(input).toHaveValue("坡道港");
    // In the middle of the words: after the move the caret is where the composition began.
    await window.keyboard.press("ArrowLeft");
    await ime.send("Input.imeSetComposition", { text: "kou", selectionStart: 3, selectionEnd: 3 });
    await expect(input).toHaveValue("坡道kou港");
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("note-column")).toHaveCount(0);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("坡道港");
    expect(await input.evaluate((area: HTMLTextAreaElement) => area.selectionStart)).toBe(2);
    await ime.send("Input.insertText", { text: "口" });
    await expect(input).toHaveValue("坡道口港");
  } finally {
    await app.close();
  }
});

const launched = () =>
  launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });

/** The app open on a Note in the interviews' Folder, the stand-in Claude Code connected. */
async function harbourNote(window: Page): Promise<string> {
  await acceptPlainTextKeys(window);
  await dismissChatSetup(window);
  const folderId = await connected(window);
  const mindId = await writeNote(window, "Harbour notes", [{ text: P1 }, { text: P2 }], {
    folderId,
  });
  await open(window, mindId);
  return mindId;
}

test("while a run goes with the conversation open upward, its line shows once, in the conversation", async () => {
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const panel = group.getByTestId("note-ask-panel");
    await stepTo(0);
    await nextRun("long");
    const before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Summarise the ferry interviews");
    await window.keyboard.press("Enter");
    await stepTo(3);
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await expect(panel.getByTestId("note-column-live-toggle")).toContainText("Thinking", {
      timeout: 20_000,
    });
    // The box has no top row then: the line is the conversation's.
    await expect(group.getByTestId("note-ask-top")).toHaveCount(0);
    await expect(group.getByTestId("note-ask-pill")).toHaveCount(0);
    await stepTo(99);
    await ended(window, mindId, before);
  } finally {
    await app.close();
  }
});

/** The last turn, stopped: how long it ran over its steps, opened here, and one line that it stopped. */
async function expectStoppedTurn(window: Page, panel: Locator) {
  const turn = panel.getByTestId("note-column-turn").last();
  const toggle = turn.getByTestId("note-column-steps-toggle");
  await expect(toggle).toHaveText(/^Stopped after \d+s$/);
  await expect(turn.getByTestId("note-column-interrupted")).toHaveText("Stopped.");
  await pointAndClick(window, toggle);
  const list = turn.getByTestId("note-column-steps-list");
  await expect(list).toContainText("Read “Harbour notes”");
  await expect(list.getByTestId("note-column-reads-toggle")).toContainText("Read 2 Documents");
  await setLanguage(window, "zh-CN");
  await expect(toggle).toHaveText(/^已停止，用时 \d+ 秒$/);
  await expect(turn.getByTestId("note-column-interrupted")).toHaveText("已停止。");
  await setLanguage(window, "en");
}

test("a stopped run shows how long it ran over every step and one line that it stopped, the same after a restart, in English and Chinese", async () => {
  let { app, window } = await launched();
  let mindId = "";
  try {
    await setWindowSize(app, window, 1440, 900);
    mindId = await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const panel = group.getByTestId("note-ask-panel");
    await stepTo(0);
    await nextRun("long");
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Summarise the ferry interviews");
    await window.keyboard.press("Enter");
    await stepTo(4);
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    const liveToggle = panel.getByTestId("note-column-live-toggle");
    await expect(liveToggle).toContainText("Thinking", { timeout: 20_000 });
    await expect(panel.getByTestId("note-column-reads-toggle")).toContainText("Read 2 Documents", {
      timeout: 20_000,
    });
    await pointAndClick(window, group.getByTestId("note-ask-stop"));
    await expectStoppedTurn(window, panel);
  } finally {
    await app.close();
  }
  ({ app, window } = await launched());
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await open(window, mindId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await expectStoppedTurn(window, group.getByTestId("note-ask-panel"));
  } finally {
    await app.close();
  }
});

test("a request that can't start says why where the User typed, whole, with the conversation folded, open upward or in the column, at both widths and in English and Chinese; one that may only read is let to propose from the open conversation", async () => {
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = window.getByTestId("note-ask-input");
    const problem = window.getByTestId("note-ask-problem");
    const column = window.getByTestId("note-column");
    const send = async (words: string) => {
      await pointAndClick(window, input);
      await window.keyboard.type(words);
      await window.keyboard.press("Enter");
    };
    await nextRun("plan");
    let before = (await outcomesOf(window, mindId)).length;
    await send("What does the harbour plan add?");
    await ended(window, mindId, before);

    const tooOld =
      "Claude Code 2.0.1 is older than IncarnaMind needs (2.1.248 or later). Update it, then send it again.";
    const tooOldZh = "Claude Code 2.0.1 版本过旧，需要 2.1.248 或更高版本。更新后再发送一次。";
    /** The one line, in the input's box, every word of it and its Try again button shown. */
    const shownWhole = async (text: string, button: string) => {
      await expect(problem).toHaveCount(1);
      const tryAgain = problem.getByTestId("note-ask-try-again");
      await expect(tryAgain).toHaveText(button);
      const sep = text.endsWith("。") ? "· " : " · ";
      await expect(problem).toHaveText(`${text}${sep}${button}`);
      await expect(
        window.getByTestId("note-ask-box").getByTestId("note-ask-problem"),
      ).toBeVisible();
      expect(await cutIn(problem)).toEqual([]);
      expect(await cutIn(tryAgain)).toEqual([]);
    };
    // Open upward, the request goes nowhere: the line says why, in the box's top row.
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await expect(group.getByTestId("note-ask-panel")).toBeVisible();
    await nextRun("too-old");
    await replaceClaude();
    await send("Make it shorter");
    await shownWhole(tooOld, "Try again");
    // The words it didn't send stay in the input, to send again.
    await expect(input).toHaveValue("Make it shorter");
    await capture(window, "conversation-problem-upward-en");
    // In the window's column, at its foot; in the narrow window, where the column isn't drawn,
    // above the input of the conversation open upward again, in Chinese.
    await fromConversationMenu(window, group, "conversation-move-left");
    await expect(column).toBeVisible();
    await shownWhole(tooOld, "Try again");
    await capture(window, "conversation-problem-column-en");
    await setLanguage(window, "zh-CN");
    await setWindowSize(app, window, 900, 760);
    await expect(group.getByTestId("note-ask-panel")).toBeVisible();
    await expect(column).toHaveCount(0);
    await shownWhole(tooOldZh, "重试");
    await capture(window, "conversation-problem-upward-zh-CN");
    // Folded, at both widths: it wraps, never cut.
    await setLanguage(window, "en");
    await fromConversationMenu(window, group, "note-ask-fold");
    await expect(group.getByTestId("note-ask-panel")).toHaveCount(0);
    await shownWhole(tooOld, "Try again");
    await capture(window, "conversation-problem-folded-en");
    await setWindowSize(app, window, 1440, 900);
    await shownWhole(tooOld, "Try again");

    // Once the program is new enough, Try again sends the request once and clears the input so
    // Enter can't send the same words a second time.
    await nextRun("plan");
    await replaceClaude();
    const begunBefore = await requestsBegun();
    await pointAndClick(window, problem.getByTestId("note-ask-try-again"));
    await expect(problem).toHaveCount(0, { timeout: 30_000 });
    await expect
      .poll(
        async () => {
          const outcomes = await outcomesOf(window, mindId);
          return outcomes.length === 2 && outcomes.every((each) => each === "landed");
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    expect(await requestsBegun()).toBe(begunBefore + 1);
    await expect(input).toHaveValue("");
    await pointAndClick(window, input);
    await window.keyboard.press("Enter");
    expect(await requestsBegun()).toBe(begunBefore + 1);

    // A connection that may only read, asked here while a second window has the conversation
    // open: Allow is in that window's turn, and sends the request again as it was typed, though
    // that window didn't send it.
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const [pairing] = (await bridge.getAgents()).pairings;
      if (pairing) await bridge.updateAgent(pairing.id, { propose: false });
    });
    const second = await secondWindow(app);
    await setWindowSize(app, second, 1440, 900);
    await open(second, mindId);
    await toggleConversationFromPageMenu(second);
    const secondColumn = second.getByTestId("note-column");
    await expect(secondColumn).toBeVisible();
    await nextRun("change");
    before = (await outcomesOf(window, mindId)).length;
    await input.fill("");
    await send("Put it in capitals");
    await ended(window, mindId, before);
    const last = secondColumn.getByTestId("note-column-turn").last();
    await expect(last.getByTestId("note-ask-problem")).toContainText(
      "Claude Code may only read. Let it write and edit notes?",
    );
    await expect(last.getByTestId("note-ask-allow")).toHaveText("Allow");
    before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(second, last.getByTestId("note-ask-allow"));
    await ended(window, mindId, before);
    await expect(secondColumn.getByTestId("note-column-turn").last()).toContainText(
      "Put it in capitals",
    );
    await expect(secondColumn.getByTestId("note-column-turn").last()).toContainText(
      "Put the selected words in capitals.",
    );
    await expect(frontMind(second)).toContainText(P2.toUpperCase());
    await second.close();
  } finally {
    await app.close();
  }
});

test("a sent quote leaves the input, a request that can't start keeps the words typed, and a line that says why is whole, names no terminal and has its action, in English and Chinese", async () => {
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 900, 760);
    const mindId = await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const quote = group.getByTestId("note-ask-quote");
    const problem = group.getByTestId("note-ask-problem");
    const send = async (words: string) => {
      await pointAndClick(window, input);
      await window.keyboard.type(words);
      await window.keyboard.press("Enter");
    };
    // The last word of the first paragraph, selected with the mouse.
    const selectLastWord = () =>
      slideSelect(window, frontMind(window).locator("p").first(), "weekdays.");

    // The quote goes with the words; the same words selected anew bring it back.
    await selectLastWord();
    await expect(quote).toContainText("weekdays.");
    await nextRun("plan");
    let before = (await outcomesOf(window, mindId)).length;
    await send("What does this mean?");
    await expect(input).toHaveValue("");
    await expect(quote).toHaveCount(0);
    await ended(window, mindId, before);
    await expect(quote).toHaveCount(0);
    await selectLastWord();
    await expect(quote).toContainText("weekdays.");

    // Signed out since the request before: its sign-in isn't asked again (#4088), so the request
    // runs and finds it. Then the next asks first: nothing is sent, the words stay, and the line
    // has Sign in, in both languages.
    await nextRun("signed-out");
    before = (await outcomesOf(window, mindId)).length;
    await send("Shorter, please");
    await ended(window, mindId, before);
    await expect(problem).toContainText("Claude Code isn’t signed in on this computer.");
    await selectLastWord();
    await expect(quote).toContainText("weekdays.");
    await send("Make it shorter");
    const signIn = group.getByTestId("note-ask-sign-in");
    await expect(problem).toContainText("Claude Code isn’t signed in on this computer.");
    await expect(problem).not.toContainText("terminal");
    await expect(signIn).toHaveText("Sign in");
    await expect(input).toHaveValue("Make it shorter");
    await expect(quote).toContainText("weekdays.");
    expect(await cutIn(problem)).toEqual([]);
    await capture(window, "problem-signed-out-900-en");
    await setLanguage(window, "zh-CN");
    await expect(problem).toContainText("Claude Code 尚未在这台电脑上登录。");
    await expect(problem).not.toContainText("终端");
    await expect(signIn).toHaveText("登录");
    expect(await cutIn(problem)).toEqual([]);
    await capture(window, "problem-signed-out-900-zh-CN");
    await setLanguage(window, "en");

    // A run that stops part way says so in one line, and Try again sends it again.
    await input.fill("");
    await nextRun("limit");
    before = (await outcomesOf(window, mindId)).length;
    await send("Summarise the note");
    await ended(window, mindId, before);
    await expect(problem).toContainText("Your Claude Code plan or API key has reached its limit.");
    await expect(group.getByTestId("note-ask-try-again")).toHaveText("Try again");
    expect(await cutIn(problem)).toEqual([]);
    await nextRun("plan");
    before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, group.getByTestId("note-ask-try-again"));
    await ended(window, mindId, before);
    await expect(problem).toHaveCount(0);
    const turns = await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.noteTurnsForMind(id)).map((turn) => turn.request);
    }, mindId);
    expect(turns.at(-1)).toBe("Summarise the note");
  } finally {
    await app.close();
  }
});

test("a sent request shows when it was sent, Send again, Edit and Copy while it is pointed at: Copy takes its words, Edit gives them back to the input to change, Send again asks them anew and starts under the top row, in English and Chinese", async () => {
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 900, 760);
    const mindId = await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const panel = group.getByTestId("note-ask-panel");
    const asked = "What does the harbour plan add?";
    let before = (await outcomesOf(window, mindId)).length;
    await nextRun("plan");
    await pointAndClick(window, input);
    await window.keyboard.type(asked);
    await window.keyboard.press("Enter");
    await ended(window, mindId, before);
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    // The newest request: the one in view under the top row.
    const sent = panel.locator(".note-column-sent").last();
    const actions = sent.getByTestId("note-column-sent-actions");
    const pointAt = async () => {
      const box = await sent.locator(".note-column-bubble").boundingBox();
      if (!box) throw new Error("The request isn't shown.");
      await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
    };

    // Unseen until pointed at; then when it was sent, and three actions, each named.
    await window.mouse.move(4, 4);
    await expect(actions).toHaveCSS("opacity", "0");
    await pointAt();
    await expect(actions).toHaveCSS("opacity", "1");
    await expect(actions.locator(".note-column-sent-time")).toHaveText(/^\d{1,2}:\d{2}/);
    await expect(actions.getByTestId("note-column-send-again")).toHaveAttribute(
      "aria-label",
      "Send again",
    );
    await expect(actions.getByTestId("note-column-edit")).toHaveAttribute("aria-label", "Edit");
    await expect(actions.getByTestId("note-column-copy-request")).toHaveAttribute(
      "aria-label",
      "Copy",
    );

    // Copy takes the words as they were sent.
    await pointAndClick(window, actions.getByTestId("note-column-copy-request"));
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(asked);

    // Edit gives them back to the input, the keyboard at their end, to change and send anew.
    await pointAndClick(window, actions.getByTestId("note-column-edit"));
    await expect(input).toHaveValue(asked);
    await expect(input).toBeFocused();
    await window.keyboard.type(" And when?");
    await expect(input).toHaveValue(`${asked} And when?`);
    // Words typed since stay as they are: Edit leaves a draft be.
    await input.fill("And the fares?");
    await pointAt();
    await pointAndClick(window, actions.getByTestId("note-column-edit"));
    await expect(input).toHaveValue("And the fares?");
    await input.fill("");

    // Send again asks the same words as a new request.
    before = (await outcomesOf(window, mindId)).length;
    await nextRun("plan");
    await pointAt();
    await pointAndClick(window, actions.getByTestId("note-column-send-again"));
    await ended(window, mindId, before);
    await expect(panel.locator(".note-column-bubble")).toHaveText([asked, asked]);
    // The turns overflow the box: the new request starts 8px under the top row, the one before
    // scrolled away above it, rather than its tail left between them. Read once a frame is drawn:
    // within a frame the box grows with the reply first and scrolls to the request after.
    const placed = await panel.evaluate(async (element) => {
      await new Promise((drawn) => requestAnimationFrame(() => setTimeout(drawn)));
      const head = element.querySelector('[data-testid="note-ask-panel-head"]');
      const turns = Array.from(element.querySelectorAll('[data-testid="note-column-turn"]'));
      const [older, newest] = [turns.at(-2), turns.at(-1)];
      if (!head || !older || !newest) return null;
      const under = head.getBoundingClientRect().bottom;
      return {
        newest: newest.getBoundingClientRect().top - under,
        older: older.getBoundingClientRect().bottom - under,
      };
    });
    expect(Math.abs((placed?.newest ?? 0) - 8)).toBeLessThanOrEqual(1);
    expect(placed?.older ?? 1).toBeLessThanOrEqual(0);

    await setLanguage(window, "zh-CN");
    await pointAt();
    await expect(actions.getByTestId("note-column-send-again")).toHaveAttribute(
      "aria-label",
      "再次发送",
    );
    await expect(actions.getByTestId("note-column-edit")).toHaveAttribute("aria-label", "编辑");
    await expect(actions.getByTestId("note-column-copy-request")).toHaveAttribute(
      "aria-label",
      "拷贝",
    );
  } finally {
    await app.close();
  }
});

/** The requests the conversation shows, in order, by their words. */
const requestsIn = (scope: Locator) => scope.locator(".note-column-bubble");

test("while a run goes the input's round button is Stop with nothing typed and Send with words; a message sent then is held, shown at once as Waiting with Edit, Copy, Discard and Send now, and left alone it goes once the reply ends, with its own reply, in English and Chinese", async () => {
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const stop = group.getByTestId("note-ask-stop");
    const send = group.getByTestId("note-ask-send");
    const panel = group.getByTestId("note-ask-panel");
    const first = "Summarise the note";
    const later = "Also list the dates";
    const last = "And the ramp";
    await stepTo(0);
    await nextRun("queue-step");
    await pointAndClick(window, input);
    await window.keyboard.type(first);
    await window.keyboard.press("Enter");
    // Its run under way, as its line says: the request sent next is held behind a run, not
    // behind the first one's checks (#3875).
    await expect(group.getByTestId("note-ask-pill-text")).toHaveText("Writing reply", {
      timeout: 20_000,
    });

    // The input works while it runs: Stop while it is empty, Send once words are typed.
    await expect(stop).toBeVisible();
    await expect(send).toHaveCount(0);
    await window.keyboard.type(later);
    await expect(send).toBeEnabled();
    await expect(stop).toHaveCount(0);
    await setLanguage(window, "zh-CN");
    await expect(send).toHaveAttribute("aria-label", "发送");
    await setLanguage(window, "en");
    await input.fill("");
    await expect(stop).toBeVisible();
    await expect(send).toHaveCount(0);

    // Return holds it: the conversation opens on it under the working line, waiting, and the AI
    // has nothing of it yet.
    await window.keyboard.type(later);
    await window.keyboard.press("Enter");
    await window.keyboard.type(last);
    await window.keyboard.press("Enter");
    await expect(input).toHaveValue("");
    await expect(stop).toBeVisible();
    await expect(requestsIn(panel)).toHaveText([first, later, last]);
    expect(await outcomesOf(window, mindId)).toEqual(["working", "held", "held"]);
    const [held, after] = [
      panel.getByTestId("note-column-turn").nth(1),
      panel.getByTestId("note-column-turn").last(),
    ];
    const row = held.getByTestId("note-column-held");
    await expect(row.locator(".note-column-sent-word")).toHaveText("Waiting");
    // One thing moves on the screen while it works: the working line, not the waiting word.
    await expect(row.locator(".note-ask-dots")).toHaveCount(0);
    const labels = () =>
      Promise.all(
        ["edit", "copy-request", "discard"].map((id) =>
          row.getByTestId(`note-column-${id}`).getAttribute("aria-label"),
        ),
      );
    expect(await labels()).toEqual(["Edit", "Copy", "Discard"]);
    const sendNow = row.getByTestId("note-column-send-now");
    await expect(sendNow).toBeVisible();
    await expect(sendNow).toContainText("Send now");
    // The shortcut is on the oldest's Send now only: ⌘↵ sends that one.
    await expect(sendNow.locator("kbd")).toHaveText(
      process.platform === "darwin" ? "⌘↩" : "Ctrl+Enter",
    );
    await expect(after.getByTestId("note-column-send-now")).toBeVisible();
    await expect(after.getByTestId("note-column-send-now").locator("kbd")).toHaveCount(0);
    await pointAndClick(window, row.getByTestId("note-column-copy-request"));
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(later);
    await capture(window, "conversation-held-1440-en");
    await setLanguage(window, "zh-CN");
    await expect(row.locator(".note-column-sent-word")).toHaveText("等待中");
    await expect(sendNow).toContainText("立即发送");
    await expect.poll(labels).toEqual(["编辑", "拷贝", "舍弃"]);
    await capture(window, "conversation-held-1440-zh");
    await setWindowSize(app, window, 900, 800);
    await expect(sendNow).toBeVisible();
    await capture(window, "conversation-held-900-zh");
    await setLanguage(window, "en");
    await capture(window, "conversation-held-900-en");
    await setWindowSize(app, window, 1440, 900);

    // The AI's next step takes nothing: the reply ends as the first request's alone.
    await stepTo(1);
    await expect(held.getByTestId("note-column-held")).toBeVisible();
    // Then each goes in the order sent, a request of its own with its own reply.
    await stepTo(2);
    await expect
      .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
      .toEqual(["landed", "landed", "landed"]);
    const replies = panel.getByTestId("note-column-reply");
    await expect(replies).toHaveCount(3);
    await expect(replies.nth(0)).toContainText(`Answered: ${first}`);
    await expect(replies.nth(1)).toContainText(`Answered: ${later}`);
    await expect(replies.nth(2)).toContainText(`Answered: ${last}`);
    expect(await requestsBegun()).toBe(3);
    await expect(stop).toHaveCount(0);
    await expect(send).toBeVisible();
  } finally {
    await app.close();
  }
});

test("Send now gives a held message to the AI at once, taken at its next step with the reply its own; ⌘↵ sends the words typed now, and with nothing typed the oldest held; the others keep their order, in Chinese", async () => {
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await harbourNote(window);
    await setLanguage(window, "zh-CN");
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const panel = group.getByTestId("note-ask-panel");
    const turn = (index: number) => panel.getByTestId("note-column-turn").nth(index);
    await stepTo(0);
    await nextRun("queue-step");
    await pointAndClick(window, input);
    await window.keyboard.type("总结这份笔记");
    await window.keyboard.press("Enter");
    await expect(group.getByTestId("note-ask-stop")).toBeVisible();
    // Its first words are too few for the line to show, so its start says the run is under way.
    await expect.poll(requestsBegun).toBe(1);

    // Typed words with ⌘↵ go into the request running at once: Waiting, with Copy only.
    await window.keyboard.type("列出日期");
    await window.keyboard.press("ControlOrMeta+Enter");
    await expect(requestsIn(panel)).toHaveText(["总结这份笔记", "列出日期"]);
    await expect(turn(1).getByTestId("note-column-waiting")).toHaveText("等待中");
    await expect(turn(1).getByTestId("note-column-send-now")).toHaveCount(0);
    await expect(turn(1).getByTestId("note-column-edit")).toHaveCount(0);

    // Two held; Send now on the second, then ⌘↵ with nothing typed sends the oldest left.
    await window.keyboard.type("坡道呢？");
    await window.keyboard.press("Enter");
    await window.keyboard.type("几点开？");
    await window.keyboard.press("Enter");
    await window.keyboard.type("谁来建？");
    await window.keyboard.press("Enter");
    await expect
      .poll(() => outcomesOf(window, mindId))
      .toEqual(["working", "waiting", "held", "held", "held"]);
    await pointAndClick(window, turn(3).getByTestId("note-column-send-now"));
    await expect
      .poll(() => outcomesOf(window, mindId))
      .toEqual(["working", "waiting", "held", "waiting", "held"]);
    await expect(input).toHaveValue("");
    await pointAndClick(window, input);
    await window.keyboard.press("ControlOrMeta+Enter");
    await expect
      .poll(() => outcomesOf(window, mindId))
      .toEqual(["working", "waiting", "waiting", "waiting", "held"]);
    await expect(turn(4).getByTestId("note-column-held")).toBeVisible();

    // The AI takes the three at its next step, in the order they reached it, so the reply is the
    // last one's; the one still held goes once that reply ends, in a run of its own.
    await stepTo(1);
    await expect(turn(1).getByTestId("note-column-waiting")).toHaveCount(0);
    await stepTo(2);
    await expect
      .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
      .toEqual(["landed", "landed", "landed", "landed", "landed"]);
    await expect(turn(2).getByTestId("note-column-reply")).toContainText("已回答：坡道呢？");
    for (const index of [0, 1, 3]) {
      await expect(turn(index).getByTestId("note-column-reply")).toHaveCount(0);
    }
    await expect(turn(4).getByTestId("note-column-reply")).toContainText("已回答：谁来建？");
    expect(await requestsBegun()).toBe(2);
  } finally {
    await app.close();
  }
});

test("Stop with a message held stops the reply and sends that message at once, with its own reply; Esc too; Discard takes a held message away, never sent, in English and Chinese", async () => {
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const panel = group.getByTestId("note-ask-panel");
    const send = async (words: string) => {
      await pointAndClick(window, input);
      await window.keyboard.type(words);
      await window.keyboard.press("Enter");
    };
    const later = "And add a title";
    await nextRun("wait");
    await send("Make it shorter");
    await expect(group.getByTestId("note-ask-pill-text")).toHaveText("Writing reply", {
      timeout: 20_000,
    });
    await send(later);
    await expect(panel.getByTestId("note-column-held")).toBeVisible();
    // The held message runs as the next request does: on what the mode file says when it starts.
    await nextRun("plan");
    await pointAndClick(window, group.getByTestId("note-ask-stop"));
    await expect
      .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
      .toEqual(["stopped", "landed"]);
    await expect(panel.getByTestId("note-column-turn").first()).toContainText("Stopped");
    await expect(requestsIn(panel)).toHaveText(["Make it shorter", later]);
    await expect(panel.getByTestId("note-column-reply").last()).toContainText(
      "A second ramp at Kestrel Bay",
    );
    await expect(panel.getByTestId("note-column-held")).toHaveCount(0);

    // Esc stops as Stop does, and sends the held one too, in Chinese.
    await setLanguage(window, "zh-CN");
    await nextRun("wait");
    await send("再来一次");
    await expect(group.getByTestId("note-ask-stop")).toBeVisible();
    await window.keyboard.type("港口计划增加了什么？");
    await window.keyboard.press("Enter");
    await expect(panel.getByTestId("note-column-held")).toBeVisible();
    await nextRun("plan");
    await window.keyboard.press("Escape");
    await expect
      .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
      .toEqual(["stopped", "landed", "stopped", "landed"]);
    await setLanguage(window, "en");

    // Discard takes a held message away: it is never sent, and Stop then sends nothing.
    await nextRun("wait");
    const ran = await requestsBegun();
    await send("Once more");
    await expect(group.getByTestId("note-ask-stop")).toBeVisible();
    // Its run under way, so the count of runs below has it.
    await expect.poll(requestsBegun).toBe(ran + 1);
    await window.keyboard.type("Never mind");
    await window.keyboard.press("Enter");
    await pointAndClick(
      window,
      panel.getByTestId("note-column-held").getByTestId("note-column-discard"),
    );
    await expect(requestsIn(panel)).toHaveText([
      "Make it shorter",
      later,
      "再来一次",
      "港口计划增加了什么？",
      "Once more",
    ]);
    const before = await requestsBegun();
    await pointAndClick(window, group.getByTestId("note-ask-stop"));
    await expect
      .poll(() => outcomesOf(window, mindId))
      .toEqual(["stopped", "landed", "stopped", "landed", "stopped"]);
    await window.waitForTimeout(500);
    expect(await requestsBegun()).toBe(before);
  } finally {
    await app.close();
  }
});

test("Stop on a request that has not started never leaves it showing as working with one held message (20x), two held messages, or Stop then Discard (#4313)", async () => {
  test.setTimeout(240_000);
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 1440, 900);
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    const folderId = await connected(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const panel = group.getByTestId("note-ask-panel");
    const send = async (words: string) => {
      await pointAndClick(window, input);
      await window.keyboard.type(words);
      await window.keyboard.press("Enter");
    };
    const assertNotWorking = async (turnIndex: number) => {
      const turn = panel.getByTestId("note-column-turn").nth(turnIndex);
      await expect(turn).toContainText("Stopped");
      await expect(turn.getByTestId("note-column-working")).toHaveCount(0);
      await expect(turn.getByTestId("note-column-live")).toHaveCount(0);
      await expect(group.getByTestId("note-ask-stop")).toHaveCount(0);
      await expect(
        group.locator('[data-testid="note-ask-pill"][data-state="working"]'),
      ).toHaveCount(0);
    };

    // 1. 20 runs: press Stop on an unstarted request with one message held behind it.
    for (let i = 0; i < 20; i++) {
      // Alternate starting a new conversation so both blank-conversation preflight and
      // continuing-conversation preflight are exercised.
      if (i > 0 && i % 2 === 0) {
        await fromConversationMenu(window, group, "conversation-new");
      }
      const mindId = await writeNote(
        window,
        `Early stop ${i}`,
        [{ text: P1 }, { text: P2 }, { text: P3 }],
        { folderId },
      );
      await open(window, mindId);
      await stepTo(0);
      await nextRun("long");
      await send(`First ${i}`);
      await send(`Held ${i}`);
      await expect(panel.getByTestId("note-column-held")).toBeVisible({ timeout: 10_000 });
      await pointAndClick(window, group.getByTestId("note-ask-stop"));
      await nextRun("plan");
      await stepTo(20);
      await expect
        .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
        .toEqual(["stopped", "landed"]);
      const turns = panel.getByTestId("note-column-turn");
      const firstIndex = (await turns.count()) - 2;
      await assertNotWorking(firstIndex);
      await expect(turns.last().getByTestId("note-column-reply")).toBeVisible();
      await expect(panel.getByTestId("note-column-held")).toHaveCount(0);
    }

    // 2. Two messages held behind an unstarted request, then Stop.
    await fromConversationMenu(window, group, "conversation-new");
    const twoHeldId = await writeNote(
      window,
      "Early stop two held",
      [{ text: P1 }, { text: P2 }, { text: P3 }],
      { folderId },
    );
    await open(window, twoHeldId);
    await stepTo(0);
    await nextRun("long");
    await send("First with two held");
    await send("Held one");
    await send("Held two");
    await expect(panel.getByTestId("note-column-held")).toHaveCount(2, { timeout: 10_000 });
    await pointAndClick(window, group.getByTestId("note-ask-stop"));
    await nextRun("plan");
    await stepTo(20);
    await expect
      .poll(() => outcomesOf(window, twoHeldId), { timeout: 30_000 })
      .toEqual(["stopped", "landed", "landed"]);
    await assertNotWorking(0);
    await expect(panel.getByTestId("note-column-held")).toHaveCount(0);

    // 3. Stop on an unstarted request followed by Discard of a held message:
    // (a) with two held messages, Stop starts the first held one while the second stays held and is Discarded.
    await fromConversationMenu(window, group, "conversation-new");
    const stopThenDiscardId = await writeNote(
      window,
      "Early stop then discard",
      [{ text: P1 }, { text: P2 }, { text: P3 }],
      { folderId },
    );
    await open(window, stopThenDiscardId);
    await stepTo(0);
    await nextRun("long");
    await send("First before discard");
    await send("Held runs");
    await send("Held discarded");
    await expect(panel.getByTestId("note-column-held")).toHaveCount(2, { timeout: 10_000 });
    await pointAndClick(window, group.getByTestId("note-ask-stop"));
    await expect(panel.getByTestId("note-column-turn").first()).toContainText("Stopped");
    await expect(panel.getByTestId("note-column-held")).toHaveCount(1, { timeout: 10_000 });
    await pointAndClick(
      window,
      panel.getByTestId("note-column-held").getByTestId("note-column-discard"),
    );
    await expect(panel.getByTestId("note-column-held")).toHaveCount(0);
    await nextRun("plan");
    await stepTo(20);
    await expect
      .poll(() => outcomesOf(window, stopThenDiscardId), { timeout: 30_000 })
      .toEqual(["stopped", "landed"]);
    await assertNotWorking(0);

    // (b) with one held message discarded while the first is unstarted, then Stop -> only the stopped turn remains.
    await fromConversationMenu(window, group, "conversation-new");
    const discardThenStopId = await writeNote(
      window,
      "Early discard then stop",
      [{ text: P1 }, { text: P2 }, { text: P3 }],
      { folderId },
    );
    await open(window, discardThenStopId);
    await stepTo(0);
    await nextRun("long");
    await send("First alone after discard");
    await send("Only held");
    const onlyHeld = panel.getByTestId("note-column-held");
    await expect(onlyHeld).toBeVisible({ timeout: 10_000 });
    await pointAndClick(window, onlyHeld.getByTestId("note-column-discard"));
    await expect(onlyHeld).toHaveCount(0);
    await pointAndClick(window, group.getByTestId("note-ask-stop"));
    await expect
      .poll(() => outcomesOf(window, discardThenStopId), { timeout: 30_000 })
      .toEqual(["stopped"]);
    await assertNotWorking(0);

    // 4. Order 1 (#4313 + #4287): Stop before start with a held message, then Discard + Undo of an
    //    unsent message in the same conversation: the stopped turn stays stopped, Undo restores the
    //    discarded message cleanly without leaving endedByTurn poisoned, and sending it lands.
    await fromConversationMenu(window, group, "conversation-new");
    const order1Id = await writeNote(
      window,
      "Stop discard undo",
      [{ text: P1 }, { text: P2 }, { text: P3 }],
      { folderId },
    );
    await open(window, order1Id);
    await stepTo(0);
    await nextRun("long");
    await send("Unstarted before undo");
    await send("Held for stop then run");
    await expect(panel.getByTestId("note-column-held")).toBeVisible({ timeout: 10_000 });
    await nextRun("limit-gated");
    await pointAndClick(window, group.getByTestId("note-ask-stop"));
    await expect(panel.getByTestId("note-column-turn").first()).toContainText("Stopped");
    await send("Held becoming unsent");
    await expect(panel.getByTestId("note-column-held")).toBeVisible({ timeout: 10_000 });
    await stepTo(1);
    await expect
      .poll(() => outcomesOf(window, order1Id), { timeout: 30_000 })
      .toEqual(["stopped", "failed", "unsent"]);
    await assertNotWorking(0);
    await pointAndClick(
      window,
      panel.getByTestId("note-column-not-sent").getByTestId("note-column-discard"),
    );
    await expect(panel.getByTestId("note-column-not-sent")).toHaveCount(0);
    const undoLine = window.getByTestId("undo-line");
    await expect(undoLine.getByTestId("undo-action")).toBeVisible();
    await pointAndClick(window, undoLine.getByTestId("undo-action"));
    await expect(panel.getByTestId("note-column-not-sent")).toBeVisible();
    await nextRun("plan");
    await stepTo(20);
    await pointAndClick(
      window,
      panel.getByTestId("note-column-not-sent").getByTestId("note-column-send"),
    );
    await expect
      .poll(() => outcomesOf(window, order1Id), { timeout: 30_000 })
      .toEqual(["stopped", "failed", "landed"]);
    await assertNotWorking(0);

    // 5. Order 2 (#4313 + #4287): Discard fired at the exact instant a held message is promoted to
    //    running in core, then Stop: the promoted turn must stay shown as working (never marked
    //    ended while still running), and Stop must end it cleanly.
    await fromConversationMenu(window, group, "conversation-new");
    const order2Id = await writeNote(
      window,
      "Discard at promotion",
      [{ text: P1 }, { text: P2 }, { text: P3 }],
      { folderId },
    );
    await open(window, order2Id);
    await stepTo(0);
    await nextRun("long");
    await send("First before promotion");
    await send("Promoted at discard");
    await expect(panel.getByTestId("note-column-held")).toBeVisible({ timeout: 10_000 });
    const heldTurnId = await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.noteTurnsForMind(id)).find((t) => t.outcome === "held")?.id ?? null;
    }, order2Id);
    expect(heldTurnId).not.toBeNull();
    // Stop T1 so core promotes T2 (which starts in "long" mode and stays running at step 0).
    await pointAndClick(window, group.getByTestId("note-ask-stop"));
    let promotedConvId = "";
    await expect
      .poll(
        async () => {
          const found = await window.evaluate(async (tid) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            return (await bridge.noteRunningTurns()).find((each) => each.turnId === tid)
              ?.conversationId;
          }, heldTurnId ?? "");
          if (found) promotedConvId = found;
          return Boolean(found);
        },
        { timeout: 15_000 },
      )
      .toBe(true);
    // Fire Discard against the now-promoted turn: must NOT hide it as ended; Stop button stays live.
    await window.evaluate(
      async ({ convId, turnId }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await bridge.discardInNote(convId, turnId);
      },
      { convId: promotedConvId, turnId: heldTurnId ?? "" },
    );
    await expect(group.getByTestId("note-ask-stop")).toBeVisible();
    await pointAndClick(window, group.getByTestId("note-ask-stop"));
    await expect
      .poll(() => outcomesOf(window, order2Id), { timeout: 30_000 })
      .toEqual(["stopped", "stopped"]);
    await expect
      .poll(() =>
        window.evaluate(async () => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await bridge.noteRunningTurns()).length;
        }),
      )
      .toBe(0);
    await assertNotWorking(0);
    await assertNotWorking(1);
  } finally {
    await app.close();
  }
});

test("Edit opens a held message in place with Cancel and Save, Save greyed until the words change; while it is open the message isn't sent, though the reply ends; Save then sends the new words, Cancel the old, in English and Chinese", async () => {
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const panel = group.getByTestId("note-ask-panel");
    const send = async (words: string) => {
      await pointAndClick(window, input);
      await window.keyboard.type(words);
      await window.keyboard.press("Enter");
    };
    await stepTo(0);
    await nextRun("queue-turn");
    await send("What does the plan add?");
    await expect(group.getByTestId("note-ask-pill-text")).toHaveText("Writing reply", {
      timeout: 20_000,
    });
    await send("And when");
    const editor = panel.getByTestId("note-column-editor");
    await pointAndClick(
      window,
      panel.getByTestId("note-column-held").getByTestId("note-column-edit"),
    );
    const field = editor.getByRole("textbox", { name: "Edit message" });
    await expect(field).toHaveValue("And when");
    await expect(field).toBeFocused();
    await expect(editor.getByTestId("note-column-edit-cancel")).toHaveText("Cancel");
    await expect(editor.getByTestId("note-column-edit-save")).toHaveText("Save");
    await expect(editor.getByTestId("note-column-edit-save")).toBeDisabled();
    await expect(panel.getByTestId("note-column-held")).toHaveCount(0);
    await capture(window, "conversation-edit-1440-en");
    await setLanguage(window, "zh-CN");
    await expect(editor.getByTestId("note-column-edit-cancel")).toHaveText("取消");
    await expect(editor.getByTestId("note-column-edit-save")).toHaveText("保存");
    await capture(window, "conversation-edit-1440-zh");
    await setLanguage(window, "en");

    // The reply ends with the editor open: the message stays where it is, unsent.
    await stepTo(1);
    await expect
      .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
      .toEqual(["landed", "held"]);
    await window.waitForTimeout(500);
    expect(await requestsBegun()).toBe(1);
    await expect(group.getByTestId("note-ask-stop")).toHaveCount(0);

    // Save sends the new words at once.
    await field.fill("And where");
    await expect(editor.getByTestId("note-column-edit-save")).toBeEnabled();
    await pointAndClick(window, editor.getByTestId("note-column-edit-save"));
    await expect
      .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
      .toEqual(["landed", "landed"]);
    await expect(requestsIn(panel)).toHaveText(["What does the plan add?", "And where"]);
    await expect(panel.getByTestId("note-column-reply").last()).toContainText(
      "Answered: And where",
    );

    // Cancel, after words were changed, sends the words as they were.
    await stepTo(0);
    await send("Who builds it?");
    await expect(group.getByTestId("note-ask-stop")).toBeVisible();
    await send("And the cost");
    await pointAndClick(
      window,
      panel.getByTestId("note-column-held").getByTestId("note-column-edit"),
    );
    await field.fill("And the cost in 2027");
    await stepTo(1);
    await expect
      .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
      .toEqual(["landed", "landed", "landed", "held"]);
    await pointAndClick(window, editor.getByTestId("note-column-edit-cancel"));
    await expect
      .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
      .toEqual(["landed", "landed", "landed", "landed"]);
    await expect(requestsIn(panel).last()).toHaveText("And the cost");
    await expect(panel.getByTestId("note-column-reply").last()).toContainText(
      "Answered: And the cost",
    );
  } finally {
    await app.close();
  }
});

test("a held message whose run fails is Not sent, with Send, Edit, Copy and Discard; Copy takes its words, Edit gives them back to the input, Send asks it in its place, in English and Chinese", async () => {
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const panel = group.getByTestId("note-ask-panel");
    const send = async (words: string) => {
      await pointAndClick(window, input);
      await window.keyboard.type(words);
      await window.keyboard.press("Enter");
    };
    const later = "And add a title";
    await stepTo(0);
    await nextRun("limit-gated");
    await send("Make it shorter");
    await expect(group.getByTestId("note-ask-stop")).toBeVisible();
    await send(later);
    const unsent = panel.getByTestId("note-column-turn").last();
    await expect(unsent.getByTestId("note-column-held")).toBeVisible();
    await stepTo(1);
    await expect
      .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
      .toEqual(["failed", "unsent"]);

    const notSent = unsent.getByTestId("note-column-not-sent");
    await expect(notSent.locator(".note-column-sent-word")).toHaveText("Not sent");
    const labels = () =>
      Promise.all(
        ["send", "edit", "copy-request", "discard"].map((id) =>
          notSent.getByTestId(`note-column-${id}`).getAttribute("aria-label"),
        ),
      );
    expect(await labels()).toEqual(["Send", "Edit", "Copy", "Discard"]);
    await capture(window, "conversation-not-sent-en");
    await setLanguage(window, "zh-CN");
    await expect(notSent.locator(".note-column-sent-word")).toHaveText("未发送");
    await expect.poll(labels).toEqual(["发送", "编辑", "拷贝", "舍弃"]);
    await setLanguage(window, "en");

    // Copy takes its words; Edit gives them back to the input.
    await pointAndClick(window, notSent.getByTestId("note-column-copy-request"));
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(later);
    await pointAndClick(window, notSent.getByTestId("note-column-edit"));
    await expect(input).toHaveValue(later);
    await expect(input).toBeFocused();
    await input.fill("");

    // Send asks it as a new request, in its place.
    await nextRun("plan");
    await pointAndClick(window, notSent.getByTestId("note-column-send"));
    await expect
      .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
      .toEqual(["failed", "landed"]);
    await expect(requestsIn(panel)).toHaveText(["Make it shorter", later]);
    await expect(panel.getByTestId("note-column-reply").last()).toContainText(
      "A second ramp at Kestrel Bay",
    );
    await expect(panel.getByTestId("note-column-not-sent")).toHaveCount(0);

    // Discard removes one never sent, drops it at once in a second window showing the same
    // conversation, and offers Undo on the existing Undo line to bring it back in both (#3815).
    await stepTo(0);
    await nextRun("limit-gated");
    await send("Once more");
    await expect(group.getByTestId("note-ask-stop")).toBeVisible();
    await send("Never mind");
    await expect(panel.getByTestId("note-column-held")).toBeVisible();
    await stepTo(1);
    await expect
      .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
      .toEqual(["failed", "landed", "failed", "unsent"]);

    const second = await secondWindow(app);
    try {
      await setWindowSize(app, second, 1440, 900);
      await open(second, mindId);
      const secondGroup = second.locator('[data-testid="tab-group"][data-focused]');
      await toggleConversationFromPageMenu(second, secondGroup);
      const secondPanel = secondGroup.getByTestId("note-ask-panel");
      await expect(secondPanel).toBeVisible();
      await expect(requestsIn(secondPanel)).toHaveText([
        "Make it shorter",
        later,
        "Once more",
        "Never mind",
      ]);

      await pointAndClick(window, panel.getByTestId("note-column-discard"));
      await expect(requestsIn(panel)).toHaveText(["Make it shorter", later, "Once more"]);
      // Window 2 drops the discarded message at once, without any other change.
      await expect(requestsIn(secondPanel)).toHaveText(["Make it shorter", later, "Once more"]);
      expect(await outcomesOf(window, mindId)).toEqual(["failed", "landed", "failed"]);

      // Existing Undo line offers Undo in English and Simplified Chinese.
      const undoLine = window.getByTestId("undo-line");
      await expect(undoLine.getByTestId("undo-message")).toHaveText("Discarded the message.");
      await expect(undoLine.getByTestId("undo-action")).toBeVisible();
      await setLanguage(window, "zh-CN");
      await expect(undoLine.getByTestId("undo-message")).toHaveText("已舍弃这条消息。");
      await setLanguage(window, "en");

      // Undo brings it back in place as Not sent in both windows.
      await pointAndClick(window, undoLine.getByTestId("undo-action"));
      await expect(requestsIn(panel)).toHaveText([
        "Make it shorter",
        later,
        "Once more",
        "Never mind",
      ]);
      await expect(panel.getByTestId("note-column-not-sent")).toBeVisible();
      await expect(requestsIn(secondPanel)).toHaveText([
        "Make it shorter",
        later,
        "Once more",
        "Never mind",
      ]);
      expect(await outcomesOf(window, mindId)).toEqual(["failed", "landed", "failed", "unsent"]);

      // Both windows clicking Discard on the same Not sent turn: core returns true to the winner
      // and false to the loser, so only the winner shows "Discarded the message." and the loser
      // pushes no phantom Undo (#4292 item 8).
      const [convId, unsentTurnId] = await window.evaluate(async (id) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const [conv] = await bridge.noteConversations();
        const turns = await bridge.noteTurnsForMind(id);
        const unsent = turns.find((each) => each.outcome === "unsent");
        return [conv?.id ?? "", unsent?.id ?? ""] as const;
      }, mindId);
      expect(convId).not.toBe("");
      expect(unsentTurnId).not.toBe("");
      await expect(panel.getByTestId("note-column-discard")).toBeVisible();
      await expect(secondPanel.getByTestId("note-column-discard")).toBeVisible();
      await Promise.all([
        panel.getByTestId("note-column-discard").evaluate((button) => {
          (button as HTMLButtonElement).click();
        }),
        secondPanel.getByTestId("note-column-discard").evaluate((button) => {
          (button as HTMLButtonElement).click();
        }),
      ]);
      await expect(requestsIn(panel)).toHaveText(["Make it shorter", later, "Once more"]);
      await expect(requestsIn(secondPanel)).toHaveText(["Make it shorter", later, "Once more"]);
      const discardMessageCount = async () => {
        let count = 0;
        for (const page of [window, second]) {
          const msg = page.getByTestId("undo-line").getByTestId("undo-message");
          if (
            (await msg.count()) > 0 &&
            (await msg.innerText()).trim() === "Discarded the message."
          ) {
            count += 1;
          }
        }
        return count;
      };
      await expect.poll(discardMessageCount).toBe(1);
      // Settled: a repeat bridge discard on the already-discarded turn or an unknown id returns false
      // and never pushes a second "Discarded the message." Undo line.
      const repeatReplies = await window.evaluate(
        async ({ conversationId, turnId }) => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return [
            await bridge.discardInNote(conversationId, turnId),
            await bridge.discardInNote("no-such-conversation", "no-such-turn"),
          ];
        },
        { conversationId: convId, turnId: unsentTurnId },
      );
      expect(repeatReplies).toEqual([false, false]);
      expect(await discardMessageCount()).toBe(1);
    } finally {
      await second.close();
    }
  } finally {
    await app.close();
  }
});

test("New conversation, from the conversation's name: clears to a fresh blank conversation while keeping the earlier one in History, the AI begins anew with none of the turns before it, greyed while a request runs, kept after a restart, in English and Chinese", async () => {
  let { app, window } = await launched();
  let mindId = "";
  const sessions = () =>
    readFile(join(bin, "mode.sessions"), "utf8").then((text) => text.trim().split("\n"));
  try {
    await setWindowSize(app, window, 900, 760);
    mindId = await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const panel = group.getByTestId("note-ask-panel");
    const send = async (words: string, mode: string) => {
      const before = (await outcomesOf(window, mindId)).length;
      await nextRun(mode);
      await pointAndClick(window, input);
      await window.keyboard.type(words);
      await window.keyboard.press("Enter");
      await ended(window, mindId, before);
    };
    await send("What does the harbour plan add?", "plan");
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await expect(panel).toBeVisible();

    // Greyed while a request runs, as Send again is.
    await stepTo(0);
    await nextRun("long");
    const before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, input);
    await window.keyboard.type("Summarise the ferry interviews");
    await window.keyboard.press("Enter");
    await stepTo(3);
    await expect(panel.getByTestId("note-column-live")).toBeVisible({ timeout: 20_000 });
    await openConversationMenu(window, panel);
    await expect(panel.getByTestId("conversation-new")).toBeDisabled();
    await window.keyboard.press("Escape");
    await stepTo(99);
    await ended(window, mindId, before);

    // Pressed: clears the panel to a fresh blank conversation, keyboard in the input; earlier
    // conversation stays in History, and the blank one stays out of History until its first request.
    await fromConversationMenu(window, panel, "conversation-new");
    await expect(panel.getByTestId("conversation-name")).toHaveText("New conversation");
    await expect(panel.getByTestId("note-column-turn")).toHaveCount(0);
    await expect(input).toBeFocused();
    await pointAndClick(window, panel.getByTestId("conversation-history-button"));
    const history = window.getByTestId("note-history-popover");
    await expect(history).toBeVisible();
    await expect(history.getByTestId("note-history-row")).toHaveCount(1);
    await expect(history.getByTestId("note-history-row").first()).toContainText(
      "What does the harbour plan add?",
    );
    await window.keyboard.press("Escape");
    await expect(history).toHaveCount(0);

    // The next request begins a new conversation with the AI: it resumes none of the earlier one.
    await send("And when does it open?", "plan");
    const [first, ...rest] = await sessions();
    expect(first).toMatch(/^new /);
    expect(rest.slice(0, -1).every((each) => each === `resume ${first?.slice(4)}`)).toBe(true);
    expect(rest.at(-1)).toMatch(/^new /);
    expect(rest.at(-1)).not.toBe(first);
    await expect(panel.locator(".note-column-bubble")).toHaveText(["And when does it open?"]);
    await expect(panel.getByTestId("conversation-name")).toHaveText("And when does it open?");
  } finally {
    await app.close();
  }

  // After a restart the newest conversation opens first, and both conversations are in History.
  ({ app, window } = await launched());
  try {
    await setWindowSize(app, window, 900, 760);
    await dismissChatSetup(window);
    await open(window, mindId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    const panel = group.getByTestId("note-ask-panel");
    await expect(panel.locator(".note-column-bubble")).toHaveText(["And when does it open?"]);
    await pointAndClick(window, panel.getByTestId("conversation-history-button"));
    const history = window.getByTestId("note-history-popover");
    await expect(history.getByTestId("note-history-row")).toHaveCount(2);
    await window.keyboard.press("Escape");
    await setLanguage(window, "zh-CN");
    await fromConversationMenu(window, panel, "conversation-new");
    await expect(panel.getByTestId("conversation-name")).toHaveText("新对话");
  } finally {
    await app.close();
  }
});

test("a conversation Claude Code no longer has goes on with its earlier messages, and one line above the reply says when only the later ones went with it, the same after a restart, in English and Chinese (#5092)", async () => {
  const ask = async (window: Page, words: string, count: number) => {
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type(words);
    await window.keyboard.press("Enter");
    await expect
      .poll(async () => (await outcomesOf(window, mindId)).filter((each) => each === "landed"), {
        timeout: 20_000,
      })
      .toHaveLength(count);
  };
  const lastPrompt = async () => {
    const prompts = (await readFile(join(bin, "mode.prompts"), "utf8")).split("\n").filter(Boolean);
    return JSON.parse(prompts.at(-1) ?? '""') as string;
  };
  const SHOW = /^(?:Show conversation|显示对话)$/;
  const openConversation = async (app: ElectronApplication, window: Page) => {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await open(window, mindId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const shows = group.getByTestId("note-ask-handle").getByText(SHOW);
    await pointAndClick(window, shows);
    return group.getByTestId("note-ask-panel").getByTestId("note-column-turn");
  };
  let mindId = "";
  let { app, window } = await launched();
  try {
    await setWindowSize(app, window, 1440, 900);
    mindId = await harbourNote(window);
    await nextRun("explain");
    await ask(window, "We call this project Heron", 1);
  } finally {
    await app.close();
  }
  await nextRun("lost");
  ({ app, window } = await launched());
  try {
    const turns = await openConversation(app, window);
    await ask(window, "What is it called?", 2);
    expect(await lastPrompt()).toContain("<question>\nWe call this project Heron\n</question>");
    await expect(turns).toHaveCount(2);
    await expect(window.getByTestId("note-column-later-only")).toHaveCount(0);
  } finally {
    await app.close();
  }
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  try {
    db.run("UPDATE own_ai_turns SET reply = ? WHERE request = 'What is it called?'", [
      "The early crossing leaves late. ".repeat(600),
    ]);
  } finally {
    db.close();
  }
  ({ app, window } = await launched());
  try {
    const turns = await openConversation(app, window);
    await ask(window, "And who runs it?", 3);
    const line = turns.last().getByTestId("note-column-later-only");
    await expect(line).toHaveText("Claude Code has only the later messages of this conversation.");
    expect(await lastPrompt()).not.toContain("We call this project Heron");
    const [said, reply] = await Promise.all([
      line.boundingBox(),
      turns.last().getByTestId("note-column-reply").boundingBox(),
    ]);
    expect((said?.y ?? 0) + (said?.height ?? 0)).toBeLessThanOrEqual(reply?.y ?? 0);
    await capture(window, "later-messages-only");
  } finally {
    await app.close();
  }
  ({ app, window } = await launched());
  try {
    await setLanguage(window, "zh-CN");
    const turns = await openConversation(app, window);
    await expect(window.getByTestId("note-column-later-only")).toHaveCount(1);
    await expect(turns.last().getByTestId("note-column-later-only")).toHaveText(
      "Claude Code 只有这个对话较近的消息。",
    );
    await capture(window, "later-messages-only-zh");
  } finally {
    await app.close();
  }
});

test("the mode by the input names the User's own setting for the AI, offers Asks first and On its own with a sentence each, starts the next request in the one chosen, switches a running request at its next step, says why the AI refused, and goes back to the User's setting, in English and Chinese", async () => {
  const { app, window } = await launched();
  const modes = () =>
    readFile(join(bin, "mode.modes"), "utf8").then((text) => text.trim().split("\n"));
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const pill = group.getByTestId("note-ask-mode-choice");
    const menu = group.getByTestId("note-ask-modes");
    const send = async (words: string, mode: string, wait = true) => {
      const before = (await outcomesOf(window, mindId)).length;
      await nextRun(mode);
      await pointAndClick(window, input);
      await window.keyboard.type(words);
      await window.keyboard.press("Enter");
      if (wait) await ended(window, mindId, before);
    };
    const choose = async (item: string) => {
      await pointAndClick(window, pill);
      await pointAndClick(window, menu.getByTestId(item));
    };

    // Nothing until a request has named the AI's mode; then the User's own, by the model.
    await expect(pill).toHaveCount(0);
    await send("What does the harbour plan add?", "plan");
    await expect(pill).toHaveText("Asks first");
    await pointAndClick(window, pill);
    await expect(menu.locator("p").first()).toHaveText("Before Claude Code acts");
    await expect(menu.getByRole("menuitemradio")).toHaveText([
      "Asks firstAsks before anything outside your notes and Library.",
      "On its ownActs without asking; a safety check blocks what looks risky.",
    ]);
    await expect(menu.getByTestId("note-ask-mode-default")).toHaveAttribute("aria-checked", "true");
    // Opened by pointer while the input had the keyboard: checked item draws no focus ring even on hover (#3815).
    await expect(menu).toHaveAttribute("data-pointer-open", "");
    const checkedMode = menu.getByTestId("note-ask-mode-default");
    expect(await checkedMode.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");
    await checkedMode.hover();
    expect(await checkedMode.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");
    await window.keyboard.press("Escape");

    // Chosen, the next request starts in it, and the User's setting is offered back.
    await choose("note-ask-mode-auto");
    await expect(pill).toHaveText("On its own");
    await send("When does it open?", "plan");
    expect((await modes()).at(-1)).toBe("turn auto");

    // The User's own setting is a third mode: back to it, the pill names it as itself.
    await writeFile(join(bin, "mode.permission"), "acceptEdits");
    await choose("note-ask-mode-yours");
    await send("And the fares?", "plan");
    expect((await modes()).at(-1)).toBe("turn acceptEdits");
    await expect(pill).toHaveText("Edits on its own");
    await pointAndClick(window, pill);
    await expect(menu.getByTestId("note-ask-mode-yours")).toHaveAttribute("aria-checked", "true");
    await expect(menu.getByTestId("note-ask-mode-yours")).toContainText(
      "Edits on its own · Your setting",
    );
    await window.keyboard.press("Escape");

    // While a request runs: the AI takes the mode chosen at once; one it refuses says why.
    await stepTo(0);
    const before = (await outcomesOf(window, mindId)).length;
    await send("Summarise the ferry interviews", "long", false);
    await stepTo(3);
    await expect(group.getByTestId("note-ask-stop")).toBeVisible();
    await expect(pill).toHaveText("Edits on its own");
    await choose("note-ask-mode-default");
    await expect(pill).toHaveText("Asks first");
    // The pill shows the choice before the stand-in hears it, and the stand-in writes the mode down
    // as it hears it (#1741).
    await expect.poll(async () => (await modes()).at(-1)).toBe("set default");
    await writeFile(join(bin, "mode.noauto"), "1");
    await choose("note-ask-mode-auto");
    await expect.poll(async () => (await modes()).at(-1)).toBe("set auto");
    await expect(pill).toHaveText("Asks first");
    await pointAndClick(window, pill);
    await expect(menu.getByTestId("note-ask-mode-auto")).toContainText(
      "Turned off in your Claude Code settings.",
    );
    await window.keyboard.press("Escape");
    await stepTo(99);
    await ended(window, mindId, before);
    // What the pill shows is what the next request starts in.
    await expect(pill).toHaveText("Asks first");
    await send("And the timetable?", "plan");
    expect((await modes()).at(-1)).toBe("turn default");

    await setLanguage(window, "zh-CN");
    await expect(pill).toHaveText("先询问");
    await pointAndClick(window, pill);
    await expect(menu.locator("p").first()).toHaveText("Claude Code 行动前");
    await expect(menu.getByTestId("note-ask-mode-auto")).toContainText(
      "你的 Claude Code 设置里关闭了此项。",
    );
    await window.keyboard.press("Escape");
  } finally {
    await app.close();
  }
});

test("what a reply made shows under its words, a card each with its kind's icon in a soft tile, its name, its kind and Open, and a press opens it, in English and Chinese", async () => {
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await harbourNote(window);
    // In the Folder the connection may read and propose in, beside the Harbour notes.
    const folderId = await window.evaluate(
      async (id) =>
        (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMinds()).find(
          (mind) => mind.id === id,
        )?.folderId ?? null,
      mindId,
    );
    const timetable = await writeNote(
      window,
      "Ferry timetable",
      [{ text: "The 07:40 crossing leaves at 07:40." }],
      { folderId },
    );
    await writeFile(join(bin, "mode.other"), timetable);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const panel = group.getByTestId("note-ask-panel");
    const before = (await outcomesOf(window, mindId)).length;
    await nextRun("make");
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Write up the delays");
    await window.keyboard.press("Enter");
    await ended(window, mindId, before);
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    const reply = panel.getByTestId("note-column-reply").last();
    const cards = reply.getByTestId("note-column-made");
    await expect(cards).toHaveCount(3);

    // Under the reply's words, each card its kind's icon in a soft tile at its left, then its name
    // with its kind under it, and Open.
    const [words, first] = [
      await reply.getByTestId("note-ask-reply").boundingBox(),
      await cards.first().boundingBox(),
    ];
    expect((first?.y ?? 0) - ((words?.y ?? 0) + (words?.height ?? 0))).toBeGreaterThanOrEqual(0);
    const made = cards.first();
    await expect(made.locator(".note-column-made-title")).toHaveText(
      "Ferry delays: what the interviews say",
    );
    await expect(made.locator(".note-column-made-kind")).toHaveText("Note");
    await expect(made.locator(".note-column-made-open")).toHaveText("Open");
    await expect(cards.nth(1).locator(".note-column-made-title")).toHaveText("Ferry timetable");
    await expect(cards.nth(1).locator(".note-column-made-kind")).toHaveText("1 change waits");
    await expect(cards.nth(2).locator(".note-column-made-title")).toHaveText(
      "Kestrel Bay ferry delays",
    );
    await expect(cards.nth(2).locator(".note-column-made-kind")).toHaveText("Canvas");
    const tile = made.locator(".note-column-made-icon");
    expect(await tile.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(
      "rgba(0, 0, 0, 0)",
    );
    const [tileBox, titleBox] = [
      await tile.boundingBox(),
      await made.locator(".note-column-made-title").boundingBox(),
    ];
    expect((tileBox?.x ?? 99) + (tileBox?.width ?? 0)).toBeLessThanOrEqual(titleBox?.x ?? 0);

    await setLanguage(window, "zh-CN");
    await expect(made.locator(".note-column-made-kind")).toHaveText("笔记");
    await expect(made.locator(".note-column-made-open")).toHaveText("打开");
    await expect(cards.nth(1).locator(".note-column-made-kind")).toHaveText("1 处修改等你确认");
    await expect(cards.nth(2).locator(".note-column-made-kind")).toHaveText("页面");

    // Open on the card goes to what it made.
    const frontTab = window
      .locator('[data-testid="tab-group"][data-focused] [role="tab"][aria-selected="true"]')
      .first();
    await pointAndClick(window, made.getByTestId("note-column-made-open"));
    await expect(frontTab).toContainText("Ferry delays");
    await openFromAllByKey(window, `mind:${mindId}`);
    await showConversation(window, 0, true);
    await pointAndClick(window, cards.nth(2).getByTestId("note-column-made-open"));
    await expect(frontTab).toContainText("Kestrel Bay ferry delays");

    // A reply with no words says what it did, each Note named there opening it.
    await openFromAllByKey(window, `mind:${mindId}`);
    await showConversation(window, 0, false);
    const facts = group.getByTestId("note-ask-facts");
    await nextRun("make-quiet");
    for (const [index, name] of [
      [0, "Timetable 0"],
      [1, "Ferry delays: what the interviews say"],
    ] as const) {
      const table = await writeNote(
        window,
        `Timetable ${index}`,
        [{ text: "The 07:40 crossing leaves at 07:40." }],
        { folderId },
      );
      await writeFile(join(bin, "mode.other"), table);
      const asked = (await outcomesOf(window, mindId)).length;
      await pointAndClick(window, group.getByTestId("note-ask-input"));
      await window.keyboard.type("再写一次晚点");
      await window.keyboard.press("Enter");
      await ended(window, mindId, asked);
      await expect(facts).toContainText("写了“Ferry delays: what the interviews say”。");
      await expect(facts).toContainText(`“Timetable ${index}”中有`);
      await capture(window, `facts-named-zh-${index}`);
      await pointAndClick(window, facts.getByTestId("note-ask-open-note").nth(index));
      await expect(frontTab).toContainText(name);
      await openFromAllByKey(window, `mind:${mindId}`);
    }
  } finally {
    await app.close();
  }
});

test("scrolled, the conversation open upward fades out under its controls, never cut by the box's edge", async () => {
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await stepTo(99);
    await nextRun("long");
    const before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Summarise the ferry interviews");
    await window.keyboard.press("Enter");
    await ended(window, mindId, before);

    await showConversation(window, 0, true);
    const reply = window.getByTestId("note-ask-reply").last();
    await expect(reply).toBeVisible();
    await expect(reply.locator(".citation-marker")).toHaveCount(0);

    // At 900 the conversation opens upward, at its end: scrolled, its top fades out.
    await setWindowSize(app, window, 900, 760);
    const panel = window.getByTestId("note-ask-panel");
    await expect(panel).toBeVisible();
    const body = panel.getByTestId("note-conversation-body");
    const masked = () => body.evaluate((element) => getComputedStyle(element).maskImage);
    await expect.poll(() => body.evaluate((element) => element.scrollTop > 0)).toBe(true);
    await expect.poll(masked).not.toBe("none");
    await capture(window, "upward-scrolled-900-en");
    await body.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect.poll(masked).toBe("none");
  } finally {
    await app.close();
  }
});

/** Where `part` stands in the conversation it is in: its top and height against the view's. */
const placeIn = (part: Locator) =>
  part.evaluate(
    (element) =>
      new Promise<{ top: number; height: number; view: number; fromEnd: number }>((done) =>
        // Two frames: what keeps the conversation at its end acts after the layout a change brings.
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const body = element.closest('[data-testid="note-conversation-body"]');
            const box = body?.getBoundingClientRect();
            const at = element.getBoundingClientRect();
            done({
              top: at.top - (box?.top ?? 0),
              height: at.height,
              view: body?.clientHeight ?? 0,
              fromEnd: body ? body.scrollHeight - body.scrollTop - body.clientHeight : 0,
            });
          }),
        ),
      ),
  );

test("pressed in the column's place, the line above the input opens the conversation at its reply's start, a reply taller than the column too, and keeps it there as it grows; a later request's card keeps its answers put as the turn above settles, and the column follows its end again", async () => {
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 1440, 560);
    const mindId = await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await stepTo(99);
    await nextRun("long");
    let before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Summarise the ferry interviews");
    await window.keyboard.press("Enter");
    await ended(window, mindId, before);
    // The conversation's place is the column; closed, the line stands above the input.
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await fromConversationMenu(window, group, "conversation-move-left");
    const column = window.getByTestId("note-column");
    await fromConversationMenu(window, column, "note-column-close");
    await expect(column).toHaveCount(0);
    await pointAndClick(window, group.getByTestId("note-ask-pill-open"));
    const reply = column.getByTestId("note-column-turn").last().getByTestId("note-column-reply");
    await expect(reply).toContainText("The five interviews agree");
    // The keyboard is in the input, where the next request is typed.
    await expect(column.getByTestId("note-ask-input")).toBeFocused();
    const opened = await placeIn(reply);
    expect(opened.height).toBeGreaterThan(opened.view);
    expect({
      ...opened,
      startInView: opened.top >= 0 && opened.top < opened.view,
      atEnd: opened.fromEnd <= 2,
    }).toMatchObject({ startInView: true, atEnd: false });
    // As the reply still grows at its foot, its start stays where it is.
    for (const grown of ["48px", "0px"]) {
      await column
        .getByTestId("note-column-turn")
        .last()
        .evaluate((turn, padding) => {
          (turn as HTMLElement).style.paddingBottom = padding;
        }, grown);
      expect([grown, (await placeIn(reply)).top]).toEqual([grown, opened.top]);
    }

    // A later request's card: its answers stay put as the turn above grows and shrinks a moment
    // after it shows.
    await nextRun("ask-command");
    before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, column.getByTestId("note-ask-input"));
    await window.keyboard.type("Count the late crossings");
    await window.keyboard.press("Enter");
    const card = column.getByTestId("own-ask-card");
    await expect(card).toBeVisible({ timeout: 20_000 });
    const answer = card.getByTestId("own-ask-deny");
    const shown = await placeIn(answer);
    expect(shown.top + shown.height).toBeLessThanOrEqual(shown.view);
    for (const settled of ["48px", "0px"]) {
      await column
        .getByTestId("note-column-turn")
        .nth(-2)
        .evaluate((turn, padding) => {
          (turn as HTMLElement).style.paddingBottom = padding;
        }, settled);
      expect([settled, (await placeIn(answer)).top]).toEqual([settled, shown.top]);
    }
    // And the column follows its end again: the newest turn grows at its foot, the end in view.
    await column
      .getByTestId("note-column-turn")
      .last()
      .evaluate((turn) => {
        (turn as HTMLElement).style.paddingBottom = "48px";
      });
    expect((await placeIn(answer)).fromEnd).toBeLessThanOrEqual(2);
    await pointAndClick(window, answer);
    await ended(window, mindId, before);
  } finally {
    await app.close();
  }
});

test("the conversation moved to the column opens there again after a restart", async () => {
  let { app, window } = await launched();
  let mindId = "";
  try {
    await setWindowSize(app, window, 1440, 900);
    mindId = await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await nextRun("plan");
    const before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("What does the harbour plan add?");
    await window.keyboard.press("Enter");
    await ended(window, mindId, before);
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await fromConversationMenu(window, group, "conversation-move-left");
    await expect(window.getByTestId("note-column")).toBeVisible();
  } finally {
    await app.close();
  }
  ({ app, window } = await launched());
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await open(window, mindId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await toggleConversationFromPageMenu(window, group);
    await expect(window.getByTestId("note-column")).toBeVisible();
    await expect(group.getByTestId("note-ask-panel")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

/** The window's groups hold these items, one each, left to right, the first in focus (#3759). */
async function arrange(window: Page, items: TabItem[]) {
  await window.evaluate(async (wanted) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    let layout = await bridge.getLayout("main");
    for (const group of layout.groups.slice(1)) {
      await bridge.changeLayout("main", { type: "closeGroup", groupId: group.id });
    }
    const [head, ...rest] = wanted;
    if (head)
      await bridge.changeLayout("main", { type: "open", item: head, where: { in: "place" } });
    layout = await bridge.getLayout("main");
    const shown = layout.groups[0]?.activeTabId;
    if (shown) await bridge.changeLayout("main", { type: "closeOthers", tabId: shown });
    // Opened at the side, a Document goes left (#4097): each opens in the last group and is
    // split to its right instead, so the groups stand in the order wanted.
    for (const item of rest) {
      const last = (await bridge.getLayout("main")).groups.at(-1);
      if (!last) continue;
      await bridge.changeLayout("main", {
        type: "open",
        item,
        where: { in: "group", groupId: last.id },
      });
      const tabId = (await bridge.getLayout("main")).groups.at(-1)?.activeTabId;
      if (tabId)
        await bridge.changeLayout("main", { type: "split", tabId, side: "right", copy: false });
    }
    layout = await bridge.getLayout("main");
    const first = layout.groups[0];
    if (first) await bridge.changeLayout("main", { type: "focus", groupId: first.id });
  }, items);
  await expect(window.getByTestId("tab-group")).toHaveCount(items.length);
  await expect(window.getByTestId("tab-group").first()).toHaveAttribute("data-focused", "true");
}

/** A press in group `index`, as a person moves there: in a Note's text, or in a Document's page. */
async function pressIn(window: Page, index: number) {
  const group = window.getByTestId("tab-group").nth(index);
  const editor = group.getByTestId("mind-editor");
  const target = (await editor.count()) > 0 ? editor : group.locator("[data-group-body]");
  const box = await target.boundingBox();
  if (!box) throw new Error(`Group ${index + 1} isn't on screen.`);
  await window.mouse.move(box.x + 40, box.y + 60);
  await window.mouse.down();
  await window.mouse.up();
  await expect(group).toHaveAttribute("data-focused", "true");
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("It isn't on screen.");
  return box;
}

/**
 * The conversation is the window's one column, the tab area's full height, left of every tab group,
 * showing the request `asked`.
 */
async function expectColumnBeside(window: Page, asked: string) {
  const place = window.getByTestId("note-column-place");
  const column = place.getByTestId("note-column");
  await expect(column).toBeVisible();
  await expect(window.getByTestId("note-column")).toHaveCount(1);
  await motionSettled(window);
  await expect(column.getByTestId("note-column-turn").first()).toContainText(asked);
  const [card, box] = [await boxOf(window.getByTestId("card")), await boxOf(column)];
  expect(Math.abs(box.y - card.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(box.y + box.height - (card.y + card.height))).toBeLessThanOrEqual(1);
  const groups = await window
    .getByTestId("tab-group")
    .evaluateAll((sections) => sections.map((each) => each.getBoundingClientRect().toJSON()));
  expect(Math.abs(box.x - card.x)).toBeLessThanOrEqual(1);
  for (const group of groups) expect(group.left).toBeGreaterThanOrEqual(box.x + box.width - 1);
}

/**
 * The width of the Note in group `index` as the conversation's column lands beside it, read in the
 * same frame, before it is painted: a Note never shows a frame narrower than it reads (#1741).
 */
async function widthAsColumnLands(window: Page, index: number): Promise<() => Promise<number>> {
  await window.evaluate((at) => {
    const probe = globalThis as unknown as { columnLanded?: number };
    delete probe.columnLanded;
    const slot = document.querySelector('[data-testid="note-column-place"]');
    if (!slot) return;
    const observer = new MutationObserver(() => {
      if (slot.childElementCount === 0) return;
      observer.disconnect();
      const measure = document
        .querySelectorAll('[data-testid="tab-group"]')
        [at]?.querySelector('[data-testid="mind-pane"] .mind-measure');
      probe.columnLanded = measure?.getBoundingClientRect().width ?? 0;
    });
    observer.observe(slot, { childList: true });
  }, index);
  return () =>
    window.evaluate(() => (globalThis as unknown as { columnLanded?: number }).columnLanded ?? 0);
}

/** The Note in group `index` keeps about 490px of text beside the column. */
async function expectReadable(window: Page, index: number) {
  const measure = window
    .getByTestId("tab-group")
    .nth(index)
    .locator('[data-testid="mind-pane"] .mind-measure');
  expect((await boxOf(measure)).width).toBeGreaterThanOrEqual(489);
}

const HARBOUR_ASKED = "What does the harbour plan add?";
const TIMETABLE_ASKED = "When does the 07:40 leave?";

/** Harbour notes and Timetable notes, each with a request answered, and the first interview's id. */
async function twoNotes(window: Page) {
  const folderId = await connected(window);
  const harbour = await writeNote(window, "Harbour notes", [{ text: P1 }, { text: P2 }], {
    folderId,
  });
  const timetable = await writeNote(window, "Timetable notes", [{ text: P3 }], { folderId });
  const documentId = await window.evaluate(async (name) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.listDocuments()).find((each) => each.name.startsWith(name))?.id ?? "";
  }, INTERVIEWS[0]?.[0] ?? "");
  for (const [mindId, asked, mode] of [
    [harbour, HARBOUR_ASKED, "plan"],
    [timetable, TIMETABLE_ASKED, "timetable"],
  ] as const) {
    await arrange(window, [{ kind: "mind", mindId }]);
    const group = window.getByTestId("tab-group").first();
    await nextRun(mode);
    const before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type(asked);
    await window.keyboard.press("Enter");
    await ended(window, mindId, before);
  }
  return { harbour, timetable, documentId };
}

/** Opens or closes the conversation of the Note in group `index` via its ⋯ menu. */
async function showConversation(window: Page, index: number, open: boolean) {
  const group = window.getByTestId("tab-group").nth(index);
  const shown =
    (await window.getByTestId("note-column").or(group.getByTestId("note-ask-panel")).count()) > 0;
  if (shown !== open) {
    await toggleConversationFromPageMenu(window, group);
  }
  await expect(
    window.getByTestId("note-column").or(group.getByTestId("note-ask-panel")),
  ).toHaveCount(open ? 1 : 0);
}

/**
 * Where the column doesn't fit, the conversation is open upward in the box at the foot of the Note
 * in group `index`, as wide as its text, its turns under 40% of the window's height, showing
 * `asked`, with no column and no move to one.
 */
async function expectUpward(window: Page, index: number, asked: string) {
  const group = window.getByTestId("tab-group").nth(index);
  const panel = group.getByTestId("note-ask-panel");
  await expect(panel).toBeVisible();
  await expect(window.getByTestId("note-column")).toHaveCount(0);
  const menu = await openConversationMenu(window, group);
  await expect(menu.getByTestId("conversation-new")).toBeVisible();
  await expect(menu.getByTestId("conversation-move-left")).toHaveCount(0);
  await window.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(panel.getByTestId("note-column-turn").first()).toContainText(asked);
  // The groups take their new widths as the column leaves: the box and the text settle together.
  await motionSettled(window);
  await expect
    .poll(async () => {
      const [box, text] = [
        await boxOf(group.getByTestId("note-ask-box")),
        await boxOf(group.locator('[data-testid="mind-pane"] .mind-measure')),
      ];
      return Math.max(
        Math.abs(box.x - text.x),
        Math.abs(box.x + box.width - (text.x + text.width)),
      );
    })
    .toBeLessThanOrEqual(1);
  const height = await window.evaluate(() => globalThis.innerHeight);
  expect((await boxOf(panel.getByTestId("note-conversation-body"))).height).toBeLessThanOrEqual(
    height * 0.4 + 1,
  );
}

/** The items of the conversation's name menu in `scope`, read with it open; it is closed again. */
async function conversationMenu(window: Page, scope: Locator): Promise<string[]> {
  const menu = await openConversationMenu(window, scope);
  const items = await menu.getByRole("menuitem").allInnerTexts();
  await window.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  return items;
}

/**
 * The conversation open upward in `group`'s box has a top row of its own: its name, which holds
 * its menu, at the words' start, inside the box's rounded corner. The turns start
 * 8px under that row, never behind it, and end 12px above the input; the newest one sent here
 * starts under the row at their end (#3765).
 */
async function expectPanelEdges(group: Locator) {
  const edges = await group.evaluate((element) => {
    const panel = element.querySelector('[data-testid="note-ask-panel"]');
    const head = panel?.querySelector('[data-testid="note-ask-panel-head"]');
    const body = panel?.querySelector<HTMLElement>('[data-testid="note-conversation-body"]');
    const box = element.querySelector('[data-testid="note-ask-box"]');
    const row = element.querySelector('[data-testid="note-ask-row"]');
    const button = head?.querySelector('[data-testid="conversation-name"]');
    const name = button?.querySelector("span")?.getBoundingClientRect();
    if (!panel || !head || !body || !box || !row || !button || !name) return null;
    const top = head.getBoundingClientRect();
    body.scrollTop = 0;
    const first = panel
      .querySelector('[data-testid="note-column-turn-note"], .note-column-bubble')
      ?.getBoundingClientRect();
    const above = first ? first.top - top.bottom : null;
    body.scrollTop = body.scrollHeight;
    const turn = Array.from(body.querySelectorAll('[data-testid="note-column-turn"]')).at(-1);
    // What the last reply shows last: its copy-and-model line, or its one action; the newest turn
    // sent here, given the turns' height, ends at their end.
    const last = turn?.hasAttribute("data-newest")
      ? turn.getBoundingClientRect()
      : Array.from(turn?.children ?? [])
          .map((child) => child.getBoundingClientRect())
          .filter((rect) => rect.height > 0)
          .at(-1);
    // Taller than the turns' height, it shows its end instead.
    const room = Number.parseFloat(body.style.getPropertyValue("--newest-room"));
    const newest =
      turn?.hasAttribute("data-newest") && turn.getBoundingClientRect().height <= room + 1
        ? turn.getBoundingClientRect().top - top.bottom
        : 8;
    // Its left corner rounds as its right one does.
    const frame = box.getBoundingClientRect();
    const radius = Number.parseFloat(getComputedStyle(box).borderTopLeftRadius);
    const pressable = button.getBoundingClientRect();
    const [dx, dy] = [pressable.left - frame.left, pressable.top - frame.top];
    const rowBox = row.getBoundingClientRect();
    if (!first || !last || above === null) return null;
    return {
      above,
      newest,
      under: body.getBoundingClientRect().bottom - last.bottom,
      apart: top.bottom <= body.getBoundingClientRect().top + 0.5,
      start: Math.abs(name.left - (rowBox.left + 18)),
      inside: dx >= radius || dy >= radius || Math.hypot(radius - dx, radius - dy) <= radius - 1,
    };
  });
  expect(edges).not.toBeNull();
  expect(Math.abs((edges?.above ?? 0) - 8)).toBeLessThanOrEqual(1);
  expect(Math.abs((edges?.newest ?? 0) - 8)).toBeLessThanOrEqual(1);
  expect(Math.abs((edges?.under ?? 0) - 12)).toBeLessThanOrEqual(1);
  expect(edges?.apart).toBe(true);
  expect(edges?.start).toBeLessThanOrEqual(1);
  expect(edges?.inside).toBe(true);
}

/** The Document in group `index` shows its whole toolbar, with nothing scrolled out of sight. */
async function expectWholeToolbar(window: Page, index: number) {
  const toolbar = window.getByTestId("tab-group").nth(index).getByTestId("viewer-header");
  await expect(toolbar).toBeVisible();
  expect(await toolbar.evaluate((header) => header.scrollWidth - header.clientWidth)).toBe(0);
  await expect(toolbar.getByTestId("document-file-menu")).toBeInViewport({ ratio: 1 });
}

test("the conversation is one column left of every group, and follows the Note in focus: alone, beside a Document either way, two Notes and three groups", async () => {
  const { app, window } = await launched();
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    // Wide enough for a Note and a Document beside the column where a scrollbar takes room too.
    await setWindowSize(app, window, 1680, 900);
    const { harbour, timetable, documentId } = await twoNotes(window);
    const note = (mindId: string): TabItem => ({ kind: "mind", mindId });
    const document: TabItem = { kind: "document", documentId };

    // A Note alone: Show conversation opens it upward; moved to the left, it is the column.
    await arrange(window, [note(harbour)]);
    await showConversation(window, 0, true);
    await fromConversationMenu(window, window.locator("body"), "conversation-move-left");
    await expectColumnBeside(window, HARBOUR_ASKED);

    // A Note at the left and a Document at the right: the two stay side by side, the column left of
    // both, and a press in the Document leaves it on the Note. The Note keeps about 490px of text,
    // and the Document enough for its whole toolbar.
    await arrange(window, [note(harbour), document]);
    await expectColumnBeside(window, HARBOUR_ASKED);
    await pressIn(window, 1);
    await expectColumnBeside(window, HARBOUR_ASKED);
    const [left, right] = [
      await boxOf(window.getByTestId("tab-group").nth(0)),
      await boxOf(window.getByTestId("tab-group").nth(1)),
    ];
    expect(right.x - (left.x + left.width)).toBeLessThanOrEqual(1);
    expect(right.width).toBeGreaterThanOrEqual(399);
    await expectReadable(window, 0);
    await expectWholeToolbar(window, 1);

    // Dragged narrow, the Document still keeps 400px beside the column. The widths the layout keeps
    // don't change for it, and the groups take them again as the column leaves.
    const kept = () =>
      window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await bridge.getLayout("main")).groups.map((group) => group.width);
      });
    // Not under what the last group takes on Windows once the column has gone.
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.changeLayout("main", { type: "resize", widths: [0.72, 0.28] });
    });
    await expect.poll(async () => (await kept())[1] ?? 1).toBeLessThan(0.3);
    const stored = await kept();
    const drawnOf = async () => {
      const [note, doc] = [
        await boxOf(window.getByTestId("tab-group").nth(0)),
        await boxOf(window.getByTestId("tab-group").nth(1)),
      ];
      return { doc: doc.width, share: note.width / (note.width + doc.width) };
    };
    await expect.poll(async () => (await drawnOf()).doc).toBeGreaterThanOrEqual(399);
    await expectReadable(window, 0);
    await expectWholeToolbar(window, 1);
    expect(await kept()).toEqual(stored);
    await fromConversationMenu(window, window.locator("body"), "note-column-close");
    await expect(window.getByTestId("note-column")).toHaveCount(0);
    expect(await kept()).toEqual(stored);
    const share = (stored[0] ?? 0) / ((stored[0] ?? 0) + (stored[1] ?? 0));
    await expect.poll(async () => Math.abs((await drawnOf()).share - share)).toBeLessThan(0.01);
    await showConversation(window, 0, true);
    await expectColumnBeside(window, HARBOUR_ASKED);

    // The reverse: the Document at the left, the Note at the right.
    await arrange(window, [document, note(harbour)]);
    await pressIn(window, 1);
    await expectColumnBeside(window, HARBOUR_ASKED);
    await expectReadable(window, 1);
    await expectWholeToolbar(window, 0);
    await pressIn(window, 0);
    await expectColumnBeside(window, HARBOUR_ASKED);

    // Two Notes: the same conversation stays open in the column as focus moves between them, and
    // the input's chip names whichever Note is in focus (#3731).
    await arrange(window, [note(harbour), note(timetable)]);
    await expectColumnBeside(window, HARBOUR_ASKED);
    await expect(window.getByTestId("note-ask-note-chip")).toHaveText("Harbour notes");
    await pressIn(window, 1);
    await expectColumnBeside(window, HARBOUR_ASKED);
    await expect(window.getByTestId("note-ask-note-chip")).toHaveText("Timetable notes");
    await pressIn(window, 0);
    await expectColumnBeside(window, HARBOUR_ASKED);
    await expect(window.getByTestId("note-ask-note-chip")).toHaveText("Harbour notes");
    await fromConversationMenu(window, window.locator("body"), "note-column-close");
    await expect(window.getByTestId("note-column")).toHaveCount(0);
    // Closed, the box at each Note's foot says how to see it again, in words.
    await expect(
      window.getByTestId("tab-group").nth(0).getByTestId("note-ask-handle-toggle"),
    ).toHaveAttribute("aria-label", "Show conversation");
    await showConversation(window, 1, true);
    await expectColumnBeside(window, HARBOUR_ASKED);
    await pressIn(window, 0);
    await expectColumnBeside(window, HARBOUR_ASKED);

    // Three groups leave neither the Note nor the others their room beside a column: the
    // conversation opens upward in the Note's box instead.
    await arrange(window, [note(harbour), document, note(timetable)]);
    await expectUpward(window, 0, HARBOUR_ASKED);
  } finally {
    await app.close();
  }
});

test("where the column doesn't fit beside the groups, measured on the tab area, the conversation opens upward from the Note's box instead", async () => {
  const { app, window } = await launched();
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const { harbour, documentId } = await twoNotes(window);
    const note = (mindId: string): TabItem => ({ kind: "mind", mindId });
    const document: TabItem = { kind: "document", documentId };
    await arrange(window, [note(harbour)]);
    await showConversation(window, 0, true);
    await fromConversationMenu(window, window.locator("body"), "conversation-move-left");
    await expectColumnBeside(window, HARBOUR_ASKED);

    // At 1440 a Document beside the Note folds the sidebar away (#4097), and the two keep
    // their room beside the column. With the sidebar shown again they can't: upward; hidden, they
    // can. A press outside folds it, as it folds one opened upward.
    await arrange(window, [note(harbour), document]);
    await expect(window.getByTestId("sidebar-toggle")).toHaveAttribute("aria-expanded", "false");
    await expectColumnBeside(window, HARBOUR_ASKED);
    await expectReadable(window, 0);
    await expectWholeToolbar(window, 1);
    await setSidebarShown(window, true);
    await expectUpward(window, 0, HARBOUR_ASKED);
    await setSidebarShown(window, false);
    const landed = await widthAsColumnLands(window, 0);
    await showConversation(window, 0, true);
    await expectColumnBeside(window, HARBOUR_ASKED);
    expect(await landed()).toBeGreaterThanOrEqual(489);
    await expectReadable(window, 0);
    await expectWholeToolbar(window, 1);
    await setSidebarShown(window, true);

    // At 1280, beside the Note alone, upward beside a Document.
    await setWindowSize(app, window, 1280, 800);
    await expectUpward(window, 0, HARBOUR_ASKED);
    await arrange(window, [note(harbour)]);
    await expectColumnBeside(window, HARBOUR_ASKED);
    await expectReadable(window, 0);

    // Measured on the tab area, not on the window: at 1040 a hidden sidebar leaves the room.
    await setWindowSize(app, window, 1040, 760);
    await expectUpward(window, 0, HARBOUR_ASKED);
    await setSidebarShown(window, false);
    await showConversation(window, 0, true);
    await expectColumnBeside(window, HARBOUR_ASKED);
    // The sidebar's button is in the conversation's top row then, at the window's left.
    await expect(
      window.getByTestId("note-column-place").getByTestId("sidebar-toggle"),
    ).toBeVisible();
    await expect(window.getByTestId("tab-strip").getByTestId("sidebar-toggle")).toHaveCount(0);
    await setSidebarShown(window, true);

    // At the smallest window, upward.
    await setWindowSize(app, window, 900, 760);
    await expectUpward(window, 0, HARBOUR_ASKED);
  } finally {
    await app.close();
  }
});

/** Scrolled to its end, the last line of the Note in `group` stands above the box at its foot. */
async function expectLastLineClear(group: Locator) {
  await expect
    .poll(() =>
      group.evaluate((element) => {
        const scroller = element.querySelector<HTMLElement>('[data-testid="mind-scroller"]');
        const last = Array.from(element.querySelectorAll('[data-testid="mind-editor"] p')).at(-1);
        const box = element.querySelector('[data-testid="note-ask-box"]');
        if (!scroller || !last || !box) return null;
        scroller.scrollTop = scroller.scrollHeight;
        return box.getBoundingClientRect().top - last.getBoundingClientRect().bottom;
      }),
    )
    .toBeGreaterThanOrEqual(0);
}

test("scrolled to its end, a Note's last line stands above its conversation open upward, and above the folded box, at 1440 beside a Document and at 900", async () => {
  const { app, window } = await launched();
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const folderId = await connected(window);
    const lines = Array.from({ length: 30 }, (_, n) => ({ text: [P1, P2, P3][n % 3] ?? P1 }));
    const mindId = await writeNote(window, "Harbour notes", lines, { folderId });
    const documentId = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.listDocuments())[0]?.id ?? "";
    });
    await arrange(window, [
      { kind: "mind", mindId },
      { kind: "document", documentId },
    ]);
    const group = window.getByTestId("tab-group").first();
    // Three requests: the conversation reaches its 40%, more than the room the Note's end keeps.
    for (const asked of [HARBOUR_ASKED, "When does it open?", "Who pays for it?"]) {
      await nextRun("plan");
      const before = (await outcomesOf(window, mindId)).length;
      await pointAndClick(window, group.getByTestId("note-ask-input"));
      await window.keyboard.type(asked);
      await window.keyboard.press("Enter");
      await ended(window, mindId, before);
    }

    for (const [width, height] of [
      [1440, 900],
      [900, 760],
    ] as const) {
      await setWindowSize(app, window, width, height);
      const note = window.getByTestId("tab-group").first();
      // Beside a Document the sidebar folds away (#4097); shown, it leaves the column no room.
      if (width === 1440) await setSidebarShown(window, true);
      await showConversation(window, 0, true);
      await expectUpward(window, 0, HARBOUR_ASKED);
      expect((await boxOf(note.getByTestId("note-ask-panel"))).height).toBeGreaterThan(
        height * 0.4 - 2,
      );
      await expectLastLineClear(note);
      await showConversation(window, 0, false);
      await expect(note.getByTestId("note-ask-panel")).toHaveCount(0);
      await expectLastLineClear(note);
    }
  } finally {
    await app.close();
  }
});

test("at 900 px a waiting change's bar stands whole above the Note's input, with the conversation open upward over the Note's foot or folded, docks again each time the box grows or shrinks under it, and its Accept takes the press", async () => {
  const { app, window } = await launched();
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 900, 760);
    const folderId = await connected(window);
    const lines = Array.from({ length: 30 }, (_, n) => ({ text: [P1, P2, P3][n % 3] ?? P1 }));
    const mindId = await writeNote(window, "Harbour notes", lines, { folderId });
    await open(window, mindId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await nextRun("plan");
    const before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type(HARBOUR_ASKED);
    await window.keyboard.press("Enter");
    await ended(window, mindId, before);

    // A waiting change to the Note's last line (such as a cross-Note proposal) stands with its bar.
    const state = await window.evaluate(
      async (id) =>
        Array.from(
          (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.openMind(id))
            .state,
        ),
      mindId,
    );
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Uint8Array.from(state));
    const beforeUpdate = Y.encodeStateVector(doc);
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const lastBlock = blocks.get(blocks.length - 1);
    if (lastBlock instanceof Y.XmlElement) {
      const text = lastBlock.get(0);
      if (text instanceof Y.XmlText) {
        const request = "req-waiting-bar";
        doc.transact(() => {
          text.insert(text.length, " A covered waiting room comes with it.", {
            [PROPOSAL_INSERT_MARK]: { id: "prop-waiting-bar", request, target: targetHash("") },
          });
          recordProposalRequest(doc, request, {
            source: "outside-agent",
            agent: "Research assistant",
            pairingId: "pair-wait",
            createdAt: "2026-11-28T00:00:00.000Z",
          });
        });
      }
    }
    const update = Array.from(Y.encodeStateAsUpdate(doc, beforeUpdate));
    doc.destroy();
    await window.evaluate(
      async ({ id, bytes }) => {
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.applyMindUpdate(
          id,
          Uint8Array.from(bytes),
        );
      },
      { id: mindId, bytes: update },
    );
    const editor = group.getByTestId("mind-editor");
    const change = editor.locator("ins.proposal-insert").last();
    await expect(change).toContainText("A covered waiting room comes with it.");

    const scroller = group.getByTestId("mind-scroller");
    const bar = window.getByTestId("change-bar");
    const box = group.getByTestId("note-ask-box");
    const stacked = async (element: Locator) =>
      element.evaluate((node) => Number(getComputedStyle(node).zIndex) || 0);
    // A press at its Accept lands on Accept, not on what stands over the Note's foot.
    const pressable = () =>
      bar.getByTestId("change-accept").evaluate((button) => {
        const box = button.getBoundingClientRect();
        return button.contains(
          document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2),
        );
      });
    for (const upward of [true, false]) {
      await showConversation(window, 0, upward);
      await expect(group.getByTestId("note-ask-panel")).toHaveCount(upward ? 1 : 0);
      // Scrolled to its end, once the conversation has its height: the Note's end keeps its 160px
      // above the box.
      await expect
        .poll(async () => {
          await scroller.evaluate((element) => {
            element.scrollTop = element.scrollHeight;
          });
          const [input, changed] = [
            await boxOf(group.getByTestId("note-ask-box")),
            await boxOf(change),
          ];
          return Math.round(input.y - (changed.y + changed.height));
        })
        .toBeGreaterThanOrEqual(150);
      await motionSettled(window);
      // Pointed at, the change shows its bar, with no press that would fold the conversation.
      const at = await change.evaluate((element) => {
        const first = element.getClientRects()[0];
        return first ? { x: first.left + first.width / 2, y: first.top + first.height / 2 } : null;
      });
      if (!at) throw new Error("The change isn't on screen.");
      await window.mouse.move(at.x, at.y);
      await expect(bar).toBeVisible();
      await expect(bar).toHaveCSS("visibility", "visible");
      await motionSettled(window);
      await capture(window, `change-bar-${upward ? "upward" : "folded"}-900-en`);
      const [placed, input, changed] = [await boxOf(bar), await boxOf(box), await boxOf(change)];
      const where = upward ? "open upward" : "folded";
      const clearOfChange =
        placed.y >= changed.y + changed.height - 1 || placed.y + placed.height <= changed.y + 1;
      expect(clearOfChange, where).toBe(true);
      expect(placed.y + placed.height, where).toBeLessThanOrEqual(input.y + 1);
      expect(await stacked(bar), where).toBeGreaterThan(await stacked(box));
      expect(await pressable(), where).toBe(true);
    }

    // With the cursor resting in the change, put there by the keyboard, and no pointer on it, the
    // control stays directly beside, under, or above its change, clear of both change and input
    // box each time the box grows or shrinks.
    const clearOfBoxAndChange = async (where: string) => {
      await motionSettled(window);
      await expect
        .poll(
          async () => {
            const [placed, input, changed] = [
              await boxOf(bar),
              await boxOf(box),
              await boxOf(change),
            ];
            const noOverlapChange =
              placed.y >= changed.y + changed.height - 1 ||
              placed.y + placed.height <= changed.y + 1 ||
              placed.x >= changed.x + changed.width - 1;
            return placed.y + placed.height <= input.y + 1 && noOverlapChange;
          },
          { message: `${where}: control clear of change and input box` },
        )
        .toBe(true);
      expect(await stacked(bar), where).toBeGreaterThan(await stacked(box));
      expect(await pressable(), where).toBe(true);
    };
    const [text, view] = [
      await boxOf(group.locator('[data-testid="mind-pane"] .mind-measure')),
      await boxOf(scroller),
    ];
    await window.mouse.click(text.x + 40, view.y + view.height / 3);
    await window.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");
    await expect(bar).toBeVisible();
    await clearOfBoxAndChange("folded, the cursor in the change");
    await showConversation(window, 0, true);
    await expect(group.getByTestId("note-ask-panel")).toHaveCount(1);
    await clearOfBoxAndChange("opened upward under the bar");
    await capture(window, "change-bar-cursor-upward-900-en");
    await showConversation(window, 0, false);
    await expect(group.getByTestId("note-ask-panel")).toHaveCount(0);
    await clearOfBoxAndChange("folded under the bar");
    // A question of the AI's grows the box over the Note's foot by itself.
    await nextRun("ask-command");
    const asked = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Check the late crossings and save a table");
    await window.keyboard.press("Enter");
    const card = group.getByTestId("own-ask-card");
    await expect(card).toBeVisible({ timeout: 20_000 });
    await clearOfBoxAndChange("a question asked under the bar");
    await capture(window, "change-bar-question-900-en");
    // With one waiting change, neither the top bar nor the foot bar appears.
    await expect(group.getByTestId("proposals-bar")).toHaveCount(0);
    await expect(group.getByTestId("changes-foot-bar")).toHaveCount(0);
    await pointAndClick(window, card.getByTestId("own-ask-deny"));
    await ended(window, mindId, asked);
    await expect(card).toHaveCount(0);
    await clearOfBoxAndChange("the question answered");
    // Pressed with the conversation open under it, Accept takes the press, and the conversation
    // stays open.
    await showConversation(window, 0, true);
    await clearOfBoxAndChange("opened again under the bar");
    await pointAndClick(window, bar.getByTestId("change-accept"));
    await expect(editor.locator("ins.proposal-insert")).toHaveCount(0);
    await expect(editor).toContainText("A covered waiting room comes with it.");
    await expect(group.getByTestId("note-ask-panel")).toHaveCount(1);
  } finally {
    await app.close();
  }
});

test("the input at a Note's foot stands on the text's edges, wide, narrow and beside comments, in English and Chinese, and the page fades out only just above it", async () => {
  const { app, window } = await launched();
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    const folderId = await connected(window);
    const mindId = await writeNote(
      window,
      "Harbour notes",
      Array.from({ length: 24 }, (_, n) => ({ text: [P1, P2, P3][n % 3] ?? P1 })),
      { folderId },
    );
    await open(window, mindId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const box = group.getByTestId("note-ask-box");
    const measure = group.locator('[data-testid="mind-pane"] .mind-measure');
    const onTheText = async (where: string) => {
      const [input, text] = [await boxOf(box), await boxOf(measure)];
      expect(Math.abs(input.x - text.x), `${where}: left`).toBeLessThanOrEqual(1);
      expect(
        Math.abs(input.x + input.width - (text.x + text.width)),
        `${where}: right`,
      ).toBeLessThanOrEqual(1);
    };
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      for (const [width, height] of [
        [1440, 900],
        [1280, 800],
        [900, 760],
      ] as const) {
        await setWindowSize(app, window, width, height);
        await expect(box).toBeVisible();
        await onTheText(`${language} ${width} px`);
      }
    }
    await setLanguage(window, "en");

    // Scrolled into the middle, the text runs to the input: only the last pixels above it fade.
    await setWindowSize(app, window, 1440, 900);
    const scroller = group.getByTestId("mind-scroller");
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight / 3;
    });
    const fade = group.getByTestId("ask-pill-fade");
    const [faded, input, page] = [await boxOf(fade), await boxOf(box), await boxOf(scroller)];
    expect(faded.height).toBeLessThanOrEqual(24);
    expect(Math.abs(faded.y + faded.height - (page.y + page.height))).toBeLessThanOrEqual(1);
    expect(input.y - (page.y + page.height)).toBeLessThanOrEqual(8);

    // With comments beside the text, the text moves left and the input with it.
    await scroller.evaluate((element) => {
      element.scrollTop = 0;
    });
    await slideSelect(window, group.getByTestId("mind-editor").locator("p").first(), "runs late");
    await pointAndClick(window, window.getByTestId("selection-comment"));
    await window.keyboard.type("Which weekdays?");
    await pointAndClick(window, window.getByTestId("comment-save"));
    await expect(window.locator("[data-comment-card]")).toHaveCount(1);
    await motionSettled(window);
    await onTheText("beside a comment");

    // With the conversation in the window's column, the Note's own foot holds nothing: the Note
    // runs to the page's bottom edge, and nothing fades.
    await showConversation(window, 0, true);
    await fromConversationMenu(window, group, "conversation-move-left");
    await expect(window.getByTestId("note-column")).toBeVisible();
    await expect(fade).toBeHidden();
    const [scrolled, tabPage] = [
      await boxOf(scroller),
      await boxOf(group.locator(".mind-tab-page")),
    ];
    expect(
      Math.abs(scrolled.y + scrolled.height - (tabPage.y + tabPage.height)),
    ).toBeLessThanOrEqual(1);
  } finally {
    await app.close();
  }
});

test("a request that writes into an empty Note starts at its first line, the empty line gone, and Undo brings it back", async () => {
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 1440, 900);
    await harbourNote(window);
    await newMind(window, { title: true });
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const editor = group.getByTestId("mind-editor");
    const lines = editor.locator(":scope > :is(h1, h2, h3, p)");
    await expect(lines).toHaveCount(1);
    await expect(lines.first()).toHaveJSProperty("tagName", "H1");
    const mindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";
    await nextRun("summary");
    const before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Summarise the ferry interviews");
    await window.keyboard.press("Enter");
    await ended(window, mindId, before);
    await expect(lines.first()).toHaveText("Ferry interviews");
    await expect(lines.first()).toHaveJSProperty("tagName", "H2");
    await expect(lines).toHaveCount(3);
    await expect(editor.getByTestId("applied-count")).toHaveText("Added 2 paragraphs");
    await pointAndClick(window, group.getByTestId("note-ask-undo"));
    await expect(lines).toHaveCount(1);
    await expect(lines.first()).toHaveJSProperty("tagName", "H1");
    await expect(lines.first()).toHaveText("");
  } finally {
    await app.close();
  }
});

test("a request whose AI reads in the background keeps working, Stop shown, until its helper has finished and the summary is in the Note; one that ends with no words and no change says so and offers to ask again, in English and Chinese (#3897)", async () => {
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 1440, 900);
    await harbourNote(window);
    await newMind(window, { title: true });
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const editor = group.getByTestId("mind-editor");
    const lines = editor.locator(":scope > :is(h1, h2, h3, p)");
    const panel = group.getByTestId("note-ask-panel");
    const mindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";
    await stepTo(0);
    await nextRun("summary-background");
    const before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Write the summary of these interviews");
    await window.keyboard.press("Enter");
    // Its turn has ended with its helper still reading: the request still works, and can be stopped.
    await expect(group.getByTestId("note-ask-pill-text")).toHaveText("Working");
    await window.waitForTimeout(1_500);
    await expect(group.getByTestId("note-ask-stop")).toBeVisible();
    expect((await outcomesOf(window, mindId)).at(-1)).toBe("working");
    await expect(lines).toHaveCount(1);
    await capture(window, "conversation-background-working-en");
    await stepTo(1);
    await ended(window, mindId, before);
    await expect(lines.first()).toHaveText("Ferry interviews");
    await expect(lines).toHaveCount(3);
    await expect(group.getByTestId("note-ask-pill-open")).toHaveText(
      "I wrote a summary of the ferry interviews in your note.",
    );
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await expect(panel.getByTestId("note-column-reply").last()).toContainText(
      "I wrote a summary of the ferry interviews in your note.",
    );
    await capture(window, "conversation-background-landed-en");

    await nextRun("silent");
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Where is the summary?");
    await window.keyboard.press("Enter");
    await ended(window, mindId, before + 1);
    const turn = panel.getByTestId("note-column-turn").last();
    const problem = turn.getByTestId("note-ask-problem");
    const again = turn.getByTestId("note-ask-try-again");
    await expect(problem).toContainText("Claude Code ended without a reply.");
    await expect(again).toHaveText("Try again");
    await expect(turn.getByTestId("note-column-steps-toggle")).toHaveCount(0);
    await capture(window, "conversation-no-reply-en");
    await setLanguage(window, "zh-CN");
    await expect(problem).toContainText("Claude Code 没有回复就结束了。");
    await expect(again).toHaveText("重试");
    await capture(window, "conversation-no-reply-zh");
    await setLanguage(window, "en");
    const turns = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, turn.getByTestId("note-ask-try-again"));
    await expect.poll(async () => (await outcomesOf(window, mindId)).length).toBe(turns + 1);
  } finally {
    await app.close();
  }
});

// protects=after a request whose AI worked in the background (two answers in one reply), the line above the input shows the last answer, a reload or a restart brings back no line of the first answer's words, and the conversation keeps both answers in order (#3947); fails_when=the line, rebuilt from the stored reply, shows "I'm reading the interviews…" again, or an answer is gone after the restart
test("the line above the input shows the last answer of work in the background, and no older words after a reload or a restart (#3947)", async () => {
  const FIRST =
    "I'm reading the interviews in parallel and will write the summary into your note once they're done.";
  const LAST = "I wrote a summary of the ferry interviews in your note.";
  const conversation = async (window: Page) => {
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await expect(group.getByTestId("note-ask-pill")).toHaveCount(0);
    await expect(group.getByTestId("note-ask")).not.toContainText(FIRST);
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    const reply = group.getByTestId("note-ask-panel").getByTestId("note-column-reply").last();
    await expect(reply).toContainText(FIRST);
    await expect(reply).toContainText(LAST);
    const text = await reply.innerText();
    expect(text.indexOf(FIRST)).toBeLessThan(text.indexOf(LAST));
  };
  let { app, window } = await launched();
  let mindId = "";
  try {
    await setWindowSize(app, window, 1440, 900);
    await harbourNote(window);
    await newMind(window, { title: true });
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    mindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";
    await stepTo(0);
    await nextRun("summary-background");
    const before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Write the summary of these interviews");
    await window.keyboard.press("Enter");
    await expect(group.getByTestId("note-ask-pill-text")).toHaveText("Working");
    await stepTo(1);
    await ended(window, mindId, before);
    await expect(group.getByTestId("note-ask-pill-open")).toHaveText(LAST);
    await window.reload();
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId, { timeout: 30_000 });
    await conversation(window);
  } finally {
    await app.close();
  }
  ({ app, window } = await launched());
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await open(window, mindId);
    await conversation(window);
  } finally {
    await app.close();
  }
});

// protects=a request whose AI said it reads in the background, then failed in the turn it took up once its helper finished, is never shown as answered by those words: with nothing written it fails, its words still shown, with the failure and Try again; one that wrote the summary first keeps it with the line that it stopped before it finished, and no Try again to write it twice (#3955); fails_when=the User reads "I'm reading the interviews…" as the answer with nothing written, or one press writes the summary again
test("a request whose turn fails once its helper finished shows its words with the failure and Try again, and one that wrote first keeps the change with no Try again, in English and Chinese (#3955)", async () => {
  const READING =
    "I'm reading the interviews in parallel and will write the summary into your note once they're done.";
  const { app, window } = await launched();
  try {
    await setWindowSize(app, window, 1440, 900);
    await harbourNote(window);
    await newMind(window, { title: true });
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const editor = group.getByTestId("mind-editor");
    const lines = editor.locator(":scope > :is(h1, h2, h3, p)");
    const panel = group.getByTestId("note-ask-panel");
    const mindId = (await frontMind(window).getAttribute("data-mind-id")) ?? "";
    const send = async (mode: string) => {
      await stepTo(0);
      await nextRun(mode);
      const before = (await outcomesOf(window, mindId)).length;
      await pointAndClick(window, group.getByTestId("note-ask-input"));
      await window.keyboard.type("Write the summary of these interviews");
      await window.keyboard.press("Enter");
      await expect
        .poll(async () => (await outcomesOf(window, mindId)).slice(before), { timeout: 30_000 })
        .toEqual(["working"]);
      await stepTo(1);
      await ended(window, mindId, before);
      if ((await panel.count()) === 0)
        await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
      return panel.getByTestId("note-column-turn").last();
    };

    const failed = await send("summary-background-failed");
    expect((await outcomesOf(window, mindId)).at(-1)).toBe("failed");
    await expect(lines).toHaveCount(1);
    await expect(failed.getByTestId("note-column-reply")).toContainText(READING);
    const problem = failed.getByTestId("note-ask-problem");
    await expect(problem).toContainText("Claude Code stopped before it finished.");
    await expect(failed.getByTestId("note-ask-try-again")).toHaveText("Try again");
    await motionSettled(window);
    await capture(window, "3955-failed-after-background-en-1440");
    await setLanguage(window, "zh-CN");
    await expect(problem).toContainText("Claude Code 未完成就停止了。");
    await expect(failed.getByTestId("note-ask-try-again")).toHaveText("重试");
    await motionSettled(window);
    await capture(window, "3955-failed-after-background-zh-1440");
    await setLanguage(window, "en");

    const written = await send("summary-background-written-failed");
    expect((await outcomesOf(window, mindId)).at(-1)).toBe("landed");
    await expect(lines.first()).toHaveText("Ferry interviews");
    await expect(lines).toHaveCount(3);
    await expect(written.getByTestId("note-column-stopped-after")).toHaveText(
      "Claude Code stopped before it finished. What it did before that is kept.",
    );
    await expect(group.getByTestId("note-ask-try-again")).toHaveCount(0);
    await motionSettled(window);
    await capture(window, "3955-written-then-failed-en-1440");
  } finally {
    await app.close();
  }
});

test("the conversation follows across Notes at rest and during a run, marks Note changes above bubbles, locks while running, and shows Open instead of Undo when a reply edits another Note, in English and Chinese (#3731)", async () => {
  const { app, window } = await launched();
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const folderId = await connected(window);
    const harbour = await writeNote(
      window,
      "Harbour notes",
      [{ text: P1 }, { text: P2 }, { text: P3 }],
      { folderId },
    );
    const pier = await writeNote(
      window,
      "Pier inspection",
      [{ text: "Berth 2 piles were last inspected in October 2025." }],
      { folderId },
    );
    const tide = await writeNote(
      window,
      "Tide table",
      [{ text: "Spring tides peak around 07:35 on weekdays." }],
      { folderId },
    );
    const send = async (mindId: string, words: string, mode: string) => {
      const before = (await outcomesOf(window, mindId)).length;
      await nextRun(mode);
      const input = window.getByTestId("note-ask-input");
      await pointAndClick(window, input);
      await window.keyboard.type(words);
      await window.keyboard.press("Enter");
      await ended(window, mindId, before);
    };

    await open(window, harbour);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await send(harbour, "What does the harbour plan add?", "plan");
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await fromConversationMenu(
      window,
      group.getByTestId("note-ask-panel"),
      "conversation-move-left",
    );
    const column = window.getByTestId("note-column");
    await expect(column).toBeVisible();
    await expect(column.getByTestId("conversation-name")).toHaveText(
      "What does the harbour plan add?",
    );
    await expect(column.getByTestId("conversation-history-button")).toBeVisible();
    await expect(column.getByTestId("note-ask-note-chip")).toHaveText("Harbour notes");
    // While every turn belongs to the Note on screen, the Note's name isn't repeated above it.
    await expect(column.getByTestId("note-column-turn-note")).toHaveCount(0);
    await test.info().attach("conversation-single-note-open.png", {
      body: await window.screenshot(),
      contentType: "image/png",
    });

    // Selection chip names the Note and the selected quote; × drops only the selection.
    await slideSelect(window, frontMind(window).locator("p").first(), "weekdays.");
    const quote = column.getByTestId("note-ask-quote");
    await expect(quote).toContainText("Harbour notes");
    await expect(quote).toContainText("weekdays.");
    await pointAndClick(window, column.getByTestId("note-ask-quote-remove"));
    await expect(quote).toHaveCount(0);
    await expect(column.getByTestId("note-ask-note-chip")).toHaveText("Harbour notes");

    // Switch at rest across three Notes: same conversation stays open, chip flips, model and mode
    // follow, and Note labels appear above bubbles once the Note isn't on screen or another joins.
    await open(window, pier);
    await expect(column).toBeVisible();
    await expect(column.getByTestId("note-ask-note-chip")).toHaveText("Pier inspection");
    await expect(column.getByTestId("note-column-turn-note")).toHaveText(["Harbour notes"]);
    await expect(column.getByTestId("note-ask-model")).toHaveText("Sonnet 5.5");
    await expect(column.getByTestId("note-ask-mode-choice")).toHaveText("Asks first");
    await send(pier, "Check the pier piles", "timetable");
    await send(pier, "Any other structural notes?", "plan");
    await expect(column.getByTestId("note-column-turn-note")).toHaveText([
      "Harbour notes",
      "Pier inspection",
    ]);

    await open(window, tide);
    await expect(column.getByTestId("note-ask-note-chip")).toHaveText("Tide table");
    await send(tide, "When is the spring tide?", "plan");
    await expect(column.getByTestId("note-column-turn-note")).toHaveText([
      "Harbour notes",
      "Pier inspection",
      "Tide table",
    ]);

    // Switch during an editing run: chip locks to "Working in …", clicking jumps back; when the
    // edit lands out of front, the column shows a change card with Open (never Undo/Accept all)
    // and the folded foot bar shows Open “Harbour notes” (never Undo/Accept all).
    await open(window, harbour);
    // Clear the earlier selection so the edit runs on the whole Note.
    await pointAndClick(window, frontMind(window).locator("p").last());
    await stepTo(1);
    await nextRun("page");
    const beforeEdit = (await outcomesOf(window, harbour)).length;
    await pointAndClick(window, column.getByTestId("note-ask-input"));
    await window.keyboard.type("Explain why the 07:40 crossing runs late");
    await window.keyboard.press("Enter");
    await expect(column.getByTestId("note-ask-stop")).toBeVisible();

    await open(window, pier);
    const workingChip = column.getByTestId("note-ask-working-note");
    await expect(workingChip).toHaveText("Working in “Harbour notes”");
    await setLanguage(window, "zh-CN");
    await expect(workingChip).toHaveText("正在处理“Harbour notes”");
    await setLanguage(window, "en");
    await pointAndClick(window, workingChip);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", harbour);

    // Return to Pier inspection before the edit finishes so Harbour notes is edited out of front.
    await open(window, pier);
    await expect(workingChip).toBeVisible();
    await stepTo(99);
    await ended(window, harbour, beforeEdit);

    const changedCard = column.getByTestId("note-column-made").last();
    await expect(changedCard).toBeVisible();
    await expect(changedCard).toContainText("Harbour notes");
    await expect(changedCard).toContainText("Changed 1 paragraph");
    await expect(changedCard).toContainText("Open");
    await expect(column.getByTestId("note-ask-undo")).toHaveCount(0);
    await expect(column.getByTestId("note-ask-accept-all")).toHaveCount(0);

    // Folded on Pier inspection: foot line offers Open “Harbour notes”, never Undo or Accept all.
    await fromConversationMenu(window, column, "note-column-close");
    await expect(column).toHaveCount(0);
    await expect(group.getByTestId("note-ask-open")).toHaveText("Open “Harbour notes”");
    await expect(group.getByTestId("note-ask-undo")).toHaveCount(0);
    await expect(group.getByTestId("note-ask-accept-all")).toHaveCount(0);

    await setLanguage(window, "zh-CN");
    await expect(group.getByTestId("note-ask-open")).toHaveText("打开“Harbour notes”");
    await toggleConversationFromPageMenu(window, group);
    await expect(changedCard).toContainText("修改了 1 个段落");
    await expect(changedCard).toContainText("打开");

    // Clicking Open switches back to Harbour notes, where the added paragraph and Undo are shown.
    await pointAndClick(window, changedCard.getByTestId("note-column-made-open"));
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", harbour);
    await expect(frontMind(window)).toContainText("07:40 crossing leaves late most weeks");
    await expect(column.getByTestId("note-ask-undo")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("History opens from the clock button and ⌘K when folded, groups conversations touching this Note first (showing other touched Notes), switches, renames inline, permanently deletes with confirmation, and purges single-Note conversations while keeping shared ones, in English and Chinese (#3731)", async () => {
  let { app, window } = await launched();
  let harbour = "";
  let pier = "";
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const folderId = await connected(window);
    harbour = await writeNote(window, "Harbour notes", [{ text: P1 }, { text: P2 }], { folderId });
    pier = await writeNote(window, "Pier inspection", [{ text: P3 }], { folderId });

    const send = async (mindId: string, words: string, mode: string) => {
      const before = (await outcomesOf(window, mindId)).length;
      await nextRun(mode);
      const input = window.getByTestId("note-ask-input");
      await pointAndClick(window, input);
      await window.keyboard.type(words);
      await window.keyboard.press("Enter");
      await ended(window, mindId, before);
    };

    // Three conversations:
    // 1. Shared conversation touching Harbour notes AND Pier inspection.
    // 2. Single-Note conversation touching only Pier inspection.
    // 3. Single-Note conversation touching only Harbour notes (active).
    await open(window, harbour);
    await send(harbour, "What does the harbour plan add?", "plan");
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await fromConversationMenu(
      window,
      group.getByTestId("note-ask-panel"),
      "conversation-move-left",
    );
    const column = window.getByTestId("note-column");
    await open(window, pier);
    await send(pier, "Check the pier link", "timetable");

    await fromConversationMenu(window, column, "conversation-new");
    await send(pier, "Check the pier piles", "timetable");

    await fromConversationMenu(window, column, "conversation-new");
    await open(window, harbour);
    await send(harbour, "When does the 07:40 leave?", "timetable");

    // ⌘K "Conversation history" works even when the conversation is folded (#3731).
    await fromConversationMenu(window, column, "note-column-close");
    await expect(column).toHaveCount(0);
    await window.keyboard.press("ControlOrMeta+k");
    await window.keyboard.type("Conversation history");
    await window.keyboard.press("Enter");
    const history = window.getByTestId("note-history-popover");
    await expect(column).toBeVisible();
    await expect(history).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(history).toHaveCount(0);

    // History groups Harbour notes's conversations first, then Other conversations.
    // Pointer opening must not leave a keyboard focus ring on Close; single-Note rows in the
    // current Note's group show only the time, while multi-Note rows show the OTHER Note(s).
    await pointAndClick(window, column.getByTestId("conversation-history-button"));
    await expect(history).toBeVisible();
    expect(
      await history
        .getByTestId("note-history-close")
        .evaluate((el) => el.matches(":focus-visible")),
    ).toBe(false);
    await expect(history.getByTestId("note-history-group-heading")).toHaveText([
      "Harbour notes",
      "Other conversations",
    ]);
    const items = history.getByTestId("note-history-row");
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toHaveAttribute("data-active", "true");
    await expect(items.nth(0)).toContainText("When does the 07:40 leave?");
    await expect(items.nth(0).locator(".note-history-row-meta")).not.toContainText("Harbour notes");
    await expect(items.nth(1)).toContainText("What does the harbour plan add?");
    await expect(items.nth(1).locator(".note-history-row-meta")).toContainText("Pier inspection");
    await expect(items.nth(1).locator(".note-history-row-meta")).not.toContainText("Harbour notes");
    await expect(items.nth(2)).toContainText("Check the pier piles");
    await expect(items.nth(2).locator(".note-history-row-meta")).toContainText("Pier inspection");

    // Switching loads the chosen conversation.
    await pointAndClick(window, items.nth(1).getByTestId("note-history-row-pick"));
    await expect(history).toHaveCount(0);
    await expect(column.getByTestId("conversation-name")).toHaveText(
      "What does the harbour plan add?",
    );
    await expect(column.locator(".note-column-bubble")).toHaveText([
      "What does the harbour plan add?",
      "Check the pier link",
    ]);

    // Inline rename from the row ⋯ menu.
    await pointAndClick(window, column.getByTestId("conversation-history-button"));
    await expect(history).toBeVisible();
    const row = history.getByTestId("note-history-row").nth(1);
    await row.hover();
    await pointAndClick(window, row.getByTestId("note-history-row-menu"));
    await pointAndClick(window, window.getByTestId("note-history-rename"));
    const renameInput = history.getByTestId("note-history-rename-input");
    await expect(renameInput).toBeFocused();
    await renameInput.fill("Harbour ramp plan");
    await window.keyboard.press("Enter");
    await expect(renameInput).toHaveCount(0);
    await expect(row).toContainText("Harbour ramp plan");
    await expect(column.getByTestId("conversation-name")).toHaveText("Harbour ramp plan");

    // Narrow 900 upward panel: clock button opens History popover above without covering input.
    await window.keyboard.press("Escape");
    await setWindowSize(app, window, 900, 760);
    const panel = group.getByTestId("note-ask-panel");
    await expect(panel).toBeVisible();
    await pointAndClick(window, panel.getByTestId("conversation-history-button"));
    await expect(history).toBeVisible();
    const [historyBox, inputBox] = [
      await boxOf(history),
      await boxOf(group.getByTestId("note-ask-row")),
    ];
    expect(historyBox.y).toBeGreaterThanOrEqual(0);
    expect(historyBox.y + historyBox.height).toBeLessThanOrEqual(inputBox.y + 4);

    // Delete… opens the permanent-delete confirmation dialog; Cancel keeps, Delete Permanently removes.
    const singleHarbourRow = history.getByTestId("note-history-row").nth(0);
    await singleHarbourRow.hover();
    await pointAndClick(window, singleHarbourRow.getByTestId("note-history-row-menu"));
    await pointAndClick(window, window.getByTestId("note-history-delete"));
    const dialog = window.getByTestId("delete-note-conversation-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Delete “When does the 07:40 leave?” permanently?");
    await expect(dialog).toContainText("Claude Code");
    await pointAndClick(window, dialog.getByTestId("cancel-delete-note-conversation"));
    await expect(dialog).toBeHidden();
    await expect(history.getByTestId("note-history-row")).toHaveCount(3);

    // Confirm permanent deletion in Chinese too.
    await setLanguage(window, "zh-CN");
    await singleHarbourRow.hover();
    await pointAndClick(window, singleHarbourRow.getByTestId("note-history-row-menu"));
    await pointAndClick(window, window.getByTestId("note-history-delete"));
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("彻底删除“When does the 07:40 leave?”？");
    await pointAndClick(window, dialog.getByTestId("confirm-delete-note-conversation"));
    await expect(dialog).toBeHidden();
    await expect(history.getByTestId("note-history-row")).toHaveCount(2);
    await window.keyboard.press("Escape");

    // Permanently deleting Pier inspection deletes its single-Note conversation ("Check the pier
    // piles") while keeping the shared conversation ("Harbour ramp plan") (#3731).
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.deleteMind(id);
      await bridge.deletePermanently([{ kind: "mind", id }]);
    }, pier);
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1440, 900);
    await pointAndClick(window, column.getByTestId("conversation-history-button"));
    await expect(history.getByTestId("note-history-row")).toHaveCount(1);
    await expect(history.getByTestId("note-history-row").first()).toContainText(
      "Harbour ramp plan",
    );
    await window.keyboard.press("Escape");
  } finally {
    await app.close();
  }

  // Renamed title persists across restart.
  ({ app, window } = await launched());
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await open(window, harbour);
    await toggleConversationFromPageMenu(window);
    const column = window.getByTestId("note-column");
    await expect(column.getByTestId("conversation-name")).toHaveText("Harbour ramp plan");
  } finally {
    await app.close();
  }
});

test("upgrading a pre-#3731 per-Note database shows the first opened Note's prior conversation, then follows across Notes with all prior conversations in History (#3731)", async () => {
  // Build a real pre-#3731 SQLite database at migration 165 with two per-Note conversations.
  const preDb = openDatabase(join(dataDir, "incarnamind.db"));
  const now = "2026-11-20T09:00:00.000Z";
  const later = "2026-11-20T10:00:00.000Z";
  try {
    migrate(
      preDb,
      migrations.filter((each) => each.version <= 165),
    );
    ensureWorkspace(preDb, () => now);
    const folderId = "folder-upgrade-1";
    const pairingId = "pairing-upgrade-1";
    const harbourId = "mind-upgrade-harbour";
    const pierId = "mind-upgrade-pier";
    const convHarbour = "conv-upgrade-harbour";
    const convPier = "conv-upgrade-pier";
    preDb.run(
      `INSERT INTO library_groups (id, name, description, created_at, updated_at)
       VALUES (?, 'Kestrel Bay', '', ?, ?)`,
      [folderId, now, now],
    );
    preDb.run(
      `INSERT INTO agent_pairings
         (id, name, folder_ids, client, propose, created_at, updated_at)
       VALUES (?, 'Claude Code', ?, 'claude-code', 1, ?, ?)`,
      [pairingId, JSON.stringify([folderId]), now, now],
    );
    preDb.run(
      `INSERT INTO data_flow_consents
         (id, flow, service_id, service_name, decision, data_kinds, chosen, created_at, updated_at)
       VALUES
         ('consent-upgrade-1', 'agents', ?, 'Claude Code', 'accepted', ?, 1, ?, ?),
         ('consent-upgrade-2', 'hosted-agents', ?, 'Claude Code', 'accepted', ?, 1, ?, ?)`,
      [
        `agent:${pairingId}`,
        JSON.stringify(AGENT_FLOW_SENDS),
        now,
        now,
        `agent:${pairingId}`,
        JSON.stringify(HOSTED_FLOW_SENDS),
        now,
        now,
      ],
    );
    preDb.run(
      `INSERT INTO device_settings (id, key, value, created_at, updated_at)
       VALUES ('ds-upgrade-agents', 'agentsEnabled', 'true', ?, ?)`,
      [now, now],
    );
    for (const [id, title] of [
      [harbourId, "Harbour notes"],
      [pierId, "Pier inspection"],
    ] as const) {
      preDb.run(
        `INSERT INTO minds (id, title, folder_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        [id, title, folderId, now, now],
      );
    }
    preDb.run(
      `INSERT INTO own_ai_conversations
         (id, mind_id, pairing_id, session_id, anew, created_at, updated_at)
       VALUES (?, ?, ?, 'sess-harbour', 0, ?, ?)`,
      [convHarbour, harbourId, pairingId, now, now],
    );
    preDb.run(
      `INSERT INTO own_ai_turns
         (id, conversation_id, request, selection, outcome, reply, created_at, updated_at)
       VALUES ('turn-harbour', ?, 'What did the deckhand say?', '', 'landed', 'The 07:40 crossing leaves late.', ?, ?)`,
      [convHarbour, now, now],
    );
    preDb.run(
      `INSERT INTO own_ai_conversations
         (id, mind_id, pairing_id, session_id, anew, created_at, updated_at)
       VALUES (?, ?, ?, 'sess-pier', 0, ?, ?)`,
      [convPier, pierId, pairingId, later, later],
    );
    preDb.run(
      `INSERT INTO own_ai_turns
         (id, conversation_id, request, selection, outcome, reply, created_at, updated_at)
       VALUES ('turn-pier', ?, 'Inspect berth 2', '', 'landed', 'Piles look sound.', ?, ?)`,
      [convPier, later, later],
    );
  } finally {
    preDb.close();
  }

  const { app, window } = await launched();
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.setAgentsEnabled(true);
    });

    // First Note opened after upgrade shows that Note's prior conversation (#3731).
    await open(window, "mind-upgrade-harbour");
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await fromConversationMenu(
      window,
      group.getByTestId("note-ask-panel"),
      "conversation-move-left",
    );
    const column = window.getByTestId("note-column");
    await expect(column.getByTestId("conversation-name")).toHaveText("What did the deckhand say?");
    await expect(column.locator(".note-column-bubble")).toHaveText(["What did the deckhand say?"]);

    // From then on, switching to Pier inspection follows that conversation across Notes.
    await open(window, "mind-upgrade-pier");
    await expect(column.getByTestId("conversation-name")).toHaveText("What did the deckhand say?");
    await expect(column.getByTestId("note-ask-note-chip")).toHaveText("Pier inspection");

    // Both pre-upgrade conversations appear in History, with Pier inspection's grouped first.
    await pointAndClick(window, column.getByTestId("conversation-history-button"));
    const history = window.getByTestId("note-history-popover");
    await expect(history.getByTestId("note-history-group-heading")).toHaveText([
      "Pier inspection",
      "Other conversations",
    ]);
    await expect(history.getByTestId("note-history-row")).toHaveCount(2);
    await expect(history.getByTestId("note-history-row").first()).toContainText("Inspect berth 2");
  } finally {
    await app.close();
  }
});

test("a finished reply that changes the conversation's own Note or other Notes shows the shared Note card, survives reload, keeps waiting counts live and turn-scoped, scrolls to that reply's first change or Note top after Undo, shows removals, disables when deleted, and is keyboard reachable in English and Chinese", async () => {
  const { app, window } = await launched();
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const folderId = await connected(window);
    const filler = Array.from({ length: 20 }, (_, i) => ({
      text: `Harbour operations log entry ${i + 1}: vessels berthed on schedule with standard turnarounds and routine tide checks.`,
    }));
    const harbour = await writeNote(window, "Harbour notes", filler, { folderId });
    const pier = await writeNote(
      window,
      "Pier inspection",
      [
        { text: "Timber piles along berth two show minor surface wear at low tide." },
        { text: "Concrete fenders on the north apron remain sound and properly anchored." },
      ],
      { folderId },
    );
    const timetable = await writeNote(
      window,
      "Ferry timetable",
      [{ text: "The 07:40 crossing leaves at 07:40." }],
      { folderId },
    );
    await writeFile(join(bin, "mode.other"), timetable);
    await open(window, harbour);

    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const beforeSummary = (await outcomesOf(window, harbour)).length;
    await nextRun("summary");
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Write a summary of the ferry interviews into this note");
    await window.keyboard.press("Enter");
    await ended(window, harbour, beforeSummary);

    // Open conversation and move to left column: shared card appears under the reply's words, above Undo.
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await fromConversationMenu(
      window,
      group.getByTestId("note-ask-panel"),
      "conversation-move-left",
    );
    const column = window.getByTestId("note-column");
    const summaryTurn = column.getByTestId("note-column-turn").last();
    const summaryCard = summaryTurn.getByTestId("note-column-made");
    await expect(summaryCard).toHaveCount(1);
    await expect(summaryCard.locator(".note-column-made-title")).toHaveText("Harbour notes");
    await expect(summaryCard.locator(".note-column-made-kind")).toHaveText("Changed 2 paragraphs");
    await expect(summaryCard.locator(".note-column-made-open")).toHaveText("Show");
    const undoBtn = summaryTurn.getByTestId("note-ask-undo");
    await expect(undoBtn).toBeVisible();
    const [replyWordsBox, cardBox, undoBox] = [
      await summaryTurn.getByTestId("note-ask-reply").boundingBox(),
      await summaryCard.boundingBox(),
      await undoBtn.boundingBox(),
    ];
    expect(
      (cardBox?.y ?? 0) - ((replyWordsBox?.y ?? 0) + (replyWordsBox?.height ?? 0)),
    ).toBeGreaterThanOrEqual(-1);
    expect((undoBox?.y ?? 0) - ((cardBox?.y ?? 0) + (cardBox?.height ?? 0))).toBeGreaterThanOrEqual(
      -1,
    );
    await capture(window, "own-note-card-wide-en");

    // Scroll the Note to the top so the added section at the bottom is off-screen, then press Enter on the focused Open button.
    const scroller = group.getByTestId("mind-scroller");
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
    const summaryOpen = summaryCard.getByTestId("note-column-made-open");
    await summaryOpen.focus();
    await expect(summaryOpen).toBeFocused();
    await window.keyboard.press("Enter");
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    const addedHeading = frontMind(window).getByText("Ferry interviews");
    await expect(addedHeading).toBeInViewport();

    // Narrow layout where the upward conversation panel covers the Note: Open folds the panel and reveals the change.
    await setWindowSize(app, window, 900, 760);
    const panel = group.getByTestId("note-ask-panel");
    await expect(panel).toBeVisible();
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
    const narrowCard = panel.getByTestId("note-column-made").last();
    await expect(narrowCard).toBeVisible();
    await capture(window, "own-note-card-narrow-en");
    await pointAndClick(window, narrowCard.getByTestId("note-column-made-open"));
    await expect(panel).toHaveCount(0);
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await expect(addedHeading).toBeInViewport();

    // After Undo, the card stays and Open jumps to the Note's top (never leaving cursor/scroll at the bottom).
    await setWindowSize(app, window, 1440, 900);
    await toggleConversationFromPageMenu(window, group);
    await expect(column).toBeVisible();
    await pointAndClick(window, column.getByTestId("note-ask-undo"));
    await expect(column.getByTestId("note-ask-undo")).toHaveCount(0);
    await expect(frontMind(window)).not.toContainText("Ferry interviews");
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await expect(column.getByTestId("note-column-made").first()).toBeVisible();
    await pointAndClick(
      window,
      column.getByTestId("note-column-made").first().getByTestId("note-column-made-open"),
    );
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", harbour);
    await expect(frontMind(window).getByText("Harbour operations log entry 1:")).toBeInViewport();

    // Waiting changes in the conversation's own Note: card says "2 changes wait" (EN) / "2 处修改等你确认" (ZH).
    await open(window, pier);
    const beforeRewrite = (await outcomesOf(window, pier)).length;
    await nextRun("rewrite-all");
    await pointAndClick(window, column.getByTestId("note-ask-input"));
    await window.keyboard.type("Rewrite both paragraphs with the interview findings");
    await window.keyboard.press("Enter");
    await ended(window, pier, beforeRewrite);

    const waitingCard = column.getByTestId("note-column-made").last();
    await expect(waitingCard.locator(".note-column-made-title")).toHaveText("Pier inspection");
    await expect(waitingCard.locator(".note-column-made-kind")).toHaveText("2 changes wait");
    await expect(waitingCard.locator(".note-column-made-open")).toHaveText("Show");
    await capture(window, "own-note-card-waiting-en");

    await setLanguage(window, "zh-CN");
    await expect(waitingCard.locator(".note-column-made-kind")).toHaveText("2 处修改等你确认");
    await expect(waitingCard.locator(".note-column-made-open")).toHaveText("查看");
    await expect(
      column.getByTestId("note-column-made").first().locator(".note-column-made-kind"),
    ).toHaveText("修改了 2 个段落");
    await capture(window, "own-note-card-zh");

    await setLanguage(window, "en");
    // Rejecting one held waiting change drops the card live 2 -> 1; applying the second accepts it
    // and shows "Changed 1 paragraph" (never "Changed 2 paragraphs").
    await pointAndClick(window, window.getByTestId("change-reject"));
    await expect(waitingCard.locator(".note-column-made-kind")).toHaveText("1 change waits");
    const firstWaitingInsertion = frontMind(window).locator("ins.proposal-insert").first();
    await pointAndClick(window, firstWaitingInsertion);
    await pointAndClick(window, group.getByTestId("change-accept"));
    await expect(waitingCard.locator(".note-column-made-title")).toHaveText("Pier inspection");
    await expect(waitingCard.locator(".note-column-made-kind")).toHaveText("Changed 1 paragraph");
    await expect(waitingCard.locator(".note-column-made-open")).toHaveText("Show");

    // Paragraph-only removal (second turn editing Pier inspection -> Version 2) gets removal wording in EN and zh-CN.
    const beforeRemove = (await outcomesOf(window, pier)).length;
    await nextRun("remove-paragraph");
    await pointAndClick(window, column.getByTestId("note-ask-input"));
    await window.keyboard.type("Remove the second paragraph");
    await window.keyboard.press("Enter");
    await ended(window, pier, beforeRemove);
    const removeCard = column.getByTestId("note-column-made").last();
    await expect(removeCard.locator(".note-column-made-kind")).toHaveText(
      "Removed 1 paragraph · Version 2",
    );
    await setLanguage(window, "zh-CN");
    await expect(removeCard.locator(".note-column-made-kind")).toHaveText(
      "删除了 1 个段落 · 第 2 版",
    );
    await setLanguage(window, "en");

    // Turn that creates a Note and proposes a waiting change to another Note: cards survive a full reload,
    // and rejecting the waiting change drops its live count to 0 without claiming a change landed.
    const beforeMake = (await outcomesOf(window, pier)).length;
    await nextRun("make");
    await pointAndClick(window, column.getByTestId("note-ask-input"));
    await window.keyboard.type("Write up the delays in a new note and update the timetable");
    await window.keyboard.press("Enter");
    await ended(window, pier, beforeMake);

    await window.reload();
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", pier, { timeout: 30_000 });
    const reloadedGroup = window.locator('[data-testid="tab-group"][data-focused]');
    await toggleConversationFromPageMenu(window, reloadedGroup);
    await expect(window.getByTestId("note-column")).toBeVisible();
    const reloadedColumn = window.getByTestId("note-column");
    const reloadedTurns = reloadedColumn.getByTestId("note-column-turn");
    // Earlier resolved waiting turn on Pier keeps its 1 accepted change after reload (never claims
    // "Changed 2 paragraphs" and never inherits another turn's waiting proposals).
    const reloadedPierCard = reloadedTurns.nth(1).getByTestId("note-column-made");
    await expect(reloadedPierCard.locator(".note-column-made-title")).toHaveText("Pier inspection");
    await expect(reloadedPierCard.locator(".note-column-made-kind")).toHaveText(
      "Changed 1 paragraph",
    );
    await expect(
      reloadedTurns.nth(2).getByTestId("note-column-made").locator(".note-column-made-kind"),
    ).toHaveText("Removed 1 paragraph · Version 2");
    // Both other-Note cards (created Note + waiting proposal on Ferry timetable) and the Canvas survive reload!
    const makeCards = reloadedTurns.nth(3).getByTestId("note-column-made");
    await expect(makeCards).toHaveCount(3);
    await expect(makeCards.nth(0).locator(".note-column-made-title")).toHaveText(
      "Ferry delays: what the interviews say",
    );
    await expect(makeCards.nth(0).locator(".note-column-made-kind")).toHaveText("Note");
    const timetableCard = makeCards.nth(1);
    await expect(timetableCard.locator(".note-column-made-title")).toHaveText("Ferry timetable");
    await expect(timetableCard.locator(".note-column-made-kind")).toHaveText("1 change waits");
    await expect(makeCards.nth(2).locator(".note-column-made-title")).toHaveText(
      "Kestrel Bay ferry delays",
    );
    await expect(makeCards.nth(2).locator(".note-column-made-kind")).toHaveText("Canvas");
    // Open Ferry timetable via its card and reject the waiting change -> count drops live to 0
    // and shows only the Note's name (never "Changed 1 paragraph").
    await capture(window, "own-note-card-reloaded-en");
    await pointAndClick(window, timetableCard.getByTestId("note-column-made-open"));
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", timetable);
    await pointAndClick(window, firstWaitingInsertion);
    await pointAndClick(window, reloadedGroup.getByTestId("change-reject"));
    await expect(timetableCard.locator(".note-column-made-title")).toHaveText("Ferry timetable");
    await expect(timetableCard.locator(".note-column-made-kind")).toHaveCount(0);

    // Deleted Note: card becomes disabled and hides Open.
    await open(window, harbour);
    const pierCardAfterReload = reloadedTurns.nth(1).getByTestId("note-column-made");
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.deleteMind(id);
    }, pier);
    await expect(pierCardAfterReload.getByTestId("note-column-made-main")).toBeDisabled();
    await expect(pierCardAfterReload).toHaveAttribute("data-disabled", "true");
    await expect(pierCardAfterReload.locator(".note-column-made-open")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

// protects=Send now pressed while the first request is still preparing immediately switches the pressed message to the going state (no Send now, Edit, or Discard), blocks opening its editor, and delivers it into the first request's single run once preflight ends (#4113); fails_when=the pressed message stays Held with Send now/Edit, allows opening its editor, or starts a second run
test("Send now while the first request is still preparing shows it is going at once, removes Send now and Edit, and delivers into the single run", async () => {
  const { app, window } = await launched();
  const setAppearance = async (theme: "light" | "dark") => {
    await window.evaluate(async (appearance) => {
      document.documentElement.dataset.theme = appearance;
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.updateSettings({ device: { appearance } });
    }, theme);
    const expectedBg = theme === "dark" ? "rgb(30, 32, 36)" : "rgb(255, 255, 255)";
    await expect
      .poll(() => window.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe(expectedBg);
  };
  try {
    await setWindowSize(app, window, 1440, 900);
    const mindId = await harbourNote(window);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const panel = group.getByTestId("note-ask-panel");
    const turn = (index: number) => panel.getByTestId("note-column-turn").nth(index);
    await stepTo(0);
    await writeFile(join(bin, "mode.preflight"), "0");
    await nextRun("preflight-gated");

    await pointAndClick(window, input);
    await window.keyboard.type("Summarise this note");
    await window.keyboard.press("Enter");
    await expect(group.getByTestId("note-ask-stop")).toBeVisible();
    await expect.poll(starts).toContain("auth status");
    expect(await requestsBegun()).toBe(0);

    // Queue two follow-ups while the first request is still paused in preflight.
    await window.keyboard.type("List the dates");
    await window.keyboard.press("Enter");
    await window.keyboard.type("What about the ramp?");
    await window.keyboard.press("Enter");
    await expect(panel).toBeVisible();
    await expect.poll(() => outcomesOf(window, mindId)).toEqual(["working", "held", "held"]);
    await expect(turn(1).getByTestId("note-column-held")).toBeVisible();
    await expect(turn(1).getByTestId("note-column-send-now").locator("kbd")).toHaveCount(1);
    await expect(turn(2).getByTestId("note-column-held")).toBeVisible();
    await expect(turn(2).getByTestId("note-column-send-now").locator("kbd")).toHaveCount(0);

    // Press Send now on Turn 2 while Turn 1 is still preparing: Turn 2 moves to Waiting (Copy only,
    // no Send now, Edit, or Discard), its editor refuses to open, and Turn 3 becomes the oldest held.
    await pointAndClick(window, turn(1).getByTestId("note-column-send-now"));
    await expect.poll(() => outcomesOf(window, mindId)).toEqual(["working", "waiting", "held"]);
    await expect(turn(1).getByTestId("note-column-waiting")).toHaveText("Waiting");
    await expect(turn(1).getByTestId("note-column-held")).toHaveCount(0);
    await expect(turn(1).getByTestId("note-column-send-now")).toHaveCount(0);
    await expect(turn(1).getByTestId("note-column-edit")).toHaveCount(0);
    await expect(turn(1).getByTestId("note-column-discard")).toHaveCount(0);
    await expect(turn(1).getByTestId("note-column-copy-request")).toHaveCount(1);
    await expect(turn(2).getByTestId("note-column-held")).toBeVisible();
    await expect(turn(2).getByTestId("note-column-send-now").locator("kbd")).toHaveCount(1);
    expect(await requestsBegun()).toBe(0);

    const openedWhileGoing = await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const turns = await bridge.noteTurnsForMind(id);
      const conversations = await bridge.noteConversations();
      const convId = conversations[0]?.id ?? "";
      const secondId = turns[1]?.id ?? "";
      return bridge.editHeldInNote({
        conversationId: convId,
        turnId: secondId,
        clientId: "probe",
        edit: { kind: "open" },
      });
    }, mindId);
    expect(openedWhileGoing).toBe(false);

    // Capture stills in light and dark, English and Chinese, while Turn 1 is still preparing.
    await setAppearance("light");
    await capture(window, "send-now-early-en-light");
    await setAppearance("dark");
    await capture(window, "send-now-early-en-dark");
    await setLanguage(window, "zh-CN");
    await expect(turn(1).getByTestId("note-column-waiting")).toHaveText("等待中");
    await expect(turn(2).getByTestId("note-column-send-now")).toContainText("立即发送");
    await capture(window, "send-now-early-zh-CN-dark");
    await setAppearance("light");
    await capture(window, "send-now-early-zh-CN-light");
    await setLanguage(window, "en");

    // Release preflight into queue-step: Turn 2 is delivered into Turn 1's single run, then Turn 3 runs.
    await nextRun("queue-step");
    await writeFile(join(bin, "mode.preflight"), "1");
    await expect.poll(requestsBegun, { timeout: 20_000 }).toBe(1);
    await stepTo(1);
    await expect(turn(1).getByTestId("note-column-waiting")).toHaveCount(0);
    await stepTo(2);
    await expect
      .poll(() => outcomesOf(window, mindId), { timeout: 30_000 })
      .toEqual(["landed", "landed", "landed"]);
    await expect(turn(0).getByTestId("note-column-reply")).toHaveCount(0);
    await expect(turn(1).getByTestId("note-column-reply")).toContainText(
      "Answered: List the dates",
    );
    await expect(turn(2).getByTestId("note-column-reply")).toContainText(
      "Answered: What about the ramp?",
    );
    expect(await requestsBegun()).toBe(2);
  } finally {
    await app.close();
  }
});
