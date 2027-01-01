import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../../src/core/api";
import {
  acceptPlainTextKeys,
  agentsToConnect,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openSettings,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "../app";
import { assertNoBuiltInChatModel, installOwnAiDriverShim } from "../ownAiStandIn";
import { installProgram, programAt } from "../program";
import { DocAudit } from "./docsAuditHelper";

/**
 * Walks docs/connect-your-ai, docs/claude-code.md, docs/codex.md, docs/cursor.md and docs/agents
 * on ONE fresh data folder across Phase A (0 CLI programs installed) and Phase B (Claude Code &
 * Codex CLIs installed), in English and Simplified Chinese.
 */

let dataDir: string;
let home: string;
let bin: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  for (const folder of [dataDir, home, bin]) await removeDataFolder(folder);
});

const exists = async (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

test("Connect your AI, Claude Code, Codex, Cursor & Agents walkthrough (EN & ZH)", async () => {
  test.setTimeout(240_000);
  const audit = new DocAudit();

  // Seed existing Codex & Claude config files in temp HOME so we verify preservation & backup.
  await mkdir(join(home, ".codex"), { recursive: true });
  const codexConfig = join(home, ".codex", "config.toml");
  await writeFile(codexConfig, 'model = "gpt-6-luna"\n');
  const claudeConfig = join(home, ".claude.json");
  await writeFile(claudeConfig, JSON.stringify({ theme: "dark", mcpServers: {} }, null, 2));
  const sharedSkill = join(home, ".agents", "skills", "incarnamind", "SKILL.md");
  const claudeSkill = join(home, ".claude", "skills", "incarnamind", "SKILL.md");

  // Phase A: 0 CLI programs on PATH -> Connect ChatGPT (Codex) & Cursor via Settings › AI.
  {
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      await assertNoBuiltInChatModel(window);

      // Seed one normal Folder and one kept-inside Folder so Choose Folders & kept-inside wording show.
      await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.createLibraryGroup({ name: "Coast", description: "Open folder" });
        await core.createLibraryGroup({
          name: "PrivateClient",
          description: "Walled",
          keepInside: true,
        });
      });

      const settings = await openSettings(window, "ai");

      // Check Codex / ChatGPT flow per docs/codex.md:9-10 (with 0 CLIs installed).
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        const list = settings.getByTestId("agents-list");
        await audit.checkText(
          "codex.md:9",
          lang,
          lang === "en"
            ? "Under Your AI, ChatGPT row has Connect button (when no CLI found)"
            : "“你的 AI”下 ChatGPT 行有“连接”按钮（未检测到 CLI 时）",
          list.locator('[data-client="codex"]'),
          lang === "en" ? "Connect" : "连接",
        );
      }

      await setLanguage(window, "en");
      await pointAndClick(
        window,
        settings
          .getByTestId("agents-list")
          .locator('[data-client="codex"]')
          .getByTestId("agent-connect"),
      );
      const dialog = window.getByTestId("connect-agent-dialog");
      await expect(dialog).toBeVisible();
      await acceptPlainTextKeys(window, dialog);

      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        await audit.checkText(
          "connect-your-ai:20",
          lang,
          lang === "en"
            ? "Connect dialog offers 'All my Documents and notes, and what I add later' and 'Choose Folders'"
            : "连接对话框提供“我的全部文档和笔记，包括以后添加的”和“选择文件夹”",
          dialog,
          lang === "en"
            ? "All my Documents and notes, and what I add later"
            : "我的全部文档和笔记，包括以后添加的",
        );
        await audit.checkText(
          "connect-your-ai:23",
          lang,
          lang === "en" ? "Connect dialog offers 'Choose Folders'" : "连接对话框提供“选择文件夹”",
          dialog,
          lang === "en" ? "Choose Folders" : "选择文件夹",
        );
        await audit.checkText(
          "connect-your-ai:12",
          lang,
          lang === "en"
            ? "When not installed, confirm button says 'Connect anyway' (or 'Allow and connect' when installed)"
            : "程序未安装时确认按钮为“仍然连接”（已安装时为“允许并连接”）",
          dialog.getByTestId("connect-agent-allow"),
          lang === "en" ? /Connect anyway|Allow and connect/ : /仍然连接|允许并连接/,
        );
      }

      await setLanguage(window, "en");
      await pointAndClick(window, dialog.getByTestId("connect-agent-allow"));
      await expect(dialog).toBeHidden({ timeout: 15_000 });

      // Verify ~/.codex/config.toml and ~/.agents/skills/incarnamind/SKILL.md written while preserving existing config.
      const tomlAfter = await readFile(codexConfig, "utf8");
      audit.check(
        "codex.md:10",
        "en",
        "Adds incarnamind entry to ~/.codex/config.toml while preserving existing settings",
        tomlAfter.includes('model = "gpt-6-luna"') && tomlAfter.includes("incarnamind"),
        `config.toml contents: ${JSON.stringify(tomlAfter.slice(0, 200))}`,
      );
      audit.check(
        "codex.md:10",
        "en",
        "Installs Skill in ~/.agents/skills/incarnamind/SKILL.md",
        await exists(sharedSkill),
        "~/.agents/skills/incarnamind/SKILL.md was not created.",
      );

      // Verify Undo button right after connecting reverts both.
      const undoBtn = settings.getByTestId("agent-setup-undo");
      await audit.checkVisible(
        "connect-your-ai:41",
        "en",
        "Right after connecting Codex, 'Undo' button is shown",
        undoBtn,
        "Undo button not shown after connecting Codex.",
      );
      if (await undoBtn.isVisible()) {
        await pointAndClick(window, undoBtn);
        await expect
          .poll(async () => await readFile(codexConfig, "utf8"))
          .toBe('model = "gpt-6-luna"\n');
        audit.check(
          "codex.md:10",
          "en",
          "Undo removes ~/.agents/skills/incarnamind/SKILL.md",
          !(await exists(sharedSkill)),
          "Skill file still existed after Undo.",
        );
      }

      // Connect Cursor -> check Skill, Folders…, Activity, Details for technical users, Disconnect.
      const list = await agentsToConnect(settings);
      await pointAndClick(
        window,
        list.locator('[data-client="cursor"]').getByTestId("agent-connect"),
      );
      await expect(dialog).toBeVisible();
      await pointAndClick(window, dialog.getByTestId("connect-agent-allow"));
      await expect(dialog).toBeHidden({ timeout: 15_000 });

      audit.check(
        "cursor.md:10",
        "en",
        "Cursor Connect installs ~/.agents/skills/incarnamind/SKILL.md",
        await exists(sharedSkill),
        "~/.agents/skills/incarnamind/SKILL.md was not created for Cursor.",
      );

      const cursorRow = settings.getByTestId("agent-pairing").first();
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        await audit.checkText(
          "connect-your-ai:23",
          lang,
          lang === "en" ? "Row has 'Folders…'" : "连接行有“文件夹…”",
          cursorRow,
          lang === "en" ? "Folders…" : "文件夹…",
        );
        await audit.checkText(
          "connect-your-ai:47",
          lang,
          lang === "en" ? "Row has 'Activity'" : "连接行有“活动”",
          cursorRow,
          lang === "en" ? "Activity" : "活动",
        );
        await audit.checkText(
          "cursor.md:14",
          lang,
          lang === "en" ? "Row has 'Details for technical users'" : "连接行有“技术细节”",
          cursorRow,
          lang === "en" ? "Details for technical users" : "技术细节",
        );
        await audit.checkText(
          "cursor.md:36",
          lang,
          lang === "en" ? "Row has 'Disconnect'" : "连接行有“断开连接”",
          cursorRow,
          lang === "en" ? "Disconnect" : "断开连接",
        );
      }

      // Disconnect Cursor and verify unmodified Skill is removed.
      await setLanguage(window, "en");
      await pointAndClick(window, cursorRow.getByTestId("agent-disconnect"));
      await expect(settings.getByTestId("agent-pairing")).toHaveCount(0, { timeout: 15_000 });
      audit.check(
        "cursor.md:36",
        "en",
        "Cursor Disconnect removes unmodified Skill",
        !(await exists(sharedSkill)),
        "Skill file remained after disconnecting Cursor.",
      );

      // Check Another program… row exists.
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        await audit.checkText(
          "connect-your-ai:11",
          lang,
          lang === "en" ? "Shows 'Another program…'" : "显示“其他程序…”",
          settings.getByTestId("custom-acp-row"),
          lang === "en" ? "Another program…" : "其他程序…",
        );
      }
    } finally {
      await app.close();
    }
  }

  // Phase B: Same data folder, now with Claude Code CLI installed on PATH (and Codex NOT installed),
  // to test what a real user with Claude Code installed sees against claude-code.md, codex.md, connect-your-ai.md, agents.md!
  const claudeBin = await installOwnAiDriverShim(bin);
  await installProgram(
    programAt(bin, "opencode"),
    join(__dirname, "..", "fixtures", "fakeClaudeCode.mjs"),
  ).catch(() => undefined);

  {
    const { app, window } = await launchApp(dataDir, { home, ownAi: claudeBin, agentApps: [bin] });
    try {
      await setWindowSize(app, window, 1440, 900);
      await acceptPlainTextKeys(window);
      await assertNoBuiltInChatModel(window);

      const settings = await openSettings(window, "ai");

      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        const programs = settings.getByTestId("agents-programs-found");
        await expect(programs).toBeVisible({ timeout: 15_000 });
        await audit.checkText(
          "connect-your-ai:11",
          lang,
          lang === "en"
            ? "Found programs stand under 'On this computer'"
            : "已安装程序在“本机已安装”下",
          programs,
          lang === "en" ? "On this computer" : "本机已安装",
        );
        await audit.checkText(
          "connect-your-ai:11",
          lang,
          lang === "en" ? "Has 'Refresh' button" : "有“刷新”按钮",
          settings.getByTestId("agents-programs-refresh"),
          lang === "en" ? "Refresh" : "刷新",
        );

        // CHECK DOC CLAIM: docs/claude-code.md:9 says "choose Claude Code → Connect" under Your AI.
        // Does Claude Code have a "Connect" button when installed on this computer?
        const claudeRow = settings.locator(
          '[data-testid="agent-program"][data-client="claude-code"]',
        );
        const hasConnectBtn =
          (await claudeRow
            .getByRole("button", { name: lang === "en" ? /^Connect$/ : /^连接$/ })
            .count()) > 0;
        audit.check(
          "claude-code.md:9",
          lang,
          lang === "en"
            ? "In Settings → AI, under Your AI, choose Claude Code → Connect"
            : "在“设置 → AI”的“你的 AI”中，选择 Claude Code 的“连接”",
          hasConnectBtn,
          lang === "en"
            ? "When Claude Code is installed, it appears under 'On this computer' with a switch (no Connect button); external setup is hidden behind toggling the switch on, then expanding 'Also use IncarnaMind from Claude Code itself' -> 'Set up in Claude Code…'."
            : "已安装 Claude Code 时，它显示在“本机已安装”下，只有开关没有“连接”按钮；写入配置文件需先打开开关，再展开“也在 Claude Code 中直接使用 IncarnaMind” → 点击“在 Claude Code 中配置…”。",
        );
      }

      // Now check what happened to ChatGPT/Codex when Claude Code IS installed (and Codex CLI is NOT installed)!
      await setLanguage(window, "en");
      const list = await agentsToConnect(settings);
      const codexInConnectList = await list.locator('[data-client="codex"]').count();
      const codexInMissing = await settings
        .locator('[data-testid="agent-program-missing"][data-client="codex"]')
        .count();
      audit.check(
        "codex.md:9",
        "en",
        "In Settings → AI, under Your AI, choose ChatGPT → Connect (even when another CLI like Claude Code is installed)",
        codexInConnectList > 0,
        `ChatGPT/Codex is NOT in Connect list (count=${codexInConnectList}); it was moved to 'Available to install' as 'Codex' with only an Install link (missingCount=${codexInMissing}), so a ChatGPT desktop user who also has Claude Code installed cannot click ChatGPT → Connect!`,
      );

      // Follow the ACTUAL UI flow for Claude Code: toggle switch on (no settings file written yet!).
      const claudeRow = settings.locator(
        '[data-testid="agent-program"][data-client="claude-code"]',
      );
      await pointAndClick(window, claudeRow.getByTestId("agent-program-toggle"));
      await expect(claudeRow).toHaveAttribute("data-ticked", "true", { timeout: 15_000 });
      const claudeAfterSwitch = await readFile(claudeConfig, "utf8");
      audit.check(
        "connect-your-ai:11",
        "en",
        "Turning on switch under On this computer writes no settings file",
        !claudeAfterSwitch.includes("incarnamind"),
        "~/.claude.json was modified just from toggling the switch.",
      );

      // Now expand optional external setup -> Set up in Claude Code… -> Details -> Allow and connect.
      await pointAndClick(window, claudeRow.getByTestId("agent-external-toggle"));
      await pointAndClick(window, claudeRow.getByTestId("agent-external-setup"));
      const dialog = window.getByTestId("connect-agent-dialog");
      await expect(dialog).toBeVisible();
      for (const lang of ["en", "zh-CN"] as const) {
        await setLanguage(window, lang);
        await audit.checkText(
          "connect-your-ai:12",
          lang,
          lang === "en"
            ? "Installed confirm button is 'Allow and connect'"
            : "已安装程序确认按钮为“允许并连接”",
          dialog.getByTestId("connect-agent-allow"),
          lang === "en" ? "Allow and connect" : "允许并连接",
        );
      }
      await setLanguage(window, "en");
      await audit.checkVisible(
        "claude-code.md:9",
        "en",
        "Connect dialog shows 'Details'",
        dialog.getByText("Details", { exact: false }),
        "No 'Details' toggle visible in Claude Code connect dialog.",
      );
      await pointAndClick(window, dialog.getByTestId("connect-agent-allow"));
      await expect(dialog).toBeHidden({ timeout: 15_000 });

      // Verify ~/.claude.json, backup, and ~/.claude/skills/incarnamind/SKILL.md.
      const claudeAfterSetup = await readFile(claudeConfig, "utf8");
      audit.check(
        "claude-code.md:10",
        "en",
        "Adds incarnamind under mcpServers in ~/.claude.json preserving other keys",
        claudeAfterSetup.includes('"theme": "dark"') && claudeAfterSetup.includes('"incarnamind"'),
        `~/.claude.json after setup: ${claudeAfterSetup.slice(0, 200)}`,
      );
      audit.check(
        "claude-code.md:10",
        "en",
        "Keeps backup at ~/.claude.json.incarnamind-backup until disconnect",
        await exists(`${claudeConfig}.incarnamind-backup`),
        "~/.claude.json.incarnamind-backup was not created.",
      );
      audit.check(
        "claude-code.md:11",
        "en",
        "Installs Skill in ~/.claude/skills/incarnamind/SKILL.md",
        await exists(claudeSkill),
        "~/.claude/skills/incarnamind/SKILL.md was not created.",
      );

      // Turn on Keep everything on this computer -> pauses connected AI at once.
      const localSwitch = settings.getByTestId("local-only");
      await pointAndClick(window, localSwitch);
      await expect(settings.getByTestId("agents-paused")).toBeVisible({ timeout: 10_000 });
      await pointAndClick(window, localSwitch);
      await expect(settings.getByTestId("agents-paused")).toHaveCount(0, { timeout: 10_000 });

      // Disconnect Claude Code -> entry removed, backup deleted, unmodified Skill deleted.
      await pointAndClick(window, claudeRow.getByTestId("agent-disconnect"));
      await expect
        .poll(async () => !(await readFile(claudeConfig, "utf8")).includes('"incarnamind"'), {
          timeout: 15_000,
        })
        .toBe(true);
      audit.check(
        "claude-code.md:18",
        "en",
        "Disconnect deletes ~/.claude.json.incarnamind-backup",
        !(await exists(`${claudeConfig}.incarnamind-backup`)),
        "Backup file still existed after Disconnect.",
      );
      audit.check(
        "claude-code.md:18",
        "en",
        "Disconnect removes unmodified ~/.claude/skills/incarnamind/SKILL.md",
        !(await exists(claudeSkill)),
        "Claude Skill still existed after Disconnect.",
      );
    } finally {
      await app.close();
    }
  }

  audit.assertClean();
});
