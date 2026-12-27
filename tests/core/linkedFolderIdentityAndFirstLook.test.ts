/**
 * Regression tests for two faults surfaced by the random Linked-folder walk:
 * 1. Equal-content files renamed in the same scan (e.g. while closed) must keep their own
 *    Document by disk identity (dev + ino + birth time) regardless of scan order.
 * 2. The watcher's first look (`startLook`) must leave its own snapshot in step with what the
 *    Library indexed so a file deleted right after the first look is caught by the next sweep.
 */
import {
  chmod,
  copyFile,
  link,
  mkdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Core } from "../../src/core";
import { walkLinkedFolderParts } from "../../src/core/documents/linkedFolderWalk";
import { fsWatchFolder } from "../../src/core/documents/watcher";
import { scanTreeSnapshot } from "../../src/core/documents/watchSweep";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  createSourceFolder,
  linkAndProcess,
  waitForDocuments,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";

const SAME_BODY = "# Shared Schedule\n\nForty-two deepwater moorings remain open every morning.\n";
const SMALL_BODY = "ok\n";
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function noWatchCore(
  dataDir: string,
  extra?: Parameters<typeof startCore>[1],
): ReturnType<typeof startCore> {
  return startCore(dataDir, {
    ...extra,
    linkedFolders: {
      watch: () => ({ close: () => undefined }),
      ...extra?.linkedFolders,
    },
  });
}

async function docByRel(core: Core, root: string, rel: string) {
  const full = join(root, ...rel.split("/"));
  const list = await core.listDocuments();
  return list.find((d) => d.path === full);
}

describe("equal-content files keep their own Document by disk identity", {
  timeout: 60_000,
}, () => {
  // protects=two equal-content files renamed while closed keep their own Document id, highlights, and Don't cite regardless of scan order; fails_when=movedDocument matches by content_hash before disk identity and swaps them
  test("two equal files both renamed while closed keep their own Documents in any rename order", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const pathA = await writeSourceFile(root, "alpha.md", SAME_BODY);
    const first = noWatchCore(dataDir);
    await linkAndProcess(first, root);
    await sleep(30);
    const pathB = await writeSourceFile(root, "beta.md", SAME_BODY);
    await first.reconcileDocuments();
    await waitForProcessing(
      first,
      (await first.listDocuments()).map((d) => d.id),
    );
    const docA = await docByRel(first, root, "alpha.md");
    const docB = await docByRel(first, root, "beta.md");
    if (!docA || !docB) throw new Error("Missing initial documents.");
    await first.setNotCited(docA.id, true);
    await first.createAnnotation({
      documentId: docA.id,
      parts: [{ unit: null, text: "Forty-two deepwater moorings" }],
      colour: "yellow",
      note: "Only on alpha",
    });
    await first.close();

    // Rename alpha -> zulu.md (sorts AFTER aaron.md) and beta -> aaron.md so content-only order would swap them.
    await rename(pathA, join(root, "zulu.md"));
    await rename(pathB, join(root, "aaron.md"));

    const second = noWatchCore(dataDir);
    await second.reconcileDocuments();
    const zulu = await docByRel(second, root, "zulu.md");
    const aaron = await docByRel(second, root, "aaron.md");
    expect(zulu?.id).toBe(docA.id);
    expect(zulu?.notCited).toBe(true);
    expect(aaron?.id).toBe(docB.id);
    expect(aaron?.notCited).toBe(false);
    expect(await second.listAnnotations(docA.id)).toMatchObject([{ note: "Only on alpha" }]);
    expect(await second.listAnnotations(docB.id)).toEqual([]);
  });

  // protects=swapping the basenames of two equal-content files into another subfolder matches each file by disk identity rather than basename; fails_when=byNameAndAge overrides disk identity
  test("two equal files with names swapped across a move follow their disk identity, not basename", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const pathA = await writeSourceFile(root, "from/A.md", SAME_BODY);
    const pathB = await writeSourceFile(root, "from/B.md", SAME_BODY);

    const first = noWatchCore(dataDir);
    await linkAndProcess(first, root);
    const docA = await docByRel(first, root, "from/A.md");
    const docB = await docByRel(first, root, "from/B.md");
    if (!docA || !docB) throw new Error("Missing initial documents.");
    await first.close();

    await mkdir(join(root, "to"), { recursive: true });
    await rename(pathA, join(root, "to", "B.md"));
    await rename(pathB, join(root, "to", "A.md"));

    const second = noWatchCore(dataDir);
    await second.reconcileDocuments();
    expect((await docByRel(second, root, "to/B.md"))?.id).toBe(docA.id);
    expect((await docByRel(second, root, "to/A.md"))?.id).toBe(docB.id);
  });

  // protects=when one of two equal-content files is deleted and the other is renamed, the renamed file keeps its own Document and the deleted one goes missing; fails_when=the renamed file takes the older deleted Document
  test("one equal file deleted and the other renamed keeps the renamed file's own Document", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const pathA = await writeSourceFile(root, "first.md", SAME_BODY);
    const pathB = await writeSourceFile(root, "second.md", SAME_BODY);

    const first = noWatchCore(dataDir);
    await linkAndProcess(first, root);
    const docA = await docByRel(first, root, "first.md");
    const docB = await docByRel(first, root, "second.md");
    if (!docA || !docB) throw new Error("Missing initial documents.");
    await first.close();

    // Delete the older file (first.md) and rename the newer one (second.md -> renamed.md).
    await rm(pathA);
    await rename(pathB, join(root, "renamed.md"));

    const second = noWatchCore(dataDir);
    await second.reconcileDocuments();
    const list = await second.listDocuments();
    expect(list.find((d) => d.id === docA.id)?.fileStatus).toBe("missing");
    const kept = list.find((d) => d.id === docB.id);
    expect(kept?.fileStatus).toBe("available");
    expect(kept?.path).toBe(join(root, "renamed.md"));
  });

  // protects=when an existing file is renamed and a fresh equal-content copy is created in the same scan, the fresh copy cannot steal the renamed file's Document even when it sorts first; fails_when=copy claims the gone Document before the renamed file is matched
  test("one file renamed and a fresh copy made in the same scan keeps the original Document on the renamed file", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const original = await writeSourceFile(root, "contract.md", SAME_BODY);

    const first = noWatchCore(dataDir);
    await linkAndProcess(first, root);
    const doc = await docByRel(first, root, "contract.md");
    if (!doc) throw new Error("Missing initial document.");
    await first.setNotCited(doc.id, true);
    await first.close();

    // Rename original -> z-renamed.md, then create a fresh copy aa-copy.md (newer mtime AND earlier name!).
    const renamed = join(root, "z-renamed.md");
    await rename(original, renamed);
    await sleep(25);
    const freshCopy = join(root, "aa-copy.md");
    await copyFile(renamed, freshCopy);

    const second = noWatchCore(dataDir);
    await second.reconcileDocuments();
    await waitForProcessing(
      second,
      (await second.listDocuments()).map((d) => d.id),
    );
    const afterRenamed = await docByRel(second, root, "z-renamed.md");
    const afterCopy = await docByRel(second, root, "aa-copy.md");
    expect(afterRenamed?.id).toBe(doc.id);
    expect(afterRenamed?.notCited).toBe(true);
    expect(afterCopy).toBeDefined();
    expect(afterCopy?.id).not.toBe(doc.id);
    expect(afterCopy?.notCited).toBe(false);
  });

  // protects=three equal-content files renamed in one scan each keep their own Document; fails_when=any two swap
  test("three equal files renamed while closed each keep their own Document", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const p1 = await writeSourceFile(root, "one.md", SAME_BODY);
    const p2 = await writeSourceFile(root, "two.md", SAME_BODY);
    const p3 = await writeSourceFile(root, "three.md", SAME_BODY);

    const first = noWatchCore(dataDir);
    await linkAndProcess(first, root);
    const d1 = await docByRel(first, root, "one.md");
    const d2 = await docByRel(first, root, "two.md");
    const d3 = await docByRel(first, root, "three.md");
    if (!d1 || !d2 || !d3) throw new Error("Missing initial documents.");
    await first.close();

    await rename(p1, join(root, "c-moved.md"));
    await rename(p2, join(root, "a-moved.md"));
    await rename(p3, join(root, "b-moved.md"));

    const second = noWatchCore(dataDir);
    await second.reconcileDocuments();
    expect((await docByRel(second, root, "c-moved.md"))?.id).toBe(d1.id);
    expect((await docByRel(second, root, "a-moved.md"))?.id).toBe(d2.id);
    expect((await docByRel(second, root, "b-moved.md"))?.id).toBe(d3.id);
  });

  // protects=empty files and equal small files renamed while closed each keep their own Document; fails_when=empty or tiny identical files swap ids
  test("empty files and equal small files renamed while closed keep their own Documents", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const e1 = await writeSourceFile(root, "empty-1.txt", "");
    const e2 = await writeSourceFile(root, "empty-2.txt", "");
    const s1 = await writeSourceFile(root, "small-1.txt", SMALL_BODY);
    const s2 = await writeSourceFile(root, "small-2.txt", SMALL_BODY);

    const first = noWatchCore(dataDir);
    await first.addLinkedFolder(root);
    await first.reconcileDocuments();
    const de1 = await docByRel(first, root, "empty-1.txt");
    const de2 = await docByRel(first, root, "empty-2.txt");
    const ds1 = await docByRel(first, root, "small-1.txt");
    const ds2 = await docByRel(first, root, "small-2.txt");
    if (!de1 || !de2 || !ds1 || !ds2) throw new Error("Missing initial documents.");
    await first.close();

    await rename(e1, join(root, "z-empty.txt"));
    await rename(e2, join(root, "a-empty.txt"));
    await rename(s1, join(root, "z-small.txt"));
    await rename(s2, join(root, "a-small.txt"));

    const second = noWatchCore(dataDir);
    await second.reconcileDocuments();
    expect((await docByRel(second, root, "z-empty.txt"))?.id).toBe(de1.id);
    expect((await docByRel(second, root, "a-empty.txt"))?.id).toBe(de2.id);
    expect((await docByRel(second, root, "z-small.txt"))?.id).toBe(ds1.id);
    expect((await docByRel(second, root, "a-small.txt"))?.id).toBe(ds2.id);
  });

  // protects=when a disk moves to a new device or gives no usable identity, equal-content moves fall back cleanly to today's content/name matching; fails_when=new device or zero ino prevents relocation
  test("disk moved to another device and zero-inode disk fall back cleanly to content matching", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const pA = await writeSourceFile(root, "alpha.md", SAME_BODY);
    const pB = await writeSourceFile(root, "beta.md", SAME_BODY);

    const first = noWatchCore(dataDir);
    await linkAndProcess(first, root);
    const docA = await docByRel(first, root, "alpha.md");
    const docB = await docByRel(first, root, "beta.md");
    if (!docA || !docB) throw new Error("Missing initial documents.");
    await first.close();

    await mkdir(join(root, "moved"), { recursive: true });
    await rename(pA, join(root, "moved", "alpha.md"));
    await rename(pB, join(root, "moved", "beta.md"));

    // Simulate every file having a brand-new device number (e.g. copied to another drive).
    const shiftedStat = async (p: string) => {
      const info = await stat(p, { bigint: true });
      return { dev: info.dev + 9_999n, ino: info.ino + 77_777n, birthtimeNs: info.birthtimeNs };
    };
    const second = noWatchCore(dataDir, { linkedFolders: { stat: shiftedStat } });
    await second.reconcileDocuments();
    expect((await docByRel(second, root, "moved/alpha.md"))?.id).toBe(docA.id);
    expect((await docByRel(second, root, "moved/beta.md"))?.id).toBe(docB.id);
    await second.close();

    // Simulate a disk with ino=0 (no usable identity).
    const zeroStat = async () => ({ dev: 1n, ino: 0n, birthtimeNs: 0n });
    await rename(join(root, "moved", "alpha.md"), join(root, "alpha.md"));
    await rename(join(root, "moved", "beta.md"), join(root, "beta.md"));
    const third = noWatchCore(dataDir, { linkedFolders: { stat: zeroStat } });
    await third.reconcileDocuments();
    expect((await docByRel(third, root, "alpha.md"))?.id).toBe(docA.id);
    expect((await docByRel(third, root, "beta.md"))?.id).toBe(docB.id);
  });

  // protects=two equal-content files renamed while the app is open keep their own Documents when partial watcher notifications arrive; fails_when=a single-path watcher event assigns the wrong gone Document
  test("two equal files renamed while the app is open keep their own Documents", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const pathA = await writeSourceFile(root, "alpha.md", SAME_BODY);
    const pathB = await writeSourceFile(root, "beta.md", SAME_BODY);

    let onChange: ((paths: string[]) => void) | undefined;
    const core = startCore(dataDir, {
      linkedFolders: {
        watch: (_root, listener) => {
          onChange = listener.onChange;
          return { close: () => undefined };
        },
      },
    });
    await linkAndProcess(core, root);
    const docA = await docByRel(core, root, "alpha.md");
    const docB = await docByRel(core, root, "beta.md");
    if (!docA || !docB) throw new Error("Missing initial documents.");

    const destA = join(root, "zulu.md");
    const destB = join(root, "aaron.md");
    await rename(pathA, destA);
    await rename(pathB, destB);
    // Notify the new path of beta first, before alpha's old path was seen gone.
    onChange?.([destB]);
    await waitForDocuments(core, (list) => {
      expect(list.find((d) => d.path === destB)?.id).toBe(docB.id);
    });
    onChange?.([destA, pathA, pathB]);
    await waitForDocuments(core, (list) => {
      expect(list.find((d) => d.path === destA)?.id).toBe(docA.id);
      expect(list.find((d) => d.path === destB)?.id).toBe(docB.id);
      expect(list.filter((d) => d.fileStatus === "available")).toHaveLength(2);
    });
  });
});

describe("first look leaves the watcher snapshot in step with the Library", {
  timeout: 60_000,
}, () => {
  // protects=a whole-folder look seeds the watcher's snapshot with every indexed file so a file deleted right after without an OS event is caught by the next sweep; fails_when=first look indexes a file without updating the watcher snapshot
  test("a file indexed by the first look is seeded into the watcher snapshot and its deletion is caught by sweep", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const initial = await writeSourceFile(root, "initial.md", SAME_BODY);

    const realWatch = fsWatchFolder(40, { lookMs: 60_000 });
    const seededSnapshots: ReadonlySet<string>[] = [];
    let notifyLibrary: ((paths: string[]) => void) | undefined;
    const core = startCore(dataDir, {
      linkedFolders: {
        watch: (r, listener, opts) => {
          notifyLibrary = listener.onChange;
          const inner = realWatch(r, listener, opts);
          return {
            ...inner,
            seedSnapshot(snapshot, unreadableDirs, skippedPaths) {
              if (snapshot) seededSnapshots.push(new Set(snapshot.files.keys()));
              inner.seedSnapshot?.(snapshot, unreadableDirs, skippedPaths);
            },
          };
        },
      },
    });
    await linkAndProcess(core, root);
    expect(seededSnapshots.some((files) => files.has(initial))).toBe(true);

    // Add a file and trigger the first-look whole-folder pass directly.
    const added = await writeSourceFile(root, "档案/fresh.md", "# Fresh\n\nAdded before look.\n");
    const countBeforeLook = seededSnapshots.length;
    notifyLibrary?.([root]);
    await waitForDocuments(
      core,
      (list) => {
        expect(list.find((d) => d.path === added)?.fileStatus).toBe("available");
      },
      5_000,
    );
    expect(seededSnapshots.slice(countBeforeLook).some((files) => files.has(added))).toBe(true);

    // Deleting the file after the first look is picked up on checkWatchedFolders.
    await rm(added);
    core.checkWatchedFolders();
    await waitForDocuments(
      core,
      (list) => {
        expect(list.find((d) => d.path === added)?.fileStatus).toBe("missing");
      },
      5_000,
    );
  });

  // protects=a watcher seeded with a file that then vanishes with no OS delete event reports the gone path on checkNow; fails_when=seedSnapshot drops the entry or checkNow skips diffing against the seeded snapshot
  test("a seeded file that vanishes with no OS delete event is reported by checkNow", async () => {
    const root = await createSourceFolder();
    await writeSourceFile(root, "initial.md", SAME_BODY);
    const baseline = await scanTreeSnapshot(root, { recursive: true, isCancelled: () => false });
    if (baseline.kind !== "ok") throw new Error(`Expected ok baseline, got ${baseline.kind}`);
    const ghost = join(root, "档案", "gone-without-event.md");
    baseline.snapshot.files.set(ghost, "f:42:1");

    const seen: string[] = [];
    const watcher = fsWatchFolder(30, { lookMs: 60_000 })(
      root,
      {
        onChange: (paths) => seen.push(...paths),
        onError: () => undefined,
      },
      { deferBaseline: true },
    );
    try {
      watcher.seedSnapshot?.(baseline.snapshot);
      watcher.checkNow?.();
      await expect.poll(() => seen.includes(ghost), { timeout: 5_000 }).toBe(true);
    } finally {
      watcher.close();
    }
  });

  // protects=a file added or edited after the first look is still announced by the next sweep; fails_when=updating the watcher snapshot from the first look swallows subsequent adds or edits
  test("a file added or edited after the first look is announced by checkWatchedFolders", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const existing = await writeSourceFile(root, "kept.md", "# Kept\n\nVersion one.\n");

    const realWatch = fsWatchFolder(40, { lookMs: 300 });
    let sawRootLook = false;
    const core = startCore(dataDir, {
      linkedFolders: {
        watch: (r, listener, opts) =>
          realWatch(
            r,
            {
              onChange: (paths) => {
                if (paths.includes(r)) sawRootLook = true;
                listener.onChange(paths);
              },
              onError: (e) => listener.onError(e),
            },
            opts,
          ),
      },
    });
    const [keptDoc] = await linkAndProcess(core, root);
    if (!keptDoc) throw new Error("Missing kept doc.");

    // Wait for the scheduled first look to fire before editing.
    await expect.poll(() => sawRootLook, { timeout: 5_000 }).toBe(true);

    const newer = await writeSourceFile(root, "after-look.md", "# After\n\nArrived after look.\n");
    await writeFile(existing, "# Kept\n\nVersion two with new words.\n", "utf8");
    core.checkWatchedFolders();

    await waitForDocuments(
      core,
      (list) => {
        const foundNew = list.find((d) => d.path === newer);
        const foundKept = list.find((d) => d.id === keptDoc.id);
        expect(foundNew?.fileStatus).toBe("available");
        expect(foundNew?.status).toBe("ready");
        expect(foundKept?.contentHash).not.toBe(keptDoc.contentHash);
      },
      6_000,
    );
  });

  // protects=a folder that is unreadable or suddenly empty at the first look keeps its Documents without marking them missing; fails_when=first look snapshot sync bypasses reach/unreadable guards
  test("an unreadable subfolder at the first look never marks its Documents missing", async (ctx) => {
    if (process.platform === "win32" || process.getuid?.() === 0) {
      ctx.skip("requires POSIX chmod");
      return;
    }
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const secretDir = join(root, "locked");
    const secretFile = await writeSourceFile(root, "locked/secret.md", SAME_BODY);
    await writeSourceFile(root, "open.md", "# Open\n\nReadable.\n");

    const realWatch = fsWatchFolder(50, { lookMs: 400 });
    const core = startCore(dataDir, {
      linkedFolders: { watch: realWatch },
    });
    await linkAndProcess(core, root);

    await chmod(secretDir, 0o000);
    try {
      await sleep(700);
      core.checkWatchedFolders();
      await sleep(400);
      const docs = await core.listDocuments();
      const secret = docs.find((d) => d.path === secretFile);
      expect(secret?.fileStatus).not.toBe("missing");
    } finally {
      await chmod(secretDir, 0o755);
    }
  });

  // protects=an older whole-folder walk cannot drop a file whose creation already settled in the watcher; fails_when=seedSnapshot removes the newly settled entry so a later deletion without an OS event goes unseen
  test("seeding an older walk preserves a file already settled by the watcher", async () => {
    const root = await createSourceFolder();
    await writeSourceFile(root, "initial.md", SAME_BODY);
    const walkStartedAt = performance.now();
    const staleWalk = await scanTreeSnapshot(root, { recursive: true, isCancelled: () => false });
    if (staleWalk.kind !== "ok") throw new Error(`Expected ok baseline, got ${staleWalk.kind}`);
    staleWalk.snapshot.startedAt = walkStartedAt;

    const seen: string[] = [];
    const watcher = fsWatchFolder(30, { lookMs: 60_000 })(
      root,
      {
        onChange: (paths) => seen.push(...paths),
        onError: () => undefined,
      },
      { deferBaseline: true },
    );
    try {
      watcher.seedSnapshot?.({ ...staleWalk.snapshot, files: new Map(staleWalk.snapshot.files) });
      // File created and settled AFTER walkStartedAt, omitted from staleWalk.
      const newer = await writeSourceFile(root, "settled-during-walk.md", "# Newer\n\nArrived.\n");
      watcher.checkNow?.();
      await expect.poll(() => seen.includes(newer), { timeout: 5_000 }).toBe(true);

      // Now the older walk finishes and seeds without `newer`; `newer` must remain in the snapshot.
      watcher.seedSnapshot?.(staleWalk.snapshot);
      seen.length = 0;
      await rm(newer);
      watcher.checkNow?.();
      await expect.poll(() => seen.includes(newer), { timeout: 5_000 }).toBe(true);
    } finally {
      watcher.close();
    }
  });

  // protects=when a whole-folder walk sees a root that is not a directory (file or symlink), onSnapshot(null) still runs so a watcher started with deferBaseline schedules its sweep; fails_when=onSnapshot is skipped and the watcher never starts sweeping
  test("whole-folder walk calls onSnapshot(null) when the root is not a folder so deferBaseline still sweeps", async () => {
    const parent = await createSourceFolder();
    const notAFolder = await writeSourceFile(parent, "not-a-folder.md", SAME_BODY);
    const snapshots: Array<unknown> = [];
    const row = { id: "folder-1", path: notAFolder, paused: 0 };
    await walkLinkedFolderParts(row, [notAFolder], {
      ignore: () => false,
      onlineOnly: { detectDataless: false },
      downloading: false,
      isClosed: () => false,
      documentsUnder: () => [],
      known: new Map(),
      found: new Map(),
      placeholders: new Map(),
      wasPlaceholder: new Set(),
      notRead: new Set(),
      scanned: new Set([row.id]),
      onUnreadable: () => undefined,
      onReadable: () => undefined,
      onRootUnreachable: () => undefined,
      onSnapshot: (snap) => snapshots.push(snap),
    });
    expect(snapshots).toEqual([null]);

    // A watcher started with deferBaseline: true schedules its baseline sweep once seedSnapshot(null) runs.
    const realRoot = await createSourceFolder();
    await writeSourceFile(realRoot, "initial.md", SAME_BODY);
    const seen: string[] = [];
    let baselineDone = false;
    const watcher = fsWatchFolder(30, { lookMs: 60_000 })(
      realRoot,
      {
        onChange: (paths) => seen.push(...paths),
        onError: () => undefined,
      },
      {
        deferBaseline: true,
        onReadable: () => {
          baselineDone = true;
        },
      },
    );
    try {
      watcher.seedSnapshot?.(null);
      await expect.poll(() => baselineDone, { timeout: 5_000 }).toBe(true);
      const added = await writeSourceFile(realRoot, "later.md", "# Later\n\nFound by sweep.\n");
      watcher.checkNow?.();
      await expect.poll(() => seen.includes(added), { timeout: 5_000 }).toBe(true);
    } finally {
      watcher.close();
    }

    // End-to-end on POSIX: a linked root replaced by a symlink while closed still calls seedSnapshot(null).
    if (process.platform !== "win32") {
      const target = await createSourceFolder();
      await writeSourceFile(target, "inside.md", SAME_BODY);
      const linkParent = await createSourceFolder();
      const rootPath = join(linkParent, "linked");
      await mkdir(rootPath);
      await writeSourceFile(rootPath, "inside.md", SAME_BODY);
      const dataDir = await createTempDataFolder();
      const first = noWatchCore(dataDir);
      await linkAndProcess(first, rootPath);
      await first.close();

      await rm(rootPath, { recursive: true, force: true });
      await symlink(target, rootPath);

      const seeded: Array<unknown> = [];
      const realWatch = fsWatchFolder(30, { lookMs: 60_000 });
      const second = startCore(dataDir, {
        linkedFolders: {
          watch: (r, listener, opts) => {
            const inner = realWatch(r, listener, opts);
            return {
              ...inner,
              seedSnapshot(snap, dirs, skipped) {
                seeded.push(snap);
                inner.seedSnapshot?.(snap, dirs, skipped);
              },
            };
          },
        },
      });
      await second.reconcileDocuments();
      expect(seeded).toEqual([null]);
      await second.close();
    }
  });
});

describe("live renames beat waiting Documents from an earlier unlink", {
  timeout: 60_000,
}, () => {
  async function withWaitingTwin() {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const pathA = await writeSourceFile(root, "Ferry timetable.md", SAME_BODY);
    const pathB = await writeSourceFile(root, "Berth check.md", SAME_BODY);
    const core = noWatchCore(dataDir);
    await linkAndProcess(core, root);
    const docA = await docByRel(core, root, "Ferry timetable.md");
    const docB = await docByRel(core, root, "Berth check.md");
    if (!docA || !docB) throw new Error("Missing initial documents.");
    await core.setNotCited(docA.id, true);
    await core.createAnnotation({
      documentId: docB.id,
      parts: [{ unit: null, text: "Forty-two deepwater moorings" }],
      colour: "yellow",
      note: "Keep on live berth check",
    });
    // Delete pathA so docA becomes missing, then unlink and relink: docB returns live, docA waits for its file.
    await rm(pathA);
    await core.reconcileDocuments();
    const [linked] = await core.listLinkedFolders();
    if (!linked) throw new Error("Missing linked folder.");
    await core.removeLinkedFolder(linked.id);
    await linkAndProcess(core, root);
    return { core, root, pathA, pathB, docA, docB };
  }

  // protects=a case-only rename of a live file keeps its own Document even when a deleted waiting twin with the same content exists from an earlier unlink; fails_when=cameBack resurrects the waiting twin and marks the live Document missing
  test("case-only rename of a live file is not hijacked by an equal waiting Document", async () => {
    const { core, root, pathB, docB } = await withWaitingTwin();
    const lower = join(root, "berth check.md");
    await rename(pathB, lower);
    await core.reconcileDocuments();

    const docs = await core.listDocuments();
    expect(docs).toHaveLength(1);
    expect(docs[0]?.id).toBe(docB.id);
    expect(docs[0]?.path).toBe(lower);
    expect(docs[0]?.fileStatus).toBe("available");
    expect(docs[0]?.notCited).toBe(false);
    expect(await core.listAnnotations(docB.id)).toMatchObject([
      { note: "Keep on live berth check" },
    ]);
  });

  // protects=a regular rename of a live file keeps its own Document even when a deleted waiting twin with the same content exists from an earlier unlink; fails_when=cameBack resurrects the waiting twin and marks the live Document missing
  test("regular rename of a live file is not hijacked by an equal waiting Document", async () => {
    const { core, root, pathB, docB } = await withWaitingTwin();
    const moved = join(root, "Berth final.md");
    await rename(pathB, moved);
    await core.reconcileDocuments();

    const docs = await core.listDocuments();
    expect(docs).toHaveLength(1);
    expect(docs[0]?.id).toBe(docB.id);
    expect(docs[0]?.path).toBe(moved);
    expect(docs[0]?.fileStatus).toBe("available");
    expect(docs[0]?.notCited).toBe(false);
    expect(await core.listAnnotations(docB.id)).toMatchObject([
      { note: "Keep on live berth check" },
    ]);
  });

  // protects=renaming a live file onto the old path of a deleted waiting Document moves the live Document there instead of resurrecting the waiting one; fails_when=inPlace resurrects the waiting Document and leaves the live one missing
  test("renaming a live file onto a waiting Document's old path keeps the live Document", async () => {
    const { core, pathA, pathB, docB } = await withWaitingTwin();
    await rename(pathB, pathA);
    await core.reconcileDocuments();

    const docs = await core.listDocuments();
    expect(docs).toHaveLength(1);
    expect(docs[0]?.id).toBe(docB.id);
    expect(docs[0]?.path).toBe(pathA);
    expect(docs[0]?.fileStatus).toBe("available");
    expect(docs[0]?.notCited).toBe(false);
  });

  // protects=relinking a folder restores its file in place even when another Linked folder has a missing Document with the same content; fails_when=findMovedDocument claims the file before linkedAgain.inPlace
  test("relinking a folder restores its own file in place over another folder's missing copy", async () => {
    const folderA = await createSourceFolder();
    const folderB = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const pathA = await writeSourceFile(folderA, "Report.md", SAME_BODY);
    const pathB = await writeSourceFile(folderB, "Other.md", SAME_BODY);
    const core = noWatchCore(dataDir);
    await linkAndProcess(core, folderA);
    await linkAndProcess(core, folderB);
    const docA = await docByRel(core, folderA, "Report.md");
    const docB = await docByRel(core, folderB, "Other.md");
    if (!docA || !docB) throw new Error("Missing initial documents.");

    await rm(pathB);
    await core.reconcileDocuments();
    const linkedA = (await core.listLinkedFolders()).find((f) => f.path === folderA);
    if (!linkedA) throw new Error("Missing folderA.");
    await core.removeLinkedFolder(linkedA.id);
    await linkAndProcess(core, folderA);

    const docs = await core.listDocuments();
    expect(docs.find((d) => d.path === pathA)?.id).toBe(docA.id);
    expect(docs.find((d) => d.id === docB.id)?.fileStatus).toBe("missing");
  });

  // protects=a file renamed while its Linked folder was unlinked restores its own Document and highlight on relink even when another Linked folder has a missing or unavailable twin with the same content; fails_when=findMovedDocument claims the other folder's twin before linkedAgain restores the renamed file
  for (const elsewhere of ["missing file in another linked folder", "whole other folder gone"]) {
    test(`renamed while unlinked restores its own Document despite ${elsewhere}`, async () => {
      const one = await createSourceFolder();
      const two = await createSourceFolder();
      const core = noWatchCore(await createTempDataFolder());
      const a = await writeSourceFile(one, "alpha.md", SAME_BODY);
      const b = await writeSourceFile(two, "beta.md", SAME_BODY);
      await linkAndProcess(core, one);
      await linkAndProcess(core, two);
      const docA = await docByRel(core, one, "alpha.md");
      const docB = await docByRel(core, two, "beta.md");
      if (!docA || !docB) throw new Error("Missing initial documents.");
      await core.createAnnotation({
        documentId: docA.id,
        parts: [{ unit: null, text: "Forty-two deepwater moorings" }],
        colour: "yellow",
        note: "on alpha",
      });
      await core.createAnnotation({
        documentId: docB.id,
        parts: [{ unit: null, text: "Forty-two deepwater moorings" }],
        colour: "yellow",
        note: "on beta",
      });

      const linkedOne = (await core.listLinkedFolders()).find((f) => f.path === one);
      if (!linkedOne) throw new Error("Folder one not linked.");
      await core.removeLinkedFolder(linkedOne.id);
      if (elsewhere.startsWith("missing")) await rm(b);
      else await rename(two, `${two}-away`);
      await core.reconcileDocuments();

      const renamed = join(one, "renamed.md");
      await rename(a, renamed);
      await core.addLinkedFolder(one);
      await core.reconcileDocuments();
      await waitForProcessing(
        core,
        (await core.listDocuments()).map((d) => d.id),
      );

      const found = await docByRel(core, one, "renamed.md");
      expect(found?.id).toBe(docA.id);
      expect(await core.listAnnotations(docA.id)).toMatchObject([{ note: "on alpha" }]);
      expect((await core.listDocuments()).find((d) => d.id === docB.id)?.fileStatus).toBe(
        elsewhere.startsWith("missing") ? "missing" : "unavailable",
      );
    });
  }

  // protects=relinking a folder with an unchanged file restores its own waiting Document in place even when a hard-linked sibling in another folder was deleted; fails_when=findSameFileGone steals the unchanged file for the other folder's missing Document
  test("relinking an unchanged file restores it in place even if a hard-linked sibling went missing", async () => {
    const one = await createSourceFolder();
    const two = await createSourceFolder();
    const core = noWatchCore(await createTempDataFolder());
    const a = await writeSourceFile(one, "shared.md", SAME_BODY);
    const b = join(two, "sibling.md");
    await link(a, b);
    await linkAndProcess(core, one);
    await linkAndProcess(core, two);
    const docA = await docByRel(core, one, "shared.md");
    const docB = await docByRel(core, two, "sibling.md");
    if (!docA || !docB) throw new Error("Missing initial documents.");
    await core.createAnnotation({
      documentId: docA.id,
      parts: [{ unit: null, text: "Forty-two deepwater moorings" }],
      colour: "yellow",
      note: "keep on A",
    });

    const linkedOne = (await core.listLinkedFolders()).find((f) => f.path === one);
    if (!linkedOne) throw new Error("Folder one not linked.");
    await core.removeLinkedFolder(linkedOne.id);
    await rm(b);
    await core.reconcileDocuments();

    await linkAndProcess(core, one);
    const restored = await docByRel(core, one, "shared.md");
    expect(restored?.id).toBe(docA.id);
    expect(await core.listAnnotations(docA.id)).toMatchObject([{ note: "keep on A" }]);
    expect((await core.listDocuments()).find((d) => d.id === docB.id)?.fileStatus).toBe("missing");
  });
});
