import { describe, expect, test } from "vitest";
import type {
  AiOutput,
  Canvas,
  CheckItemState,
  Document,
  DocumentKind,
  Mind,
} from "../../src/core/api";
import {
  type AllItem,
  type AllQuery,
  type AllSources,
  allItemsOf,
  checkItemOf,
  filterFolders,
  foldersWithin,
  shownItems,
  sortedItems,
} from "../../src/renderer/src/allItems";
import { withSubfolders } from "../../src/renderer/src/allPlaces";
import {
  checkWords,
  folderWords,
  kindWords,
  metaLine,
  placeWords,
} from "../../src/renderer/src/components/all/itemWords";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import { documentOf } from "../helpers/storeDocuments";

const en = (key: MessageKey, params?: MessageParams) => translate("en", key, params);
const zh = (key: MessageKey, params?: MessageParams) => translate("zh-CN", key, params);

const mindOf = (id: string, over: Partial<Mind> = {}): Mind => ({
  id,
  title: `Note ${id}`,
  autoTitle: "",
  kind: "mind",
  createdAt: "2026-11-01T09:00:00.000Z",
  updatedAt: "2026-11-02T09:00:00.000Z",
  folderId: null,
  ...over,
});

const canvasOf = (id: string, over: Partial<Canvas> = {}): Canvas => ({
  id,
  title: `Page ${id}`,
  folderId: null,
  agent: "Claude Code",
  version: 1,
  createdAt: "2026-11-03T09:00:00.000Z",
  updatedAt: "2026-11-03T09:00:00.000Z",
  ...over,
});

/** What the User's AI handed in as a file: a deck, a workbook, a Word file or a PDF. */
const handed = (documentId: string, fileKind: "pptx" | "xlsx" | "docx" | "pdf"): AiOutput => ({
  id: `output-${documentId}`,
  kind: fileKind === "docx" ? "word" : "file",
  name: documentId,
  pairingId: "pairing",
  client: null,
  program: "Claude Code",
  model: null,
  createdAt: "2026-11-04T09:00:00.000Z",
  conversation: null,
  deleted: false,
  versions: [],
  file: {
    fileId: `file-${documentId}`,
    documentId,
    fileKind,
    size: 1,
    version: 1,
    savedPath: null,
    mindId: `check-${documentId}`,
    needsCheck: false,
  },
});

const sources = (over: Partial<AllSources>): AllSources => ({
  documents: [],
  minds: [],
  canvases: [],
  aiOutputs: [],
  meetings: [],
  writers: new Map(),
  documentFolders: new Map(),
  ...over,
});

const only = (items: AllItem[]): AllItem => {
  expect(items).toHaveLength(1);
  const [item] = items;
  if (!item) throw new Error("no item");
  return item;
};

const added = (kind: DocumentKind): Document =>
  documentOf(kind, {
    kind,
    name: `${kind} file`,
    contentHash: `hash-${kind}`,
    createdAt: "2026-10-01T00:00:00.000Z",
  });

describe("All lists every item once (#4169)", () => {
  // One Document of each format group the Library listed: each is an added Document, shown with its format.
  test.each([
    ["pdf", "PDF"],
    ["docx", "Word"],
    ["pptx", "PowerPoint"],
    ["xlsx", "Excel"],
    ["csv", "CSV"],
    ["image", "Picture"],
    ["markdown", "Markdown"],
    ["text", "Plain text"],
    ["html", "HTML"],
    ["rtf", "RTF"],
    ["web", "Web page"],
  ] as const)("a %s the User added is a Document, said by its format", (kind, said) => {
    const item = only(allItemsOf(sources({ documents: [added(kind)] })));
    expect(item).toMatchObject({ ref: { kind: "document", id: kind }, kind, added: true });
    expect(item.madeBy).toBeNull();
    expect(kindWords(item.kind, false, en)).toBe(said);
    expect(checkWords(item, undefined, en)).toBeNull();
  });

  test("a Note is a Note, with its own Check state", () => {
    const item = only(allItemsOf(sources({ minds: [mindOf("n")] })));
    expect(item).toMatchObject({ ref: { kind: "mind", id: "n" }, kind: "note" });
    expect(checkItemOf(item)).toEqual({ kind: "note", mindId: "n" });
    expect(kindWords(item.kind, false, en)).toBe("Note");
    expect(kindWords(item.kind, false, zh)).toBe("笔记");
  });

  test("a meeting is its Note, once: its Transcript has no item of its own, and it shows its length", () => {
    const transcript = documentOf("t", { kind: "transcript", meetingMindId: "m" });
    const items = allItemsOf(
      sources({
        minds: [mindOf("m")],
        documents: [transcript],
        meetings: [{ mindId: "m", recordedMs: 42 * 60_000 }],
      }),
    );
    const item = only(items);
    expect(item).toMatchObject({ ref: { kind: "mind", id: "m" }, kind: "meeting" });
    const now = new Date("2026-11-02T10:00:00.000Z");
    expect(metaLine(item, item.changedAt, now, "en", en)).toBe("Meeting · 42 min · 1 h ago");
  });

  test("a page the AI published is a page, made by its agent", () => {
    const item = only(allItemsOf(sources({ canvases: [canvasOf("p")] })));
    expect(item).toMatchObject({ ref: { kind: "canvas", id: "p" }, kind: "page" });
    expect(item.madeBy).toBe("Claude Code");
    expect(kindWords(item.kind, true, en)).toBe("Page");
  });

  test.each([
    ["pptx", "Deck", "演示文稿"],
    ["xlsx", "Workbook", "工作簿"],
    ["docx", "Word", "Word"],
    ["pdf", "PDF", "PDF"],
  ] as const)(
    "a %s the AI handed in is the Document that holds it, made by the program",
    (kind, said, saidZh) => {
      const item = only(
        allItemsOf(
          sources({
            documents: [
              documentOf(kind, { kind, handedBy: "Claude Code", contentHash: `hash-${kind}` }),
            ],
            aiOutputs: [handed(kind, kind)],
          }),
        ),
      );
      expect(item).toMatchObject({
        ref: { kind: "document", id: kind },
        added: false,
        madeBy: "Claude Code",
      });
      expect(checkItemOf(item)).toEqual({
        kind: "file",
        documentId: kind,
        contentHash: `hash-${kind}`,
      });
      expect(kindWords(item.kind, true, en)).toBe(said);
      expect(kindWords(item.kind, true, zh)).toBe(saidZh);
    },
  );

  test("a Note an AI wrote whole is said to be made by it", () => {
    const item = only(
      allItemsOf(sources({ minds: [mindOf("w")], writers: new Map([["w", "Codex"]]) })),
    );
    expect(item.madeBy).toBe("Codex");
  });

  test("a handed file's check is not an item of its own: the file's item holds it", () => {
    const items = allItemsOf(
      sources({
        minds: [mindOf("check-h")],
        documents: [documentOf("h", { kind: "pptx", handedBy: "Claude Code" })],
        aiOutputs: [handed("h", "pptx")],
      }),
    );
    expect(only(items)).toMatchObject({
      ref: { kind: "document", id: "h" },
      madeBy: "Claude Code",
    });
  });

  test("a Note that another one replaced is gone", () => {
    expect(allItemsOf(sources({ minds: [mindOf("old", { supersededBy: "new" })] }))).toEqual([]);
  });
});

describe("All's filters and sort", () => {
  const items = allItemsOf(
    sources({
      documents: [
        documentOf("a", { name: "Annual report" }),
        documentOf("h", { name: "Handed deck", kind: "pptx", handedBy: "Claude Code" }),
        documentOf("t", { kind: "transcript", meetingMindId: "m" }),
      ],
      minds: [mindOf("n", { title: "Budget", folderId: "sub" }), mindOf("m", { title: "Standup" })],
      meetings: [{ mindId: "m", recordedMs: 60_000 }],
      canvases: [canvasOf("p", { title: "Roadmap" })],
      aiOutputs: [handed("h", "pptx")],
      documentFolders: new Map([["a", "f"]]),
    }),
  );
  const keys = (shown: AllItem[]) => shown.map((item) => item.key).sort();
  const query: AllQuery = { filter: "all", folderIds: new Set(), kinds: new Set(), search: "" };

  test("Documents are what the User added; Made by AI is what any AI made; Meetings are meetings", () => {
    expect(keys(shownItems(items, { ...query, filter: "documents" }))).toEqual(["document:a"]);
    expect(keys(shownItems(items, { ...query, filter: "ai" }))).toEqual(["canvas:p", "document:h"]);
    expect(keys(shownItems(items, { ...query, filter: "meetings" }))).toEqual(["mind:m"]);
    expect(shownItems(items, query)).toHaveLength(items.length);
  });

  test("a Folder shows what is in it and in the Folders inside it", () => {
    const within = foldersWithin(new Set(["f"]), [
      { id: "f", parentId: null },
      { id: "sub", parentId: "f" },
    ]);
    expect(keys(shownItems(items, { ...query, folderIds: within }))).toEqual([
      "document:a",
      "mind:n",
    ]);
  });

  test("a Linked folder filed as no Folder shows the Documents in it", () => {
    const linked = allItemsOf(
      sources({
        documents: [
          documentOf("l", { name: "Interview plan", linkedFolderId: "disk" }),
          documentOf("o", { name: "Other" }),
        ],
      }),
    );
    expect(keys(shownItems(linked, { ...query, folderIds: new Set(["disk"]) }))).toEqual([
      "document:l",
    ]);
  });

  test("search finds by name, in English and by pinyin", () => {
    expect(keys(shownItems(items, { ...query, search: "annual" }))).toEqual(["document:a"]);
    const chinese = allItemsOf(sources({ minds: [mindOf("z", { title: "季度预算" })] }));
    expect(keys(shownItems(chinese, { ...query, search: "yusuan" }))).toEqual(["mind:z"]);
  });

  test("last opened sorts what was opened first, then by when the rest changed; name sorts by name", () => {
    const opened = new Map([["mind:m", "2026-12-01T00:00:00.000Z"]]);
    expect(sortedItems(items, "opened", opened, "en")[0]?.key).toBe("mind:m");
    expect(sortedItems(items, "name", opened, "en").map((item) => item.name)).toEqual(
      [...items.map((item) => item.name)].sort((a, b) => a.localeCompare(b)),
    );
  });
});

describe("the Folders All offers", () => {
  const starter = {
    id: "s",
    name: translate("en", "library.preset.research"),
    description: translate("en", "library.preset.research.description"),
  };
  const own = { id: "o", name: "Clients", description: "" };

  test("an empty starter Folder is hidden, never deleted; with something in it, it shows", () => {
    expect(filterFolders([starter, own], [], "en").map((group) => group.id)).toEqual(["o"]);
    expect(
      filterFolders([starter, own], [{ folderId: "s" }], "en").map((group) => group.id),
    ).toEqual(["o", "s"]);
  });

  test("a row's Folder is said by name, a Linked folder's marked, none as Not in a Folder", () => {
    const groups = [
      { id: "o", name: "Clients", boundFolderId: null },
      { id: "l", name: "Downloads", boundFolderId: "bound" },
    ];
    expect(folderWords("o", groups, en)).toBe("Clients");
    expect(folderWords("l", groups, en)).toBe("Downloads · linked");
    expect(folderWords("l", groups, zh)).toBe("Downloads · 已关联");
    expect(folderWords(null, groups, en)).toBe(translate("en", "library.unsorted"));
  });

  // A Linked folder's subfolders aren't the sidebar's Folders: All names them as the place (#4169).
  const disk = [
    { id: "root", name: "Interviews", parentId: null },
    { id: "spring", name: "2025 Spring", parentId: "root" },
    { id: "debrief", name: "Debrief", parentId: "spring" },
    { id: "empty", name: "Drafts", parentId: "root" },
    { id: "loose", name: "Loose", parentId: null },
  ];
  const byId = new Map(disk.map((each) => [each.id, each]));
  const groups = [
    { id: "o", name: "Clients", boundFolderId: null },
    { id: "g", name: "Interviews", boundFolderId: "root" },
  ];

  test("a file in a Linked folder's subfolder says the way down to it; in its own Folder, its Folder", () => {
    expect(placeWords({ folderId: "g", placeId: "debrief" }, groups, byId, en)).toBe(
      "Interviews · linked › 2025 Spring › Debrief",
    );
    expect(placeWords({ folderId: "g", placeId: "root" }, groups, byId, en)).toBe(
      "Interviews · linked",
    );
    // Filed in an own Folder, it is that Folder's, wherever its file is.
    expect(placeWords({ folderId: "o", placeId: "spring" }, groups, byId, en)).toBe("Clients");
    // A Linked folder filed as none: its name, marked, then the way down.
    expect(placeWords({ folderId: null, placeId: "spring" }, groups, byId, zh)).toBe(
      "Interviews · 已关联 › 2025 Spring",
    );
    expect(placeWords({ folderId: null, placeId: null }, groups, byId, en)).toBe(
      translate("en", "library.unsorted"),
    );
  });

  test("Filter and sort offers a Linked folder's subfolders under it, only those that hold something", () => {
    const rows = withSubfolders(groups, disk, new Set(["debrief"]), "en");
    expect(rows.map((row) => [row.name, row.depth])).toEqual([
      ["Clients", 0],
      ["Interviews", 0],
      ["2025 Spring", 1],
      ["Debrief", 2],
    ]);
  });
});

describe("an item's Check state from core.checkStates (#4169, #4170)", () => {
  const [note] = allItemsOf(sources({ minds: [mindOf("n")] }));
  const [page] = allItemsOf(sources({ canvases: [canvasOf("p", { version: 2 })] }));
  const [userFile] = allItemsOf(sources({ documents: [added("pdf")] }));
  const state = (over: Partial<CheckItemState>): CheckItemState => ({
    item: { kind: "note", mindId: "n" },
    targetId: "n",
    kind: "not-checked",
    done: 0,
    total: 0,
    look: 0,
    checkedAt: null,
    ...over,
  });

  test("maps Notes, files and Canvases to CheckItem for core.checkStates", () => {
    if (!note || !page || !userFile) throw new Error("missing items");
    expect(checkItemOf(note)).toEqual({ kind: "note", mindId: "n" });
    expect(checkItemOf(page)).toEqual({ kind: "canvas", canvasId: "p", version: 2 });
    expect(checkItemOf(userFile)).toEqual({
      kind: "file",
      documentId: "pdf",
      contentHash: "hash-pdf",
    });
  });

  test("says Checked, Checking n of m, how many need a look, or Not checked, in English and Chinese", () => {
    if (!note) throw new Error("no Note");
    expect(checkWords(note, state({ kind: "checked", done: 3, total: 3 }), en)).toEqual({
      tone: "checked",
      text: "Checked",
    });
    expect(checkWords(note, state({ kind: "checking", done: 2, total: 5 }), en)).toEqual({
      tone: "checking",
      text: "Checking 2 of 5",
    });
    expect(checkWords(note, state({ kind: "checking", done: 2, total: 5 }), zh)).toEqual({
      tone: "checking",
      text: "正在核对 2/5",
    });
    expect(checkWords(note, state({ kind: "checking", done: 0, total: 0 }), en)).toEqual({
      tone: "checking",
      text: "Checking…",
    });
    expect(checkWords(note, state({ kind: "checked", done: 4, total: 4, look: 3 }), en)).toEqual({
      tone: "look",
      text: "3 need a look",
    });
    expect(checkWords(note, state({ kind: "checked", done: 2, total: 2, look: 1 }), en)?.text).toBe(
      "1 needs a look",
    );
    expect(checkWords(note, state({ kind: "not-checked" }), zh)?.text).toBe(
      zh("all.check.notChecked"),
    );
    expect(checkWords(note, undefined, en)).toBeNull();
  });

  test("an added Document shows nothing when unchecked, and its Check state once checked", () => {
    if (!userFile) throw new Error("no Document");
    expect(checkWords(userFile, state({ kind: "not-checked" }), en)).toBeNull();
    expect(checkWords(userFile, state({ kind: "checking", done: 1, total: 3 }), en)).toEqual({
      tone: "checking",
      text: "Checking 1 of 3",
    });
    expect(checkWords(userFile, state({ kind: "checked", done: 3, total: 3 }), en)).toEqual({
      tone: "checked",
      text: "Checked",
    });
    expect(
      checkWords(userFile, state({ kind: "checked", done: 3, total: 3, look: 2 }), en),
    ).toEqual({
      tone: "look",
      text: "2 need a look",
    });
  });

  test("a Canvas or handed file shows Not checked before any check has run", () => {
    if (!page) throw new Error("no Page");
    expect(checkWords(page, state({ kind: "not-checked" }), en)).toEqual({
      tone: "none",
      text: "Not checked",
    });
    const output = handed("h", "pptx");
    const item = only(
      allItemsOf(
        sources({
          documents: [documentOf("h", { kind: "pptx", handedBy: "Claude Code" })],
          aiOutputs: [output],
        }),
      ),
    );
    expect(checkWords(item, state({ kind: "not-checked" }), en)).toEqual({
      tone: "none",
      text: "Not checked",
    });
  });
});
