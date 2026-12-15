import { mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  FRESH_BATCH_SIZE,
  mapWithConcurrency,
  repeatedNames,
  topmost,
} from "../../src/core/documents/batchFound";
import { fsWatchFolder, type WatchFolder } from "../../src/core/documents/watcher";
import {
  diffTreeSnapshots,
  nextSweepDelayMs,
  scanTreeSnapshot,
} from "../../src/core/documents/watchSweep";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  documentAt,
  linkAndProcess,
  sha256,
  waitForDocuments,
  writeSourceFile,
} from "../helpers/documents";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const silentWatch: WatchFolder = () => ({ close: () => undefined });

describe("watchSweep metadata snapshot and adaptive backoff (#4407)", () => {
  test("scanTreeSnapshot lists files, respects recursive and shouldSkip, and handles missing root", async () => {
    const root = await createSourceFolder();
    const top = await writeSourceFile(root, "top.md", "top text\n");
    const nested = await writeSourceFile(root, "Sub/nested.txt", "nested text\n");
    await writeSourceFile(root, "Ignored/skip.txt", "ignored text\n");
    const icloud = await writeSourceFile(root, ".Remote.pdf.icloud", "placeholder\n");
    let linkPath: string | null = null;
    try {
      linkPath = join(root, "link.md");
      await symlink(top, linkPath);
    } catch {
      linkPath = null;
    }

    const full = await scanTreeSnapshot(root, {
      recursive: true,
      shouldSkip: (rel) => rel === "Ignored" || rel.startsWith("Ignored/"),
      isCancelled: () => false,
    });
    expect(full).toBeInstanceOf(Map);
    if (!(full instanceof Map)) return;
    expect(full.has(top)).toBe(true);
    expect(full.has(nested)).toBe(true);
    expect(full.has(icloud)).toBe(true);
    expect([...full.keys()].some((path) => path.includes("Ignored"))).toBe(false);
    if (linkPath) expect(full.has(linkPath)).toBe(false);

    const shallow = await scanTreeSnapshot(root, {
      recursive: false,
      isCancelled: () => false,
    });
    expect(shallow).toBeInstanceOf(Map);
    if (!(shallow instanceof Map)) return;
    expect(shallow.has(top)).toBe(true);
    expect(shallow.has(nested)).toBe(false);

    const cancelled = await scanTreeSnapshot(root, {
      recursive: true,
      isCancelled: () => true,
    });
    expect(cancelled).toBe("cancelled");

    const gone = await scanTreeSnapshot(join(root, "does-not-exist"), {
      recursive: true,
      isCancelled: () => false,
    });
    expect(gone).toBe("gone");

    const fileAsRoot = await scanTreeSnapshot(top, {
      recursive: true,
      isCancelled: () => false,
    });
    expect(fileAsRoot).toBe("gone");
  });

  test("diffTreeSnapshots finds additions, edits, deletions, and renames", () => {
    const before = new Map<string, string>([
      ["/a.txt", "f:10:100"],
      ["/b.txt", "f:20:200"],
      ["/old.txt", "f:30:300"],
    ]);
    const after = new Map<string, string>([
      ["/a.txt", "f:10:100"],
      ["/b.txt", "f:25:250"],
      ["/new.txt", "f:30:300"],
      ["/added.txt", "f:5:400"],
    ]);
    expect(diffTreeSnapshots(before, after).sort()).toEqual([
      "/added.txt",
      "/b.txt",
      "/new.txt",
      "/old.txt",
    ]);
  });

  test("nextSweepDelayMs backs off when idle and scales with scan cost up to maxMs", () => {
    const base = { minMs: 1200, idleMs: 3000, maxMs: 60_000 };
    expect(nextSweepDelayMs(1, { ...base, idleStreak: 0 })).toBe(1200);
    expect(nextSweepDelayMs(1, { ...base, idleStreak: 1 })).toBe(2400);
    expect(nextSweepDelayMs(1, { ...base, idleStreak: 2 })).toBe(3000);
    expect(nextSweepDelayMs(120, { ...base, idleStreak: 0 })).toBe(6000);
    expect(nextSweepDelayMs(120, { ...base, idleStreak: 3 })).toBe(12_000);
    expect(nextSweepDelayMs(1000, { ...base, idleStreak: 3 })).toBe(60_000);
  });
});

describe("batchFound helpers (#4407)", () => {
  test("mapWithConcurrency enforces the limit and preserves input order", async () => {
    let active = 0;
    let peak = 0;
    const input = [4, 1, 3, 2, 5, 1, 2, 3];
    const results = await mapWithConcurrency(input, 3, async (value) => {
      active += 1;
      peak = Math.max(peak, active);
      await sleep(value * 5);
      active -= 1;
      return value * 10;
    });
    expect(peak).toBeLessThanOrEqual(3);
    expect(results).toEqual([40, 10, 30, 20, 50, 10, 20, 30]);
  });

  test("repeatedNames and topmost classify paths cleanly", () => {
    expect(repeatedNames(["/a/one.txt", "/b/two.txt", "/c/one.txt"])).toEqual(new Set(["one.txt"]));
    expect(topmost(["/root/a/b.txt", "/root", "/root/a", "/other/c.txt"]).sort()).toEqual([
      "/other/c.txt",
      "/root",
    ]);
  });
});

describe("Linked folder watcher reliability and safety net (#4407)", () => {
  // protects=20 files added rapidly and a file deleted with no edit before it are picked up without relying on the 2 s start-look fallback; fails_when=dropped OS events leave new files unseen or deleted files stuck available
  test("picks up 20 files added rapidly and a deletion with no prior edit (startLook disabled)", async () => {
    const folder = await createSourceFolder();
    const victim = await writeSourceFile(folder, "Sub/Victim.txt", "Initial victim content.\n");
    const core = startCore(await createTempDataFolder(), {
      linkedFolders: { watch: fsWatchFolder(30, 60_000) },
    });
    await linkAndProcess(core, folder);

    const addedPaths: string[] = [];
    for (let i = 0; i < 20; i++) {
      addedPaths.push(
        await writeSourceFile(folder, `Burst/File-${i}.txt`, `Burst note number ${i}.\n`),
      );
      await sleep(25);
    }

    await waitForDocuments(core, (docs) => {
      expect(docs).toHaveLength(21);
      for (const path of addedPaths) {
        expect(documentAt(docs, path)).toMatchObject({ status: "ready", fileStatus: "available" });
      }
    });

    await rm(victim);
    await waitForDocuments(core, (docs) => {
      expect(documentAt(docs, victim).fileStatus).toBe("missing");
    });
  });

  // protects=rename, edit in place, move in, move out, and pause/resume all hold with startLook disabled; fails_when=watcher misses any file lifecycle transition or processes files while paused
  test("follows rename, edit in place, move in, move out, and pause/resume", async () => {
    const folder = await createSourceFolder();
    const outside = await createSourceFolder();
    const original = await writeSourceFile(folder, "Original.txt", "Original stable body.\n");
    const movable = await writeSourceFile(folder, "Movable.txt", "Will move out of folder.\n");
    const standalone = await writeSourceFile(
      outside,
      "Standalone.txt",
      "Added on its own before moving in.\n",
    );

    const core = startCore(await createTempDataFolder(), {
      linkedFolders: { watch: fsWatchFolder(30, 60_000) },
    });
    const [standaloneDoc] = await addAndProcess(core, [standalone]);
    if (!standaloneDoc) throw new Error("Standalone document was not added.");
    const initialDocs = await linkAndProcess(core, folder);
    const originalDoc = documentAt(initialDocs, original);
    const tag = await core.createTag({ name: "KeepMe" });
    await core.addDocumentTag(originalDoc.id, tag.id);

    // Rename keeps Document id and Tags.
    const renamed = join(folder, "Renamed.txt");
    await rename(original, renamed);
    await waitForDocuments(core, (docs) => {
      expect(documentAt(docs, renamed)).toMatchObject({
        id: originalDoc.id,
        fileStatus: "available",
        tags: [expect.objectContaining({ tagId: tag.id })],
      });
    });

    // Edit in place indexes a new version.
    const editedBody = "Updated text in place after rename.\n";
    await writeSourceFile(folder, "Renamed.txt", editedBody);
    await waitForDocuments(core, (docs) => {
      expect(documentAt(docs, renamed)).toMatchObject({
        id: originalDoc.id,
        status: "ready",
        contentHash: sha256(editedBody),
      });
    });

    // Move standalone file into the Linked folder: preserves id and transfers ownership.
    const movedIn = join(folder, "Standalone.txt");
    await rename(standalone, movedIn);
    await waitForDocuments(core, (docs) => {
      const doc = documentAt(docs, movedIn);
      expect(doc.id).toBe(standaloneDoc.id);
      expect(doc.linkedFolderId).toBe(originalDoc.linkedFolderId);
      expect(doc.fileStatus).toBe("available");
    });

    // Move out of Linked folder: becomes missing.
    await rename(movable, join(outside, "MovedOut.txt"));
    await waitForDocuments(core, (docs) => {
      expect(documentAt(docs, movable).fileStatus).toBe("missing");
    });

    // Pause ignores disk changes until resumed.
    const [linked] = await core.listLinkedFolders();
    expect(linked).toBeDefined();
    if (!linked) return;
    await core.setLinkedFolderPaused(linked.id, true);
    const whilePaused = await writeSourceFile(folder, "PausedAdd.txt", "Added while paused.\n");
    await rm(renamed);
    await sleep(350);
    const duringPause = await core.listDocuments();
    expect(duringPause.find((d) => d.path === whilePaused)).toBeUndefined();
    expect(documentAt(duringPause, renamed).fileStatus).toBe("available");

    await core.setLinkedFolderPaused(linked.id, false);
    await waitForDocuments(core, (docs) => {
      expect(documentAt(docs, whilePaused)).toMatchObject({
        status: "ready",
        fileStatus: "available",
      });
      expect(documentAt(docs, renamed).fileStatus).toBe("missing");
    });
  });

  // protects=disconnecting and reconnecting a Linked folder root marks Documents unavailable (not missing) and recovers immediately on checkWatchedFolders; fails_when=Documents are marked missing or stay unavailable until the 5-minute retry
  test("marks Documents unavailable when the root vanishes and recovers on checkWatchedFolders", async () => {
    const parent = await createSourceFolder();
    const root = join(parent, "Drive");
    const parked = join(parent, "Drive-offline");
    await mkdir(root, { recursive: true });
    const docPath = await writeSourceFile(root, "Paper.txt", "Stored on an external volume.\n");

    const core = startCore(await createTempDataFolder(), {
      linkedFolders: { watch: fsWatchFolder(30, 60_000) },
    });
    await linkAndProcess(core, root);

    await rename(root, parked);
    await waitForDocuments(core, (docs) => {
      expect(documentAt(docs, docPath).fileStatus).toBe("unavailable");
    });

    await rename(parked, root);
    core.checkWatchedFolders();
    await waitForDocuments(core, (docs) => {
      expect(documentAt(docs, docPath).fileStatus).toBe("available");
    });
  });

  // protects=changes missed completely by a silent OS watcher are still found via checkWatchedFolders and systemAwake while paused folders stay untouched; fails_when=focus or wake does not reconcile missed changes
  test("checkWatchedFolders and systemAwake recover changes missed by a silent watcher", async () => {
    const activeDir = await createSourceFolder();
    const pausedDir = await createSourceFolder();
    const singleDir = await createSourceFolder();
    const activeSeed = await writeSourceFile(activeDir, "Active.txt", "Active initial.\n");
    await writeSourceFile(pausedDir, "Paused.txt", "Paused initial.\n");
    const singleFile = await writeSourceFile(singleDir, "Solo.txt", "Solo initial.\n");

    const core = startCore(await createTempDataFolder(), {
      linkedFolders: { watch: silentWatch },
    });
    await addAndProcess(core, [singleFile]);
    await linkAndProcess(core, activeDir);
    await linkAndProcess(core, pausedDir);
    const pausedFolder = (await core.listLinkedFolders()).find((f) => f.path === pausedDir);
    expect(pausedFolder).toBeDefined();
    if (!pausedFolder) return;
    await core.setLinkedFolderPaused(pausedFolder.id, true);

    // Missed changes across active Linked folder, paused Linked folder, and standalone file.
    const addedOnFocus = await writeSourceFile(activeDir, "MissedAdd.txt", "Added while silent.\n");
    await rm(activeSeed);
    const editedSolo = "Solo edited while watcher silent.\n";
    await writeSourceFile(singleDir, "Solo.txt", editedSolo);
    const pausedAdd = await writeSourceFile(pausedDir, "StillPaused.txt", "Must stay unseen.\n");

    core.checkWatchedFolders();
    await waitForDocuments(core, (docs) => {
      expect(documentAt(docs, addedOnFocus)).toMatchObject({
        status: "ready",
        fileStatus: "available",
      });
      expect(documentAt(docs, activeSeed).fileStatus).toBe("missing");
      expect(documentAt(docs, singleFile)).toMatchObject({
        status: "ready",
        contentHash: sha256(editedSolo),
      });
    });
    expect((await core.listDocuments()).find((d) => d.path === pausedAdd)).toBeUndefined();

    // Wake from sleep also runs the safety net.
    const addedOnWake = await writeSourceFile(activeDir, "MissedWake.txt", "Added during sleep.\n");
    core.systemAwake();
    await waitForDocuments(core, (docs) => {
      expect(documentAt(docs, addedOnWake)).toMatchObject({
        status: "ready",
        fileStatus: "available",
      });
    });
  });

  // protects=watcher catches rapid adds and a deletion while a large Linked folder is being linked and batched concurrently, and closing mid-scan does not throw; fails_when=concurrent initial scan starves watcher updates or throws database-is-not-open on close
  test("catches rapid adds and a deletion while a 150-file Linked folder is linked concurrently", async () => {
    const watched = await createSourceFolder();
    const bulk = await createSourceFolder();
    const victim = await writeSourceFile(watched, "Sub/Target.txt", "Target to delete.\n");
    await Promise.all(
      Array.from({ length: 150 }, (_, i) =>
        writeFile(join(bulk, `Bulk-${String(i).padStart(3, "0")}.txt`), `Bulk doc ${i}.\n`),
      ),
    );

    const core = startCore(await createTempDataFolder(), {
      linkedFolders: { watch: fsWatchFolder(30, 60_000) },
    });
    await linkAndProcess(core, watched);

    // Start linking the 150-file folder while adding 20 files and deleting one in the watched folder.
    const bulkLink = core.addLinkedFolder(bulk);
    const burstPaths: string[] = [];
    for (let i = 0; i < 20; i++) {
      burstPaths.push(await writeSourceFile(watched, `Load/Add-${i}.txt`, `Under load ${i}.\n`));
      await sleep(15);
    }
    await rm(victim);
    await bulkLink;

    await waitForDocuments(
      core,
      (docs) => {
        expect(documentAt(docs, victim).fileStatus).toBe("missing");
        for (const path of burstPaths) {
          expect(documentAt(docs, path)).toMatchObject({
            status: "ready",
            fileStatus: "available",
          });
        }
        expect(docs.filter((d) => d.path.startsWith(bulk))).toHaveLength(150);
      },
      30_000,
    );

    // Closing mid-scan exits cleanly without throwing.
    const closingCore = startCore(await createTempDataFolder(), {
      linkedFolders: { watch: fsWatchFolder(30, 60_000) },
    });
    const inFlight = closingCore.addLinkedFolder(bulk).catch(() => undefined);
    await sleep(10);
    await closingCore.close();
    await inFlight;
  }, 40_000);

  // protects=batched initial read of a 60-file Linked folder (not divisible by FRESH_BATCH_SIZE) flushes its final progress event at 60 of 60 without double-counting or stopping one batch short; fails_when=the last linkedFolders.changed event stops short of the total or inflates the file count mid-batch
  test("flushes final progress at 60 of 60 when batch size does not divide the file count", async () => {
    const fileCount = 60;
    expect(fileCount % FRESH_BATCH_SIZE).not.toBe(0);

    const folder = await createSourceFolder();
    await Promise.all(
      Array.from({ length: fileCount }, (_, i) =>
        writeFile(join(folder, `Batch-${String(i).padStart(3, "0")}.txt`), `Batch file ${i}.\n`),
      ),
    );

    const core = startCore(await createTempDataFolder(), {
      linkedFolders: { watch: fsWatchFolder(30, 60_000) },
    });
    const events: { status: string; files: number; indexed: number }[] = [];
    core.on("linkedFolders.changed", (folders) => {
      const match = folders.find((each) => each.path === folder);
      if (match) events.push({ status: match.status, ...match.progress });
    });

    await linkAndProcess(core, folder);

    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(event.files).toBeLessThanOrEqual(fileCount);
    }
    expect(events.at(-1)).toEqual({
      status: "watching",
      files: fileCount,
      indexed: fileCount,
    });
  });
});
