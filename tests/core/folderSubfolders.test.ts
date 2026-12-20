import { describe, expect, test } from "vitest";
import { InvalidInputError } from "../../src/core";
import type { LibraryGroup } from "../../src/core/api";
import {  recordSearches, setUpWithDocuments } from "../helpers/citations";
import { type ModelCall, scriptedModel } from "../helpers/models";

/**
 * Folders inside Folders (#246): a Folder holds Folders, a Mind in a Folder
 * searches the Documents in the ones inside it too, a Folder can't go inside
 * itself, and deleting a Folder takes the Folders inside it as one Recently
 * deleted item that comes back whole.
 */

const FILES = [
  { name: "Harbour.txt", contents: "Harbour tides rise twice a day along the quay.\n" },
  { name: "Moon.txt", contents: "The Moon's pull raises the tides on both sides of the Earth.\n" },
  { name: "Recipes.txt", contents: "Cook mussels at low tides, with garlic and white wine.\n" },
];

/** A model that searches once for tides, then answers without citing. */
function searchingModel() {
  return scriptedModel((call: ModelCall) => {
    if (!call.tools.includes("search_documents")) return { text: "No Tools were offered." };
    if (call.results.length === 0) {
      return { calls: [{ tool: "search_documents", input: { query: "tides" } }] };
    }
    return { text: "Here is what your Documents say." };
  });
}

/** Three Documents, and the Folders a test names. */
async function setUp() {
  const { searches, answerSearch } = recordSearches();
  const setup = await setUpWithDocuments(searchingModel(), FILES, { answerSearch });
  const byName = new Map(setup.documents.map((each) => [each.name, each.id]));
  const documentId = (name: string) => {
    const id = byName.get(name);
    if (!id) throw new Error(`No Document named ${name}.`);
    return id;
  };
  const folder = async (name: string, parentId: string | null = null): Promise<LibraryGroup> =>
    setup.core.createLibraryGroup({ name, description: "", parentId });
  return { ...setup, searches, documentId, folder };
}


describe("Folders inside Folders", () => {

  test("a Folder can go into another, out to the top level, but not into itself or a Folder inside it", async () => {
    const { core, folder } = await setUp();
    const thesis = await folder("Thesis");
    const chapter = await folder("Chapter 2", thesis.id);
    const source = await folder("Sources", chapter.id);
    const parentOf = async (id: string) =>
      (await core.getLibrary()).groups.find((each) => each.id === id)?.parentId ?? null;

    // Into itself, and into one of its own sub-Folders, is refused.
    await expect(
      core.updateLibraryGroup(thesis.id, {
        name: thesis.name,
        description: "",
        parentId: thesis.id,
      }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      core.updateLibraryGroup(thesis.id, {
        name: thesis.name,
        description: "",
        parentId: source.id,
      }),
    ).rejects.toThrow(InvalidInputError);
    expect(await parentOf(thesis.id)).toBeNull();

    // Out to the top level, and into another Folder, are allowed.
    await core.updateLibraryGroup(chapter.id, {
      name: chapter.name,
      description: "",
      parentId: null,
    });
    expect(await parentOf(chapter.id)).toBeNull();
    await core.updateLibraryGroup(chapter.id, {
      name: chapter.name,
      description: "",
      parentId: thesis.id,
    });
    expect(await parentOf(chapter.id)).toBe(thesis.id);
    expect(await parentOf(source.id)).toBe(chapter.id);
  });

  test("deleting a Folder takes its sub-Folders as one Recently deleted item, and restoring it brings them all back", async () => {
    const { core, documentId, folder } = await setUp();
    const thesis = await folder("Thesis: urban heat");
    const chapter = await folder("Chapter 2", thesis.id);
    const field = await folder("Field data", chapter.id);
    await core.assignDocumentGroup(documentId("Moon"), chapter.id);
    await core.assignDocumentGroup(documentId("Harbour"), field.id);
    const inChapter = await core.createMind({ title: "Chapter notes", folderId: chapter.id });
    const inField = await core.createMind({ title: "Field notes", folderId: field.id });
    const before = await core.getLibrary();

    const deletion = await core.deleteLibraryGroup(thesis.id);
    expect(deletion.assignments.map((each) => each.documentId).sort()).toEqual(
      [documentId("Harbour"), documentId("Moon")].sort(),
    );
    // One item, the Folder that was deleted: the Folders inside it wait as part of it.
    expect((await core.listDeleted()).map((item) => [item.kind, item.name])).toEqual([
      ["folder", "Thesis: urban heat"],
    ]);
    const library = await core.getLibrary();
    expect(library.groups).toEqual([]);
    expect(library.assignments.every((each) => each.groupId === null)).toBe(true);
    expect((await core.listMinds()).every((mind) => mind.folderId === null)).toBe(true);

    await core.restore([{ kind: "folder", id: thesis.id }]);
    const after = await core.getLibrary();
    const byId = new Map(after.groups.map((group) => [group.id, group]));
    expect(byId.get(thesis.id)?.parentId).toBeNull();
    expect(byId.get(chapter.id)?.parentId).toBe(thesis.id);
    expect(byId.get(field.id)?.parentId).toBe(chapter.id);
    const groupOf = (documentId: string) =>
      after.assignments.find((each) => each.documentId === documentId)?.groupId;
    expect(groupOf(documentId("Moon"))).toBe(chapter.id);
    expect(groupOf(documentId("Harbour"))).toBe(field.id);
    const minds = await core.listMinds();
    expect(minds.find((mind) => mind.id === inChapter.id)?.folderId).toBe(chapter.id);
    expect(minds.find((mind) => mind.id === inField.id)?.folderId).toBe(field.id);
    // Restoring it changed the Folders back to what they were.
    expect(after.groups.map((group) => [group.id, group.name, group.parentId]).sort()).toEqual(
      before.groups.map((group) => [group.id, group.name, group.parentId]).sort(),
    );
  });

  test("a sub-Folder deleted on its own waits alone, and restores into the Folder it was in", async () => {
    const { core, folder } = await setUp();
    const thesis = await folder("Thesis");
    const chapter = await folder("Chapter 2", thesis.id);

    await core.deleteLibraryGroup(chapter.id);
    expect((await core.listDeleted()).map((item) => [item.kind, item.name])).toEqual([
      ["folder", "Chapter 2"],
    ]);
    expect((await core.getLibrary()).groups.map((group) => group.id)).toEqual([thesis.id]);

    await core.restore([{ kind: "folder", id: chapter.id }]);
    const restored = (await core.getLibrary()).groups.find((group) => group.id === chapter.id);
    expect(restored?.parentId).toBe(thesis.id);
  });


  test("two sub-Folders of one wall are one wall's scope, not none", async () => {
    const { core, documentId, folder } = await setUp();
    const client = await folder("Client A");
    await core.updateLibraryGroup(client.id, {
      name: client.name,
      description: "",
      keepInside: true,
    });
    const drafts = await folder("Drafts", client.id);
    const filed = await folder("Filed", client.id);
    await core.assignDocumentGroup(documentId("Harbour"), drafts.id);
    await core.assignDocumentGroup(documentId("Moon"), filed.id);
    expect(
      await core.countScopeDocuments({
        folderIds: [drafts.id, filed.id],
        tagIds: [],
        documentIds: [],
      }),
    ).toBe(2);
  });

  test("moving several Folders keeps a sub-Folder in its parent, and a refused move changes nothing", async () => {
    const { core, folder } = await setUp();
    const thesis = await folder("Thesis");
    const chapter = await folder("Chapter 2", thesis.id);
    const archive = await folder("Archive");

    // Chapter 2 goes with Thesis rather than out of it, as Finder moves a whole tree.
    expect(
      await core.moveLibraryGroups([
        { id: thesis.id, parentId: archive.id },
        { id: chapter.id, parentId: archive.id },
      ]),
    ).toEqual([thesis.id]);
    const groups = (await core.getLibrary()).groups;
    expect(groups.find((group) => group.id === thesis.id)?.parentId).toBe(archive.id);
    expect(groups.find((group) => group.id === chapter.id)?.parentId).toBe(thesis.id);

    // One move that would put a Folder inside itself moves none of them.
    await expect(
      core.moveLibraryGroups([
        { id: archive.id, parentId: null },
        { id: thesis.id, parentId: chapter.id },
      ]),
    ).rejects.toThrow(InvalidInputError);
    const after = (await core.getLibrary()).groups;
    expect(after.find((group) => group.id === archive.id)?.parentId).toBeNull();
    expect(after.find((group) => group.id === thesis.id)?.parentId).toBe(archive.id);
  });

  test("two Folders moved into each other move neither", async () => {
    const { core, folder } = await setUp();
    const x = await folder("X");
    const y = await folder("Y");

    await expect(
      core.moveLibraryGroups([
        { id: x.id, parentId: y.id },
        { id: y.id, parentId: x.id },
      ]),
    ).rejects.toThrow(InvalidInputError);
    const groups = (await core.getLibrary()).groups;
    expect(groups.find((group) => group.id === x.id)?.parentId).toBeNull();
    expect(groups.find((group) => group.id === y.id)?.parentId).toBeNull();
  });

  test("a sub-Folder restored while its parent is still deleted goes to the top level", async () => {
    const { core, folder } = await setUp();
    const thesis = await folder("Thesis");
    const chapter = await folder("Chapter 2", thesis.id);
    await core.deleteLibraryGroup(chapter.id);
    await core.deleteLibraryGroup(thesis.id);

    const result = await core.restore([{ kind: "folder", id: chapter.id }]);
    expect(result.toTopLevel).toEqual([chapter.id]);
    const restored = (await core.getLibrary()).groups.find((group) => group.id === chapter.id);
    expect(restored?.parentId).toBeNull();
    // Restoring Thesis later does not pull it back inside.
    await core.restore([{ kind: "folder", id: thesis.id }]);
    const after = (await core.getLibrary()).groups.find((group) => group.id === chapter.id);
    expect(after?.parentId).toBeNull();
  });

  test("inside a wall, the assistant files into a sub-Folder of the wall, never outside it", async () => {
    const { core, documentId, folder } = await setUp();
    const client = await folder("Client A");
    await core.updateLibraryGroup(client.id, {
      name: client.name,
      description: "",
      keepInside: true,
    });
    const drafts = await folder("Drafts", client.id);
    const outside = await folder("Outside");
    const document = documentId("Harbour");
    await core.assignDocumentGroup(document, client.id);

    const filed = await core.moveToFolder({
      documentIds: [document],
      folderId: drafts.id,
      wall: client.id,
    });
    expect(filed.folderId).toBe(drafts.id);
    expect(filed.documents.map((item) => item.id)).toEqual([document]);
    expect(
      (await core.getLibrary()).assignments.find((each) => each.documentId === document)?.groupId,
    ).toBe(drafts.id);

    await expect(
      core.moveToFolder({ documentIds: [document], folderId: outside.id, wall: client.id }),
    ).rejects.toThrow(InvalidInputError);
  });

});
