import { describe, expect, test } from "vitest";
import type { LibraryGroup, SearchScope, Tag } from "../../src/core/api";
import { type ScopeLibrary, scopeChoices } from "../../src/renderer/src/scope";

const group = (id: string, name: string): LibraryGroup => ({
  id,
  name,
  description: "",
  parentId: null,
  countsOwnFiles: false,
  boundFolderId: null,
  keepInside: false,
  createdAt: "",
  updatedAt: "",
});
const tag = (id: string, name: string): Tag => ({
  id,
  name,
  description: "",
  preset: false,
  kind: null,
  madeByUser: true,
  colour: "gray",
  createdAt: "",
  updatedAt: "",
});

const library: ScopeLibrary = {
  folders: [],
  groups: [
    group("g-finance", "Finance"),
    group("g-refinance", "Refinance"),
    group("g-caiwu", "财务"),
    group("g-rename", "重命名"),
  ],
  tags: [tag("t-report", "报告")],
  documents: [],
};
const noScope: SearchScope = { folderIds: [], tagIds: [], documentIds: [] };
const names = (query: string) => scopeChoices(library, noScope, query).map((choice) => choice.name);

describe('the "@" picker\'s choices', () => {
  test("a Chinese Folder is found by its pinyin, its initials and another of a character's readings", () => {
    expect(names("caiwu")).toEqual(["财务"]);
    expect(names("cw")).toEqual(["财务"]);
    expect(names("chongming")).toEqual(["重命名"]);
    expect(names("cmm")).toEqual(["重命名"]);
    expect(names("zhongming")).toEqual(["重命名"]);
  });

  test("a name that starts with the word comes before one that only holds it", () => {
    expect(names("fin")).toEqual(["Finance", "Refinance"]);
    expect(names("")).toEqual(["Finance", "Refinance", "财务", "重命名"]);
  });

  test("a Tag isn't offered, by its name or with nothing typed", () => {
    expect(names("baogao")).toEqual([]);
    expect(names("报告")).toEqual([]);
  });

  test("a typo doesn't offer one: typing over a name still adds the name itself", () => {
    expect(names("finanse")).toEqual([]);
  });

  test("a Folder inside a wall is marked with the nearest wall, as the core reads it", () => {
    const walls: ScopeLibrary = {
      folders: [],
      groups: [
        { ...group("g-a", "Client A"), keepInside: true },
        { ...group("g-b", "Client B"), parentId: "g-a", keepInside: true },
        { ...group("g-drafts", "Drafts"), parentId: "g-b" },
      ],
      tags: [],
      documents: [],
      assignments: [],
    };
    const choices = scopeChoices(walls, noScope, "");
    expect(choices.find((choice) => choice.id === "g-drafts")?.walled).toBe("g-b");
    expect(choices.find((choice) => choice.id === "g-b")?.walled).toBe("g-b");
    expect(choices.find((choice) => choice.id === "g-a")?.walled).toBe("g-a");
  });
});
