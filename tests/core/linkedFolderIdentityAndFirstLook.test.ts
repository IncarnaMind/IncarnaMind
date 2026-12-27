/**
 * Regression tests for two faults surfaced by the random Linked-folder walk:
 * 1. Equal-content files renamed in the same scan (e.g. while closed) must keep their own
 *    Document by disk identity (dev + ino + birth time) regardless of scan order.
 * 2. The watcher's first look (`startLook`) must leave its own snapshot in step with what the
 *    Library indexed so a file deleted right after the first look is caught by the next sweep.
 */
import { chmod, copyFile, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Core } from "../../src/core";
import { fsWatchFolder } from "../../src/core/documents/watcher";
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
  // protects=a file added just before startLook and deleted right after (with no OS delete event) is caught by the next sweep/checkWatchedFolders; fails_when=startLook indexes the file without updating the watcher snapshot so the deleted file stays available until restart
  test("a file added before the first look and deleted right after is caught by checkWatchedFolders", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    await writeSourceFile(root, "initial.md", SAME_BODY);

    // Real fsWatchFolder with settleMs=500 (minSweepMs=2000 > lookMs=700) so baseline runs at t=0,
    // startLook runs at 700 ms before the next periodic sweep, matching the real app's 2 s / 4 s window.
    const realWatch = fsWatchFolder(500, { lookMs: 700 });
    let dropSingleEvents = true;
    const core = startCore(dataDir, {
      linkedFolders: {
        watch: (r, listener, opts) =>
          realWatch(
            r,
            {
              onChange: (paths) => {
                // Allow startLook's whole-folder [root] notification, while simulating dropped OS file events.
                const forwarded = dropSingleEvents ? paths.filter((p) => p === r) : paths;
                if (forwarded.length > 0) listener.onChange(forwarded);
              },
              onError: (e) => listener.onError(e),
            },
            opts,
          ),
      },
    });
    await linkAndProcess(core, root);
    await sleep(200);

    // Add a file in a new subfolder before startLook fires at 700 ms; startLook indexes it.
    const added = await writeSourceFile(root, "档案/fresh.md", "# Fresh\n\nAdded before look.\n");
    await waitForDocuments(
      core,
      (list) => {
        expect(list.find((d) => d.path === added)?.fileStatus).toBe("available");
      },
      5_000,
    );

    // Delete the file right after startLook while OS events are dropped, then trigger checkWatchedFolders (sweep).
    await rm(added);
    await sleep(150);
    dropSingleEvents = false;
    core.checkWatchedFolders();

    await waitForDocuments(
      core,
      (list) => {
        expect(list.find((d) => d.path === added)?.fileStatus).toBe("missing");
      },
      4_000,
    );
  });

  // protects=a file added or edited after the first look is still announced by the next sweep; fails_when=updating the watcher snapshot from the first look swallows subsequent adds or edits
  test("a file added or edited after the first look is announced by checkWatchedFolders", async () => {
    const root = await createSourceFolder();
    const dataDir = await createTempDataFolder();
    const existing = await writeSourceFile(root, "kept.md", "# Kept\n\nVersion one.\n");

    const realWatch = fsWatchFolder(50, { lookMs: 300 });
    let dropEvents = false;
    const core = startCore(dataDir, {
      linkedFolders: {
        watch: (r, listener, opts) =>
          realWatch(
            r,
            {
              onChange: (paths) => {
                if (dropEvents) return;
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

    // Wait past startLook (300 ms).
    await sleep(600);

    // Drop OS events during an add + edit, then restore and trigger sweep.
    dropEvents = true;
    const newer = await writeSourceFile(root, "after-look.md", "# After\n\nArrived after look.\n");
    await writeFile(existing, "# Kept\n\nVersion two with new words.\n", "utf8");
    await sleep(150);
    dropEvents = false;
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
});
