import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore } from "../helpers/core";
import { createSourceFolder, linkAndProcess, writeSourceFile } from "../helpers/documents";

function setAges(dataDir: string, olderId: string, newerId: string): void {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    db.run("UPDATE documents SET created_at = ? WHERE id = ?", [
      "2020-01-01T00:00:00.000Z",
      olderId,
    ]);
    db.run("UPDATE documents SET created_at = ? WHERE id = ?", [
      "2021-01-01T00:00:00.000Z",
      newerId,
    ]);
  } finally {
    db.close();
  }
}

test.each(["x", "y"])(
  "renaming a folder keeps both identical Documents when %s is older",
  async (olderName) => {
    const dataDir = await createTempDataFolder();
    const root = await createSourceFolder();
    const x = await writeSourceFile(root, "old/x.md", "Identical content");
    const y = await writeSourceFile(root, "old/y.md", "Identical content");
    const core = startCore(dataDir, {
      linkedFolders: { watch: () => ({ close: () => undefined }) },
    });
    try {
      const docs = await linkAndProcess(core, root);
      const xDoc = docs.find((doc) => doc.path === x);
      const yDoc = docs.find((doc) => doc.path === y);
      if (!xDoc || !yDoc) throw new Error("Both Documents should be indexed");
      setAges(
        dataDir,
        olderName === "x" ? xDoc.id : yDoc.id,
        olderName === "x" ? yDoc.id : xDoc.id,
      );
      await rename(join(root, "old"), join(root, "new"));
      await core.reconcileDocuments();
      const after = await core.listDocuments();
      expect(after.find((doc) => doc.path === join(root, "new", "x.md"))?.id).toBe(xDoc.id);
      expect(after.find((doc) => doc.path === join(root, "new", "y.md"))?.id).toBe(yDoc.id);
    } finally {
      await core.close();
    }
  },
);

test.each([false, true])(
  "a copy returning under its own name keeps its Document (already missing: %s)",
  async (alreadyMissing) => {
    const dataDir = await createTempDataFolder();
    const root = await createSourceFolder();
    const x = await writeSourceFile(root, "old/x.md", "Identical content");
    const y = await writeSourceFile(root, "old/y.md", "Identical content");
    const core = startCore(dataDir, {
      linkedFolders: { watch: () => ({ close: () => undefined }) },
    });
    try {
      const docs = await linkAndProcess(core, root);
      const xDoc = docs.find((doc) => doc.path === x);
      const yDoc = docs.find((doc) => doc.path === y);
      if (!xDoc || !yDoc) throw new Error("Both Documents should be indexed");
      setAges(dataDir, xDoc.id, yDoc.id);
      await rm(x);
      await rm(y);
      if (alreadyMissing) await core.reconcileDocuments();
      const returned = await writeSourceFile(root, "new/y.md", "Identical content");
      await core.reconcileDocuments();
      const after = await core.listDocuments();
      expect(after.find((doc) => doc.path === returned)?.id).toBe(yDoc.id);
    } finally {
      await core.close();
    }
  },
);

test.each([false, true])(
  "equally old matching copies use ID to break a tie (already missing: %s)",
  async (alreadyMissing) => {
    const dataDir = await createTempDataFolder();
    const root = await createSourceFolder();
    const x = await writeSourceFile(root, "x.md", "Identical content");
    const y = await writeSourceFile(root, "y.md", "Identical content");
    const core = startCore(dataDir, {
      linkedFolders: { watch: () => ({ close: () => undefined }) },
    });
    try {
      const docs = await linkAndProcess(core, root);
      const xDoc = docs.find((doc) => doc.path === x);
      const yDoc = docs.find((doc) => doc.path === y);
      if (!xDoc || !yDoc) throw new Error("Both Documents should be indexed");
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        db.run("UPDATE documents SET created_at = ? WHERE id IN (?, ?)", [
          "2020-01-01T00:00:00.000Z",
          xDoc.id,
          yDoc.id,
        ]);
      } finally {
        db.close();
      }
      await rm(x);
      await rm(y);
      if (alreadyMissing) await core.reconcileDocuments();
      const returned = await writeSourceFile(root, "z.md", "Identical content");
      await core.reconcileDocuments();
      const after = await core.listDocuments();
      expect(after.find((doc) => doc.path === returned)?.id).toBe([xDoc.id, yDoc.id].sort()[0]);
    } finally {
      await core.close();
    }
  },
);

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
