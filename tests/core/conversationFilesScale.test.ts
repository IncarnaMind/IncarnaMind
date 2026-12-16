/**
 * The conversation's files at scale (#4392): what laying out a Library of 20, 200 and 2,000
 * Documents costs a first and a second conversation, and a later request after one change. The
 * assertions count files and reads; the clock numbers are printed for the pull request's table.
 */

import { mkdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import {
  CONVERSATION_FILES_IDLE_MS,
  type ConversationFilesAdapter,
} from "../../src/core/agents/conversationFilesAdapter";
import { CONVERSATION_INDEX_REL } from "../../src/core/agents/conversationFilesFormat";
import { CONVERSATION_INDEX_SPLIT_BYTES } from "../../src/core/agents/conversationFilesIndex";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import {
  blockedProbe,
  buildSyntheticLibrary,
  changeDocumentText,
  filesWritten,
  freeBytes,
  snapshotFiles,
} from "../helpers/conversationFilesScale";
import { createTempDataFolder } from "../helpers/core";

async function setup() {
  await buildAgentShim();
  // Not resolved: on Windows runners tmpdir() is the short 8.3 path the home guard allows.
  const conversationsDir = await createTempDataFolder();
  const folderOf = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const probe = blockedProbe();
  const timing = { startedAt: 0, readyMs: 0, blockedMs: 0 };
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => true,
    folder: folderOf,
    purge: async () => true,
    async run(request) {
      timing.readyMs = performance.now() - timing.startedAt;
      timing.blockedMs = probe.stopMs();
      request.started?.();
      return { kind: "finished", reply: "Ready." };
    },
  };
  const counts = { reads: 0 };
  const base = createConversationFilesStore({
    folderOf,
    conversationsRoot: () => conversationsDir,
  });
  const store: ConversationFilesAdapter = {
    ...base,
    sync(key, items, renderIndex, dir, nowMs) {
      const counted = items.map((item) => ({
        ...item,
        readContent: () => {
          counts.reads += 1;
          return item.readContent();
        },
      }));
      return base.sync(key, counted, renderIndex, dir, nowMs);
    },
  };
  const { core, dataDir } = await startAgentsCore(
    checkingModel({}),
    { ownAi: runner, conversationFiles: true, conversationFilesStore: store },
    { modelSetUp: false },
  );
  core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  await core.setAgentsEnabled(true);
  const events: NoteTurnEvent[] = [];
  core.on("agents.noteTurn", (event) => events.push(event));
  const { pairing } = await core.connectAgent({
    name: "Agent",
    client: "claude-code",
    folderIds: [ALL_SHARED_ID],
    propose: true,
  });
  return { core, dataDir, conversationsDir, events, pairing, probe, timing, counts, store };
}

function ended(core: Core, start: NoteRequestStart, events: NoteTurnEvent[]) {
  if (start.kind !== "started" && start.kind !== "sent") {
    throw new Error(`Expected a started request, got ${start.kind}`);
  }
  const { turnId } = start;
  const isEnd = (event: NoteTurnEvent) =>
    event.turnId === turnId &&
    (event.state === "landed" || event.state === "failed" || event.state === "stopped");
  const seen = events.find(isEnd);
  if (seen) return Promise.resolve(seen);
  return new Promise<NoteTurnEvent>((resolve) => {
    const off = core.on("agents.noteTurn", (event) => {
      if (!isEnd(event)) return;
      off();
      resolve(event);
    });
  });
}

describe.each([20, 200, 2000])("conversation files for %i Documents (#4392)", (count) => {
  it("lays out a first conversation, a second one and a later change", async () => {
    const { core, dataDir, conversationsDir, events, pairing, probe, timing, counts, store } =
      await setup();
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
      const laterWritten = filesWritten(afterSecond, afterLater).map((path) => basename(path));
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
