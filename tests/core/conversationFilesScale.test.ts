/**
 * The conversation's files at scale (#4392): what laying out a Library of 20, 200 and 2,000
 * Documents costs a first and a second conversation, and a later request after one change. The
 * assertions count files and reads; the clock numbers are printed for the pull request's table.
 */

import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { CONVERSATION_FILES_IDLE_MS } from "../../src/core/agents/conversationFilesAdapter";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import { CONVERSATION_INDEX_SPLIT_BYTES } from "../../src/core/agents/conversationFilesIndex";
import { ended, startConversationFilesCore } from "../helpers/conversationFilesCore";
import {
  buildSyntheticLibrary,
  changeDocumentText,
  filesWritten,
  freeBytes,
  snapshotFiles,
} from "../helpers/conversationFilesScale";
import { createTempDataFolder } from "../helpers/core";

describe.each([20, 200, 2000])("conversation files for %i Documents (#4392)", (count) => {
  it("lays out a first conversation, a second one and a later change", async () => {
    const { core, dataDir, conversationsDir, events, pairing, probe, timing, counts, store } =
      await startConversationFilesCore();
    try {
      const library = await buildSyntheticLibrary(
        core,
        dataDir,
        await createTempDataFolder(),
        count,
      );
      const mind = await core.createMind({ title: "Scale Note" });

      const ask = async (conversationId: string | null, words: string) => {
        counts.reads = 0;
        probe.start();
        timing.startedAt = performance.now();
        const start = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId,
          words,
        });
        const end = await ended(core, start, events);
        expect(end.state, String(end.problem)).toBe("landed");
        if (start.kind !== "started") throw new Error("Expected a started request");
        return {
          conversationId: start.conversationId,
          reads: counts.reads,
          readyMs: timing.readyMs,
          blockedMs: timing.blockedMs,
        };
      };

      const empty = await snapshotFiles(conversationsDir);
      const first = await ask(null, "First conversation.");
      const afterFirst = await snapshotFiles(conversationsDir);
      const firstFolder = join(conversationsDir, first.conversationId);
      const firstSnap = await snapshotFiles(firstFolder);
      const index = await readFile(join(firstFolder, CONVERSATION_INDEX_REL), "utf8");

      const unchanged = await ask(first.conversationId, "Nothing changed.");
      const afterUnchanged = await snapshotFiles(conversationsDir);

      const freeBefore = await freeBytes(conversationsDir);
      const second = await ask(null, "Second conversation.");
      const freeAfter = await freeBytes(conversationsDir);
      const afterSecond = await snapshotFiles(conversationsDir);
      const secondSnap = await snapshotFiles(join(conversationsDir, second.conversationId));

      const changed = library.documentIds[0];
      if (!changed) throw new Error("No Document to change");
      changeDocumentText(dataDir, changed, "Report 0 now says the metric fell.\n");
      const later = await ask(first.conversationId, "After one change.");
      const afterLater = await snapshotFiles(conversationsDir);

      const evicted = await store.evict?.({
        nowMs: Date.now() + CONVERSATION_FILES_IDLE_MS + 60_000,
        idleMs: CONVERSATION_FILES_IDLE_MS,
      });
      const afterEvict = await snapshotFiles(conversationsDir);
      const again = await ask(first.conversationId, "After an hour away.");
      const afterAgain = await snapshotFiles(conversationsDir);

      const row = {
        documents: count,
        textBytes: library.textBytes,
        platform: process.platform,
        first: {
          readyMs: Math.round(first.readyMs),
          blockedMs: Math.round(first.blockedMs),
          reads: first.reads,
          filesWritten: filesWritten(empty, afterFirst).length,
          logicalBytes: firstSnap.logicalBytes,
          allocatedBytes: firstSnap.allocatedBytes,
        },
        unchanged: {
          readyMs: Math.round(unchanged.readyMs),
          blockedMs: Math.round(unchanged.blockedMs),
          reads: unchanged.reads,
          filesWritten: filesWritten(afterFirst, afterUnchanged).length,
        },
        second: {
          readyMs: Math.round(second.readyMs),
          blockedMs: Math.round(second.blockedMs),
          reads: second.reads,
          filesWritten: filesWritten(afterUnchanged, afterSecond).length,
          logicalBytes: secondSnap.logicalBytes,
          freeSpaceDrop: freeBefore - freeAfter,
        },
        oneChanged: {
          readyMs: Math.round(later.readyMs),
          blockedMs: Math.round(later.blockedMs),
          reads: later.reads,
          filesWritten: filesWritten(afterSecond, afterLater).length,
        },
        afterEviction: {
          evicted,
          bytesLeft: afterEvict.logicalBytes,
          readyMs: Math.round(again.readyMs),
          blockedMs: Math.round(again.blockedMs),
          reads: again.reads,
          filesWritten: filesWritten(afterEvict, afterAgain).length,
        },
        index: {
          bytes: Buffer.byteLength(index, "utf8"),
          lines: index.split("\n").length - 1,
        },
      };
      console.log(`[conversation-files-scale] ${JSON.stringify(row)}`);

      const firstName = (folder: string) =>
        [...firstSnap.files.keys()].map((path) => join(folder, path));
      const listings = [...firstSnap.files.keys()].filter(
        (path) => basename(path) === "INDEX.txt" && path !== join("library", "INDEX.txt"),
      );
      expect(Buffer.byteLength(index, "utf8")).toBeLessThanOrEqual(CONVERSATION_INDEX_SPLIT_BYTES);
      expect(listings).toHaveLength(count >= 200 ? 40 : 0);
      expect(first.reads).toBe(count);
      expect(filesWritten(empty, afterFirst)).toHaveLength(count + 2 + listings.length);
      expect(unchanged.reads).toBe(0);
      expect(filesWritten(afterFirst, afterUnchanged)).toEqual([]);
      expect(second.reads).toBe(count);
      expect(later.reads).toBe(1);
      const laterPaths = filesWritten(afterSecond, afterLater);
      const laterWritten = laterPaths.map((path) => basename(path));
      if (count >= 200) {
        expect(laterPaths).toContain(
          join(first.conversationId, "library", "Folder 0", "INDEX.txt"),
        );
      }
      expect(laterWritten).toContain("Report-0.txt");
      expect(laterWritten.filter((name) => name !== "INDEX.txt").sort()).toEqual([
        ".incarnamind-library-manifest.json",
        "Report-0.txt",
      ]);
      expect(laterWritten.length).toBeLessThanOrEqual(count >= 200 ? 4 : 3);
      expect(evicted).toBe(2);
      expect(afterEvict.files.size).toBe(0);
      expect(again.reads).toBe(count);
      expect(filesWritten(afterEvict, afterAgain).sort()).toEqual(
        firstName(first.conversationId).sort(),
      );
    } finally {
      await core.close();
    }
  }, 300_000);
});
