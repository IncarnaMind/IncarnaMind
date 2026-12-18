import { describe, expect, test, vi } from "vitest";
import type { Core } from "../../src/core";
import type { AssignmentState, DocumentGroupAssignment } from "../../src/core/api";
import { createTempDataFolder, enableBackgroundTaggingForTests, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { classifierModel } from "../helpers/library";

enableBackgroundTaggingForTests();

/** An assignment as a change carries it: its fields and the Document's tagging row. */
const stateOf = (item: DocumentGroupAssignment): AssignmentState => {
  const { documentId: _id, tagging, ...assignment } = item;
  return { assignment, tagging: tagging ?? null };
};

async function add(
  core: Core,
  name = "research.txt",
  text = "A research paper about membranes and water filtration.",
) {
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(await createTempDataFolder(), name, text),
  ]);
  if (!doc) throw new Error("No Document added.");
  return doc;
}
async function settled(core: Core, id: string, status = "classified") {
  return vi.waitFor(async () => {
    const item = (await core.getLibrary()).assignments.find((entry) => entry.documentId === id);
    expect(item?.status).toBe(status);
    return item;
  });
}
async function setup() {
  const dataDir = await createTempDataFolder();
  const fake = classifierModel();
  const specs: string[] = [];
  const core = startCore(dataDir, {
    createChatModel: (spec) => {
      specs.push(spec.modelId);
      return fake.model;
    },
  });
  const provider = await core.saveChatProvider({ kind: "ollama", modelId: "main-model" });
  const group = await core.createLibraryGroup({
    name: "Research",
    description: "Scientific research papers.",
  });
  await core.saveLibrarySettings({
    classifier: { kind: "chat", choice: { providerId: provider.id, modelId: "small-classifier" } },
    automatic: false,
  });
  return { core, dataDir, fake, group, specs };
}

describe("Library groups", () => {
  test("starter groups are selected, localised, editable and not duplicated", async () => {
    const core = startCore(await createTempDataFolder());
    expect((await core.getLibrary()).groups).toEqual([]);
    await core.updateSettings({ user: { language: "zh-CN" } });
    await core.addLibraryStarterGroups(["research", "finance"]);
    await core.addLibraryStarterGroups(["research"]);
    const groups = (await core.getLibrary()).groups;
    expect(groups.map((group) => group.name).sort()).toEqual(["研究论文", "财务"].sort());
    const first = groups[0];
    if (!first) throw new Error("No groups");
    await core.updateLibraryGroup(first.id, { name: "My work", description: "My projects" });
    await expect(core.createLibraryGroup({ name: " MY WORK ", description: "" })).rejects.toThrow(
      /already exists/,
    );
    await expect(core.addLibraryStarterGroups(["reports", "unknown"])).rejects.toThrow();
    expect((await core.getLibrary()).groups).toHaveLength(2);
  });

  // protects=Documents Undo puts back with no assignment (Organize hadn't finished with them) show nothing waiting or failed, and the next start doesn't organize them again; fails_when=a Document is left waiting or is organized again at start; no_claim=the Undo step's wording.
  test("a Document put back with no assignment isn't waiting, and isn't organized at the next start", async () => {
    const fake = classifierModel();
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { createChatModel: () => fake.model });
    await core.createLibraryGroup({ name: "Research", description: "Scientific research papers." });
    const first = await add(core, "one.txt", "A research paper about membranes.");
    const second = await add(core, "two.txt", "A research paper about water filtration.");
    const firstWaiting = await settled(core, first.id, "waiting");
    const secondWaiting = await settled(core, second.id, "waiting");
    const provider = await core.saveChatProvider({ kind: "ollama", modelId: "main-model" });
    await core.saveLibrarySettings({
      classifier: {
        kind: "chat",
        choice: { providerId: provider.id, modelId: "small-classifier" },
      },
      automatic: false,
    });
    await settled(core, first.id);
    await settled(core, second.id);
    expect(fake.calls).toHaveLength(2);

    const live = (await core.getLibrary()).assignments;
    for (const [id, was] of [
      [first.id, firstWaiting],
      [second.id, secondWaiting],
    ] as const) {
      const now = live.find((each) => each.documentId === id);
      if (!now) throw new Error("No assignment.");
      await core.restoreAssignment(
        id,
        { assignment: null, tagging: was?.tagging ?? null },
        stateOf(now),
      );
    }

    expect((await core.getLibrary()).assignments).toEqual([]);
    core.close();
    const restarted = startCore(dataDir, { createChatModel: () => fake.model });
    // Nothing is due, so no request comes: a short window for the ones a start would make.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(fake.calls).toHaveLength(2);
    expect((await restarted.getLibrary()).assignments).toEqual([]);
  });

  test("deleting a group leaves manually assigned Documents Unsorted and retains files", async () => {
    const { core, group } = await setup();
    const doc = await add(core);
    await core.assignDocumentGroup(doc.id, group.id);
    await core.deleteLibraryGroup(group.id);
    expect((await core.getLibrary()).assignments[0]).toMatchObject({
      groupId: null,
      source: "user",
    });
    expect(await core.listDocuments()).toHaveLength(1);
  });

  test("automatic classification works while search embeddings are unavailable", async () => {
    const fake = classifierModel();
    // The model's download never completes; extracted text must still be enough to classify.
    const core = startCore(await createTempDataFolder(), {
      createChatModel: () => fake.model,
      embeddingModelSource: {
        baseUrl: "http://127.0.0.1:1/",
        files: [{ path: "missing", sha256: "0".repeat(64), size: 1 }],
      },
    });
    const provider = await core.saveChatProvider({ kind: "ollama", modelId: "small" });
    // Embeddings are off by default: on, the Document waits for the model.
    await core.saveEmbeddingProvider({ kind: "built-in" });
    await core.createLibraryGroup({ name: "Research", description: "Scientific papers" });
    await core.saveLibrarySettings({
      classifier: { kind: "chat", choice: { providerId: provider.id, modelId: "small" } },
      automatic: true,
    });
    const { documents } = await core.addDocuments([
      await writeSourceFile(
        await createTempDataFolder(),
        "paper.txt",
        "Scientific research on filtration membranes.",
      ),
    ]);
    const id = documents[0]?.id;
    if (!id) throw new Error("No Document");
    await settled(core, id);
    expect((await core.listDocuments())[0]?.status).toBe("waiting-for-model");
    expect(fake.calls).toHaveLength(1);
  });
});

describe("A Folder's name is unique among the Folders in its place (#2425)", () => {
  test("two Folders in different Folders share a name, and two in one place do not", async () => {
    const core = startCore(await createTempDataFolder());
    const thesisA = await core.createLibraryGroup({ name: "Thesis A", description: "" });
    const thesisB = await core.createLibraryGroup({ name: "Thesis B", description: "" });
    const chapterA = await core.createLibraryGroup({
      name: "Chapter 1",
      description: "",
      parentId: thesisA.id,
    });
    const chapterB = await core.createLibraryGroup({
      name: "Chapter 1",
      description: "",
      parentId: thesisB.id,
    });
    expect(
      (await core.getLibrary()).groups
        .filter((each) => each.name === "Chapter 1")
        .map((each) => each.parentId)
        .sort(),
    ).toEqual([thesisA.id, thesisB.id].sort());
    await expect(
      core.createLibraryGroup({ name: " chapter 1 ", description: "", parentId: thesisA.id }),
    ).rejects.toThrow(/already exists/);
    // A Folder's own name is no clash with itself, and a name another branch has is free.
    await expect(
      core.updateLibraryGroup(chapterB.id, { name: "Chapter 1", description: "" }),
    ).resolves.toMatchObject({ name: "Chapter 1" });
    await expect(
      core.updateLibraryGroup(chapterB.id, { name: "Chapter 2", description: "" }),
    ).resolves.toMatchObject({ name: "Chapter 2" });
    expect(chapterA.id).not.toBe(chapterB.id);
  });

  test("a move that would make two Folders in one place share a name is refused before anything moves", async () => {
    const core = startCore(await createTempDataFolder());
    const thesisA = await core.createLibraryGroup({ name: "Thesis A", description: "" });
    const thesisB = await core.createLibraryGroup({ name: "Thesis B", description: "" });
    await core.createLibraryGroup({ name: "Chapter 1", description: "", parentId: thesisA.id });
    const chapterB = await core.createLibraryGroup({
      name: "Chapter 1",
      description: "",
      parentId: thesisB.id,
    });
    const notes = await core.createLibraryGroup({
      name: "Notes",
      description: "",
      parentId: thesisB.id,
    });
    // The fine move and the clashing one go together: neither happens.
    await expect(
      core.moveLibraryGroups([
        { id: notes.id, parentId: thesisA.id },
        { id: chapterB.id, parentId: thesisA.id },
      ]),
    ).rejects.toThrow(/already exists/);
    const groups = new Map((await core.getLibrary()).groups.map((each) => [each.id, each]));
    expect(groups.get(notes.id)?.parentId).toBe(thesisB.id);
    expect(groups.get(chapterB.id)?.parentId).toBe(thesisB.id);
    // A place without the name takes it.
    await expect(core.moveLibraryGroups([{ id: notes.id, parentId: thesisA.id }])).resolves.toEqual(
      [notes.id],
    );
    const other = await core.createLibraryGroup({ name: "Other", description: "" });
    await expect(
      core.moveLibraryGroups([{ id: chapterB.id, parentId: other.id }]),
    ).resolves.toEqual([chapterB.id]);
  });

  test("restoring keeps the rule: refused beside a Folder with its name, allowed where only another branch has it", async () => {
    const core = startCore(await createTempDataFolder());
    const thesisA = await core.createLibraryGroup({ name: "Thesis A", description: "" });
    const thesisB = await core.createLibraryGroup({ name: "Thesis B", description: "" });
    const gone = await core.createLibraryGroup({
      name: "Chapter 1",
      description: "",
      parentId: thesisA.id,
    });
    await core.deleteLibraryGroup(gone.id);
    // Free in its place again, so a new Folder takes it; the deleted one may not come back over it.
    await core.createLibraryGroup({ name: "Chapter 1", description: "", parentId: thesisA.id });
    await expect(core.restore([{ kind: "folder", id: gone.id }])).rejects.toThrow(
      /Rename it, then restore/,
    );
    expect((await core.getLibrary()).groups.find((each) => each.id === gone.id)).toBeUndefined();

    const comeBack = await core.createLibraryGroup({
      name: "Chapter 2",
      description: "",
      parentId: thesisA.id,
    });
    await core.deleteLibraryGroup(comeBack.id);
    await core.createLibraryGroup({ name: "Chapter 2", description: "", parentId: thesisB.id });
    await core.restore([{ kind: "folder", id: comeBack.id }]);
    expect((await core.getLibrary()).groups.find((each) => each.id === comeBack.id)?.parentId).toBe(
      thesisA.id,
    );
  });
});
