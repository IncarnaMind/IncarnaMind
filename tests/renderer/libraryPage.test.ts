import { describe, expect, test } from "vitest";
import type { Document, LibraryGroup } from "../../src/core/api";
import {
  folderCounts,
  foundLine,
  NOT_IN_A_FOLDER,
  problemOf,
  problemText,
  sectionsOf,
} from "../../src/renderer/src/libraryPage";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";

const en = (key: MessageKey, params?: MessageParams) => translate("en", key, params);
const zh = (key: MessageKey, params?: MessageParams) => translate("zh-CN", key, params);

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

describe("sections", () => {
  const board = folder("board", "Board");
  const finance = folder("finance", "Finance");
  const a = doc();
  const b = doc();
  const c = doc();
  const where = new Map<string, string | null>([
    [a.id, "finance"],
    [b.id, null],
    [c.id, "gone"],
  ]);
  const folderOf = (id: string) => where.get(id) ?? null;

  test("one per Folder in the order given, then Not in a Folder, each with its Documents in order", () => {
    const sections = sectionsOf([board, finance], [a, b, c], folderOf, false);
    expect(sections.map((section) => section.key)).toEqual(["board", "finance", NOT_IN_A_FOLDER]);
    expect(sections[1]?.documents).toEqual([a]);
    // A Document in a Folder that isn't there any more is in none.
    expect(sections[2]?.documents).toEqual([b, c]);
  });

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

  test("an empty Folder still shows; Not in a Folder only while it holds something", () => {
    expect(sectionsOf([board, finance], [a], folderOf, false).map((s) => s.key)).toEqual([
      "board",
      "finance",
    ]);
  });

  test("while narrowed, sections with no match are left out", () => {
    expect(sectionsOf([board, finance], [a], folderOf, true).map((s) => s.key)).toEqual([
      "finance",
    ]);
    expect(sectionsOf([board, finance], [], folderOf, true)).toEqual([]);
  });
});

describe("search", () => {
  test("the line found starts a little before its first word found, at a word, so a narrow row shows it", () => {
    const mark = (line: { text: string; ranges: { start: number; end: number }[] }) =>
      line.ranges.map((range) => line.text.slice(range.start, range.end));
    const english =
      "…of the Rotterdam lease, the tenant and the landlord agreed the ledger figures.";
    const at = english.indexOf("ledger");
    const line = foundLine({ excerpt: english, highlights: [{ start: at, end: at + 6 }] });
    expect(line.text).toBe("…agreed the ledger figures.");
    expect(mark(line)).toEqual(["ledger"]);
    const chinese = "客户访谈记录 客户访谈记录：本季度的数据已核对，详见附表。";
    const near = chinese.indexOf("核对");
    expect(
      foundLine({ excerpt: chinese, highlights: [{ start: near, end: near + 2 }] }, 6).text,
    ).toBe("…季度的数据已核对，详见附表。");
    // Near the start already: as it is.
    expect(foundLine({ excerpt: "The ledger", highlights: [{ start: 4, end: 10 }] }).text).toBe(
      "The ledger",
    );
  });
});

describe("the problem line", () => {
  test("none while every Document can be used, or is still being read", () => {
    expect(problemOf([doc(), doc({ status: "embedding" })])).toBeNull();
  });

  test("one kind is named, in the singular and the plural, in English and Chinese", () => {
    const one = problemOf([doc(), doc({ status: "no-text" })]);
    expect(one).toEqual({ kind: "no-text", count: 1, statuses: ["no-text"] });
    if (!one) throw new Error("No problem found.");
    expect(problemText(one, en)).toBe("1 Document has no text");
    expect(problemText(one, zh)).toBe("1 个文档没有文字");
    const two = problemOf([doc({ fileStatus: "missing" }), doc({ fileStatus: "missing" })]);
    if (!two) throw new Error("No problem found.");
    expect(problemText(two, en)).toBe("2 Documents’ files are missing");
    expect(problemText(two, zh)).toBe("2 个文档的文件缺失");
  });

  test("several kinds are counted together, and Show filters to all of them", () => {
    const mixed = problemOf([
      doc({ status: "failed" }),
      doc({ status: "no-text" }),
      doc({ fileStatus: "unavailable" }),
    ]);
    expect(mixed).toEqual({
      kind: "mixed",
      count: 3,
      statuses: ["no-text", "failed", "unavailable"],
    });
    if (!mixed) throw new Error("No problem found.");
    expect(problemText(mixed, en)).toBe("3 Documents need attention");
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
  const where = new Map<string, string | null>([
    ["inside", "chapter"],
    ["deep", "july"],
    ["outside", null],
  ]);
  const folderOf = (id: string) => where.get(id) ?? null;

  test("a section is a top-level Folder, and a Document in a sub-Folder is not Not in a Folder", () => {
    const sections = sectionsOf(folders, [inside, deep, outside], folderOf, false);
    expect(sections.map((section) => section.key)).toEqual(["thesis", NOT_IN_A_FOLDER]);
    expect(sections[0]?.documents).toEqual([]);
    expect(sections[1]?.documents).toEqual([outside]);
  });

  test("while narrowed, a section shows when a sub-Folder holds the match", () => {
    const sections = sectionsOf(folders, [deep], folderOf, true);
    expect(sections.map((section) => section.key)).toEqual(["thesis"]);
  });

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
