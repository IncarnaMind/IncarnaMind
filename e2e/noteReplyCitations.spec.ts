/**
 * Note-input replies answering from the User's Documents (#3889):
 * 1. A Document reply carries live Citation chips (clicking opens its Passage); a not-found quote
 *    shows as not found on its chip and is never silently dropped.
 * 2. Nothing runs unpressed (ADR-0032): the foot line and opened reply carry the same Check button
 *    as a Note ("Check N"), and pressing it checks the reply's claims through the User's own AI
 *    (with NO built-in model set up), landing inline ClaimMarks and read-only ClaimCards.
 * 3. "Put it in the Note" writes the reply into the Note as written-in AI text with Citations,
 *    the applied-edit line, and one-step Undo — unchecked leaves the Note showing "Check N";
 *    checked carries its ClaimCheck marks directly into the Note.
 * 4. Non-Document replies ("hey" / "你好") show no Citations, no Check button, and no "Put it in
 *    the Note".
 */

import { chmod, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  acceptPlainTextKeys,
  capture,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  motionSettled,
  noteCheck,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  sidebarFolder,
  writeNote,
} from "./app";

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

const nextRun = (mode: string) => writeFile(join(bin, "mode"), mode);

const EN_DOCS: [string, string][] = [
  [
    "Ferry interview 1 – deckhand",
    "Interview with a deckhand on the Kestrel Bay ferry crossing, 3 October 2025.\n\nThe 07:40 crossing leaves late most weeks. Loading the freight vans takes too long.",
  ],
  [
    "Ferry interview 2 – harbour master",
    "Interview with the Kestrel Bay harbour master, 6 October 2025.\n\nThe single ramp at Kestrel Bay is the bottleneck on the early crossing. A second ramp is in the harbour plan for 2027.",
  ],
];

const ZH_DOCS: [string, string][] = [
  [
    "渡轮访谈 1 – 船员",
    "2025 年 10 月 3 日隼湾渡轮船员访谈。\n\n07:40 班次多数工作日会晚点。装运货运厢车耗时过长。",
  ],
  [
    "渡轮访谈 2 – 港务长",
    "2025 年 10 月 6 日隼湾港务长访谈。\n\n隼湾的单坡道是早班渡轮的瓶颈。港口计划在 2027 年建成第二座坡道。",
  ],
];

async function connectDocs(
  window: Page,
  folderName: string,
  docs: [string, string][],
): Promise<string> {
  const paths: string[] = [];
  for (const [name, text] of docs) {
    const path = join(sources, `${name}.md`);
    await writeFile(path, `# ${name}\n\n${text}\n`);
    paths.push(path);
  }
  const folderId = await window.evaluate(
    async ({ files, name }) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await bridge.createLibraryGroup({ name, description: "" });
      await bridge.addDocuments(files, { groupId: folder.id });
      await bridge.setAgentsEnabled(true);
      await bridge.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });
      return folder.id;
    },
    { files: paths, name: folderName },
  );
  await expectReadyDocuments(window, docs.length);
  return folderId;
}

async function openMind(window: Page, folderName: string, mindId: string) {
  const folderRow = sidebarFolder(window, folderName).getByTestId("folder-row");
  if ((await folderRow.getAttribute("aria-expanded")) !== "true") {
    await pointAndClick(window, folderRow);
  }
  await pointAndClick(
    window,
    window.locator(`[data-testid="mind-row"][data-mind-id="${mindId}"]`).first(),
  );
  await expect(frontMind(window)).toHaveAttribute("data-mind-id", mindId);
}

const outcomesOf = (window: Page, mindId: string) =>
  window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.noteTurnsForMind(id)).map((turn) => turn.outcome);
  }, mindId);

async function waitTurnEnded(window: Page, mindId: string, before: number) {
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

test("English: Document reply carries Citations (including not-found), checks on press with read-only ClaimCard, puts unchecked & checked replies in the Note with Undo, and stays clean for non-Document replies", async () => {
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const folderId = await connectDocs(window, "Kestrel Bay", EN_DOCS);
    const mindId = await writeNote(
      window,
      "Harbour notes",
      [{ text: "Draft notes for the quarterly review." }],
      { folderId },
    );
    await openMind(window, "Kestrel Bay", mindId);

    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const handle = group.getByTestId("note-ask-handle-toggle");
    const panelToggle = group.getByTestId("note-ask-conversation-toggle");
    const panel = group.getByTestId("note-ask-panel");

    // 1. Non-Document reply ("hey"): no Citations, no Check button, no Put it in the Note.
    await nextRun("plain-greeting");
    let before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, input);
    await window.keyboard.type("hey");
    await window.keyboard.press("Enter");
    await waitTurnEnded(window, mindId, before);
    await expect(group.getByTestId("note-ask-pill").getByTestId("reply-check")).toHaveCount(0);
    await pointAndClick(window, handle);
    await expect(panel).toBeVisible();
    const greetingTurn = panel.getByTestId("note-column-turn").last();
    await expect(greetingTurn.getByTestId("citation-chip")).toHaveCount(0);
    await expect(greetingTurn.getByTestId("reply-check")).toHaveCount(0);
    await expect(greetingTurn.getByTestId("note-column-put-in-note")).toHaveCount(0);
    await motionSettled(window);
    await capture(window, "3889-non-doc-reply-en-1440");
    // Fold back down so the next reply shows the foot line first.
    await pointAndClick(window, panelToggle);
    await expect(panel).toHaveCount(0);

    // 2. Cited reply with a not-found inline quote: never silently dropped, shows amber not-found chip.
    await nextRun("cited-reply-bad");
    before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, input);
    await window.keyboard.type("Check Sunday crossings too");
    await window.keyboard.press("Enter");
    await waitTurnEnded(window, mindId, before);
    await pointAndClick(window, handle);
    await expect(panel).toBeVisible();
    const badTurn = panel.getByTestId("note-column-turn").last();
    await expect(badTurn.locator('[data-testid="citation-chip"][data-check="found"]')).toHaveCount(
      1,
    );
    await expect(
      badTurn.locator('[data-testid="citation-chip"][data-check="not-found"]'),
    ).toHaveCount(1);
    await motionSettled(window);
    await capture(window, "3889-not-found-chip-en-1440");
    await pointAndClick(window, panelToggle);
    await expect(panel).toHaveCount(0);

    // 3. Cited Document reply: folded foot line shows "Check 2" (nothing checked automatically).
    await nextRun("cited-reply");
    before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, input);
    await window.keyboard.type(
      "Why does the early ferry run late and when is the second ramp due?",
    );
    await window.keyboard.press("Enter");
    await waitTurnEnded(window, mindId, before);
    await expect(group.getByTestId("note-ask-pill").getByTestId("reply-check")).toHaveCount(0);
    await motionSettled(window);
    await capture(window, "3889-foot-line-check-en-1440");

    // Open upward panel: shows found Citations, "Check 2", and "Put it in the Note".
    await pointAndClick(window, handle);
    await expect(panel).toBeVisible();
    const citedTurn = panel.getByTestId("note-column-turn").last();
    await expect(
      citedTurn.locator('[data-testid="citation-chip"][data-check="found"]'),
    ).toHaveCount(2);
    const replyCheckBtn = citedTurn.getByTestId("reply-check").getByTestId("note-check");
    await expect(replyCheckBtn).toHaveAttribute("data-state", "check");
    await expect(replyCheckBtn.locator(".note-check-count")).toHaveText("2");
    const putBtn = citedTurn.getByTestId("note-column-put-in-note");
    await expect(putBtn).toHaveText("Put it in the note");
    await motionSettled(window);
    await capture(window, "3889-opened-unchecked-en-1440");

    // Click a found Citation chip: opens the cited Document beside the Note.
    await pointAndClick(
      window,
      citedTurn.locator('[data-testid="citation-chip"][data-check="found"]').first(),
    );
    await expect(window.locator('[data-testid="tab-group"]')).toHaveCount(2, { timeout: 10_000 });
    // Close the opened Document tab so the Note's tab group is focused again and the reply stays visible.
    await pointAndClick(
      window,
      window.getByTestId("document-tab").locator('[data-testid="tab-close"]').first(),
    );
    await expect(window.locator('[data-testid="tab-group"]')).toHaveCount(1);
    if ((await panel.count()) === 0) {
      await pointAndClick(window, handle);
      await expect(panel).toBeVisible();
    }

    // 4. "Put it in the Note" BEFORE checking: inserts text + Citations with applied-edit line & Undo,
    //    folds the upward panel, and Note's Check counts the new sentences.
    await pointAndClick(
      window,
      panel.getByTestId("note-column-turn").last().getByTestId("note-column-put-in-note"),
    );
    await expect(panel).toHaveCount(0);
    const editor = frontMind(window).locator(".ProseMirror");
    await expect(editor).toContainText("07:40 crossing leaves late most weeks");
    await expect(editor.locator('[data-testid="citation-chip"]')).toHaveCount(2);
    await expect(frontMind(window).getByTestId("applied-line")).toBeVisible();
    await expect(noteCheck(group)).toHaveAttribute("data-state", "check");
    await expect(noteCheck(group).locator(".note-check-count")).toHaveText("3");
    // Press Undo on the applied-edit line: removes the inserted reply in one step.
    await pointAndClick(window, frontMind(window).getByTestId("applied-undo"));
    await expect(editor).not.toContainText("07:40 crossing leaves late most weeks");
    await expect(editor.locator('[data-testid="citation-chip"]')).toHaveCount(0);

    // 5. Open the reply and press "Check 2" -> runs through User's own AI (NO built-in model set up!)
    //    -> lands "1 needs a look" with inline ClaimMarks and read-only ClaimCard.
    await nextRun("check-reply-mixed");
    await pointAndClick(window, handle);
    await expect(panel).toBeVisible();
    const checkedTurn = panel.getByTestId("note-column-turn").last();
    const openedCheck = checkedTurn.getByTestId("reply-check").getByTestId("note-check");
    await pointAndClick(window, openedCheck);
    await expect(openedCheck).toHaveAttribute("data-state", "look", { timeout: 20_000 });
    await expect(openedCheck).toContainText("1 needs a look");
    const mark = checkedTurn.locator('[data-testid="claim-mark"][data-check="contradicted"]');
    await expect(mark).toBeVisible({ timeout: 10_000 });
    await pointAndClick(window, mark);
    const claimCard = window.getByTestId("claim-card");
    await expect(claimCard).toBeVisible();
    await expect(claimCard).toContainText("2027, not 2029");
    // Read-only card inside a reply must not offer Note-editing actions.
    await expect(claimCard.getByTestId("claim-accept-change")).toHaveCount(0);
    await expect(claimCard.getByTestId("claim-keep")).toHaveCount(0);
    await expect(claimCard.getByTestId("sign-off-toggle")).toHaveCount(0);
    await motionSettled(window);
    await capture(window, "3889-checked-claim-card-en-1440");
    // The reply's own card, the same card every item's Check opens (#4170).
    await window.keyboard.press("Escape");
    await pointAndClick(window, openedCheck);
    const replyCard = window.getByTestId("reply-check-card");
    await expect(replyCard).toBeVisible();
    await motionSettled(window);
    await capture(window, "4170-reply-card-en-1440");
    await window.keyboard.press("Escape");
    await expect(replyCard).toHaveCount(0);
    await pointAndClick(window, mark);
    await expect(claimCard).toBeVisible();

    // Narrow viewport (900x760) check for visual layout inspection.
    await setWindowSize(app, window, 900, 760);
    await motionSettled(window);
    await capture(window, "3889-checked-claim-card-en-900");
    await window.mouse.move(10, 10);
    await window.keyboard.press("Escape");
    await expect(claimCard).toHaveCount(0);
    await setWindowSize(app, window, 1440, 900);
    await motionSettled(window);

    // 6. "Put it in the Note" AFTER checking: carries Citations AND ClaimCheck marks straight into the Note!
    await pointAndClick(window, checkedTurn.getByTestId("note-column-put-in-note"));
    await expect(panel).toHaveCount(0);
    await expect(editor).toContainText("07:40 crossing leaves late most weeks");
    await expect(editor.locator('[data-testid="citation-chip"]')).toHaveCount(2);
    await expect(
      frontMind(window).locator('[data-testid="claim-mark"][data-check="contradicted"]'),
    ).toBeVisible({ timeout: 10_000 });
    await expect(frontMind(window).getByTestId("applied-line")).toBeVisible();
    await motionSettled(window);
    await capture(window, "3889-put-checked-in-note-en-1440");

    // Undo removes both text, Citations, and carried ClaimCheck marks cleanly in one step.
    await pointAndClick(window, frontMind(window).getByTestId("applied-undo"));
    await expect(editor).not.toContainText("07:40 crossing leaves late most weeks");
    await expect(frontMind(window).locator('[data-testid="claim-mark"]')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("Simplified Chinese (zh-CN): cited reply, on-press Check, read-only ClaimCard, Put it in the Note, and non-Document reply", async () => {
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setLanguage(window, "zh-CN");
    await setWindowSize(app, window, 1440, 900);
    const folderId = await connectDocs(window, "隼湾项目", ZH_DOCS);
    const mindId = await writeNote(window, "隼湾笔记", [{ text: "季度汇报草稿。" }], {
      folderId,
    });
    await openMind(window, "隼湾项目", mindId);

    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const handle = group.getByTestId("note-ask-handle-toggle");
    const panel = group.getByTestId("note-ask-panel");

    // 1. Non-Document greeting in Chinese: no Check, no Put in Note.
    await nextRun("plain-greeting");
    let before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, input);
    await window.keyboard.type("你好");
    await window.keyboard.press("Enter");
    await waitTurnEnded(window, mindId, before);
    await expect(group.getByTestId("note-ask-pill").getByTestId("reply-check")).toHaveCount(0);

    // 2. Cited Document reply in Chinese: foot line shows "核对 2", opened reply shows "放入笔记".
    await nextRun("cited-reply");
    before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, input);
    await window.keyboard.type("早班渡轮为何晚点，第二座坡道何时完工？");
    await window.keyboard.press("Enter");
    await waitTurnEnded(window, mindId, before);
    await expect(group.getByTestId("note-ask-pill").getByTestId("reply-check")).toHaveCount(0);

    await pointAndClick(window, handle);
    await expect(panel).toBeVisible();
    const citedTurn = panel.getByTestId("note-column-turn").last();
    await expect(
      citedTurn.locator('[data-testid="citation-chip"][data-check="found"]'),
    ).toHaveCount(2);
    await expect(citedTurn.getByTestId("note-column-put-in-note")).toHaveText("放入笔记");
    await motionSettled(window);
    await capture(window, "3889-opened-unchecked-zh-1440");

    // 3. Press Check inside the opened reply -> lands "需要留意 1 处", ClaimMark + ClaimCard in Chinese.
    await nextRun("check-reply-mixed");
    const replyCheckBtn = citedTurn.getByTestId("reply-check").getByTestId("note-check");
    await pointAndClick(window, replyCheckBtn);
    await expect(replyCheckBtn).toHaveAttribute("data-state", "look", { timeout: 20_000 });
    await expect(replyCheckBtn).toContainText("需要留意 1 处");

    const mark = citedTurn.locator('[data-testid="claim-mark"][data-check="contradicted"]');
    await expect(mark).toBeVisible({ timeout: 10_000 });
    await expect(
      citedTurn.locator('[data-testid="claim-mark"][data-check="supported"]'),
    ).toHaveCount(1);
    await pointAndClick(window, mark);
    const claimCard = window.getByTestId("claim-card");
    await expect(claimCard).toBeVisible();
    await expect(claimCard).toContainText("2027 年建成");
    await motionSettled(window);
    await capture(window, "3889-checked-claim-card-zh-1440");
    await window.keyboard.press("Escape");
    await pointAndClick(window, replyCheckBtn);
    const replyCard = window.getByTestId("reply-check-card");
    await expect(replyCard).toBeVisible();
    await motionSettled(window);
    await capture(window, "4170-reply-card-zh-1440");
    await window.keyboard.press("Escape");
    await expect(replyCard).toHaveCount(0);
    await pointAndClick(window, mark);
    await expect(claimCard).toBeVisible();

    await setWindowSize(app, window, 900, 760);
    await motionSettled(window);
    await capture(window, "3889-checked-claim-card-zh-900");
    await window.mouse.move(10, 10);
    await window.keyboard.press("Escape");
    await expect(claimCard).toHaveCount(0);
    await setWindowSize(app, window, 1440, 900);
    await motionSettled(window);

    // 4. "放入笔记" writes checked reply with Citations & ClaimCheck marks into the Note + Undo.
    await pointAndClick(window, citedTurn.getByTestId("note-column-put-in-note"));
    await expect(panel).toHaveCount(0);
    const editor = frontMind(window).locator(".ProseMirror");
    await expect(editor).toContainText("07:40 班次多数工作日会晚点");
    await expect(editor.locator('[data-testid="citation-chip"]')).toHaveCount(2);
    await expect(
      frontMind(window).locator('[data-testid="claim-mark"][data-check="contradicted"]'),
    ).toBeVisible({ timeout: 10_000 });
    await expect(
      frontMind(window).locator('[data-testid="claim-mark"][data-check="supported"]'),
    ).toHaveCount(1);
    await motionSettled(window);
    await capture(window, "3889-put-checked-in-note-zh-1440");
  } finally {
    await app.close();
  }
});

test("a reply kept when the run's time ran out with a server still running in the background offers Check and Put it in the Note, with the line saying it was stopped; one with no words offers neither, in English and Chinese (#3903)", async () => {
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: {
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
      INCARNAMIND_TEST_OWN_AI_RUN_MS: "4000",
    },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const folderId = await connectDocs(window, "Kestrel Bay", EN_DOCS);
    const mindId = await writeNote(
      window,
      "Harbour notes",
      [{ text: "Draft notes for the quarterly review." }],
      { folderId },
    );
    await openMind(window, "Kestrel Bay", mindId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const handle = group.getByTestId("note-ask-handle-toggle");
    const panelToggle = group.getByTestId("note-ask-conversation-toggle");
    const panel = group.getByTestId("note-ask-panel");
    const editor = frontMind(window).locator(".ProseMirror");

    await nextRun("cited-reply-server");
    let before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, input);
    await window.keyboard.type(
      "Start a preview server, then tell me why the early ferry runs late",
    );
    await window.keyboard.press("Enter");
    await expect(group.getByTestId("note-ask-stop")).toBeVisible();
    await waitTurnEnded(window, mindId, before);
    await expect(group.getByTestId("note-ask-pill").getByTestId("reply-check")).toHaveCount(0);
    await pointAndClick(window, handle);
    const kept = panel.getByTestId("note-column-turn").last();
    await expect(
      kept.getByTestId("reply-check").getByTestId("note-check").locator(".note-check-count"),
    ).toHaveText("2");
    await expect(kept.getByTestId("note-column-reply")).toContainText(
      "The 07:40 crossing leaves late most weeks",
    );
    await expect(kept.getByTestId("note-column-background-stopped")).toHaveText(
      "Claude Code was still working in the background, so that work was stopped.",
    );
    await expect(kept.getByTestId("reply-check").getByTestId("note-check")).toHaveAttribute(
      "data-state",
      "check",
    );
    await expect(kept.getByTestId("note-column-put-in-note")).toHaveText("Put it in the note");
    await motionSettled(window);
    await capture(window, "3903-kept-at-limit-en-1440");
    await setLanguage(window, "zh-CN");
    await expect(kept.getByTestId("note-column-background-stopped")).toHaveText(
      "Claude Code 的后台任务仍在运行，已停止。",
    );
    await motionSettled(window);
    await capture(window, "3903-kept-at-limit-zh-1440");
    await setLanguage(window, "en");
    await pointAndClick(window, kept.getByTestId("note-column-put-in-note"));
    await expect(panel).toHaveCount(0);
    await expect(editor).toContainText("07:40 crossing leaves late most weeks");
    await expect(editor.locator('[data-testid="citation-chip"]')).toHaveCount(2);
    await pointAndClick(window, frontMind(window).getByTestId("applied-undo"));
    await expect(editor).not.toContainText("07:40 crossing leaves late most weeks");

    await nextRun("silent-server");
    before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, input);
    await window.keyboard.type("Start the preview server again");
    await window.keyboard.press("Enter");
    await waitTurnEnded(window, mindId, before);
    await expect(group.getByTestId("note-ask-pill").getByTestId("reply-check")).toHaveCount(0);
    if ((await panel.count()) === 0) await pointAndClick(window, handle);
    const none = panel.getByTestId("note-column-turn").last();
    await expect(none.getByTestId("note-column-background-stopped")).toBeVisible();
    await expect(none.getByTestId("note-column-reply")).toHaveCount(0);
    await expect(none.getByTestId("reply-check")).toHaveCount(0);
    await expect(none.getByTestId("note-column-put-in-note")).toHaveCount(0);
    await motionSettled(window);
    await capture(window, "3903-nothing-kept-at-limit-en-1440");
    await pointAndClick(window, panelToggle);
  } finally {
    await app.close();
  }
});

test("while a server it started in the background runs on after its answer, the reply shows at once and the line says a command still runs and Stop ends it; Stop keeps the reply, in English and Chinese (#3903)", async () => {
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);
    const folderId = await connectDocs(window, "Kestrel Bay", EN_DOCS);
    const mindId = await writeNote(
      window,
      "Harbour notes",
      [{ text: "Draft notes for the quarterly review." }],
      { folderId },
    );
    await openMind(window, "Kestrel Bay", mindId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    const handle = group.getByTestId("note-ask-handle-toggle");
    const panel = group.getByTestId("note-ask-panel");
    const line = group.getByTestId("note-ask-pill-text");

    await nextRun("cited-reply-server");
    const before = (await outcomesOf(window, mindId)).length;
    await pointAndClick(window, input);
    await window.keyboard.type(
      "Start a preview server, then tell me why the early ferry runs late",
    );
    await window.keyboard.press("Enter");
    await expect(line).toHaveText("Running a command in the background. Stop ends it.");
    await expect(group.getByTestId("note-ask-stop")).toBeVisible();
    await motionSettled(window);
    await capture(window, "3903-wait-folded-en-1440");
    await pointAndClick(window, handle);
    const working = panel.getByTestId("note-column-turn").last();
    await expect(working.getByTestId("note-column-reply")).toContainText(
      "The 07:40 crossing leaves late most weeks",
    );
    await expect(working.getByTestId("note-column-live")).toContainText(
      "Running a command in the background. Stop ends it.",
    );
    await motionSettled(window);
    await capture(window, "3903-wait-open-en-1440");
    await setLanguage(window, "zh-CN");
    await expect(working.getByTestId("note-column-live")).toContainText(
      "正在后台运行命令，可按“停止”结束。",
    );
    await motionSettled(window);
    await capture(window, "3903-wait-open-zh-1440");
    await setLanguage(window, "en");

    await pointAndClick(window, group.getByTestId("note-ask-stop"));
    await waitTurnEnded(window, mindId, before);
    const kept = panel.getByTestId("note-column-turn").last();
    await expect(kept.getByTestId("note-column-reply")).toContainText(
      "The 07:40 crossing leaves late most weeks",
    );
    await expect(kept.getByTestId("note-column-background-stopped")).toBeVisible();
    await expect(kept.getByTestId("reply-check").getByTestId("note-check")).toHaveAttribute(
      "data-state",
      "check",
    );
    await expect(kept.getByTestId("note-column-put-in-note")).toBeVisible();
    await motionSettled(window);
    await capture(window, "3903-after-stop-en-1440");
  } finally {
    await app.close();
  }
});
