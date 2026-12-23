import { beforeAll, describe, expect, test, vi } from "vitest";
import type { Document, Mind } from "../../src/core/api";
import {
  buildMenu,
  buildMixedMenu,
  isMenuItem,
  isMoreEntry,
  type MenuEntry,
} from "../../src/renderer/src/commands/menus";
import {
  type CommandContext,
  commands,
  labelOf,
  menuLabelOf,
} from "../../src/renderer/src/commands/registry";
import type { ObjectRef } from "../../src/renderer/src/objects";
import type { CommandId } from "../../src/shared/commands";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import { documentOf } from "../helpers/storeDocuments";

/*
 * The selection bar and the right-click menu offer the same commands for the
 * selection, each saying how many (docs/agents/interaction.md, rule 6).
 */

const doc = (id: string): ObjectRef => ({ kind: "document", id });
const mind = (id: string): ObjectRef => ({ kind: "mind", id });
const folder = (id: string): ObjectRef => ({ kind: "folder", id });
const selectionOf = (selection: ObjectRef[], surface: CommandContext["surface"] = "library") =>
  ({ selection, focus: selection.at(-1) ?? null, surface }) satisfies CommandContext;

const idsIn = (entries: MenuEntry[]) =>
  entries.flatMap((entry) => (isMenuItem(entry) ? [entry.command.id] : []));

const moreIdsIn = (entries: MenuEntry[]) =>
  entries.flatMap((entry) => (isMoreEntry(entry) ? entry.more.map((item) => item.command.id) : []));

const english = (key: MessageKey, params?: MessageParams) => translate("en", key, params);
const chinese = (key: MessageKey, params?: MessageParams) => translate("zh-CN", key, params);

/** A Mind as the store holds one. */
const mindOf = (id: string): Mind => ({
  id,
  title: "",
  autoTitle: "",
  kind: "mind",
  createdAt: "",
  updatedAt: "",
  folderId: null,
});

let askedWith: unknown;

beforeAll(async () => {
  const pairing = {
    id: "agent-1",
    name: "Claude",
    client: "claude-desktop",
    folderIds: [],
    propose: true,
  };
  const handlers: Record<string, (...args: unknown[]) => unknown> = {
    listNoteAgents: async () => [],
    listAgentsToAsk: async () => [pairing],
    askAgent: async (request: unknown) => {
      askedWith = request;
      return { line: "Asked Claude", opened: true };
    },
  };
  const bridge = new Proxy(handlers, {
    get: (target, prop) =>
      typeof prop === "string" && prop in target ? target[prop] : () => () => undefined,
  });
  (globalThis as unknown as { window: unknown }).window = {
    incarnamind: bridge,
    incarnamindFiles: bridge,
  };
  await import("../../src/renderer/src/commands/app");
  const { useAppStore } = await import("../../src/renderer/src/store");
  useAppStore.setState({
    minds: ["m", "n"].map(mindOf),
    documents: ["a", "b", "c"].map((id) => documentOf(id)),
  });
});

describe("a selection of Documents", () => {
  const ctx = selectionOf([doc("a"), doc("b"), doc("c")]);
  const here = { "document.tags": () => undefined };

  test("is offered what applies to every one, and not what opens or renames one", () => {
    const ids = idsIn(buildMenu("document", { ...ctx, here }));
    expect(ids).toEqual(
      expect.arrayContaining(["document.ask", "document.startMind", "document.delete"]),
    );
    for (const one of [
      "document.open",
      "document.openTab",
      "document.rename",
      "document.openExternally",
      "document.showInFolder",
    ]) {
      expect(ids, one).not.toContain(one);
    }
  });

  test("says how many, in English and in Chinese", () => {
    const entries = buildMenu("document", { ...ctx, here }).flatMap((entry) =>
      isMenuItem(entry) ? [entry] : [],
    );
    const ask = entries.find((entry) => entry.command.id === "document.ask");
    const start = entries.find((entry) => entry.command.id === "document.startMind");
    expect(ask && menuLabelOf(ask.command, ctx, english)).toBe("Ask about these 3 Documents");
    expect(ask && menuLabelOf(ask.command, ctx, chinese)).toBe("就这 3 个文档提问");
    expect(start && labelOf(start.command, ctx, english)).toBe(
      "Start a note from these 3 Documents",
    );
    expect(start && labelOf(start.command, ctx, chinese)).toBe("用这 3 个文档新建笔记");
  });

  test("offers Delete with the count", () => {
    const entries = buildMenu("document", { ...ctx, here }).flatMap((entry) =>
      isMenuItem(entry) ? [entry] : [],
    );
    const remove = entries.find((entry) => entry.command.id === "document.delete");
    expect(remove && menuLabelOf(remove.command, ctx, english)).toBe("Delete 3 Documents");
    expect(remove && menuLabelOf(remove.command, ctx, chinese)).toBe("删除 3 个文档");
  });

  test("writes counts of a thousand or more as the page's title does, in both languages (#1350)", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    const before = useAppStore.getState();
    const documents = Array.from({ length: 1731 }, (_, at) => doc(`d${at}`));
    useAppStore.setState({ documents: documents.map(({ id }) => documentOf(id)) });
    try {
      const many = selectionOf(documents);
      const found = new Map(
        buildMenu("document", many).flatMap((entry) =>
          isMenuItem(entry) ? [[entry.command.id, entry.command] as const] : [],
        ),
      );
      const says = (id: CommandId, t: typeof english) => {
        const command = found.get(id);
        if (!command) throw new Error(`There is no ${id} here.`);
        return menuLabelOf(command, many, t);
      };
      expect(says("document.ask", english)).toBe("Ask about these 1,731 Documents");
      expect(says("document.delete", english)).toBe("Delete 1,731 Documents");
      expect(says("folder.newWith", english)).toBe("New Folder with 1,731 Documents");
      expect(says("document.ask", chinese)).toBe("就这 1,731 个文档提问");
      expect(says("document.delete", chinese)).toBe("删除 1,731 个文档");
      expect(says("folder.newWith", chinese)).toBe("新建文件夹并放入 1,731 个文档");
    } finally {
      useAppStore.setState({ documents: before.documents });
    }
  });

  test("a single Document keeps its own words", () => {
    const one = selectionOf([doc("a")]);
    const ask = commands.get("document.ask");
    expect(ask && labelOf(ask, one, english)).toBe("Ask about this Document");
    expect(idsIn(buildMenu("document", one))).toContain("document.open");
  });

  test("asks about all of them, not the first", async () => {
    askedWith = undefined;
    await commands.run("document.ask", ctx);
    expect(askedWith).toMatchObject({
      pairingId: "agent-1",
      scope: { folderIds: [], tagIds: [], documentIds: ["a", "b", "c"] },
    });
  });
});

describe("a selection of Minds", () => {
  const ctx = selectionOf([mind("m"), mind("n")], "sidebar");

  test("is offered Export, Move to, New Folder with these and Delete for all of them as rows and Use as a source under More, and not what opens, exports or deletes one", () => {
    const here = { "mind.moveTo": () => undefined, "mind.rename": () => undefined };
    const entries = buildMenu("mind", { ...ctx, here });
    expect(idsIn(entries)).toEqual([
      "notes.export",
      "mind.moveTo",
      "folder.newWith",
      "selection.delete",
    ]);
    expect(moreIdsIn(entries)).toEqual(["mind.useAsSource"]);
  });
});

describe("a selection of Minds and Documents", () => {
  test("is offered only what applies: New Folder with these, and in a Mind's menu Export for the Minds and Delete for all", () => {
    const ctx = selectionOf([mind("m"), doc("a")], "sidebar");
    expect(idsIn(buildMenu("document", ctx))).toEqual(["folder.newWith"]);
    expect(idsIn(buildMenu("mind", ctx))).toEqual([
      "notes.export",
      "folder.newWith",
      "selection.delete",
    ]);
  });
});

describe("a selection of several kinds", () => {
  const fromMind = { "mind.moveTo": () => undefined };

  test("of Minds and Documents is offered Export for the Notes, and Move to… and Delete for all of them, with the count", () => {
    const ctx = { ...selectionOf([mind("m"), doc("a"), doc("b")], "sidebar"), here: fromMind };
    const entries = buildMixedMenu(ctx).flatMap((entry) => (isMenuItem(entry) ? [entry] : []));
    expect(entries.map((entry) => entry.command.id)).toEqual([
      "notes.export",
      "selection.moveTo",
      "selection.delete",
    ]);
    expect(entries.map((entry) => menuLabelOf(entry.command, ctx, english))).toEqual([
      "Export 1 note…",
      "Move 3 items to…",
      "Delete 3 items",
    ]);
    expect(entries.map((entry) => menuLabelOf(entry.command, ctx, chinese))).toEqual([
      "导出 1 篇笔记…",
      "将 3 项移动到…",
      "删除 3 项",
    ]);
  });

  test("holding a Folder is offered Export and Delete, and no Move to…, since Folders don't go inside Folders", () => {
    const ctx = { ...selectionOf([folder("f"), mind("m")], "sidebar"), here: fromMind };
    expect(idsIn(buildMixedMenu(ctx))).toEqual(["notes.export", "selection.delete"]);
  });
});

test("Read hidden sheets too is offered for a workbook whose hidden sheets were left out", async () => {
  const { useAppStore } = await import("../../src/renderer/src/store");
  const before = useAppStore.getState();
  const readHiddenSheets = vi.fn(async () => undefined);
  const one = selectionOf([doc("w")], "library");
  const workbook: Document = {
    ...documentOf("w"),
    kind: "xlsx",
    unreadParts: { hiddenSheets: ["Q3 raw"], rowsCut: [], sheetsNotRead: [] },
  };
  try {
    useAppStore.setState({ documents: [workbook], readHiddenSheets });
    expect(idsIn(buildMenu("document", one))).toContain("document.readHiddenSheets");
    const command = commands.get("document.readHiddenSheets");
    expect(command && menuLabelOf(command, one, english)).toBe("Read hidden sheets too");
    expect(command && menuLabelOf(command, one, chinese)).toBe("同时读取隐藏工作表");
    await commands.run("document.readHiddenSheets", one);
    expect(readHiddenSheets).toHaveBeenCalledExactlyOnceWith("w");

    useAppStore.setState({ documents: [{ ...workbook, status: "queued" }] });
    expect(idsIn(buildMenu("document", one))).not.toContain("document.readHiddenSheets");
    useAppStore.setState({ documents: [{ ...workbook, unreadParts: null }] });
    expect(idsIn(buildMenu("document", one))).not.toContain("document.readHiddenSheets");
  } finally {
    useAppStore.setState(before);
  }
});

// protects=a workbook read with its hidden sheets shows it as a ticked row, which turns it off, also after a restart (#2338); fails_when=the row is gone once they are read, or doesn't turn them off; no_claim=the re-read itself, tested in the core.
test("Read hidden sheets too stays, ticked, once they are read, and turns them off", async () => {
  const { useAppStore } = await import("../../src/renderer/src/store");
  const before = useAppStore.getState();
  const readHiddenSheets = vi.fn(async () => undefined);
  const one = selectionOf([doc("w")], "library");
  const read: Document = {
    ...documentOf("w"),
    kind: "xlsx",
    readHiddenSheets: true,
    unreadParts: { hiddenSheets: [], rowsCut: [], sheetsNotRead: [] },
    properties: { created: null, modified: null, author: null, sheets: { count: 3, hidden: 1 } },
  };
  const command = commands.get("document.readHiddenSheets");
  try {
    useAppStore.setState({ documents: [read], readHiddenSheets });
    expect(idsIn(buildMenu("document", one))).toContain("document.readHiddenSheets");
    expect(command?.checked?.(one)).toBe(true);
    await commands.run("document.readHiddenSheets", one);
    expect(readHiddenSheets).toHaveBeenCalledExactlyOnceWith("w", false);

    const unread = {
      ...read,
      readHiddenSheets: false,
      unreadParts: { ...read.unreadParts, hiddenSheets: ["Q3 raw"] },
    };
    useAppStore.setState({ documents: [unread as Document] });
    expect(command?.checked?.(one)).toBe(false);

    // A version with no hidden sheets left has nothing to turn on or off.
    const none = { ...read, properties: { ...read.properties, sheets: { count: 2, hidden: 0 } } };
    useAppStore.setState({ documents: [none as Document] });
    expect(idsIn(buildMenu("document", one))).not.toContain("document.readHiddenSheets");
    useAppStore.setState({ documents: [{ ...read, fileStatus: "missing" }] });
    expect(idsIn(buildMenu("document", one))).not.toContain("document.readHiddenSheets");
  } finally {
    useAppStore.setState(before);
  }
});

test("the assistant is never offered Read hidden sheets too: the opt-in is the User's", async () => {
  const { offeredCommands } = await import("../../src/renderer/src/assistantWindow");
  const entry = offeredCommands(null).find((each) => each.id === "document.readHiddenSheets");
  expect(entry).toMatchObject({ yours: "privacy" });
});

test("Retry reloads a failed viewer through its place, and keeps indexing retries for failed Documents elsewhere", async () => {
  const { useAppStore } = await import("../../src/renderer/src/store");
  const before = useAppStore.getState();
  const reload = vi.fn();
  const retryDocument = vi.fn(async () => undefined);
  const one = selectionOf([doc("a")], "viewer");
  const here = { "document.retry": reload };
  try {
    useAppStore.setState({ documents: [documentOf("a"), documentOf("b")], retryDocument });
    expect(idsIn(buildMenu("document", one))).not.toContain("document.retry");
    expect(idsIn(buildMenu("document", { ...one, here }))).toContain("document.retry");
    await commands.run("document.retry", { ...one, here });
    expect(reload).toHaveBeenCalledOnce();
    expect(retryDocument).not.toHaveBeenCalled();
    expect(
      idsIn(buildMenu("document", { ...selectionOf([doc("a"), doc("b")]), here })),
    ).not.toContain("document.retry");
    useAppStore.setState({ documents: [{ ...documentOf("a"), status: "failed" }] });
    await commands.run("document.retry", one);
    expect(retryDocument).toHaveBeenCalledExactlyOnceWith("a");
    useAppStore.setState({ documents: [{ ...documentOf("a"), fileStatus: "missing" }] });
    expect(idsIn(buildMenu("document", { ...one, here }))).not.toContain("document.retry");
  } finally {
    useAppStore.setState(before);
  }
});

// protects=#5002: an AI's file is opened where the AI keeps it only while it holds the version in view, and any version can be saved; fails_when=a menu opens another version than the one shown, or a file that is gone offers nothing
test("an AI's own file is opened, shown and saved as a copy, by where it stands", async () => {
  const { useAppStore } = await import("../../src/renderer/src/store");
  const { useHandedOnDisk } = await import("../../src/renderer/src/handedOnDisk");
  const { useVersionView } = await import("../../src/renderer/src/components/versions/useVersions");
  const { versionShownOf } = await import("../../src/renderer/src/commands/targets");
  const { beginWrite, useHandVersions } = await import(
    "../../src/renderer/src/viewer/slides/handVersions"
  );
  const before = useAppStore.getState();
  const one = selectionOf([doc("a")], "viewer");
  const FILE_ROWS = ["document.openExternally", "document.showInFolder", "document.saveCopy"];
  const rows = (ctx: CommandContext = one) =>
    idsIn(buildMenu("document", ctx)).filter((id) => FILE_ROWS.includes(id));
  const openLabel = (t: typeof english) => {
    const entry = buildMenu("document", one)
      .filter(isMenuItem)
      .find((each) => each.command.id === "document.openExternally");
    return entry && menuLabelOf(entry.command, one, t);
  };
  const show = (over: Partial<Document>) =>
    useAppStore.setState({
      documents: [
        documentOf("a", {
          kind: "docx",
          contentHash: "now",
          keptByApp: true,
          handedBy: "Claude",
          ...over,
        }),
      ],
    });
  try {
    show({});
    useHandedOnDisk.setState({ byDocument: { a: "now" } });
    expect(rows()).toEqual(FILE_ROWS);
    for (const [kind, en, zh] of [
      ["docx", "Open in Word", "在 Word 中打开"],
      ["xlsx", "Open in Excel", "在 Excel 中打开"],
      ["pptx", "Open in PowerPoint", "在 PowerPoint 中打开"],
      ["pdf", "Open in default app", "用默认应用打开"],
    ] as const) {
      show({ kind });
      expect([openLabel(english), openLabel(chinese)]).toEqual([en, zh]);
    }
    for (const onDisk of ["another", null]) {
      useHandedOnDisk.setState({ byDocument: { a: onDisk } });
      expect(rows()).toEqual(["document.saveCopy"]);
    }
    useHandedOnDisk.setState({ byDocument: { a: "now" } });
    useVersionView.getState().open(
      "tab-1",
      { kind: "document", id: "a" },
      {
        id: "v1",
        number: 1,
        name: null,
        actor: { kind: "disk", citedCount: 0 },
        createdAt: "",
        current: false,
        canPutBack: true,
        canRename: false,
        canCompare: false,
        autosave: false,
        check: null,
      },
      true,
      2,
    );
    expect(rows({ ...one, tabId: "tab-1" })).toEqual(["document.saveCopy"]);
    expect(rows()).toEqual(FILE_ROWS);
    // Opened from a Citation of another version, unless this window's own edits took it on from there.
    useVersionView.getState().close("tab-1");
    useAppStore.setState({
      layout: {
        focusedGroupId: "group",
        groups: [
          {
            id: "group",
            activeTabId: "tab-1",
            tabs: [
              {
                id: "tab-1",
                item: { kind: "document", documentId: "a" },
                place: { citation: { check: "found", contentHash: "cited" } },
              },
            ],
          },
        ],
      } as never,
    });
    const inTab = { ...one, tabId: "tab-1" };
    expect(versionShownOf(inTab, { id: "a", contentHash: "now" })).toEqual({
      contentHash: "cited",
    });
    beginWrite("a", "cited")("now");
    expect(versionShownOf(inTab, { id: "a", contentHash: "now" })).toBeNull();
    // A file of the User's own keeps the two it has, wherever it came from.
    show({ keptByApp: false, linkedFolderId: "linked" });
    expect(rows()).toEqual(FILE_ROWS.slice(0, 2));
  } finally {
    useVersionView.getState().close("tab-1");
    useHandVersions.setState({ byDocument: {} });
    useHandedOnDisk.setState({ byDocument: {} });
    useAppStore.setState(before);
  }
});
