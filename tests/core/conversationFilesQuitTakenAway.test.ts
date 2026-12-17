/**
 * Copies taken away just before the app quits (#1741): the removal the reach watcher queued is
 * waited for by the quit, and what the time limit cuts short is marked for the next start.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createFilesClosing,
  EVERY_CONVERSATION,
} from "../../src/core/agents/conversationFilesWork";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { buildAgentShim } from "../helpers/agents";
import {
  connectProgram,
  filesUnder,
  startWorld,
  turnEnd,
  type World,
} from "../helpers/conversationFilesWorld";
import { createTempDataFolder } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

const HARBOUR = { name: "Harbour", text: "qd0v1q" };

async function traces(world: World) {
  const files = await filesUnder(world.conversationsDir, world.conversationsDir);
  return [...files]
    .filter(([path, text]) => path.includes(HARBOUR.name) || text.includes(HARBOUR.text))
    .map(([path]) => path);
}

async function setUp() {
  await buildAgentShim();
  const world = await startWorld();
  const alpha = await world.core.createLibraryGroup({ name: "Alpha", description: "" });
  const src = await createSourceFolder();
  const [harbour, ledger] = await addAndProcess(world.core, [
    await writeSourceFile(src, "Harbour.md", `# Harbour\n\nThe fact ${HARBOUR.text} holds.\n`),
    await writeSourceFile(src, "Ledger.md", "# Ledger\n\nThe fact qd0v3q holds.\n"),
  ]);
  if (!harbour || !ledger) throw new Error("Could not add the Documents");
  for (const doc of [harbour, ledger]) await world.core.assignDocumentGroup(doc.id, alpha.id);
  const pairingId = await connectProgram(world, "claude-code", [alpha.id]);
  const mind = await world.core.createMind({ title: "Brief", folderId: alpha.id });
  const start = await world.core.askInNote({ mindId: mind.id, pairingId, words: "Summarise." });
  if (start.kind !== "started") throw new Error(`Not started: ${start.kind}`);
  await turnEnd(world, start);
  await expect.poll(() => traces(world)).not.toEqual([]);
  return { world, harbour, alpha, pairingId };
}

describe("copies taken away just before the quit (#1741)", () => {
  it("removes a deleted Document's copy before the quit goes on", async () => {
    const { world, harbour } = await setUp();
    try {
      await world.core.deleteDocument(harbour.id);
      await world.core.closingFiles();
      expect(await traces(world)).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it("removes a copy whose Document left the shared Folder before the quit goes on", async () => {
    const { world, harbour } = await setUp();
    try {
      await world.core.assignDocumentGroup(harbour.id, null);
      await world.core.closingFiles();
      expect(await traces(world)).toEqual([]);
    } finally {
      await world.close();
    }
  });
});

describe("what the quit's limit cuts short (#1741)", () => {
  it("marks every idle conversation a deleted Document's removal is waiting for", async () => {
    const { world, harbour, alpha, pairingId } = await setUp();
    try {
      for (const title of ["Brief 2", "Brief 3", "Brief 4"]) {
        const mind = await world.core.createMind({ title, folderId: alpha.id });
        const start = await world.core.askInNote({ mindId: mind.id, pairingId, words: "Go." });
        if (start.kind !== "started") throw new Error(`Not started: ${start.kind}`);
        await turnEnd(world, start);
      }
      expect(new Set(world.seen.map((each) => each.conversationKey)).size).toBe(4);
      world.faults.holdNextSync = true;
      const fifth = await world.core.createMind({ title: "Brief 5", folderId: alpha.id });
      await world.core.askInNote({ mindId: fifth.id, pairingId, words: "Go." });
      await expect.poll(() => world.syncHeld()).toBe(true);
      world.faults.holdRemoves = true;

      await world.core.deleteDocument(harbour.id);
      void world.core.closingFiles();
      await world.core.markFilesUnfinished();
      world.core.close();

      const next = createConversationFilesStore({
        folderOf: async (key) => join(world.conversationsDir, key),
        conversationsRoot: () => world.conversationsDir,
        stateFile: world.stateFile,
      });
      await next.evict?.({ nowMs: Date.now(), idleMs: 24 * 60 * 60 * 1000 });
      expect(await traces(world)).toEqual([]);
    } finally {
      world.faults.holdRemoves = false;
      world.releaseRemoves();
      world.releaseSync();
      await world.close();
    }
  });

  it("marks every conversation for a removal of all the core started, saved state or not", async () => {
    const root = await createTempDataFolder();
    const stateFile = join(root, "conversation-files-dirs.json");
    const folderOf = async (key: string) => {
      const dir = join(root, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    const options = { folderOf, conversationsRoot: () => root, stateFile };
    const earlier = createConversationFilesStore(options);
    const item = { relPath: "Secret.md.txt", contentKey: "s", readContent: () => "Berth 4." };
    for (const key of ["recorded", "unrecorded"]) await earlier.sync(key, [item], "INDEX");
    const record = JSON.parse(await readFile(stateFile, "utf8")) as {
      conversations: Record<string, unknown>;
    };
    delete record.conversations.unrecorded;
    await writeFile(stateFile, JSON.stringify(record));

    const store = createConversationFilesStore(options);
    const closing = createFilesClosing(store);
    void closing.flows.track(new Promise(() => undefined), EVERY_CONVERSATION);
    closing.closingFiles();
    await closing.markUnfinished();

    const next = createConversationFilesStore(options);
    expect(await next.evict?.({ nowMs: Date.now(), idleMs: 24 * 60 * 60 * 1000 })).toBe(2);
    for (const key of ["recorded", "unrecorded"]) {
      expect(await readdir(join(root, key))).toEqual([]);
    }
  });
});
