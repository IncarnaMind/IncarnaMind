import { chmod, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";

import { plainDeck } from "../tests/helpers/pptx";
import { allItem, allItems, openAll, openFromAllByKey, searchAll, showAllAs } from "./all";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  expectReadyDocuments,
  fromConversationMenu,
  frontMind,
  launchApp,
  motionSettled,
  pathsOpened,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";
import { callTool } from "./canvases";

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

async function showMadeByAi(window: Page) {
  await pointAndClick(window, window.locator('[data-testid="all-filter"][data-value="ai"]'));
}

async function captureStill(window: Page, stillsDir: string | null, name: string) {
  if (!stillsDir) return;
  await mkdir(stillsDir, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(stillsDir, `${name}.png`), animations: "disabled" });
}

const canvasHtml = (heading: string, subtitle: string, rows: readonly [string, string, string][]) =>
  `<!doctype html><html><head><meta charset='utf-8'><style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;margin:0;padding:28px 32px;background:#fff;color:#1c1c1e}h1{font-size:20px;margin:0 0 8px}p{font-size:14px;color:#52525b;margin:0 0 20px}table{width:100%;max-width:580px;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #e4e4e7}th{color:#71717a;font-weight:500}</style></head><body><h1>${heading}</h1><p>${subtitle}</p><table><thead><tr><th>Crossing</th><th>Delay</th><th>Note</th></tr></thead><tbody>${rows
    .map(([a, b, c]) => `<tr><td>${a}</td><td>${b}</td><td>${c}</td></tr>`)
    .join("")}</tbody></table></body></html>`;

test("All's Made by AI shows one item per thing however many versions, updates live, searches, filters, and the conversation's cards go to their tab", async () => {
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

    // 1. All's Made by AI, with nothing made yet: All is empty, with its ways in.
    await openAll(window);
    await showMadeByAi(window);
    await expect(window.getByTestId("all-empty")).toContainText("Nothing here yet");
    await pointAndClick(window, window.locator('[data-testid="all-filter"][data-value="all"]'));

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

    await openFromAllByKey(window, `mind:${briefMindId}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", briefMindId);

    const waitTurns = async (count: number) => {
      await expect
        .poll(
          () =>
            window.evaluate(async (id) => {
              const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              const list = await bridge.noteTurnsForMind(id);
              return list.filter((turn) => turn.outcome === "landed").length;
            }, briefMindId),
          { timeout: 45_000 },
        )
        .toBe(count);
    };

    const deckV1 = join(sources, "Board deck v1.pptx");
    await writeFile(
      deckV1,
      plainDeck([
        { title: "Board deck" },
        { lines: ["The 07:40 crossing leaves at 07:55 on weekdays."] },
      ]),
    );
    const deckV2 = join(sources, "Board deck v2.pptx");
    await writeFile(
      deckV2,
      plainDeck([
        { title: "Board deck — updated" },
        {
          lines: [
            "The 07:40 crossing leaves at 07:55 on weekdays.",
            "Freight vans load at pier one.",
          ],
        },
        { lines: ["Evening sailings now run every 30 minutes until 21:00."] },
        { lines: ["Harbour board summary with full weekly berth figures and passenger counts."] },
      ]),
    );

    // 3. Turn 1: creates Note, edits Ferry timetable (v1), publishes Canvas (v1), saves Word (v1), hands over deck (v1).
    await writeFile(join(bin, "mode"), "artifact-turn");
    await writeFile(
      join(bin, "mode.plan.json"),
      JSON.stringify({
        createNotes: [
          {
            title: "Ferry delays: what the interviews say",
            markdown:
              "# Ferry delays: what the interviews say\n\nThe 07:40 crossing from Kestrel Bay leaves late most weekdays because freight vans load first.\n",
          },
        ],
        editNotes: [
          {
            mindId: timetableMindId,
            changes: [
              { paragraph: "¶1", text: "The 07:40 crossing leaves at about 07:55 on weekdays." },
            ],
          },
        ],
        publishCanvases: [
          {
            title: "Kestrel Bay ferry delays",
            html: canvasHtml("Kestrel Bay ferry delays", "Version 1 — initial survey findings", [
              ["07:40", "+15 min", "Freight vans load first"],
              ["08:40", "+4 min", "Normal boarding"],
            ]),
          },
        ],
        word: true,
        files: [{ name: "Board deck.pptx", source: deckV1 }],
        reply:
          "Created the delays note, updated the timetable, published the board page, and saved the Word brief and deck.",
      }),
    );

    const group = window.locator('[data-testid="tab-group"][data-focused]');
    await pointAndClick(window, group.getByTestId("note-ask-input"));
    await window.keyboard.type("Write up the delays, fix the timetable, and make a board page");
    await window.keyboard.press("Enter");
    await waitTurns(1);

    const turn1Out = JSON.parse(await readFile(join(bin, "mode.plan.out.json"), "utf8")) as {
      createdMindId: string;
      canvasId: string;
    };
    expect(turn1Out.canvasId).toBeTruthy();

    // 4. Open All's Made by AI now (4 items: Ferry timetable was created by the User so it stays
    //    Added by you) and keep it open while Turn 2, Turn 3 and Codex update live.
    await openAll(window);
    await showMadeByAi(window);
    await showAllAs(window, "list");
    const rows = allItems(window);
    await expect(rows).toHaveCount(4);

    // 5. Turn 2 while All stays open: edits Ferry timetable (v2), updates Canvas (v2), updates deck (v2).
    //    Still 4 items: one per thing, not one per version.
    await writeFile(
      join(bin, "mode.plan.json"),
      JSON.stringify({
        editNotes: [
          {
            mindId: timetableMindId,
            changes: [
              {
                paragraph: "¶2+",
                text: "Morning freight vans board first at pier one before foot passengers.",
              },
            ],
          },
        ],
        updateCanvases: [
          {
            canvasId: turn1Out.canvasId,
            version: 1,
            title: "Kestrel Bay ferry delays",
            html: canvasHtml("Kestrel Bay ferry delays", "Version 2 — pier one freight breakdown", [
              ["07:40", "+15 min", "Freight vans load at pier one"],
              ["08:40", "+4 min", "Normal boarding"],
              ["17:10", "+9 min", "Peak commuter turnaround"],
            ]),
          },
        ],
        files: [{ name: "Board deck.pptx", source: deckV2 }],
        reply:
          "Added pier one freight details to the timetable, updated the board page, and refreshed the deck.",
      }),
    );
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.askInNote({
        mindId: id,
        words: "Add pier one freight details and refresh the board page and deck",
      });
    }, briefMindId);
    await waitTurns(2);
    await expect(rows).toHaveCount(4);

    // 6. Turn 3 while All stays open: edits Ferry timetable (v3) and updates Canvas (v3).
    await writeFile(
      join(bin, "mode.plan.json"),
      JSON.stringify({
        editNotes: [
          {
            mindId: timetableMindId,
            changes: [
              {
                paragraph: "¶2",
                text: "Afternoon and evening crossings run every 30 minutes until 21:00.",
              },
            ],
          },
        ],
        updateCanvases: [
          {
            canvasId: turn1Out.canvasId,
            version: 2,
            title: "Kestrel Bay ferry delays",
            html: canvasHtml("Kestrel Bay ferry delays", "Version 3 — final board summary", [
              ["07:40", "+15 min", "Freight vans load at pier one"],
              ["08:40", "+4 min", "Normal boarding"],
              ["17:10", "+9 min", "Peak commuter turnaround"],
              ["20:30", "On time", "New evening 30-min sailing"],
            ]),
          },
        ],
        reply: "Added the evening sailings to the timetable and finalized the board page.",
      }),
    );
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.askInNote({
        mindId: id,
        words: "Add evening sailings and finalize the board page",
      });
    }, briefMindId);
    await waitTurns(3);
    await expect(rows).toHaveCount(4);

    // 7. Codex publishes a Canvas (v1) and updates it (v2) while All stays open: one more item.
    codexClient = new Client({ name: "codex-test", version: "1.0.0" });
    await codexClient.connect(new StdioClientTransport({ ...codexLaunch, stderr: "pipe" }));
    const codexPublished = await callTool<{ canvasId: string }>(codexClient, "publish_canvas", {
      title: "Harbour tide chart",
      html: canvasHtml("Harbour tide chart", "Morning tides (v1)", [
        ["02:05", "Low", "0.9 m"],
        ["08:15", "High", "4.2 m"],
      ]),
      folderId,
    });
    await callTool<{ canvasId: string }>(codexClient, "update_canvas", {
      canvasId: codexPublished.canvasId,
      version: 1,
      title: "Harbour tide chart",
      html: canvasHtml("Harbour tide chart", "Full-day tides (v2)", [
        ["02:05", "Low", "0.9 m"],
        ["08:15", "High", "4.2 m"],
        ["14:30", "Low", "1.1 m"],
        ["20:40", "High", "4.0 m"],
      ]),
    });
    await expect(rows).toHaveCount(5);

    // 8. Each card's line says what it is and which program made it; Ferry timetable stays under Added by you.
    await openAll(window);
    await showAllAs(window, "grid");
    await expect(
      allItem(window, "Ferry delays: what the interviews say").getByTestId("all-meta"),
    ).toContainText("Claude Code");
    await expect(allItem(window, "Kestrel Bay ferry delays").getByTestId("all-meta")).toContainText(
      "Page · Claude Code",
    );
    await expect(allItem(window, "Harbour tide chart").getByTestId("all-meta")).toContainText(
      "Page · Codex",
    );
    await expect(allItem(window, /^Board deck/, false).getByTestId("all-meta")).toContainText(
      "Deck · Claude Code",
    );

    // 9. Search by name.
    await searchAll(window, "tide chart");
    await expect(rows).toHaveCount(1);
    await expect(allItem(window, "Harbour tide chart")).toBeVisible();
    await searchAll(window, "nonexistent xyz");
    await expect(window.getByTestId("all-no-matches")).toBeVisible();
    await searchAll(window, "");
    await expect(rows).toHaveCount(5);

    // 10. Filter by format: the two pages.
    await pointAndClick(window, window.getByTestId("all-filter-button"));
    await pointAndClick(
      window,
      window.locator('[data-testid="all-filter-kind"][data-value="page"]'),
    );
    await window.keyboard.press("Escape");
    await expect(rows).toHaveCount(2);
    await pointAndClick(window, window.getByTestId("all-filter-button"));
    await pointAndClick(window, window.getByTestId("all-filter-clear"));
    await window.keyboard.press("Escape");
    await expect(rows).toHaveCount(5);

    // 11. Deleting the Note the AI made takes it out of All, into Recently deleted.
    const delaysMindId = turn1Out.createdMindId;
    expect(delaysMindId).toBeTruthy();
    await window.evaluate(async (id) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.deleteMind(id);
    }, delaysMindId);
    await expect(rows).toHaveCount(4);
    await expect(allItem(window, "Ferry delays: what the interviews say")).toHaveCount(0);
    await expect(window.getByTestId("deleted-heading")).toBeVisible();

    // User-created Note edited later by AI stays in Added by you.
    await pointAndClick(window, window.locator('[data-testid="all-filter"][data-value="added"]'));
    await expect(allItem(window, "Ferry timetable")).toBeVisible();
    await showMadeByAi(window);

    if (stillsDir) {
      await setTheme(window, "light");
      await captureStill(window, stillsDir, "list-light-en");
      await setTheme(window, "dark");
      await captureStill(window, stillsDir, "list-dark-en");
      await setLanguage(window, "zh-CN");
      await captureStill(window, stillsDir, "list-dark-zh");
      await setTheme(window, "light");
      await captureStill(window, stillsDir, "list-light-zh");
      await setLanguage(window, "en");
    }

    // 16. Open conversation on Harbour brief in left column and read its reply cards.
    await pointAndClick(window, window.locator('[data-testid="all-filter"][data-value="all"]'));
    await openFromAllByKey(window, `mind:${briefMindId}`);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", briefMindId);
    // Open the conversation panel and move it to the left column.
    if ((await window.getByTestId("note-column").count()) === 0) {
      await pointAndClick(window, group.getByTestId("note-ask-handle-toggle"));
      const panel = group.getByTestId("note-ask-panel");
      await expect(panel).toBeVisible();
      await fromConversationMenu(window, panel, "conversation-move-left");
    }
    const column = window.getByTestId("note-column");
    await expect(column).toBeVisible();

    const turns = column.getByTestId("note-column-turn");
    await expect(turns).toHaveCount(3);
    const turn2 = turns.nth(1);
    const turn2NoteCard = turn2
      .locator('[data-testid="note-column-made"][data-artifact-kind="note"]')
      .first();
    const turn2CanvasCard = turn2
      .locator('[data-testid="note-column-made"][data-artifact-kind="canvas"]')
      .first();
    const turn2DeckCard = turn2
      .locator('[data-testid="note-column-saved"][data-artifact-kind="file"]')
      .first();

    await expect(turn2NoteCard.locator(".note-column-made-title")).toHaveText("Ferry timetable");
    await expect(turn2NoteCard.locator(".note-column-made-kind")).toContainText("Version 2");
    await expect(turn2CanvasCard.locator(".note-column-made-title")).toHaveText(
      "Kestrel Bay ferry delays",
    );
    await expect(turn2CanvasCard.locator(".note-column-made-kind")).toHaveText(
      "Canvas · Version 2",
    );
    await expect(turn2DeckCard.locator(".note-column-made-title")).toHaveText("Board deck");
    await expect(turn2DeckCard.getByTestId("note-column-saved-kind")).toHaveText(
      "PowerPoint · Version 2",
    );
    await expect(turn2DeckCard.getByTestId("note-column-saved-open")).toHaveText("Open");
    await expect(turn2DeckCard.getByTestId("note-column-saved-check")).toHaveText("Check");
    await expect(turn2DeckCard.getByTestId("note-column-saved-more")).toBeVisible();
    // Turn 1's Word file card has the same actions in the same order: Open, quiet Check, More menu.
    const turn1WordCard = turns
      .nth(0)
      .locator('[data-testid="note-column-saved"][data-artifact-kind="word"]')
      .first();
    await expect(turn1WordCard.getByTestId("note-column-saved-open")).toHaveText("Open");
    await expect(turn1WordCard.getByTestId("note-column-saved-check")).toHaveText("Check");
    await expect(turn1WordCard.getByTestId("note-column-saved-more")).toBeVisible();

    // A card goes to the thing's own tab, never to a preview beside it (#4154).
    const tabs = (which = "") => window.locator(`[role="tab"][data-tab-id]${which}`);
    const closeTabs = async (which: string) => {
      for (let left = await tabs(which).count(); left > 0; left--) {
        await pointAndClick(window, tabs(which).first().locator("..").getByTestId("tab-close"));
        await expect(tabs(which)).toHaveCount(left - 1);
      }
    };
    const showBrief = async () => {
      await pointAndClick(window, tabs(`[data-mind-id="${briefMindId}"]`));
      await expect(frontMind(window)).toHaveAttribute("data-mind-id", briefMindId);
      await expect(turns).toHaveCount(4);
    };
    const pressCard = async (card: Locator, testId = "note-column-made-main") => {
      await pointAndClick(window, card.getByTestId(testId));
    };
    const capturePair = async (name: string) => {
      if (!stillsDir) return;
      await captureStill(window, stillsDir, `${name}-light-en`);
      await setLanguage(window, "zh-CN");
      await captureStill(window, stillsDir, `${name}-light-zh`);
      await setLanguage(window, "en");
    };

    // 17. The Note in front, which the AI just wrote in: its card stays there, at that paragraph.
    await writeFile(
      join(bin, "mode.plan.json"),
      JSON.stringify({
        editNotes: [
          {
            changes: [
              { paragraph: "¶2", text: "The south quay holds 21 boats since the new pontoon." },
            ],
          },
        ],
        reply: "Updated the south quay count.",
      }),
    );
    await pointAndClick(window, column.getByTestId("note-ask-input"));
    await window.keyboard.type("Update the south quay count");
    await window.keyboard.press("Enter");
    await waitTurns(4);
    await expect(turns).toHaveCount(4);
    const ownCard = turns
      .nth(3)
      .locator('[data-testid="note-column-made"][data-artifact-kind="note"]');
    await expect(ownCard.locator(".note-column-made-title")).toHaveText("Harbour brief");
    const caretBlock = () =>
      window.evaluate(() => {
        const anchor = document.getSelection()?.anchorNode;
        const element = anchor instanceof Element ? anchor : anchor?.parentElement;
        return element?.closest(".mind-editor p")?.textContent ?? "";
      });
    await pointAndClick(window, frontMind(window).locator(".mind-editor p").first());
    await expect.poll(caretBlock).toContain("north quay");
    const openTabs = await tabs().count();
    await pressCard(ownCard);
    await expect.poll(caretBlock).toContain("21 boats");
    await expect(tabs()).toHaveCount(openTabs);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", briefMindId);
    await capturePair("card-note-in-front");

    // 18. A Note that isn't open gets one tab, at the change that waits there.
    const timetableTab = tabs(`[data-mind-id="${timetableMindId}"]`);
    await closeTabs(`[data-mind-id="${timetableMindId}"]`);
    const withoutTimetable = await tabs().count();
    await pressCard(turn2NoteCard);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", timetableMindId);
    await expect(timetableTab).toHaveCount(1);
    await expect(tabs()).toHaveCount(withoutTimetable + 1);
    await expect(frontMind(window).locator("ins.proposal-insert").first()).toBeVisible();
    await capturePair("card-note-opened");

    // 19. Open in another tab: that tab comes to the front, and there is no second one.
    await showBrief();
    await pressCard(turn2NoteCard);
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", timetableMindId);
    await expect(timetableTab).toHaveCount(1);
    await expect(tabs()).toHaveCount(withoutTimetable + 1);

    // 20. A page: one tab when it isn't open, the same tab after that.
    const canvasTab = tabs(`[data-canvas-id="${turn1Out.canvasId}"]`);
    await showBrief();
    await closeTabs(`[data-canvas-id="${turn1Out.canvasId}"]`);
    const withoutCanvas = await tabs().count();
    for (let press = 0; press < 2; press++) {
      await pressCard(turn2CanvasCard);
      await expect(window.getByTestId("canvas-view")).toBeVisible();
      await expect(canvasTab).toHaveAttribute("aria-selected", "true");
      await expect(canvasTab).toHaveCount(1);
      await expect(tabs()).toHaveCount(withoutCanvas + 1);
      await showBrief();
    }

    // 21. A deck opens beside the Note; behind another file's tab, its card brings it back.
    await closeTabs('[data-kind="document"]');
    const withoutFiles = await tabs().count();
    await pressCard(turn2DeckCard, "note-column-saved-main");
    await expect(window.getByTestId("viewer")).toBeVisible();
    const deckTab = tabs('[data-kind="document"]').filter({ hasText: "Board deck" });
    await expect(deckTab).toHaveAttribute("aria-selected", "true");
    await expect(tabs()).toHaveCount(withoutFiles + 1);
    await capturePair("card-deck-opened");
    // Kept, so the next file's preview tab doesn't take its place.
    await deckTab.dblclick();
    await expect(deckTab).not.toHaveAttribute("data-preview", "true");

    // 22. A Word file's card goes to its tab here; only its Open button opens Word.
    const wordCard = turns
      .nth(0)
      .locator('[data-testid="note-column-saved"][data-artifact-kind="word"]');
    await pressCard(wordCard, "note-column-saved-main");
    const wordTab = tabs('[data-kind="document"]').filter({ hasText: "Harbour brief" });
    await expect(wordTab).toHaveAttribute("aria-selected", "true");
    await expect(deckTab).toHaveAttribute("aria-selected", "false");
    expect(await pathsOpened(app)).toEqual([]);
    await pressCard(turn2DeckCard, "note-column-saved-main");
    await expect(deckTab).toHaveAttribute("aria-selected", "true");
    await expect(deckTab).toHaveCount(1);
    await expect(tabs()).toHaveCount(withoutFiles + 2);
    await pointAndClick(window, wordCard.getByTestId("note-column-saved-open"));
    await expect.poll(() => pathsOpened(app)).toEqual([expect.stringMatching(/\.docx$/)]);

    // 23. Open on a Note card does the same as pressing it.
    await pointAndClick(window, turn2NoteCard.getByTestId("note-column-made-open"));
    await expect(frontMind(window)).toHaveAttribute("data-mind-id", timetableMindId);
    await expect(timetableTab).toHaveCount(1);
  } finally {
    await codexClient?.close().catch(() => {});
    await app.close();
  }
});
