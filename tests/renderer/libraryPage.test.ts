import { describe, expect, test } from "vitest";
import type { Document, LibraryGroup } from "../../src/core/api";
import { folderCounts } from "../../src/renderer/src/libraryPage";

let next = 0;
/** A ready Document whose file is where it was, unless said otherwise. */
const doc = (changes: Partial<Document> = {}): Document =>
  ({
    id: `doc-${++next}`,
    name: `Document ${next}`,
    title: null,
    kind: "pdf",
    status: "ready",
    fileStatus: "available",
    tags: [],
    createdAt: "2026-10-09T10:00:00.000Z",
    ...changes,
  }) as Document;

const folder = (id: string, name = id): LibraryGroup => ({
  id,
  name,
  description: "",
  parentId: null,
  countsOwnFiles: false,
  boundFolderId: null,
  keepInside: false,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
});

describe("a Folder's count", () => {
  const board = folder("board", "Board");
  const finance = folder("finance", "Finance");
  const a = doc();
  const b = doc();
  const c = doc();

  test("a Folder's count is the Documents the page lists in it, not those filed there and since deleted", () => {
    const assignments = [
      { documentId: a.id, groupId: "finance" },
      { documentId: b.id, groupId: "finance" },
      { documentId: "deleted", groupId: "finance" },
    ];
    expect(folderCounts([board, finance], [a, b, c], assignments)).toEqual(
      new Map([
        ["board", 0],
        ["finance", 2],
      ]),
    );
  });
});

describe("Folders inside Folders (#246)", () => {
  const thesis = folder("thesis", "Thesis");
  const chapter = { ...folder("chapter", "Chapter 2"), parentId: "thesis" };
  const july = { ...folder("july", "July"), parentId: "chapter" };
  const folders = [chapter, july, thesis];
  const inside = doc({ id: "inside" });
  const deep = doc({ id: "deep" });
  const outside = doc({ id: "outside" });

  test("a Folder's count is its own Documents and those in the Folders inside it", () => {
    const assignments = [
      { documentId: "inside", groupId: "chapter" },
      { documentId: "deep", groupId: "july" },
      { documentId: "outside", groupId: null },
    ];
    expect(folderCounts(folders, [inside, deep, outside], assignments)).toEqual(
      new Map([
        ["chapter", 2],
        ["july", 1],
        ["thesis", 2],
      ]),
    );
  });
});
