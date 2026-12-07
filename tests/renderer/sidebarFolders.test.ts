import { describe, expect, test } from "vitest";
import type { LibraryGroup } from "../../src/core/api";
import { sidebarFolders } from "../../src/renderer/src/sidebarFolders";
import { translate } from "../../src/shared/i18n";

const groupOf = (id: string, over: Partial<LibraryGroup> = {}): LibraryGroup => ({
  id,
  name: id,
  description: "",
  parentId: null,
  countsOwnFiles: false,
  keepInside: false,
  boundFolderId: null,
  createdAt: "2026-11-01T09:00:00.000Z",
  updatedAt: "2026-11-01T09:00:00.000Z",
  ...over,
});

const none = {
  groups: [],
  unbound: [],
  linkedFolders: [],
  minds: [],
  documents: [],
  assignments: [],
  opened: new Map<string, string>(),
};

const names = (rows: { name: string }[]) => rows.map((row) => row.name);

describe("the sidebar's Folders (#4169)", () => {
  test("lists only the top level, the Folder used last first, a Note opened inside a Folder inside counting for its top Folder", () => {
    const rows = sidebarFolders({
      ...none,
      groups: [
        groupOf("Clients", { updatedAt: "2026-11-03T09:00:00.000Z" }),
        groupOf("Research"),
        groupOf("Papers", { parentId: "Research" }),
      ],
      minds: [{ id: "m1", folderId: "Papers", updatedAt: "2026-11-01T09:00:00.000Z" }],
      opened: new Map([["mind:m1", "2026-11-05T09:00:00.000Z"]]),
    });
    expect(names(rows)).toEqual(["Research", "Clients"]);
  });

  test("a Document opened from a Folder counts for it, and a Linked folder filed as none is listed by its own name, marked with its place", () => {
    const rows = sidebarFolders({
      ...none,
      groups: [groupOf("Clients", { updatedAt: "2026-11-03T09:00:00.000Z" }), groupOf("Archive")],
      unbound: [
        {
          linked: { id: "l1", createdAt: "2026-11-02T09:00:00.000Z", path: "/Users/u/Carriers" },
          name: "Carriers",
        },
      ],
      documents: [
        { id: "d1", linkedFolderId: null },
        { id: "d2", linkedFolderId: "l1" },
      ],
      assignments: [{ documentId: "d1", groupId: "Archive" }],
      opened: new Map([
        ["document:d1", "2026-11-04T09:00:00.000Z"],
        ["document:d2", "2026-11-06T09:00:00.000Z"],
      ]),
    });
    expect(rows).toEqual([
      { kind: "linkedFolder", id: "l1", name: "Carriers", path: "/Users/u/Carriers" },
      { kind: "folder", id: "Archive", name: "Archive", path: null },
      { kind: "folder", id: "Clients", name: "Clients", path: null },
    ]);
  });

  test("a Linked folder's Folder carries its place; a starter Folder is listed only once something is in it; ties go by name", () => {
    const starter = (id: string) =>
      groupOf(id, {
        name: translate("en", "library.preset.reports"),
        description: translate("en", "library.preset.reports.description"),
      });
    const linked = groupOf("Carriers", { boundFolderId: "disk-1" });
    const empty = sidebarFolders({
      ...none,
      groups: [groupOf("Beta"), groupOf("Alpha"), linked, starter("s1")],
      linkedFolders: [{ folderId: "disk-1", path: "/Users/u/Carriers" }],
    });
    expect(names(empty)).toEqual(["Alpha", "Beta", "Carriers"]);
    expect(empty[2]?.path).toBe("/Users/u/Carriers");

    const holding = sidebarFolders({
      ...none,
      groups: [starter("s1")],
      minds: [{ id: "m1", folderId: "s1", updatedAt: "2026-11-01T09:00:00.000Z" }],
    });
    expect(holding.map((row) => row.id)).toEqual(["s1"]);
  });

  test("a starter Folder holding only a Canvas, or only items in a subfolder, still shows", () => {
    const starter = (id: string) =>
      groupOf(id, {
        name: translate("en", "library.preset.reports"),
        description: translate("en", "library.preset.reports.description"),
      });

    const withCanvas = sidebarFolders({
      ...none,
      groups: [groupOf("Clients", { updatedAt: "2026-11-02T09:00:00.000Z" }), starter("s1")],
      canvases: [{ id: "c1", folderId: "s1", updatedAt: "2026-11-05T09:00:00.000Z" }],
    });
    expect(withCanvas.map((row) => row.id)).toEqual(["s1", "Clients"]);

    const withSubfolderDoc = sidebarFolders({
      ...none,
      groups: [starter("s1"), groupOf("sub", { parentId: "s1" })],
      assignments: [{ documentId: "d1", groupId: "sub" }],
    });
    expect(withSubfolderDoc.map((row) => row.id)).toEqual(["s1"]);

    const withSubfolderMind = sidebarFolders({
      ...none,
      groups: [starter("s1"), groupOf("sub", { parentId: "s1" })],
      minds: [{ id: "m1", folderId: "sub", updatedAt: "2026-11-01T09:00:00.000Z" }],
    });
    expect(withSubfolderMind.map((row) => row.id)).toEqual(["s1"]);

    const withSubfolderCanvas = sidebarFolders({
      ...none,
      groups: [starter("s1"), groupOf("sub", { parentId: "s1" })],
      canvases: [{ id: "c1", folderId: "sub", updatedAt: "2026-11-01T09:00:00.000Z" }],
    });
    expect(withSubfolderCanvas.map((row) => row.id)).toEqual(["s1"]);
  });
});
