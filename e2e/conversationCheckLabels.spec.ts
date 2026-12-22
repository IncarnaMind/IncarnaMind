import { existsSync } from "node:fs";
import { chmod, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  acceptPlainTextKeys,
  checkCard,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  fromConversationMenu,
  launchApp,
  motionSettled,
  openKestrelNote,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.skip(process.platform === "win32", "The stand-in for Claude Code starts from a shell script.");

/*
 * Whole-Note checks from a Note's conversation (#4138 boxes 2, 3, and 5):
 * - Box 2: check_this_note counts agree with the Check card beside the conversation (canBeCited
 *   separate from supported, empty rows omitted rather than reported as 0).
 * - Box 3: the conversation step says "Checking the note" / "Checked the note" (or
 *   "{agent} is checking the note" / "{agent} checked the note" when another program ran the
 *   Check), with no counts and never "Read the check status", in English and Simplified Chinese.
 * - Box 5: when the reply ends while the Check still runs, the step stays checking and updates
 *   live when the Check lands, without reload.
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
  await writeFile(
    join(bin, "codex"),
    `#!/bin/sh\nexec "${process.execPath}" "${join(__dirname, "fixtures", "fakeCodex.mjs")}" "$@"\n`,
  );
  await chmod(join(bin, "codex"), 0o755);
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, home, bin]) await removeDataFolder(folder);
});

const nextRun = (mode: string) => writeFile(join(bin, "mode"), mode);

async function shot(window: Page, name: string) {
  const folder = process.env.INCARNAMIND_SCREENSHOTS;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(folder, `${name}.png`), animations: "disabled" });
}

const REPORT_EN = [
  "# Kestrel Bay Harbour Interviews",
  "",
  "The deckhand interview confirms loading freight vans delays the 07:40 ferry crossing on weekdays.",
  "Average departures run fourteen minutes behind schedule during the autumn timetable.",
  "The harbour master says the second ramp is planned for 2027.",
].join("\n\n");

const REPORT_ZH = [
  "# 红隼湾码头访谈记录",
  "",
  "船员访谈确认装运货运厢车导致 07:40 早班渡轮在工作日普遍晚点。",
  "秋季时刻表期间平均发船比计划晚点十四分钟。",
  "港务长说明第二座坡道计划在 2027 年建成。",
].join("\n\n");

const outcomesOf = (window: Page, mindId: string) =>
  window.evaluate(async (id) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await bridge.noteTurnsForMind(id)).map((turn) => turn.outcome);
  }, mindId);

/** A step row's words, without the time it also shows once the step took a second (#1741). */
const stepWords = (row: Locator) => row.locator(":scope > .note-column-step-label");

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

test("whole-Note check counts, step labels, different checker, and live post-reply settlement in English and Chinese (#4138)", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    ownCodex: join(bin, "codex"),
    extraEnv: {
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
      INCARNAMIND_TEST_CHECK_WAIT_MS: "150",
    },
  });
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);

    const enReport = join(sources, "Harbour interviews.md");
    const zhReport = join(sources, "红隼湾码头访谈.md");
    await writeFile(enReport, REPORT_EN);
    await writeFile(zhReport, REPORT_ZH);

    const setup = await window.evaluate(
      async ({ paths }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
        await bridge.addDocuments(paths, { groupId: folder.id });
        await bridge.setAgentsEnabled(true);
        const claude = await bridge.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [folder.id],
          propose: true,
        });
        await bridge.allowDataFlow("hosted-agents", `agent:${claude.pairing.id}`);
        return {
          folderId: folder.id,
          claudeId: claude.pairing.id,
        };
      },
      { paths: [enReport, zhReport] },
    );
    await expectReadyDocuments(window, 2);

    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const column = window.getByTestId("note-column");

    // 1. English — Box 2 + Box 3 (same program) with Check card beside the conversation at 1440 & 900.
    const enMindId = await writeNote(
      window,
      "Harbour crossings",
      [
        { text: "Loading freight vans delays the 07:40 ferry crossing on weekdays." },
        { text: "Average departures run fourteen minutes behind schedule in autumn." },
        { text: "The second ramp is planned for 2029." },
      ],
      { folderId: setup.folderId },
    );
    await openKestrelNote(window, enMindId);

    await nextRun("check-this-note");
    const beforeEn = (await outcomesOf(window, enMindId)).length;
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Check this note.");
    await window.keyboard.press("Enter");

    const panel = group.getByTestId("note-ask-panel");
    await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
    await expect(panel).toBeVisible();
    await fromConversationMenu(window, panel, "conversation-move-left");
    await expect(column).toBeVisible();

    await waitTurnEnded(window, enMindId, beforeEn);

    // Box 2: reply matches Check card (2 can be cited, 1 needs a look) and omits zero counts.
    const replyEn = column.getByTestId("note-column-reply").last();
    await expect(replyEn).toContainText("2 can be cited");
    await expect(replyEn).toContainText("1 needs a look");
    await expect(replyEn).not.toContainText("0 supported");
    await expect(replyEn).not.toContainText("0 not checked");

    // Box 3: step says "Checked the note" (never "Read the check status"), with no counts.
    const foldEn = column.getByTestId("note-column-steps-toggle").last();
    await pointAndClick(window, foldEn);
    const stepEn = column.getByTestId("note-column-tool-row").last();
    await expect(stepWords(stepEn)).toHaveText("Checked the note");
    await expect(column).not.toContainText("Read the check status");

    // Open the Check card beside the conversation and capture 1440px and 900px stills (EN).
    await window.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const cardEn = await checkCard(window);
    await expect(cardEn).toContainText("1 needs a look");
    await expect(cardEn).toContainText("2 can be cited");
    await shot(window, "conversation-check-1440-en");

    await setWindowSize(app, window, 900, 760);
    const narrowEn = (await column.isVisible()) ? column : panel;
    await expect(narrowEn).toBeVisible();
    const narrowFoldEn = narrowEn.getByTestId("note-column-steps-toggle").last();
    if ((await narrowFoldEn.getAttribute("aria-expanded")) === "false") {
      await pointAndClick(window, narrowFoldEn);
    }
    await expect(stepWords(narrowEn.getByTestId("note-column-tool-row").last())).toHaveText(
      "Checked the note",
    );
    await window.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await checkCard(window);
    await shot(window, "conversation-check-900-en");
    await window.keyboard.press("Escape");
    await setWindowSize(app, window, 1440, 900);
    await expect(column).toBeVisible();

    // 2. Box 3 (different program: Codex) + Box 5 (reply ends while Check still runs -> updates live).
    const liveMindId = await writeNote(
      window,
      "Harbour live check",
      [{ text: "The second ramp is planned for 2029." }],
      { folderId: setup.folderId },
    );
    await openKestrelNote(window, liveMindId);

    await rm(join(bin, "codex-at"), { force: true });
    await writeFile(join(bin, "mode.codex-gate"), "1");
    await rm(join(bin, "mode.codex-release"), { force: true });
    await nextRun("check-this-note-early");

    // Connect Codex for the different-checker case, then start Codex's background Check.
    const codexId = await window.evaluate(
      async ({ folderId, mindId }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const codex = await bridge.connectAgent({
          name: "Codex",
          client: "codex",
          folderIds: [folderId],
          propose: true,
        });
        await bridge.allowDataFlow("hosted-agents", `agent:${codex.pairing.id}`);
        await bridge.checkWithOwnAi(mindId, codex.pairing.id);
        return codex.pairing.id;
      },
      { folderId: setup.folderId, mindId: liveMindId },
    );
    await expect.poll(() => existsSync(join(bin, "codex-at")), { timeout: 15_000 }).toBe(true);

    // Ensure the conversation stays on Claude Code while Codex runs the background Check.
    const agentButton = column.getByTestId("note-ask-agent");
    if ((await agentButton.count()) > 0 && (await agentButton.textContent()) !== "Claude Code") {
      await pointAndClick(window, agentButton);
      await pointAndClick(
        window,
        window.getByTestId("note-ask-agents").getByRole("menuitemradio", { name: "Claude Code" }),
      );
      await expect(agentButton).toHaveText("Claude Code");
    }

    const beforeLive = (await outcomesOf(window, liveMindId)).length;
    await pointAndClick(window, column.getByTestId("note-ask-input"));
    await window.keyboard.type("Check this note.");
    await window.keyboard.press("Enter");
    await waitTurnEnded(window, liveMindId, beforeLive);

    // Reply finished while Codex is still checking: pinned step stays running with Codex as subject.
    const pinnedEn = column
      .getByTestId("note-column-failed-steps")
      .getByTestId("note-column-tool-row");
    await expect(stepWords(pinnedEn)).toHaveText("Codex is checking the note", { timeout: 15_000 });
    await expect(pinnedEn).toHaveAttribute("data-state", "running");
    await expect(column).not.toContainText("Checked by");
    await shot(window, "conversation-check-live-1440-en");

    // Release Codex -> step settles live without reload to "Codex checked the note".
    await writeFile(join(bin, "mode.codex-release"), "1");
    await expect(pinnedEn).toHaveCount(0, { timeout: 20_000 });
    const liveFold = column.getByTestId("note-column-steps-toggle").last();
    await pointAndClick(window, liveFold);
    await expect(stepWords(column.getByTestId("note-column-tool-row").last())).toHaveText(
      "Codex checked the note",
    );

    // 3. Simplified Chinese — Boxes 2, 3, and 5 (including 1440 & 900 stills).
    await setLanguage(window, "zh-CN");
    // Same live turn switches language cleanly too.
    await expect(stepWords(column.getByTestId("note-column-tool-row").last())).toHaveText(
      "Codex 已核对笔记",
    );
    await expect(column).not.toContainText("查看了核对状态");

    // Disconnect Codex so Claude Code runs both the conversation and its background Check in ZH.
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.disconnectAgent(id);
    }, codexId);

    const zhMindId = await writeNote(
      window,
      "红隼湾渡轮笔记",
      [
        { text: "船员访谈确认装运货运厢车导致 07:40 早班渡轮在工作日普遍晚点。" },
        { text: "秋季时刻表期间平均发船比计划晚点十四分钟。" },
        { text: "第二座坡道计划在 2029 年建成。" },
      ],
      { folderId: setup.folderId },
    );
    await openKestrelNote(window, zhMindId);
    await rm(join(bin, "mode.codex-gate"), { force: true });
    await nextRun("check-this-note");

    const beforeZh = (await outcomesOf(window, zhMindId)).length;
    await pointAndClick(window, column.getByTestId("note-ask-input"));
    await window.keyboard.type("核对这篇笔记。");
    await window.keyboard.press("Enter");
    await waitTurnEnded(window, zhMindId, beforeZh);

    const replyZh = column.getByTestId("note-column-reply").last();
    await expect(replyZh).toContainText("2 句可添加引用");
    await expect(replyZh).toContainText("1 句需要留意");
    await expect(replyZh).not.toContainText("0 句已核实");

    const foldZh = column.getByTestId("note-column-steps-toggle").last();
    await pointAndClick(window, foldZh);
    await expect(stepWords(column.getByTestId("note-column-tool-row").last())).toHaveText(
      "已核对笔记",
    );
    await expect(column).not.toContainText("查看了核对状态");

    await window.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const cardZh = await checkCard(window);
    await expect(cardZh).toContainText("1 句需要留意");
    await expect(cardZh).toContainText("2 句可添加引用");
    await shot(window, "conversation-check-1440-zh");

    await setWindowSize(app, window, 900, 760);
    const narrowZh = (await column.isVisible()) ? column : panel;
    await expect(narrowZh).toBeVisible();
    const narrowFoldZh = narrowZh.getByTestId("note-column-steps-toggle").last();
    if ((await narrowFoldZh.getAttribute("aria-expanded")) === "false") {
      await pointAndClick(window, narrowFoldZh);
    }
    await expect(stepWords(narrowZh.getByTestId("note-column-tool-row").last())).toHaveText(
      "已核对笔记",
    );
    await window.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await checkCard(window);
    await shot(window, "conversation-check-900-zh");
  } finally {
    await app.close();
  }
});
