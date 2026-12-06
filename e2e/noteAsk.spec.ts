import { chmod, mkdir, realpath, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  catchCopies,
  copied,
  createDataFolder,
  dismissChatSetup,
  expectInputRows,
  expectReadyDocuments,
  fromConversationMenu,
  frontMind,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
  urlsOpened,
  writeNote,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

/*
 * The input at a Note's foot (#3627): with no model set up and Claude Code connected, the User
 * selects words, says what to change and presses Return; the change lands in the Note at once,
 * with nothing opened or copied; the line above the input says what the AI is doing and then
 * what it did; Stop stops it; a failure says why; a connection that may only read is let to
 * propose changes in place; and the Note's conversation opens on request. A Node script stands
 * in for `claude`, reaching IncarnaMind only through the settings it was given.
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
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeClaudeCode.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "claude"), 0o755);
});
test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

/** What the stand-in does at its next start. */
const nextRun = (
  mode:
    | "change"
    | "outside"
    | "explain"
    | "wait"
    | "signed-out"
    | "write"
    | "write-flood"
    | "examples-check",
) => writeFile(join(bin, "mode"), mode);

async function shot(window: Page, name: string) {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await window.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
}

/** Each shot at 1440 wide in English and 900 wide in Chinese, then back to English. */
async function both(
  app: Parameters<typeof setWindowSize>[0],
  window: Page,
  name: string,
  zh: () => Promise<void>,
) {
  await shot(window, `${name}-en`);
  await setLanguage(window, "zh-CN");
  await setWindowSize(app, window, 900, 760);
  await zh();
  await shot(window, `${name}-zh-CN`);
  await setLanguage(window, "en");
  await setWindowSize(app, window, 1440, 900);
}

/** "Kestrel Bay" with its report, and Claude Code connected to it, allowed to propose changes. */
async function connected(window: Page): Promise<{ folderId: string; pairingId: string }> {
  const report = join(sources, "Annual report 2025.md");
  await writeFile(
    report,
    "# Annual report 2025\n\nIn 2025 the harbour handled 1,240 ship calls.\n",
  );
  const made = await window.evaluate(async (path) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
    await bridge.addDocuments([path], { groupId: folder.id });
    await bridge.setAgentsEnabled(true);
    const claude = await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    return { folderId: folder.id, pairingId: claude.pairing.id };
  }, report);
  await expectReadyDocuments(window, 1);
  return made;
}

async function open(window: Page, mindId: string) {
  await openFromAllByKey(window, `mind:${mindId}`);
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

/** Selects `words` in the paragraph that holds them, with the mouse. */
const selectIn = (window: Page, words: string) =>
  slideSelect(window, frontMind(window).locator("p", { hasText: words }).first(), words);

const FIRST = "The harbour handled 1,240 ship calls in 2025.";
const SECOND = "Harbour pilots went on strike in July.";

test("a request at a Note's foot changes the selected words at once, says what it does, stops, fails with a line, lets a read-only agent propose, and keeps the conversation", async () => {
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await catchCopies(window);
    await setWindowSize(app, window, 1440, 900);
    const { folderId, pairingId } = await connected(window);
    const mindId = await writeNote(window, "Harbour notes", [{ text: FIRST }, { text: SECOND }], {
      folderId,
    });
    await open(window, mindId);
    const box = window.locator('[data-testid="tab-group"][data-focused] [data-testid="note-ask"]');
    const input = box.getByTestId("note-ask-input");
    const pill = box.getByTestId("note-ask-pill");
    const problem = box.getByTestId("note-ask-problem");
    const words = box.getByTestId("note-ask-pill-open");
    // Show conversation sits in the Note's tab strip, beside its menu (#3765).
    const toggle = window.locator(
      '[data-testid="tab-group"][data-focused] [data-testid="note-ask-conversation-toggle"]',
    );
    const send = async (words: string) => {
      await pointAndClick(window, input);
      await window.keyboard.type(words);
      await window.keyboard.press("Enter");
    };

    // The Note has its own input, where the pill would have asked: one placeholder for a question
    // and a change (#3765).
    await expect(input).toHaveAttribute("placeholder", "Ask, or describe a change…");
    await expect(window.getByTestId("own-ai-pill")).toHaveCount(0);
    await both(app, window, "note-ask-input", async () => {
      await expect(input).toHaveAttribute("placeholder", "提问，或描述要做的修改…");
    });

    // Words selected and a change asked: it lands at once, in them alone, nothing opened or copied.
    await selectIn(window, "ship calls in 2025.");
    await expect(box.getByTestId("note-ask-quote")).toContainText("ship calls in 2025.");
    await nextRun("change");
    await send("Put these in capitals");
    // The line, in the box's top row, says it in the AI's own words, with Undo at its end; the
    // Note marks what changed, with its own Undo.
    await expect(pill).toHaveAttribute("data-state", "landed");
    await expect(words).toHaveText("Put the selected words in capitals.");
    const undo = box.getByTestId("note-ask-undo");
    await expect(undo).toHaveText("Undo");
    // The line's words start where the input row's do, and the top row's last control, the fold,
    // ends where Send ends: one box, its two rows on one pair of edges.
    const edges = await box.evaluate((element) => {
      const of = (id: string) =>
        element.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect() ?? null;
      const row = element.querySelector('[data-testid="note-ask-row"]');
      const [line, send, fold] = [
        of("note-ask-pill"),
        of("note-ask-send"),
        of("note-ask-handle-toggle"),
      ];
      if (!row || !line || !send || !fold) return null;
      const start =
        row.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(row).paddingLeft);
      return { left: line.left - start, right: send.right - fold.right };
    });
    expect(Math.abs(edges?.left ?? 99)).toBeLessThanOrEqual(1);
    expect(Math.abs(edges?.right ?? 99)).toBeLessThanOrEqual(1);
    await expect(frontMind(window)).toContainText("The harbour handled 1,240 SHIP CALLS IN 2025.");
    await expect(frontMind(window)).toContainText(SECOND);
    expect(await urlsOpened(app)).toEqual([]);
    expect(await copied(window)).toBe("");
    await both(app, window, "note-ask-done", async () => {
      await expect(undo).toHaveText("撤销");
    });
    await pointAndClick(window, undo);
    await expect(frontMind(window)).toContainText("The harbour handled 1,240 ship calls in 2025.");
    await expect(undo).toHaveCount(0);

    // While it works: the pill says what it is doing, in its own words, and counts the seconds;
    // Send is Stop, which stops it at once and leaves nothing behind.
    await nextRun("wait");
    await send("Make it shorter");
    await expect(pill).toHaveAttribute("data-state", "working");
    await expect(box.getByTestId("note-ask-pill-text")).toHaveText("Writing reply");
    await expect(box.getByTestId("note-ask-seconds")).toHaveText(/^\d+s$/, { timeout: 10_000 });
    const stop = box.getByTestId("note-ask-stop");
    await expect(stop).toBeVisible();
    await both(app, window, "note-ask-working", async () => {
      await expect(stop).toHaveAttribute("aria-label", "停止");
    });
    await pointAndClick(window, stop);
    await expect(pill).toHaveCount(0);

    // A failure says why in one line, with what to do; the words wait in the input.
    await nextRun("signed-out");
    const signedOutAt = new Date(Date.now() + 2000);
    await utimes(join(bin, "claude"), signedOutAt, signedOutAt);
    await send("Make it shorter");
    await expect(problem).toHaveText("Claude Code isn’t signed in on this computer. · Sign in");
    await expect(input).toHaveValue("Make it shorter");
    await both(app, window, "note-ask-failure", async () => {
      await expect(problem).toHaveText("Claude Code 尚未在这台电脑上登录。· 登录");
    });

    // An explanation answers where the User asked, and changes nothing.
    await nextRun("explain");
    await input.fill("");
    await send("What does this count?");
    await expect(pill).toHaveText("It counts the ship calls the harbour handled in 2025.");
    // Pressed, the line opens the conversation upward in the box, at that reply: the reply is in
    // one place at a time, and the top row keeps only what the conversation doesn't show.
    await expect(toggle).toHaveAttribute("aria-label", "Show conversation");
    await pointAndClick(window, words);
    const conversation = box.getByTestId("note-ask-panel");
    await expect(conversation.getByTestId("note-column-turn")).toHaveCount(4);
    await expect(conversation.getByTestId("note-column-turn").last()).toContainText(
      "It counts the ship calls the harbour handled in 2025.",
    );
    await expect(conversation).toContainText("Put these in capitals");
    await expect(pill).toHaveCount(0);
    // The keyboard is in the input, where the next request is typed.
    await expect(input).toBeFocused();
    await expect(toggle).toHaveAttribute("aria-label", "Hide conversation");
    await both(app, window, "note-ask-conversation", async () => {
      await expect(toggle).toHaveAttribute("aria-label", "隐藏对话");
    });
    await pointAndClick(window, toggle);
    await expect(conversation).toHaveCount(0);
    await expect(pill).toHaveText("It counts the ship calls the harbour handled in 2025.");

    // A connection that may only read is let to propose changes here, and the request goes again.
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.updateAgent(id, { propose: false });
    }, pairingId);
    await selectIn(window, "in July.");
    await nextRun("change");
    await send("Put these in capitals");
    await expect(problem).toContainText("Claude Code may only read. Let it propose changes?");
    await expect(box.getByTestId("note-ask-allow")).toHaveText("Allow");
    await both(app, window, "note-ask-permission", async () => {
      await expect(problem).toContainText("Claude Code 只能读取。允许它提出修改吗？");
    });
    await pointAndClick(window, box.getByTestId("note-ask-allow"));
    await expect(words).toHaveText("Put the selected words in capitals.");
    await expect(frontMind(window)).toContainText("Harbour pilots went on strike IN JULY.");
    const propose = await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.getAgents()).pairings.find((each) => each.id === id)?.propose;
    }, pairingId);
    expect(propose).toBe(true);

    // A change beyond the words selected waits for the User, its bar clear of the input.
    await selectIn(window, "strike");
    await nextRun("outside");
    await send("Put these in capitals");
    // One waiting change decides on the change itself: no pill Accept all, no top line, no foot bar.
    await expect(pill).toContainText("Put the selected words in capitals.");
    await expect(box.getByTestId("note-ask-accept-all")).toHaveCount(0);
    await expect(window.getByTestId("proposals-bar")).toHaveCount(0);
    await expect(window.getByTestId("changes-foot-bar")).toHaveCount(0);
    await pointAndClick(window, frontMind(window).locator("ins[data-proposal-id]").first());
    const bar = window.getByTestId("change-bar");
    const clearOfInput = async () => {
      await expect(bar).toBeVisible();
      const [barBox, inputBox] = [await bar.boundingBox(), await box.boundingBox()];
      expect((barBox?.y ?? 0) + (barBox?.height ?? 0)).toBeLessThanOrEqual(inputBox?.y ?? 0);
    };
    await clearOfInput();
    await both(app, window, "note-ask-waiting", async () => {
      await expect(bar.getByTestId("change-accept")).toHaveText("接受");
      await expect(bar.getByTestId("change-reject")).toHaveText("拒绝");
      await clearOfInput();
    });
    await pointAndClick(window, bar.getByTestId("change-accept"));
    await expect(frontMind(window).locator("ins[data-proposal-id]")).toHaveCount(0);
    await expect(frontMind(window)).toContainText("HARBOUR PILOTS WENT ON STRIKE IN JULY.");
    await expect(bar).toHaveCount(0);

    // A Note it wrote opens from the line's end, in one press.
    await nextRun("write");
    await send("Write this up as a new note");
    await expect(words).toHaveText("I wrote a new note, “Ferry summary”, from this one.");
    const openIt = box.getByTestId("note-ask-open");
    await expect(openIt).toHaveText("Open “Ferry summary”");
    await both(app, window, "note-ask-wrote", async () => {
      await expect(openIt).toHaveText("打开“Ferry summary”");
    });
    await pointAndClick(window, openIt);
    await expect(frontMind(window)).toContainText("The harbour handled 1,240 ship calls in 2025.");
    await expect(frontMind(window)).not.toContainText(SECOND);

    // One that wrote its Note and then said more than a run may keep was stopped: the line says
    // so, and that what it wrote stays, with the Note it wrote at its end (#3955).
    await nextRun("write-flood");
    await send("Write this up as a new note");
    await expect(pill).toHaveAttribute("data-state", "landed", { timeout: 30_000 });
    await expect(words).toHaveText(
      "Claude Code wrote more than IncarnaMind keeps for one request, so it stopped. What it did before that is kept.",
    );
    await expect(openIt).toHaveText("Open “Ferry summary”");
    await both(app, window, "note-ask-kept", async () => {
      await expect(words).toHaveText(
        "Claude Code 写出的内容超过了 IncarnaMind 为一次请求保留的上限，已停止。在此之前完成的内容都已保留。",
      );
    });
  } finally {
    await app.close();
  }
});

const LONG_TITLE =
  "Harbour interviews: what the pilots, the deckhands and the commuters said about the 07:40 crossing";

/** Whether `name` shows cut short, its end given way to an ellipsis. */
const cutShort = (name: Locator) =>
  name.evaluate((element) => element.scrollWidth > element.clientWidth);

// protects=the Note's input gives the words and Send a row of their own, with the Note, the model and the mode on one row under them, at the Note's foot at 1440 and 900, with a selection and in the column, in English and Chinese, with a title long enough to be cut; while the request runs in another Note, its chip shows "Working in" and the start of that Note's name (#3900); fails_when=anything else joins the words' row, the row under them wraps, Send leaves the words' row, the model's name gives way before the Note's, or the working chip loses the Note's name while the model's name stays
test("the words and Send have a row of their own in the Note's input, the Note, the model and the mode one row under them, wherever the box is and whatever the Note's title", async () => {
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const { folderId } = await connected(window);
    const mindId = await writeNote(window, LONG_TITLE, [{ text: FIRST }, { text: SECOND }], {
      folderId,
    });
    const otherId = await writeNote(window, "Ferry timetable", [{ text: "Boats leave hourly." }], {
      folderId,
    });
    await open(window, mindId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const box = group.getByTestId("note-ask-box");
    const send = async (words: string) => {
      await pointAndClick(window, window.getByTestId("note-ask-input"));
      await window.keyboard.type(words);
      await window.keyboard.press("Enter");
    };

    // At rest the box is two rows: the words and Send, and the Note's chip under them.
    await expect(box.getByTestId("note-ask-top")).toHaveCount(0);
    await expectInputRows(box);

    // A request's run brings the model and the mode; while the next runs, its line is the top row
    // and Stop stays at the words' end, the long title cut short and the model's name whole.
    await nextRun("explain");
    await send("What does this count?");
    await expect(box.getByTestId("note-ask-mode-choice")).toHaveText("Asks first");
    await expect(box.getByTestId("note-ask-model")).toHaveText("Sonnet 5.5");
    await nextRun("wait");
    await send("Make it shorter");
    await expect(box.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "working");
    const chip = box.getByTestId("note-ask-note-chip").locator(".truncate");
    const model = box.getByTestId("note-ask-model").locator(".note-ask-model-name");
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      await expect(box.getByTestId("note-ask-mode-choice")).toHaveText(
        language === "en" ? "Asks first" : "先询问",
      );
      for (const [width, height] of [
        [1440, 900],
        [900, 760],
      ] as const) {
        await setWindowSize(app, window, width, height);
        await expect(box.getByTestId("note-ask-stop")).toBeVisible();
        await expectInputRows(box);
        expect(await cutShort(chip), `${language} ${width}: the title gives way`).toBe(true);
        expect(await cutShort(model), `${language} ${width}: the model whole`).toBe(false);
        await shot(window, `note-ask-rows-running-${language}-${width}`);
      }
    }
    await pointAndClick(window, box.getByTestId("note-ask-stop"));
    await expect(box.getByTestId("note-ask-pill")).toHaveCount(0);

    // A selection's quote, with its ×, takes the chip's place on the same row.
    await selectIn(window, "in July.");
    await expect(box.getByTestId("note-ask-quote")).toContainText("in July.");
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      await expectInputRows(box);
      await shot(window, `note-ask-rows-quote-${language}-900`);
    }
    await pointAndClick(window, box.getByTestId("note-ask-quote-remove"));
    await expect(box.getByTestId("note-ask-quote")).toHaveCount(0);

    // The same rows in the conversation's column, while a request runs there.
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1440, 900);
    await pointAndClick(window, box.getByTestId("note-ask-handle-toggle"));
    await fromConversationMenu(window, box.getByTestId("note-ask-panel"), "conversation-move-left");
    const column = window.getByTestId("note-column").getByTestId("note-ask-box");
    await expect(column).toBeVisible();
    await nextRun("wait");
    await send("Make it shorter");
    await expect(column.getByTestId("note-ask-stop")).toBeVisible();
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      await expectInputRows(column);
      expect(await cutShort(column.getByTestId("note-ask-note-chip").locator(".truncate"))).toBe(
        true,
      );
      await shot(window, `note-ask-rows-column-${language}-1440`);
    }

    // Another Note shown while it runs: the chip says where the request runs, the start of that
    // Note's name kept in sight, in the column and back at the Note's foot at 900.
    await open(window, otherId);
    for (const [width, height] of [
      [1440, 900],
      [900, 760],
    ] as const) {
      await setWindowSize(app, window, width, height);
      const shown = width === 1440 ? column : group.getByTestId("note-ask-box");
      await expect(shown).toBeVisible();
      for (const language of ["en", "zh-CN"] as const) {
        await setLanguage(window, language);
        await expect(shown.getByTestId("note-ask-working-note")).toContainText(
          language === "en" ? `Working in “${LONG_TITLE}”` : `正在处理“${LONG_TITLE}”`,
        );
        await expectInputRows(shown);
        await shot(window, `note-ask-rows-working-${language}-${width}`);
      }
    }
    await pointAndClick(window, group.getByTestId("note-ask-stop"));
  } finally {
    await app.close();
  }
});

test("with only built-in examples, the sidebar count is 0 and the AI receives examplesNote with zero visible Documents and Passages in English and Chinese (#3918)", async () => {
  test.setTimeout(90_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    examples: true,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.createExamples();
      await bridge.setAgentsEnabled(true);
      await bridge.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: ["all"],
        propose: true,
      });
    });
    for (const language of ["en", "zh-CN"] as const) {
      if (language === "zh-CN") await setLanguage(window, "zh-CN");
      const mindId = await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await bridge.createMind({})).id;
      });
      await openFromAllByKey(window, `mind:${mindId}`);
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
      await expect
        .poll(() =>
          window.evaluate(async () => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const examples = await bridge.getExamples();
            const exampleFolder = examples?.linkedFolderId ?? null;
            return (await bridge.listDocuments()).filter(
              (each) => exampleFolder === null || each.linkedFolderId !== exampleFolder,
            ).length;
          }),
        )
        .toBe(0);
      const group = window.locator('[data-testid="tab-group"][data-focused]');
      await nextRun("examples-check");
      await pointAndClick(window, group.getByTestId("note-ask-input"));
      await window.keyboard.type(
        language === "zh-CN" ? "总结一下资料库里的文档" : "Summarise my Library",
      );
      await window.keyboard.press("Enter");
      const pill = group.getByTestId("note-ask-pill");
      await expect(pill).toHaveAttribute("data-state", "landed", { timeout: 20_000 });
      await expect(group.getByTestId("note-ask-pill-open")).toContainText(
        language === "zh-CN"
          ? "资料库里有自带的示例文档，但只在示例笔记内共享。"
          : "Built-in example Documents are in the Library, but only shared inside the example note.",
      );
      await expect(group.getByTestId("note-ask-pill-open")).toContainText(
        language === "zh-CN" ? "可见 0 个，命中 0 段" : "0 visible, 0 passages",
      );
    }
  } finally {
    await app.close();
  }
});
