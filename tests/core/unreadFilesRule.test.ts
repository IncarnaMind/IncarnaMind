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
  ];

  test.each(cases)("$title", ({ place, expected }) => {
    expect(namesOf(place, deps)).toEqual(expected);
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
});
