/**
 * Case-only and Unicode-form renames in a Linked folder (macOS / Windows case-insensitive disks,
 * plus case-sensitive Linux preservation, pre-existing duplicate flip-flop prevention, and zero
 * extra stats on unchanged folders).
 */
import { mkdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import { openDatabase } from "../../src/core/storage";
import { createTempDataFolder, startCore, watchFoldersForReal } from "../helpers/core";
import {
  createSourceFolder,
  linkAndProcess,
  waitForDocuments,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";

watchFoldersForReal();

const STABLE = "The harbour keeps forty-two deepwater moorings ready every morning.";
const VOLATILE = "Revision one sets the daytime pilotage tariff at 120 silver coins.";
const UPDATED = "Revision two raises the daytime pilotage tariff to 240 gold coins.";

/** True if `dir` lives on a case-insensitive filesystem (e.g. macOS APFS default, Windows NTFS). */
async function isCaseInsensitive(dir: string): Promise<boolean> {
  const probe = join(dir, "CaseProbe.tmp");
  await writeFile(probe, "probe");
  try {
    await stat(join(dir, "caseprobe.tmp"));
    return true;
  } catch {
    return false;
  }
}

describe("case-only and Unicode-form renames in Linked folders", { timeout: 60_000 }, () => {
  // protects=case-only rename under the real watcher keeps one Document with its id, highlights, comments, Don't cite mark, and Folder placement; fails_when=a second available Document is inserted or the original flips missing
  test("case-only rename (ASCII and accented) keeps Document id, highlights, Don't cite, and Folder under the real watcher", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const asciiPath = await writeSourceFile(
      root,
      "Harbour Report.md",
      `# Harbour\n\n${STABLE}\n\n${VOLATILE}\n`,
    );
    const accentedPath = await writeSourceFile(
      root,
      `${"Café résumé".normalize("NFC")}.md`,
      `# Cafe\n\n${STABLE}\n`,
    );
    const core = startCore(dataDir);
    const docs = await linkAndProcess(core, root);
    const asciiDoc = docs.find((d) => d.name === "Harbour Report");
    const accentedDoc = docs.find((d) => d.name.normalize("NFC") === "Café résumé");
    if (!asciiDoc || !accentedDoc) throw new Error("Initial documents missing.");

    const other = await core.createLibraryGroup({ name: "Filed elsewhere", description: "" });
    await core.assignDocumentGroup(asciiDoc.id, other.id);
    await core.setNotCited(asciiDoc.id, true);
    const ann = await core.createAnnotation({
      documentId: asciiDoc.id,
      parts: [{ unit: null, text: STABLE }],
      colour: "yellow",
      note: "Keep this comment across case rename.",
    });

    const renamedAscii = join(root, "harbour report.md");
    // Also exercise Unicode NFC -> NFD form change alongside case change.
    const renamedAccented = join(root, `${"café résumé".normalize("NFD")}.md`);
    await rename(asciiPath, renamedAscii);
    await rename(accentedPath, renamedAccented);

    await waitForDocuments(
      core,
      (list) => {
        expect(list).toHaveLength(2);
        const foundAscii = list.find((d) => d.id === asciiDoc.id);
        const foundAccented = list.find((d) => d.id === accentedDoc.id);
        expect(foundAscii?.fileStatus).toBe("available");
        expect(foundAscii?.name).toBe("harbour report");
        expect(foundAccented?.fileStatus).toBe("available");
        expect(foundAccented?.name.normalize("NFC")).toBe("café résumé");
      },
      15_000,
    );

    // Full reconcile must not create duplicates or flip the original to missing.
    await core.reconcileDocuments();
    const after = await core.listDocuments();
    expect(after).toHaveLength(2);
    const kept = after.find((d) => d.id === asciiDoc.id);
    expect(kept?.fileStatus).toBe("available");
    expect(kept?.notCited).toBe(true);
    expect(kept?.name).toBe("harbour report");

    const library = await core.getLibrary();
    expect(library.assignments.find((a) => a.documentId === asciiDoc.id)?.groupId).toBe(other.id);

    const anns = await core.listAnnotations(asciiDoc.id);
    expect(anns).toMatchObject([
      { id: ann.id, note: "Keep this comment across case rename.", missing: false },
    ]);
  });

  // protects=a User-chosen custom Document name stays unchanged across a case-only file rename; fails_when=relocate overwrites the custom name with the new filename
  test("a User-chosen Document name stays unchanged when its file is renamed in case", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const original = await writeSourceFile(root, "Harbour Report.md", `# Harbour\n\n${STABLE}\n`);
    const core = startCore(dataDir, {
      linkedFolders: { watch: () => ({ close: () => undefined }) },
    });
    const [doc] = await linkAndProcess(core, root);
    if (!doc) throw new Error("Missing doc.");
    await core.renameDocument(doc.id, "Custom Contract Title");

    await rename(original, join(root, "harbour report.md"));
    await core.reconcileDocuments();

    const after = await core.listDocuments();
    expect(after).toHaveLength(1);
    expect(after[0]?.id).toBe(doc.id);
    expect(after[0]?.name).toBe("Custom Contract Title");
    expect(after[0]?.path?.endsWith("harbour report.md")).toBe(true);
  });

  // protects=a parent subfolder renamed only in case keeps every Document inside it under its original id and metadata; fails_when=documents under the renamed folder duplicate or go missing
  test("renaming a parent subfolder in case keeps its Documents and metadata", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    await writeSourceFile(root, "Reports/Q1/Summary.md", `# Summary\n\n${STABLE}\n`);
    const core = startCore(dataDir);
    const [doc] = await linkAndProcess(core, root);
    if (!doc) throw new Error("Missing doc.");
    await core.setNotCited(doc.id, true);
    await core.createAnnotation({
      documentId: doc.id,
      parts: [{ unit: null, text: STABLE }],
      colour: "pink",
      note: "Subfolder rename note",
    });

    await rename(join(root, "Reports"), join(root, "reports"));
    await waitForDocuments(
      core,
      (list) => {
        expect(list).toHaveLength(1);
        expect(list[0]?.id).toBe(doc.id);
        expect(list[0]?.fileStatus).toBe("available");
        expect(list[0]?.path).toBe(join(root, "reports", "Q1", "Summary.md"));
      },
      15_000,
    );
    await core.reconcileDocuments();
    const after = await core.listDocuments();
    expect(after).toHaveLength(1);
    expect(after[0]?.notCited).toBe(true);
    expect(await core.listAnnotations(doc.id)).toMatchObject([
      { note: "Subfolder rename note", missing: false },
    ]);
  });

  // protects=a case-only rename while the app is closed keeps the same Document when the app restarts; fails_when=startup reconcile creates a duplicate or marks the original missing
  test("case-only rename while the app is closed keeps the same Document on restart", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const original = await writeSourceFile(root, "Notes.md", `# Notes\n\n${STABLE}\n`);
    const first = startCore(dataDir, {
      linkedFolders: { watch: () => ({ close: () => undefined }) },
    });
    const [doc] = await linkAndProcess(first, root);
    if (!doc) throw new Error("Missing doc.");
    await first.setNotCited(doc.id, true);
    await first.close();

    await rename(original, join(root, "notes.md"));

    const second = startCore(dataDir, {
      linkedFolders: { watch: () => ({ close: () => undefined }) },
    });
    await second.reconcileDocuments();
    await waitForProcessing(
      second,
      (await second.listDocuments()).map((d) => d.id),
    );
    const after = await second.listDocuments();
    expect(after).toHaveLength(1);
    expect(after[0]?.id).toBe(doc.id);
    expect(after[0]?.name).toBe("notes");
    expect(after[0]?.notCited).toBe(true);
    expect(after[0]?.fileStatus).toBe("available");
  });

  // protects=a case-only rename combined with new file content keeps the same Document (matched by dev+ino) and re-indexes the new words; fails_when=a duplicate is created or new words are missed
  test("case-only rename plus edited content in one go keeps the same Document and indexes new words", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const original = await writeSourceFile(
      root,
      "Tariff.md",
      `# Tariff\n\n${STABLE}\n\n${VOLATILE}\n`,
    );
    const core = startCore(dataDir);
    const [doc] = await linkAndProcess(core, root);
    if (!doc) throw new Error("Missing doc.");
    await core.setNotCited(doc.id, true);
    const stableAnn = await core.createAnnotation({
      documentId: doc.id,
      parts: [{ unit: null, text: STABLE }],
      colour: "yellow",
    });
    const volatileAnn = await core.createAnnotation({
      documentId: doc.id,
      parts: [{ unit: null, text: VOLATILE }],
      colour: "purple",
    });

    const renamed = join(root, "tariff.md");
    await rename(original, renamed);
    await writeFile(renamed, `# Tariff\n\n${STABLE}\n\n${UPDATED}\n`, "utf8");
    await waitForDocuments(
      core,
      (list) => {
        expect(list).toHaveLength(1);
        expect(list[0]?.id).toBe(doc.id);
        expect(list[0]?.name).toBe("tariff");
        expect(list[0]?.status).toBe("ready");
        expect(list[0]?.contentHash).not.toBe(doc.contentHash);
      },
      15_000,
    );
    await core.reconcileDocuments();
    await waitForProcessing(core, [doc.id]);

    const after = await core.listDocuments();
    expect(after).toHaveLength(1);
    expect(after[0]?.id).toBe(doc.id);
    expect(after[0]?.name).toBe("tariff");
    expect(after[0]?.notCited).toBe(true);
    expect(after[0]?.contentHash).not.toBe(doc.contentHash);
    expect(await core.searchPassages("240 gold coins", { mode: "keyword" })).toHaveLength(1);
    const anns = await core.listAnnotations(doc.id);
    expect(anns.find((a) => a.id === stableAnn.id)?.missing).toBe(false);
    expect(anns.find((a) => a.id === volatileAnn.id)?.missing).toBe(true);
  });

  // protects=a file renamed twice before the watcher runs still maps to one Document with its original id; fails_when=the intermediate casing leaves a duplicate or loses the id
  test("a file renamed twice before the watcher runs keeps one Document", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const pathA = await writeSourceFile(root, "Alpha.md", `# Alpha\n\n${STABLE}\n`);
    const core = startCore(dataDir, {
      linkedFolders: { watch: () => ({ close: () => undefined }) },
    });
    const [doc] = await linkAndProcess(core, root);
    if (!doc) throw new Error("Missing doc.");

    // Rename Alpha.md -> alpha.md -> Alpha.md before any check runs.
    await rename(pathA, join(root, "alpha.md"));
    await rename(join(root, "alpha.md"), pathA);
    await core.reconcileDocuments();
    expect(await core.listDocuments()).toMatchObject([
      { id: doc.id, name: "Alpha", fileStatus: "available" },
    ]);

    // Rename Alpha.md -> Beta.md -> alpha.md before any check runs.
    await rename(pathA, join(root, "Beta.md"));
    await rename(join(root, "Beta.md"), join(root, "alpha.md"));
    await core.reconcileDocuments();
    expect(await core.listDocuments()).toMatchObject([
      { id: doc.id, name: "alpha", fileStatus: "available" },
    ]);
  });

  // protects=when file identity is 0 or unreadable, case-only rename matches only when bytes hash also equals; fails_when=different bytes merge without a valid identity or identical bytes duplicate
  test("with zero file identity (ino=0), case-only rename relocates when bytes match and does not merge different bytes", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const original = await writeSourceFile(root, "Ledger.md", `# Ledger\n\n${STABLE}\n`);
    const zeroStat = async () => ({ dev: 1n, ino: 0n, birthtimeNs: 0n });
    const core = startCore(dataDir, {
      linkedFolders: {
        watch: () => ({ close: () => undefined }),
        stat: zeroStat,
      },
    });
    const [doc] = await linkAndProcess(core, root);
    if (!doc) throw new Error("Missing doc.");

    // 1. Same bytes + case-only rename with ino=0 -> relocates in place.
    const lower = join(root, "ledger.md");
    await rename(original, lower);
    await core.reconcileDocuments();
    const afterSame = await core.listDocuments();
    expect(afterSame).toHaveLength(1);
    expect(afterSame[0]?.id).toBe(doc.id);
    expect(afterSame[0]?.name).toBe("ledger");

    // 2. Different bytes + case-only rename with ino=0 -> does NOT merge without identity or hash match.
    const upper = join(root, "LEDGER.md");
    await rename(lower, upper);
    await writeFile(upper, `# Completely different\n\n${UPDATED}\n`, "utf8");
    await core.reconcileDocuments();
    const afterDiff = await core.listDocuments();
    expect(afterDiff.find((d) => d.id === doc.id)?.fileStatus).toBe("missing");
    const replacement = afterDiff.find((d) => d.path === upper && d.fileStatus === "available");
    expect(replacement).toBeDefined();
    expect(replacement?.id).not.toBe(doc.id);
  });

  // protects=on a case-sensitive filesystem, A.txt and a.txt stay two distinct Documents; fails_when=case-folding merges two distinct files
  test("on a case-sensitive filesystem, A.txt and a.txt remain two distinct Documents", async (ctx) => {
    const root = await createSourceFolder();
    if (await isCaseInsensitive(root)) {
      ctx.skip("requires a case-sensitive filesystem");
      return;
    }
    const dataDir = await createTempDataFolder();
    await writeSourceFile(root, "A.txt", `Same copy: ${STABLE}\n`);
    await writeSourceFile(root, "a.txt", `Same copy: ${STABLE}\n`);
    await writeSourceFile(root, "B.txt", `Upper file: ${STABLE}\n`);
    await writeSourceFile(root, "b.txt", `Lower file: ${UPDATED}\n`);
    const core = startCore(dataDir, {
      linkedFolders: { watch: () => ({ close: () => undefined }) },
    });
    const docs = await linkAndProcess(core, root);
    expect(docs).toHaveLength(4);
    expect(docs.map((d) => d.name).sort()).toEqual(["A", "B", "a", "b"]);
    await core.reconcileDocuments();
    expect(await core.listDocuments()).toHaveLength(4);
  });

  // protects=a pre-existing duplicate pair (old casing + new casing from an older version) is never merged and never flip-flops back to available; fails_when=lstat on the old casing flips the missing row back to available
  test("pre-existing duplicate rows from an older version are not merged and stop flip-flopping", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const lowerPath = await writeSourceFile(root, "harbour.md", `# Harbour\n\n${STABLE}\n`);
    const core = startCore(dataDir, {
      linkedFolders: { watch: () => ({ close: () => undefined }) },
    });
    const [liveDoc] = await linkAndProcess(core, root);
    if (!liveDoc) throw new Error("Missing doc.");

    // Simulate an older version that left a second row with the old casing ("Harbour.md") beside "harbour.md".
    const oldId = "00000000-0000-4000-8000-000000000001";
    const oldPath = join(root, "Harbour.md");
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run(
        `INSERT INTO documents (
           id, name, path, kind, content_hash, size, status, file_status,
           source_kind, linked_folder_id, relative_path, file_mtime_ms,
           file_device, file_number, file_created_ns, created_at, updated_at
         )
         SELECT ?, 'Harbour', ?, kind, content_hash, size, status, 'missing',
                source_kind, linked_folder_id, 'Harbour.md', file_mtime_ms,
                file_device, file_number, file_created_ns, created_at, updated_at
         FROM documents WHERE id = ?`,
        [oldId, oldPath, liveDoc.id],
      );
    } finally {
      db.close();
    }

    // Reconcile and openDocumentFile on the old row must keep both rows (no merge) and keep oldId missing.
    await core.reconcileDocuments();
    await expect(core.openDocumentFile(oldId)).rejects.toThrow();
    const after = await core.listDocuments();
    expect(after).toHaveLength(2);
    expect(after.find((d) => d.id === liveDoc.id)?.fileStatus).toBe("available");
    expect(after.find((d) => d.id === oldId)?.fileStatus).toBe("missing");
    expect(after.find((d) => d.id === liveDoc.id)?.path).toBe(lowerPath);

    // Renaming the live file again keeps the live row following the file and leaves the old row missing.
    const upperPath = join(root, "HARBOUR.md");
    await rename(lowerPath, upperPath);
    await core.reconcileDocuments();
    const afterRename = await core.listDocuments();
    expect(afterRename).toHaveLength(2);
    expect(afterRename.find((d) => d.id === liveDoc.id)?.fileStatus).toBe("available");
    expect(afterRename.find((d) => d.id === liveDoc.id)?.path).toBe(upperPath);
    expect(afterRename.find((d) => d.id === oldId)?.fileStatus).toBe("missing");
  });

  // protects=reconciling a 5,000-file Linked folder with nothing changed performs 0 extra stat/identity calls; fails_when=case-alias checks stat every file on every pass
  test("reconciling a 5,000-file folder with nothing changed runs 0 extra identity stats", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const dir = join(root, "batch");
    await mkdir(dir, { recursive: true });
    const count = 5_000;
    const batchSize = 200;
    for (let start = 0; start < count; start += batchSize) {
      await Promise.all(
        Array.from({ length: Math.min(batchSize, count - start) }, (_, offset) => {
          const i = start + offset;
          return writeFile(join(dir, `doc-${String(i).padStart(4, "0")}.md`), `Note ${i}.\n`);
        }),
      );
    }

    let statCalls = 0;
    const core = startCore(dataDir, {
      linkedFolders: {
        watch: () => ({ close: () => undefined }),
        stat: async (p) => {
          statCalls += 1;
          return stat(p, { bigint: true });
        },
      },
    });
    await core.addLinkedFolder(root);
    await core.reconcileDocuments();
    expect((await core.listDocuments()).length).toBe(count);

    // Now reconcile again with nothing changed: extra stat calls must be exactly 0.
    statCalls = 0;
    await core.reconcileDocuments();
    expect(statCalls).toBe(0);
  }, 120_000);

  test("unlink, case-only or accented rename, and link again restores the original Document", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const asciiPath = await writeSourceFile(root, "Harbour.md", `# Harbour\n\n${STABLE}\n`);
    const accentedPath = await writeSourceFile(root, "Café.md", `# Café\n\n${VOLATILE}\n`);
    const core = startCore(dataDir, {
      linkedFolders: { watch: () => ({ close: () => undefined }) },
    });
    const docs = await linkAndProcess(core, root);
    const asciiDoc = docs.find((d) => d.name === "Harbour");
    const accentedDoc = docs.find((d) => d.name === "Café");
    if (!asciiDoc || !accentedDoc) throw new Error("Missing initial docs");
    await core.setNotCited(asciiDoc.id, true);
    await core.setNotCited(accentedDoc.id, true);

    const [folder] = await core.listLinkedFolders();
    if (!folder) throw new Error("Missing linked folder");
    await core.removeLinkedFolder(folder.id);

    await rename(asciiPath, join(root, "harbour.md"));
    await rename(accentedPath, join(root, "café.md"));

    await core.addLinkedFolder(root);
    await core.reconcileDocuments();
    const after = await core.listDocuments();
    expect(after).toHaveLength(2);
    expect(after.find((d) => d.id === asciiDoc.id)?.notCited).toBe(true);
    expect(after.find((d) => d.id === accentedDoc.id)?.notCited).toBe(true);
    await core.close();
  });

  test("case-only rename of a User-deleted file keeps the same file out, while a different file under another case comes in", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const originalPath = await writeSourceFile(root, "Harbour.md", `# Harbour\n\n${STABLE}\n`);
    const core = startCore(dataDir, {
      linkedFolders: { watch: () => ({ close: () => undefined }) },
    });
    const [initial] = await linkAndProcess(core, root);
    if (!initial) throw new Error("Missing initial doc");

    await core.deleteDocument(initial.id);
    expect(await core.listDocuments()).toHaveLength(0);

    // Same file renamed only in case stays out.
    const lowerPath = join(root, "harbour.md");
    await rename(originalPath, lowerPath);
    await core.reconcileDocuments();
    expect(await core.listDocuments()).toHaveLength(0);

    // Removing it and creating a brand-new different file in another case brings the new file in.
    await unlink(lowerPath);
    const freshPath = join(root, "HARBOUR.md");
    await writeFile(freshPath, `# Fresh Harbour\n\n${UPDATED}\n`, "utf8");
    await core.reconcileDocuments();
    const afterFresh = await core.listDocuments();
    expect(afterFresh).toHaveLength(1);
    expect(afterFresh[0]?.id).not.toBe(initial.id);
    await core.close();
  });

  test("on a case-sensitive filesystem, deleting A.md still allows a.md beside it to come in", async (ctx) => {
    const root = await createSourceFolder();
    if (await isCaseInsensitive(root)) {
      ctx.skip("requires a case-sensitive filesystem");
      return;
    }
    const dataDir = await createTempDataFolder();
    await writeSourceFile(root, "Harbour.md", `# Harbour\n\n${STABLE}\n`);
    const core = startCore(dataDir, {
      linkedFolders: { watch: () => ({ close: () => undefined }) },
    });
    const [initial] = await linkAndProcess(core, root);
    if (!initial) throw new Error("Missing initial doc");
    await core.deleteDocument(initial.id);
    expect(await core.listDocuments()).toHaveLength(0);

    await writeSourceFile(root, "harbour.md", `# Harbour\n\n${STABLE}\n`);
    await core.reconcileDocuments();
    const after = await core.listDocuments();
    expect(after).toHaveLength(1);
    expect(after[0]?.name).toBe("harbour");
    await core.close();
  });

  test("deleting, adding back by hand, then renaming only in case keeps the live Document available", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const at = await writeSourceFile(root, "Harbour.md", `# Harbour\n\n${STABLE}\n`);
    const core = startCore(dataDir, {
      linkedFolders: { watch: () => ({ close: () => undefined }) },
    });
    const [doc] = await linkAndProcess(core, root);
    if (!doc) throw new Error("Missing doc");
    await core.deleteDocument(doc.id);
    await core.reconcileDocuments();
    await core.addDocuments([at]);
    await core.reconcileDocuments();
    const afterReadd = await core.listDocuments();
    expect(afterReadd).toHaveLength(1);
    expect(afterReadd[0]?.fileStatus).toBe("available");

    const renamed = join(root, "harbour.md");
    await rename(at, renamed);
    await core.reconcileDocuments();
    const afterRename = await core.listDocuments();
    expect(afterRename).toHaveLength(1);
    expect(afterRename[0]?.fileStatus).toBe("available");
    expect(afterRename[0]?.path).toBe(renamed);
    await core.close();
  });

  test("deleting, adding back by hand, then renaming in accent form (with restarts) keeps the live Document available", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const nfcName = "Café.md".normalize("NFC");
    const nfdName = "Café.md".normalize("NFD");
    const at = await writeSourceFile(root, nfcName, `# Café\n\n${STABLE}\n`);
    const opts = { linkedFolders: { watch: () => ({ close: () => undefined }) } };

    const first = startCore(dataDir, opts);
    const [doc] = await linkAndProcess(first, root);
    if (!doc) throw new Error("Missing doc");
    await first.deleteDocument(doc.id);
    await first.reconcileDocuments();
    await first.close();

    const second = startCore(dataDir, opts);
    await second.addDocuments([at]);
    await second.reconcileDocuments();
    const afterReadd = await second.listDocuments();
    expect(afterReadd).toHaveLength(1);
    expect(afterReadd[0]?.fileStatus).toBe("available");
    await second.close();

    const renamed = join(root, nfdName);
    await rename(at, renamed);
    const third = startCore(dataDir, opts);
    await third.reconcileDocuments();
    const afterRename = await third.listDocuments();
    expect(afterRename).toHaveLength(1);
    expect(afterRename[0]?.fileStatus).toBe("available");
    await third.close();
  });
});
