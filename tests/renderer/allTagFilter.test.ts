/**
 * All's Tag filter (#1250): the Tags window's count shows that Tag's Documents through All's own
 * filter, which offers the Tags in use, takes any of those chosen and combines with Folders and
 * formats as they combine with each other.
 */
import { beforeEach, describe, expect, test } from "vitest";
import type { Document, DocumentTag, Mind } from "../../src/core/api";
import { type AllQuery, allItemsOf, filterTags, shownItems } from "../../src/renderer/src/allItems";
import { showAllOf, showTagged, useAllView } from "../../src/renderer/src/allView";
import { documentOf } from "../helpers/storeDocuments";

const tagged = (...tagIds: string[]): DocumentTag[] =>
  tagIds.map((tagId) => ({ tagId, source: "user", confidence: null, needsReview: false }));

const doc = (id: string, kind: Document["kind"], tags: DocumentTag[]) =>
  documentOf(id, { name: id, kind, tags });

const note: Mind = {
  id: "note",
  title: "Harbour Note",
  autoTitle: "",
  kind: "mind",
  createdAt: "2026-11-01T09:00:00.000Z",
  updatedAt: "2026-11-02T09:00:00.000Z",
  folderId: "harbour",
};

const items = allItemsOf({
  documents: [
    doc("tides.pdf", "pdf", tagged("harbour", "tides")),
    doc("report.docx", "docx", tagged("harbour")),
    doc("ferries.pdf", "pdf", []),
  ],
  minds: [note],
  canvases: [],
  aiOutputs: [],
  meetings: [],
  writers: new Map(),
  documentFolders: new Map([
    ["tides.pdf", "harbour"],
    ["ferries.pdf", "harbour"],
  ]),
});

const none: AllQuery = {
  filter: "all",
  folderIds: new Set(),
  kinds: new Set(),
  tagIds: new Set(),
  search: "",
};
const names = (query: Partial<AllQuery>) =>
  shownItems(items, { ...none, ...query })
    .map((item) => item.name)
    .sort();

describe("All's Tag filter (#1250)", () => {
  test("a Tag shows the Documents with it; a Note, which carries none, is not shown", () => {
    expect(names({ tagIds: new Set(["harbour"]) })).toEqual(["report.docx", "tides.pdf"]);
    expect(names({ tagIds: new Set(["tides"]) })).toEqual(["tides.pdf"]);
  });

  test("several Tags: any of them, as several Folders or formats are", () => {
    expect(names({ tagIds: new Set(["tides", "harbour"]) })).toEqual(["report.docx", "tides.pdf"]);
    expect(names({ kinds: new Set(["pdf", "docx"]) })).toEqual([
      "ferries.pdf",
      "report.docx",
      "tides.pdf",
    ]);
  });

  test("a Tag with a Folder or a format: what has both, as a Folder with a format", () => {
    expect(names({ folderIds: new Set(["harbour"]), kinds: new Set(["pdf"]) })).toEqual([
      "ferries.pdf",
      "tides.pdf",
    ]);
    expect(names({ tagIds: new Set(["harbour"]), folderIds: new Set(["harbour"]) })).toEqual([
      "tides.pdf",
    ]);
    expect(names({ tagIds: new Set(["harbour"]), kinds: new Set(["docx"]) })).toEqual([
      "report.docx",
    ]);
    expect(names({ tagIds: new Set(["harbour"]), kinds: new Set(["note"]) })).toEqual([]);
  });

  test("the filter offers the Tags items carry, in their order, and a chosen one no item carries", () => {
    const tags = [
      { id: "harbour", name: "Harbour" },
      { id: "spare", name: "Spare" },
      { id: "tides", name: "Tides" },
    ];
    expect(filterTags(tags, items, new Set()).map((tag) => tag.id)).toEqual(["harbour", "tides"]);
    expect(filterTags(tags, items, new Set(["spare"])).map((tag) => tag.id)).toEqual([
      "harbour",
      "spare",
      "tides",
    ]);
    expect(filterTags(tags, [], new Set())).toEqual([]);
  });
});

describe("the page's filter, from the Tags window's count (#1250)", () => {
  beforeEach(() => {
    useAllView.setState({
      filter: "meetings",
      search: "Ferry",
      folderIds: new Set(["harbour"]),
      kinds: new Set(["pdf"]),
      tagIds: new Set(["tides"]),
    });
  });

  test("the count pressed replaces every other filter, so the number pressed is the number shown", () => {
    showTagged("harbour");
    const view = useAllView.getState();
    expect(view.filter).toBe("all");
    expect(view.search).toBe("");
    expect([...view.folderIds]).toEqual([]);
    expect([...view.kinds]).toEqual([]);
    expect([...view.tagIds]).toEqual(["harbour"]);
  });

  test("Clear filters and a Folder's Open take the Tag away with the rest", () => {
    useAllView.getState().clearFilters();
    expect(useAllView.getState().tagIds.size).toBe(0);
    useAllView.setState({ tagIds: new Set(["tides"]) });
    showAllOf("harbour");
    expect(useAllView.getState().tagIds.size).toBe(0);
  });

  test("a Tag chosen in the menu goes in and out of the filter", () => {
    useAllView.getState().clearFilters();
    useAllView.getState().toggleTag("harbour");
    useAllView.getState().toggleTag("tides");
    expect([...useAllView.getState().tagIds]).toEqual(["harbour", "tides"]);
    useAllView.getState().toggleTag("harbour");
    expect([...useAllView.getState().tagIds]).toEqual(["tides"]);
  });
});
