import { expect, it } from "vitest";
import { restoreLibraryCopy } from "../../src/main/libraryAside";
import { libraryCopiesIn, makeLibraryCopy } from "../../src/main/libraryCopyFiles";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

it.each([false, true])(
  "keeps a deleted Document's Folder when its deletion is earlier: %s",
  async (earlier) => {
    const dataDir = await createTempDataFolder();
    const clock = manualClock();
    const core = startCore(dataDir, { now: clock.now });
    const folder = await core.createLibraryGroup({ name: "Archive", description: "" });
    const [document] = await addAndProcess(core, [
      await writeSourceFile(await createSourceFolder(), "lease.txt", "The harbour lease."),
    ]);
    if (!document) throw new Error("No Document.");
    await core.assignDocumentGroup(document.id, folder.id);
    await core.deleteDocument(document.id);
    if (earlier) clock.advance(1_000);
    await core.deleteLibraryGroup(folder.id);
    expect((await core.listDeleted()).find((item) => item.id === document.id)?.groupId).toBe(
      folder.id,
    );
    expect(makeLibraryCopy(dataDir).outcome).toBe("made");
    const [copy] = libraryCopiesIn(dataDir);
    if (!copy) throw new Error("No copy.");
    await core.close();
    clock.advance(31 * 24 * 60 * 60 * 1000);
    restoreLibraryCopy(dataDir, copy, clock.now());
    const restored = startCore(dataDir, { now: clock.now });
    try {
      expect((await restored.listDeleted()).find((item) => item.id === document.id)?.groupId).toBe(
        folder.id,
      );
      await restored.restore([{ kind: "folder", id: folder.id }]);
      await restored.restore([{ kind: "document", id: document.id }]);
      expect(
        (await restored.getLibrary()).assignments.find((item) => item.documentId === document.id)
          ?.groupId,
      ).toBe(folder.id);
    } finally {
      await restored.close();
    }
  },
);
