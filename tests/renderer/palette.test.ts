import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { Mind, Settings } from "../../src/core/api";
import type { FindableKind, FoundObject } from "../../src/renderer/src/finding";
import type { ObjectKind, ObjectRef } from "../../src/renderer/src/objects";
import type * as Palette from "../../src/renderer/src/palette";
import { type MessageKey, translate } from "../../src/shared/i18n";

let palette: typeof Palette;

beforeAll(async () => {
  // The commands reach the store, which reads the bridge the preload exposes.
  const bridge = new Proxy({}, { get: () => () => () => undefined });
  (globalThis as unknown as { window: unknown }).window = {
    incarnamind: bridge,
    incarnamindFiles: bridge,
  };
  await import("../../src/renderer/src/commands/app");
  palette = await import("../../src/renderer/src/palette");
});

const AT = "2026-10-13T09:00:00.000Z";

const kindOf = (kind: ObjectKind, group: string, title: MessageKey): FindableKind => ({
  kind,
  group: { id: group, title },
  objects: () => [],
  subscribe: () => () => undefined,
  open: () => undefined,
});

const object = (kind: ObjectKind, id: string, name: string, meta = ""): FoundObject => ({
  ref: { kind, id },
  name,
  meta,
  icon: () => null,
});

const mind = (id: string, title: string, updatedAt = AT): Mind => ({
  id,
  title,
  autoTitle: "",
  kind: "mind",
  createdAt: AT,
  updatedAt,
  folderId: null,
});

const minds = [
  mind("m-contract", "Contract checklist", "2026-10-12T09:00:00.000Z"),
  mind("m-finance", "财务月报：九月"),
  mind("m-standup", "Stand-up, 6 October", "2026-10-11T09:00:00.000Z"),
];

function findingsOf(groups: [FindableKind, FoundObject[]][]): Palette.Findings {
  const names = new Map<string, string>();
  for (const [, objects] of groups) {
    for (const each of objects) names.set(`${each.ref.kind}:${each.ref.id}`, each.name);
  }
  return { kinds: groups.map(([kind, objects]) => ({ kind, objects })), names };
}

const found = findingsOf([
  [
    kindOf("mind", "minds", "palette.group.minds"),
    minds.map((each) => object("mind", each.id, each.title, "Note")),
  ],
  [
    kindOf("conversation", "conversations", "palette.group.conversations"),
    [object("conversation", "c-carriers", "Carrier contracts ending in 2027")],
  ],
  [
    kindOf("document", "documents", "palette.group.documents"),
    [
      object("document", "d-register", "Contracts register 2026", "PDF"),
      object("document", "d-msa", "Aldermoor MSA", "PDF"),
      object("document", "d-report", "2026 财务报表", "PDF · 财务"),
      object("document", "d-agreement", "供应商合同", "Word"),
    ],
  ],
  [
    kindOf("folder", "folders", "palette.group.folders"),
    [
      object("folder", "f-finance", "财务", "Folder · 1 Document"),
      object("folder", "f-contracts", "Contracts & agreements"),
    ],
  ],
]);

const shown = (groups: Palette.PaletteGroup[]) =>
  groups.map((group) => [group.id, group.items.map((item) => item.name)]);
const names = (query: string) => shown(palette.nameGroups(palette.readQuery(query).words, found));

describe("⌘K's names", () => {
  test("each registered kind, in the order registered", () => {
    expect(names("contract")).toEqual([
      ["minds", ["Contract checklist"]],
      ["conversations", ["Carrier contracts ending in 2027"]],
      ["documents", ["Contracts register 2026"]],
      ["folders", ["Contracts & agreements"]],
    ]);
    const [, , , folders] = palette.nameGroups(["contract"], found);
    expect(folders?.title).toBe("palette.group.folders");
  });

  test("Chinese names by their characters, their pinyin and its initials, and a name with a typo", () => {
    const finance = [
      ["minds", ["财务月报：九月"]],
      ["documents", ["2026 财务报表"]],
      ["folders", ["财务"]],
    ];
    expect(names("财务")).toEqual(finance);
    expect(names("caiwu")).toEqual(finance);
    expect(names("cw")).toEqual(finance);
    expect(names("hetong")).toEqual([["documents", ["供应商合同"]]]);
    expect(names("contarct")).toEqual([
      ["minds", ["Contract checklist"]],
      ["conversations", ["Carrier contracts ending in 2027"]],
      ["documents", ["Contracts register 2026"]],
      ["folders", ["Contracts & agreements"]],
    ]);
  });

  test("with nothing typed, the Minds edited last", () => {
    expect(shown(palette.recentGroup(minds, found))).toEqual([
      ["recent", ["财务月报：九月", "Contract checklist", "Stand-up, 6 October"]],
    ]);
    expect(palette.recentGroup([], found)).toEqual([]);
    expect(shown(palette.recentGroup(minds, found, "m-finance"))).toEqual([
      ["recent", ["Contract checklist", "Stand-up, 6 October"]],
    ]);
  });
});

describe("an open card's own actions in ⌘K", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test.each(["en", "zh-CN"] as const)("runs a Citation's moved actions (%s)", async (language) => {
    const { citationHandle } = await import("../../src/renderer/src/commands/handles");
    const { commands } = await import("../../src/renderer/src/commands/registry");
    vi.stubGlobal("Element", class {});
    vi.stubGlobal("HTMLElement", class {});
    const live = vi.fn();
    citationHandle.current = {
      open: () => undefined,
      choices: () => ({ update: null, keepOld: null, pageChecked: null }),
      here: () => ({ "document.openLivePage": live }),
    };
    try {
      const id = "document.openLivePage";
      const label = "webPages.openLive";
      const ctx = palette.contextAt(null);
      const keys = palette
        .actionGroup(
          palette.readQuery(translate(language, label)).words,
          ctx,
          language,
          found.names,
        )
        .flatMap((group) => group.items.map((item) => item.key));
      expect(keys).toContain(`command:${id}`);
      await commands.run(id, ctx);
      expect(live).toHaveBeenCalledOnce();
    } finally {
      citationHandle.current = null;
    }
  });

  // protects=⌘K reaches Checked by me on a calculated figure's card and a Citation's card while it shows, ticked as it is, from the actions the card offers (#1933), in English and Chinese; fails_when=⌘K lists no Checked by me for an open card; no_claim=the card's own button.
  test.each(["en", "zh-CN"] as const)("are listed, ticked as they are (%s)", async (language) => {
    const { figureHandle } = await import("../../src/renderer/src/editor/figureHandle");
    const { citationHandle } = await import("../../src/renderer/src/commands/handles");
    // ⌘K opened with the focus nowhere in the page: what it acts on is the card that shows.
    vi.stubGlobal("Element", class {});
    vi.stubGlobal("HTMLElement", class {});
    const run = () => undefined;
    const keys = () =>
      palette
        .actionGroup(
          palette.readQuery(translate(language, "signOff.action")).words,
          palette.contextAt(null),
          language,
          found.names,
        )
        .flatMap((group) => group.items.map((item) => item.key));
    figureHandle.current = {
      id: "figure",
      editable: () => true,
      open: run,
      copyFormula: run,
      convertToText: run,
      remove: run,
      here: () => ({ "figure.signOff": run }),
    };
    try {
      expect(keys()).toContain("command:figure.signOff");
    } finally {
      figureHandle.current = null;
    }
    citationHandle.current = {
      open: run,
      choices: () => ({ update: null, keepOld: null, pageChecked: null }),
      here: () => ({ "citation.signOffRemove": run }),
    };
    try {
      expect(keys()).toContain("command:citation.signOffRemove");
    } finally {
      citationHandle.current = null;
    }
  });
});

describe("⌘K's names and actions, in the order Enter takes them", () => {
  const item = (name: string): Palette.PaletteItem => ({
    kind: "command",
    id: "check.againstDocuments",
    key: `command:${name}`,
    name,
    meta: "",
    purpose: "",
    shortcut: null,
    ranges: [],
  });
  const group = (id: string, names: string[]): Palette.PaletteGroup => ({
    id,
    title: "palette.group.actions",
    items: names.map(item),
  });
  const first = (query: string, names: string[], actions: string[]) =>
    palette.rankedNamesAndActions(
      [group("minds", names)],
      [group("actions", actions)],
      palette.readQuery(query).words,
    )[0]?.id;

  // protects=⌘K's Enter runs Check with "check" typed beside a Note named "Checking: …" (#2771); fails_when=the Note's name, which only starts with the letters, is listed before the command.
  test("a command that matches the words more closely than a Note is listed first", () => {
    expect(
      first("check", ["Checking: Estuary memo from a colleague"], ["Check against Documents"]),
    ).toBe("actions");
  });

  test("a Note that is the words typed keeps its place above a command that only starts with them", () => {
    expect(first("check", ["Check"], ["Check against Documents"])).toBe("minds");
  });

  // protects=the selection's own action listed first doesn't decide whether actions go above the names: the closest action does, as before; fails_when=a Note that starts with the words goes above an action that is the words.
  test("the closest action, not the first, decides: the selection's own actions come first whatever their match", () => {
    expect(first("check", ["Checks due"], ["Check against Documents", "Check"])).toBe("actions");
  });
});

describe("⌘K's actions", () => {
  const actions = (query: string, language: "en" | "zh-CN" = "en") =>
    shown(
      palette.actionGroup(
        palette.readQuery(query).words,
        { selection: [], focus: null, surface: "palette" },
        language,
        found.names,
      ),
    );

  test("are the registry's, found by their name or keywords in English or in Chinese", () => {
    expect(actions("settings models")).toEqual([["actions", ["Settings: AI"]]]);
    expect(actions("new note")).toEqual([
      [
        "actions",
        [
          "New note",
          "Collect the pink highlights into a new note",
          "Collect the yellow highlights into a new note",
          "Collect the purple highlights into a new note",
        ],
      ],
    ]);
    expect(actions("设置 模型")).toEqual([["actions", ["Settings: AI"]]]);
    expect(actions("设置 模型", "zh-CN")).toEqual([["actions", ["设置：AI"]]]);
    expect(actions("settings models", "zh-CN")).toEqual([["actions", ["设置：AI"]]]);
    expect(actions("zzqx")).toEqual([]);
  });

  test("say what a command is for in a line under its name, in the language shown, and most have none", () => {
    const itemOf = (key: string, language: "en" | "zh-CN") =>
      palette
        .actionGroup(
          palette.readQuery("output location").words,
          { selection: [], focus: null, surface: "palette" },
          language,
          found.names,
        )[0]
        ?.items.find((item) => item.key === key);

    expect(itemOf("command:settings.outputLocation", "en")).toMatchObject({
      purpose: "Output location",
    });
    expect(itemOf("command:settings.outputLocation", "zh-CN")).toMatchObject({
      purpose: "保存位置",
    });
    const [list] = palette.actionGroup(
      [],
      { selection: [], focus: null, surface: "palette" },
      "en",
      found.names,
    );
    expect(list?.items.find((item) => item.key === "command:mind.new")).toMatchObject({
      purpose: "",
    });
  });

  test("a word inside another word, or one typo across two, doesn't find an action (#1372)", () => {
    expect(actions("ew note")).toEqual([]);
    expect(actions("thermal")).toEqual([]);
    expect(actions("new note")).toEqual([
      [
        "actions",
        [
          "New note",
          "Collect the pink highlights into a new note",
          "Collect the yellow highlights into a new note",
          "Collect the purple highlights into a new note",
        ],
      ],
    ]);
    // A typo of a word's start still finds the action.
    expect(actions("neww note")).toEqual([
      [
        "actions",
        [
          "New note",
          "Collect the pink highlights into a new note",
          "Collect the yellow highlights into a new note",
          "Collect the purple highlights into a new note",
        ],
      ],
    ]);
  });

  test("act on the selection, saying how many, or on the one thing in front, naming it", () => {
    const [withTwo] = palette.actionGroup(
      ["new", "folder"],
      {
        selection: [
          { kind: "document", id: "d-register" },
          { kind: "document", id: "d-msa" },
        ],
        focus: null,
        surface: "palette",
      },
      "en",
      found.names,
    );
    expect(withTwo?.items.map((item) => item.name)).toContain("New Folder with 2 Documents");
    const one: ObjectRef = { kind: "document", id: "d-msa" };
    const [onOne] = palette.actionGroup(
      [],
      { selection: [], focus: one, surface: "palette" },
      "en",
      found.names,
      true,
    );
    expect(onOne?.items.find((item) => item.key === "command:document.delete")?.meta).toBe(
      "Aldermoor MSA",
    );
  });

  const noop = () => undefined;
  /** What the place showing the object offers: rename in its row, a picker beside it (see commands/here). */
  const HERE = {
    "mind.rename": noop,
    "mind.moveTo": noop,
    "document.rename": noop,
    "document.moveTo": noop,
    "folder.rename": noop,
  };
  const list = (words: string[], focus: ObjectRef | null = null, all = false) =>
    palette
      .actionGroup(
        words,
        { selection: [], focus, surface: "palette", ...(focus && { here: HERE }) },
        "en",
        found.names,
        all,
      )
      .flatMap((group) => group.items.map((item) => item.key));

  test("with nothing typed, are the few that are on top, in their own order, and never ⌘K itself", () => {
    expect(list([])).toEqual([
      "command:composer.focus",
      "command:mind.new",
      "command:library.open",
    ]);
    expect(list([])).not.toContain("command:palette.open");
  });

  test("with something in focus, the top ones for it come with the ones for the window, six at most", () => {
    const names = (focus: ObjectRef) => list([], focus);
    const mind = names({ kind: "mind", id: "m-contract" });
    const document = names({ kind: "document", id: "d-msa" });
    const folder = names({ kind: "folder", id: "f-finance" });
    for (const keys of [mind, document, folder]) {
      expect(keys.length).toBeLessThanOrEqual(6);
      expect(keys).toContain("command:library.open");
      // New note first, Open the Library last.
      expect(keys.indexOf("command:mind.new")).toBeLessThan(keys.indexOf("command:library.open"));
      expect(keys.at(-1)).toBe("command:library.open");
    }
    expect(mind).toEqual(expect.arrayContaining(["command:mind.rename"]));
    expect(document).toEqual(
      expect.arrayContaining(["command:document.moveTo", "command:document.rename"]),
    );
    expect(folder).toEqual(expect.arrayContaining(["command:folder.rename"]));
    // Move to…, then Rename.
    expect(document.indexOf("command:document.moveTo")).toBeLessThan(
      document.indexOf("command:document.rename"),
    );
  });

  test("a Mind in front lists Export… after Check and before New note, as the prototype does", () => {
    const mind = list([], { kind: "mind", id: "m-contract" });
    expect(mind.indexOf("command:mind.exportMenu")).toBeGreaterThanOrEqual(0);
    expect(mind.indexOf("command:mind.exportMenu")).toBeLessThan(mind.indexOf("command:mind.new"));
    expect(mind.indexOf("command:mind.check")).toBeLessThan(
      mind.indexOf("command:mind.exportMenu"),
    );
  });

  test("Rename is found by its pinyin as it is read in 重命名, and the Library by 资料库's", () => {
    const rename = { kind: "mind", id: "m-contract" } as const;
    expect(list(["chongmingming"], rename)).toContain("command:mind.rename");
    expect(list(["cmm"], rename)).toContain("command:mind.rename");
    expect(list(["ziliaoku"])).toContain("command:library.open");
    expect(list(["zlk"])).toContain("command:library.open");
  });

  test("a row shows the keys of what it does, F2 for Rename and ⇧⌘M for Move to…", () => {
    const [group] = palette.actionGroup(
      [],
      { selection: [], focus: { kind: "document", id: "d-msa" }, surface: "palette", here: HERE },
      "en",
      found.names,
    );
    const keys = (id: string) => {
      const item = group?.items.find((each) => each.key === `command:${id}`);
      return item?.kind === "command" ? item.shortcut : undefined;
    };
    expect(keys("document.rename")).toBe("F2");
    expect(keys("document.moveTo")).toMatch(/M$/);
  });

  test("the interface language is named for the other one, in either language, and found by its words", () => {
    expect(actions("interface language")).toEqual([["actions", ["Interface language: 中文"]]]);
    expect(actions("界面语言", "zh-CN")).toEqual([["actions", ["界面语言：English"]]]);
    // One letter from 语音 (yuyin), "Record a voice memo" follows, below the exact match.
    expect(actions("yuyan", "zh-CN")).toEqual([
      ["actions", ["界面语言：English", "录一段语音备忘"]],
    ]);
    expect(actions("language")).toEqual([["actions", ["Interface language: 中文"]]]);
  });

  test("where this copy transcribes Meetings itself, Speech model is found by its words, and after the exact match for yuyan", async () => {
    const { useAppStore } = await import("../../src/renderer/src/store");
    useAppStore.setState({
      settings: { localTranscription: true, user: {}, device: {} } as Settings,
    });
    try {
      expect(actions("speech model")).toEqual([["actions", ["Speech model"]]]);
      expect(actions("yuyin moxing", "zh-CN")).toEqual([["actions", ["语音模型"]]]);
      // 语音 (yuyin) is one letter from 语言 (yuyan): its commands follow the exact match.
      expect(actions("yuyan", "zh-CN")).toEqual([
        ["actions", ["界面语言：English", "语音模型", "录一段语音备忘"]],
      ]);
    } finally {
      useAppStore.setState({ settings: null });
    }
  });

  test("Add Documents… and Link a folder… are found by name", () => {
    expect(actions("add documents")).toEqual([["actions", ["Add Documents…"]]]);
    expect(actions("link a folder")).toEqual([["actions", ["Link a folder…"]]]);
    expect(actions("添加文档", "zh-CN")[0]?.[1]).toContain("添加文档…");
  });

  test('">" lists every action that applies, and typing finds any of them', () => {
    const everything = list([], null, true);
    expect(everything.length).toBeGreaterThan(15);
    expect(everything).toContain("command:deleted.empty");
    expect(list(["recently", "deleted"])).toContain("command:deleted.show");
    expect(list(["open", "all"])[0]).toBe("command:library.open");
    expect(list(["library"])).toContain("command:library.open");
  });
});

describe("what is typed", () => {
  test('">" asks for actions only; the words inside are searched for from two letters, or one Chinese character', () => {
    expect(palette.readQuery("> settings")).toEqual({
      text: "settings",
      words: ["settings"],
      actionsOnly: true,
    });
    expect(palette.readQuery(" Contract ").actionsOnly).toBe(false);
    expect(palette.searchesWords("c")).toBe(false);
    expect(palette.searchesWords("co")).toBe(true);
    expect(palette.searchesWords("财")).toBe(true);
  });

  test("Enter's row: the one chosen, else the first found, never a row from an earlier query", () => {
    const name = (key: string): Palette.PaletteItem => ({
      kind: "command",
      id: "library.open",
      key,
      name: key,
      meta: "",
      purpose: "",
      shortcut: null,
      ranges: [],
    });
    const found = [name("a"), name("b")];

    expect(palette.activeOf([], null)).toBeUndefined();
    expect(palette.activeOf(found, null)).toBe(found[0]);
    expect(palette.activeOf(found, "b")).toBe(found[1]);

    // Stale async rows from an earlier query are skipped while the refined query is loading.
    const stalePassage: Palette.PaletteItem = {
      kind: "passage",
      key: "passage:old-151",
      documentId: "doc-151",
      documentKind: "pdf",
      mindId: null,
      name: "Document 0151",
      meta: "p. 1",
      pageFrom: 1,
      pageTo: 1,
      excerpt: "token ALPHA-151",
      highlights: [],
    };
    const isStale = (item: Palette.PaletteItem) => item.kind === "passage";
    expect(palette.activeOf([stalePassage], null, isStale)).toBeUndefined();
    expect(palette.activeOf([stalePassage], stalePassage.key, isStale)).toBeUndefined();
    expect(palette.activeOf([stalePassage, ...found], null, isStale)).toBe(found[0]);
    expect(palette.activeOf([stalePassage], null, () => false)).toBe(stalePassage);
  });

  test("omits text hits whose snippet only repeats the item's own title", () => {
    const minds = [
      {
        id: "m-title-only",
        title: "Harbour Concession — Credit Memo",
        autoTitle: "",
        kind: "note" as const,
        folderId: null,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        deletedAt: null,
      },
      {
        id: "m-body",
        title: "Harbour Concession — Credit Memo",
        autoTitle: "",
        kind: "note" as const,
        folderId: null,
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        deletedAt: null,
      },
    ];
    const notes = palette.noteGroup(
      [
        {
          mindId: "m-title-only",
          blockId: "b-1",
          heading: "",
          excerpt: "Harbour Concession — Credit Memo",
          highlights: [{ start: 0, end: 7 }],
        },
        {
          mindId: "m-body",
          blockId: "b-2",
          heading: "",
          excerpt: "Annual dredging cost stood at £320,000 in Harbour Operations.",
          highlights: [{ start: 42, end: 49 }],
        },
      ],
      minds,
      (key) => translate("en", key),
      new Set(["m-title-only", "m-body"]),
    );
    expect(notes.map((g) => g.items.map((i) => i.key))).toEqual([["note:m-body"]]);

    // When the item is not already listed by name (e.g. multi-word or closest search), keep it.
    const keptWithoutName = palette.noteGroup(
      [
        {
          mindId: "m-title-only",
          blockId: "b-1",
          heading: "",
          excerpt: "Harbour Concession — Credit Memo",
          highlights: [{ start: 0, end: 7 }],
        },
      ],
      minds,
      (key) => translate("en", key),
      new Set(),
    );
    expect(keptWithoutName.map((g) => g.items.map((i) => i.key))).toEqual([["note:m-title-only"]]);

    const docs: Palette.NamedDocument[] = [
      {
        id: "d-title-only",
        name: "Harbour Operations Audit 2026.pdf",
        title: "Harbour Operations Audit 2026",
        kind: "pdf",
        meetingMindId: null,
      },
      {
        id: "d-body",
        name: "Harbour Operations Audit 2026.pdf",
        title: "Harbour Operations Audit 2026",
        kind: "pdf",
        meetingMindId: null,
      },
      {
        id: "d-one-line",
        name: "Lease 01.md",
        title: "The notice period of unit 1 is ninety days.",
        kind: "markdown",
        meetingMindId: null,
      },
    ];
    const docGroups = palette.documentTextGroup(
      [
        {
          passageId: "p-title",
          documentId: "d-title-only",
          excerpt: "Harbour Operations Audit 2026",
          highlights: [{ start: 0, end: 7 }],
          pageFrom: 1,
          pageTo: 1,
          atMs: null,
        },
        {
          passageId: "p-body",
          documentId: "d-body",
          excerpt: "Prepared for the Harbour Authority finance committee.",
          highlights: [{ start: 17, end: 24 }],
          pageFrom: 2,
          pageTo: 2,
          atMs: null,
        },
        {
          passageId: "p-one-line",
          documentId: "d-one-line",
          excerpt: "The notice period of unit 1 is ninety days.",
          highlights: [{ start: 4, end: 17 }],
          pageFrom: null,
          pageTo: null,
          atMs: null,
        },
      ],
      docs,
      (key, params) => translate("en", key, params),
      undefined,
      new Set(["d-title-only", "d-body", "d-one-line"]),
    );
    expect(docGroups.map((g) => g.items.map((i) => i.key))).toEqual([
      ["passage:p-body", "passage:p-one-line"],
    ]);
  });
});
