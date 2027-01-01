import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { type Core, type Document, InvalidInputError, NotFoundError } from "../../src/core";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  documentAt,
  linkAndProcess,
  writeSourceFile,
} from "../helpers/documents";
import { seedDocumentTag, seedTag } from "../helpers/tags";

const PAPER_TEXT = `Attention Is All You Need

Abstract. The dominant sequence transduction models are based on complex recurrent or
convolutional neural networks. We propose a new simple network architecture, the Transformer,
based solely on attention mechanisms.`;

const ids = (items: readonly { id: string }[]) => items.map((item) => item.id);

/** Adds one text Document and waits until it is processed (ready). */
async function addDocument(core: Core, name: string, text: string): Promise<Document> {
  const sources = await createTempDataFolder();
  const [document] = await addAndProcess(core, [await writeSourceFile(sources, name, text)]);
  if (!document) throw new Error("Nothing was added.");
  return document;
}

describe("Stored Tags on Documents", { timeout: 30_000 }, () => {
  test("deleting a Document takes its stored Tags off with it", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const document = await addDocument(core, "Attention.md", PAPER_TEXT);
    const paper = seedTag(dataDir, { name: "Paper", colour: "purple" });
    seedDocumentTag(dataDir, document.id, paper.id);

    await core.deleteDocument(document.id);

    expect(
      queryDatabase(dataDir, "SELECT deleted_at IS NOT NULL AS deleted FROM document_tags"),
    ).toEqual([{ deleted: 1 }]);
  });

  test("listDocuments filters by stored Tag, and by Tag and Folder together", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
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
    const paper = seedTag(dataDir, { name: "Paper", colour: "purple" });
    const book = seedTag(dataDir, { name: "Book", colour: "orange" });
    for (const document of [a, b, c]) seedDocumentTag(dataDir, document.id, paper.id);
    seedDocumentTag(dataDir, b.id, book.id);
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

    await expect(core.listDocuments({ tagId: "" })).rejects.toThrow(InvalidInputError);
    await expect(core.listDocuments({ tagId: randomUUID() })).rejects.toThrow(NotFoundError);
  });

  // protects=a Tag shown by its kind's name comes back from Recently deleted with its Documents; fails_when=its empty stored name is taken for a Tag that is gone
  test("a kind Tag is restored with its links", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    const document = await addDocument(core, "Attention.md", PAPER_TEXT);
    const book = seedTag(dataDir, {
      name: "",
      kind: "book",
      madeByUser: false,
      deletedAt: new Date().toISOString(),
    });
    const link = { source: "user", confidence: null, needsReview: false } as const;

    await core.restore([
      { kind: "tag", id: book.id, links: [{ documentId: document.id, tagId: book.id, link }] },
    ]);

    expect((await core.listTags()).map((tag) => tag.name)).toEqual(["Book"]);
    expect(ids(await core.listDocuments({ tagId: book.id }))).toEqual([document.id]);
  });

  test("stored kind Tags show their kind's name in the interface language and keep a User's rename", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { now: () => new Date("2026-10-06T10:00:00.000Z") });
    seedTag(dataDir, { name: "", kind: "meeting-notes", madeByUser: false, colour: "gray" });
    seedTag(dataDir, { name: "", kind: "pitch-deck", madeByUser: false, colour: "teal" });
    seedTag(dataDir, { name: "", kind: "book", madeByUser: false, colour: "orange" });
    seedTag(dataDir, { name: "Agreements", kind: "contract", madeByUser: true, colour: "red" });
    seedTag(dataDir, { name: "Harbour", colour: "blue" });
    seedTag(dataDir, {
      name: "",
      kind: "invoice",
      madeByUser: false,
      colour: "green",
      deletedAt: "2026-10-06T09:30:00.000Z",
    });

    expect((await core.listTags()).map((tag) => tag.name)).toEqual([
      "Agreements",
      "Book",
      "Harbour",
      "Meeting notes",
      "Pitch deck",
    ]);
    expect((await core.listDeleted()).map((item) => item.name)).toEqual(["Invoice"]);

    await core.updateSettings({ user: { language: "zh-CN" } });

    expect((await core.listTags()).map((tag) => tag.name)).toEqual([
      "Agreements",
      "Harbour",
      "书籍",
      "会议记录",
      "融资路演",
    ]);
    expect((await core.listDeleted()).map((item) => item.name)).toEqual(["发票"]);

    await core.updateSettings({ user: { language: "en" } });

    expect((await core.listTags()).map((tag) => tag.name)).toEqual([
      "Agreements",
      "Book",
      "Harbour",
      "Meeting notes",
      "Pitch deck",
    ]);
  });
});
