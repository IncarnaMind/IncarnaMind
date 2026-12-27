/**
 * Whole-task journey 4 (#332) — Client meeting (Chinese):
 * Switch UI to Simplified Chinese, record with the fake microphone, follow the live Transcript,
 * stop recording, restart the app in the middle, fill meeting notes with the User's own AI,
 * correct one line by hand, add an action item, share the notes as a file, and verify the saved
 * file on disk.
 *
 * Uses the built app, the User's own AI stand-in over MCP (no built-in model/key/sign-in), real
 * mouse and keyboard interactions, and records each step's wall-clock seconds in the log.
 */
import { readdir, readFile, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import { openFirstNote } from "./all";
import {
  confirmFirstRecording,
  createDataFolder,
  dismissChatSetup,
  focusSettled,
  frontMind,
  launchApp,
  openShareSheet,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
} from "./app";
import {
  connectClaudeCodeInUi,
  createStepTimer,
  prepareClaudeCodeShim,
  setLanguageInUi,
  setOutputFolderInUi,
} from "./journeyHelpers";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

const JOTTING_1 = "客户续约方案讨论";
const JOTTING_2 = "交付时间待确认";
const CORRECTION = "（已与客户核实）";
const ACTION_ITEM = "周五前向客户发送修订报价单";
const SPOKEN_MINE = [
  "今天先确认客户续约方案和年度服务范围。",
  "交付节点定在下个月十五号之前完成验收。",
  "我们会在周五前把修订报价单发给客户团队。",
];
const SPOKEN_THEIRS = [
  "感谢安排今天沟通，我们先核对条款细节。",
  "如果报价和交付日期一致，下周就可以签署。",
];

let dataDir: string;
let out: string;
let home: string;
let bin: string;
let scenarioDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  out = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  scenarioDir = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  for (const dir of [dataDir, out, home, bin, scenarioDir]) {
    await removeDataFolder(dir);
  }
});

test("Journey 4 — Client meeting (Chinese): fake microphone, live Transcript, restart, notes filled in, line corrected, action item, shared as file", async () => {
  test.setTimeout(300_000);
  const timer = createStepTimer("client-meeting");

  const claude = await prepareClaudeCodeShim(home, bin);
  const launchOpts = {
    home,
    ownAi: claude,
    agentApps: [bin],
    transcriber: { lines: SPOKEN_MINE, theirLines: SPOKEN_THEIRS },
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
  };

  let running = await timer.step("launch app", async () => {
    const started = await launchApp(dataDir, launchOpts);
    await setWindowSize(started.app, started.window, 1440, 900);
    await dismissChatSetup(started.window);
    await assertNoBuiltInChatModel(started.window);
    return started;
  });

  try {
    await timer.step("switch to Chinese, set output folder, and connect Claude Code", async () => {
      await setLanguageInUi(running.window, "zh-CN");
      await setOutputFolderInUi(running.app, running.window, out);
      await connectClaudeCodeInUi(running.window);
    });

    await timer.step(
      "record meeting with fake microphone, follow live Transcript, and stop",
      async () => {
        await pointAndClick(running.window, running.window.getByTestId("plus-menu"));
        await pointAndClick(running.window, running.window.getByTestId("plus-record-meeting"));
        await confirmFirstRecording(running.window);
        const foot = running.window.getByTestId("meeting-foot");
        await expect(foot).toBeVisible({ timeout: 20_000 });
        await expect(foot).toHaveAttribute("data-status", "recording");

        // Jot brief client meeting lines in Chinese while recording.
        const editor = frontMind(running.window).getByTestId("mind-editor");
        await pointAndClick(running.window, editor);
        await focusSettled(running.window, editor);
        await running.window.keyboard.insertText(JOTTING_1);
        await running.window.keyboard.press("Enter");
        await running.window.keyboard.insertText(JOTTING_2);

        // Open the live Transcript sheet and follow incoming lines.
        await pointAndClick(running.window, foot.getByTestId("meeting-foot-transcript"));
        const sheet = running.window.getByTestId("meeting-sheet");
        await expect(sheet).toBeVisible({ timeout: 15_000 });
        const lines = sheet.getByTestId("transcript-line");
        await expect.poll(async () => lines.count(), { timeout: 25_000 }).toBeGreaterThanOrEqual(2);

        // Stop recording and close the Transcript sheet; verify notes are ready to fill in.
        await pointAndClick(running.window, foot.getByTestId("meeting-foot-stop"));
        await expect(foot).toHaveAttribute("data-status", "stopped", { timeout: 20_000 });
        await pointAndClick(running.window, sheet.getByTestId("meeting-sheet-hide"));
        await expect(sheet).toBeHidden();
        await expect(running.window.getByTestId("meeting-write-notes")).toBeVisible({
          timeout: 30_000,
        });
      },
    );

    await timer.step(
      "restart app in the middle and verify meeting and Transcript persist",
      async () => {
        await running.app.close();
        running = await launchApp(dataDir, launchOpts);
        await setWindowSize(running.app, running.window, 1440, 900);
        await dismissChatSetup(running.window);
        await assertNoBuiltInChatModel(running.window);
        // Confirm Chinese UI persisted across restart.
        await expect(
          running.window.getByTestId("sidebar-footer").getByRole("button", { name: "设置" }),
        ).toBeVisible();
        if ((await frontMind(running.window).count()) === 0) {
          await openFirstNote(running.window);
        }
        const editor = frontMind(running.window).getByTestId("mind-editor");
        await expect(editor).toContainText(JOTTING_1, { timeout: 20_000 });
        await expect(running.window.getByTestId("meeting-write-notes")).toBeVisible({
          timeout: 20_000,
        });
      },
    );

    await timer.step(
      "fill meeting notes with Claude Code, correct a line, and add an action item",
      async () => {
        const writeBtn = running.window.getByTestId("meeting-write-notes");
        await pointAndClick(running.window, writeBtn);
        await expect(running.window.getByTestId("note-ask-pill")).toHaveAttribute(
          "data-state",
          "landed",
          { timeout: 60_000 },
        );
        const editor = frontMind(running.window).getByTestId("mind-editor");
        await expect(editor.locator("h2").filter({ hasText: "会议笔记" })).toHaveCount(1, {
          timeout: 20_000,
        });

        // Correct the first jotted line in place by hand.
        const firstLine = editor.locator(":scope > p").filter({ hasText: JOTTING_1 }).first();
        await pointAndClick(running.window, firstLine);
        await running.window.keyboard.press("End");
        await running.window.keyboard.insertText(CORRECTION);
        await expect(firstLine).toContainText(`${JOTTING_1}${CORRECTION}`);

        // Add a checklist action item at the end of the Note using the Chinese slash menu.
        const lastBlock = editor.locator(":scope > p, :scope > ul > li").last();
        await pointAndClick(running.window, lastBlock);
        await running.window.keyboard.press("End");
        await running.window.keyboard.press("Enter");
        // Exit list if cursor was in a bullet list item.
        await running.window.keyboard.press("Enter");
        await running.window.keyboard.type("/待办");
        await expect(running.window.getByTestId("slash-item-checklist")).toHaveAttribute(
          "aria-selected",
          "true",
        );
        await running.window.keyboard.press("Enter");
        await running.window.keyboard.insertText(ACTION_ITEM);
        const actionBox = editor.locator('ul > li[data-checked] input[type="checkbox"]').last();
        await expect(actionBox).toBeVisible();
        await expect(actionBox).not.toBeChecked();
        await expect(editor).toContainText(ACTION_ITEM);
      },
    );

    await timer.step("share meeting notes as a file and verify contents on disk", async () => {
      await openShareSheet(running.window);
      const dialog = running.window.getByTestId("share-dialog");
      await pointAndClick(running.window, dialog.getByTestId("share-save"));
      await expect(dialog).toBeHidden();
      await expect(
        running.window.getByTestId("export-result").getByTestId("export-done"),
      ).toContainText(basename(out), { timeout: 30_000 });

      const files = (await readdir(out)).sort();
      const htmlName = files.find((name) => name.endsWith(".html"));
      expect(htmlName, `Expected shared HTML file in ${files.join(", ")}`).toBeTruthy();

      const html = await readFile(join(out, htmlName as string), "utf8");
      expect(html).toContain("会议笔记");
      expect(html).toContain(`${JOTTING_1}${CORRECTION}`);
      expect(html).toContain(ACTION_ITEM);
    });

    timer.summary();
  } finally {
    await running.app.close();
  }
});
