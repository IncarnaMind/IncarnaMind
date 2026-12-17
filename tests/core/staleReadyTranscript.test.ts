/**
 * Ensures a Document (meeting Transcript or Linked-folder file) never ends "ready" with an older
 * version indexed after concurrent or same-tick rewrites, and that stopping a meeting with Linked
 * files queued reads the Transcript once when the save lands immediately (#462).
 */
import { readFileSync } from "node:fs";
import { realpath, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { Core, TextRecognizer } from "../../src/core";
import { hashFile } from "../../src/core/documents/files";
import { createFakeTextRecognizer } from "../../src/core/documents/scan/fake";
import type { WatchFolder } from "../../src/core/documents/watcher";
import { createTempDataFolder, NO_MODEL_FILES } from "../helpers/core";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { transcribingCore, until } from "../helpers/transcription";

const SECOND = 1_000;

function createManualWatcher() {
  const watchers = new Map<string, (paths: string[]) => void>();
  const watch: WatchFolder = (folder, events) => {
    watchers.set(folder, events.onChange);
    return {
      close() {
        if (watchers.get(folder) === events.onChange) watchers.delete(folder);
      },
    };
  };
  return {
    watch,
    notify(filePath: string) {
      const onChange = watchers.get(dirname(filePath));
      if (!onChange) throw new Error(`No watcher registered for ${dirname(filePath)}`);
      onChange([filePath]);
    },
    notifyMany(filePaths: string[]) {
      const first = filePaths[0];
      if (!first) return;
      const onChange = watchers.get(dirname(first));
      if (!onChange) throw new Error(`No watcher registered for ${dirname(first)}`);
      onChange(filePaths);
    },
    hasFolder(folder: string) {
      return watchers.has(folder);
    },
  };
}

function makeGate() {
  let open = () => {};
  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, shut };
}

const SAMPLE_JPG = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg"));

/** Real JPEG fixture with a trailing tag byte and optional padding so versions can differ in size. */
function jpgBytes(tag: number, extraBytes = 0): Uint8Array {
  const bytes = new Uint8Array(SAMPLE_JPG.length + 1 + extraBytes);
  bytes.set(SAMPLE_JPG, 0);
  bytes[SAMPLE_JPG.length] = tag;
  return bytes;
}

function gatedRecognizer(
  currentLines: () => string[],
  onReadFile?: () => Promise<void>,
): TextRecognizer {
  const base = createFakeTextRecognizer({ script: { pages: { "1": { lines: ["Placeholder"] } } } });
  return {
    load: (files) => base.load(files),
    read: (picture, page) => base.read(picture, page),
    async readFile(file, page) {
      if (onReadFile) await onReadFile();
      const result = await base.readFile(file, page);
      const wanted = currentLines();
      const template = result.lines[0];
      if (!template) return result;
      return {
        ...result,
        lines: wanted.map((text) => ({ ...template, text })),
      };
    },
    close: () => base.close(),
  };
}

async function indexedText(core: Core, documentId: string, query: string): Promise<string> {
  const result = await core.searchPassages(query, { mode: "keyword" });
  return result
    .filter((p) => p.documentId === documentId)
    .map((p) => p.text)
    .join("\n");
}

describe("stale ready Document & single read after Stop (#462)", () => {
  test("1a: Linked-folder file rewritten while its read is running (both new version B and revert to previous version) ends ready with the version on disk", async () => {
    const manualWatch = createManualWatcher();
    let label = "MarkerZero";
    let gate: ReturnType<typeof makeGate> | null = null;
    let entered: ReturnType<typeof makeGate> | null = null;

    const { core } = await transcribingCore(await createTempDataFolder(), {
      adapters: {
        linkedFolders: { watch: manualWatch.watch },
        textRecognizer: gatedRecognizer(
          () => [label],
          async () => {
            if (gate && entered) {
              const g = gate;
              const e = entered;
              gate = null;
              entered = null;
              e.open();
              await g.shut;
            }
          },
        ),
        textRecognitionModelSource: NO_MODEL_FILES,
      },
    });
    try {
      const linkedDir = await createSourceFolder();
      const imgPath = join(linkedDir, "Board.jpg");
      const img0 = jpgBytes(0);
      const imgA = jpgBytes(1);
      // Distinct byte length so 1a does not depend on filesystem mtime granularity moving between stats.
      const imgB = jpgBytes(2, 16);
      await writeFile(imgPath, img0);

      await core.addLinkedFolder(linkedDir);
      await expect
        .poll(
          async () => (await core.listDocuments()).filter((d) => d.linkedFolderId !== null).length,
        )
        .toBe(1);
      const doc0 = (await core.listDocuments()).find((d) => d.linkedFolderId !== null);
      if (!doc0) throw new Error("No linked doc");
      await waitForProcessing(core, [doc0.id]);
      const doc0Ready = (await core.listDocuments()).find((d) => d.id === doc0.id);
      expect(doc0Ready?.status).toBe("ready");
      const hash0 = (await hashFile(imgPath)).contentHash;
      expect(doc0Ready?.contentHash).toBe(hash0);
      expect(await indexedText(core, doc0.id, "MarkerZero")).toContain("MarkerZero");

      // Case i: write version A, pause while A is extracting, overwrite with version B without a later
      // watcher pass -> worker detects file changed while reading and re-reads version B.
      label = "MarkerAlpha";
      gate = makeGate();
      entered = makeGate();
      const firstEntered = entered;
      const firstGate = gate;
      await writeFile(imgPath, imgA);
      manualWatch.notify(imgPath);
      await firstEntered.shut;

      label = "MarkerBravo";
      await writeFile(imgPath, imgB);
      const hashB = (await hashFile(imgPath)).contentHash;
      firstGate.open();

      await expect
        .poll(async () => {
          const d = (await core.listDocuments()).find((each) => each.id === doc0.id);
          return d?.status === "ready" ? d.contentHash : null;
        })
        .toBe(hashB);
      // Case ii: while a read of B is running and paused in OCR, a newer version C arrives via
      // watcher notice -> the running read of B is cancelled at once (finishes C before gate opens).
      const imgC = jpgBytes(3, 32);
      label = "MarkerBravoSlow";
      gate = makeGate();
      entered = makeGate();
      const cancelEntered = entered;
      const cancelGate = gate;
      await writeFile(imgPath, imgA);
      manualWatch.notify(imgPath);
      await cancelEntered.shut;

      label = "MarkerCharlieFast";
      await writeFile(imgPath, imgC);
      const hashC = (await hashFile(imgPath)).contentHash;
      manualWatch.notify(imgPath);

      // Reaches ready with C WITHOUT opening cancelGate (proving running read was cancelled at once).
      await expect
        .poll(async () => {
          const d = (await core.listDocuments()).find((each) => each.id === doc0.id);
          return d?.status === "ready" ? d.contentHash : null;
        })
        .toBe(hashC);
      expect(await indexedText(core, doc0.id, "MarkerCharlieFast")).toContain("MarkerCharlieFast");
      cancelGate.open();
    } finally {
      core.close();
    }
  }, 20_000);

  test("1a-ii: file reverted back to already-indexed version while an intermediate read is running ends ready with the reverted version", async () => {
    const manualWatch = createManualWatcher();
    let label = "MarkerZero";
    let gate: ReturnType<typeof makeGate> | null = null;
    let entered: ReturnType<typeof makeGate> | null = null;

    const { core } = await transcribingCore(await createTempDataFolder(), {
      adapters: {
        linkedFolders: { watch: manualWatch.watch },
        textRecognizer: gatedRecognizer(
          () => [label],
          async () => {
            if (gate && entered) {
              const g = gate;
              const e = entered;
              gate = null;
              entered = null;
              e.open();
              await g.shut;
            }
          },
        ),
        textRecognitionModelSource: NO_MODEL_FILES,
      },
    });
    try {
      const linkedDir = await createSourceFolder();
      const imgPath = join(linkedDir, "Board.jpg");
      const img0 = jpgBytes(0);
      const imgA = jpgBytes(1);
      await writeFile(imgPath, img0);

      await core.addLinkedFolder(linkedDir);
      await expect
        .poll(
          async () => (await core.listDocuments()).filter((d) => d.linkedFolderId !== null).length,
        )
        .toBe(1);
      const doc0 = (await core.listDocuments()).find((d) => d.linkedFolderId !== null);
      if (!doc0) throw new Error("No linked doc");
      await waitForProcessing(core, [doc0.id]);
      const hash0 = (await hashFile(imgPath)).contentHash;
      expect((await core.listDocuments()).find((d) => d.id === doc0.id)?.contentHash).toBe(hash0);

      // Write version A, pause while A is extracting, revert disk back to version 0 with the same
      // mtimeMs and size as A, and run checkKnown before A finishes -> noteInFlight cancels A and
      // re-reads version 0.
      const sameTime = Math.floor(Date.now() / 1000);
      label = "MarkerAlphaStale";
      gate = makeGate();
      entered = makeGate();
      const secondEntered = entered;
      const secondGate = gate;
      try {
        await writeFile(imgPath, imgA);
        await utimes(imgPath, sameTime, sameTime);
        manualWatch.notify(imgPath);
        await secondEntered.shut;

        label = "MarkerZeroRestored";
        await writeFile(imgPath, img0);
        await utimes(imgPath, sameTime, sameTime);
        await core.addDocuments([imgPath]);
        secondGate.open();

        await expect
          .poll(async () => {
            const d = (await core.listDocuments()).find((each) => each.id === doc0.id);
            return d?.status === "ready" ? d.contentHash : null;
          })
          .toBe(hash0);
        await waitForProcessing(core, [doc0.id]);

        const afterRevert = (await core.listDocuments()).find((d) => d.id === doc0.id);
        expect(afterRevert?.status).toBe("ready");
        expect(afterRevert?.contentHash).toBe(hash0);
        expect(await indexedText(core, doc0.id, "MarkerAlphaStale")).toBe("");
      } finally {
        secondGate.open();
      }
    } finally {
      core.close();
    }
  }, 20_000);

  test("1b: same-tick overwrite caught even when its notice arrives 10 s late, while 2,000 unchanged old-mtime files cost 0 hashes", async () => {
    const manualWatch = createManualWatcher();
    const statCounts = new Map<string, number>();
    const { core, record } = await transcribingCore(await realpath(await createTempDataFolder()), {
      engine: { lines: ["Opening line."], theirLines: [] },
      adapters: {
        linkedFolders: {
          watch: manualWatch.watch,
          stat: (filePath) => {
            statCounts.set(filePath, (statCounts.get(filePath) ?? 0) + 1);
            return stat(filePath, { bigint: true });
          },
        },
      },
    });
    const transcriptStarts: string[] = [];
    const linkedStarts: string[] = [];
    try {
      const linkedDir = await createSourceFolder();
      const linkedPath = join(linkedDir, "Memo.txt");
      const sameTickSec = Math.floor(Date.now() / 1000);
      await writeFile(linkedPath, "Memo version AAAA.\n", "utf8");
      await utimes(linkedPath, sameTickSec, sameTickSec);

      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      record(3 * SECOND, ["microphone"]);
      const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
      const tid = first.documentId as string;
      await waitForProcessing(core, [tid]);
      await core.stopMeeting(meeting.id);
      await until(core, meeting.id, (t) => t.state === "saved");
      await waitForProcessing(core, [tid]);

      await core.addLinkedFolder(linkedDir);
      await expect
        .poll(
          async () => (await core.listDocuments()).filter((d) => d.linkedFolderId !== null).length,
        )
        .toBe(1);
      const tdoc = (await core.listDocuments()).find((d) => d.id === tid);
      const ldoc = (await core.listDocuments()).find((d) => d.linkedFolderId !== null);
      if (!tdoc || !ldoc) throw new Error("Missing docs");
      await waitForProcessing(core, [ldoc.id]);
      await expect.poll(() => manualWatch.hasFolder(dirname(tdoc.path))).toBe(true);

      const off = core.on("document.status", (doc) => {
        if (doc.status !== "extracting") return;
        if (doc.id === tid) transcriptStarts.push(doc.id);
        if (doc.id === ldoc.id) linkedStarts.push(doc.id);
      });

      const vttA = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n<v Me>Transcript version AAAA\n";
      const vttB = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n<v Me>Transcript version BBBB\n";
      await writeFile(tdoc.path, vttA, "utf8");
      await utimes(tdoc.path, sameTickSec, sameTickSec);
      manualWatch.notify(tdoc.path);
      const hashVttA = (await hashFile(tdoc.path)).contentHash;
      await expect
        .poll(async () => (await core.listDocuments()).find((d) => d.id === tid)?.contentHash)
        .toBe(hashVttA);
      await waitForProcessing(core, [tid]);

      // Overwrite BOTH with Version B having the exact same byte size AND exact same mtimeMs,
      // and simulate the watcher notice arriving 10 s late via Date.now().
      await writeFile(tdoc.path, vttB, "utf8");
      await utimes(tdoc.path, sameTickSec, sameTickSec);
      const hashVttB = (await hashFile(tdoc.path)).contentHash;

      await writeFile(linkedPath, "Memo version BBBB.\n", "utf8");
      await utimes(linkedPath, sameTickSec, sameTickSec);
      const hashLinkedB = (await hashFile(linkedPath)).contentHash;

      const realNow = Date.now;
      const lateClock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + 10_000);
      try {
        manualWatch.notify(tdoc.path);
        manualWatch.notify(linkedPath);

        await expect
          .poll(async () => (await core.listDocuments()).find((d) => d.id === tid)?.contentHash)
          .toBe(hashVttB);
        await expect
          .poll(async () => (await core.listDocuments()).find((d) => d.id === ldoc.id)?.contentHash)
          .toBe(hashLinkedB);
        await waitForProcessing(core, [tid, ldoc.id]);

        expect(await indexedText(core, tid, "BBBB")).toContain("Transcript version BBBB");
        expect(await indexedText(core, ldoc.id, "BBBB")).toContain("Memo version BBBB");

        // Now hashedAtMs is +10 s while mtimeMs is sameTickSec -> subsequent unchanged check
        // costs 0 hashes and 0 extra reads.
        const tBefore = transcriptStarts.length;
        const lBefore = linkedStarts.length;
        statCounts.clear();
        await core.addDocuments([tdoc.path, linkedPath]);
        await waitForProcessing(core, [tid, ldoc.id]);
        expect(transcriptStarts.length).toBe(tBefore);
        expect(linkedStarts.length).toBe(lBefore);
        expect(statCounts.get(tdoc.path) ?? 0).toBe(0);
        expect(statCounts.get(linkedPath) ?? 0).toBe(0);
      } finally {
        lateClock.mockRestore();
      }
      off();
    } finally {
      core.close();
    }

    // 2,000 unchanged files whose mtime is old: a single watcher notice naming all 2,000 costs 0 hashes.
    const bulkWatch = createManualWatcher();
    const bulkStatCounts = new Map<string, number>();
    const { core: bulkCore } = await transcribingCore(await createTempDataFolder(), {
      adapters: {
        linkedFolders: {
          watch: bulkWatch.watch,
          stat: (filePath) => {
            bulkStatCounts.set(filePath, (bulkStatCounts.get(filePath) ?? 0) + 1);
            return stat(filePath, { bigint: true });
          },
        },
      },
    });
    try {
      const bulkDir = await createSourceFolder();
      const oldSec = Math.floor(Date.now() / 1000) - 120;
      const bulkPaths: string[] = [];
      await Promise.all(
        Array.from({ length: 2_000 }, async (_, i) => {
          const p = join(bulkDir, `Old_${i}.txt`);
          bulkPaths.push(p);
          await writeFile(p, `Old file ${i}.\n`, "utf8");
          await utimes(p, oldSec, oldSec);
        }),
      );
      const sentinelPath = join(bulkDir, "Sentinel.txt");
      await writeFile(sentinelPath, "Sentinel v1.\n", "utf8");
      await utimes(sentinelPath, oldSec, oldSec);

      // Wait via document.status events with no inner wall-clock limit: polling listDocuments()
      // every 50 ms scans 2,001 rows on the main thread while 4,002 durable SQLite commits run,
      // and a 45 s cap follows runner disk speed (#1741).
      const readyIds = new Set<string>();
      let offBulkReady: (() => void) | undefined;
      const allBulkReady = new Promise<void>((resolve, reject) => {
        offBulkReady = bulkCore.on("document.status", (doc) => {
          if (doc.linkedFolderId === null) return;
          if (doc.status === "failed") {
            reject(
              new Error(`Bulk document failed (${doc.name}): ${doc.failure?.reason ?? "unknown"}`),
            );
            return;
          }
          if (doc.status === "ready") {
            readyIds.add(doc.id);
            if (readyIds.size === 2_001) resolve();
          }
        });
      });
      try {
        await bulkCore.addLinkedFolder(bulkDir);
        await allBulkReady;
      } finally {
        offBulkReady?.();
      }
      const bulkDocs = await bulkCore.listDocuments();
      expect(bulkDocs.filter((d) => d.linkedFolderId !== null && d.status === "ready").length).toBe(
        2_001,
      );
      const sentinelDoc = bulkDocs.find((d) => d.path === sentinelPath);
      if (!sentinelDoc) throw new Error("Missing sentinel");

      bulkStatCounts.clear();
      await writeFile(sentinelPath, "Sentinel v2 changed.\n", "utf8");
      const sentinelHash2 = (await hashFile(sentinelPath)).contentHash;
      let offSentinel: (() => void) | undefined;
      const sentinelUpdated = new Promise<void>((resolve, reject) => {
        offSentinel = bulkCore.on("document.status", (doc) => {
          if (doc.id !== sentinelDoc.id) return;
          if (doc.status === "failed") {
            reject(new Error(`Sentinel failed: ${doc.failure?.reason ?? "unknown"}`));
            return;
          }
          if (doc.contentHash === sentinelHash2) resolve();
        });
      });
      try {
        // Report all 2,000 unchanged old-mtime files plus the changed sentinel in one watcher notice.
        bulkWatch.notifyMany([sentinelPath, ...bulkPaths]);
        await sentinelUpdated;
      } finally {
        offSentinel?.();
      }
      expect(
        (await bulkCore.listDocuments()).find((d) => d.id === sentinelDoc.id)?.contentHash,
      ).toBe(sentinelHash2);
      let hashedOld = 0;
      for (const p of bulkPaths) hashedOld += bulkStatCounts.get(p) ?? 0;
      expect(hashedOld).toBe(0);
    } finally {
      bulkCore.close();
    }
  }, 120_000);

  test("1c: saved meeting Transcript overwritten while queued coalesces to one read, and a rapid rewrite burst with Linked files queued ends ready with the last write", async () => {
    const manualWatch = createManualWatcher();
    let blockNext = false;
    const enteredBlocker = makeGate();
    const releaseBlocker = makeGate();
    const { core, record } = await transcribingCore(await createTempDataFolder(), {
      engine: { lines: ["Opening line."], theirLines: [] },
      adapters: {
        linkedFolders: { watch: manualWatch.watch },
        textRecognizer: gatedRecognizer(
          () => ["Blocker text"],
          async () => {
            if (!blockNext) return;
            blockNext = false;
            enteredBlocker.open();
            await releaseBlocker.shut;
          },
        ),
        textRecognitionModelSource: NO_MODEL_FILES,
      },
    });
    const transcriptStarts: string[] = [];
    const off = core.on("document.status", (doc) => {
      if (doc.status === "extracting") transcriptStarts.push(doc.id);
    });
    try {
      const sources = await createSourceFolder();
      const linkedDir = await createSourceFolder();
      await Promise.all(
        Array.from({ length: 50 }, (_, i) =>
          writeFile(join(linkedDir, `Q${i}.txt`), `Queued doc ${i}.\n`),
        ),
      );

      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      record(3 * SECOND, ["microphone"]);
      const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
      const tid = first.documentId as string;
      await waitForProcessing(core, [tid]);
      await core.stopMeeting(meeting.id);
      await until(core, meeting.id, (t) => t.state === "saved");
      await waitForProcessing(core, [tid]);
      const tdoc = (await core.listDocuments()).find((d) => d.id === tid);
      if (!tdoc) throw new Error("No transcript doc");

      // Hold the worker with a blocker, add the Linked folder so single-file watchers are active,
      // and rewrite the saved Transcript twice before the first read starts.
      blockNext = true;
      const [blocker] = (
        await core.addDocuments([await writeSourceFile(sources, "Hold1c.jpg", jpgBytes(5))])
      ).documents;
      if (!blocker) throw new Error("No blocker");
      await enteredBlocker.shut;

      await core.addLinkedFolder(linkedDir);
      await expect
        .poll(
          async () => (await core.listDocuments()).filter((d) => d.linkedFolderId !== null).length,
          { timeout: 15_000 },
        )
        .toBe(50);
      await expect.poll(() => manualWatch.hasFolder(dirname(tdoc.path))).toBe(true);

      const vttQueuedA = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n<v Me>Queued version Alpha\n";
      const vttQueuedB =
        "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n<v Me>Queued version Bravo final text\n";
      transcriptStarts.length = 0;
      await writeFile(tdoc.path, vttQueuedA, "utf8");
      manualWatch.notify(tdoc.path);
      await expect
        .poll(async () => (await core.listDocuments()).find((d) => d.id === tid)?.status)
        .toBe("queued");
      await writeFile(tdoc.path, vttQueuedB, "utf8");
      manualWatch.notify(tdoc.path);
      await expect
        .poll(async () => (await core.listDocuments()).find((d) => d.id === tid)?.size)
        .toBe(Buffer.byteLength(vttQueuedB));
      const hashQueuedB = (await hashFile(tdoc.path)).contentHash;

      releaseBlocker.open();
      await expect
        .poll(async () => {
          const d = (await core.listDocuments()).find((each) => each.id === tid);
          return d?.status === "ready" ? d.contentHash : null;
        })
        .toBe(hashQueuedB);
      const afterBlocker = transcriptStarts.filter((id) => id !== blocker.id);
      expect(afterBlocker.filter((id) => id === tid)).toHaveLength(1);
      expect(afterBlocker[0]).toBe(tid);
      expect(await indexedText(core, tid, "Queued version Bravo")).toContain(
        "Queued version Bravo final text",
      );

      // Rapid rewrite burst while the 50 Linked files are still draining: every Document drains
      // and the Transcript ends ready with the final write indexed.
      let lastVtt = "";
      for (let i = 1; i <= 15; i++) {
        lastVtt = `WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n<v Me>Rapid burst revision ${String(i).padStart(3, "0")}\n`;
        await writeFile(tdoc.path, lastVtt, "utf8");
        manualWatch.notify(tdoc.path);
      }
      const finalHash = (await hashFile(tdoc.path)).contentHash;
      const allIds = (await core.listDocuments()).map((d) => d.id);
      await waitForProcessing(core, allIds, 25_000);
      await expect
        .poll(async () => {
          const d = (await core.listDocuments()).find((each) => each.id === tid);
          return d?.status === "ready" ? d.contentHash : null;
        })
        .toBe(finalHash);
      expect(await indexedText(core, tid, "revision 015")).toContain("Rapid burst revision 015");
    } finally {
      off();
      releaseBlocker.open();
      core.close();
    }
  }, 30_000);

  test("2a & 2b: Stop with Linked files queued reads the Transcript once, and an edit later still gets its own read", async () => {
    // 2a: Blocker holds worker so Stop's write and save both land before the first read starts -> 1 read, saved text indexed.
    {
      const manualWatch = createManualWatcher();
      const enteredBlocker = makeGate();
      const releaseBlocker = makeGate();
      let blockNext = true;
      const { core, record } = await transcribingCore(await createTempDataFolder(), {
        engine: {
          lines: ["Opening agenda.", "Closing action item."],
          theirLines: ["Client question.", "Follow-up answer."],
        },
        adapters: {
          linkedFolders: { watch: manualWatch.watch },
          textRecognizer: gatedRecognizer(
            () => ["Blocker text"],
            async () => {
              if (!blockNext) return;
              blockNext = false;
              enteredBlocker.open();
              await releaseBlocker.shut;
            },
          ),
          textRecognitionModelSource: NO_MODEL_FILES,
        },
      });
      const extracting: string[] = [];
      const off = core.on("document.status", (doc) => {
        if (doc.status === "extracting") extracting.push(doc.id);
      });
      try {
        const sources = await createSourceFolder();
        const linkedDir = await createSourceFolder();
        await Promise.all(
          Array.from({ length: 20 }, (_, i) =>
            writeFile(join(linkedDir, `L${i}.txt`), `Queued linked ${i}.\n`),
          ),
        );

        const meeting = await core.createMeeting();
        await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
        record(3 * SECOND, ["microphone"]);
        const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
        const tid = first.documentId as string;
        await waitForProcessing(core, [tid]);
        await core.pauseMeeting(meeting.id);

        const [blocker] = (
          await core.addDocuments([await writeSourceFile(sources, "Hold.jpg", jpgBytes(9))])
        ).documents;
        if (!blocker) throw new Error("No blocker");
        await enteredBlocker.shut;

        await core.addLinkedFolder(linkedDir);
        await expect
          .poll(
            async () =>
              (await core.listDocuments()).filter((d) => d.linkedFolderId !== null).length,
            { timeout: 15_000 },
          )
          .toBe(20);

        await core.resumeMeeting(meeting.id);
        record(5 * SECOND, ["system", "microphone"]);
        await until(core, meeting.id, (t) => t.lines >= 3);

        extracting.length = 0;
        const stopDone = core.stopMeeting(meeting.id);
        await until(core, meeting.id, (t) => t.state === "saved");
        await expect
          .poll(async () => (await core.listDocuments()).find((d) => d.id === tid)?.status, {
            timeout: 15_000,
          })
          .toBe("queued");

        releaseBlocker.open();
        await stopDone;
        await waitForProcessing(core, [tid]);

        const afterBlocker = extracting.filter((id) => id !== blocker.id);
        expect(afterBlocker.filter((id) => id === tid)).toHaveLength(1);
        expect(afterBlocker[0]).toBe(tid);
        expect(await indexedText(core, tid, "Client question")).toContain("Client question.");

        // Edit later still gets its own read.
        const tdoc = (await core.listDocuments()).find((d) => d.id === tid);
        if (!tdoc) throw new Error("No transcript doc");
        await expect.poll(() => manualWatch.hasFolder(dirname(tdoc.path))).toBe(true);
        await writeFile(
          tdoc.path,
          "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n<v Me>Edited minutes later.\n",
          "utf8",
        );
        manualWatch.notify(tdoc.path);
        const editedHash = (await hashFile(tdoc.path)).contentHash;
        await expect
          .poll(async () => (await core.listDocuments()).find((d) => d.id === tid)?.contentHash)
          .toBe(editedHash);
        await waitForProcessing(core, [tid]);
        expect(extracting.filter((id) => id === tid)).toHaveLength(2);
        expect(await indexedText(core, tid, "Edited minutes later")).toContain(
          "Edited minutes later.",
        );
      } finally {
        off();
        releaseBlocker.open();
        core.close();
      }
    }

    // 2b: Stop with 300 Linked files queued (no artificial blocker) reads Transcript once ahead of the folder.
    {
      const { core, record } = await transcribingCore(await createTempDataFolder(), {
        engine: { lines: ["Turn one.", "Turn two."], theirLines: ["Reply one.", "Reply two."] },
      });
      let tid: string | null = null;
      let stopStarted = false;
      let transcriptRequeued = false;
      const transcriptReads: string[] = [];
      const extractingAfterRequeue: string[] = [];
      const off = core.on("document.status", (doc) => {
        if (stopStarted && tid !== null && doc.id === tid && doc.status === "queued") {
          transcriptRequeued = true;
          extractingAfterRequeue.length = 0;
        }
        if (doc.status === "extracting") {
          if (stopStarted && tid !== null && doc.id === tid) transcriptReads.push(doc.id);
          if (transcriptRequeued) extractingAfterRequeue.push(doc.id);
        }
      });
      try {
        const linkedDir = await createSourceFolder();
        await Promise.all(
          Array.from({ length: 300 }, (_, i) =>
            writeFile(join(linkedDir, `F${i}.txt`), `Linked file ${i}.\n`),
          ),
        );

        const meeting = await core.createMeeting();
        await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
        record(3 * SECOND, ["microphone"]);
        const first = await until(core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
        tid = first.documentId as string;
        await waitForProcessing(core, [tid]);

        await core.addLinkedFolder(linkedDir);
        await expect
          .poll(
            async () =>
              (await core.listDocuments()).filter((d) => d.linkedFolderId !== null).length,
            { timeout: 20_000 },
          )
          .toBe(300);

        record(5 * SECOND, ["system", "microphone"]);
        await until(core, meeting.id, (t) => t.lines >= 3);

        stopStarted = true;
        if ((await core.listDocuments()).find((d) => d.id === tid)?.status === "queued") {
          transcriptRequeued = true;
        }
        await core.stopMeeting(meeting.id);
        await until(core, meeting.id, (t) => t.state === "saved");
        await waitForProcessing(core, [tid]);
        await expect
          .poll(() => extractingAfterRequeue.filter((id) => id !== tid).length)
          .toBeGreaterThanOrEqual(5);
        await waitForProcessing(core, [tid]);

        expect(transcriptRequeued).toBe(true);
        expect(transcriptReads).toHaveLength(1);
        const transcriptPos = extractingAfterRequeue.indexOf(tid);
        expect(transcriptPos).toBeGreaterThanOrEqual(0);
        expect(transcriptPos).toBeLessThanOrEqual(5);
        expect(await indexedText(core, tid, "Reply two")).toContain("Reply two.");
      } finally {
        off();
        core.close();
      }
    }
  }, 30_000);
});
