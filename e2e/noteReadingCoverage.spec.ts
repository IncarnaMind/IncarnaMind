import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  fromConversationMenu,
  launchApp,
  openKestrelNote,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

const STILLS_DIR = process.env.INCARNAMIND_STILLS_DIR ?? "";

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

function longFilingMarkdown(): string {
  // Exceeds the 288 kB single-part bound for started Note conversations (#3970) so one read_passages
  // call genuinely leaves the rest unread.
  const sections = Array.from(
    { length: 1500 },
    (_, i) =>
      `## Section ${i + 1}: Pier ${i + 1} inspection\n\n` +
      `During week ${i + 1} at Kestrel Bay, the 07:40 ferry loaded freight vans ahead of foot passengers, ` +
      `recording average departures fourteen minutes behind schedule and missing the 08:15 rail connection into Port Arden.`,
  );
  return `# 03 Annual Harbour Operations Review\n\n${sections.join("\n\n")}\n`;
}

async function seedSixDocs(window: Page): Promise<{ mindId: string; folderId: string }> {
  const files: [string, string][] = [
    [
      "01 Ferry Timetable Q1.md",
      "# 01 Ferry Timetable Q1\n\nThe 07:40 ferry averaged 14 minutes late.\n",
    ],
    [
      "02 Berth Inspection Log.md",
      "# 02 Berth Inspection Log\n\nNorth pier berth depth is 11.4 metres.\n",
    ],
    ["03 Annual Harbour Operations Review.md", longFilingMarkdown()],
    [
      "04 South Pier Beacon Memo.md",
      "# 04 South Pier Beacon Memo\n\nThe amber signal lantern activates at dusk.\n",
    ],
    [
      "05 Customs Tariff Schedule.md",
      "# 05 Customs Tariff Schedule\n\nCustoms office closes at 17:30 on weekdays.\n",
    ],
    [
      "06 Pilotage Safety Audit.md",
      "# 06 Pilotage Safety Audit\n\nHarbour pilot boarding requires 20 minutes notice.\n",
    ],
  ];
  const paths: string[] = [];
  for (const [name, content] of files) {
    const filePath = join(sources, name);
    await writeFile(filePath, content);
    paths.push(filePath);
  }
  const setup = await window.evaluate(async (filePaths) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
    await bridge.addDocuments(filePaths, { groupId: folder.id });
    await bridge.setAgentsEnabled(true);
    await bridge.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [folder.id],
      propose: true,
    });
    const mind = await bridge.createMind({ title: "Harbour Synthesis", folderId: folder.id });
    return { mindId: mind.id, folderId: folder.id };
  }, paths);
  await expectReadyDocuments(window, 6);
  return setup;
}

async function setAppearance(window: Page, appearance: "light" | "dark"): Promise<void> {
  await window.evaluate(async (theme) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance: theme } });
  }, appearance);
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

async function captureStill(window: Page, name: string): Promise<void> {
  if (!STILLS_DIR) return;
  await mkdir(STILLS_DIR, { recursive: true });
  await window.screenshot({ path: join(STILLS_DIR, `${name}.png`) });
}

test("shows true Document reading coverage under the reply, persists across restart, and captures EN/ZH light/dark stills (#3977)", async () => {
  const launchOpts = {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: { INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode") },
  };

  let running = await launchApp(dataDir, launchOpts);
  let { app, window } = running;
  await acceptPlainTextKeys(window);
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);

    const { mindId } = await seedSixDocs(window);
    await openKestrelNote(window, mindId);

    // Turn 1: partial reading coverage (2 read in full, 1 partial, 1 only searched, 2 not read).
    await nextRun("reading-partial");
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    const askInput = group.getByTestId("note-ask-input");
    await pointAndClick(window, askInput);
    await window.keyboard.type("Summarize all six filings in Kestrel Bay.");
    await window.keyboard.press("Enter");

    await expect(group.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
      timeout: 20_000,
    });
    await pointAndClick(window, group.getByTestId("note-ask-pill-open"));
    const panel = group.getByTestId("note-ask-panel");
    await expect(panel).toBeVisible();
    await fromConversationMenu(window, panel, "conversation-move-left");
    const column = window.getByTestId("note-column");
    await expect(column).toBeVisible();

    const reading0 = column.getByTestId("note-column-reading").first();
    await expect(reading0).toBeVisible();
    await expect(reading0).toHaveAttribute("data-incomplete", "");
    await expect(reading0.getByTestId("note-column-reading-toggle")).toHaveText(
      "Read 2 of 6 Documents · 1 in part · 1 only searched · 2 not read",
    );

    // Turn 2: read all 6 Documents in full.
    await nextRun("reading-all");
    const colInput = column.getByTestId("note-ask-input");
    await pointAndClick(window, colInput);
    await window.keyboard.type("Now read every filing completely and confirm.");
    await window.keyboard.press("Enter");

    const readings = column.getByTestId("note-column-reading");
    await expect(readings).toHaveCount(2, { timeout: 20_000 });
    await expect(readings.nth(1).getByTestId("note-column-reading-toggle")).toHaveText(
      "Read all 6 Documents",
    );

    // Restart Electron on the same dataDir to verify persisted steps, duration, and reading coverage.
    await app.close();
    running = await launchApp(dataDir, launchOpts);
    ({ app, window } = running);
    await acceptPlainTextKeys(window);
    await setWindowSize(app, window, 1440, 900);
    await openKestrelNote(window, mindId);

    const reloadedGroup = window.locator('[data-testid="tab-group"][data-focused]');
    const handleToggle = reloadedGroup.getByTestId("note-ask-handle-toggle");
    await expect(handleToggle).toBeVisible({ timeout: 15_000 });
    await pointAndClick(window, handleToggle);
    const reloadedColumn = window.getByTestId("note-column");
    await expect(reloadedColumn).toBeVisible();

    const reloadedReadings = reloadedColumn.getByTestId("note-column-reading");
    await expect(reloadedReadings).toHaveCount(2, { timeout: 15_000 });
    await expect(reloadedReadings.first().getByTestId("note-column-reading-toggle")).toHaveText(
      "Read 2 of 6 Documents · 1 in part · 1 only searched · 2 not read",
    );
    await expect(reloadedReadings.nth(1).getByTestId("note-column-reading-toggle")).toHaveText(
      "Read all 6 Documents",
    );
    await expect(reloadedColumn.getByTestId("note-column-steps-toggle").first()).toBeVisible();

    // Expand the unread breakdown on turn 1 so stills show both expanded unread list and collapsed all-read line.
    await pointAndClick(window, reloadedReadings.first().getByTestId("note-column-reading-toggle"));
    await expect(reloadedReadings.first().getByTestId("note-column-reading-list")).toBeVisible();

    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      for (const theme of ["light", "dark"] as const) {
        await setAppearance(window, theme);
        await captureStill(window, `reading-coverage-${language}-${theme}`);
      }
    }

    // Pressing Escape closes the breakdown without closing the column.
    await window.keyboard.press("Escape");
    await expect(reloadedReadings.first().getByTestId("note-column-reading-list")).toHaveCount(0);
    await expect(reloadedColumn).toBeVisible();

    // Reopen and click an unread Document to open it beside the Note.
    await pointAndClick(window, reloadedReadings.first().getByTestId("note-column-reading-toggle"));
    const firstDocLink = reloadedReadings.first().getByTestId("note-column-reading-doc").first();
    await expect(firstDocLink).toBeVisible();
    await pointAndClick(window, firstDocLink);
    await expect(window.locator('[data-testid="tab-group"]')).toHaveCount(2, { timeout: 10_000 });
  } finally {
    await app.close();
  }
});
