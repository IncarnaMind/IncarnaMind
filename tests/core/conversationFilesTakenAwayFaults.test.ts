/**
 * Copies taken away when a clear goes wrong (#4392): a clear cut short by a quit is finished at the
 * next start before any request, and one the disk refuses is told to the User and tried again. Each
 * case reads every file under the conversations folder for the Document's name and text.
 */
import { chmod, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import {
  type ConversationFileSourceDoc,
  createConversationFilesSync,
} from "../../src/core/agents/conversationFilesSync";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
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
const LEDGER = { name: "Ledger", text: "qd0v3q" };

/** Every place under the conversations folder that still names or holds one of these Documents. */
async function traces(world: World, docs: readonly { name: string; text: string }[]) {
  const files = await filesUnder(world.conversationsDir, world.conversationsDir);
  const found: string[] = [];
  for (const [path, text] of files) {
    for (const doc of docs) {
      if (path.includes(doc.name) || text.includes(doc.name) || text.includes(doc.text)) {
        found.push(`${path}: ${doc.name}`);
      }
    }
  }
  return found;
}

async function setUp(stateFile?: string) {
  await buildAgentShim();
  const world = await startWorld({ stateFile });
  const alpha = await world.core.createLibraryGroup({ name: "Alpha", description: "" });
  const src = await createSourceFolder();
  const paths = [
    await writeSourceFile(src, "Harbour.md", `# Harbour\n\nThe fact ${HARBOUR.text} holds.\n`),
    await writeSourceFile(src, "Ledger.md", `# Ledger\n\nThe fact ${LEDGER.text} holds.\n`),
  ];
  const [harbour, ledger] = await addAndProcess(world.core, paths);
  if (!harbour || !ledger) throw new Error("Could not add the Documents");
  for (const doc of [harbour, ledger]) await world.core.assignDocumentGroup(doc.id, alpha.id);
  const pairingId = await connectProgram(world, "claude-code", [alpha.id]);
  const mind = await world.core.createMind({ title: "Brief", folderId: alpha.id });
  const start = await world.core.askInNote({ mindId: mind.id, pairingId, words: "Summarise." });
  if (start.kind !== "started") throw new Error(`Not started: ${start.kind}`);
  await turnEnd(world, start);
  await expect.poll(() => traces(world, [HARBOUR])).not.toEqual([]);
  return {
    world,
    harbour,
    ledger,
    pairingId,
    mindId: mind.id,
    conversationId: start.conversationId,
  };
}

/** Quits while the clear `act` started waits, and starts the app again. */
async function quitDuringClear(world: World, act: () => Promise<unknown>) {
  world.faults.holdClears = true;
  const acting = act().catch(() => undefined);
  await expect.poll(() => world.heldClears()).toBeGreaterThan(0);
  await world.restart(async () => {
    world.faults.holdClears = false;
    world.faults.dropMarks = false;
  });
  await acting;
}

describe("copies taken away when a clear goes wrong (#4392)", () => {
  it("a disconnected program's copies whose clear mark was lost go at the next start", async () => {
    const { world, pairingId } = await setUp();
    try {
      world.faults.dropMarks = true;
      await quitDuringClear(world, () => world.core.disconnectAgent(pairingId));
      const asked = world.seen.length;
      await expect.poll(() => traces(world, [HARBOUR, LEDGER]), { timeout: 5_000 }).toEqual([]);
      expect(world.seen.length).toBe(asked);
    } finally {
      await world.close();
    }
  });

  it("a deleted Note's copies whose clear a quit cut short go at the next start", async () => {
    const { world, mindId } = await setUp();
    try {
      await quitDuringClear(world, () => world.core.deleteMind(mindId));
      const asked = world.seen.length;
      await expect.poll(() => traces(world, [HARBOUR, LEDGER]), { timeout: 5_000 }).toEqual([]);
      expect(world.seen.length).toBe(asked);
    } finally {
      await world.close();
    }
  });

  it.skipIf(process.platform === "win32")(
    "a clear the disk refuses is told to the User, kept for the next start, and tried again",
    async () => {
      const { world, harbour, ledger, pairingId, conversationId } = await setUp();
      const told: string[] = [];
      world.core.on("agents.filesClearLeftBehind", ({ path }) => told.push(path));
      const alphaDir = join(world.conversationsDir, conversationId, "library", "Alpha");
      await chmod(alphaDir, 0o500);
      try {
        await world.core.deleteDocument(harbour.id);
        await expect.poll(() => told, { timeout: 10_000 }).toHaveLength(1);
        expect(told[0]).toContain(conversationId);
        const activity = await world.core.listAgentActivity(pairingId);
        expect(activity.some((entry) => entry.problem === "files-clear-failed")).toBe(true);
        const record = JSON.parse(await readFile(world.stateFile, "utf8")) as {
          conversations: Record<string, { pendingClear?: boolean }>;
        };
        expect(record.conversations[conversationId]?.pendingClear).toBe(true);
      } finally {
        await chmod(alphaDir, 0o700);
      }
      try {
        await world.core.deleteDocument(ledger.id);
        await expect.poll(() => traces(world, [HARBOUR, LEDGER]), { timeout: 10_000 }).toEqual([]);
      } finally {
        await world.close();
      }
    },
  );
});

// The state file's parent folder is locked, as the store restores its own folder's mode before a
// write: the app can neither read nor write the state while the conversations stay writable.
describe.skipIf(process.platform === "win32")(
  "copies taken away when the disk cannot write the state file (#4392)",
  () => {
    it.each(["the next deletion", "the next start"] as const)(
      "the User is told the folder, and the copies go at %s",
      async (then) => {
        const stateDir = join(await createTempDataFolder(), "state");
        await mkdir(join(stateDir, "nested"), { recursive: true });
        const { world, harbour, ledger, pairingId, conversationId } = await setUp(
          join(stateDir, "nested", "conversation-files-dirs.json"),
        );
        const told: string[] = [];
        world.core.on("agents.filesClearLeftBehind", ({ path }) => told.push(path));
        await chmod(stateDir, 0o400);
        try {
          await world.core.deleteDocument(harbour.id);
          await expect.poll(() => told, { timeout: 10_000 }).toHaveLength(1);
          expect(told[0]).toContain(conversationId);
          const activity = await world.core.listAgentActivity(pairingId);
          const failed = activity.filter((entry) => entry.problem === "files-clear-failed");
          expect(failed).toHaveLength(1);
          expect(failed[0]?.summary).toContain(conversationId);
        } finally {
          await chmod(stateDir, 0o700);
        }
        try {
          if (then === "the next deletion") {
            await world.core.deleteDocument(ledger.id);
            await expect
              .poll(() => traces(world, [HARBOUR, LEDGER]), { timeout: 10_000 })
              .toEqual([]);
            expect(told).toHaveLength(1);
          } else {
            await world.restart();
            // Deleted names stay in the manifest's bindings on purpose, for quotes by old paths.
            const readable = async () =>
              (await traces(world, [HARBOUR])).filter((at) => !at.includes(MANIFEST_FILE));
            await expect.poll(readable, { timeout: 10_000 }).toEqual([]);
          }
        } finally {
          await world.close();
        }
      },
    );
  },
);

// Two layouts of one conversation asked for at once run in turn in its lane, so the newer one,
// which reads the Library after the Document was deleted, has the last word. This drives the module.
describe("two layouts of one conversation at once (#4392)", () => {
  it("runs them in turn, and a Document deleted between them is not left", async () => {
    const base = await createTempDataFolder();
    const root = join(base, "conversations");
    const real = createConversationFilesStore({
      folderOf: async (key) => {
        const dir = join(root, key);
        await mkdir(dir, { recursive: true });
        return dir;
      },
      conversationsRoot: () => root,
      stateFile: join(base, "state.json"),
    });
    let letFirstOn: () => void = () => undefined;
    const firstHeld = new Promise<void>((resolve) => {
      letFirstOn = resolve;
    });
    let targets = 0;
    const store: ConversationFilesAdapter = {
      ...real,
      resolveTarget: async (key) => {
        targets += 1;
        if (targets === 1) await firstHeld;
        return (await real.resolveTarget?.(key)) ?? null;
      },
    };
    const doc = (id: string, name: string): ConversationFileSourceDoc => ({
      id,
      name,
      kind: "pdf",
      folderId: "f1",
      contentHash: `hash-${id}`,
      updatedAt: "2026-12-16T00:00:00.000Z",
      status: "ready",
      fileStatus: "available",
      failureReason: null,
    });
    const before = [doc("doc-stale", "StaleDoc"), doc("doc-kept", "Kept")];
    const after = [doc("doc-kept", "Kept")];
    // The older layout reads the Library as it was before the Document was deleted.
    const seenNow = () => (targets <= 1 ? before : after);
    const sync = createConversationFilesSync({
      store,
      reach: () => ({
        nothingShared: false,
        documentIds: new Set(seenNow().map((each) => each.id)),
        mindIds: new Set<string>(),
        notSharedCount: 0,
      }),
      folders: () => [{ id: "f1", name: "Alpha", parentId: null }],
      documents: () => seenNow(),
      minds: () => [],
      readUnits: (id) => [
        { page: 1, kind: "page", text: `${id} text qd0v9q`, label: null, anchors: null },
      ],
      readNoteText: () => "",
    });

    const older = sync.prepare("c1", "p1", "m1");
    let settled = false;
    const newer = sync.prepare("c1", "p1", "m1").then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(settled).toBe(false);
    expect(targets).toBe(1);
    expect(sync.inFlightIds().has("c1")).toBe(true);

    letFirstOn();
    await older;
    await newer;
    expect(targets).toBe(2);
    const files = await filesUnder(root, root);
    // The record keeps the path the deleted Document had, as after any deletion, so that path
    // never goes to another Document; no copy or index names it.
    const stale = [...files].filter(
      ([path, text]) =>
        !path.endsWith(".incarnamind-library-manifest.json") &&
        (path.includes("StaleDoc") || text.includes("doc-stale")),
    );
    expect(stale.map(([path]) => path)).toEqual([]);
    expect([...files.keys()].some((path) => path.endsWith("Alpha/Kept.txt"))).toBe(true);
  });
});

// Sharing that ends after the layout asked its reach but before it writes is not reached through
// the core's interface: no change can be made between the two from outside, so this drives the
// module.
describe("sharing that ends between the plan and the write (#4392)", () => {
  // protects=a Document taken away after the layout planned its copy and before it wrote it is never written: the layout asks the reach again and plans with it (#4392); fails_when=the copy is written with its text and stays readable until the reach watcher passes
  it("plans again and never writes the Document taken away", async () => {
    const base = await createTempDataFolder();
    const root = join(base, "conversations");
    const real = createConversationFilesStore({
      folderOf: async (key) => {
        const dir = join(root, key);
        await mkdir(dir, { recursive: true });
        return dir;
      },
      conversationsRoot: () => root,
      stateFile: join(base, "state.json"),
    });
    const written: string[] = [];
    const store: ConversationFilesAdapter = {
      ...real,
      sync: (key, items, ...rest) => {
        written.push(...items.map((item) => item.relPath));
        return real.sync(key, items, ...rest);
      },
    };
    const doc = (id: string, name: string): ConversationFileSourceDoc => ({
      id,
      name,
      kind: "pdf",
      folderId: "f1",
      contentHash: `hash-${id}`,
      updatedAt: "2026-12-16T00:00:00.000Z",
      status: "ready",
      fileStatus: "available",
      failureReason: null,
    });
    const docs = [doc("doc-gone", "Unshared"), doc("doc-kept", "Kept")];
    let asked = 0;
    const sync = createConversationFilesSync({
      store,
      reach: () => {
        asked += 1;
        return {
          nothingShared: false,
          documentIds: new Set(asked === 1 ? ["doc-gone", "doc-kept"] : ["doc-kept"]),
          mindIds: new Set<string>(),
          notSharedCount: 0,
        };
      },
      folders: () => [{ id: "f1", name: "Alpha", parentId: null }],
      documents: () => docs,
      minds: () => [],
      readUnits: (id) => [
        { page: 1, kind: "page", text: `${id} text qd0v8q`, label: null, anchors: null },
      ],
      readNoteText: () => "",
    });

    await sync.prepare("c1", "p1", "m1");
    const files = await filesUnder(root, root);
    expect(written.filter((path) => path.includes("Unshared"))).toEqual([]);
    expect(
      [...files].filter(([path, text]) => path.includes("Unshared") || text.includes("doc-gone")),
    ).toEqual([]);
    expect([...files.keys()].some((path) => path.endsWith("Alpha/Kept.txt"))).toBe(true);
  });

  it("clearAll aggregates multiple per-conversation clear failures into an AggregateError (throwSettled, #4689)", async () => {
    const base = await createTempDataFolder();
    const root = join(base, "conversations");
    const real = createConversationFilesStore({
      folderOf: async (key) => {
        const dir = join(root, key);
        await mkdir(dir, { recursive: true });
        return dir;
      },
      conversationsRoot: () => root,
      stateFile: join(base, "state.json"),
    });
    const store: ConversationFilesAdapter = {
      ...real,
      clear: async (key) => {
        throw new Error(`disk refused ${key}`);
      },
    };
    const sync = createConversationFilesSync({
      store,
      reach: () => ({
        nothingShared: false,
        documentIds: new Set(["doc-1"]),
        mindIds: new Set<string>(),
        notSharedCount: 0,
      }),
      folders: () => [{ id: "f1", name: "Alpha", parentId: null }],
      documents: () => [
        {
          id: "doc-1",
          name: "Harbour",
          kind: "pdf",
          folderId: "f1",
          contentHash: "hash-1",
          updatedAt: "2026-12-16T00:00:00.000Z",
          status: "ready",
          fileStatus: "available",
          failureReason: null,
        },
      ],
      minds: () => [],
      readUnits: () => [
        { page: 1, kind: "page", text: "Harbour text", label: null, anchors: null },
      ],
      readNoteText: () => "",
    });
    await sync.prepare("c1", "p1", "m1");
    await sync.prepare("c2", "p1", "m2");

    let caught: unknown;
    try {
      await sync.clearAll();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AggregateError);
    expect((caught as AggregateError).errors).toHaveLength(2);
    expect((caught as AggregateError).message).toBe(
      "Failed to clear one or more mirrored Library folders.",
    );
  });
});
