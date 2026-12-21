import { describe, expect, test } from "vitest";
import type { Core } from "../../src/core";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";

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
async function setup() {
  const core = startCore(await createTempDataFolder());
  const group = await core.createLibraryGroup({
    name: "Research",
    description: "Scientific research papers.",
  });
  return { core, group };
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
