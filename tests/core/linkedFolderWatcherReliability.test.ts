import { spawn } from "node:child_process";
import { chmod, lstat, mkdir, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, test, vi } from "vitest";
import {
  FRESH_BATCH_SIZE,
  mapWithConcurrency,
  repeatedNames,
  topmost,
} from "../../src/core/documents/batchFound";
import { isInside, type StatIdentity, statIdentity } from "../../src/core/documents/files";
import { createUnreadableLogger } from "../../src/core/documents/libraryWatchers";
import { formatWatchWorkerExit, openOsWatch } from "../../src/core/documents/osWatch";
import { createResilientOsWatch } from "../../src/core/documents/osWatchRetry";
import { createSweepScheduler } from "../../src/core/documents/sweepScheduler";
import { fsWatchFolder, type WatchFolder } from "../../src/core/documents/watcher";
import {
  diffTreeSnapshots,
  scanChangedDirs,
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
import { seedDocumentTag, seedTag } from "../helpers/tags";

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
    expect(full.kind).toBe("ok");
    if (full.kind !== "ok") return;
    expect(full.snapshot.files.has(top)).toBe(true);
    expect(full.snapshot.files.has(nested)).toBe(true);
    expect(full.snapshot.files.has(icloud)).toBe(true);
    expect([...full.snapshot.files.keys()].some((path) => path.includes("Ignored"))).toBe(false);
    if (linkPath) expect(full.snapshot.files.has(linkPath)).toBe(false);

    const shallow = await scanTreeSnapshot(root, {
      recursive: false,
      isCancelled: () => false,
    });
    expect(shallow.kind).toBe("ok");
    if (shallow.kind !== "ok") return;
    expect(shallow.snapshot.files.has(top)).toBe(true);
    expect(shallow.snapshot.files.has(nested)).toBe(false);

    const cancelled = await scanTreeSnapshot(root, {
      recursive: true,
      isCancelled: () => true,
    });
    expect(cancelled).toEqual({ kind: "cancelled" });

    const gone = await scanTreeSnapshot(join(root, "does-not-exist"), {
      recursive: true,
      isCancelled: () => false,
    });
    expect(gone).toEqual({ kind: "gone" });

    const fileAsRoot = await scanTreeSnapshot(top, {
      recursive: true,
      isCancelled: () => false,
    });
    expect(fileAsRoot).toEqual({ kind: "gone" });
  });

  test("scanChangedDirs skips unchanged directories and catches additions and deletions", async () => {
    const root = await createSourceFolder();
    const keep = await writeSourceFile(root, "Keep.txt", "keep\n");
    const sub = join(root, "Sub");
    const victim = await writeSourceFile(root, "Sub/Victim.txt", "victim\n");

    // Age mtimes past HOT_DIR_MS so unchanged directories take the fast path.
    const oldTime = new Date(Date.now() - 10_000);
    await utimes(sub, oldTime, oldTime);
    await utimes(root, oldTime, oldTime);

    const base = await scanTreeSnapshot(root, { recursive: true, isCancelled: () => false });
    expect(base.kind).toBe("ok");
    if (base.kind !== "ok") return;

    const idle = await scanChangedDirs(root, base.snapshot, {
      recursive: true,
      isCancelled: () => false,
    });
    expect(idle).toEqual({ kind: "unchanged", unreadableDirs: [] });

    const added = await writeSourceFile(root, "Sub/Added.txt", "added\n");
    await rm(victim);
    const updated = await scanChangedDirs(root, base.snapshot, {
      recursive: true,
      isCancelled: () => false,
    });
    expect(updated.kind).toBe("ok");
    if (updated.kind !== "ok") return;
    expect(updated.snapshot.files.has(keep)).toBe(true);
    expect(updated.snapshot.files.has(added)).toBe(true);
    expect(updated.snapshot.files.has(victim)).toBe(false);
  });

  test("diffTreeSnapshots finds additions, edits, deletions, renames, and preserves unreadable subtrees", () => {
    const before = new Map<string, string>([
      ["/a.txt", "f:10:100"],
      ["/b.txt", "f:20:200"],
      ["/old.txt", "f:30:300"],
      ["/locked/secret.txt", "f:40:400"],
    ]);
    const after = new Map<string, string>([
      ["/a.txt", "f:10:100"],
      ["/b.txt", "f:25:250"],
      ["/new.txt", "f:30:300"],
      ["/added.txt", "f:5:400"],
    ]);
    expect(diffTreeSnapshots(before, after, ["/locked"]).sort()).toEqual([
      "/added.txt",
      "/b.txt",
      "/new.txt",
      "/old.txt",
    ]);
  });

  // protects=watchSweep file signatures include the file number so a same-size, preserved-mtime atomic replacement is detected; fails_when=fileSignature compares only size and mtime
  test("scanTreeSnapshot detects a same-size, preserved-mtime atomic replacement", async () => {
    const root = await createSourceFolder();
    const file = join(root, "report.md");
    const past = new Date(Date.now() - 60_000);
    await writeFile(file, "Revenue was $10 million.\n");
    await utimes(file, past, past);

    const first = await scanTreeSnapshot(root, { recursive: true, isCancelled: () => false });
    expect(first.kind).toBe("ok");
    if (first.kind !== "ok") return;

    const staging = join(root, ".staging.tmp");
    await writeFile(staging, "Revenue was $90 million.\n");
    await utimes(staging, past, past);
    await rename(staging, file);

    const second = await scanTreeSnapshot(root, { recursive: true, isCancelled: () => false });
    expect(second.kind).toBe("ok");
    if (second.kind !== "ok") return;
    expect(diffTreeSnapshots(first.snapshot.files, second.snapshot.files)).toEqual([file]);
  });
});

describe("shared sweepScheduler (#4407)", () => {
  // protects=ten focus checks within 2 s coalesce into one full round of sweeps across all watched folders without concurrent overlap; fails_when=repeated focus events run multiple redundant full sweeps
  test("coalesces ten rapid focus checks into one round and takes turns without overlap", async () => {
    const scheduler = createSweepScheduler({
      fullIdleFloorMs: 60_000,
      lightIdleRoundMs: 60_000,
      focusCoalesceMs: 2_500,
    });
    let inFlight = 0;
    let peakInFlight = 0;
    const fullCounts = [0, 0, 0];
    const tasks = fullCounts.map((_, index) => ({
      minSweepMs: 60_000,
      needsBaseline: () => false,
      consumeActivity: () => false,
      run: async (mode: "light" | "full") => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await sleep(15);
        if (mode === "full") fullCounts[index] = (fullCounts[index] ?? 0) + 1;
        inFlight -= 1;
        return { changed: false };
      },
    }));
    for (const task of tasks) scheduler.add(task);
    // Let the initial turn settle before testing focus coalescing.
    await sleep(80);
    fullCounts.fill(0);

    for (let i = 0; i < 10; i++) {
      scheduler.requestCheckNow();
      await sleep(10);
    }
    await sleep(120);
    for (const task of tasks) scheduler.remove(task);

    expect(peakInFlight).toBe(1);
    expect(fullCounts).toEqual([1, 1, 1]);
  });

  test("formatWatchWorkerExit includes folder count and error tag without leaking paths", () => {
    const err = Object.assign(new Error("EACCES: open '/Users/alice/Private/file.txt'"), {
      code: "EACCES",
    });
    const line = formatWatchWorkerExit(err, 4);
    expect(line).toContain("4 watched folder(s)");
    expect(line).toContain("EACCES");
    expect(line).not.toContain("/Users/alice");
    expect(formatWatchWorkerExit(new Error("exit:1"), 2)).toContain("exit:1");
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
      linkedFolders: { watch: fsWatchFolder(30, { lookMs: 60_000 }) },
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

    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, {
      linkedFolders: { watch: fsWatchFolder(30, { lookMs: 60_000 }) },
    });
    const [standaloneDoc] = await addAndProcess(core, [standalone]);
    if (!standaloneDoc) throw new Error("Standalone document was not added.");
    const initialDocs = await linkAndProcess(core, folder);
    const originalDoc = documentAt(initialDocs, original);
    const tag = seedTag(dataDir, { name: "KeepMe" });
    seedDocumentTag(dataDir, originalDoc.id, tag.id);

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
      linkedFolders: { watch: fsWatchFolder(30, { lookMs: 60_000 }) },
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
      linkedFolders: { watch: fsWatchFolder(30, { lookMs: 60_000 }) },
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
      linkedFolders: { watch: fsWatchFolder(30, { lookMs: 60_000 }) },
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
      linkedFolders: { watch: fsWatchFolder(30, { lookMs: 60_000 }) },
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

  // protects=chmod 000 on a Linked folder root never marks its Documents missing across idle sweeps, focus checks, or relaunch, logs once with folder id and code (no path), and chmod 755 restores all Documents with the same ids; fails_when=a failed readdir marks Documents missing
  test.skipIf(process.platform === "win32")(
    "unreadable root (chmod 000) never marks Documents missing across sweep, focus, and reopen; chmod 755 restores them with same ids",
    async () => {
      const root = await createSourceFolder();
      await Promise.all(
        Array.from({ length: 55 }, (_, i) =>
          writeFile(join(root, `Doc-${String(i).padStart(2, "0")}.txt`), `Unreadable test ${i}.\n`),
        ),
      );
      const dataDir = await createTempDataFolder();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      let core = startCore(dataDir, {
        linkedFolders: { watch: fsWatchFolder(300) },
      });
      try {
        const before = await linkAndProcess(core, root);
        expect(before).toHaveLength(55);
        const idsByPath = new Map(before.map((doc) => [doc.path, doc.id]));
        const [linked] = await core.listLinkedFolders();
        expect(linked).toBeDefined();
        if (!linked) return;

        await chmod(root, 0o000);

        // Idle for 3 s with nothing pressed: no Document becomes missing.
        await sleep(3_200);
        const afterIdle = await core.listDocuments();
        expect(afterIdle.filter((doc) => doc.fileStatus === "missing")).toHaveLength(0);

        // Focus check while unreadable: still no Document missing.
        core.checkWatchedFolders();
        await sleep(400);
        const afterFocus = await core.listDocuments();
        expect(afterFocus.filter((doc) => doc.fileStatus === "missing")).toHaveLength(0);

        // Close and reopen core while root is still chmod 000: goes unavailable, never missing.
        await core.close();
        core = startCore(dataDir, {
          linkedFolders: { watch: fsWatchFolder(300) },
        });
        await waitForDocuments(core, (docs) => {
          expect(docs).toHaveLength(55);
          expect(docs.every((doc) => doc.fileStatus === "unavailable")).toBe(true);
        });
        expect(
          (await core.listDocuments()).filter((doc) => doc.fileStatus === "missing"),
        ).toHaveLength(0);

        // Logged with folder id and EACCES code, never exposing the path.
        const matchingWarns = warn.mock.calls
          .map((args) => args.map(String).join(" "))
          .filter((line) => line.includes(linked.id) && line.includes("EACCES"));
        expect(matchingWarns.length).toBeGreaterThanOrEqual(1);
        for (const line of matchingWarns) expect(line).not.toContain(root);

        // Restoring permissions + focus check brings all 55 back with the exact same ids.
        await chmod(root, 0o755);
        core.checkWatchedFolders();
        await waitForDocuments(core, (docs) => {
          expect(docs).toHaveLength(55);
          expect(docs.every((doc) => doc.fileStatus === "available")).toBe(true);
          for (const doc of docs) expect(doc.id).toBe(idsByPath.get(doc.path));
        });
      } finally {
        await chmod(root, 0o755).catch(() => undefined);
        warn.mockRestore();
        core.close();
      }
    },
    30_000,
  );

  // protects=chmod 000 on a subfolder keeps its Documents in their state across sweep, focus, and reopen while sibling deletions still go missing; fails_when=an unreadable subfolder marks its Documents missing
  test.skipIf(process.platform === "win32")(
    "unreadable subfolder (chmod 000) keeps its Documents as they were while readable deletions still go missing",
    async () => {
      const root = await createSourceFolder();
      const lockedSub = join(root, "Locked");
      const openDoc = await writeSourceFile(root, "Open.txt", "Readable sibling.\n");
      const lockedDoc = await writeSourceFile(root, "Locked/Secret.txt", "Inside locked dir.\n");
      const dataDir = await createTempDataFolder();
      let core = startCore(dataDir, {
        linkedFolders: { watch: fsWatchFolder(30, { lookMs: 60_000 }) },
      });
      try {
        const before = await linkAndProcess(core, root);
        const lockedId = documentAt(before, lockedDoc).id;

        await chmod(lockedSub, 0o000);
        await rm(openDoc);
        core.checkWatchedFolders();

        await waitForDocuments(core, (docs) => {
          expect(documentAt(docs, openDoc).fileStatus).toBe("missing");
          expect(documentAt(docs, lockedDoc).fileStatus).toBe("available");
        });

        await core.close();
        core = startCore(dataDir, {
          linkedFolders: { watch: fsWatchFolder(30, { lookMs: 60_000 }) },
        });
        await sleep(400);
        const reopened = await core.listDocuments();
        expect(documentAt(reopened, lockedDoc)).toMatchObject({
          id: lockedId,
          fileStatus: "available",
        });
        expect(documentAt(reopened, openDoc).fileStatus).toBe("missing");

        await chmod(lockedSub, 0o755);
        await rm(lockedDoc);
        core.checkWatchedFolders();
        await waitForDocuments(core, (docs) => {
          expect(documentAt(docs, lockedDoc).fileStatus).toBe("missing");
        });
      } finally {
        await chmod(lockedSub, 0o755).catch(() => undefined);
        core.close();
      }
    },
    20_000,
  );

  // protects=closing a core that linked a folder with the default watcher does not leave a referenced worker or timer keeping the host Node process alive; fails_when=worker.unref() before listener registration or a parked worker hangs process exit after core.close()
  test("child Node process exits on its own after linking with the default watcher and closing core", async () => {
    const root = await createSourceFolder();
    await writeSourceFile(root, "One.txt", "Watched file.\n");
    const dataDir = await createTempDataFolder();
    const homeDir = join(dataDir, "home");
    const tempDir = join(dataDir, "temp");
    await mkdir(homeDir, { recursive: true });
    await mkdir(tempDir, { recursive: true });

    const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
    const loaderPath = join(repoRoot, "eval/ownAiLive/tsLoader.mjs");
    const importUrl = (rel: string) => JSON.stringify(pathToFileURL(join(repoRoot, rel)).href);
    const scriptPath = join(dataDir, "exit-check.mjs");
    const script = `
import { basename, join } from "node:path";
import { createCore } from ${importUrl("src/core/index.ts")};
import { createFakeEmbedder } from ${importUrl("src/core/embedding/fake.ts")};
import { createFakeCrossEncoder } from ${importUrl("src/core/reranking/fake.ts")};
import { scriptedLocalServers } from ${importUrl("src/core/providers/localServers.ts")};

const dataDir = process.env.INCARNAMIND_EXIT_DATA;
const folder = process.env.INCARNAMIND_EXIT_FOLDER;
const core = createCore({
  build: "tests",
  systemLanguages: () => ["en-US"],
  systemUserName: () => "Host",
  keychain: {
    protection: () => "os",
    allowPlainText: () => {},
    get: async () => null,
    set: async () => {},
    delete: async () => {},
  },
  browser: { open: async () => {} },
  processes: { spawn: async () => { throw new Error("unused"); } },
  createChatModel: () => { throw new Error("unused"); },
  localServers: scriptedLocalServers(),
  ollamaModels: { describe: async () => null, loaded: async () => null, running: async () => false },
  embedder: createFakeEmbedder(),
  embeddingModelSource: { baseUrl: "http://127.0.0.1/", files: [] },
  crossEncoder: createFakeCrossEncoder(),
  rerankingModelSource: { baseUrl: "http://127.0.0.1/", files: [] },
  modelDownloads: { fetch: async () => { throw new Error("no network"); }, copies: {} },
  paths: {
    dataDir,
    home: join(dataDir, "home"),
    documents: join(dataDir, "Documents"),
    tempDir: join(dataDir, "temp"),
  },
});
await core.addLinkedFolder(folder);
await new Promise((resolve) => setTimeout(resolve, 350));
process.on("beforeExit", () => console.log("BEFORE_EXIT"));
core.close();
console.log("CORE_CLOSED");
`;
    await writeFile(scriptPath, script, "utf8");

    const child = spawn(
      process.execPath,
      ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--import", loaderPath, scriptPath],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          HOME: homeDir,
          INCARNAMIND_EXIT_DATA: dataDir,
          INCARNAMIND_EXIT_FOLDER: root,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    let stdout = "";
    let stderr = "";
    let closedAt = 0;
    const exited = await new Promise<{
      timedOut: boolean;
      code: number | null;
      signal: string | null;
      afterCloseMs: number | null;
    }>((resolve) => {
      let exitTimer: ReturnType<typeof setTimeout> | undefined;
      const startupTimer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve({ timedOut: true, code: null, signal: "SIGKILL", afterCloseMs: null });
      }, 25_000);
      child.stdout?.on("data", (chunk) => {
        stdout += String(chunk);
        if (closedAt === 0 && stdout.includes("CORE_CLOSED")) {
          closedAt = Date.now();
          clearTimeout(startupTimer);
          exitTimer = setTimeout(() => {
            child.kill("SIGKILL");
            resolve({
              timedOut: true,
              code: null,
              signal: "SIGKILL",
              afterCloseMs: Date.now() - closedAt,
            });
          }, 15_000);
        }
      });
      child.stderr?.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.once("exit", (code, signal) => {
        clearTimeout(startupTimer);
        if (exitTimer) clearTimeout(exitTimer);
        resolve({
          timedOut: false,
          code,
          signal,
          afterCloseMs: closedAt ? Date.now() - closedAt : null,
        });
      });
    });

    expect(stdout, `stderr:\n${stderr}`).toContain("CORE_CLOSED");
    expect(stdout, `event loop never drained; stderr:\n${stderr}`).toContain("BEFORE_EXIT");
    expect(stderr).not.toContain("Folder-watch worker exited");
    expect(exited.timedOut, `child stayed alive after core.close(); stderr:\n${stderr}`).toBe(
      false,
    );
    expect(exited.code, `stderr:\n${stderr}`).toBe(0);
    expect(exited.signal).toBeNull();
  }, 45_000);

  // protects=Linux recursive_watch isolation and live recovery without sweep (#4407): when a watched root or subfolder turns chmod 000 on Linux, no uncaught exception reaches the core process, a sibling folder on the shared watch worker keeps delivering live OS events uninterrupted, and after chmod 755 + clean sweep the affected folder delivers live OS events again; fails_when=Linux recursive_watch throws uncaught EACCES, tears down sibling watches, or fails to re-arm live watching
  test.skipIf(process.platform !== "linux")(
    "Linux OS watch isolates chmod 000 on root and subfolder, keeps sibling live, and re-arms live after chmod 755",
    async () => {
      const first = await createSourceFolder();
      const second = await createSourceFolder();
      await writeSourceFile(first, "SeedA.txt", "First folder.\n");
      await writeSourceFile(first, "Locked/Inside.txt", "Nested file.\n");
      await writeSourceFile(second, "SeedB.txt", "Second folder.\n");
      const lockedSub = join(first, "Locked");

      const firstEvents: (string | null)[] = [];
      const firstUnreadable: string[] = [];
      const secondEvents: (string | null)[] = [];
      const secondErrors: unknown[] = [];
      let firstKnownUnreadable = false;

      const firstWatch = createResilientOsWatch({
        root: first,
        recursive: true,
        settleMs: 300,
        isClosed: () => false,
        isKnownUnreadable: () => firstKnownUnreadable,
        onEvent: (name) => firstEvents.push(name),
        onUnreadable: (code) => firstUnreadable.push(code),
        onProbeGone: () => undefined,
        onProbeUnreadable: (code) => {
          firstKnownUnreadable = true;
          firstUnreadable.push(code);
        },
      });
      firstWatch.arm();
      const closeSecond = openOsWatch(
        second,
        true,
        (name) => secondEvents.push(name),
        (err) => secondErrors.push(err),
      );

      try {
        await sleep(250);

        // 1. Root turns unreadable: faults only the first watch, sibling keeps live delivery.
        await chmod(first, 0o000);
        await vi.waitFor(
          () => {
            expect(firstWatch.isActive()).toBe(false);
            expect(firstUnreadable).toContain("EACCES");
          },
          { timeout: 5_000, interval: 50 },
        );

        await writeSourceFile(second, "LiveB.txt", "Delivered live on sibling.\n");
        await vi.waitFor(
          () => {
            expect(secondEvents.some((name) => name === null || name.includes("LiveB.txt"))).toBe(
              true,
            );
          },
          { timeout: 5_000, interval: 50 },
        );
        expect(secondErrors).toEqual([]);

        // 2. Root becomes readable again: clean sweep re-arms live OS watch on first without sweep.
        await chmod(first, 0o755);
        firstKnownUnreadable = false;
        const firstInfo = await lstat(first);
        firstWatch.onCleanSweep(`${firstInfo.dev}:${firstInfo.ino}`);
        expect(firstWatch.isActive()).toBe(true);
        await sleep(250);

        firstEvents.length = 0;
        await writeSourceFile(first, "LiveA.txt", "Live again after chmod 755.\n");
        await vi.waitFor(
          () => {
            expect(firstEvents.some((name) => name === null || name.includes("LiveA.txt"))).toBe(
              true,
            );
          },
          { timeout: 5_000, interval: 50 },
        );

        // 3. Subfolder turns unreadable: faults only first, sibling stays live, chmod 755 re-arms.
        await chmod(lockedSub, 0o000);
        await vi.waitFor(
          () => {
            expect(firstWatch.isActive()).toBe(false);
          },
          { timeout: 5_000, interval: 50 },
        );

        secondEvents.length = 0;
        await writeSourceFile(second, "LiveB2.txt", "Still live while subfolder locked.\n");
        await vi.waitFor(
          () => {
            expect(secondEvents.some((name) => name === null || name.includes("LiveB2.txt"))).toBe(
              true,
            );
          },
          { timeout: 5_000, interval: 50 },
        );
        expect(secondErrors).toEqual([]);

        await chmod(lockedSub, 0o755);
        firstKnownUnreadable = false;
        firstWatch.onCleanSweep(`${firstInfo.dev}:${firstInfo.ino}`);
        expect(firstWatch.isActive()).toBe(true);
        await sleep(250);

        firstEvents.length = 0;
        await writeSourceFile(first, "Locked/LiveSub.txt", "Live inside unlocked subfolder.\n");
        await vi.waitFor(
          () => {
            expect(firstEvents.some((name) => name === null || name.includes("LiveSub.txt"))).toBe(
              true,
            );
          },
          { timeout: 5_000, interval: 50 },
        );
      } finally {
        firstWatch.close();
        closeSecond();
        await chmod(lockedSub, 0o755).catch(() => undefined);
        await chmod(first, 0o755).catch(() => undefined);
      }
    },
    25_000,
  );

  // protects=two Linked folders when the first turns chmod 000 (#4407): no uncaught exception, the second still reports a new file live, the first never marks Documents missing, and after chmod 755 the first reports a new file live again; fails_when=unreadable root crashes the process, kills the sibling watch, or fails to re-arm live watching on recovery
  test.skipIf(process.platform === "win32")(
    "second Linked folder stays live while first is chmod 000, and first reports live again after chmod 755",
    async () => {
      const firstRoot = await createSourceFolder();
      const secondRoot = await createSourceFolder();
      const firstSeed = await writeSourceFile(firstRoot, "FirstSeed.txt", "First seed.\n");
      const secondSeed = await writeSourceFile(secondRoot, "SecondSeed.txt", "Second seed.\n");
      const dataDir = await createTempDataFolder();
      const core = startCore(dataDir, {
        linkedFolders: { watch: fsWatchFolder(30, { lookMs: 60_000 }) },
      });
      try {
        await linkAndProcess(core, firstRoot);
        await linkAndProcess(core, secondRoot);
        await sleep(250);

        await chmod(firstRoot, 0o000);
        await sleep(350);

        // Second folder keeps reporting new files live without calling checkWatchedFolders().
        const secondLive = await writeSourceFile(
          secondRoot,
          "LiveWhileFirstLocked.txt",
          "Live on second folder.\n",
        );
        await waitForDocuments(core, (docs) => {
          expect(documentAt(docs, secondSeed).fileStatus).toBe("available");
          expect(documentAt(docs, secondLive).status).toBe("ready");
          expect(documentAt(docs, firstSeed).fileStatus).not.toBe("missing");
        });

        // Restore first folder readability, recover via sweep, then verify live watch is back.
        await chmod(firstRoot, 0o755);
        core.checkWatchedFolders();
        await sleep(400);

        const firstLive = await writeSourceFile(
          firstRoot,
          "LiveAfterRecovery.txt",
          "Live again on first folder.\n",
        );
        await waitForDocuments(core, (docs) => {
          expect(documentAt(docs, firstSeed).fileStatus).toBe("available");
          expect(documentAt(docs, firstLive).status).toBe("ready");
        });
      } finally {
        await chmod(firstRoot, 0o755).catch(() => undefined);
        core.close();
      }
    },
    30_000,
  );

  // protects=unreadable subfolder inside a Linked folder on Linux/macOS (#4407): raises no uncaught exception, keeps sibling Linked folder live, avoids tight retry loops, keeps locked subfolder Documents available while catching sibling deletions via sweep, and restores live watching after chmod 755; fails_when=subfolder EACCES crashes, loops, or stops live watching after unlock
  test.skipIf(process.platform === "win32")(
    "subfolder turning chmod 000 keeps sibling folder live, avoids retry loops, and recovers live watch after chmod 755",
    async () => {
      const firstRoot = await createSourceFolder();
      const secondRoot = await createSourceFolder();
      const lockedSub = join(firstRoot, "Locked");
      const openDoc = await writeSourceFile(firstRoot, "Open.txt", "Open sibling.\n");
      const lockedDoc = await writeSourceFile(firstRoot, "Locked/Secret.txt", "Locked file.\n");
      await writeSourceFile(secondRoot, "Other.txt", "Other folder.\n");
      const dataDir = await createTempDataFolder();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const core = startCore(dataDir, {
        linkedFolders: { watch: fsWatchFolder(30, { lookMs: 60_000 }) },
      });
      try {
        await linkAndProcess(core, firstRoot);
        await linkAndProcess(core, secondRoot);
        await sleep(250);

        await chmod(lockedSub, 0o000);
        await sleep(350);

        // Sibling Linked folder keeps its live watch uninterrupted.
        const secondLive = await writeSourceFile(
          secondRoot,
          "LiveDuringSubfolderLock.txt",
          "Live sibling file.\n",
        );
        await waitForDocuments(core, (docs) => {
          expect(documentAt(docs, secondLive).status).toBe("ready");
        });

        // Readable sibling deletion in the affected folder is caught while locked subfolder stays available.
        await rm(openDoc);
        core.checkWatchedFolders();
        await waitForDocuments(core, (docs) => {
          expect(documentAt(docs, openDoc).fileStatus).toBe("missing");
          expect(documentAt(docs, lockedDoc).fileStatus).toBe("available");
        });

        // No worker exit and no tight retry warning spam while locked.
        await sleep(800);
        const warnings = warn.mock.calls.map((args) => args.map(String).join(" "));
        expect(warnings.filter((line) => line.includes("Folder-watch worker exited"))).toEqual([]);
        expect(warnings.filter((line) => line.includes("EACCES")).length).toBeLessThanOrEqual(1);

        // Unlock subfolder, let recovery sweep re-arm live OS watch, and verify live pickup inside it.
        await chmod(lockedSub, 0o755);
        core.checkWatchedFolders();
        await sleep(400);

        const recoveredLive = await writeSourceFile(
          firstRoot,
          "Locked/LiveAfterUnlock.txt",
          "Live inside recovered subfolder.\n",
        );
        await waitForDocuments(core, (docs) => {
          expect(documentAt(docs, recoveredLive).status).toBe("ready");
        });
      } finally {
        await chmod(lockedSub, 0o755).catch(() => undefined);
        warn.mockRestore();
        core.close();
      }
    },
    30_000,
  );

  // protects=replaced Linked folder root (#4407): moving away and recreating a watched folder raises no uncaught exception, updates Documents cleanly, and restores live watching on the replacement directory inode; fails_when=replacement throws or leaves OS watch pinned to the old inode
  test.skipIf(process.platform === "win32")(
    "replacing a watched Linked folder updates Documents and restores live watch on the new directory",
    async () => {
      const parent = await createSourceFolder();
      const root = join(parent, "Watched");
      const moved = join(parent, "WatchedOld");
      await mkdir(root, { recursive: true });
      const beforeDoc = await writeSourceFile(root, "Before.txt", "Before replace.\n");
      const dataDir = await createTempDataFolder();
      const core = startCore(dataDir, {
        linkedFolders: { watch: fsWatchFolder(30, { lookMs: 60_000 }) },
      });
      try {
        await linkAndProcess(core, root);
        await sleep(250);

        await rename(root, moved);
        await mkdir(root, { recursive: true });
        const afterReplace = await writeSourceFile(root, "AfterReplace.txt", "Replaced dir.\n");
        core.checkWatchedFolders();
        await waitForDocuments(core, (docs) => {
          expect(documentAt(docs, beforeDoc).fileStatus).toBe("missing");
          expect(documentAt(docs, afterReplace).status).toBe("ready");
        });

        await sleep(350);
        const liveInReplacement = await writeSourceFile(
          root,
          "LiveInReplacement.txt",
          "Live on replacement inode.\n",
        );
        await waitForDocuments(core, (docs) => {
          expect(documentAt(docs, liveInReplacement).status).toBe("ready");
        });
      } finally {
        core.close();
      }
    },
    30_000,
  );

  // protects=a Locate that lands while a batch of new files is staged leaves no Document at the old root and indexes the new root's files once (#4407); fails_when=ownerStillActive only checks existence and pause without checking that the stored root still matches owner.path
  test("Locate between batch staging and commit leaves no Document at the old root and keeps new root files once", async () => {
    const oldRoot = await createSourceFolder();
    const newRoot = await createSourceFolder();
    const dataDir = await createTempDataFolder();

    await writeSourceFile(oldRoot, "Anchor.md", "# Anchor\n\nShared anchor document.\n");
    await writeSourceFile(newRoot, "Anchor.md", "# Anchor\n\nShared anchor document.\n");
    await writeSourceFile(newRoot, "NewOne.md", "# New One\n\nOnly at relocated root.\n");
    await writeSourceFile(newRoot, "NewTwo.md", "# New Two\n\nSecond file at relocated root.\n");

    let gateArmed = false;
    let stagedCount = 0;
    const allStaged = Promise.withResolvers<void>();
    const releaseStaged = Promise.withResolvers<void>();
    const gatedStat: StatIdentity = async (path) => {
      if (gateArmed && basename(path).startsWith("Staged")) {
        stagedCount += 1;
        if (stagedCount === 3) allStaged.resolve();
        await releaseStaged.promise;
      }
      return statIdentity(path);
    };

    const core = startCore(dataDir, {
      linkedFolders: { watch: silentWatch, stat: gatedStat },
    });
    try {
      const linked = await core.addLinkedFolder(oldRoot);
      await core.reconcileDocuments();
      await waitForDocuments(core, (docs) => {
        expect(documentAt(docs, join(oldRoot, "Anchor.md")).status).toBe("ready");
      });

      await writeSourceFile(oldRoot, "Staged1.md", "# Staged 1\n\nOld root staged file 1.\n");
      await writeSourceFile(oldRoot, "Staged2.md", "# Staged 2\n\nOld root staged file 2.\n");
      await writeSourceFile(oldRoot, "Staged3.md", "# Staged 3\n\nOld root staged file 3.\n");

      gateArmed = true;
      const oldPass = core.reconcileDocuments();
      await allStaged.promise;

      const located = await core.locateLinkedFolder(linked.id, newRoot);
      expect(located.path).toBe(newRoot);

      releaseStaged.resolve();
      await oldPass;
      await core.reconcileDocuments();

      const expectedPaths = [
        join(newRoot, "Anchor.md"),
        join(newRoot, "NewOne.md"),
        join(newRoot, "NewTwo.md"),
      ].sort();
      const finalDocs = await waitForDocuments(core, (docs) => {
        const ofFolder = docs.filter((doc) => doc.linkedFolderId === linked.id);
        expect(ofFolder.map((doc) => doc.path).sort()).toEqual(expectedPaths);
        for (const doc of ofFolder) expect(doc.status).toBe("ready");
      });

      const ofFolder = finalDocs.filter((doc) => doc.linkedFolderId === linked.id);
      expect(ofFolder.some((doc) => isInside(oldRoot, doc.path))).toBe(false);
      expect(ofFolder.every((doc) => isInside(newRoot, doc.path))).toBe(true);
      expect(ofFolder).toHaveLength(3);
    } finally {
      releaseStaged.resolve();
      core.close();
    }
  });

  // protects=watch faults log 'could not watch folder' and listing failures log 'could not list folder', while a folder whose watch and listing fail with the same code logs only one line until recovery (#4407); fails_when=watch faults log 'could not list folder' or the same folder and code logs twice across watch and list kinds
  test("createUnreadableLogger distinguishes watch faults from listing failures and logs one line per folder and code", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const logger = createUnreadableLogger();
      // Pure watch failures (no listing failure) keep watch wording and deduplicate repeats.
      logger.log("lf-1", "ENOSPC", "watch");
      logger.log("lf-1", "ENOSPC", "watch");
      logger.log(null, "EMFILE", "watch");
      // Watch failure followed by listing failure for the same folder and code: one line total.
      logger.log("lf-both-w", "EACCES", "watch");
      logger.log("lf-both-w", "EACCES", "list");
      // Listing failure followed by watch failure for the same folder and code: one line total.
      logger.log("lf-both-l", "EACCES", "list");
      logger.log("lf-both-l", "EACCES", "watch");
      logger.log(null, "EPERM", "list");
      logger.log(null, "EPERM", "watch");

      const lines = warn.mock.calls.map((args) => args.map(String).join(" "));
      expect(lines).toEqual([
        "Linked folder lf-1: could not watch folder (ENOSPC).",
        "Watched folder: could not watch folder (EMFILE).",
        "Linked folder lf-both-w: could not watch folder (EACCES).",
        "Linked folder lf-both-l: could not list folder (EACCES).",
        "Watched folder: could not list folder (EPERM).",
      ]);

      // Once cleared, a returning fault logs again once (and still deduplicates across kinds).
      logger.clear("lf-both-w");
      logger.log("lf-both-w", "EACCES", "list");
      logger.log("lf-both-w", "EACCES", "watch");
      const afterClear = warn.mock.calls.slice(5).map((args) => args.map(String).join(" "));
      expect(afterClear).toEqual(["Linked folder lf-both-w: could not list folder (EACCES)."]);
    } finally {
      warn.mockRestore();
    }
  });
});
