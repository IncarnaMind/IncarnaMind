import { chmod, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { CANVAS_PARTITION } from "../src/shared/canvases";
import { plainDeck } from "../tests/helpers/pptx";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  frontMind,
  launchApp,
  motionSettled,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  sidebarFolder,
  writeNote,
} from "./app";
import { callTool, inCanvas } from "./canvases";

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

const STILLS_DIR = process.env.INCARNAMIND_STILLS_DIR;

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

async function setTheme(window: Page, appearance: "light" | "dark") {
  await window.evaluate(async (mode) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.updateSettings({ device: { appearance: mode } });
  }, appearance);
  await expect(window.locator("html")).toHaveAttribute("data-theme", appearance);
}

async function captureStill(window: Page, stillsDir: string | null, name: string) {
  if (!stillsDir) return;
  await mkdir(stillsDir, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(stillsDir, `${name}.png`), animations: "disabled" });
}

test("Made by AI auto-updates live and supports search, filters, side-by-side preview drawer, Open, and deleted Note handling", async () => {
  test.setTimeout(180_000);
  const stillsDir =
    STILLS_DIR ||
    (process.env.INCARNAMIND_KEEP_ARTIFACTS === "1" ? join(test.info().outputDir, "stills") : null);
  const { app, window } = await launchApp(dataDir, {
    home,
    ownAi: join(bin, "claude"),
    extraEnv: {
      INCARNAMIND_TEST_OWN_AI_MODE_FILE: join(bin, "mode"),
      ...(process.env.INCARNAMIND_TEST_NO_FOCUS === "1" && { INCARNAMIND_TEST_NO_FOCUS: "1" }),
    },
  });
  let codexClient: Client | null = null;
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1440, 900);

    // 1. Empty state via sidebar entry: no count after title, no refresh button, one short line.
    await pointAndClick(window, window.getByTestId("sidebar-artifacts"));
    await expect(window.getByTestId("artifacts-page")).toBeVisible();
    await expect(window.getByTestId("artifacts-empty")).toHaveText("Nothing made by AI yet.");
    await expect(window.getByTestId("artifacts-count")).toHaveCount(0);
    await expect(window.getByTestId("artifacts-refresh")).toHaveCount(0);
    if (stillsDir) {
      await setTheme(window, "light");
      await captureStill(window, stillsDir, "empty-light-en");
      await setTheme(window, "dark");
      await captureStill(window, stillsDir, "empty-dark-en");
      await setLanguage(window, "zh-CN");
      await expect(window.getByTestId("artifacts-empty")).toHaveText("还没有 AI 生成的内容。");
      await expect(window.getByTestId("artifacts-count")).toHaveCount(0);
      await captureStill(window, stillsDir, "empty-dark-zh");
      await setTheme(window, "light");
      await captureStill(window, stillsDir, "empty-light-zh");
      await setLanguage(window, "en");
    }

    // 2. Set up a Folder, source Document, Claude Code + Codex pairings, and two Notes.
    const survey = join(sources, "Harbour survey.md");
    await writeFile(
      survey,
      "# Harbour survey\n\nThe 07:40 crossing from Kestrel Bay leaves late most weekdays because freight vans load first.\n",
    );
    const { folderId, codexLaunch } = await window.evaluate(
      async ({ file }) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const folder = await bridge.createLibraryGroup({ name: "Harbour", description: "" });
        await bridge.addDocuments([file], { groupId: folder.id });
        await bridge.setAgentsEnabled(true);
        await bridge.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [folder.id],
          propose: true,
        });
        const codex = await bridge.connectAgent({
          name: "Codex",
          client: "codex",
          folderIds: [folder.id],
          propose: true,
        });
        return { folderId: folder.id, codexLaunch: codex.launch };
      },
      { file: survey },
    );
    await expectReadyDocuments(window, 1);

    const timetableMindId = await writeNote(
      window,
      "Ferry timetable",
      [
        { text: "The 07:40 crossing leaves on time on weekdays." },
        { text: "Afternoon crossings run every hour until 18:00." },
      ],
      { folderId },
    );
    const briefMindId = await writeNote(
      window,
      "Harbour brief",
      [{ text: "The north quay holds 42 boats." }, { text: "The south quay holds 19 boats." }],
      { folderId },
    );

    const folderRow = sidebarFolder(window, "Harbour").getByTestId("folder-row");
    if ((await folderRow.getAttribute("aria-expanded")) !== "true") {
      await pointAndClick(window, folderRow);
    }
    await pointAndClick(
      window,
      window.locator(`[data-testid="mind-row"][data-mind-id="${briefMindId}"]`).first(),
    );
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", briefMindId);

    // 3. Turn 1 ("make"): creates Note, proposes change to "Ferry timetable", publishes Canvas.
    await writeFile(join(bin, "mode"), "make");
    await writeFile(join(bin, "mode.other"), timetableMindId);
    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Write up the delays, fix the timetable, and make a board page");
    await window.keyboard.press("Enter");
    await expect
      .poll(
        () =>
          window.evaluate(async (id) => {
            const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            return (await bridge.noteTurnsForMind(id)).at(-1)?.outcome ?? null;
          }, briefMindId),
        { timeout: 45_000 },
      )
      .toBe("landed");

    // 4. Open Made by AI now (3 rows) and verify live auto-updates while the page stays open.
    await pointAndClick(window, window.getByTestId("sidebar-artifacts"));
    await expect(window.getByTestId("artifacts-page")).toBeVisible();
    const rows = window.getByTestId("artifact-row");
    await expect(rows).toHaveCount(3);
    await expect(window.getByTestId("artifacts-count")).toHaveText("3");

    // 5. While Made by AI stays open, Turn 2 saves a Word file and hands over a .pptx deck -> updates live to 5.
    const deckSrc = join(sources, "Board deck.pptx");
    await writeFile(
      deckSrc,
      plainDeck([
        { title: "Board deck" },
        { lines: ["The 07:40 crossing leaves at 07:55 on weekdays."] },
      ]),
    );
    await writeFile(join(bin, "mode"), "hand-over-cards");
    await writeFile(join(bin, "mode.reply"), "Saved the Word brief and handed over the deck.");
    await writeFile(
      join(bin, "mode.handover.json"),
      JSON.stringify({
        word: true,
        files: [{ name: "Board deck.pptx", source: deckSrc }],
      }),
    );
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.askInNote({ mindId: id, words: "Save as Word and hand over the deck" });
    }, briefMindId);
    await expect(rows).toHaveCount(5, { timeout: 45_000 });
    await expect(window.getByTestId("artifacts-count")).toHaveText("5");

    // 6. While Made by AI stays open, Codex publishes a Canvas -> updates live to 6.
    codexClient = new Client({ name: "codex-test", version: "1.0.0" });
    await codexClient.connect(new StdioClientTransport({ ...codexLaunch, stderr: "pipe" }));
    await callTool<{ canvasId: string }>(codexClient, "publish_canvas", {
      title: "Harbour tide chart",
      html: "<!doctype html><html><head><meta charset='utf-8'><style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;margin:0;padding:28px 32px;background:#fff;color:#1c1c1e}h1{font-size:20px;margin:0 0 8px}p{font-size:14px;color:#52525b;margin:0 0 20px}table{width:100%;max-width:580px;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #e4e4e7}th{color:#71717a;font-weight:500}</style></head><body><h1>Harbour tide chart</h1><p>High tide at 08:15 (4.2 m)</p><table><thead><tr><th>Time</th><th>State</th><th>Height</th></tr></thead><tbody><tr><td>02:05</td><td>Low</td><td>0.9 m</td></tr><tr><td>08:15</td><td>High</td><td>4.2 m</td></tr><tr><td>14:30</td><td>Low</td><td>1.1 m</td></tr><tr><td>20:40</td><td>High</td><td>4.0 m</td></tr></tbody></table></body></html>",
      folderId,
    });
    await expect(rows).toHaveCount(6);
    await expect(window.getByTestId("artifacts-count")).toHaveText("6");

    // 7. Verify rows' metadata and distinct per-kind icons.
    const timetableRow = rows.filter({ hasText: "Ferry timetable" }).first();
    const delaysNoteRow = rows.filter({ hasText: "Ferry delays: what the interviews say" }).first();
    const claudeCanvasRow = rows.filter({ hasText: "Kestrel Bay ferry delays" }).first();
    const codexCanvasRow = rows.filter({ hasText: "Harbour tide chart" }).first();
    const wordRow = window
      .locator('[data-testid="artifact-row"][data-artifact-kind="word"]')
      .filter({ hasText: "Harbour brief" })
      .first();
    const deckRow = window
      .locator('[data-testid="artifact-row"][data-artifact-kind="file"]')
      .filter({ hasText: "Board deck" })
      .first();

    await expect(timetableRow).toBeVisible();
    await expect(timetableRow.locator('[data-artifact-icon="note"]')).toBeVisible();
    await expect(timetableRow.getByTestId("artifact-row-kind")).toHaveText("Note");
    await expect(timetableRow.getByTestId("artifact-row-program")).toContainText("Claude Code");
    await expect(timetableRow.getByTestId("artifact-row-program")).toContainText("Sonnet 5.5");
    await expect(timetableRow.getByTestId("artifact-row-when")).not.toBeEmpty();
    await expect(timetableRow.getByTestId("artifact-row-conversation")).not.toBeEmpty();

    await expect(delaysNoteRow).toBeVisible();
    await expect(claudeCanvasRow.locator('[data-artifact-icon="canvas"]')).toBeVisible();
    await expect(claudeCanvasRow.getByTestId("artifact-row-kind")).toHaveText("Canvas");
    await expect(codexCanvasRow.getByTestId("artifact-row-program")).toHaveText("Codex");
    await expect(wordRow.locator('[data-artifact-icon="word"]')).toBeVisible();
    await expect(wordRow.getByTestId("artifact-row-kind")).toHaveText("Word file");
    await expect(deckRow.locator('[data-artifact-icon="pptx"]')).toBeVisible();
    await expect(deckRow.getByTestId("artifact-row-kind")).toHaveText("PowerPoint file");

    // 8. Search by name (matching Library's placeholder style).
    const searchInput = window.getByTestId("artifacts-search");
    await expect(searchInput).toHaveAttribute("placeholder", "Search names");
    await searchInput.fill("tide chart");
    await expect(rows).toHaveCount(1);
    await expect(codexCanvasRow).toBeVisible();
    await searchInput.fill("nonexistent xyz");
    await expect(window.getByTestId("artifacts-no-matches")).toBeVisible();
    await pointAndClick(window, window.getByTestId("artifacts-search-clear"));
    await expect(rows).toHaveCount(6);

    // 9. Filter by kind and program.
    await pointAndClick(window, window.getByTestId("artifacts-filter-button"));
    await expect(window.getByTestId("artifacts-filter-menu")).toBeVisible();
    await pointAndClick(
      window,
      window.locator('[data-testid="artifacts-filter-kind"][data-value="canvas"]'),
    );
    await expect(rows).toHaveCount(2);
    await pointAndClick(
      window,
      window.locator('[data-testid="artifacts-filter-program"][data-value="Codex"]'),
    );
    await expect(rows).toHaveCount(1);
    await expect(codexCanvasRow).toBeVisible();
    await pointAndClick(window, window.getByTestId("artifacts-filter-clear"));
    await expect(rows).toHaveCount(6);

    // 10. Delete the AI-created Note -> updates live with Deleted badge + disabled Open.
    const delaysMindId = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const minds = await bridge.listMinds();
      return (
        minds.find(
          (each) =>
            each.title === "Ferry delays: what the interviews say" ||
            each.autoTitle === "Ferry delays: what the interviews say",
        )?.id ?? ""
      );
    });
    expect(delaysMindId).not.toBe("");
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.deleteMind(id);
    }, delaysMindId);

    const deletedDelaysRow = rows
      .filter({ hasText: "Ferry delays: what the interviews say" })
      .first();
    await expect(deletedDelaysRow.getByTestId("artifact-row-deleted")).toBeVisible();
    await pointAndClick(window, deletedDelaysRow);
    await expect(window.getByTestId("artifact-drawer")).toBeVisible();
    await expect(window.getByTestId("artifact-drawer-backdrop")).toHaveCount(0);
    await expect(window.getByTestId("artifact-preview-note-deleted")).toBeVisible();
    await expect(window.getByTestId("artifact-drawer-open")).toBeDisabled();
    await pointAndClick(window, window.getByTestId("artifact-drawer-close"));
    await expect(window.getByTestId("artifact-drawer")).toHaveCount(0);

    // Capture full-list stills (all 4 kinds + deleted Note row, EN & ZH, light & dark).
    if (stillsDir) {
      await setTheme(window, "light");
      await captureStill(window, stillsDir, "list-light-en");
      await setTheme(window, "dark");
      await captureStill(window, stillsDir, "list-dark-en");
      await setLanguage(window, "zh-CN");
      await expect(searchInput).toHaveAttribute("placeholder", "搜索名称");
      await captureStill(window, stillsDir, "list-dark-zh");
      await setTheme(window, "light");
      await captureStill(window, stillsDir, "list-light-zh");
      await setLanguage(window, "en");
    }

    // 11. Side-by-side preview drawer: open Note (highlighted row, no grey cover).
    await pointAndClick(window, timetableRow);
    await expect(window.getByTestId("artifact-drawer")).toBeVisible();
    await expect(window.getByTestId("artifact-drawer-backdrop")).toHaveCount(0);
    await expect(timetableRow).toHaveAttribute("data-current", "true");
    const noteEditor = window.getByTestId("artifact-note-editor");
    await expect(noteEditor).toBeVisible();
    await expect(noteEditor).toHaveAttribute("contenteditable", "false");
    await expect(noteEditor).toContainText("07:40");
    if (stillsDir) {
      await setTheme(window, "light");
      await captureStill(window, stillsDir, "drawer-note-light-en");
      await setTheme(window, "dark");
      await captureStill(window, stillsDir, "drawer-note-dark-en");
      await setLanguage(window, "zh-CN");
      await captureStill(window, stillsDir, "drawer-note-dark-zh");
      await setTheme(window, "light");
      await captureStill(window, stillsDir, "drawer-note-light-zh");
      await setLanguage(window, "en");
    }

    // 12. Click another row directly (no close needed) to switch preview to Canvas (same sandbox).
    await pointAndClick(window, codexCanvasRow);
    await expect(codexCanvasRow).toHaveAttribute("data-current", "true");
    await expect(timetableRow).not.toHaveAttribute("data-current", "true");
    await expect(window.getByTestId("artifact-preview-canvas")).toBeVisible();
    const previewWebview = window.locator(
      '[data-testid="artifact-canvas-sandbox"] [data-testid="canvas-frame"]',
    );
    await expect(previewWebview).toBeAttached();
    await expect(previewWebview).toHaveAttribute("partition", CANVAS_PARTITION);
    const canvasUrl = (await previewWebview.getAttribute("src")) ?? "";
    expect(canvasUrl).not.toBe("");
    await expect
      .poll(() => inCanvas(app, canvasUrl, "document.querySelector('h1')?.textContent ?? ''"))
      .toBe("Harbour tide chart");
    if (stillsDir) {
      await setTheme(window, "light");
      await captureStill(window, stillsDir, "drawer-canvas-light-en");
      await setTheme(window, "dark");
      await captureStill(window, stillsDir, "drawer-canvas-dark-en");
      await setLanguage(window, "zh-CN");
      await captureStill(window, stillsDir, "drawer-canvas-dark-zh");
      await setTheme(window, "light");
      await captureStill(window, stillsDir, "drawer-canvas-light-zh");
      await setLanguage(window, "en");
    }

    // 13. Click another row directly to switch preview to File (name, kind, size + Open in Library).
    await pointAndClick(window, deckRow);
    await expect(deckRow).toHaveAttribute("data-current", "true");
    await expect(window.getByTestId("artifact-preview-file")).toBeVisible();
    await expect(window.getByTestId("artifact-file-name")).toContainText("Board deck");
    await expect(window.getByTestId("artifact-file-meta")).toContainText("PowerPoint");
    await expect(window.getByTestId("artifact-file-open")).toBeEnabled();
    if (stillsDir) {
      await setTheme(window, "light");
      await captureStill(window, stillsDir, "drawer-file-light-en");
      await setLanguage(window, "zh-CN");
      await captureStill(window, stillsDir, "drawer-file-light-zh");
      await setLanguage(window, "en");
    }

    // 14. Escape closes the drawer cleanly.
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("artifact-drawer")).toHaveCount(0);

    // Narrow window stills (list + drawer at minimum window width 900x720).
    if (stillsDir) {
      await setWindowSize(app, window, 900, 720);
      await captureStill(window, stillsDir, "narrow-list-light-en");
      await setLanguage(window, "zh-CN");
      await captureStill(window, stillsDir, "narrow-list-light-zh");
      await setLanguage(window, "en");
      await pointAndClick(window, timetableRow);
      await expect(window.getByTestId("artifact-note-editor")).toBeVisible();
      await captureStill(window, stillsDir, "narrow-drawer-note-light-en");
      await pointAndClick(window, window.getByTestId("artifact-drawer-close"));
      await expect(window.getByTestId("artifact-drawer")).toHaveCount(0);
      await setWindowSize(app, window, 1440, 900);
    }

    // 15. Open handed file -> opens Document in viewer.
    await pointAndClick(window, deckRow);
    await pointAndClick(window, window.getByTestId("artifact-file-open"));
    await expect(window.getByTestId("document-tab")).toBeVisible();

    // 16. Open Canvas -> opens Canvas in its own tab.
    await pointAndClick(window, window.getByTestId("sidebar-artifacts"));
    await pointAndClick(window, codexCanvasRow);
    await pointAndClick(window, window.getByTestId("artifact-drawer-open"));
    await expect(window.getByTestId("canvas-view")).toBeVisible();

    // 17. Open changed Note -> opens Note and goes straight to the change (#4084's Open).
    await pointAndClick(window, window.getByTestId("sidebar-artifacts"));
    await pointAndClick(window, timetableRow);
    await pointAndClick(window, window.getByTestId("artifact-drawer-open"));
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", timetableMindId);
    await expect(frontMind(window).locator("ins.proposal-insert").first()).toBeVisible();
  } finally {
    await codexClient?.close().catch(() => {});
    await app.close();
  }
});
