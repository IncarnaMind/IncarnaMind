import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { openDatabase } from "../src/core/storage";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { translate } from "../src/shared/i18n";
import { buildPdf } from "../tests/helpers/pdf";
import { plainDeck } from "../tests/helpers/pptx";
import { sheetWithRows } from "../tests/helpers/sheetRows";
import { wordFile } from "../tests/helpers/word";
import {
  allItem,
  allItems,
  allPage,
  openAll,
  openDocumentFromAll,
  openFolderInAll,
  searchAll,
  showAllAs,
} from "./all";
import {
  addDocuments,
  capture,
  checkNote,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openViewerVersions,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";
import { callTool, connectCanvasAgent, publishCanvas } from "./canvases";
import { connectOwnAiStandIn, installOwnAiDriverShim, writeOwnAiCheckConfig } from "./ownAiStandIn";

/*
 * All (#4169): every Document, Note, meeting and page in one list, each opened by the one opener
 * in its one tab; the keys and the selection of its grid and list; Recently deleted at its foot;
 * a Library of 2,000 Documents; and the sidebar's Conversations, 200 of them.
 */

let dataDir: string;
let home: string;
let sources: string;
let bin: string;
let scenario: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await createDataFolder();
  sources = await createDataFolder();
  bin = await createDataFolder();
  scenario = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(sources);
  await removeDataFolder(bin);
  await removeDataFolder(scenario);
});

const selectedTab = (window: Page) =>
  window.locator('[data-testid="tab-group"][data-focused] [data-tab-id][aria-selected="true"]');

/** Opens the item from All and says which tab it opened in, then shows All again. */
async function openAndCount(window: Page, item: Locator, kind: string, title: RegExp) {
  await item.getByTestId("all-open").click();
  await expect(selectedTab(window)).toHaveAttribute("data-kind", kind);
  await expect(selectedTab(window)).toHaveAccessibleName(title);
  const tabs = await window.locator("[data-tab-id]").count();
  await openAll(window);
  await item.getByTestId("all-open").click();
  await expect(selectedTab(window)).toHaveAccessibleName(title);
  // The same item, opened again: its tab comes forward, never a second one.
  await expect(window.locator("[data-tab-id]")).toHaveCount(tabs);
  await openAll(window);
}

const shownKinds = async (window: Page) =>
  (
    await allItems(window).evaluateAll((items) =>
      items.map((each) => each.getAttribute("data-item")),
    )
  ).sort();

test("every kind of item is in All, said by its kind and its maker, and opens in its one tab", async () => {
  test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
  test.setTimeout(180_000);
  const first = await launchApp(dataDir, { home });
  let meetingMindId = "";
  try {
    await dismissChatSetup(first.window);
    meetingMindId = await (await coreOf(first.window)).evaluate(async (core) => {
      const meeting = await core.createMeeting();
      await core.renameMind(meeting.mindId, "Harbour standup");
      return meeting.mindId;
    });
  } finally {
    await first.app.close();
  }
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  try {
    db.run("UPDATE meetings SET status='stopped' WHERE mind_id=?", [meetingMindId]);
  } finally {
    db.close();
  }

  const { app, window } = await launchApp(dataDir, { home });
  try {
    await setWindowSize(app, window, 1100, 800);
    await dismissChatSetup(window);
    const pdf = join(sources, "Tide tables.pdf");
    const markdown = join(sources, "Pier notes.md");
    await writeFile(pdf, buildPdf([{ lines: ["Harbour times", "High water at six."] }]));
    await writeFile(markdown, "# Pier notes\n\nThe pier opens at six.\n");
    await addDocuments(window, [pdf, markdown]);
    await (await coreOf(window)).evaluate((core) =>
      core.createMind({ title: "Budget plan", headed: true }),
    );

    const agent = await connectCanvasAgent(window);
    await publishCanvas(agent, "Harbour roadmap", "<h1>Harbour roadmap</h1>");
    const handed = {
      "Harbour review.pptx": plainDeck([{ title: "Harbour review" }, { lines: ["Tides"] }]),
      "Harbour costs.xlsx": sheetWithRows("Costs", [{ cells: ["Rent", 14000] }]),
      "Harbour letter.docx": wordFile({ body: "<w:p><w:r><w:t>Dear harbour</w:t></w:r></w:p>" }),
      "Harbour brief.pdf": buildPdf([{ lines: ["Harbour brief"] }]),
    };
    for (const [name, bytes] of Object.entries(handed)) {
      const path = join(sources, name);
      await writeFile(path, bytes);
      await callTool(agent, "hand_over_file", { path });
    }
    await agent.close();

    const page = await openAll(window);
    const everything = [
      "Tide tables",
      "Pier notes",
      "Budget plan",
      "Harbour standup",
      "Harbour roadmap",
      "Harbour review",
      "Harbour costs",
      "Harbour letter",
      "Harbour brief",
    ];
    for (const name of everything) await expect(allItem(window, name, false).first()).toBeVisible();

    // A grid card says its kind, then its maker or "added by you"; never-checked items show no Check chip.
    const meta = (name: string) => allItem(window, name, false).first().getByTestId("all-meta");
    await expect(meta("Tide tables")).toContainText("PDF · added by you");
    await expect(meta("Harbour review")).toContainText("Deck · Claude Code · Not cited");
    await expect(meta("Harbour roadmap")).toContainText("Page · Claude Code");
    await expect(meta("Harbour standup")).toContainText("Meeting");
    for (const unchecked of ["Tide tables", "Budget plan", "Harbour roadmap", "Harbour review"]) {
      await expect(allItem(window, unchecked).getByTestId("all-check")).toHaveCount(0);
    }

    // Every kind shows its small coloured mark before its name, with the card's meta aligned to the name.
    const expectedTones: Record<string, string> = {
      "Harbour letter": "word",
      "Harbour review": "deck",
      "Harbour costs": "workbook",
      "Harbour roadmap": "page",
      "Harbour standup": "meeting",
      "Budget plan": "note",
      "Tide tables": "file",
      "Pier notes": "file",
    };
    for (const [name, tone] of Object.entries(expectedTones)) {
      await expect(
        allItem(window, name, false).first().getByTestId("all-kind-mark"),
      ).toHaveAttribute("data-kind-tone", tone);
    }
    const card = allItem(window, "Harbour letter", false).first();
    const [openBox, metaBox] = await Promise.all([
      card.getByTestId("all-open").boundingBox(),
      card.getByTestId("all-meta").boundingBox(),
    ]);
    expect(metaBox?.x).toBeCloseTo(openBox?.x ?? -1, 0);

    // Added by you, Made by AI and Meetings partition every item cleanly.
    const filter = (value: string) =>
      page.locator(`[data-testid="all-filter"][data-value="${value}"]`).click();
    await filter("added");
    await expect(allItems(window)).toHaveCount(3);
    await expect(allItem(window, "Tide tables", false)).toBeVisible();
    await expect(allItem(window, "Pier notes", false)).toBeVisible();
    await expect(allItem(window, "Budget plan", false)).toBeVisible();
    await filter("ai");
    await expect(allItems(window)).toHaveCount(5);
    await expect(allItem(window, "Pier notes", false)).toHaveCount(0);
    await expect(allItem(window, "Budget plan", false)).toHaveCount(0);
    await filter("meetings");
    await expect(allItems(window)).toHaveCount(1);
    await expect(allItem(window, "Harbour standup", false)).toBeVisible();
    await filter("all");
    expect(await shownKinds(window)).toHaveLength(everything.length);

    // One opener for every kind, in the grid and in the list.
    await openAndCount(window, allItem(window, "Budget plan"), "mind", /Budget plan/);
    await openAndCount(window, allItem(window, "Harbour standup"), "mind", /Harbour standup/);
    await openAndCount(window, allItem(window, "Harbour roadmap"), "canvas", /Harbour roadmap/);
    await showAllAs(window, "list");
    // "Not cited" sits beside the name in list view; the Check column stays for Check states only.
    const reviewRow = allItem(window, "Harbour review", false);
    await expect(reviewRow.getByTestId("document-not-cited")).toBeVisible();
    await expect(reviewRow.getByTestId("all-check-cell")).toHaveText("");
    await openAndCount(window, allItem(window, "Tide tables", false), "document", /Tide tables/);
    await openAndCount(
      window,
      allItem(window, "Harbour review", false),
      "document",
      /Harbour review/,
    );
    await openAndCount(
      window,
      allItem(window, "Harbour costs", false),
      "document",
      /Harbour costs/,
    );
    await openAndCount(
      window,
      allItem(window, "Harbour letter", false),
      "document",
      /Harbour letter/,
    );
  } finally {
    await app.close();
  }
});

for (const language of ["en", "zh-CN"] as const) {
  const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(language, key, params);

  test(`All's keys and selection: arrows, F2, /, ⌘-click with Move, Esc, ⌘⌫ and Recently deleted (${language})`, async () => {
    test.setTimeout(120_000);
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await setWindowSize(app, window, 1100, 800);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await (await coreOf(window)).evaluate(async (core) => {
        await core.createLibraryGroup({ name: "Clients", description: "" });
        for (const title of ["Alpha", "Beta", "Gamma"]) {
          await core.createMind({ title, headed: true });
        }
      });
      const page = await openAll(window);
      await expect(page.getByTestId("all-heading")).toHaveText(t("all.title"));
      await showAllAs(window, "list");
      const opener = (name: string) => allItem(window, name).getByTestId("all-open");

      // Home goes to the first item, End to the last, and the arrows from item to item.
      const openers = page.locator("[data-all-open]");
      await opener("Beta").focus();
      await window.keyboard.press("Home");
      await expect(openers.nth(0)).toBeFocused();
      await window.keyboard.press("ArrowDown");
      await expect(openers.nth(1)).toBeFocused();
      await window.keyboard.press("End");
      await expect(openers.nth(2)).toBeFocused();
      await window.keyboard.press("ArrowUp");
      await expect(openers.nth(1)).toBeFocused();

      // F2 renames the item in place.
      await opener("Alpha").focus();
      await window.keyboard.press("F2");
      await window.keyboard.press("ControlOrMeta+a");
      await window.keyboard.type("Alpha two");
      await window.keyboard.press("Enter");
      await expect(opener("Alpha two")).toBeVisible();

      // / goes to the search, which finds by name.
      await opener("Alpha two").focus();
      await window.keyboard.press("/");
      await expect(window.getByTestId("all-search")).toBeFocused();
      await window.keyboard.type("gam");
      await expect(allItems(window)).toHaveCount(1);
      await searchAll(window, "");
      await expect(allItems(window)).toHaveCount(3);

      // ⌘-click selects several; the bar moves them together, and Esc clears the selection.
      await opener("Beta").click({ modifiers: ["ControlOrMeta"] });
      await opener("Gamma").click({ modifiers: ["ControlOrMeta"] });
      const bar = window.getByTestId("all-selection");
      await expect(bar.getByRole("status")).toHaveText(t("all.selected", { count: "2" }));
      await window.keyboard.press("Escape");
      await expect(bar).toHaveCount(0);

      // ⌘A selects every item shown; Escape clears; Shift+ArrowDown extends selection from focus.
      await opener("Alpha two").focus();
      await window.keyboard.press("ControlOrMeta+a");
      await expect(bar.getByRole("status")).toHaveText(t("all.selected", { count: "3" }));
      await window.keyboard.press("Escape");
      await expect(bar).toHaveCount(0);
      await opener("Alpha two").focus();
      await window.keyboard.press("Shift+ArrowDown");
      await expect(bar.getByRole("status")).toHaveText(t("all.selected", { count: "2" }));
      await window.keyboard.press("Escape");
      await expect(bar).toHaveCount(0);

      await opener("Beta").click({ modifiers: ["ControlOrMeta"] });
      await opener("Gamma").click({ modifiers: ["ControlOrMeta"] });
      await bar.getByTestId("all-selection-move").click();
      const picker = window.getByTestId("move-to-picker");
      await picker.getByTestId("move-to-option").filter({ hasText: "Clients" }).click();
      await expect(allItem(window, "Beta").getByTestId("all-folder")).toHaveText("Clients");
      await expect(allItem(window, "Gamma").getByTestId("all-folder")).toHaveText("Clients");

      // ⌘⌫ moves the item to Recently deleted, at the page's foot, which restores it.
      await opener("Alpha two").focus();
      await window.keyboard.press("ControlOrMeta+Backspace");
      await expect(allItem(window, "Alpha two")).toHaveCount(0);
      const deleted = window.getByTestId("recently-deleted");
      const heading = deleted.getByTestId("deleted-heading");
      await expect(heading).toHaveText(t("all.deleted", { count: "1" }));
      await heading.click();
      const row = deleted.getByTestId("deleted-item").filter({ hasText: "Alpha two" });
      await row.hover();
      await row.getByTestId("deleted-restore").click();
      await expect(opener("Alpha two")).toBeVisible();
      // With nothing in it, the line is gone.
      await expect(deleted).toHaveCount(0);

      // Deleted permanently, after asking, it is gone from both.
      await opener("Alpha two").focus();
      await window.keyboard.press("ControlOrMeta+Backspace");
      await expect(heading).toHaveText(t("all.deleted", { count: "1" }));
      if ((await heading.getAttribute("aria-expanded")) !== "true") await heading.click();
      await row.hover();
      await row.getByTestId("deleted-delete").click();
      await window.getByTestId("confirm-delete-permanently").click();
      await expect(deleted).toHaveCount(0);
      await expect(allItem(window, "Alpha two")).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}

test("2,000 Documents and 500 Notes: All draws only what is in sight, and one search reaches any of them", async () => {
  test.setTimeout(360_000);
  const count = 2_000;
  const noteCount = 500;
  for (let at = 0; at < count; at++) {
    await writeFile(join(sources, `Note ${at}.md`), `# Note ${at}\n\nHarbour tides, note ${at}.\n`);
  }
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await setWindowSize(app, window, 1100, 800);
    await dismissChatSetup(window);
    const core = await coreOf(window);
    await core.evaluate(async (core, total) => {
      for (let at = 0; at < total; at++) {
        await core.createMind({ title: `Journal ${at}` });
      }
    }, noteCount);
    await core.evaluate((core, path) => core.addLinkedFolder(path), sources);
    await expect
      .poll(
        () =>
          core.evaluate(
            async (core) =>
              (await core.listDocuments()).filter((each) => each.status === "ready").length,
          ),
        { timeout: 300_000 },
      )
      .toBe(count);

    await openAll(window);
    for (const shown of ["grid", "list"] as const) {
      await showAllAs(window, shown);
      await expect(allItems(window).first()).toBeVisible();
      expect(await allItems(window).count()).toBeLessThan(200);
    }
    // End goes to the last item, drawn once it is scrolled to.
    await allItems(window).first().getByTestId("all-open").focus();
    await window.keyboard.press("End");
    await expect(allPage(window).locator("[data-all-open]:focus")).toHaveCount(1);
    // No row shows above the column names (#5129).
    const names = allPage(window).locator('[role="grid"] > [aria-hidden="true"]').first();
    const topOf = async (part: Locator) => (await part.boundingBox())?.y;
    expect(await topOf(names)).toBe(await topOf(window.getByTestId("all-scroller")));

    await searchAll(window, "Journal 499");
    const foundNote = allItem(window, "Journal 499");
    await expect(foundNote).toHaveCount(1);
    await foundNote.getByTestId("all-open").press("Enter");
    await expect(selectedTab(window)).toHaveAttribute("data-kind", "mind");
    await expect(selectedTab(window)).toHaveAccessibleName("Journal 499");

    await openAll(window);
    await searchAll(window, "Note 1999");
    const found = allItem(window, /^Note 1999(\.md)?$/);
    await expect(found).toHaveCount(1);
    await found.getByTestId("all-open").press("Enter");
    await expect(selectedTab(window)).toHaveAttribute("data-kind", "document");
    await expect(selectedTab(window)).toHaveAccessibleName(/Note 1999/);
  } finally {
    await app.close();
  }
});

/** Makes `count` Notes, each with a conversation with the User's own AI, the last one newest. */
async function seedConversations(count: number): Promise<void> {
  const first = await launchApp(dataDir, { home });
  let minds: { id: string; title: string }[] = [];
  try {
    await dismissChatSetup(first.window);
    minds = await first.window.evaluate(async (count) => {
      const made: { id: string; title: string }[] = [];
      for (let at = 0; at < count; at++) {
        // The first Note has no title: its conversation is named by its first request.
        const title = at === 0 ? "" : `Harbour note ${at}`;
        const mind = await (
          globalThis as unknown as { incarnamind: CoreBridge }
        ).incarnamind.createMind({ title });
        made.push({ id: mind.id, title });
      }
      return made;
    }, count);
  } finally {
    await first.app.close();
  }
  const db = openDatabase(join(dataDir, "incarnamind.db"));
  try {
    const start = Date.parse("2026-11-01T09:00:00.000Z");
    minds.forEach((mind, at) => {
      const when = new Date(start + at * 60_000).toISOString();
      const conversation = randomUUID();
      db.run(
        `INSERT INTO own_ai_conversations (id, mind_id, pairing_id, session_id, created_at, updated_at)
         VALUES (?, ?, 'pairing-test', ?, ?, ?)`,
        [conversation, mind.id, `session-${at}`, when, when],
      );
      db.run(
        `INSERT INTO own_ai_turns (id, conversation_id, mind_id, mind_title, request, outcome, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'done', ?, ?)`,
        [
          randomUUID(),
          conversation,
          mind.id,
          mind.title,
          `Draft the tide summary ${at}`,
          when,
          when,
        ],
      );
      db.run(
        `INSERT INTO own_ai_conversation_notes (id, conversation_id, mind_id, mind_title, touched_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [randomUUID(), conversation, mind.id, mind.title, when, when, when],
      );
    });
  } finally {
    db.close();
  }
}

for (const language of ["en", "zh-CN"] as const) {
  test(`200 conversations in the sidebar, newest first: each opens its Note, renames, and deletes without the Note (${language})`, async () => {
    test.setTimeout(180_000);
    await seedConversations(200);
    const { app, window } = await launchApp(dataDir, { home });
    try {
      await setWindowSize(app, window, 1100, 800);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      const section = window.getByTestId("sidebar-conversations");
      await expect(section).toHaveAccessibleName(translate(language, "sidebar.conversations"));
      const scroller = section.getByTestId("sidebar-conversations-scroller");
      const rows = section.getByTestId("sidebar-conversation");
      const open = (row: Locator) => row.getByTestId("sidebar-conversation-open");
      await expect(open(rows.first())).toHaveText("Harbour note 199");
      expect(await rows.count()).toBeLessThan(100);

      // Scrolling to the bottom reaches the oldest conversation, named by its first request.
      await scroller.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await expect(rows.filter({ hasText: "Draft the tide summary 0" })).toBeVisible();

      // Scrolling to the middle reaches Harbour note 49 and opens its Note.
      await scroller.evaluate((el) => {
        el.scrollTop = 150 * 28;
      });
      const middle = rows.filter({ hasText: "Harbour note 49" });
      await expect(middle).toBeVisible();
      await open(middle).click();
      await expect(selectedTab(window)).toHaveAttribute("data-kind", "mind");
      await expect(selectedTab(window)).toHaveAccessibleName("Harbour note 49");

      // Back to the top: ⋯ renames it.
      await scroller.evaluate((el) => {
        el.scrollTop = 0;
      });
      await expect(open(rows.first())).toHaveText("Harbour note 199");
      const row = rows.first();
      await row.hover();
      await row.getByTestId("sidebar-conversation-more").click();
      await window.getByTestId("sidebar-conversation-rename").click();
      await window.keyboard.press("ControlOrMeta+a");
      await window.keyboard.type("Tide talk");
      await window.keyboard.press("Enter");
      await expect(open(rows.first())).toHaveText("Tide talk");

      // By keyboard: ⌘⌫ on the row asks, and deleting it keeps its Note.
      await open(rows.first()).focus();
      await window.keyboard.press("ControlOrMeta+Backspace");
      await window.getByTestId("confirm-delete-note-conversation").click();
      await expect(open(rows.first())).toHaveText("Harbour note 198");
      await searchAll(window, "Harbour note 199");
      await expect(allItem(window, "Harbour note 199")).toBeVisible();

      // From its ⋯ menu, the same.
      await rows.first().hover();
      await pointAndClick(window, rows.first().getByTestId("sidebar-conversation-more"));
      await pointAndClick(window, window.getByTestId("sidebar-conversation-delete"));
      await pointAndClick(window, window.getByTestId("confirm-delete-note-conversation"));
      await expect(open(rows.first())).toHaveText("Harbour note 197");
    } finally {
      await app.close();
    }
  });
}

for (const language of ["en", "zh-CN"] as const) {
  const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(language, key, params);

  test(`All shows each item's Check state from checkStates on grid cards and list rows (${language})`, async () => {
    test.setTimeout(180_000);
    const claudeBin = await installOwnAiDriverShim(bin);
    const { app, window } = await launchApp(dataDir, {
      home,
      ownAi: claudeBin,
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
    });
    try {
      await setWindowSize(app, window, 1100, 800);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);

      const tides = join(sources, "Tides.pdf");
      const report = join(sources, "Harbour report.pdf");
      await writeFile(
        tides,
        buildPdf([
          {
            lines: [
              "Harbour times",
              "Harbours publish the times of high water every 12 months.",
              "Spring tides happen at new moon and at full moon.",
            ],
          },
        ]),
      );
      await writeFile(
        report,
        buildPdf([
          {
            lines: [
              "Harbour report",
              "Harbours publish the times of high water every 6 months.",
              "Spring tides happen at new moon and at full moon.",
            ],
          },
        ]),
      );
      await addDocuments(window, [tides, report]);

      // One Note left unchecked, one Note checked with all claims supported.
      await (await coreOf(window)).evaluate((core) =>
        core.createMind({ title: "Draft memo", headed: true }),
      );
      const checkedNoteId = await writeNote(window, "Verified memo", [
        { text: "Harbours publish the times of high water every 12 months." },
      ]);
      await (await coreOf(window)).evaluate(
        (core, mindId) =>
          core.changeLayout("main", {
            type: "open",
            item: { kind: "mind", mindId },
            preview: false,
            focus: true,
          }),
        checkedNoteId,
      );
      await checkNote(window);
      await expect(window.getByTestId("note-check").first()).toHaveAttribute(
        "data-state",
        "checked",
        { timeout: 30_000 },
      );

      // One file checked with a contradicted claim (#4170).
      await writeOwnAiCheckConfig(scenario, {
        truth: [
          {
            match: "every 6 months",
            verdict: "contradicted",
            sourceQuote: "Harbours publish the times of high water every 12 months.",
          },
        ],
      });
      await openDocumentFromAll(window, "Harbour report");
      const fileCheck = window.getByTestId("file-check").getByTestId("note-check");
      await pointAndClick(window, fileCheck);
      await expect(fileCheck).toHaveAttribute("data-state", "look", { timeout: 30_000 });

      // One Note checked live, held mid-run so core.checkStates reports "checking".
      const holdFile = join(scenario, "hold");
      const readyFile = join(scenario, "ready");
      await writeFile(holdFile, "1");
      await writeOwnAiCheckConfig(scenario, { holdFile, readyFile });
      const liveNoteId = await writeNote(window, "Live check memo", [
        { text: "Harbours publish the times of high water every 12 months." },
        { text: "Spring tides happen at new moon and at full moon." },
      ]);
      await (await coreOf(window)).evaluate(
        (core, mindId) =>
          core.changeLayout("main", {
            type: "open",
            item: { kind: "mind", mindId },
            preview: false,
            focus: true,
          }),
        liveNoteId,
      );
      await checkNote(window);
      await expect(window.getByTestId("note-check").first()).toHaveAttribute(
        "data-state",
        "checking",
        { timeout: 30_000 },
      );

      const expectStates = async () => {
        await expect(allItem(window, "Tides").getByTestId("all-check")).toHaveCount(0);
        await expect(allItem(window, "Draft memo").getByTestId("all-check")).toHaveCount(0);
        const liveChip = allItem(window, "Live check memo").getByTestId("all-check");
        await expect(liveChip).toHaveText(t("all.check.checking", { done: 0, total: 2 }));
        await expect(liveChip).toHaveAttribute("data-tone", "checking");
        const verifiedChip = allItem(window, "Verified memo").getByTestId("all-check");
        await expect(verifiedChip).toHaveText(t("all.check.checked"));
        await expect(verifiedChip).toHaveAttribute("data-tone", "checked");
        const reportChip = allItem(window, "Harbour report").getByTestId("all-check");
        await expect(reportChip).toHaveText(t("all.check.look.one"));
        await expect(reportChip).toHaveAttribute("data-tone", "look");
      };

      await openAll(window);
      await showAllAs(window, "grid");
      await expectStates();
      // Kind and maker are never truncated to an ellipsis when a Check chip is present.
      for (const [name, expectedIdentity] of [
        ["Harbour report", `PDF · ${t("all.addedByYou")}`],
        ["Live check memo", t("all.kind.note")],
        ["Verified memo", t("all.kind.note")],
      ] as const) {
        const card = allItem(window, name);
        const metaEl = card.getByTestId("all-meta");
        await expect(metaEl).toContainText(expectedIdentity);
        const truncated = await metaEl.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
        expect(truncated).toBe(false);
        const [cardBox, chipBox] = await Promise.all([
          card.boundingBox(),
          card.getByTestId("all-check").boundingBox(),
        ]);
        expect(chipBox).not.toBeNull();
        expect(cardBox).not.toBeNull();
        if (cardBox && chipBox) {
          expect(chipBox.y + chipBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height);
        }
      }
      await showAllAs(window, "list");
      await expectStates();
      // Loose items leave the Folder column empty.
      await expect(allItem(window, "Tides").getByTestId("all-folder")).toHaveText("");
      await expect(allItem(window, "Draft memo").getByTestId("all-folder")).toHaveText("");

      await rm(holdFile, { force: true });
      await expect(allItem(window, "Live check memo").getByTestId("all-check")).toHaveText(
        t("all.check.checked"),
        { timeout: 30_000 },
      );
    } finally {
      await app.close();
    }
  });
}

test("Filter and sort: format filter lists only formats present and all four sort orders work", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await setWindowSize(app, window, 1100, 800);
    await dismissChatSetup(window);
    const pdf = join(sources, "Alpha report.pdf");
    const md = join(sources, "Beta notes.md");
    const docx = join(sources, "Gamma letter.docx");
    await writeFile(pdf, buildPdf([{ lines: ["Alpha report"] }]));
    await writeFile(md, "# Beta notes\n\nSome markdown.\n");
    await writeFile(docx, wordFile({ body: "<w:p><w:r><w:t>Gamma letter</w:t></w:r></w:p>" }));
    await addDocuments(window, [pdf, md, docx]);
    await (await coreOf(window)).evaluate(async (core) => {
      const folder = await core.createLibraryGroup({ name: "Clients", description: "" });
      await core.createMind({ title: "Delta memo", headed: true, folderId: folder.id });
    });

    const page = await openAll(window);
    await showAllAs(window, "list");
    await expect(allItems(window)).toHaveCount(4);

    await page.getByTestId("all-filter-button").click();
    const menu = window.getByTestId("all-filter-menu");
    await expect(menu).toBeVisible();

    // Folder filter includes Not in a Folder and narrows to loose items only.
    const noFolder = menu.locator('[data-testid="all-filter-folder"][data-value="__none__"]');
    await expect(noFolder).toHaveText("Not in a Folder");
    await noFolder.click();
    await expect(allItems(window)).toHaveCount(3);
    await expect(allItem(window, "Delta memo")).toHaveCount(0);
    await menu.getByTestId("all-filter-clear").click();
    await expect(allItems(window)).toHaveCount(4);

    // All four sort orders are present.
    const sorts = await menu
      .getByTestId("all-sort")
      .evaluateAll((els) => els.map((each) => each.getAttribute("data-value")));
    expect(sorts).toEqual(["opened", "changed", "added", "name"]);

    // Format lists only the formats present (never absent ones like CSV, HTML or PowerPoint).
    const formats = await menu
      .getByTestId("all-filter-kind")
      .evaluateAll((els) => els.map((each) => each.getAttribute("data-value")));
    expect(formats.sort()).toEqual(["docx", "markdown", "note", "pdf"]);

    await menu.locator('[data-testid="all-filter-kind"][data-value="pdf"]').click();
    await expect(allItems(window)).toHaveCount(1);
    await expect(allItem(window, "Alpha report")).toBeVisible();

    await menu.locator('[data-testid="all-filter-kind"][data-value="docx"]').click();
    await expect(allItems(window)).toHaveCount(2);
    await expect(allItem(window, "Gamma letter")).toBeVisible();

    await menu.getByTestId("all-filter-clear").click();
    await expect(allItems(window)).toHaveCount(4);

    // Sort by name puts Alpha, Beta, Delta, Gamma in order; switching to each other sort updates checked state.
    for (const sort of ["name", "added", "changed", "opened"] as const) {
      const choice = menu.locator(`[data-testid="all-sort"][data-value="${sort}"]`);
      await choice.click();
      await expect(choice).toHaveAttribute("aria-checked", "true");
      if (sort === "name") {
        const names = await allItems(window).getByTestId("all-open").allTextContents();
        expect(names).toEqual(["Alpha report", "Beta notes", "Delta memo", "Gamma letter"]);
      }
    }
    await window.keyboard.press("Escape");
  } finally {
    await app.close();
  }
});

test("a failed or still-processing Document shows its status on grid and list, and Retry in its menu works from both", async () => {
  test.setTimeout(120_000);
  const brokenOne = join(sources, "Broken grid.pdf");
  const brokenTwo = join(sources, "Broken list.pdf");
  const validPdf = buildPdf([{ lines: ["Repaired harbour document"] }]);
  await writeFile(brokenOne, Buffer.from("not a valid pdf"));
  await writeFile(brokenTwo, Buffer.from("also not a valid pdf"));

  const { app, window } = await launchApp(dataDir, { home });
  try {
    await setWindowSize(app, window, 1100, 800);
    await dismissChatSetup(window);
    await (await coreOf(window)).evaluate(
      (core, paths) => core.addDocuments(paths),
      [brokenOne, brokenTwo],
    );
    await expect
      .poll(
        async () =>
          (await coreOf(window)).evaluate(
            async (core) =>
              (await core.listDocuments()).filter((each) => each.status === "failed").length,
          ),
        { timeout: 20_000 },
      )
      .toBe(2);

    await openAll(window);
    await showAllAs(window, "grid");
    const gridCard = allItem(window, "Broken grid");
    await expect(gridCard.getByTestId("document-status")).toContainText("Failed");
    await showAllAs(window, "list");
    const listRow = allItem(window, "Broken list");
    await expect(listRow.getByTestId("document-status")).toContainText("Failed");

    // Watch document.status so we observe Retry queueing each failed Document from grid and list.
    await window.evaluate(() => {
      const w = globalThis as unknown as {
        incarnamind: CoreBridge;
        __retried?: string[];
      };
      w.__retried = [];
      w.incarnamind.on("document.status", (event) => {
        if (event.status === "queued") w.__retried?.push(event.id);
      });
    });
    const docs = await (await coreOf(window)).evaluate((core) => core.listDocuments());
    const gridId = docs.find((each) => each.name === "Broken grid")?.id;
    const listId = docs.find((each) => each.name === "Broken list")?.id;
    expect(gridId).toBeTruthy();
    expect(listId).toBeTruthy();

    await showAllAs(window, "grid");
    await gridCard.hover();
    await pointAndClick(window, gridCard.getByTestId("document-file-menu"));
    const gridMenu = window.getByTestId("document-file-actions").filter({ visible: true });
    await expect(gridMenu.getByTestId("document.retry")).toBeVisible();
    await pointAndClick(window, gridMenu.getByTestId("document.retry"));
    await expect
      .poll(() =>
        window.evaluate(() => (globalThis as unknown as { __retried?: string[] }).__retried ?? []),
      )
      .toContain(gridId);

    await showAllAs(window, "list");
    await listRow.hover();
    await pointAndClick(window, listRow.getByTestId("document-file-menu"));
    const listMenu = window.getByTestId("document-file-actions").filter({ visible: true });
    await expect(listMenu.getByTestId("document.retry")).toBeVisible();
    await pointAndClick(window, listMenu.getByTestId("document.retry"));
    await expect
      .poll(() =>
        window.evaluate(() => (globalThis as unknown as { __retried?: string[] }).__retried ?? []),
      )
      .toContain(listId);
  } finally {
    await app.close();
  }

  // A still-processing Document shows its reading status on both grid card and list row.
  const processingDir = await createDataFolder();
  const pendingPdf = join(sources, "Reading harbour.pdf");
  await writeFile(pendingPdf, validPdf);
  const held = await launchApp(processingDir, { home, holdReading: true });
  try {
    await setWindowSize(held.app, held.window, 1100, 800);
    await dismissChatSetup(held.window);
    await (await coreOf(held.window)).evaluate(
      (core, path) => core.addDocuments([path]),
      pendingPdf,
    );
    await openAll(held.window);
    await showAllAs(held.window, "grid");
    await expect(
      allItem(held.window, "Reading harbour").getByTestId("document-status"),
    ).toBeVisible({
      timeout: 15_000,
    });
    await showAllAs(held.window, "list");
    await expect(
      allItem(held.window, "Reading harbour").getByTestId("document-status"),
    ).toBeVisible({
      timeout: 15_000,
    });
  } finally {
    await held.app.close();
    await removeDataFolder(processingDir);
  }
});

test("an item opened from All shows its version list from the tab strip chip (#4169, #4171)", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await setWindowSize(app, window, 1280, 820);
    await dismissChatSetup(window);

    // 1. A Note with a saved checkpoint, opened from All.
    const mindId = await writeNote(window, "Harbour memo", [{ text: "First harbour draft." }]);
    await (await coreOf(window)).evaluate(async (core, id) => {
      await core.saveCheckpoint(id, "export");
    }, mindId);
    await openAll(window);
    await pointAndClick(window, allItem(window, "Harbour memo").getByTestId("all-open"));
    const editor = window.getByTestId("mind-editor").first();
    await expect(editor).toContainText("First harbour draft.");
    await editor.click();
    await window.keyboard.press("End");
    await window.keyboard.press("Enter");
    await window.keyboard.type("Revised harbour draft.");
    await expect(editor).toContainText("Revised harbour draft.");
    await (await coreOf(window)).evaluate(async (core, id) => {
      await core.saveCheckpoint(id, "export");
    }, mindId);

    // Re-open from All and inspect its version list from the chip.
    await openAll(window);
    await pointAndClick(window, allItem(window, "Harbour memo").getByTestId("all-open"));
    await pointAndClick(window, window.getByTestId("version-chip").first());
    const popover = window.getByTestId("version-list-popover");
    await expect(popover).toBeVisible();
    await expect(popover.getByTestId("version-row").first()).toContainText(
      translate("en", "versions.row.current"),
    );
    await expect(popover.getByTestId("version-row")).toHaveCount(2);
    await pointAndClick(
      window,
      popover.getByTestId("version-row").last().locator("button.version-row"),
    );
    await expect(window.getByTestId("version-top-bar")).toBeVisible();
    await expect(window.getByTestId("version-note-readonly")).toContainText("First harbour draft.");
    await pointAndClick(window, window.getByTestId("version-bar-back"));
    await expect(window.getByTestId("version-top-bar")).toBeHidden();

    // 2. A two-version Made by AI deck, opened from All.
    const agent = await connectCanvasAgent(window);
    const deckPath = join(sources, "Board update.pptx");
    await writeFile(deckPath, plainDeck([{ title: "Board update v1" }]));
    await callTool(agent, "hand_over_file", { path: deckPath });
    await writeFile(deckPath, plainDeck([{ title: "Board update v2" }]));
    await callTool(agent, "hand_over_file", { path: deckPath });
    await agent.close();

    await openAll(window);
    await pointAndClick(window, allItem(window, "Board update").getByTestId("all-open"));
    const viewer = window.getByTestId("viewer").last();
    await expect(viewer.getByTestId("version-chip")).toHaveCount(1, { timeout: 15_000 });
    await openViewerVersions(window, viewer);
    await expect(popover).toBeVisible();
    await expect(popover.getByTestId("version-row")).toHaveCount(2);
  } finally {
    await app.close();
  }
});

test("narrow All list hides Last opened first while keeping Check and at least 120px for Name, including while reading scanned pages", async () => {
  test.setTimeout(120_000);
  const narrowDir = await createDataFolder();
  const pdfPath = join(sources, "Harbour long quarterly report 2026.pdf");
  await writeFile(pdfPath, buildPdf([{ lines: ["Harbour quarterly overview for 2026."] }]));

  const seed = await launchApp(narrowDir, { home });
  let pdfId = "";
  let pdfHash = "";
  try {
    await dismissChatSetup(seed.window);
    await addDocuments(seed.window, [pdfPath]);
    await (await coreOf(seed.window)).evaluate(async (core) => {
      const folder = await core.createLibraryGroup({ name: "Operations", description: "" });
      await core.createMind({
        title: "Harbour berth allocation and maintenance schedule 2026",
        headed: true,
        folderId: folder.id,
      });
    });
    const docs = await (await coreOf(seed.window)).evaluate((core) => core.listDocuments());
    pdfId = docs[0]?.id ?? "";
  } finally {
    await seed.app.close();
  }

  const db = openDatabase(join(narrowDir, "incarnamind.db"));
  try {
    const row = db.get<{ content_hash: string }>(
      "SELECT content_hash FROM documents WHERE id = ?",
      [pdfId],
    );
    pdfHash = row?.content_hash ?? "";
    const now = new Date().toISOString();
    for (let page = 2; page <= 121; page++) {
      db.run(
        `INSERT INTO document_pages (id, document_id, content_hash, page, text, label, created_at, updated_at)
         VALUES (?, ?, ?, ?, '', '{"pending":true}', ?, ?)`,
        [randomUUID(), pdfId, pdfHash, page, now, now],
      );
    }
  } finally {
    db.close();
  }

  const { app, window } = await launchApp(narrowDir, { home, holdReading: true });
  try {
    await dismissChatSetup(window);
    await openAll(window);
    await showAllAs(window, "list");

    const pdfRow = allItem(window, "Harbour long quarterly report 2026");
    await expect(pdfRow.getByTestId("document-status")).toBeVisible({ timeout: 15_000 });

    // At 640x460 with sidebar open, Last opened hides in header and rows, Check stays, Name keeps >= 120px.
    await setWindowSize(app, window, 640, 460);
    await expect(window.getByTestId("sidebar")).toBeVisible();
    await expect(pdfRow.getByTestId("all-opened")).toBeHidden();
    await expect(pdfRow.getByTestId("document-status")).toBeVisible();
    await capture(window, "all-narrow-list-after");

    const narrowMetrics = await window.evaluate(() => {
      const headerCells = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="all-items"] [aria-hidden="true"] > span',
        ),
      ];
      const openedHeader = headerCells.find((each) => each.textContent?.trim() === "Last opened");
      const openedHeaderVisible =
        openedHeader != null && getComputedStyle(openedHeader).display !== "none";
      const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="all-row"]')];
      const names = rows.map(
        (row) =>
          row
            .querySelector<HTMLElement>('[data-testid="all-open"]')
            ?.parentElement?.getBoundingClientRect().width ?? 0,
      );
      const statusOverflow = rows.some((row) => {
        const cell = row.querySelector<HTMLElement>('[data-testid="all-check-cell"]');
        const status = row.querySelector<HTMLElement>('[data-testid="document-status"]');
        if (!cell || !status) return false;
        return status.getBoundingClientRect().right > cell.getBoundingClientRect().right + 1;
      });
      return { openedHeaderVisible, minNameWidth: Math.min(...names), statusOverflow };
    });
    expect(narrowMetrics.openedHeaderVisible).toBe(false);
    expect(narrowMetrics.minNameWidth).toBeGreaterThanOrEqual(119);
    expect(narrowMetrics.statusOverflow).toBe(false);

    // At 1024x700 and wider, Last opened and Folder stay visible as before.
    await setWindowSize(app, window, 1024, 700);
    await expect(pdfRow.getByTestId("all-opened")).toBeVisible();
    const wideHeaderVisible = await window.evaluate(() => {
      const headerCells = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="all-items"] [aria-hidden="true"] > span',
        ),
      ];
      const openedHeader = headerCells.find((each) => each.textContent?.trim() === "Last opened");
      const folderHeader = headerCells.find((each) => each.textContent?.trim() === "Folder");
      return {
        opened: openedHeader != null && getComputedStyle(openedHeader).display !== "none",
        folder: folderHeader != null && getComputedStyle(folderHeader).display !== "none",
      };
    });
    expect(wideHeaderVisible).toEqual({ opened: true, folder: true });
  } finally {
    await app.close();
    await removeDataFolder(narrowDir);
  }
});

test("All cards show PDF pictures, 4-column sheets, and a Folder carries its title and tab name", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    const pdfPath = join(sources, "Annual report.pdf");
    const missingPdfPath = join(sources, "Removed report.pdf");
    const brokenPdfPath = join(sources, "Unreadable scan.pdf");
    const sheetPath = join(sources, "Quarterly budget.xlsx");
    const deckPath = join(sources, "Board update.pptx");
    const wordPath = join(sources, "Lease summary.docx");
    await writeFile(
      pdfPath,
      buildPdf([
        { lines: ["Cover"] },
        {
          lines: [
            "Quarterly financial overview",
            "Revenue reached forty-eight million dollars across all four regions this quarter.",
          ],
        },
      ]),
    );
    await writeFile(
      missingPdfPath,
      buildPdf([{ lines: ["Temporary file", "Removed before view."] }]),
    );
    await writeFile(
      sheetPath,
      sheetWithRows("Budget", [
        { cells: ["Region", "Q1", "Q2", "Q3", "Q4", "Total"] },
        { cells: ["North", 120, 135, 142, 150, 547] },
        { cells: ["South", 98, 104, 118, 125, 445] },
      ]),
    );
    await writeFile(deckPath, plainDeck([{ title: "Q3 Board Update" }, { lines: ["Highlights"] }]));
    await writeFile(
      wordPath,
      wordFile({
        body: "<w:p><w:r><w:t>Lease summary</w:t></w:r></w:p><w:p><w:r><w:t>Key terms</w:t></w:r></w:p><w:p><w:r><w:t>The berth lease runs five years with an annual CPI review.</w:t></w:r></w:p>",
      }),
    );
    await writeFile(brokenPdfPath, "not a valid pdf");
    await addDocuments(window, [pdfPath, missingPdfPath, sheetPath, deckPath, wordPath]);
    await rm(missingPdfPath);
    await (await coreOf(window)).evaluate(
      (core, filePath) => core.addDocuments([filePath]),
      brokenPdfPath,
    );

    const noteId = await writeNote(window, "Harbour notes for the autumn dredging plan", [
      { heading: "Harbour notes for the autumn dredging plan", level: 1 },
      { text: "Q3 berth summary" },
      { text: "High water reached 4.2 metres at the south quay during spring tides." },
      { text: "Dredging resumes in October once the seasonal survey closes." },
    ]);
    await (await coreOf(window)).evaluate(async (core, mindId) => {
      const folder = await core.createLibraryGroup({ name: "Clients", description: "" });
      await core.moveToFolder({ mindIds: [mindId], folderId: folder.id });
      const docs = await core.listDocuments();
      const budget = docs.find((each) => each.name.includes("Quarterly budget"));
      if (budget) await core.assignDocumentGroup(budget.id, folder.id);
    }, noteId);

    await openAll(window);
    await showAllAs(window, "grid");

    // A valid PDF card draws its first dense page; a missing PDF falls back silently to text.
    const pdfCard = allItem(window, "Annual report", false).first();
    await expect(pdfCard.getByTestId("all-pdf-picture").locator("img")).toBeVisible({
      timeout: 30_000,
    });
    await expect
      .poll(() =>
        pdfCard
          .getByTestId("all-pdf-picture")
          .locator("img")
          .evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBeGreaterThan(0);
    const missingCard = allItem(window, "Removed report", false).first();
    await expect(missingCard).toBeVisible();
    await expect(missingCard.getByTestId("all-pdf-picture")).toHaveCount(0);
    const unreadableCard = allItem(window, "Unreadable scan", false).first();
    await expect(unreadableCard.getByTestId("all-preview-icon")).toBeVisible({ timeout: 30_000 });
    await expect(window.getByTestId("error-notice")).toHaveCount(0);

    // A workbook card shows its rows in at most 4 side-by-side columns.
    const sheetCard = allItem(window, "Quarterly budget", false).first();
    const sheetPreview = sheetCard.getByTestId("all-sheet-preview");
    await expect(sheetPreview).toHaveAttribute("data-columns", "4");
    const cellXs = await sheetPreview
      .locator('[data-sheet-row="0"] [data-sheet-cell]')
      .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().x));
    expect(cellXs).toHaveLength(4);
    expect(cellXs[1] as number).toBeGreaterThan(cellXs[0] as number);
    expect(cellXs[3] as number).toBeGreaterThan(cellXs[2] as number);

    // Every card in a row keeps the picture/name divider level whether its name is 1 or 2 lines.
    const rowDividerYs = await window.getByTestId("all-card").evaluateAll((cards) =>
      cards.slice(0, 4).map((card) => {
        const preview = card.firstElementChild?.getBoundingClientRect();
        return preview ? Math.round(preview.bottom) : -1;
      }),
    );
    expect(new Set(rowDividerYs).size).toBe(1);

    await test.info().attach("all-grid-en-1440.png", {
      body: await window.screenshot(),
      contentType: "image/png",
    });
    await setWindowSize(app, window, 1180, 820);
    await test.info().attach("all-grid-en-1180.png", {
      body: await window.screenshot(),
      contentType: "image/png",
    });
    await setWindowSize(app, window, 1440, 900);
    await (await coreOf(window)).evaluate((core) =>
      core.updateSettings({ device: { appearance: "dark" } }),
    );
    await expect(window.locator("html")).toHaveAttribute("data-theme", "dark");
    await test.info().attach("all-grid-en-dark-1440.png", {
      body: await window.screenshot(),
      contentType: "image/png",
    });
    await (await coreOf(window)).evaluate((core) =>
      core.updateSettings({ device: { appearance: "light" } }),
    );
    await expect(window.locator("html")).not.toHaveAttribute("data-theme", "dark");
    await showAllAs(window, "list");
    await test.info().attach("all-list-en-1440.png", {
      body: await window.screenshot(),
      contentType: "image/png",
    });
    await showAllAs(window, "grid");

    // Opening a Folder makes its name the page heading (All › Clients) and the tab's title,
    // without lighting the filter button's blue dot until the User sets a filter.
    await openFolderInAll(window, "Clients");
    await expect(window.getByTestId("all-heading")).toHaveCount(0);
    const folderLine = window.getByTestId("all-folder-line");
    await expect(folderLine.locator("h1")).toHaveText("Clients");
    await expect(selectedTab(window)).toContainText("Clients");
    await expect(window.getByTestId("all-filter-dot")).toHaveCount(0);
    await window.getByTestId("all-filter-button").click();
    await window
      .getByTestId("all-filter-menu")
      .locator('[data-testid="all-filter-kind"][data-value="xlsx"]')
      .click();
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("all-filter-dot")).toHaveCount(1);
    await window.getByTestId("all-filter-button").click();
    await window
      .getByTestId("all-filter-menu")
      .locator('[data-testid="all-filter-kind"][data-value="xlsx"]')
      .click();
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("all-filter-dot")).toHaveCount(0);
    await test.info().attach("all-folder-en-1440.png", {
      body: await window.screenshot(),
      contentType: "image/png",
    });

    await setLanguage(window, "zh-CN");
    await test.info().attach("all-folder-zh-1440.png", {
      body: await window.screenshot(),
      contentType: "image/png",
    });

    // Returning via the "All" crumb restores All's heading and tab name.
    await folderLine.getByTestId("all-folder-clear").click();
    await expect(window.getByTestId("all-heading")).toHaveText(translate("zh-CN", "all.title"));
    await test.info().attach("all-grid-zh-1440.png", {
      body: await window.screenshot(),
      contentType: "image/png",
    });
    await setLanguage(window, "en");
    await expect(window.getByTestId("all-heading")).toHaveText("All");
    await expect(selectedTab(window)).toContainText("All");
  } finally {
    await app.close();
  }
});
