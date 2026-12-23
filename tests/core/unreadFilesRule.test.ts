/**
 * One rule, one place for which unreadable files (Documents that failed/have no text/are partial
 * AND unsupported files on disk) a place may name (#4866, #4863).
 */
import { randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";
import { MIND_CHECK_UNREAD_FIELD, type SearchScope, type UnreadFile } from "../../src/core/api";
import {
  type UnreadFilesRuleDeps,
  type UnreadPlace,
  type UnsupportedFileMeta,
  unreadFilesFor,
} from "../../src/core/unreadFilesRule";
import { setMindScope } from "../../src/shared/mindScope";
import { folderScope } from "../../src/shared/searchScope";
import { checkUnreadOf } from "../../src/shared/unreadFiles";
import { checkGenerate, checkReply, isCheckRun, type Plan } from "../helpers/checks";
import { answerEnded } from "../helpers/citations";
import { createTempDataFolder } from "../helpers/core";
import { createSourceFolder, linkAndProcess, writeSourceFile } from "../helpers/documents";
import { lockedPdf } from "../helpers/lockedPdf";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";
import { transcribingCore } from "../helpers/transcription";

interface Fixture {
  readonly deps: UnreadFilesRuleDeps;
  readonly ids: Record<string, string>;
}

/**
 * Rich synthetic fixture covering every folder shape:
 * - Linked folder L1 (bound to PlainOuter, which sits inside PlainParent? Better:
 *   - PlainParent (no boundFolderId) -> child LinkedChild (bound to disk L1 root "").
 *     - File at L1 root: "l1-root.doc" + failed doc "doc-l1-root" (filed in LinkedChild).
 *     - Subfolder L1/"other" bound to SiblingPlain (top-level plain Folder, NOT under PlainParent):
 *       "l1-other.doc" + failed doc "doc-l1-other".
 *     - Subfolder L1/"w" bound to WalledA (keepInside = true):
 *       "wall-a.doc" + failed doc "doc-wall-a".
 *     - Sub-subfolder L1/"w/sub" (disk folder inside WalledA, no Folder bound directly):
 *       "wall-a-sub.doc" + failed doc "doc-wall-a-sub".
 * - Linked folder L2 (unfiled: NO Folder bound to L2 root ""):
 *   - File at L2 root: "l2-root.doc" + failed doc "doc-l2-root" (unfiled).
 *   - Subfolder L2/"w" (same relative name "w" as in L1!) is NOT bound to any Folder (plain):
 *     "l2-same-sub.doc" + failed doc "doc-l2-same-sub".
 *   - Subfolder L2/"secret" bound to WalledB (keepInside = true):
 *     "wall-b.doc" + failed doc "doc-wall-b".
 * - Linked folder L3:
 *   - Disk folder L3/"shared" has TWO Library Folders bound to it: DualPlain (plain) + DualWalled (keepInside = true):
 *     "dual.doc" + failed doc "doc-dual".
 *   - Disk folder L3/"pair" has TWO plain Library Folders bound to it: PairA + PairB:
 *     "pair.doc" + failed doc "doc-pair".
 */
function buildFixture(): Fixture {
  const folders = [
    { id: "plain-parent", parentId: null, keepInside: false, boundFolderId: null },
    { id: "linked-child", parentId: "plain-parent", keepInside: false, boundFolderId: "d-l1" },
    { id: "sibling-plain", parentId: null, keepInside: false, boundFolderId: "d-l1-other" },
    { id: "walled-a", parentId: null, keepInside: true, boundFolderId: "d-l1-w" },
    { id: "walled-b", parentId: null, keepInside: true, boundFolderId: "d-l2-secret" },
    { id: "dual-plain", parentId: null, keepInside: false, boundFolderId: "d-l3-shared" },
    { id: "dual-walled", parentId: null, keepInside: true, boundFolderId: "d-l3-shared" },
    { id: "pair-a", parentId: null, keepInside: false, boundFolderId: "d-l3-pair" },
    { id: "pair-b", parentId: null, keepInside: false, boundFolderId: "d-l3-pair" },
  ];
  const walls = new Map<string, string | null>(
    folders.map((f) => [f.id, f.keepInside ? f.id : null]),
  );
  const diskFolders = [
    { id: "d-l1", linkedFolderId: "L1", relativePath: "" },
    { id: "d-l1-other", linkedFolderId: "L1", relativePath: "other" },
    { id: "d-l1-w", linkedFolderId: "L1", relativePath: "w" },
    { id: "d-l1-w-sub", linkedFolderId: "L1", relativePath: "w/sub" },
    { id: "d-l2", linkedFolderId: "L2", relativePath: "" },
    { id: "d-l2-w", linkedFolderId: "L2", relativePath: "w" },
    { id: "d-l2-secret", linkedFolderId: "L2", relativePath: "secret" },
    { id: "d-l3", linkedFolderId: "L3", relativePath: "" },
    { id: "d-l3-shared", linkedFolderId: "L3", relativePath: "shared" },
    { id: "d-l3-pair", linkedFolderId: "L3", relativePath: "pair" },
  ];

  const docs = [
    { id: "doc-l1-root", name: "doc-l1-root.pdf", folder: "linked-child", disk: "d-l1" },
    { id: "doc-l1-other", name: "doc-l1-other.pdf", folder: "sibling-plain", disk: "d-l1-other" },
    { id: "doc-wall-a", name: "doc-wall-a.pdf", folder: "walled-a", disk: "d-l1-w" },
    { id: "doc-wall-a-sub", name: "doc-wall-a-sub.pdf", folder: "walled-a", disk: "d-l1-w-sub" },
    { id: "doc-l2-root", name: "doc-l2-root.pdf", folder: null, disk: "d-l2" },
    { id: "doc-l2-same-sub", name: "doc-l2-same-sub.pdf", folder: null, disk: "d-l2-w" },
    { id: "doc-wall-b", name: "doc-wall-b.pdf", folder: "walled-b", disk: "d-l2-secret" },
    { id: "doc-dual", name: "doc-dual.pdf", folder: "dual-walled", disk: "d-l3-shared" },
    { id: "doc-pair", name: "doc-pair.pdf", folder: "pair-a", disk: "d-l3-pair" },
  ];

  const unsupported: UnsupportedFileMeta[] = [
    {
      path: "/L1/l1-root.doc",
      name: "l1-root.doc",
      extension: ".doc",
      linkedFolderId: "L1",
      relativeFolder: "",
    },
    {
      path: "/L1/other/l1-other.doc",
      name: "l1-other.doc",
      extension: ".doc",
      linkedFolderId: "L1",
      relativeFolder: "other",
    },
    {
      path: "/L1/w/wall-a.doc",
      name: "wall-a.doc",
      extension: ".doc",
      linkedFolderId: "L1",
      relativeFolder: "w",
    },
    {
      path: "/L1/w/sub/wall-a-sub.doc",
      name: "wall-a-sub.doc",
      extension: ".doc",
      linkedFolderId: "L1",
      relativeFolder: "w/sub",
    },
    {
      path: "/L2/l2-root.doc",
      name: "l2-root.doc",
      extension: ".doc",
      linkedFolderId: "L2",
      relativeFolder: "",
    },
    {
      path: "/L2/w/l2-same-sub.doc",
      name: "l2-same-sub.doc",
      extension: ".doc",
      linkedFolderId: "L2",
      relativeFolder: "w",
    },
    {
      path: "/L2/secret/wall-b.doc",
      name: "wall-b.doc",
      extension: ".doc",
      linkedFolderId: "L2",
      relativeFolder: "secret",
    },
    {
      path: "/L3/shared/dual.doc",
      name: "dual.doc",
      extension: ".doc",
      linkedFolderId: "L3",
      relativeFolder: "shared",
    },
    {
      path: "/L3/pair/pair.doc",
      name: "pair.doc",
      extension: ".doc",
      linkedFolderId: "L3",
      relativeFolder: "pair",
    },
  ];

  const diskSubtree = (diskId: string): string[] => {
    const root = diskFolders.find((d) => d.id === diskId);
    if (!root) return [];
    return diskFolders
      .filter(
        (d) =>
          d.linkedFolderId === root.linkedFolderId &&
          (root.relativePath === "" ||
            d.relativePath === root.relativePath ||
            d.relativePath.startsWith(`${root.relativePath}/`)),
      )
      .map((d) => d.id);
  };

  const treeFolderIds = (folderId: string): string[] => {
    const ownWall = walls.get(folderId) ?? null;
    const out = [folderId];
    for (const f of folders) {
      if (f.parentId === folderId && (walls.get(f.id) ?? null) === ownWall) out.push(f.id);
    }
    return out;
  };
  const treeDocumentIds = (folderId: string): string[] => {
    const ids = new Set(treeFolderIds(folderId));
    return docs.filter((d) => d.folder !== null && ids.has(d.folder)).map((d) => d.id);
  };
  const walledDocSet = new Set(
    docs
      .filter((d) => d.folder !== null && (walls.get(d.folder) ?? null) !== null)
      .map((d) => d.id),
  );
  const mindWall = new Map<string, string | null>([
    ["note-outside", null],
    ["note-in-wall-a", "walled-a"],
    ["note-in-wall-b", "walled-b"],
  ]);

  const constrainedScope = (scope: SearchScope, mindId: string | null): SearchScope => {
    const ownWall = mindId ? (mindWall.get(mindId) ?? null) : null;
    if (ownWall !== null) {
      const inside =
        scope.folderIds.length > 0 &&
        scope.folderIds.every((id) => (walls.get(id) ?? null) === ownWall);
      return inside ? scope : { folderIds: [ownWall], tagIds: [], documentIds: [] };
    }
    return {
      ...scope,
      folderIds: scope.folderIds.filter((id) => (walls.get(id) ?? null) === null),
    };
  };

  const scopeDocuments = (scope: SearchScope | null, mindId: string | null): string[] | null => {
    const ownWall = mindId ? (mindWall.get(mindId) ?? null) : null;
    if (
      !scope ||
      (scope.folderIds.length === 0 && scope.tagIds.length === 0 && scope.documentIds.length === 0)
    ) {
      if (ownWall !== null) return treeDocumentIds(ownWall);
      return docs.filter((d) => !walledDocSet.has(d.id)).map((d) => d.id);
    }
    const effective = constrainedScope(scope, mindId);
    const out = new Set<string>();
    for (const id of effective.folderIds) {
      for (const docId of treeDocumentIds(id)) out.add(docId);
      const sub = new Set(diskSubtree(id));
      for (const d of docs) {
        if (sub.has(d.disk) && (ownWall !== null || !walledDocSet.has(d.id))) out.add(d.id);
      }
    }
    for (const docId of effective.documentIds) {
      if (ownWall !== null ? treeDocumentIds(ownWall).includes(docId) : !walledDocSet.has(docId)) {
        out.add(docId);
      }
    }
    return [...out];
  };

  const deps: UnreadFilesRuleDeps = {
    libraryFolders: () => folders,
    wallsOf: () => walls,
    treeFolderIds,
    treeDocumentIds,
    allTreeDocumentIds: treeDocumentIds,
    diskFolders: () => diskFolders,
    diskSubtree,
    documentIds: (filter) => {
      if (filter.folderIds) {
        const set = new Set(filter.folderIds);
        return docs.filter((d) => set.has(d.disk)).map((d) => d.id);
      }
      return docs.map((d) => d.id);
    },
    documentFolderIdsOf: (ids) => {
      const set = new Set(ids);
      return new Set(docs.filter((d) => set.has(d.id)).map((d) => d.disk));
    },
    unreadDocuments: (ids) => {
      const allow = ids ? new Set(ids) : null;
      return docs
        .filter((d) => !allow || allow.has(d.id))
        .map(
          (d): UnreadFile => ({
            id: d.id,
            name: d.name,
            reason: "damaged",
            extension: null,
            documentId: d.id,
            pages: [],
          }),
        );
    },
    unsupportedFiles: () => unsupported,
    scopeDocuments,
    constrainedScope,
    walledFolder: (mindId) => (mindId ? (mindWall.get(mindId) ?? null) : null),
    walledFolderId: (id) => (id ? (walls.get(id) ?? null) : null),
  };

  return { deps, ids: {} };
}

const namesOf = (place: UnreadPlace, deps: UnreadFilesRuleDeps) =>
  unreadFilesFor(place, deps).map((f) => f.name);

describe("unreadFilesFor truth table across places and folder shapes (#4866, #4863)", () => {
  const { deps } = buildFixture();

  const cases: {
    readonly title: string;
    readonly place: UnreadPlace;
    readonly expected: readonly string[];
  }[] = [
    {
      title:
        "All page (no filter) lists every unreadable Document and unsupported file, including walled Folders",
      place: { kind: "all", scope: null },
      expected: [
        "doc-dual.pdf",
        "doc-l1-other.pdf",
        "doc-l1-root.pdf",
        "doc-l2-root.pdf",
        "doc-l2-same-sub.pdf",
        "doc-pair.pdf",
        "doc-wall-a-sub.pdf",
        "doc-wall-a.pdf",
        "doc-wall-b.pdf",
        "dual.doc",
        "l1-other.doc",
        "l1-root.doc",
        "l2-root.doc",
        "l2-same-sub.doc",
        "pair.doc",
        "wall-a-sub.doc",
        "wall-a.doc",
        "wall-b.doc",
      ],
    },
    {
      title:
        "Note outside every kept-inside Folder with NO scope excludes every walled Document and unsupported file (incl. same-name sub in another Linked folder stays)",
      place: { kind: "note", mindId: "note-outside", scope: null },
      expected: [
        "doc-l1-other.pdf",
        "doc-l1-root.pdf",
        "doc-l2-root.pdf",
        "doc-l2-same-sub.pdf",
        "doc-pair.pdf",
        "l1-other.doc",
        "l1-root.doc",
        "l2-root.doc",
        "l2-same-sub.doc",
        "pair.doc",
      ],
    },
    {
      title:
        "Note outside every kept-inside Folder with a scope naming a walled Folder names nothing",
      place: {
        kind: "note",
        mindId: "note-outside",
        scope: { folderIds: ["walled-a"], tagIds: [], documentIds: [] },
      },
      expected: [],
    },
    {
      title:
        "Note outside every kept-inside Folder with a scope naming a disk folder inside a walled Folder names nothing",
      place: {
        kind: "note",
        mindId: "note-outside",
        scope: { folderIds: ["d-l1-w-sub"], tagIds: [], documentIds: [] },
      },
      expected: [],
    },
    {
      title:
        "Note inside kept-inside Folder WalledA (no scope) names only WalledA's files, never WalledB or outside",
      place: { kind: "note", mindId: "note-in-wall-a", scope: null },
      expected: ["doc-wall-a-sub.pdf", "doc-wall-a.pdf", "wall-a-sub.doc", "wall-a.doc"],
    },
    {
      title:
        "Plain Folder around a Linked folder (PlainParent -> LinkedChild) counts unreadable files at the Linked folder's own level and leaves out subfolders belonging to another Folder or kept-inside Folder",
      place: {
        kind: "all",
        scope: { folderIds: ["plain-parent"], tagIds: [], documentIds: [] },
      },
      expected: ["doc-l1-root.pdf", "l1-root.doc"],
    },
    {
      title:
        "Folder page (LinkedChild bound to L1 root) leaves out files in subfolders belonging to SiblingPlain and WalledA",
      place: {
        kind: "all",
        scope: { folderIds: ["linked-child", "d-l1"], tagIds: [], documentIds: [] },
      },
      expected: ["doc-l1-root.pdf", "l1-root.doc"],
    },
    {
      title:
        "Kept-inside Folder WalledA's page on All names its own unreadable Documents and unsupported files",
      place: {
        kind: "all",
        scope: { folderIds: ["walled-a", "d-l1-w"], tagIds: [], documentIds: [] },
      },
      expected: ["doc-wall-a-sub.pdf", "doc-wall-a.pdf", "wall-a-sub.doc", "wall-a.doc"],
    },
    {
      title:
        "Disk folder inside a kept-inside Folder (L1/w/sub) chosen on All counts its own unreadable files",
      place: {
        kind: "all",
        scope: { folderIds: ["d-l1-w-sub"], tagIds: [], documentIds: [] },
      },
      expected: ["doc-wall-a-sub.pdf", "wall-a-sub.doc"],
    },
    {
      title:
        "Unfiled Linked folder (L2) on All lists unreadable files under kept-inside Folder WalledB bound to L2/secret, as it lists their Documents",
      place: {
        kind: "all",
        scope: { folderIds: ["d-l2"], tagIds: [], documentIds: [] },
      },
      expected: [
        "doc-l2-root.pdf",
        "doc-l2-same-sub.pdf",
        "doc-wall-b.pdf",
        "l2-root.doc",
        "l2-same-sub.doc",
        "wall-b.doc",
      ],
    },
    {
      title:
        "Two Folders bound to one disk folder: plain + kept-inside protects kept-inside from plain Folder's page",
      place: {
        kind: "all",
        scope: { folderIds: ["dual-plain", "d-l3-shared"], tagIds: [], documentIds: [] },
      },
      expected: [],
    },
    {
      title:
        "Two Folders bound to one disk folder: kept-inside Folder sees the shared disk folder's unreadable files",
      place: {
        kind: "all",
        scope: { folderIds: ["dual-walled", "d-l3-shared"], tagIds: [], documentIds: [] },
      },
      expected: ["doc-dual.pdf", "dual.doc"],
    },
    {
      title:
        "Two plain Folders bound to one disk folder: PairB still sees the disk folder's unsupported file",
      place: {
        kind: "all",
        scope: { folderIds: ["pair-b", "d-l3-pair"], tagIds: [], documentIds: [] },
      },
      expected: ["pair.doc"],
    },
    {
      title:
        "A disk folder that isn't linked (unknown disk folder id) on All names nothing (#4884)",
      place: {
        kind: "all",
        scope: { folderIds: ["d-unlinked-gone"], tagIds: [], documentIds: [] },
      },
      expected: [],
    },
    {
      title:
        "An unbound subfolder inside an unfiled Linked folder (L2/w) on All names only its own unreadable files (#4884)",
      place: {
        kind: "all",
        scope: { folderIds: ["d-l2-w"], tagIds: [], documentIds: [] },
      },
      expected: ["doc-l2-same-sub.pdf", "l2-same-sub.doc"],
    },
  ];

  test.each(cases)("$title", ({ place, expected }) => {
    expect(namesOf(place, deps)).toEqual(expected);
  });

  // protects=#4884: a plain Folder with no boundFolderId holding a filed Document in an unfiled disk folder names sibling unsupported files in that disk folder on All and Note, while excluding subfolders owned by another Folder or behind a kept-inside wall; fails_when=filed-Document siblings are dropped or leak across another Folder's subfolder/wall
  test("the rule for siblings of a filed Document includes unowned siblings and excludes another Folder's subfolder or wall (#4884)", () => {
    const folders = [
      { id: "hand-plain", parentId: null, keepInside: false, boundFolderId: null },
      { id: "sub-plain", parentId: null, keepInside: false, boundFolderId: "d-sub" },
      { id: "sub-walled", parentId: null, keepInside: true, boundFolderId: "d-wall" },
    ];
    const walls = new Map<string, string | null>([
      ["hand-plain", null],
      ["sub-plain", null],
      ["sub-walled", "sub-walled"],
    ]);
    const diskFolders = [
      { id: "d-root", linkedFolderId: "L", relativePath: "" },
      { id: "d-case", linkedFolderId: "L", relativePath: "case" },
      { id: "d-other", linkedFolderId: "L", relativePath: "other" },
      { id: "d-sub", linkedFolderId: "L", relativePath: "case/sub" },
      { id: "d-wall", linkedFolderId: "L", relativePath: "case/secret" },
    ];
    const docs = [{ id: "doc-filed", name: "filed.pdf", folder: "hand-plain", disk: "d-case" }];
    const unsupported: UnsupportedFileMeta[] = [
      {
        path: "/L/case/sibling.doc",
        name: "sibling.doc",
        extension: ".doc",
        linkedFolderId: "L",
        relativeFolder: "case",
      },
      {
        path: "/L/other/elsewhere.doc",
        name: "elsewhere.doc",
        extension: ".doc",
        linkedFolderId: "L",
        relativeFolder: "other",
      },
      {
        path: "/L/case/sub/other-folder.doc",
        name: "other-folder.doc",
        extension: ".doc",
        linkedFolderId: "L",
        relativeFolder: "case/sub",
      },
      {
        path: "/L/case/secret/walled.doc",
        name: "walled.doc",
        extension: ".doc",
        linkedFolderId: "L",
        relativeFolder: "case/secret",
      },
    ];
    const localDeps: UnreadFilesRuleDeps = {
      libraryFolders: () => folders,
      wallsOf: () => walls,
      treeFolderIds: (id) => [id],
      treeDocumentIds: (id) => docs.filter((d) => d.folder === id).map((d) => d.id),
      allTreeDocumentIds: (id) => docs.filter((d) => d.folder === id).map((d) => d.id),
      diskFolders: () => diskFolders,
      diskSubtree: (id) => [id],
      documentIds: () => docs.map((d) => d.id),
      documentFolderIdsOf: (ids) =>
        new Set(docs.filter((d) => ids.includes(d.id)).map((d) => d.disk)),
      unreadDocuments: () => [],
      unsupportedFiles: () => unsupported,
      scopeDocuments: () => [],
      constrainedScope: (scope) => scope,
      walledFolder: () => null,
      walledFolderId: (id) => (id ? (walls.get(id) ?? null) : null),
    };
    const scope: SearchScope = { folderIds: ["hand-plain"], tagIds: [], documentIds: [] };
    expect(namesOf({ kind: "all", scope }, localDeps)).toEqual(["sibling.doc"]);
    expect(namesOf({ kind: "note", mindId: "n1", scope }, localDeps)).toEqual(["sibling.doc"]);
  });

  // protects=#4884: a Folder sitting around 8 Linked folders avoids redundant per-descendant and repeated treeDocumentIds/allTreeDocumentIds queries, and unscoped All skips folder/wall/disk snapshots; fails_when=allTreeDocumentIds or treeDocumentIds is called for every descendant or twice per folder
  test("Folder around 8 Linked folders walks tree documents once on the parent root and unscoped All skips unused reads (#4884)", () => {
    const folders = [
      { id: "parent", parentId: null, keepInside: false, boundFolderId: null },
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `child-${i}`,
        parentId: "parent",
        keepInside: false,
        boundFolderId: `disk-${i}`,
      })),
    ];
    const walls = new Map<string, string | null>(folders.map((f) => [f.id, null]));
    const diskFolders = Array.from({ length: 8 }, (_, i) => ({
      id: `disk-${i}`,
      linkedFolderId: `L${i}`,
      relativePath: "",
    }));
    const docs = Array.from({ length: 8 }, (_, i) => ({
      id: `doc-${i}`,
      name: `doc-${i}.pdf`,
      folder: `child-${i}`,
      disk: `disk-${i}`,
    }));
    const unsupported: UnsupportedFileMeta[] = Array.from({ length: 8 }, (_, i) => ({
      path: `/L${i}/odd-${i}.doc`,
      name: `odd-${i}.doc`,
      extension: ".doc",
      linkedFolderId: `L${i}`,
      relativeFolder: "",
    }));

    const counts = {
      libraryFolders: 0,
      wallsOf: 0,
      diskFolders: 0,
      allTreeDocumentIds: 0,
      treeDocumentIds: 0,
    };
    const treeFolderIds = (id: string) => (id === "parent" ? folders.map((f) => f.id) : [id]);
    const treeDocs = (id: string) => {
      const set = new Set(treeFolderIds(id));
      return docs.filter((d) => set.has(d.folder)).map((d) => d.id);
    };
    const localDeps: UnreadFilesRuleDeps = {
      libraryFolders: () => {
        counts.libraryFolders += 1;
        return folders;
      },
      wallsOf: () => {
        counts.wallsOf += 1;
        return walls;
      },
      treeFolderIds,
      treeDocumentIds: (id) => {
        counts.treeDocumentIds += 1;
        return treeDocs(id);
      },
      allTreeDocumentIds: (id) => {
        counts.allTreeDocumentIds += 1;
        return treeDocs(id);
      },
      diskFolders: () => {
        counts.diskFolders += 1;
        return diskFolders;
      },
      diskSubtree: (id) => [id],
      documentIds: () => docs.map((d) => d.id),
      documentFolderIdsOf: (ids) =>
        new Set(docs.filter((d) => ids.includes(d.id)).map((d) => d.disk)),
      unreadDocuments: (ids) => {
        const allow = ids ? new Set(ids) : null;
        return docs
          .filter((d) => !allow || allow.has(d.id))
          .map((d) => ({
            id: d.id,
            name: d.name,
            reason: "damaged" as const,
            extension: null,
            documentId: d.id,
            pages: [],
          }));
      },
      unsupportedFiles: () => unsupported,
      scopeDocuments: () => docs.map((d) => d.id),
      constrainedScope: (scope) => scope,
      walledFolder: () => null,
      walledFolderId: () => null,
    };

    // Unscoped All needs neither library folders, walls nor disk folders.
    expect(namesOf({ kind: "all", scope: null }, localDeps)).toHaveLength(16);
    expect(counts.libraryFolders).toBe(0);
    expect(counts.wallsOf).toBe(0);
    expect(counts.diskFolders).toBe(0);

    // Scoped All on the parent Folder around 8 Linked folders calls allTreeDocumentIds only once (on "parent").
    const scope: SearchScope = {
      folderIds: ["parent", ...Array.from({ length: 8 }, (_, i) => `child-${i}`)],
      tagIds: [],
      documentIds: [],
    };
    const allNames = namesOf({ kind: "all", scope }, localDeps);
    expect(allNames).toHaveLength(16);
    expect(counts.allTreeDocumentIds).toBe(1);

    // Scoped Note check on the same Folder calls treeDocumentIds only once (on "parent").
    const noteNames = namesOf({ kind: "note", mindId: "n1", scope }, localDeps);
    expect(noteNames).toHaveLength(16);
    expect(counts.treeDocumentIds).toBe(1);
  });
});

describe("end-to-end unreadable files wall protection through core (#4866, #4863)", () => {
  test("a note outside a kept-inside Folder never names its unsupported or failed files in Check or Question, while a note inside, All, and switching keepInside stay accurate", async () => {
    const libraryDir = await createSourceFolder();
    await writeSourceFile(
      libraryDir,
      "Public.md",
      "# Public\n\nSpring tides occur twice a month.\n",
    );
    await writeSourceFile(libraryDir, "public-odd.doc", "legacy");
    await writeSourceFile(
      libraryDir,
      "public-locked.pdf",
      lockedPdf(["Public locked PDF."], "public"),
    );
    await writeSourceFile(libraryDir, "w/Secret.md", "# Secret\n\nSecret tides fact.\n");
    await writeSourceFile(libraryDir, "w/wall.doc", "legacy");
    await writeSourceFile(libraryDir, "w/wall-locked.pdf", lockedPdf(["Secret PDF."], "secret"));

    const plans: Record<string, Plan> = {
      "Spring tides occur twice a month.": {
        verdict: "supported",
        quote: "Spring tides occur twice a month",
        says: "Public confirms spring tides.",
      },
      "Secret tides fact.": {
        verdict: "supported",
        quote: "Secret tides fact",
        says: "Secret confirms it.",
      },
    };
    const capturedCalls: ModelCall[] = [];
    const model = scriptedModel(
      (call) => {
        capturedCalls.push(call);
        return isCheckRun(call) ? checkReply(call, plans) : { text: "Here is what I found." };
      },
      { generate: checkGenerate(plans) },
    );

    const dataDir = await createTempDataFolder();
    const { core } = await transcribingCore(dataDir, {
      createChatModel: scriptedModels(model).createChatModel,
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    await linkAndProcess(core, libraryDir);

    const diskFolders = await core.listFolders();
    const wDisk = diskFolders.find((f) => f.relativePath === "w");
    expect(wDisk).toBeDefined();
    if (!wDisk) throw new Error("Missing w disk folder");

    const { folder: walled } = await core.createBoundFolder(wDisk.id);
    for (const doc of await core.listDocuments()) {
      if (doc.name === "Secret" || doc.name === "wall-locked") {
        await core.assignDocumentGroup(doc.id, walled.id);
      }
    }
    await core.updateLibraryGroup(walled.id, {
      name: walled.name,
      description: walled.description,
      keepInside: true,
    });

    // 1. All page lists both public and walled unreadable files (unsupported + locked PDF).
    const allUnread = (await core.listUnreadFiles(null)).map((f) => f.name);
    expect(allUnread).toContain("public-odd.doc");
    expect(allUnread).toContain("wall.doc");
    expect(allUnread).toContain("wall-locked.pdf");

    const makeNote = async (title: string, folderId: string | null, sentence: string) => {
      const mind = await core.createMind({ title, folderId });
      const client = await connectToMind(core, mind.id);
      const blockId = randomUUID();
      writeMind(client, [
        { type: "paragraph", attrs: { id: blockId }, content: [{ type: "text", text: sentence }] },
      ]);
      await client.settled();
      return {
        mind,
        client,
        blockId,
        check: (allDocuments = true) =>
          core.checkSentences({
            requestId: randomUUID(),
            mindId: mind.id,
            action: "check-against-documents",
            from: { blockId, offset: 0 },
            to: { blockId, offset: sentence.length },
            allDocuments,
          }),
      };
    };

    // 2. Check a Note outside every kept-inside Folder (no search scope, AND with a search scope naming the walled Folder).
    const outside = await makeNote("Outside Note", null, "Spring tides occur twice a month.");
    await outside.check(true);
    await outside.client.settled();
    const outsideUnread = checkUnreadOf(outside.client.doc, [
      ...outside.client.doc.getMap(MIND_CHECK_UNREAD_FIELD).keys(),
    ]).map((f) => f.name);
    expect(outsideUnread).toContain("public-odd.doc");
    expect(outsideUnread).not.toContain("wall.doc");
    expect(outsideUnread).not.toContain("wall-locked.pdf");

    // Even with a search scope naming the kept-inside Folder, an outside Note's check never names its files.
    setMindScope(outside.client.doc, folderScope(walled.id));
    await outside.client.settled();
    await outside.check(false);
    await outside.client.settled();
    const scopedKeys = [...outside.client.doc.getMap(MIND_CHECK_UNREAD_FIELD).keys()];
    const outsideScopedUnread = checkUnreadOf(outside.client.doc, scopedKeys).map((f) => f.name);
    expect(outsideScopedUnread).not.toContain("wall.doc");
    expect(outsideScopedUnread).not.toContain("wall-locked.pdf");
    setMindScope(outside.client.doc, null);
    await outside.client.settled();

    // 3. Question asked from an outside Meeting Note must not name wall.doc or wall-locked.pdf in its prompt.
    capturedCalls.length = 0;
    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id });
    const asked = await core.askMeetingQuestion({
      meetingId: meeting.id,
      text: "Which files are in my library?",
    });
    expect(asked.asked).toBe(true);
    if (asked.asked) await answerEnded(core, asked.answerId);
    await core.stopMeeting(meeting.id);
    const questionPrompts = capturedCalls
      .map((call) => `${call.system}\n${call.prompt}`)
      .join("\n");
    expect(questionPrompts).toContain("public-locked");
    expect(questionPrompts).not.toContain("wall-locked");
    expect(questionPrompts).not.toContain("wall.doc");

    // 4. Check a Note inside the kept-inside Folder names wall.doc and wall-locked.pdf (and NOT public-odd.doc).
    const inside = await makeNote("Inside Note", walled.id, "Secret tides fact.");
    await inside.check(false);
    await inside.client.settled();
    const insideUnread = checkUnreadOf(inside.client.doc, [
      ...inside.client.doc.getMap(MIND_CHECK_UNREAD_FIELD).keys(),
    ]).map((f) => f.name);
    expect(insideUnread).toContain("wall.doc");
    expect(insideUnread).toContain("wall-locked.pdf");
    expect(insideUnread).not.toContain("public-odd.doc");

    // 5. Switching keepInside off while the outside Note is open allows its next check to name them.
    await core.updateLibraryGroup(walled.id, {
      name: walled.name,
      description: walled.description,
      keepInside: false,
    });
    await outside.check(true);
    await outside.client.settled();
    const keysAfterToggle = [...outside.client.doc.getMap(MIND_CHECK_UNREAD_FIELD).keys()];
    const afterOpenUnread = checkUnreadOf(outside.client.doc, keysAfterToggle).map((f) => f.name);
    expect(afterOpenUnread).toContain("wall.doc");
    expect(afterOpenUnread).toContain("wall-locked.pdf");

    core.close();
  });

  // protects=#4874 review item 1: a note with a search scope [X, L] where L is an unfiled Linked folder holding top.doc and cafe/odd.doc (with L/cafe bound to plain Folder C) and X is another plain Folder still names odd.doc, matching [L] alone; fails_when=naming X applies library ownership exclusion to files matched via explicitly named disk folder L
  test("a note scoped to [plain Folder X, unfiled disk folder L] still names unsupported files inside L's plain bound subfolder C", async () => {
    const libraryDir = await createSourceFolder();
    await writeSourceFile(libraryDir, "top.doc", "legacy");
    await writeSourceFile(libraryDir, "cafe/in.md", "# Cafe\n\nCoffee is brewed daily.\n");
    await writeSourceFile(libraryDir, "cafe/odd.doc", "legacy");

    const dataDir = await createTempDataFolder();
    const { core } = await transcribingCore(dataDir, {
      createChatModel: scriptedModels(
        scriptedModel(
          (call) =>
            isCheckRun(call)
              ? checkReply(call, {
                  "Coffee is brewed daily.": {
                    verdict: "supported",
                    quote: "Coffee is brewed daily",
                    says: "Cafe confirms it.",
                  },
                })
              : { text: "OK" },
          {
            generate: checkGenerate({
              "Coffee is brewed daily.": {
                verdict: "supported",
                quote: "Coffee is brewed daily",
                says: "Cafe confirms it.",
              },
            }),
          },
        ),
      ).createChatModel,
    });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      await linkAndProcess(core, libraryDir);
      const [linked] = await core.listLinkedFolders();
      if (!linked) throw new Error("Missing linked folder");
      // Unbind L's auto-created root Folder so L is filed in no Folder.
      const rootFolder = (await core.getLibrary()).groups.find(
        (g) => g.boundFolderId === linked.folderId,
      );
      if (rootFolder) await core.unbindFolder(rootFolder.id, []);

      const diskFolders = await core.listFolders();
      const cafeDisk = diskFolders.find((f) => f.relativePath === "cafe");
      if (!cafeDisk) throw new Error("Missing cafe disk folder");
      await core.createBoundFolder(cafeDisk.id);
      const plainX = await core.createLibraryGroup({ name: "Plain X", description: "" });

      const note = await core.createMind({ title: "Loose Note", folderId: null });
      const client = await connectToMind(core, note.id);
      const blockId = randomUUID();
      const sentence = "Coffee is brewed daily.";
      writeMind(client, [
        { type: "paragraph", attrs: { id: blockId }, content: [{ type: "text", text: sentence }] },
      ]);
      setMindScope(client.doc, {
        folderIds: [plainX.id, linked.folderId],
        tagIds: [],
        documentIds: [],
      });
      await client.settled();

      await core.checkSentences({
        requestId: randomUUID(),
        mindId: note.id,
        action: "check-against-documents",
        from: { blockId, offset: 0 },
        to: { blockId, offset: sentence.length },
        allDocuments: false,
      });
      await client.settled();
      const names = checkUnreadOf(client.doc, [
        ...client.doc.getMap(MIND_CHECK_UNREAD_FIELD).keys(),
      ]).map((f) => f.name);
      expect(names).toContain("top.doc");
      expect(names).toContain("odd.doc");
    } finally {
      core.close();
    }
  });

  // protects=#4874 review item 2 & pin 4: a note inside kept-inside Folder K holding a hand-filed Document in unfiled L/case still names sibling odd.doc (with no scope and with scope [K], both keepInside on and off), and dropping mindId at check calls would break this; fails_when=ownWall rejects unowned sibling files or mindId is dropped at check call sites
  test("a note in kept-inside Folder K holding a hand-filed Document from unfiled L/case names odd.doc with no scope and with scope [K] for keepInside on and off", async () => {
    const libraryDir = await createSourceFolder();
    await writeSourceFile(libraryDir, "case/in.md", "# Case\n\nThe hearing is in June.\n");
    await writeSourceFile(libraryDir, "case/odd.doc", "legacy");

    const plans: Record<string, Plan> = {
      "The hearing is in June.": {
        verdict: "supported",
        quote: "The hearing is in June",
        says: "Case confirms June.",
      },
    };
    const dataDir = await createTempDataFolder();
    const { core } = await transcribingCore(dataDir, {
      createChatModel: scriptedModels(
        scriptedModel((call) => (isCheckRun(call) ? checkReply(call, plans) : { text: "OK" }), {
          generate: checkGenerate(plans),
        }),
      ).createChatModel,
    });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      await linkAndProcess(core, libraryDir);
      const [linked] = await core.listLinkedFolders();
      if (!linked) throw new Error("Missing linked folder");
      // Turn off L's own filing so L/case has no bound Folder.
      const rootFolder = (await core.getLibrary()).groups.find(
        (g) => g.boundFolderId === linked.folderId,
      );
      if (rootFolder) await core.unbindFolder(rootFolder.id, []);

      const folderK = await core.createLibraryGroup({ name: "Case K", description: "" });
      const inDoc = (await core.listDocuments()).find((d) => d.name === "in");
      if (!inDoc) throw new Error("Missing in.md");
      await core.assignDocumentGroup(inDoc.id, folderK.id);

      const note = await core.createMind({ title: "Note in K", folderId: folderK.id });
      const client = await connectToMind(core, note.id);
      const blockId = randomUUID();
      const sentence = "The hearing is in June.";
      writeMind(client, [
        { type: "paragraph", attrs: { id: blockId }, content: [{ type: "text", text: sentence }] },
      ]);
      await client.settled();

      for (const keepInside of [true, false]) {
        await core.updateLibraryGroup(folderK.id, {
          name: folderK.name,
          description: folderK.description,
          keepInside,
        });

        // 1. No scope (folder's default / allDocuments: true inside K).
        setMindScope(client.doc, null);
        await client.settled();
        const reqNoScope = randomUUID();
        await core.checkSentences({
          requestId: reqNoScope,
          mindId: note.id,
          action: "check-against-documents",
          from: { blockId, offset: 0 },
          to: { blockId, offset: sentence.length },
          allDocuments: true,
        });
        await client.settled();
        expect(
          checkUnreadOf(client.doc, [reqNoScope]).map((f) => f.name),
          `keepInside=${keepInside} no scope`,
        ).toContain("odd.doc");

        // 2. Explicit scope [K].
        setMindScope(client.doc, folderScope(folderK.id));
        await client.settled();
        const reqScoped = randomUUID();
        await core.checkSentences({
          requestId: reqScoped,
          mindId: note.id,
          action: "check-against-documents",
          from: { blockId, offset: 0 },
          to: { blockId, offset: sentence.length },
          allDocuments: false,
        });
        await client.settled();
        expect(
          checkUnreadOf(client.doc, [reqScoped]).map((f) => f.name),
          `keepInside=${keepInside} scope [K]`,
        ).toContain("odd.doc");
      }
    } finally {
      core.close();
    }
  });

  // protects=#4874 review pin 4: a check's unread() call must pass mindId so a note inside a kept-inside Folder with a document-scoped search still names its own walled unreadable Document; fails_when=mindId is dropped at check call sites (checks/index.ts, mindCheck.ts, etc.)
  test("a check on a note in a kept-inside Folder with a document scope passes mindId and names its walled unreadable Document", async () => {
    const libraryDir = await createSourceFolder();
    await writeSourceFile(libraryDir, "Secret.md", "# Secret\n\nSecret tides fact.\n");
    await writeSourceFile(libraryDir, "wall-locked.pdf", lockedPdf(["Hidden"], "pass"));

    const plans: Record<string, Plan> = {
      "Secret tides fact.": {
        verdict: "supported",
        quote: "Secret tides fact",
        says: "Secret confirms it.",
      },
    };
    const dataDir = await createTempDataFolder();
    const { core } = await transcribingCore(dataDir, {
      createChatModel: scriptedModels(
        scriptedModel((call) => (isCheckRun(call) ? checkReply(call, plans) : { text: "OK" }), {
          generate: checkGenerate(plans),
        }),
      ).createChatModel,
    });
    try {
      await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
      await linkAndProcess(core, libraryDir);
      const [linked] = await core.listLinkedFolders();
      if (!linked) throw new Error("Missing linked folder");
      const rootFolder = (await core.getLibrary()).groups.find(
        (g) => g.boundFolderId === linked.folderId,
      );
      if (!rootFolder) throw new Error("Missing root folder");
      await core.updateLibraryGroup(rootFolder.id, {
        name: rootFolder.name,
        description: rootFolder.description,
        keepInside: true,
      });

      const docs = await core.listDocuments();
      const secretDoc = docs.find((d) => d.name === "Secret");
      const lockedDoc = docs.find((d) => d.name === "wall-locked");
      if (!secretDoc || !lockedDoc) throw new Error("Missing documents");

      const note = await core.createMind({
        title: "Walled Doc Scope Note",
        folderId: rootFolder.id,
      });
      const client = await connectToMind(core, note.id);
      const blockId = randomUUID();
      const sentence = "Secret tides fact.";
      writeMind(client, [
        { type: "paragraph", attrs: { id: blockId }, content: [{ type: "text", text: sentence }] },
      ]);
      setMindScope(client.doc, {
        folderIds: [],
        tagIds: [],
        documentIds: [secretDoc.id, lockedDoc.id],
      });
      await client.settled();

      const reqSentence = randomUUID();
      await core.checkSentences({
        requestId: reqSentence,
        mindId: note.id,
        action: "check-against-documents",
        from: { blockId, offset: 0 },
        to: { blockId, offset: sentence.length },
        allDocuments: false,
      });
      await client.settled();
      expect(checkUnreadOf(client.doc, [reqSentence]).map((f) => f.name)).toContain(
        "wall-locked.pdf",
      );

      const reqWhole = randomUUID();
      await core.checkMind({
        requestId: reqWhole,
        mindId: note.id,
        mode: "all",
      });
      await client.settled();
      expect(checkUnreadOf(client.doc, [reqWhole]).map((f) => f.name)).toContain("wall-locked.pdf");
    } finally {
      core.close();
    }
  });
});
