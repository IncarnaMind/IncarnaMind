import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";
import { createSourceFolder, linkAndProcess, writeSourceFile } from "../helpers/documents";

test.each(["same path", "new path"])(
  "identical copies retain the expected Document for a %s",
  async (returnAt) => {
    const dataDir = await createTempDataFolder();
    const root = await createSourceFolder();
    const olderPath = await writeSourceFile(root, "z.md", "Identical content");
    const newerPath = await writeSourceFile(root, "a.md", "Identical content");
    const core = startCore(dataDir, {
      linkedFolders: { watch: () => ({ close: () => undefined }) },
    });
    try {
      const docs = await linkAndProcess(core, root);
      const older = docs.find((doc) => doc.path === olderPath);
      const newer = docs.find((doc) => doc.path === newerPath);
      if (!older || !newer) throw new Error("Both Documents should be indexed");
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        db.run("UPDATE documents SET created_at = ? WHERE id = ?", [
          "2020-01-01T00:00:00.000Z",
          older.id,
        ]);
        db.run("UPDATE documents SET created_at = ? WHERE id = ?", [
          "2021-01-01T00:00:00.000Z",
          newer.id,
        ]);
      } finally {
        db.close();
      }
      await rm(olderPath);
      await rm(newerPath);
      const returned = await writeSourceFile(
        root,
        returnAt === "same path" ? "a.md" : "b.md",
        "Identical content",
      );
      await core.reconcileDocuments();
      const after = await core.listDocuments();
      expect(after.find((doc) => doc.path === returned)?.id).toBe(
        returnAt === "same path" ? newer.id : older.id,
      );
    } finally {
      await core.close();
    }
  },
);
