import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  type Core,
  DATABASE_FILE,
  type Document,
  InvalidInputError,
  NotFoundError,
} from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { excerptFromPassages } from "../../src/core/tags/classify";
import {
  createTempDataFolder,
  enableBackgroundTaggingForTests,
  nextEvent,
  queryDatabase,
  startCore,
  tickingClock,
} from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  documentAt,
  linkAndProcess,
  writeSourceFile,
} from "../helpers/documents";
import { tagNamed } from "../helpers/tags";

enableBackgroundTaggingForTests();

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const PRESETS_EN = [
  "Book",
  "Contract",
  "Invoice",
  "Letter",
  "Meeting notes",
  "Paper",
  "Pitch deck",
  "Report",
  "Slides",
  "Statement",
];
const PRESETS_ZH = [
  "书籍",
  "合同",
  "幻灯片",
  "发票",
  "报告",
  "论文",
  "融资路演",
  "对账单",
  "会议记录",
  "信函",
];

const PAPER_TEXT = `Attention Is All You Need

Abstract. The dominant sequence transduction models are based on complex recurrent or
convolutional neural networks. We propose a new simple network architecture, the Transformer,
based solely on attention mechanisms.`;

const AT = "2026-09-01T09:00:00.000Z";

const names = (items: readonly { name: string }[]) => items.map((item) => item.name);

/** A link tagging applied by itself, as it did before Tags waited in the Review (#2339). */
function automaticLink(dataDir: string, documentId: string, tagId: string): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.run(
      `INSERT INTO document_tags (id, document_id, tag_id, source, confidence, needs_review, created_at, updated_at)
       VALUES (?, ?, ?, 'automatic', NULL, 0, ?, ?)`,
      [randomUUID(), documentId, tagId, AT, AT],
    );
  } finally {
    db.close();
  }
}

const ids = (items: readonly { id: string }[]) => items.map((item) => item.id);

/** Adds one text Document and waits until it is processed (ready). */
async function addDocument(core: Core, name: string, text: string): Promise<Document> {
  const sources = await createTempDataFolder();
  const [document] = await addAndProcess(core, [await writeSourceFile(sources, name, text)]);
  if (!document) throw new Error("Nothing was added.");
  return document;
}

describe("Preset Tags", () => {
  test("the first run creates the preset Tags, each its kind's, in English on an English system", async () => {
    const core = startCore(await createTempDataFolder(), {
      now: () => new Date("2026-10-06T12:00:00Z"),
    });

    const tags = await core.listTags();

    expect(names(tags)).toEqual(PRESETS_EN);
    expect(tags.map((tag) => tag.kind)).toEqual([
      "book",
      "contract",
      "invoice",
      "letter",
      "meeting-notes",
      "paper",
      "pitch-deck",
      "report",
      "slides",
      "statement",
    ]);
    for (const tag of tags) {
      expect(tag).toEqual({
        id: expect.stringMatching(UUID_V4),
        name: tag.name,
        description: expect.stringMatching(/\w{4,}.*\./),
        preset: true,
        kind: tag.kind,
        madeByUser: false,
        colour: expect.any(String),
        createdAt: "2026-10-06T12:00:00.000Z",
        updatedAt: "2026-10-06T12:00:00.000Z",
      });
    }
    expect((await tagNamed(core, "Paper")).description).toMatch(/research or academic paper/);
  });

  test("on a Chinese system they are created in Chinese", async () => {
    const core = startCore(await createTempDataFolder(), {
      systemLanguages: () => ["zh-Hans-CN", "en-US"],
    });

    const tags = await core.listTags();

    expect(names(tags).sort()).toEqual([...PRESETS_ZH].sort());
    expect(tags.find((tag) => tag.name === "论文")?.description).toMatch(/学术论文/);
    expect(tags.every((tag) => tag.preset)).toBe(true);
  });

  test("they follow the interface's language, and aren't created again once deleted", async () => {
    const dataDir = await createTempDataFolder();
    const first = startCore(dataDir);
    await first.updateSettings({ user: { language: "zh-CN" } });
    expect(names(await first.listTags()).sort()).toEqual([...PRESETS_ZH].sort());
    for (const tag of await first.listTags()) await first.deleteTag(tag.id);
    first.close();

    const second = startCore(dataDir, { systemLanguages: () => ["zh-CN"] });

    expect(await second.listTags()).toEqual([]);
  });
});

describe("Managing Tags", () => {
  test("creating a Tag returns it with a random UUID and trimmed text, and pushes the list", async () => {
    const core = startCore(await createTempDataFolder(), {
      now: () => new Date("2026-10-06T12:00:00Z"),
    });
    const changed = nextEvent(core, "tags.changed");

    const tag = await core.createTag({
      name: "  Quarterly  ",
      description: "  Covers one quarter of a year. ",
    });

    expect(tag).toEqual({
      id: expect.stringMatching(UUID_V4),
      name: "Quarterly",
      description: "Covers one quarter of a year.",
      preset: false,
      kind: null,
      madeByUser: true,
      // Every colour is on a preset: the first in the palette of those on fewest.
      colour: "red",
      createdAt: "2026-10-06T12:00:00.000Z",
      updatedAt: "2026-10-06T12:00:00.000Z",
    });
    expect(await changed).toEqual(await core.listTags());
    expect(names(await core.listTags())).toEqual([
      "Book",
      "Contract",
      "Invoice",
      "Letter",
      "Meeting notes",
      "Paper",
      "Pitch deck",
      "Quarterly",
      "Report",
      "Slides",
      "Statement",
    ]);
    expect(await core.createTag({ name: "receipts" })).toMatchObject({ description: "" });
    // Name order ignores case.
    expect(names(await core.listTags()).indexOf("receipts")).toBe(8);
  });

  test("an edit makes a preset Tag the User's, and its Undo hides it at 0 again", async () => {
    const core = startCore(await createTempDataFolder());
    const slides = await tagNamed(core, "Slides");
    expect(slides.madeByUser).toBe(false);

    const edited = await core.updateTag(slides.id, { colour: "teal" });
    expect(edited.madeByUser).toBe(true);

    const undone = await core.updateTag(
      slides.id,
      { colour: slides.colour },
      {
        madeByUser: slides.madeByUser,
        expected: { name: edited.name, description: edited.description, colour: edited.colour },
      },
    );
    expect(undone.madeByUser).toBe(false);
    expect((await tagNamed(core, "Slides")).madeByUser).toBe(false);
  });

  test("an edit's Undo leaves a Tag changed since the edit the User's", async () => {
    const core = startCore(await createTempDataFolder(), { now: tickingClock() });
    const slides = await tagNamed(core, "Slides");

    const edited = await core.updateTag(slides.id, { description: "Decks, in order." });
    await core.updateTag(slides.id, { description: "Mine now." });

    const undone = await core.updateTag(
      slides.id,
      { description: slides.description },
      {
        madeByUser: slides.madeByUser,
        expected: { name: edited.name, description: edited.description, colour: edited.colour },
      },
    );

    expect(undone.madeByUser).toBe(true);
    expect(undone.description).toBe(slides.description);
    expect((await tagNamed(core, "Slides")).madeByUser).toBe(true);
  });

  test("two edits' Undos put a preset Tag's source back in turn", async () => {
    const core = startCore(await createTempDataFolder(), { now: tickingClock() });
    const slides = await tagNamed(core, "Slides");
    const colour = await core.updateTag(slides.id, { colour: "teal" });
    const description = await core.updateTag(slides.id, { description: "Decks, in order." });

    await core.updateTag(
      slides.id,
      { description: colour.description },
      {
        madeByUser: true,
        expected: {
          name: description.name,
          description: description.description,
          colour: description.colour,
        },
      },
    );
    expect((await tagNamed(core, "Slides")).madeByUser).toBe(true);

    await core.updateTag(
      slides.id,
      { colour: slides.colour },
      {
        madeByUser: slides.madeByUser,
        expected: { name: colour.name, description: colour.description, colour: colour.colour },
      },
    );
    expect((await tagNamed(core, "Slides")).madeByUser).toBe(false);
  });

  test("a Tag needs a name, and a name no other Tag has (ignoring case)", async () => {
    const core = startCore(await createTempDataFolder());

    await expect(core.createTag({ name: "   " })).rejects.toThrow(InvalidInputError);
    await expect(core.createTag({ name: "paper" })).rejects.toThrow(/already a Tag named “Paper”/);
    await expect(core.createTag({ name: 42 } as never)).rejects.toThrow(InvalidInputError);
    await expect(core.createTag({ name: "x".repeat(101) })).rejects.toThrow(InvalidInputError);
    await expect(core.createTag({ name: "Fine", description: 5 } as never)).rejects.toThrow(
      InvalidInputError,
    );
    await expect(core.createTag("Paper" as never)).rejects.toThrow(InvalidInputError);
    expect(names(await core.listTags())).toEqual(PRESETS_EN);
  });

  test("editing a Tag changes its name or description, keeps it a preset, and moves its updatedAt", async () => {
    const core = startCore(await createTempDataFolder(), { now: tickingClock() });
    const paper = await tagNamed(core, "Paper");
    const changed = nextEvent(core, "tags.changed");

    const edited = await core.updateTag(paper.id, { description: "  Peer-reviewed only. " });

    expect(edited).toEqual({
      ...paper,
      description: "Peer-reviewed only.",
      madeByUser: true,
      updatedAt: edited.updatedAt,
    });
    expect(edited.updatedAt > paper.updatedAt).toBe(true);
    expect((await changed).find((tag) => tag.id === paper.id)).toEqual(edited);
    expect(await core.updateTag(paper.id, { name: "Research paper" })).toMatchObject({
      name: "Research paper",
      description: "Peer-reviewed only.",
      preset: true,
      madeByUser: true,
    });
    // Its own name in other case is fine; another Tag's name isn't.
    expect(await core.updateTag(paper.id, { name: "RESEARCH PAPER" })).toMatchObject({
      name: "RESEARCH PAPER",
    });
    await expect(core.updateTag(paper.id, { name: "report" })).rejects.toThrow(InvalidInputError);
    await expect(core.updateTag(paper.id, { name: " " })).rejects.toThrow(InvalidInputError);
    await expect(core.updateTag(paper.id, { colour: "crimson" } as never)).rejects.toThrow(
      InvalidInputError,
    );
    await expect(core.updateTag(randomUUID(), { name: "Lost" })).rejects.toThrow(NotFoundError);
    expect((await tagNamed(core, "RESEARCH PAPER")).description).toBe("Peer-reviewed only.");
  });

  test("deleting a Tag is soft, takes it off every Document, and frees its name", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const document = await addDocument(core, "Attention.md", PAPER_TEXT);
    const paper = await tagNamed(core, "Paper");
    await core.addDocumentTag(document.id, paper.id);
    const tagsChanged = nextEvent(core, "tags.changed");
    const tagged = nextEvent(core, "documents.tagged");

    await core.deleteTag(paper.id);

    expect(ids(await tagsChanged)).not.toContain(paper.id);
    expect(await tagged).toEqual([expect.objectContaining({ id: document.id, tags: [] })]);
    expect(names(await core.listTags())).not.toContain("Paper");
    expect((await core.listDocuments())[0]?.tags).toEqual([]);
    expect(
      queryDatabase(dataDir, "SELECT deleted_at IS NOT NULL AS deleted FROM tags WHERE id = ?", [
        paper.id,
      ]),
    ).toEqual([{ deleted: 1 }]);
    expect(
      queryDatabase(
        dataDir,
        "SELECT deleted_at IS NOT NULL AS deleted FROM document_tags WHERE tag_id = ?",
        [paper.id],
      ),
    ).toEqual([{ deleted: 1 }]);
    await expect(core.deleteTag(paper.id)).rejects.toThrow(NotFoundError);
    await expect(core.updateTag(paper.id, { name: "Back" })).rejects.toThrow(NotFoundError);
    await expect(core.addDocumentTag(document.id, paper.id)).rejects.toThrow(NotFoundError);
    expect(await core.createTag({ name: "Paper" })).toMatchObject({ preset: false });
  });
});

describe("Tags the User sets", { timeout: 30_000 }, () => {
  test("the User adds and removes Tags on a Document, and each change is pushed", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const document = await addDocument(core, "Attention.md", PAPER_TEXT);
    const paper = await tagNamed(core, "Paper");
    const book = await tagNamed(core, "Book");

    const added = nextEvent(core, "documents.tagged");
    const withPaper = await core.addDocumentTag(document.id, paper.id);
    await core.addDocumentTag(document.id, book.id);

    const userTag = (tagId: string) => ({
      tagId,
      source: "user",
      confidence: null,
      needsReview: false,
    });
    expect(withPaper.tags).toEqual([userTag(paper.id)]);
    expect(await added).toEqual([withPaper]);
    // In Tag name order.
    expect((await core.listDocuments())[0]?.tags).toEqual([userTag(book.id), userTag(paper.id)]);
    // Adding it again changes nothing.
    expect((await core.addDocumentTag(document.id, paper.id)).tags).toHaveLength(2);

    const removed = nextEvent(core, "documents.tagged");
    const withoutPaper = await core.removeDocumentTag(document.id, paper.id);
    expect(withoutPaper.tags).toEqual([userTag(book.id)]);
    expect(await removed).toEqual([withoutPaper]);
    // The removal is kept, as a deleted link of the User's.
    expect(
      queryDatabase(
        dataDir,
        "SELECT source, deleted_at IS NOT NULL AS deleted FROM document_tags WHERE tag_id = ?",
        [paper.id],
      ),
    ).toEqual([{ source: "user", deleted: 1 }]);

    await expect(core.addDocumentTag(randomUUID(), paper.id)).rejects.toThrow(NotFoundError);
    await expect(core.addDocumentTag(document.id, randomUUID())).rejects.toThrow(NotFoundError);
    await expect(core.removeDocumentTag(document.id, "")).rejects.toThrow(InvalidInputError);
  });

  test("deleting a Document takes its Tags off with it", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const document = await addDocument(core, "Attention.md", PAPER_TEXT);
    await core.addDocumentTag(document.id, (await tagNamed(core, "Paper")).id);

    await core.deleteDocument(document.id);

    expect(
      queryDatabase(dataDir, "SELECT deleted_at IS NOT NULL AS deleted FROM document_tags"),
    ).toEqual([{ deleted: 1 }]);
    await expect(
      core.addDocumentTag(document.id, (await tagNamed(core, "Book")).id),
    ).rejects.toThrow(NotFoundError);
  });
});

describe("Automatic tagging", { timeout: 30_000 }, () => {
  test("an excerpt joins overlapping Passages without repeating them", () => {
    expect(
      excerptFromPassages([
        "Alpha beta gamma delta epsilon zeta",
        "gamma delta epsilon zeta eta theta",
        "Iota kappa",
      ]),
    ).toBe("Alpha beta gamma delta epsilon zeta eta theta\n\nIota kappa");
    // Cut at about the token budget: one token per CJK character.
    expect(excerptFromPassages(["一二三四五", "六七八"], 6)).toBe("一二三四五 …");
  });
});

describe("Tagging many Documents at once", { timeout: 30_000 }, () => {
  test("the User adds a Tag to several Documents, or takes it off, in one change pushed once", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const a = await addDocument(core, "A.txt", "Notes about A, kept for later.");
    const b = await addDocument(core, "B.txt", "Notes about B, kept for later.");
    const c = await addDocument(core, "C.txt", "Notes about C, kept for later.");
    const paper = await tagNamed(core, "Paper");
    await core.addDocumentTag(b.id, paper.id);

    const pushed: Document[][] = [];
    const stop = core.on("documents.tagged", (documents) => pushed.push(documents));
    const added = await core.addTagToDocuments([a.id, b.id, c.id], paper.id);
    // Each Document comes back; only those that changed are pushed, in one event.
    expect(ids(added)).toEqual([a.id, b.id, c.id]);
    expect(added.every((document) => document.tags.some((link) => link.tagId === paper.id))).toBe(
      true,
    );
    expect(pushed.map(ids)).toEqual([[a.id, c.id]]);
    expect(
      (await core.listDocuments()).map((document) => document.tags.map((link) => link.source)),
    ).toEqual([["user"], ["user"], ["user"]]);

    pushed.length = 0;
    const removed = await core.removeTagFromDocuments([a.id, b.id], paper.id);
    expect(removed.map((document) => document.tags)).toEqual([[], []]);
    expect(pushed.map(ids)).toEqual([[a.id, b.id]]);
    // The removals are the User's: kept as deleted links, so automatic tagging leaves them off.
    const links = queryDatabase(
      dataDir,
      "SELECT document_id AS id, source, deleted_at IS NOT NULL AS deleted FROM document_tags WHERE tag_id = ?",
      [paper.id],
    );
    expect(links).toHaveLength(3);
    expect(links).toEqual(
      expect.arrayContaining([
        { id: a.id, source: "user", deleted: 1 },
        { id: b.id, source: "user", deleted: 1 },
        { id: c.id, source: "user", deleted: 0 },
      ]),
    );
    stop();

    // Nothing changes when one id is wrong.
    await expect(core.addTagToDocuments([a.id, randomUUID()], paper.id)).rejects.toThrow(
      NotFoundError,
    );
    await expect(core.addTagToDocuments([a.id], randomUUID())).rejects.toThrow(NotFoundError);
    await expect(core.addTagToDocuments("nope" as unknown as string[], paper.id)).rejects.toThrow(
      InvalidInputError,
    );
    expect(ids(await core.listDocuments({ tagId: paper.id }))).toEqual([c.id]);
  });

  test("adding a Tag applied automatically before makes it the User's", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const document = await addDocument(core, "Attention.md", PAPER_TEXT);
    const paper = await tagNamed(core, "Paper");
    automaticLink(dataDir, document.id, paper.id);
    expect((await core.listDocuments())[0]?.tags[0]?.source).toBe("automatic");
    const [confirmed] = await core.addTagToDocuments([document.id], paper.id);
    expect(confirmed?.tags).toEqual([
      { tagId: paper.id, source: "user", confidence: null, needsReview: false },
    ]);
  });
});

describe("Merging Tags", { timeout: 30_000 }, () => {
  test("merging into a preset Tag makes it the User's", async () => {
    const core = startCore(await createTempDataFolder());
    const book = await tagNamed(core, "Book");
    expect(book.madeByUser).toBe(false);
    const drafts = await core.createTag({ name: "Drafts" });

    const merged = await core.mergeTags(drafts.id, book.id);

    expect(merged.tag).toMatchObject({ id: book.id, madeByUser: true });
    expect(merged.keptMadeByUserBefore).toBe(false);
    expect((await tagNamed(core, "Book")).madeByUser).toBe(true);

    // The Undo of the merge puts back whether the Book was the User's.
    await core.restore([merged.merged], {
      tagSources: [
        {
          tagId: book.id,
          madeByUser: merged.keptMadeByUserBefore,
          expected: {
            name: merged.tag.name,
            description: merged.tag.description,
            colour: merged.tag.colour,
          },
        },
      ],
    });
    expect((await tagNamed(core, "Book")).madeByUser).toBe(false);
  });

  test("a merge's Undo leaves a Tag changed since the merge the User's", async () => {
    const core = startCore(await createTempDataFolder(), { now: tickingClock() });
    const book = await tagNamed(core, "Book");
    const drafts = await core.createTag({ name: "Drafts" });
    const merged = await core.mergeTags(drafts.id, book.id);
    await core.updateTag(book.id, { description: "Mine now." });

    await core.restore([merged.merged], {
      tagSources: [
        {
          tagId: book.id,
          madeByUser: merged.keptMadeByUserBefore,
          expected: {
            name: merged.tag.name,
            description: merged.tag.description,
            colour: merged.tag.colour,
          },
        },
      ],
    });

    const after = await tagNamed(core, "Book");
    expect(after.description).toBe("Mine now.");
    expect(after.madeByUser).toBe(true);
  });

  test("two merges' Undos put the kept Tag's source back in turn", async () => {
    const core = startCore(await createTempDataFolder(), { now: tickingClock() });
    const book = await tagNamed(core, "Book");
    const aa = await core.createTag({ name: "Aa" });
    const bb = await core.createTag({ name: "Bb" });
    const first = await core.mergeTags(aa.id, book.id);
    const second = await core.mergeTags(bb.id, book.id);

    await core.restore([second.merged], {
      tagSources: [
        {
          tagId: book.id,
          madeByUser: second.keptMadeByUserBefore,
          expected: {
            name: second.tag.name,
            description: second.tag.description,
            colour: second.tag.colour,
          },
        },
      ],
    });
    expect((await tagNamed(core, "Book")).madeByUser).toBe(true);

    await core.restore([first.merged], {
      tagSources: [
        {
          tagId: book.id,
          madeByUser: first.keptMadeByUserBefore,
          expected: {
            name: first.tag.name,
            description: first.tag.description,
            colour: first.tag.colour,
          },
        },
      ],
    });
    expect((await tagNamed(core, "Book")).madeByUser).toBe(false);
  });

  test("merging into a Tag the User made leaves it the User's, and its Undo says so", async () => {
    const core = startCore(await createTempDataFolder());
    const findings = await core.createTag({ name: "Findings" });
    const drafts = await core.createTag({ name: "Drafts" });

    const merged = await core.mergeTags(drafts.id, findings.id);

    expect(merged.keptMadeByUserBefore).toBe(true);
    await core.restore([merged.merged], {
      tagSources: [
        {
          tagId: findings.id,
          madeByUser: merged.keptMadeByUserBefore,
          expected: {
            name: merged.tag.name,
            description: merged.tag.description,
            colour: merged.tag.colour,
          },
        },
      ],
    });
    expect((await tagNamed(core, "Findings")).madeByUser).toBe(true);
  });
});

describe("Filtering by Tag", { timeout: 30_000 }, () => {
  test("listDocuments filters by Tag, and by Tag and Folder together", async () => {
    const core = startCore(await createTempDataFolder());
    // A and B in a Linked folder, Projects/A.txt and Projects/Nested/B.txt; C added on its own.
    const library = await createSourceFolder();
    await writeSourceFile(library, "Projects/A.txt", "Notes about A, kept for later.");
    await writeSourceFile(library, "Projects/Nested/B.txt", "Notes about B, kept for later.");
    const linked = await linkAndProcess(core, library);
    const a = documentAt(linked, join(library, "Projects/A.txt"));
    const b = documentAt(linked, join(library, "Projects/Nested/B.txt"));
    const c = await addDocument(core, "C.txt", "Notes about C, kept for later.");
    const folders = await core.listFolders();
    const projects = folders.find((folder) => folder.relativePath === "Projects");
    if (!projects) throw new Error("No Projects Folder.");
    const paper = await tagNamed(core, "Paper");
    const book = await tagNamed(core, "Book");
    for (const document of [a, b, c]) await core.addDocumentTag(document.id, paper.id);
    await core.addDocumentTag(b.id, book.id);
    const sorted = (documents: Document[]) => ids(documents).sort();

    expect(sorted(await core.listDocuments({ tagId: paper.id }))).toEqual(
      [a.id, b.id, c.id].sort(),
    );
    expect(ids(await core.listDocuments({ tagId: book.id }))).toEqual([b.id]);
    expect(ids(await core.listDocuments({ folderId: projects.id, tagId: paper.id }))).toEqual([
      a.id,
    ]);
    expect(
      sorted(
        await core.listDocuments({
          folderId: projects.id,
          includeSubfolders: true,
          tagId: paper.id,
        }),
      ),
    ).toEqual([a.id, b.id].sort());
    expect(await core.listDocuments({ folderId: projects.id, tagId: book.id })).toEqual([]);

    // Removing a Tag takes the Document out of the filter.
    await core.removeDocumentTag(c.id, paper.id);
    expect(sorted(await core.listDocuments({ tagId: paper.id }))).toEqual([a.id, b.id].sort());

    await expect(core.listDocuments({ tagId: "" })).rejects.toThrow(InvalidInputError);
    await expect(core.listDocuments({ tagId: randomUUID() })).rejects.toThrow(NotFoundError);
  });
});
