import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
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
  searchAll,
  showAllAs,
} from "./all";
import {
  addDocuments,
  checkNote,
  useLocalChatModel as connectLocalChatModel,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  pointAndClick,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  writeNote,
} from "./app";
import { callTool, connectCanvasAgent, publishCanvas } from "./canvases";

/*
 * All (#4169): every Document, Note, meeting and page in one list, each opened by the one opener
 * in its one tab; the keys and the selection of its grid and list; Recently deleted at its foot;
 * a Library of 2,000 Documents; and the sidebar's Conversations, 200 of them.
 */

let dataDir: string;
let home: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
  await removeDataFolder(sources);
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

    // A grid card says its kind, then its maker or "added by you"; what an AI made shows its Check.
    const meta = (name: string) => allItem(window, name, false).first().getByTestId("all-meta");
    await expect(meta("Tide tables")).toContainText("PDF · added by you");
    await expect(meta("Harbour review")).toContainText("Deck · Claude Code");
    await expect(meta("Harbour roadmap")).toContainText("Page · Claude Code");
    await expect(meta("Harbour standup")).toContainText("Meeting");
    await expect(allItem(window, "Tide tables").getByTestId("all-check")).toHaveCount(0);
    await expect(allItem(window, "Budget plan").getByTestId("all-check")).toHaveText("Not checked");
    await expect(allItem(window, "Harbour roadmap").getByTestId("all-check")).toHaveText(
      "Not checked",
    );
    await expect(allItem(window, "Harbour review").getByTestId("all-check")).toHaveText(
      "Not checked",
    );

    const filter = (value: string) =>
      page.locator(`[data-testid="all-filter"][data-value="${value}"]`).click();
    await filter("documents");
    await expect(allItems(window)).toHaveCount(2);
    await filter("ai");
    await expect(allItems(window)).toHaveCount(5);
    await expect(allItem(window, "Pier notes", false)).toHaveCount(0);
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

test("2,000 Documents: All draws only what is in sight, and one search reaches any of them", async () => {
  test.setTimeout(360_000);
  const count = 2_000;
  for (let at = 0; at < count; at++) {
    await writeFile(join(sources, `Note ${at}.md`), `# Note ${at}\n\nHarbour tides, note ${at}.\n`);
  }
  const { app, window } = await launchApp(dataDir, { home });
  try {
    await setWindowSize(app, window, 1100, 800);
    await dismissChatSetup(window);
    const core = await coreOf(window);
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
      const rows = section.getByTestId("sidebar-conversation");
      await expect(rows).toHaveCount(200);
      const open = (row: Locator) => row.getByTestId("sidebar-conversation-open");
      await expect(open(rows.first())).toHaveText("Harbour note 199");
      await expect(open(rows.last())).toHaveText("Draft the tide summary 0");

      // The last one is reached by scrolling, and opens its Note.
      await open(rows.nth(150)).scrollIntoViewIfNeeded();
      await open(rows.nth(150)).click();
      await expect(selectedTab(window)).toHaveAttribute("data-kind", "mind");
      await expect(selectedTab(window)).toHaveAccessibleName("Harbour note 49");

      // ⋯ renames it.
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
      await expect(rows).toHaveCount(199);
      await expect(open(rows.first())).toHaveText("Harbour note 198");
      await searchAll(window, "Harbour note 199");
      await expect(allItem(window, "Harbour note 199")).toBeVisible();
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
    const { app, window } = await launchApp(dataDir, { home, fakeChat: true });
    try {
      await setWindowSize(app, window, 1100, 800);
      await dismissChatSetup(window);
      await connectLocalChatModel(window);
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
      await openDocumentFromAll(window, "Harbour report");
      const fileCheck = window.getByTestId("file-check").getByTestId("note-check");
      await pointAndClick(window, fileCheck);
      await expect(fileCheck).toHaveAttribute("data-state", "look", { timeout: 30_000 });

      const expectStates = async () => {
        await expect(allItem(window, "Tides").getByTestId("all-check")).toHaveCount(0);
        const draftChip = allItem(window, "Draft memo").getByTestId("all-check");
        await expect(draftChip).toHaveText(t("all.check.notChecked"));
        await expect(draftChip).toHaveAttribute("data-tone", "none");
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
      await showAllAs(window, "list");
      await expectStates();
    } finally {
      await app.close();
    }
  });
}
