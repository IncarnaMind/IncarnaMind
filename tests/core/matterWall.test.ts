import { describe, expect, test } from "vitest";
import type {  Document } from "../../src/core";
import { NO_SCOPE } from "../../src/shared/searchScope";
import {
  
  recordSearches,
  setUpWithDocuments,
  
} from "../helpers/citations";
import { startCore } from "../helpers/core";
import { type ModelCall, scriptedModel } from "../helpers/models";

const FILES = [
  { name: "Client A lease.txt", contents: "Termination notice: 90 days.\n" },
  { name: "Client B lease.txt", contents: "Termination notice: 30 days.\n" },
  { name: "Other lease.txt", contents: "Termination notice: 60 days.\n" },
];

async function setUp(
  behavior: Parameters<typeof scriptedModel>[0] = (call: ModelCall) => {
    if (call.results.length === 0)
      return { calls: [{ tool: "search_documents", input: { query: "notice" } }] };
    return { text: "Here is what your Documents say." };
  },
) {
  const { searches, answerSearch } = recordSearches();
  const model = scriptedModel(behavior);
  const setup = await setUpWithDocuments(model, FILES, { answerSearch });
  const clientA = await setup.core.createLibraryGroup({ name: "Client A", description: "" });
  const clientB = await setup.core.createLibraryGroup({ name: "Client B", description: "" });
  const otherFolder = await setup.core.createLibraryGroup({ name: "Other work", description: "" });
  const documentA = setup.documents.find((each) => each.name.includes("Client A")) as Document;
  const documentB = setup.documents.find((each) => each.name.includes("Client B")) as Document;
  const otherDocument = setup.documents.find((each) =>
    each.name.includes("Other lease"),
  ) as Document;
  await setup.core.assignDocumentGroup(documentA.id, clientA.id);
  await setup.core.assignDocumentGroup(documentB.id, clientB.id);
  await setup.core.assignDocumentGroup(otherDocument.id, otherFolder.id);
  await setup.core.moveToFolder({ mindIds: [setup.mind.id], folderId: clientA.id });
  const noteB = await setup.core.createMind({ title: "Client B note", folderId: clientB.id });
  const looseMind = await setup.core.createMind({ title: "Outside note" });
  return {
    ...setup,
    model,
    searches,
    clientA,
    clientB,
    otherFolder,
    documentA,
    documentB,
    otherDocument,
    noteB,
    looseMind,
  };
}


describe("A Folder that keeps its work inside it", () => {










  test("leaves both walled Folders out of an outside Note's All Documents scope", async () => {
    const { core, clientA, clientB } = await setUp();
    for (const folder of [clientA, clientB]) {
      await core.updateLibraryGroup(folder.id, {
        name: folder.name,
        description: folder.description,
        keepInside: true,
      });
    }

    expect(await core.countScopeDocuments(NO_SCOPE)).toBe(1);
  });



  test("keeps the wall after a restart", async () => {
    const { core, dataDir, clientA } = await setUp();
    await core.updateLibraryGroup(clientA.id, {
      name: clientA.name,
      description: clientA.description,
      keepInside: true,
    });
    core.close();

    const restarted = startCore(dataDir);
    expect(
      (await restarted.getLibrary()).groups.find((group) => group.id === clientA.id)?.keepInside,
    ).toBe(true);
    restarted.close();
  });

  test("restores a Folder's wall with the Folder", async () => {
    const { core, clientA } = await setUp();
    await core.updateLibraryGroup(clientA.id, {
      name: clientA.name,
      description: clientA.description,
      keepInside: true,
    });
    await core.deleteLibraryGroup(clientA.id);
    await core.restore([{ kind: "folder", id: clientA.id }]);
    expect(
      (await core.getLibrary()).groups.find((each) => each.id === clientA.id)?.keepInside,
    ).toBe(true);
  });
});
