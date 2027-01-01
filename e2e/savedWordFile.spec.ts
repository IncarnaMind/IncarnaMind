import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { openFromAllByKey } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  fromConversationMenu,
  frontMind,
  launchApp,
  openConversationMenu,
  pathsOpened,
  pathsShown,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";
import { installProgram, programAt } from "./program";

/*
 * A Word file the User's own AI saves from a Note's conversation (#3751): its step names the file
 * and its kind, with Open and Show in Finder as Export's saved line offers them; once the file is
 * moved or deleted they say so where the card is, and a run stopped after the save keeps the card.
 * With the stand-in for Claude Code (no model, no key). Set INCARNAMIND_SCREENSHOTS to a folder to
 * also save screenshots.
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

async function shot(window: Page, name: string) {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await window.waitForTimeout(300);
  await window.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
}

const WORDS = {
  en: {
    folder: "Harbour",
    title: "Harbour brief",
    lines: [
      "The north quay holds 42 boats.",
      "The south quay holds 19 boats.",
      "The harbour office is open every day of the year.",
    ],
    ask: "Make this a Word file",
    reply:
      "I saved your note as a Word file, its sources as footnotes, in Documents › IncarnaMind.",
    gone: "Couldn’t open it: the file is no longer there; it was moved or deleted",
  },
  "zh-CN": {
    folder: "港口",
    title: "港口简报",
    lines: ["北码头停泊着四十二艘渔船。", "港务办公室全年每天开放。"],
    ask: "把这篇存成 Word 文件",
    reply: "已把这篇笔记存成 Word 文件，来源写成脚注，保存在“文稿 › IncarnaMind”中。",
    gone: "无法打开文件：这个文件已不在原处，它被移动或删除了",
  },
} as const;

/**
 * The app with the stand-in for Claude Code connected to a Folder with the survey, the Note
 * written there and in front, at 1440 × 900 in `language`; the stand-in's next run is `mode`.
 */
async function noteInFront(language: keyof typeof WORDS, mode: string) {
  const words = WORDS[language];
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: programAt(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    if (language === "zh-CN") await setLanguage(window, "zh-CN");
    await setWindowSize(app, window, 1440, 900);
    const survey = join(sources, "Harbour survey.md");
    await writeFile(
      survey,
      "# Harbour survey\n\nThe north quay holds 42 boats and the south quay holds 19 boats.\n",
    );
    const folderId = await window.evaluate(
      async ({ file, name }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const folder = await bridge.createLibraryGroup({ name, description: "" });
        await bridge.addDocuments([file], { groupId: folder.id });
        await bridge.setAgentsEnabled(true);
        await bridge.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [folder.id],
          propose: true,
        });
        return folder.id;
      },
      { file: survey, name: words.folder },
    );
    await expectReadyDocuments(window, 1);
    const mindId = await writeNote(
      window,
      words.title,
      words.lines.map((text) => ({ text })),
      { folderId },
    );
    await openFromAllByKey(window, `mind:${mindId}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
    await writeFile(join(bin, "mode"), mode);
    await writeFile(join(bin, "mode.reply"), words.reply);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type(words.ask);
    await window.keyboard.press("Enter");
    return { app, window, mindId, words, group };
  } catch (error) {
    await app.close();
    throw error;
  }
}

for (const language of ["en", "zh-CN"] as const) {
  test(`the Word file the AI saves opens and shows from its step, and says so once it is gone (${language})`, async () => {
    const { app, window, mindId, words, group } = await noteInFront(language, "word");
    try {
      await expect
        .poll(
          () =>
            window.evaluate(async (id) => {
              const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              return (await bridge.noteTurnsForMind(id)).at(-1)?.outcome ?? null;
            }, mindId),
          { timeout: 30_000 },
        )
        .toBe("landed");
      await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
      await fromConversationMenu(window, group, "conversation-move-left");

      // Its step names the file (without its .docx extension) and its kind, with Open and Show in Finder.
      const card = window.getByTestId("note-column-saved");
      await expect(card.locator(".note-column-made-title")).toHaveText(words.title);
      await expect(card.locator(".note-column-made-title")).not.toContainText(".docx");
      await expect(card.getByTestId("note-column-saved-kind")).toHaveText("Word");
      await shot(window, `saved-word-file-card-${language}`);
      await pointAndClick(window, card.getByTestId("note-column-saved-open"));
      await pointAndClick(window, card.getByTestId("note-column-saved-more"));
      await pointAndClick(window, card.getByTestId("note-column-saved-show"));
      await expect.poll(async () => (await pathsOpened(app)).length).toBe(1);
      const [saved] = await pathsOpened(app);
      expect(saved).toMatch(new RegExp(`${words.title}\\.docx$`));
      expect(await pathsShown(app)).toEqual([saved]);

      // Moved or deleted since: Open says so where the card is, and hands nothing to the system.
      await rm(saved ?? "");
      await pointAndClick(window, card.getByTestId("note-column-saved-open"));
      await expect(card.getByTestId("note-column-saved-problem")).toHaveText(words.gone);
      expect(await pathsOpened(app)).toHaveLength(1);
      await shot(window, `saved-word-file-gone-${language}`);
    } finally {
      await app.close();
    }
  });

  test(`the Word file the AI saved keeps its card once the User stops the run (${language})`, async () => {
    const { app, window, words, group } = await noteInFront(language, "word-wait");
    try {
      await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
      await fromConversationMenu(window, group, "conversation-move-left");
      const column = window.getByTestId("note-column");
      const card = column.getByTestId("note-column-saved");
      await expect(card).toContainText(words.title, { timeout: 30_000 });
      await pointAndClick(window, column.getByTestId("note-ask-stop"));
      await expect(column.getByTestId("note-column-interrupted")).toBeVisible();

      // The file was saved before the stop: its card stays, without .docx in the title, and still opens it.
      await expect(card.locator(".note-column-made-title")).toHaveText(words.title);
      await expect(card.locator(".note-column-made-title")).not.toContainText(".docx");
      await expect(card.getByTestId("note-column-saved-kind")).toHaveText("Word");
      await shot(window, `saved-word-file-stopped-${language}`);
      await pointAndClick(window, card.getByTestId("note-column-saved-open"));
      await expect.poll(async () => (await pathsOpened(app)).length).toBe(1);
      expect((await pathsOpened(app))[0]).toMatch(new RegExp(`${words.title}\\.docx$`));
    } finally {
      await app.close();
    }
  });
}

/** Single press at `aim` (no retry), then clicks `item` in the opened conversation menu (#3795). */
async function pressMoveAt(
  window: Page,
  aim: { x: number; y: number },
  item: "conversation-move-left" | "conversation-move-down",
) {
  await window.mouse.click(aim.x, aim.y);
  const target = window.getByTestId(item);
  await expect(target).toBeVisible();
  await pointAndClick(window, target);
}

async function boxOf(window: Page, selector: string) {
  const box = await window.locator(selector).first().boundingBox();
  if (!box) throw new Error(`Missing ${selector}`);
  return {
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
    top: Math.round(box.y),
    bottom: Math.round(box.y + box.height),
    height: Math.round(box.height),
  };
}

test("an upward conversation holds still under the pointer across the Word file hand-over and takes one press", async () => {
  const stepTo = (n: number) => writeFile(join(bin, "mode.step"), String(n));
  await stepTo(0);
  const { app, window, words, group } = await noteInFront("en", "word-wait-gated");
  try {
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    const panel = group.getByTestId("note-ask-panel");
    await expect(panel).toBeVisible();
    await expect(panel.locator(".note-column-bubble")).toBeVisible();

    await stepTo(1);
    await expect(panel).toContainText("Writing reply");
    const beforeHandOver = await boxOf(
      window,
      '[data-testid="note-ask-panel"] [data-testid="conversation-name"]',
    );
    const panelBefore = await boxOf(window, '[data-testid="note-ask-panel"]');

    // The pointer has to move without a pause until the measurement is taken: the panel lets go of
    // its height once POINTER_REST_MS pass without a move, and a busy machine makes any wait
    // between two moves longer than that (#1741).
    const tabs = window.locator('[role="tab"]');
    const tabsBefore = await tabs.count();
    let measured = false;
    const descendThroughApproachBand = async () => {
      let offset = 60;
      while (!measured) {
        await window.mouse.move(beforeHandOver.x, panelBefore.top - offset, { steps: 2 });
        offset = offset > 14 ? offset - 4 : 60;
      }
    };
    const nameOnceTabOpens = async () => {
      try {
        await stepTo(2);
        await expect(tabs).toHaveCount(tabsBefore + 1, { timeout: 15_000 });
        return await boxOf(
          window,
          '[data-testid="note-ask-panel"] [data-testid="conversation-name"]',
        );
      } finally {
        measured = true;
      }
    };
    await window.mouse.move(beforeHandOver.x, panelBefore.top - 60, { steps: 2 });
    const [duringHandOver] = await Promise.all([nameOnceTabOpens(), descendThroughApproachBand()]);
    expect(Math.abs(duringHandOver.top - beforeHandOver.top)).toBeLessThanOrEqual(1);

    // Pointer resting on the top row keeps holding past the body rest window: 0 px shift as its
    // Saved file card appears, card scrolls into view, and a single press moves to the left.
    await window.mouse.move(beforeHandOver.x, beforeHandOver.y, { steps: 1 });
    await window.waitForTimeout(650);
    await stepTo(3);
    const card = panel.getByTestId("note-column-saved");
    await expect(card).toContainText(words.title, { timeout: 15_000 });
    const afterCard = await boxOf(
      window,
      '[data-testid="note-ask-panel"] [data-testid="conversation-name"]',
    );
    expect(Math.abs(afterCard.top - beforeHandOver.top)).toBeLessThanOrEqual(1);

    const bodyBox = await boxOf(
      window,
      '[data-testid="note-ask-panel"] [data-testid="note-conversation-body"]',
    );
    const cardBox = await boxOf(
      window,
      '[data-testid="note-ask-panel"] [data-testid="note-column-saved"]',
    );
    expect(cardBox.top).toBeGreaterThanOrEqual(bodyBox.top - 1);
    expect(cardBox.bottom).toBeLessThanOrEqual(bodyBox.bottom + 1);

    await pressMoveAt(window, beforeHandOver, "conversation-move-left");
    const column = window.getByTestId("note-column");
    await expect(column).toBeVisible();
    await expect(column.getByTestId("note-column-saved")).toContainText(words.title);
  } finally {
    await app.close();
  }
});

test("an upward conversation holds while its menu is open or its top row has focus, and grows once unattended", async () => {
  const stepTo = (n: number) => writeFile(join(bin, "mode.step"), String(n));
  await stepTo(0);
  const { app, window, words, group } = await noteInFront("en", "word-wait-gated");
  try {
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    const panel = group.getByTestId("note-ask-panel");
    await expect(panel).toBeVisible();
    await stepTo(1);
    await expect(panel).toContainText("Writing reply");

    // Menu open with pointer moved far away: top row stays put and the card scrolls into view.
    await openConversationMenu(window, group);
    await window.mouse.move(10, 10, { steps: 4 });
    const headBefore = await boxOf(
      window,
      '[data-testid="note-ask-panel"] [data-testid="conversation-name"]',
    );
    const bodyBefore = await boxOf(
      window,
      '[data-testid="note-ask-panel"] [data-testid="note-conversation-body"]',
    );

    await stepTo(2);
    await expect(window.locator('[role="tab"]')).toHaveCount(2, { timeout: 15_000 });
    await stepTo(3);
    await expect(panel.getByTestId("note-column-saved")).toContainText(words.title, {
      timeout: 15_000,
    });
    const headWithMenu = await boxOf(
      window,
      '[data-testid="note-ask-panel"] [data-testid="conversation-name"]',
    );
    expect(Math.abs(headWithMenu.top - headBefore.top)).toBeLessThanOrEqual(1);
    const cardWithMenu = await boxOf(
      window,
      '[data-testid="note-ask-panel"] [data-testid="note-column-saved"]',
    );
    expect(cardWithMenu.top).toBeGreaterThanOrEqual(bodyBefore.top - 1);
    expect(cardWithMenu.bottom).toBeLessThanOrEqual(bodyBefore.bottom + 1);

    // Closing the menu leaves keyboard focus on the top row (pointer still away): stays held as
    // the reply lands, then releases to natural height once focus moves to the input.
    await window.keyboard.press("Escape");
    await expect(group.getByTestId("conversation-menu")).toBeHidden();
    await expect(panel.getByTestId("conversation-name")).toBeFocused();
    await stepTo(4);
    await expect(panel).toContainText(words.reply, { timeout: 15_000 });
    const headFocused = await boxOf(
      window,
      '[data-testid="note-ask-panel"] [data-testid="conversation-name"]',
    );
    expect(Math.abs(headFocused.top - headBefore.top)).toBeLessThanOrEqual(1);

    await group.getByTestId("note-ask-input").focus();
    await expect
      .poll(
        async () =>
          (
            await boxOf(
              window,
              '[data-testid="note-ask-panel"] [data-testid="note-conversation-body"]',
            )
          ).height,
      )
      .toBeGreaterThan(bodyBefore.height + 40);
  } finally {
    await app.close();
  }
});

test("a conversation at the left stays still across the Word file hand-over and moves back under the note cleanly", async () => {
  const stepTo = (n: number) => writeFile(join(bin, "mode.step"), String(n));
  await stepTo(0);
  const { app, window, words, group } = await noteInFront("en", "word-wait-gated");
  try {
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await fromConversationMenu(window, group, "conversation-move-left");
    const column = window.getByTestId("note-column");
    await expect(column).toBeVisible();

    await stepTo(1);
    await expect(column).toContainText("Writing reply");
    const beforeHandOver = await boxOf(
      window,
      '[data-testid="note-column"] [data-testid="conversation-name"]',
    );

    await stepTo(2);
    await expect(window.locator('[role="tab"]')).toHaveCount(2, { timeout: 15_000 });
    const duringHandOver = await boxOf(
      window,
      '[data-testid="note-column"] [data-testid="conversation-name"]',
    );
    expect(Math.abs(duringHandOver.top - beforeHandOver.top)).toBeLessThanOrEqual(1);

    await stepTo(3);
    await expect(column.getByTestId("note-column-saved")).toContainText(words.title, {
      timeout: 15_000,
    });
    const afterCard = await boxOf(
      window,
      '[data-testid="note-column"] [data-testid="conversation-name"]',
    );
    expect(Math.abs(afterCard.top - beforeHandOver.top)).toBeLessThanOrEqual(1);

    await pressMoveAt(window, beforeHandOver, "conversation-move-down");
    const panel = group.getByTestId("note-ask-panel");
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("note-column-saved")).toContainText(words.title);

    // Unattended (pointer far away, focus on input): the panel isn't held as the run ends, and
    // shows the reply whole. The reply streams in as it is written (#4100), so its end adds no
    // height to grow by.
    await window.mouse.move(10, 10, { steps: 4 });
    await group.getByTestId("note-ask-input").focus();
    await stepTo(4);
    await expect(panel).toContainText(words.reply, { timeout: 15_000 });
    await expect(panel).not.toHaveAttribute("data-held", "");
    const body = await boxOf(
      window,
      '[data-testid="note-ask-panel"] [data-testid="note-conversation-body"]',
    );
    const reply = await boxOf(
      window,
      '[data-testid="note-ask-panel"] [data-testid="note-column-reply"]',
    );
    expect(reply.bottom).toBeLessThanOrEqual(body.bottom + 1);
  } finally {
    await app.close();
  }
});

test("a pointer parked in the upward body lets go after the rest so the conversation grows naturally", async () => {
  const stepTo = (n: number) => writeFile(join(bin, "mode.step"), String(n));
  await stepTo(0);
  const { app, window, words, group } = await noteInFront("en", "word-wait-gated");
  try {
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    const panel = group.getByTestId("note-ask-panel");
    await expect(panel).toBeVisible();
    await stepTo(1);
    await expect(panel).toContainText("Writing reply");

    // Move pointer into the body (not the top row): holds while moving, then stays parked there.
    const bodyBefore = await boxOf(
      window,
      '[data-testid="note-ask-panel"] [data-testid="note-conversation-body"]',
    );
    await window.mouse.move(bodyBefore.x, bodyBefore.y, { steps: 4 });
    await expect(panel).toHaveAttribute("data-held", "");

    // Leaving the pointer parked in the body past the rest lets go so card + reply grow naturally,
    // the reply's words streamed in as they were written (#4100).
    await stepTo(2);
    await expect(window.locator('[role="tab"]')).toHaveCount(2, { timeout: 15_000 });
    await stepTo(3);
    await expect(panel.getByTestId("note-column-saved")).toContainText(words.title, {
      timeout: 15_000,
    });
    await stepTo(4);
    await expect(panel).toContainText(words.reply, { timeout: 15_000 });

    await expect(panel).not.toHaveAttribute("data-held", "");
    await expect
      .poll(
        async () =>
          (
            await boxOf(
              window,
              '[data-testid="note-ask-panel"] [data-testid="note-conversation-body"]',
            )
          ).height,
      )
      .toBeGreaterThan(bodyBefore.height + 40);
  } finally {
    await app.close();
  }
});
