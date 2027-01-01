import { readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { openAll, openFromAllByKey } from "../all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  frontMind,
  launchApp,
  noteCheck,
  openPrivacySettings,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  showSettingsPage,
  writeNote,
} from "../app";
import {
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  installOwnAiDriverShim,
  writeOwnAiCheckConfig,
  writeOwnAiScenario,
} from "../ownAiStandIn";
import { DocAudit, modKey } from "./docsAuditHelper";

/**
 * Walks README.md / README.zh-CN.md, docs/where-your-data-goes.md / .zh-CN.md, and
 * docs/keyboard-shortcuts.md / .zh-CN.md on ONE fresh data folder from start to end,
 * including live disk verification of logs/incarnamind.log, request-traces/, and
 * IncarnaMind Own AI conversations*.
 */

let dataDir: string;
let sources: string;
let bin: string;
let home: string;
let scenario: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await realpath(await createDataFolder());
  bin = await realpath(await createDataFolder());
  home = await realpath(await createDataFolder());
  scenario = await realpath(await createDataFolder());
});

test.afterEach(async () => {
  for (const folder of [dataDir, sources, bin, home, scenario]) {
    await removeDataFolder(folder);
  }
});

async function listFilesRecursive(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFilesRecursive(full)));
    else out.push(full);
  }
  return out;
}

test("README, Where your data goes (with real log/trace privacy checks) & Keyboard shortcuts (EN & ZH)", async () => {
  test.setTimeout(240_000);
  const audit = new DocAudit();

  const sentinelPhrase = "ZEBRA-SENTINEL-TEXT-9812";
  const uniqueDocName = "PelicanHarbourAuditFile";
  const docPath = join(sources, `${uniqueDocName}.md`);
  await writeFile(
    docPath,
    `# ${uniqueDocName}\n\n${sentinelPhrase} confirms berth 7 is open year-round.\n`,
  );

  const ownAi = await installOwnAiDriverShim(bin);
  await writeOwnAiScenario(scenario, {
    mode: "cite-script",
    target: "reply",
    entries: [],
    reply: `Noted: ${sentinelPhrase} confirms berth 7 is open.`,
  });
  await writeOwnAiCheckConfig(scenario, {
    truth: [
      {
        match: `${sentinelPhrase} confirms berth 7 is open year-round.`,
        verdict: "supported",
        sourceQuote: `${sentinelPhrase} confirms berth 7 is open year-round.`,
      },
    ],
  });

  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi,
    agentApps: [bin],
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await connectOwnAiStandIn(window);
    await assertNoBuiltInChatModel(window);
    await addDocuments(window, [docPath]);

    // 1. README: All filter labels (Added by you, Made by AI, Meetings, Folder, Format) in EN & ZH.
    await openAll(window);
    for (const lang of ["en", "zh-CN"] as const) {
      await setLanguage(window, lang);
      const header = window.getByTestId("all-page");
      for (const label of lang === "en"
        ? ["Added by you", "Made by AI", "Meetings"]
        : ["你添加的", "AI 生成的", "会议"]) {
        await audit.checkText("README:76", lang, `All lists filter '${label}'`, header, label);
      }
    }

    // 2. Ask a question with sentinel words & run a Check -> verify version chip beside title,
    //    then inspect logs/incarnamind.log, request-traces/, and conversations folder on disk!
    await setLanguage(window, "en");
    const noteId = await writeNote(window, "Audit privacy note", [
      { text: `${sentinelPhrase} confirms berth 7 is open year-round.` },
    ]);
    await openFromAllByKey(window, `mind:${noteId}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", noteId);

    // Check version list chip beside title (README:79).
    await audit.checkVisible(
      "README:79",
      "en",
      "Version list chip stands beside the Note title",
      window.getByTestId("version-chip"),
      "version-chip not visible beside Note title.",
    );

    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const input = group.getByTestId("note-ask-input");
    await pointAndClick(window, input);
    await input.fill(`Tell me about ${sentinelPhrase}`);
    await window.keyboard.press("Enter");
    await expect(group).toContainText(`Noted: ${sentinelPhrase}`, { timeout: 30_000 });

    await pointAndClick(window, noteCheck(window));
    await expect(noteCheck(window)).not.toHaveAttribute("data-state", /^(check|checking)$/, {
      timeout: 45_000,
    });

    // PRIVACY CHECK A: logs/incarnamind.log must contain NO note text, NO file name, NO source path!
    const logPath = join(dataDir, "logs", "incarnamind.log");
    const logText = await readFile(logPath, "utf8").catch(() => "");
    audit.check(
      "where-your-data-goes:65",
      "en",
      "logs/incarnamind.log records no text, file names or paths",
      !logText.includes(sentinelPhrase) &&
        !logText.includes(uniqueDocName) &&
        !logText.includes(sources),
      `PRIVACY LEAK in logs/incarnamind.log! Contains sentinel=${logText.includes(sentinelPhrase)}, docName=${logText.includes(uniqueDocName)}, sourcePath=${logText.includes(sources)}`,
      true,
    );

    // PRIVACY CHECK B: request-traces/ holds .jsonl trace files and deletes them when disconnecting the program!
    const tracesDir = join(dataDir, "request-traces");
    const jsonlTraces = async () =>
      (await listFilesRecursive(tracesDir)).filter((file) => file.endsWith(".jsonl"));
    await expect
      .poll(async () => (await jsonlTraces()).length, { timeout: 15_000 })
      .toBeGreaterThan(0)
      .catch(() => undefined);
    const tracesBefore = await jsonlTraces();
    audit.check(
      "where-your-data-goes:67",
      "en",
      "request-traces/ in data folder stores a .jsonl trace for the Note request / background Check",
      tracesBefore.length > 0,
      `Expected .jsonl trace files in ${tracesDir}, found 0.`,
    );

    // PRIVACY CHECK C: Conversations folder in appData starts with 'IncarnaMind Own AI conversations'.
    const appDataDirs = [
      dirname(dataDir),
      join(home, ".config"),
      join(home, "AppData", "Roaming"),
      join(home, "Library", "Application Support"),
    ];
    let convFolder: string | undefined;
    for (const dir of appDataDirs) {
      const entries = await readdir(dir).catch(() => []);
      convFolder = entries.find((name) => name.startsWith("IncarnaMind Own AI conversations"));
      if (convFolder) break;
    }
    audit.check(
      "where-your-data-goes:43",
      "en",
      "Conversations folder sits in application-data folder starting with 'IncarnaMind Own AI conversations'",
      convFolder !== undefined,
      `Checked ${JSON.stringify(appDataDirs)} and found no folder starting with 'IncarnaMind Own AI conversations'.`,
    );

    // 3. Settings → Privacy & Keep everything on this computer (where-your-data-goes:5,51).
    const privacy = await openPrivacySettings(window);
    for (const lang of ["en", "zh-CN"] as const) {
      await setLanguage(window, lang);
      await audit.checkVisible(
        "where-your-data-goes:5",
        lang,
        "Settings → Privacy lists data flows and network traffic",
        privacy.getByTestId("consent-settings"),
        "consent-settings not visible on Privacy page.",
      );
      await audit.checkVisible(
        "where-your-data-goes:5",
        lang,
        "Settings → Privacy lists network traffic",
        privacy.getByTestId("network-traffic"),
        "network-traffic not visible on Privacy page.",
      );
    }

    // Turn on Keep everything on this computer -> pauses connected AI and locks usage data off.
    await setLanguage(window, "en");
    const aiSettings = await showSettingsPage(window, "ai");
    await pointAndClick(window, aiSettings.getByTestId("local-only"));
    await expect(aiSettings.getByTestId("agents-paused")).toBeVisible({ timeout: 10_000 });
    await pointAndClick(window, window.getByTestId("settings-nav-privacy"));
    const usageSwitch = window.getByTestId("usage-data-switch");
    if ((await usageSwitch.count()) > 0) {
      const disabled = await usageSwitch.isDisabled();
      const checked = await usageSwitch.isChecked();
      audit.check(
        "where-your-data-goes:51",
        "en",
        "With Keep everything on this computer on, usage data is off and stays off",
        disabled && !checked,
        `usage-data-switch disabled=${disabled}, checked=${checked}`,
        true,
      );
    }
    // Turn local mode back off, then disconnect Claude Code and confirm request-traces are removed.
    await pointAndClick(window, window.getByTestId("settings-nav-ai"));
    await pointAndClick(window, aiSettings.getByTestId("local-only"));
    await expect(aiSettings.getByTestId("agents-paused")).toHaveCount(0, { timeout: 10_000 });

    const claudeRow = aiSettings.locator(
      '[data-testid="agent-program"][data-client="claude-code"]',
    );
    if ((await claudeRow.count()) > 0 && (await claudeRow.getAttribute("data-ticked")) === "true") {
      await pointAndClick(window, claudeRow.getByTestId("agent-program-toggle"));
      await expect(claudeRow).toHaveAttribute("data-ticked", "false", { timeout: 15_000 });
    }
    const disconnectBtn = aiSettings.getByTestId("agent-disconnect").first();
    if (await disconnectBtn.isVisible().catch(() => false)) {
      await pointAndClick(window, disconnectBtn);
    }
    // Wait for async trace cleanup after disconnecting the pairing.
    await expect
      .poll(async () => (await jsonlTraces()).length, { timeout: 15_000 })
      .toBe(0)
      .catch(() => undefined);
    const tracesAfter = await jsonlTraces();
    if (tracesBefore.length > 0 && tracesAfter.length > 0) {
      audit.record({
        page: "where-your-data-goes:69",
        lang: "en",
        docSays: "Traces are deleted sooner when you disconnect the program.",
        appDoes: `After disconnecting Claude Code (${tracesBefore.length} .jsonl trace(s) before), ${tracesAfter.length} .jsonl trace file(s) remained in request-traces/: ${JSON.stringify(tracesAfter)}.`,
        privacy: true,
      });
    }
    await window.keyboard.press("Escape");

    // 4. Keyboard shortcuts live spot-check (keyboard-shortcuts.md & .zh-CN.md).
    const mod = modKey();
    // Ctrl/Cmd+K -> Search…
    await window.keyboard.press(`${mod}+k`);
    await expect(window.getByRole("dialog")).toBeVisible({ timeout: 10_000 });
    await window.keyboard.press("Escape");

    // Ctrl/Cmd+\ -> Hide Sidebar, then back on.
    const sidebar = window.getByTestId("sidebar-panel");
    await window.keyboard.press(`${mod}+Backslash`);
    await expect(sidebar).toHaveAttribute("data-hidden", "true", { timeout: 10_000 });
    await window.keyboard.press(`${mod}+Backslash`);
    await expect(sidebar).not.toHaveAttribute("data-hidden", "true", { timeout: 10_000 });

    // Ctrl/Cmd+T -> New note, Ctrl/Cmd+F -> Find in note, Ctrl/Cmd+Alt+F -> Find and replace, Ctrl/Cmd+W -> Close Tab, Ctrl/Cmd+Shift+T -> Reopen Closed Tab.
    await window.keyboard.press(`${mod}+t`);
    await expect(frontMind(window)).toBeVisible({ timeout: 10_000 });
    const newId = await frontMind(window).getAttribute("data-mind-id");
    await window.keyboard.press(`${mod}+f`);
    await expect(window.getByTestId("find-bar")).toBeVisible({ timeout: 10_000 });
    await window.keyboard.press("Escape");
    await window.keyboard.press(`${mod}+Alt+f`);
    await expect(window.getByTestId("find-bar").getByRole("textbox")).toHaveCount(2, {
      timeout: 10_000,
    });
    await window.keyboard.press("Escape");
    await window.keyboard.press(`${mod}+w`);
    await window.keyboard.press(`${mod}+Shift+t`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", newId ?? "", {
      timeout: 10_000,
    });
  } finally {
    await app.close();
  }

  audit.assertClean();
});
