import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  DATABASE_FILE,
  DEFAULT_ASSISTANT,
  InvalidInputError,
  type LayoutChange,
  NotFoundError,
  type TabItem,
  type WindowLayout,
} from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { revealExistingTab } from "../../src/shared/layoutReveal";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

/*
 * Tabs and groups (#264): everything that opens is a tab, in up to three
 * groups side by side, kept by the core per window and restored on restart.
 */

const WINDOW = "main";

/** What a layout shows, by name: each group's tabs, `*` before the shown one, `~` on a preview, `^` on a pinned one. */
function describeLayout(layout: WindowLayout, names: Record<string, string>): string[] {
  return layout.groups.map((group) =>
    group.tabs
      .map((tab) => {
        const name =
          tab.item.kind === "library"
            ? "Library"
            : tab.item.kind === "home"
              ? "Home"
              : (names[
                  tab.item.kind === "mind" || tab.item.kind === "figures"
                    ? tab.item.mindId
                    : tab.item.kind === "canvas"
                      ? tab.item.canvasId
                      : tab.item.documentId
                ] ?? "?");
        return `${tab.id === group.activeTabId ? "*" : ""}${tab.pinned ? "^" : ""}${tab.preview ? "~" : ""}${name}`;
      })
      .join(" "),
  );
}

const focusedIndex = (layout: WindowLayout) =>
  layout.groups.findIndex((group) => group.id === layout.focusedGroupId);

/** The Mind the window shows: the focused group's shown tab, as the page the User is in. */
const shownMind = (layout: WindowLayout): string | null => {
  const group = layout.groups[focusedIndex(layout)];
  const tab = group?.tabs.find((each) => each.id === group.activeTabId);
  return tab?.item.kind === "mind" ? tab.item.mindId : null;
};

const tabOf = (layout: WindowLayout, item: TabItem) => {
  for (const group of layout.groups) {
    const tab = group.tabs.find((each) => JSON.stringify(each.item) === JSON.stringify(item));
    if (tab) return { group, tab };
  }
  throw new Error(`No tab shows ${JSON.stringify(item)}.`);
};

async function setUp() {
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir);
  const names: Record<string, string> = {};
  const mind = async (title: string) => {
    const created = await core.createMind({ title });
    names[created.id] = title;
    return { kind: "mind", mindId: created.id } as const;
  };
  const source = await createSourceFolder();
  const documents = await addAndProcess(core, [
    await writeSourceFile(source, "Report.md", "# Report\n\nParks are cooler at night.\n"),
    await writeSourceFile(source, "Paper.md", "# Paper\n\nCooling reaches one park width.\n"),
    await writeSourceFile(source, "Notes.txt", "Notes from the field.\n"),
  ]);
  const [report, paper, notes] = documents.map((document) => {
    names[document.id] = document.name;
    return { kind: "document", documentId: document.id } as const;
  }) as [TabItem, TabItem, TabItem];
  const change = (layoutChange: LayoutChange) => core.changeLayout(WINDOW, layoutChange);
  const shown = (layout: WindowLayout) => describeLayout(layout, names);
  return { core, dataDir, mind, report, paper, notes, change, shown, names };
}

describe("Tabs and groups", () => {
  test("a new window has one empty group", async () => {
    const { core } = await setUp();

    const layout = await core.getLayout(WINDOW);

    expect(layout.groups).toHaveLength(1);
    expect(layout.groups[0]?.tabs).toEqual([]);
    expect(layout.groups[0]?.activeTabId).toBeNull();
    expect(layout.focusedGroupId).toBe(layout.groups[0]?.id);
    expect(layout.reopenable).toBe(0);
  });

  test("a Mind opens in a new tab after the shown one, and opening it again shows its tab", async () => {
    const { mind, change, shown } = await setUp();
    const alpha = await mind("Alpha");
    const beta = await mind("Beta");
    const gamma = await mind("Gamma");

    await change({ type: "open", item: alpha });
    const both = await change({ type: "open", item: beta });
    expect(shown(both)).toEqual(["Alpha *Beta"]);
    expect(shown(await change({ type: "show", tabId: tabOf(both, alpha).tab.id }))).toEqual([
      "*Alpha Beta",
    ]);

    // After the shown tab, never replacing it.
    expect(shown(await change({ type: "open", item: gamma }))).toEqual(["Alpha *Gamma Beta"]);
    expect(shown(await change({ type: "open", item: beta }))).toEqual(["Alpha Gamma *Beta"]);
  });

  test("tabs opened behind the shown one leave it in front with the focus, in the order they were opened", async () => {
    const { mind, change, shown, report } = await setUp();
    const alpha = await mind("Alpha");
    const beta = await mind("Beta");
    const gamma = await mind("Gamma");
    const delta = await mind("Delta");
    const behind = (item: TabItem, groupId?: string) =>
      change({ type: "open", item, where: { in: "group", groupId }, behind: true });

    await change({ type: "open", item: { kind: "home" } });
    await behind(alpha);
    await behind(beta);
    const three = await behind(gamma);
    expect(shown(three)).toEqual(["*Home Alpha Beta Gamma"]);
    expect(focusedIndex(three)).toBe(0);
    expect(shown(await behind(alpha))).toEqual(["*Home Alpha Beta Gamma"]);
    const library = await change({ type: "open", item: { kind: "library" }, behind: true });
    expect(shown(library)).toEqual(["*Home Alpha Beta Gamma Library"]);

    const split = await change({ type: "open", item: delta, where: { in: "side" } });
    expect(focusedIndex(split)).toBe(1);
    const fresh = await behind(report, split.groups[0]?.id);
    expect(shown(fresh)).toEqual(["*Home Report Alpha Beta Gamma Library", "*Delta"]);
    expect(focusedIndex(fresh)).toBe(1);
  });

  test("opened behind, a Document moved from behind the Mind, or put in a preview's place, stays behind", async () => {
    const { mind, change, shown, report, paper, notes } = await setUp();
    const lit = await mind("Lit review");
    const mindGroup = (await change({ type: "open", item: lit })).focusedGroupId;
    const intoMindGroup = async (item: TabItem, preview: boolean) => {
      const layout = await change({
        type: "open",
        item,
        where: { in: "group", groupId: mindGroup },
        preview,
      });
      return change({ type: "show", tabId: tabOf(layout, lit).tab.id });
    };
    const beside = (item: TabItem, behind: boolean) =>
      change({ type: "open", item, where: { in: "side", from: mindGroup }, preview: true, behind });

    await intoMindGroup(report, false);
    expect(shown(await beside(report, false))).toEqual(["*Report", "*Lit review"]);
    await intoMindGroup(paper, true);
    expect(shown(await beside(paper, true))).toEqual(["*Report ~Paper", "*Lit review"]);
    expect(shown(await beside(notes, true))).toEqual(["*Report ~Notes", "*Lit review"]);
  });

  test("a Mind that isn't there doesn't open", async () => {
    const { change } = await setUp();

    await expect(change({ type: "open", item: { kind: "mind", mindId: "gone" } })).rejects.toThrow(
      NotFoundError,
    );
  });

  test("a Citation opens its Document as a preview to the left, the focus staying in the Mind; the next replaces it", async () => {
    const { mind, change, shown, report, paper, notes } = await setUp();
    const lit = await mind("Lit review");
    const opened = await change({ type: "open", item: lit });
    const from = opened.focusedGroupId;
    const cite = (item: TabItem, quote: string) =>
      change({
        type: "open",
        item,
        where: { in: "side", from },
        preview: true,
        focus: false,
        place: {
          pageFrom: 1,
          quote,
          citation: {
            check: "found",
            origin: "assistant",
            number: 1,
            location: { kind: "page", from: 3, to: 3 },
            pageFrom: 3,
            pageTo: 3,
          },
        },
      });

    let layout = await cite(report, "Parks are cooler");
    expect(shown(layout)).toEqual(["*~Report", "*Lit review"]);
    expect(layout.focusedGroupId).toBe(from);
    expect(layout.groups[0]?.width).toBeCloseTo(0.5);
    const preview = tabOf(layout, report).tab;
    expect(preview.place).toEqual({
      pageFrom: 1,
      quote: "Parks are cooler",
      citation: {
        check: "found",
        origin: "assistant",
        number: 1,
        location: { kind: "page", from: 3, to: 3 },
        pageFrom: 3,
        pageTo: 3,
      },
    });
    expect(preview.opened).toBe(1);

    // Three Citations in a row leave one tab: the preview, showing the last.
    await cite(paper, "Cooling reaches");
    layout = await cite(notes, "Notes");
    expect(shown(layout)).toEqual(["*~Notes", "*Lit review"]);
    expect(layout.groups[0]?.tabs[0]?.id).toBe(preview.id);

    // Kept, the next Citation opens beside it.
    layout = await change({ type: "keep", tabId: preview.id });
    layout = await cite(report, "Parks are cooler");
    expect(shown(layout)).toEqual(["Notes *~Report", "*Lit review"]);
    const openedBefore = tabOf(layout, notes).tab.opened;

    // A Citation to a Document already open in another group is shown there, at its quote.
    layout = await change({
      type: "open",
      item: notes,
      where: { in: "side", from },
      preview: true,
      focus: false,
      place: { quote: "field" },
    });
    expect(shown(layout)).toEqual(["*Notes ~Report", "*Lit review"]);
    expect(tabOf(layout, notes).tab.place).toEqual({ quote: "field" });
    expect(tabOf(layout, notes).tab.opened).toBe(openedBefore + 1);

    // The quotes of a chip that stands for several Citations open together, at the first (#3654).
    const quotes = ["field", "the second quote", "the third"];
    layout = await change({ type: "open", item: notes, place: { quote: "field", quotes } });
    expect(tabOf(layout, notes).tab.place).toEqual({ quote: "field", quotes });
    await expect(
      change({ type: "open", item: notes, place: { quotes: [1, 2] as unknown as string[] } }),
    ).rejects.toThrow(InvalidInputError);

    const transcriptCue = { startMs: 0, endMs: 2400 };
    layout = await change({ type: "open", item: notes, place: { transcriptCue, quote: "Friday" } });
    expect(tabOf(layout, notes).tab.place).toEqual({ transcriptCue, quote: "Friday" });
    await expect(
      change({ type: "open", item: notes, place: { transcriptCue: { startMs: 10, endMs: 0 } } }),
    ).rejects.toThrow(InvalidInputError);

    const excerpt = { start: 12, end: 18, cueHash: "14chftd" };
    const where = { transcriptCue: { ...transcriptCue, excerpt }, quote: "Friday" };
    layout = await change({ type: "open", item: notes, place: where });
    expect(tabOf(layout, notes).tab.place).toEqual(where);
    await expect(
      change({ type: "open", item: notes, place: { ...where, quote: "different" } }),
    ).rejects.toThrow(InvalidInputError);

    // A Word file's original, opened at the paragraph a Mind's caret is in (#736).
    layout = await change({ type: "open", item: notes, place: { wordPlace: "w:p#12" } });
    expect(tabOf(layout, notes).tab.place).toEqual({ wordPlace: "w:p#12" });
    await expect(
      change({ type: "open", item: notes, place: { wordPlace: "w:r#1" } }),
    ).rejects.toThrow(InvalidInputError);

    // A Citation's Document opened at its current version, out of the version it quotes (#2159).
    layout = await change({ type: "open", item: notes, place: { currentVersion: true } });
    expect(tabOf(layout, notes).tab.place).toEqual({ currentVersion: true });
  });

  test("a Document already open is shown where it is, even in the group it is opened from; Open the page keeps its preview; only Open in a new tab makes a second tab", async () => {
    const { mind, change, shown, report } = await setUp();
    const lit = await mind("Lit review");
    const mindGroup = (await change({ type: "open", item: lit })).focusedGroupId;
    const cite = (from: string, keep?: boolean) =>
      change({
        type: "open",
        item: report,
        where: { in: "side", from },
        preview: true,
        focus: false,
        place: { quote: "Parks are cooler" },
        ...(keep && { keep }),
      });

    let layout = await cite(mindGroup);
    expect(shown(layout)).toEqual(["*~Report", "*Lit review"]);
    const { group, tab } = tabOf(layout, report);

    // The Document's own group has the focus, as when it is read: still no second tab.
    layout = await change({ type: "focus", groupId: group.id });
    layout = await cite(group.id);
    expect(shown(layout)).toEqual(["*~Report", "*Lit review"]);
    expect(tabOf(layout, report).tab.opened).toBe(tab.opened + 1);

    layout = await cite(mindGroup, true);
    expect(shown(layout)).toEqual(["*Report", "*Lit review"]);
    expect(tabOf(layout, report).tab.opened).toBe(tab.opened + 2);

    layout = await change({
      type: "open",
      item: report,
      where: { in: "group", groupId: mindGroup },
      preview: false,
    });
    expect(shown(layout)).toEqual(["*Report", "Lit review *Report"]);
  });

  test("a Document not open yet opens as a preview even when Open the page keeps what it finds", async () => {
    const { mind, change, shown, paper } = await setUp();
    const mindGroup = (await change({ type: "open", item: await mind("Lit review") }))
      .focusedGroupId;

    const layout = await change({
      type: "open",
      item: paper,
      where: { in: "side", from: mindGroup },
      preview: true,
      keep: true,
    });

    expect(shown(layout)).toEqual(["*~Paper", "*Lit review"]);
  });

  test("a Document behind the Mind in its group moves beside it, with one tab left, its state kept and the Mind still in view", async () => {
    const { mind, change, shown, report, paper, notes } = await setUp();
    const lit = await mind("Lit review");
    const mindGroup = (await change({ type: "open", item: lit })).focusedGroupId;
    const behindMind = async (item: TabItem, preview: boolean) => {
      const layout = await change({
        type: "open",
        item,
        where: { in: "group", groupId: mindGroup },
        preview,
      });
      return change({ type: "show", tabId: tabOf(layout, lit).tab.id });
    };
    const cite = (item: TabItem) =>
      change({
        type: "open",
        item,
        where: { in: "side", from: mindGroup },
        preview: true,
        focus: false,
        place: { quote: "Parks are cooler" },
      });
    const tabsOf = (layout: WindowLayout, item: TabItem) =>
      layout.groups
        .flatMap((group) => group.tabs)
        .filter((tab) => JSON.stringify(tab.item) === JSON.stringify(item));

    // Kept: it moves, as the same tab, to the group a new tab would open in; the Mind stays shown and focused.
    let layout = await behindMind(report, false);
    expect(shown(layout)).toEqual(["*Lit review Report"]);
    const before = tabOf(layout, report).tab;
    layout = await cite(report);
    expect(shown(layout)).toEqual(["*Report", "*Lit review"]);
    expect(tabsOf(layout, report)).toHaveLength(1);
    expect(tabOf(layout, report).tab.id).toBe(before.id);
    expect(tabOf(layout, report).tab.place).toEqual({ quote: "Parks are cooler" });
    expect(layout.focusedGroupId).toBe(mindGroup);

    // A preview stays a preview.
    layout = await behindMind(paper, true);
    expect(shown(layout)).toEqual(["*Report", "*Lit review ~Paper"]);
    layout = await cite(paper);
    expect(shown(layout)).toEqual(["Report *~Paper", "*Lit review"]);

    // A pinned tab stays pinned, at the left of its new group.
    layout = await behindMind(notes, false);
    layout = await change({ type: "pin", tabId: tabOf(layout, notes).tab.id, pinned: true });
    layout = await cite(notes);
    expect(shown(layout)).toEqual(["*^Notes Report ~Paper", "*Lit review"]);
    expect(tabsOf(layout, notes)).toHaveLength(1);
  });

  test("a preview moved beside the Mind replaces the preview there, and a Document from a list moves too", async () => {
    const { mind, change, shown, report, paper } = await setUp();
    const lit = await mind("Lit review");
    const mindGroup = (await change({ type: "open", item: lit })).focusedGroupId;
    let layout = await change({
      type: "open",
      item: paper,
      where: { in: "side", from: mindGroup },
      preview: true,
      focus: false,
    });
    layout = await change({
      type: "open",
      item: report,
      where: { in: "group", groupId: mindGroup },
      preview: true,
    });
    layout = await change({ type: "show", tabId: tabOf(layout, lit).tab.id });
    expect(shown(layout)).toEqual(["*~Paper", "*Lit review ~Report"]);

    layout = await change({
      type: "open",
      item: report,
      where: { in: "side", from: mindGroup },
      preview: true,
      focus: false,
    });
    expect(shown(layout)).toEqual(["*~Report", "*Lit review"]);

    // From a list: the Mind's group is the focused one, and a Document behind the Mind still moves.
    layout = await change({
      type: "open",
      item: paper,
      where: { in: "group", groupId: mindGroup },
      preview: false,
    });
    layout = await change({ type: "show", tabId: tabOf(layout, lit).tab.id });
    layout = await change({ type: "open", item: paper, where: { in: "beside" }, preview: true });
    expect(shown(layout)).toEqual(["~Report *Paper", "*Lit review"]);
  });

  test("Documents from a list open beside the Mind, or in the group showing a Document; the Library has one tab", async () => {
    const { mind, change, shown, report, paper } = await setUp();
    await change({ type: "open", item: await mind("Draft") });

    let layout = await change({
      type: "open",
      item: report,
      where: { in: "beside" },
      preview: true,
    });
    expect(shown(layout)).toEqual(["*~Report", "*Draft"]);
    expect(focusedIndex(layout)).toBe(0);
    // The focused group shows a Document: the next one replaces its preview there.
    layout = await change({ type: "open", item: paper, where: { in: "beside" }, preview: true });
    expect(shown(layout)).toEqual(["*~Paper", "*Draft"]);

    layout = await change({ type: "open", item: { kind: "library" } });
    expect(shown(layout)).toEqual(["~Paper *Library", "*Draft"]);
    layout = await change({ type: "focus", groupId: layout.groups[1]?.id as string });
    layout = await change({ type: "open", item: { kind: "library" }, where: { in: "side" } });
    expect(shown(layout)).toEqual(["~Paper *Library", "*Draft"]);
    expect(focusedIndex(layout)).toBe(0);
  });

  // protects=#4956: a new User with only Home or All open gets the whole window for the file they open; fails_when=opening it splits the window beside an empty Home
  test.each(["home", "library"] as const)("a Document from a list opens over %s", async (kind) => {
    const { change, shown, report } = await setUp();
    const list = await change({ type: "open", item: { kind } });
    const layout = await change({
      type: "open",
      item: report,
      where: { in: "beside" },
      preview: true,
    });
    expect(layout.groups).toHaveLength(1);
    expect(shown(layout)).toEqual([`${shown(list)[0]?.replace("*", "")} *~Report`]);
  });

  test("tabs move between groups and split off new ones, three at most; a group whose last tab goes goes too", async () => {
    const { mind, change, shown } = await setUp();
    const alpha = await mind("Alpha");
    const beta = await mind("Beta");
    const gamma = await mind("Gamma");
    for (const item of [alpha, beta, gamma]) await change({ type: "open", item });
    let layout = await change({ type: "open", item: alpha });

    // ⌥⌘\ copies the shown tab into a new group on the right.
    layout = await change({
      type: "split",
      tabId: tabOf(layout, alpha).tab.id,
      side: "right",
      copy: true,
    });
    expect(shown(layout)).toEqual(["*Alpha Beta Gamma", "*Alpha"]);
    expect(focusedIndex(layout)).toBe(1);

    // Dragged to a group's left edge, Gamma moves into a new group there.
    layout = await change({
      type: "split",
      tabId: tabOf(layout, gamma).tab.id,
      side: "left",
      copy: false,
      groupId: layout.groups[0]?.id as string,
    });
    expect(shown(layout)).toEqual(["*Gamma", "*Alpha Beta", "*Alpha"]);
    const widths = layout.groups.map((group) => group.width);
    expect(widths.reduce((sum, width) => sum + width, 0)).toBeCloseTo(1);

    // Three groups at most.
    const full = await change({
      type: "split",
      tabId: tabOf(layout, beta).tab.id,
      side: "right",
      copy: true,
    });
    expect(shown(full)).toEqual(shown(layout));

    // Dropped on another group's strip, Beta moves there, before Alpha; the tab is shown and focused.
    layout = await change({
      type: "move",
      tabId: tabOf(layout, beta).tab.id,
      groupId: layout.groups[2]?.id as string,
      before: layout.groups[2]?.tabs[0]?.id ?? null,
    });
    expect(shown(layout)).toEqual(["*Gamma", "*Alpha", "*Beta Alpha"]);
    expect(focusedIndex(layout)).toBe(2);

    // Moved where it is open already, a tab goes, and the one there is shown.
    layout = await change({
      type: "move",
      tabId: layout.groups[1]?.tabs[0]?.id as string,
      groupId: layout.groups[2]?.id as string,
      before: null,
    });
    expect(shown(layout)).toEqual(["*Gamma", "Beta *Alpha"]);

    // Closing a group's last tab removes the group; its width goes to its neighbour.
    layout = await change({ type: "close", tabId: tabOf(layout, gamma).tab.id });
    expect(shown(layout)).toEqual(["Beta *Alpha"]);
    expect(layout.groups[0]?.width).toBe(1);
  });

  test("dragging a preview keeps it; double-click, a scroll or a selection keeps it through `keep`", async () => {
    const { mind, change, report } = await setUp();
    let layout = await change({ type: "open", item: await mind("Draft") });
    layout = await change({ type: "open", item: report, where: { in: "side" }, preview: true });
    const tab = tabOf(layout, report);

    layout = await change({ type: "move", tabId: tab.tab.id, groupId: tab.group.id, before: null });

    expect(tabOf(layout, report).tab.preview).toBe(false);
  });

  test("pinned tabs stay at the left of their group; a tab dropped among them is pinned", async () => {
    const { mind, change, shown } = await setUp();
    const a = await mind("A");
    const b = await mind("B");
    const c = await mind("C");
    let layout = await change({ type: "open", item: a });
    layout = await change({ type: "open", item: b });
    layout = await change({ type: "open", item: c });
    expect(shown(layout)).toEqual(["A B *C"]);

    layout = await change({ type: "pin", tabId: tabOf(layout, c).tab.id, pinned: true });
    expect(shown(layout)).toEqual(["*^C A B"]);

    layout = await change({
      type: "move",
      tabId: tabOf(layout, b).tab.id,
      groupId: layout.groups[0]?.id as string,
      before: tabOf(layout, c).tab.id,
    });
    expect(shown(layout)).toEqual(["*^B ^C A"]);

    layout = await change({ type: "pin", tabId: tabOf(layout, b).tab.id, pinned: false });
    expect(shown(layout)).toEqual(["^C *B A"]);
  });

  test("closed tabs reopen where they were, newest first, without those of deleted Minds", async () => {
    const { core, mind, change, shown } = await setUp();
    const a = await mind("A");
    const b = await mind("B");
    const c = await mind("C");
    const d = await mind("D");
    for (const item of [a, b, c, d]) await change({ type: "open", item });
    let layout = await change({ type: "open", item: b });

    layout = await change({ type: "closeOthers", tabId: tabOf(layout, b).tab.id });
    expect(shown(layout)).toEqual(["*B"]);
    expect(layout.reopenable).toBe(3);

    if (a.kind !== "mind") throw new Error("A Mind.");
    await core.deleteMind(a.mindId);
    layout = await change({ type: "reopen" });
    layout = await change({ type: "reopen" });
    expect(shown(layout)).toEqual(["B C *D"]);
    // A's tab was the last to reopen, but its Mind went: nothing is left to reopen.
    layout = await change({ type: "reopen" });
    expect(shown(layout)).toEqual(["B C *D"]);
    expect(layout.reopenable).toBe(0);
  });

  test("a tab whose group went with it reopens in a new group where that one was", async () => {
    const { mind, change, shown, report } = await setUp();
    const draft = await mind("Draft");
    let layout = await change({ type: "open", item: draft });
    layout = await change({ type: "open", item: report, where: { in: "side" }, focus: false });
    expect(shown(layout)).toEqual(["*Report", "*Draft"]);

    layout = await change({ type: "close", tabId: tabOf(layout, draft).tab.id });
    expect(shown(layout)).toEqual(["*Report"]);
    layout = await change({ type: "reopen" });

    expect(shown(layout)).toEqual(["*Report", "*Draft"]);
    expect(focusedIndex(layout)).toBe(1);
  });

  test("a closed tab opened again since is shown on reopening, not doubled; a closed copy still comes back", async () => {
    const { mind, change, shown } = await setUp();
    const draft = await mind("Draft");
    const notes = await mind("Notes");
    for (const item of [{ kind: "library" } as const, draft]) await change({ type: "open", item });
    let layout = await change({ type: "open", item: notes });
    layout = await change({ type: "close", tabId: tabOf(layout, draft).tab.id });
    layout = await change({ type: "close", tabId: tabOf(layout, { kind: "library" }).tab.id });
    layout = await change({ type: "open", item: { kind: "library" }, where: { in: "side" } });
    const first = layout.groups[0]?.id as string;
    layout = await change({ type: "open", item: draft, where: { in: "group", groupId: first } });
    expect(shown(layout)).toEqual(["Notes *Draft", "*Library"]);

    layout = await change({ type: "reopen" });
    expect(shown(layout)).toEqual(["Notes *Draft", "*Library"]);
    expect(focusedIndex(layout)).toBe(1);
    layout = await change({ type: "reopen" });
    expect(shown(layout)).toEqual(["Notes *Draft", "*Library"]);
    expect(focusedIndex(layout)).toBe(0);

    // A copy split off to the right, closed with its group, comes back there.
    layout = await change({ type: "closeGroup", groupId: layout.groups[1]?.id as string });
    layout = await change({
      type: "split",
      tabId: tabOf(layout, draft).tab.id,
      side: "right",
      copy: true,
    });
    layout = await change({ type: "close", tabId: layout.groups[1]?.tabs[0]?.id as string });
    expect(shown(layout)).toEqual(["Notes *Draft"]);
    layout = await change({ type: "reopen" });
    expect(shown(layout)).toEqual(["Notes *Draft", "*Draft"]);
  });

  test("a deleted Mind's tab closes in every window, with an event, and comes back there when it is restored", async () => {
    const { core, mind } = await setUp();
    const alpha = await mind("Alpha");
    const beta = await mind("Beta");
    await core.changeLayout("main", { type: "open", item: alpha });
    await core.changeLayout("main", { type: "open", item: beta });
    await core.changeLayout("second", { type: "open", item: alpha });
    const events: string[] = [];
    core.on("layout.changed", ({ windowId, layout }) =>
      events.push(`${windowId}:${layout.groups[0]?.tabs.length}`),
    );

    if (alpha.kind !== "mind") throw new Error("A Mind.");
    await core.deleteMind(alpha.mindId);

    expect(events.sort()).toEqual(["main:1", "second:0"]);
    expect((await core.getLayout("main")).groups[0]?.tabs.map((tab) => tab.item)).toEqual([beta]);

    await core.restore([{ kind: "mind", id: alpha.mindId }], { reopen: true });

    expect(events.sort()).toEqual(["main:1", "main:2", "second:0", "second:1"]);
    expect(shownMind(await core.getLayout("main"))).not.toBe(alpha.mindId);
    expect(shownMind(await core.getLayout("second"))).toBe(alpha.mindId);
  });

  test("a restored Mind is the one on screen again: its tab comes back where it was, shown", async () => {
    const { core, mind, change, shown } = await setUp();
    const beta = await mind("Beta");
    const alpha = await mind("Alpha");
    await change({ type: "open", item: beta });
    let layout = await change({ type: "open", item: alpha });
    expect(shown(layout)).toEqual(["Beta *Alpha"]);

    if (alpha.kind !== "mind" || beta.kind !== "mind") throw new Error("Minds.");
    await core.deleteMind(alpha.mindId);
    layout = await core.getLayout(WINDOW);
    expect(shown(layout)).toEqual(["*Beta"]);
    expect(shownMind(layout)).toBe(beta.mindId);
    expect((await core.listDeleted()).map((item) => item.kind)).toEqual(["mind"]);

    await core.restore([{ kind: "mind", id: alpha.mindId }], { reopen: true });

    layout = await core.getLayout(WINDOW);
    expect(shown(layout)).toEqual(["Beta *Alpha"]);
    expect(shownMind(layout)).toBe(alpha.mindId);
    expect(await core.listDeleted()).toEqual([]);
  });

  test("a deleted Mind shown between two tabs gives the screen to its neighbour, as a close does (#4169)", async () => {
    const { core, mind, change, shown } = await setUp();
    const beta = await mind("Beta");
    const alpha = await mind("Alpha");
    await change({ type: "open", item: { kind: "library" } });
    await change({ type: "open", item: beta });
    await change({ type: "open", item: alpha });
    await change({ type: "show", tabId: tabOf(await core.getLayout(WINDOW), beta).tab.id });
    expect(shown(await core.getLayout(WINDOW))).toEqual(["Library *Beta Alpha"]);

    if (beta.kind !== "mind") throw new Error("A Mind.");
    await core.deleteMind(beta.mindId);
    expect(shown(await core.getLayout(WINDOW))).toEqual(["Library *Alpha"]);
  });

  test("every tab a Mind's delete closed comes back, in its group, shown as it was", async () => {
    const { core, mind, change, shown } = await setUp();
    const notes = await mind("Notes");
    const draft = await mind("Draft");
    await change({ type: "open", item: notes });
    let layout = await change({ type: "open", item: draft });
    layout = await change({
      type: "split",
      tabId: tabOf(layout, draft).tab.id,
      side: "right",
      copy: true,
    });
    expect(shown(layout)).toEqual(["Notes *Draft", "*Draft"]);
    expect(focusedIndex(layout)).toBe(1);

    if (draft.kind !== "mind") throw new Error("A Mind.");
    await core.deleteMind(draft.mindId);
    layout = await core.getLayout(WINDOW);
    expect(shown(layout)).toEqual(["*Notes"]);
    expect(layout.groups).toHaveLength(1);

    await core.restore([{ kind: "mind", id: draft.mindId }], { reopen: true });
    layout = await core.getLayout(WINDOW);
    expect(shown(layout)).toEqual(["Notes *Draft", "*Draft"]);
    expect(focusedIndex(layout)).toBe(1);
    expect(layout.groups.map((group) => group.width)).toEqual([0.5, 0.5]);
  });

  test("the figure schedule's tab comes back with the Mind's own, each in its group", async () => {
    const { core, mind, change } = await setUp();
    const draft = await mind("Draft");
    await change({ type: "open", item: draft });
    await change({
      type: "open",
      item: { kind: "figures", mindId: draft.mindId },
      where: { in: "side" },
    });
    const tabs = async () =>
      (await core.getLayout(WINDOW)).groups.map((group) => group.tabs.map((tab) => tab.item));
    const both = [
      [{ kind: "mind", mindId: draft.mindId }],
      [{ kind: "figures", mindId: draft.mindId }],
    ];
    expect(await tabs()).toEqual(both);

    if (draft.kind !== "mind") throw new Error("A Mind.");
    await core.deleteMind(draft.mindId);
    expect(await tabs()).toEqual([[]]);

    await core.restore([{ kind: "mind", id: draft.mindId }], { reopen: true });
    expect(await tabs()).toEqual(both);
  });

  test("Minds that were tabs of one group come back into that group, not one group each", async () => {
    const { core, mind, report, change, shown } = await setUp();
    const alpha = await mind("Alpha");
    const beta = await mind("Beta");
    await change({ type: "open", item: alpha });
    await change({ type: "open", item: beta });
    await change({ type: "open", item: report, where: { in: "side" } });
    expect(shown(await core.getLayout(WINDOW))).toEqual(["*Report", "Alpha *Beta"]);

    if (alpha.kind !== "mind" || beta.kind !== "mind") throw new Error("Minds.");
    await core.deleteMind(alpha.mindId);
    await core.deleteMind(beta.mindId);
    // Their group went with the last of its tabs.
    expect(shown(await core.getLayout(WINDOW))).toEqual(["*Report"]);

    await core.restore(
      [
        { kind: "mind", id: alpha.mindId },
        { kind: "mind", id: beta.mindId },
      ],
      { reopen: true },
    );
    expect(shown(await core.getLayout(WINDOW))).toEqual(["*Report", "Alpha *Beta"]);
  });

  test("Minds restored together come back with their groups in the order the groups had", async () => {
    const { core, mind, change, shown } = await setUp();
    const alpha = await mind("Alpha");
    const beta = await mind("Beta");
    const charlie = await mind("Charlie");
    for (const item of [alpha, beta, charlie]) {
      await change({ type: "open", item, where: { in: "side" } });
    }
    expect(shown(await core.getLayout(WINDOW))).toEqual(["*Alpha", "*Beta", "*Charlie"]);

    if (alpha.kind !== "mind" || charlie.kind !== "mind") throw new Error("Minds.");
    await core.deleteMind(alpha.mindId);
    await core.deleteMind(charlie.mindId);
    expect(shown(await core.getLayout(WINDOW))).toEqual(["*Beta"]);

    await core.restore(
      [
        { kind: "mind", id: alpha.mindId },
        { kind: "mind", id: charlie.mindId },
      ],
      { reopen: true },
    );
    const layout = await core.getLayout(WINDOW);
    expect(shown(layout)).toEqual(["*Alpha", "*Beta", "*Charlie"]);
    expect(focusedIndex(layout)).toBe(2);
  });

  test("a Note restored from Recently deleted leaves the Library in front, and no tab opens", async () => {
    const { core, mind, change, shown } = await setUp();
    const beta = await mind("Beta");
    const alpha = await mind("Alpha");
    await change({ type: "open", item: beta });
    await change({ type: "open", item: alpha });

    if (alpha.kind !== "mind") throw new Error("A Mind.");
    await core.deleteMind(alpha.mindId);
    await change({ type: "open", item: { kind: "library" } });
    expect(shown(await core.getLayout(WINDOW))).toEqual(["Beta *Library"]);

    await core.restore([{ kind: "mind", id: alpha.mindId }]);

    const layout = await core.getLayout(WINDOW);
    expect(shown(layout)).toEqual(["Beta *Library"]);
    expect(shownMind(layout)).toBeNull();
    expect(focusedIndex(layout)).toBe(0);
    expect((await core.listMinds()).map((each) => each.id)).toContain(alpha.mindId);
  });

  test("a Mind restored, deleted and restored again comes back once each time, never as a second tab", async () => {
    const { core, mind, change, shown } = await setUp();
    const beta = await mind("Beta");
    const alpha = await mind("Alpha");
    await change({ type: "open", item: beta });
    await change({ type: "open", item: alpha });

    if (alpha.kind !== "mind") throw new Error("A Mind.");
    for (let round = 0; round < 2; round++) {
      await core.deleteMind(alpha.mindId);
      expect(shown(await core.getLayout(WINDOW))).toEqual(["*Beta"]);
      await core.restore([{ kind: "mind", id: alpha.mindId }], { reopen: true });
      expect(shown(await core.getLayout(WINDOW))).toEqual(["Beta *Alpha"]);
    }
  });

  test("a deleted Document's tab was never closed, so the restore leaves the Document on screen", async () => {
    const { core, report, change, shown } = await setUp();
    const layout = await change({ type: "open", item: report });
    expect(shown(layout)).toEqual(["*Report"]);

    if (report.kind !== "document") throw new Error("A Document.");
    await core.deleteDocument(report.documentId);
    expect(shown(await core.getLayout(WINDOW))).toEqual(["*Report"]);

    await core.restore([{ kind: "document", id: report.documentId }]);
    expect(shown(await core.getLayout(WINDOW))).toEqual(["*Report"]);
  });

  test("a Mind deleted before a restart comes back in the list with no tab left behind", async () => {
    const { core, dataDir, mind, change } = await setUp();
    const alpha = await mind("Alpha");
    await change({ type: "open", item: alpha });

    if (alpha.kind !== "mind") throw new Error("A Mind.");
    await core.deleteMind(alpha.mindId);
    core.close();

    const restarted = startCore(dataDir);
    expect(await restarted.listMinds()).toEqual([]);
    expect((await restarted.getLayout(WINDOW)).groups[0]?.tabs).toEqual([]);

    await restarted.restore([{ kind: "mind", id: alpha.mindId }], { reopen: true });
    expect((await restarted.listMinds()).map((mind) => mind.id)).toEqual([alpha.mindId]);
    expect((await restarted.getLayout(WINDOW)).groups[0]?.tabs).toEqual([]);
    restarted.close();
  });

  test("groups, tabs, previews, pins, widths and the focused group survive a restart; deleted Minds and Documents don't", async () => {
    const { core, dataDir, mind, change, shown, report, paper, names } = await setUp();
    const alpha = await mind("Alpha");
    const beta = await mind("Beta");
    await change({ type: "open", item: alpha });
    let layout = await change({ type: "open", item: beta });
    await change({ type: "pin", tabId: tabOf(layout, beta).tab.id, pinned: true });
    await change({
      type: "open",
      item: report,
      where: { in: "side" },
      place: { pageFrom: 2, quote: "Parks" },
    });
    await change({ type: "open", item: paper, where: { in: "group" }, preview: true });
    layout = await change({ type: "resize", widths: [600, 400] });
    const before = shown(layout);
    expect(before).toEqual(["Report *~Paper", "*^Beta Alpha"]);
    core.close();

    const restarted = startCore(dataDir);
    const after = await restarted.getLayout(WINDOW);
    expect(describeLayout(after, names)).toEqual(before);
    expect(after.groups.map((group) => group.width)).toEqual([0.6, 0.4]);
    expect(focusedIndex(after)).toBe(0);
    expect(tabOf(after, report).tab.place).toEqual({ pageFrom: 2, quote: "Parks" });

    if (alpha.kind !== "mind" || paper.kind !== "document") throw new Error("Kinds.");
    await restarted.deleteMind(alpha.mindId);
    await restarted.deleteDocument(paper.documentId);
    restarted.close();

    const again = startCore(dataDir);
    expect(describeLayout(await again.getLayout(WINDOW), names)).toEqual(["*Report", "*^Beta"]);
  });

  test("a file's tab keeps the place of its check last gone to over a restart, until it shows another file (#5040)", async () => {
    const { core, dataDir, change, report, paper } = await setUp();
    const opened = await change({ type: "open", item: report, preview: true });
    const { tab } = tabOf(opened, report);
    const looked = { checkId: "check-15", rank: 1, at: 211 };
    await change({ type: "looked", tabId: tab.id, looked });
    core.close();

    const restarted = startCore(dataDir);
    expect(tabOf(await restarted.getLayout(WINDOW), report).tab.looked).toEqual(looked);
    const wrong = { ...looked, at: -1 };
    await expect(
      restarted.changeLayout(WINDOW, { type: "looked", tabId: tab.id, looked: wrong }),
    ).rejects.toThrow(InvalidInputError);
    const other = await restarted.changeLayout(WINDOW, {
      type: "open",
      item: paper,
      preview: true,
    });
    expect(tabOf(other, paper).tab).toMatchObject({ id: tab.id });
    expect(tabOf(other, paper).tab.looked).toBeUndefined();
    restarted.close();
  });

  test("a Canvas's tab survives a restart, and a deleted Canvas leaves none behind (#3406)", async () => {
    const { core, dataDir, mind, change, names } = await setUp();
    const alpha = await mind("Alpha");
    await change({ type: "open", item: alpha });
    core.close();
    const canvasId = "8c3f2a10-5d4e-4b6a-9f1e-2a7b3c4d5e6f";
    names[canvasId] = "Tide report";
    const at = "2026-11-19T09:00:00.000Z";
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    db.run(
      `INSERT INTO canvases (id, title, folder_id, pairing_id, agent, created_at, updated_at)
       VALUES (?, 'Tide report', NULL, 'pairing', 'Claude Code', ?, ?)`,
      [canvasId, at, at],
    );
    db.run(
      `INSERT INTO canvas_versions (id, canvas_id, number, title, html_hash, pairing_id, created_at,
         updated_at) VALUES ('version-1', ?, 1, 'Tide report', ?, 'pairing', ?, ?)`,
      [canvasId, "0".repeat(64), at, at],
    );
    db.close();

    const clock = manualClock("2026-11-20T09:00:00.000Z");
    const restarted = startCore(dataDir, { now: clock.now });
    const item = { kind: "canvas", canvasId } as const;
    await restarted.changeLayout(WINDOW, { type: "open", item, where: { in: "group" } });
    // Opened again where it is, it is the same tab.
    const layout = await restarted.changeLayout(WINDOW, {
      type: "open",
      item,
      where: { in: "place" },
    });
    expect(describeLayout(layout, names)).toEqual(["Alpha *Tide report"]);
    restarted.close();

    const again = startCore(dataDir, { now: clock.now });
    expect(describeLayout(await again.getLayout(WINDOW), names)).toEqual(["Alpha *Tide report"]);
    again.close();
    const deleting = openDatabase(join(dataDir, DATABASE_FILE));
    deleting.run("UPDATE canvases SET deleted_at = ? WHERE id = ?", [at, canvasId]);
    deleting.close();

    const last = startCore(dataDir, { now: clock.now });
    expect(describeLayout(await last.getLayout(WINDOW), names)).toEqual(["*Alpha"]);
    last.close();
  });

  test("the Minds and Library open before groups come back as the first start's tabs", async () => {
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    const alpha = await first.createMind({ title: "Alpha" });
    const beta = await first.createMind({ title: "Beta" });
    first.close();
    // As the version before groups kept them.
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    const at = new Date().toISOString();
    for (const [key, value] of [
      ["openMinds", [alpha.id, "deleted-since", beta.id]],
      ["activeMind", beta.id],
      ["libraryTab", "open"],
    ] as const) {
      db.run(
        "INSERT INTO device_settings (id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        [crypto.randomUUID(), key, JSON.stringify(value), at, at],
      );
    }
    db.close();

    const core = startCore(dataDir);
    const layout = await core.getLayout(WINDOW);
    expect(describeLayout(layout, { [alpha.id]: "Alpha", [beta.id]: "Beta" })).toEqual([
      "Library Alpha *Beta",
    ]);
    // Kept before there was an assistant: it starts where a new window's does.
    expect(layout.assistant).toEqual(DEFAULT_ASSISTANT);
  });

  test("resize and equalize keep the widths shares of 1; bad input is refused", async () => {
    const { mind, change } = await setUp();
    let layout = await change({ type: "open", item: await mind("Alpha") });
    layout = await change({
      type: "split",
      tabId: layout.groups[0]?.tabs[0]?.id as string,
      side: "right",
      copy: true,
    });

    layout = await change({ type: "resize", widths: [3, 1] });
    expect(layout.groups.map((group) => group.width)).toEqual([0.75, 0.25]);
    layout = await change({ type: "equalize" });
    expect(layout.groups.map((group) => group.width)).toEqual([0.5, 0.5]);

    for (const bad of [
      { type: "resize", widths: [1] },
      { type: "resize", widths: [1, -1] },
      { type: "close", tabId: "no-such-tab" },
      { type: "focus", groupId: "no-such-group" },
      { type: "open", item: { kind: "web" } },
      { type: "split", tabId: layout.groups[0]?.tabs[0]?.id, side: "up", copy: true },
      { type: "teleport" },
    ]) {
      await expect(change(bad as unknown as LayoutChange)).rejects.toThrow(InvalidInputError);
    }
  });

  test("the assistant starts docked on the right; its place, sizes and fold survive a restart, and bad input is refused", async () => {
    const { core, dataDir, change } = await setUp();
    expect((await core.getLayout(WINDOW)).assistant).toEqual(DEFAULT_ASSISTANT);
    expect(DEFAULT_ASSISTANT).toMatchObject({ dock: "right", folded: false, width: 320 });

    // What is given changes; the rest stays.
    let layout = await change({ type: "assistant", place: { dock: "left", width: 412.4 } });
    expect(layout.assistant).toEqual({ ...DEFAULT_ASSISTANT, dock: "left", width: 412 });
    const float = { width: 400, height: 300, corner: "bottom-left", x: 40, y: 32 } as const;
    layout = await change({ type: "assistant", place: { dock: "float", float, folded: true } });
    expect(layout.assistant).toMatchObject({ dock: "float", folded: true, width: 412, float });
    await change({ type: "assistant", place: { height: 240, heightChosen: true } });
    core.close();

    const restarted = startCore(dataDir);
    expect((await restarted.getLayout(WINDOW)).assistant).toEqual({
      dock: "float",
      folded: true,
      width: 412,
      height: 240,
      heightChosen: true,
      float,
    });
    for (const place of [
      { dock: "top" },
      { folded: "yes" },
      { width: 0 },
      { height: Number.POSITIVE_INFINITY },
      { heightChosen: "yes" },
      { float: { width: 300, height: 200, corner: "middle", x: 0, y: 0 } },
      { float: { width: 300, height: 200, corner: "top-left", x: -5, y: 0 } },
    ]) {
      await expect(
        restarted.changeLayout(WINDOW, { type: "assistant", place } as unknown as LayoutChange),
      ).rejects.toThrow(InvalidInputError);
    }
    // Refused changes leave it as it was.
    expect((await restarted.getLayout(WINDOW)).assistant.dock).toBe("float");
  });

  // protects=who last folded or unfolded the assistant survives a restart, so the User's own choice holds over the fold for their own AI (#3373); fails_when=it is lost on restart, or a value other than the User or their own AI is kept
  test("who folded the assistant is kept, and comes back after a restart", async () => {
    const { core, dataDir, change } = await setUp();
    let layout = await change({ type: "assistant", place: { folded: true, foldedBy: "agent" } });
    expect(layout.assistant).toMatchObject({ folded: true, foldedBy: "agent" });
    layout = await change({ type: "assistant", place: { folded: false, foldedBy: "user" } });
    expect(layout.assistant).toMatchObject({ folded: false, foldedBy: "user" });
    core.close();
    const restarted = startCore(dataDir);
    expect((await restarted.getLayout(WINDOW)).assistant).toMatchObject({
      folded: false,
      foldedBy: "user",
    });
    await expect(
      restarted.changeLayout(WINDOW, {
        type: "assistant",
        place: { foldedBy: "someone" },
      } as unknown as LayoutChange),
    ).rejects.toThrow(InvalidInputError);
  });

  test("the conversation the assistant shows is kept with the window's layout and comes back after a restart (#258)", async () => {
    const { core, dataDir, change } = await setUp();
    expect((await core.getLayout(WINDOW)).conversationId).toBeNull();

    // A New chat keeps none; opening one keeps it.
    let layout = await change({ type: "conversation", conversationId: "conversation-1" });
    expect(layout.conversationId).toBe("conversation-1");
    layout = await change({ type: "conversation", conversationId: null });
    expect(layout.conversationId).toBeNull();
    await change({ type: "conversation", conversationId: "conversation-1" });
    core.close();

    const restarted = startCore(dataDir);
    expect((await restarted.getLayout(WINDOW)).conversationId).toBe("conversation-1");
    await expect(
      restarted.changeLayout(WINDOW, {
        type: "conversation",
        conversationId: 7,
      } as unknown as LayoutChange),
    ).rejects.toThrow(InvalidInputError);
    expect((await restarted.getLayout(WINDOW)).conversationId).toBe("conversation-1");
  });

  test("each window keeps its own layout, and a window is named by a short ID", async () => {
    const { core, mind } = await setUp();
    const alpha = await mind("Alpha");

    await core.changeLayout("main", { type: "open", item: alpha });

    expect((await core.getLayout("other")).groups[0]?.tabs).toEqual([]);
    expect((await core.getLayout("main")).groups[0]?.tabs).toHaveLength(1);
    await expect(core.getLayout("../main")).rejects.toThrow(InvalidInputError);
  });

  test("each window keeps its own sidebar state inside windowLayout.<windowId>, with main falling back to device settings and dropLayout removing closed windows (#3937)", async () => {
    const { core, dataDir, mind } = await setUp();
    await core.updateSettings({ device: { sidebarHidden: true, sidebarWidth: 310 } });

    // Upgrade fallback: "main" inherits device sidebar values until changed; a new window starts with defaults.
    const mainBefore = await core.getLayout("main");
    expect(mainBefore.sidebarHidden).toBe(true);
    expect(mainBefore.sidebarWidth).toBe(310);

    const secondBefore = await core.getLayout("win-2");
    expect(secondBefore.sidebarHidden).toBe(false);
    expect(secondBefore.sidebarWidth).toBe(248);

    // Changing sidebar in win-2 leaves main untouched and persists across restart.
    const alpha = await mind("Alpha");
    await core.changeLayout("win-2", { type: "open", item: alpha });
    await core.changeLayout("win-2", { type: "sidebar", hidden: true, width: 200 });
    expect((await core.getLayout("main")).sidebarWidth).toBe(310);
    expect((await core.getLayout("win-2")).sidebarHidden).toBe(true);
    expect((await core.getLayout("win-2")).sidebarWidth).toBe(200);
    core.close();

    const restarted = startCore(dataDir);
    expect((await restarted.getLayout("win-2")).sidebarHidden).toBe(true);
    expect((await restarted.getLayout("win-2")).sidebarWidth).toBe(200);
    expect((await restarted.getLayout("win-2")).groups[0]?.tabs).toHaveLength(1);

    // Dropping win-2 deletes its saved layout while keeping main intact.
    restarted.dropLayout("win-2");
    expect((await restarted.getLayout("win-2")).groups[0]?.tabs).toEqual([]);
    expect((await restarted.getLayout("win-2")).sidebarHidden).toBe(false);
    expect((await restarted.getLayout("win-2")).sidebarWidth).toBe(248);
    expect((await restarted.getLayout("main")).sidebarHidden).toBe(true);
  });
});

test("the Figure schedule opens beside its Note, is retained in layout and closes with the Note", async () => {
  const { core, mind, change } = await setUp();
  const note = await mind("Q3 results / 季度业绩");
  const schedule = { kind: "figures", mindId: note.mindId } as const;
  let layout = await change({ type: "open", item: note });
  const origin = tabOf(layout, note);
  layout = await change({
    type: "open",
    item: schedule,
    where: { in: "side", from: origin.group.id },
  });
  expect(layout.groups).toHaveLength(2);
  expect(layout.groups.find((group) => group.id === origin.group.id)?.activeTabId).toBe(
    origin.tab.id,
  );
  const projected = tabOf(layout, schedule);
  layout = await change({
    type: "open",
    item: schedule,
    where: { in: "side", from: origin.group.id },
  });
  expect(
    layout.groups.flatMap((group) => group.tabs).filter((tab) => tab.item.kind === "figures"),
  ).toHaveLength(1);
  expect(tabOf(layout, schedule).tab.id).toBe(projected.tab.id);
  expect(tabOf(await core.getLayout(WINDOW), schedule).tab.id).toBe(projected.tab.id);
  await core.deleteMind(note.mindId);
  expect((await core.getLayout(WINDOW)).groups.flatMap((group) => group.tabs)).toEqual([]);
});

test("opening with in: replace swaps the file tab in place for the Note, remembers it for reopen, or reveals an open Note and drops the file tab", async () => {
  const { mind, report, change } = await setUp();
  const other = await mind("Other");
  const made = await mind("From word");
  let layout = await change({ type: "open", item: other });
  layout = await change({ type: "open", item: report, where: { in: "group" } });
  const fileTab = tabOf(layout, report).tab;

  layout = await change({
    type: "open",
    item: made,
    where: { in: "replace", tabId: fileTab.id },
  });
  expect(layout.groups[0]?.tabs.map((tab) => tab.item)).toEqual([other, made]);
  const noteTab = tabOf(layout, made).tab;
  expect(noteTab.id).not.toBe(fileTab.id);
  expect(layout.groups[0]?.activeTabId).toBe(noteTab.id);
  expect(layout.reopenable).toBe(1);

  // Reopen closed tab (⇧⌘T) brings the replaced file back beside the Note.
  layout = await change({ type: "reopen" });
  expect(layout.groups[0]?.tabs.map((tab) => tab.item)).toEqual([other, report, made]);
  const reopenedFileTab = tabOf(layout, report).tab;
  expect(layout.groups[0]?.activeTabId).toBe(reopenedFileTab.id);

  // Replacing the reopened file tab when the Note is already open reveals the Note, drops the file tab,
  // and remembers the dropped file tab for reopen too.
  layout = await change({
    type: "open",
    item: made,
    where: { in: "replace", tabId: reopenedFileTab.id },
  });
  expect(layout.groups[0]?.tabs.map((tab) => tab.item)).toEqual([other, made]);
  expect(layout.groups[0]?.activeTabId).toBe(noteTab.id);
  expect(layout.reopenable).toBe(1);

  layout = await change({ type: "reopen" });
  expect(layout.groups[0]?.tabs.map((tab) => tab.item)).toEqual([other, report, made]);
});

test("a Figure schedule behind the Note is moved beside it rather than replacing the Note", async () => {
  const { mind, change } = await setUp();
  const note = await mind("Revenue / 收入");
  const schedule = { kind: "figures", mindId: note.mindId } as const;
  let layout = await change({ type: "open", item: note });
  const origin = tabOf(layout, note);
  layout = await change({ type: "open", item: schedule });
  await change({ type: "show", tabId: origin.tab.id });
  layout = await change({
    type: "open",
    item: schedule,
    where: { in: "side", from: origin.group.id },
  });
  expect(tabOf(layout, note).group.activeTabId).toBe(origin.tab.id);
  expect(tabOf(layout, schedule).group.id).not.toBe(origin.group.id);
});

test("revealExistingTab matches the core layout change for focus, show and single-tab open in place (#3828, #1741)", async () => {
  const { mind, change } = await setUp();
  const note = await mind("Notes");
  await change({ type: "open", item: { kind: "library" } });
  await change({ type: "open", item: { kind: "home" } });
  let before = await change({ type: "open", item: note });
  const noteTabId = tabOf(before, note).tab.id;

  for (const step of [
    { type: "open", item: { kind: "library" }, where: { in: "place" } } as const,
    { type: "open", item: { kind: "home" }, where: { in: "place" } } as const,
    { type: "show", tabId: noteTabId } as const,
  ]) {
    const predicted = revealExistingTab(before, step);
    const actual = await change(step);
    expect(predicted).toEqual(actual);
    before = actual;
  }

  before = await change({ type: "split", tabId: noteTabId, side: "right", copy: true });
  const firstGroup = before.groups[0]?.id as string;
  const secondGroup = before.groups[1]?.id as string;
  expect(revealExistingTab(before, { type: "focus", groupId: secondGroup })).toBeNull();
  expect(revealExistingTab(before, { type: "focus", groupId: "missing" })).toBeNull();
  const predictedFocus = revealExistingTab(before, { type: "focus", groupId: firstGroup });
  const actualFocus = await change({ type: "focus", groupId: firstGroup });
  expect(predictedFocus).toEqual(actualFocus);
});
