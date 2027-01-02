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
  NO_FOLDER_FILTER,
  shownItems,
  sortedItems,
} from "../../src/renderer/src/allItems";
import { withSubfolders } from "../../src/renderer/src/allPlaces";
import {
  checkWords,
  fitCardMeta,
  folderWords,
  kindWords,
  metaParts,
  placeSegments,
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
    expect(metaParts(item, item.changedAt, now, "en", en)).toMatchObject({
      identity: "Meeting · 42 min",
      time: "1 h ago",
    });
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
  const noteOutput = (mindId: string, created: boolean, versionsCreated = created): AiOutput => ({
    id: `note:${mindId}`,
    kind: "note",
    name: mindId,
    pairingId: "pairing",
    client: null,
    program: "Claude Code",
    model: null,
    createdAt: "2026-11-05T09:00:00.000Z",
    conversation: null,
    deleted: false,
    versions: [
      {
        id: `v1:${mindId}`,
        version: 1,
        name: mindId,
        createdAt: "2026-11-05T09:00:00.000Z",
        pairingId: "pairing",
        client: null,
        program: "Claude Code",
        model: null,
        conversation: null,
        turnId: `t1:${mindId}`,
        note: {
          mindId,
          turnId: `t1:${mindId}`,
          created: versionsCreated,
          changedCount: 1,
          waitingCount: 0,
          firstBlockId: null,
          requests: [],
          hasSnapshot: false,
        },
      },
    ],
    note: {
      mindId,
      turnId: `t1:${mindId}`,
      created,
      changedCount: 1,
      waitingCount: 0,
      firstBlockId: null,
      requests: [],
      hasSnapshot: false,
    },
  });
  const items = allItemsOf(
    sources({
      documents: [
        documentOf("a", {
          name: "Annual report",
          kind: "pdf",
          createdAt: "2026-10-01T00:00:00.000Z",
          modifiedAt: "2026-11-10T00:00:00.000Z",
        }),
        documentOf("w", {
          name: "Harbour page",
          kind: "web",
          createdAt: "2026-11-12T00:00:00.000Z",
        }),
        documentOf("h", {
          name: "Handed deck",
          kind: "pptx",
          handedBy: "Claude Code",
          createdAt: "2026-11-04T00:00:00.000Z",
        }),
        documentOf("t", { kind: "transcript", meetingMindId: "m" }),
      ],
      minds: [
        mindOf("n", {
          title: "Budget",
          folderId: "sub",
          createdAt: "2026-10-02T00:00:00.000Z",
          updatedAt: "2026-11-01T00:00:00.000Z",
        }),
        mindOf("edited", {
          title: "Edited by AI",
          createdAt: "2026-10-03T00:00:00.000Z",
          updatedAt: "2026-11-02T00:00:00.000Z",
        }),
        mindOf("aiNote", {
          title: "AI created note",
          createdAt: "2026-10-04T00:00:00.000Z",
          updatedAt: "2026-11-03T00:00:00.000Z",
        }),
        mindOf("aiEditedLater", {
          title: "AI created then edited",
          createdAt: "2026-10-05T00:00:00.000Z",
          updatedAt: "2026-11-04T00:00:00.000Z",
        }),
        mindOf("m", {
          title: "Standup",
          createdAt: "2026-10-06T00:00:00.000Z",
          updatedAt: "2026-11-05T00:00:00.000Z",
        }),
      ],
      meetings: [{ mindId: "m", recordedMs: 60_000 }],
      canvases: [
        canvasOf("p", {
          title: "Roadmap",
          createdAt: "2026-11-06T00:00:00.000Z",
          updatedAt: "2026-11-06T00:00:00.000Z",
        }),
      ],
      aiOutputs: [
        handed("h", "pptx"),
        noteOutput("edited", false, false),
        noteOutput("aiNote", true, true),
        noteOutput("aiEditedLater", false, true),
      ],
      documentFolders: new Map([["a", "f"]]),
    }),
  );
  const keys = (shown: AllItem[]) => shown.map((item) => item.key).sort();
  const query: AllQuery = {
    filter: "all",
    folderIds: new Set(),
    kinds: new Set(),
    search: "",
  };

  test("Added by you, Made by AI and Meetings partition every item; a Note the User created and an AI changed stays Added by you", () => {
    const addedKeys = keys(shownItems(items, { ...query, filter: "added" }));
    const aiKeys = keys(shownItems(items, { ...query, filter: "ai" }));
    const meetingKeys = keys(shownItems(items, { ...query, filter: "meetings" }));
    expect(addedKeys).toEqual(["document:a", "document:w", "mind:edited", "mind:n"]);
    expect(aiKeys).toEqual(["canvas:p", "document:h", "mind:aiEditedLater", "mind:aiNote"]);
    expect(meetingKeys).toEqual(["mind:m"]);
    expect([...addedKeys, ...aiKeys, ...meetingKeys].sort()).toEqual(keys(items));
    expect(shownItems(items, query)).toHaveLength(items.length);
    expect(keys(shownItems(items, { ...query, batchIds: new Set(["a", "edited"]) }))).toEqual([
      "document:a",
    ]);
  });

  test("the format filter shows only items matching the chosen formats", () => {
    expect(keys(shownItems(items, { ...query, kinds: new Set(["pdf"]) }))).toEqual(["document:a"]);
    expect(keys(shownItems(items, { ...query, kinds: new Set(["pdf", "pptx"]) }))).toEqual([
      "document:a",
      "document:h",
    ]);
    expect(keys(shownItems(items, { ...query, kinds: new Set(["note"]) }))).toEqual([
      "mind:aiEditedLater",
      "mind:aiNote",
      "mind:edited",
      "mind:n",
    ]);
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

  test("all four sort orders: last opened, changed, added, and name", () => {
    const opened = new Map([["mind:m", "2026-12-01T00:00:00.000Z"]]);
    expect(sortedItems(items, "opened", opened, "en")[0]?.key).toBe("mind:m");
    expect(
      sortedItems(items, "changed", opened, "en")
        .slice(0, 2)
        .map((item) => item.key),
    ).toEqual(["document:w", "document:a"]);
    expect(
      sortedItems(items, "added", opened, "en")
        .slice(0, 2)
        .map((item) => item.key),
    ).toEqual(["document:w", "canvas:p"]);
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

  test("a row's Folder is said by name, a Linked folder's marked, and empty when in no Folder", () => {
    const groups = [
      { id: "o", name: "Clients", boundFolderId: null },
      { id: "l", name: "Downloads", boundFolderId: "bound" },
    ];
    expect(folderWords("o", groups, en)).toBe("Clients");
    expect(folderWords("l", groups, en)).toBe("Downloads · linked");
    expect(folderWords("l", groups, zh)).toBe("Downloads · 已关联");
    expect(folderWords(null, groups, en)).toBe("");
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

  const placeWords = (item: Parameters<typeof placeSegments>[0], t: typeof en) =>
    placeSegments(item, groups, byId, t).segments.join(" › ");

  test("a file in a Linked folder's subfolder says the way down to it; in its own Folder, its Folder; loose is empty", () => {
    expect(placeWords({ folderId: "g", placeId: "debrief" }, en)).toBe(
      "Interviews · linked › 2025 Spring › Debrief",
    );
    expect(placeWords({ folderId: "g", placeId: "root" }, en)).toBe("Interviews · linked");
    // Filed in an own Folder, it is that Folder's, wherever its file is.
    expect(placeWords({ folderId: "o", placeId: "spring" }, en)).toBe("Clients");
    // A Linked folder filed as none: its name, marked, then the way down.
    expect(placeWords({ folderId: null, placeId: "spring" }, zh)).toBe(
      "Interviews · 已关联 › 2025 Spring",
    );
    expect(placeWords({ folderId: null, placeId: null }, en)).toBe("");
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

  test("says Checked, Checking n of m, or n need a look in English and Chinese, and nothing when never checked", () => {
    if (!note) throw new Error("no Note");
    expect(checkWords(note, state({ kind: "checked", done: 3, total: 3 }), en)).toEqual({
      tone: "checked",
      text: "Checked",
    });
    expect(checkWords(note, state({ kind: "checked", done: 3, total: 3 }), zh)).toEqual({
      tone: "checked",
      text: "已核对",
    });
    expect(checkWords(note, state({ kind: "checking", done: 3, total: 12 }), en)).toEqual({
      tone: "checking",
      text: "Checking 3 of 12",
    });
    expect(checkWords(note, state({ kind: "checking", done: 3, total: 12 }), zh)).toEqual({
      tone: "checking",
      text: "正在核对 3/12",
    });
    expect(checkWords(note, state({ kind: "checking", done: 0, total: 0 }), en)).toEqual({
      tone: "checking",
      text: "Checking…",
    });
    expect(checkWords(note, state({ kind: "checked", done: 4, total: 4, look: 1 }), en)).toEqual({
      tone: "look",
      text: "1 needs a look",
    });
    expect(checkWords(note, state({ kind: "checked", done: 4, total: 4, look: 1 }), zh)).toEqual({
      tone: "look",
      text: "1 处需要留意",
    });
    expect(checkWords(note, state({ kind: "checked", done: 4, total: 4, look: 2 }), en)).toEqual({
      tone: "look",
      text: "2 need a look",
    });
    expect(checkWords(note, state({ kind: "checked", done: 4, total: 4, look: 2 }), zh)).toEqual({
      tone: "look",
      text: "2 处需要留意",
    });
    expect(checkWords(note, state({ kind: "not-checked" }), en)).toBeNull();
    expect(checkWords(note, undefined, en)).toBeNull();
  });

  test("no item shows a chip when never checked, and every kind shows its active Check state", () => {
    if (!userFile || !page) throw new Error("missing items");
    const handedItem = only(
      allItemsOf(
        sources({
          documents: [documentOf("h", { kind: "pptx", handedBy: "Claude Code" })],
          aiOutputs: [handed("h", "pptx")],
        }),
      ),
    );
    for (const item of [userFile, page, handedItem]) {
      expect(checkWords(item, state({ kind: "not-checked" }), en)).toBeNull();
      expect(checkWords(item, state({ kind: "checking", done: 1, total: 3 }), en)).toEqual({
        tone: "checking",
        text: "Checking 1 of 3",
      });
      expect(checkWords(item, state({ kind: "checked", done: 3, total: 3 }), en)).toEqual({
        tone: "checked",
        text: "Checked",
      });
      expect(checkWords(item, state({ kind: "checked", done: 3, total: 3, look: 2 }), en)).toEqual({
        tone: "look",
        text: "2 need a look",
      });
    }
  });

  test("Not in a Folder filters unfiled items alone or alongside a Folder, and starter Folders holding subfolder items show", () => {
    const items = allItemsOf(
      sources({
        documents: [
          documentOf("filed", { name: "Filed" }),
          documentOf("loose", { name: "Loose" }),
          documentOf("linked", { name: "Linked", linkedFolderId: "lf1" }),
        ],
        minds: [mindOf("m1", { title: "Loose note" })],
        documentFolders: new Map([["filed", "sub"]]),
      }),
    );
    const onlyLoose = shownItems(items, {
      filter: "all",
      folderIds: new Set([NO_FOLDER_FILTER]),
      kinds: new Set(),
      search: "",
    });
    expect(onlyLoose.map((each) => each.name).sort()).toEqual(["Loose", "Loose note"]);

    const looseOrSub = shownItems(items, {
      filter: "all",
      folderIds: new Set([NO_FOLDER_FILTER, "sub"]),
      kinds: new Set(),
      search: "",
    });
    expect(looseOrSub.map((each) => each.name).sort()).toEqual(["Filed", "Loose", "Loose note"]);

    const starter = {
      id: "starter",
      name: translate("en", "library.preset.reports"),
      description: translate("en", "library.preset.reports.description"),
      parentId: null,
    };
    const child = { id: "sub", name: "Sub", description: "", parentId: "starter" };
    expect(filterFolders([starter, child], items, "en").map((each) => each.id)).toEqual([
      "starter",
      "sub",
    ]);
  });

  test("fitCardMeta keeps kind and maker intact: full when all fits, drops time first, then wraps chip to a second line", () => {
    expect(fitCardMeta({ available: 260, identity: 108, time: 56, badge: 72, gap: 8 })).toBe(
      "full",
    );
    expect(fitCardMeta({ available: 200, identity: 108, time: 56, badge: 72, gap: 8 })).toBe(
      "no-time",
    );
    expect(fitCardMeta({ available: 160, identity: 108, time: 56, badge: 72, gap: 8 })).toBe(
      "wrap",
    );
    expect(
      fitCardMeta({ available: 160, identity: 108, time: 56, badge: 72, gap: 8, allowWrap: false }),
    ).toBe("no-time");
    expect(fitCardMeta({ available: 200, identity: 120, time: 56, badge: 0, gap: 8 })).toBe("full");
    expect(fitCardMeta({ available: 160, identity: 120, time: 56, badge: 0, gap: 8 })).toBe(
      "no-time",
    );
    expect(fitCardMeta({ available: 0, identity: 108, time: 56, badge: 72, gap: 8 })).toBe("full");
  });
});
