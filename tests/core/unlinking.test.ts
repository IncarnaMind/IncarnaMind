import { describe, expect, test } from "vitest";
import {   startCore } from "../helpers/core";
import {
  createSourceFolder,
  
  linkAndProcess,
  writeSourceFile,
} from "../helpers/documents";

/*
 * Unlinking a Linked folder takes its Documents out of the index, but keeps
 * the stored text of the Units its Citations point to, so the Citations that
 * quote them stay checkable.
 */






describe("Unlinking a folder keeps the text its Citations quote", { timeout: 30_000 }, () => {



  test("unlinking a Linked folder that merged an inner one removes both empty Folders, while keeping them when a Note stays", async () => {
    const dataDir = await createSourceFolder();
    const root = await createSourceFolder();
    const inner = `${root}/Inner`;
    await writeSourceFile(root, "Teaser.md", "# Teaser\n\nHarbour summary.\n");
    await writeSourceFile(inner, "Memo.md", "# Memo\n\nInner memo.\n");
    const core = startCore(dataDir);
    try {
      await linkAndProcess(core, inner);
      await linkAndProcess(core, root);
      const [linked] = await core.listLinkedFolders();
      if (!linked) throw new Error("Expected merged linked folder.");
      expect((await core.getLibrary()).groups).toHaveLength(2);

      await core.removeLinkedFolder(linked.id);
      expect((await core.getLibrary()).groups).toEqual([]);

      // When the nested Folder holds a Note, unlinking keeps the hierarchy that holds it.
      await linkAndProcess(core, inner);
      await linkAndProcess(core, root);
      const groupsBefore = (await core.getLibrary()).groups;
      const innerGroup = groupsBefore.find((group) => group.parentId !== null);
      if (!innerGroup) throw new Error("Expected nested Folder for Inner.");
      await core.createMind({ title: "Kept note", folderId: innerGroup.id });
      const [relinked] = await core.listLinkedFolders();
      if (!relinked) throw new Error("Expected relinked folder.");

      await core.removeLinkedFolder(relinked.id);
      expect((await core.getLibrary()).groups.map((group) => group.id)).toContain(innerGroup.id);
      expect((await core.getLibrary()).groups).toHaveLength(2);
    } finally {
      core.close();
    }
  });
});
