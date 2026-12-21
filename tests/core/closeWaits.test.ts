/**
 * Closing the core waits for in-flight work on its data folder and database (#1741):
 * once `core.close()` resolves, nothing writes to the data folder or touches SQLite, and removing
 * the folder immediately without retries succeeds.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ConversationFilesAdapter } from "../../src/core/agents/conversationFilesAdapter";
import { createConversationFilesSync } from "../../src/core/agents/conversationFilesSync";
import { createForget } from "../../src/core/agents/ownAiConversations/forget";
import { createHeldTurns } from "../../src/core/agents/ownAiConversations/heldTurns";
import { createConversationSessions } from "../../src/core/agents/sessionState";
import { createWebPages } from "../../src/core/documents/web";
import { openDatabase } from "../../src/core/storage";
import { WORD_PACKAGES_FOLDER } from "../../src/core/wordImports";
import { startConversationFilesCore } from "../helpers/conversationFilesCore";
import { buildSyntheticLibrary } from "../helpers/conversationFilesScale";
import { createTempDataFolder, startCore } from "../helpers/core";

/** Recursive snapshot of every file path, its mtime and SHA-256 content digest under `root`. */
function snapshotTree(root: string): string[] {
  if (!existsSync(root)) return [];
  const entries = (readdirSync(root, { recursive: true }) as string[]).sort();
  return entries.map((rel) => {
    const full = join(root, rel);
    const st = statSync(full);
    if (!st.isFile()) return `${rel}/`;
    const digest = createHash("sha256").update(readFileSync(full)).digest("hex");
    return `${rel}:${st.size}:${st.mtimeMs}:${digest}`;
  });
}

describe("core.close() waits for in-flight work before resolving (#1741)", () => {
  // protects=closing the core mid-layout of a large Folder stops and awaits conversation-file writes and DB access before resolving; fails_when=files are written or SQLite is read after await core.close() resolves
  it("writes no files and makes no database calls after core.close() resolves mid-layout of a large Folder", async () => {
    const errors: unknown[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args) => {
      errors.push(args);
    });
    const dataDir = await mkdtemp(join(tmpdir(), "incarnamind-close-waits-"));
    try {
      const conversationsDir = join(dataDir, "conversation-files");
      const env = await startConversationFilesCore({
        dataDir,
        conversationsDir,
        stateFile: join(dataDir, "conversation-files-dirs.json"),
      });
      const { core, pairing } = env;
      await buildSyntheticLibrary(core, dataDir, await createTempDataFolder(), 250);
      const mind = await core.createMind({ title: "Close Mid-Layout Note" });

      // Start laying out the 250-Document Folder for a conversation, then close mid-flight.
      const askPromise = core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Summarise this Folder.",
      });

      // Let layout enter its write phase (past the initial sync setup) before closing.
      await vi.waitFor(
        () => {
          expect(env.counts.reads).toBeGreaterThan(0);
        },
        { timeout: 10_000, interval: 5 },
      );

      await core.close();
      const atClose = snapshotTree(dataDir);

      // Give any leaked background work time to run after close() resolved.
      await askPromise.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 150));

      const afterWait = snapshotTree(dataDir);
      expect(afterWait).toEqual(atClose);
      expect(
        errors.filter((args) => JSON.stringify(args).includes("database is not open")),
      ).toEqual([]);

      // Removing the data folder immediately with zero retries must succeed.
      await rm(dataDir, { recursive: true, force: true, maxRetries: 0 });
      expect(existsSync(dataDir)).toBe(false);
    } finally {
      errorSpy.mockRestore();
      await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }, 60_000);

  // protects=immediate removal right after await core.close() succeeds without waiting for extra ticks (#4910)
  it("allows immediate folder removal right after core.close() mid-layout", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "incarnamind-close-immediate-"));
    try {
      const env = await startConversationFilesCore({
        dataDir,
        conversationsDir: join(dataDir, "conversation-files"),
        stateFile: join(dataDir, "conversation-files-dirs.json"),
      });
      await buildSyntheticLibrary(env.core, dataDir, await createTempDataFolder(), 120);
      const mind = await env.core.createMind({ title: "Immediate Remove Note" });

      const askPromise = env.core.askInNote({
        mindId: mind.id,
        pairingId: env.pairing.id,
        words: "Summarise this Folder.",
      });
      await vi.waitFor(() => expect(env.counts.reads).toBeGreaterThan(0), {
        timeout: 10_000,
        interval: 5,
      });

      await env.core.close();
      await rm(dataDir, { recursive: true, force: true, maxRetries: 0 });
      expect(existsSync(dataDir)).toBe(false);
      await askPromise.catch(() => undefined);
    } finally {
      await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }, 60_000);

  // protects=when one Trash removal fails during deletePermanently, core.close() still waits for sibling removals (#4910)
  it("waits for sibling Trash removals when one fails during deletePermanently", async () => {
    const dataDir = await createTempDataFolder();
    let releaseSecond: (() => void) | undefined;
    const secondDone = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let calls = 0;
    const core = startCore(dataDir, {
      requestTraces: {
        open: () => () => undefined,
        remove: async () => {
          calls++;
          if (calls === 1) throw new Error("first trace removal failed");
          await secondDone;
          return true;
        },
        removePairing: async () => undefined,
      },
    });
    const m1 = await core.createMind({ title: "Trash One" });
    const m2 = await core.createMind({ title: "Trash Two" });
    await core.deleteMind(m1.id);
    await core.deleteMind(m2.id);

    const purging = core.deletePermanently([
      { kind: "mind", id: m1.id },
      { kind: "mind", id: m2.id },
    ]);
    await expect(purging).rejects.toThrow("first trace removal failed");

    let closed = false;
    const closing = core.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(closed).toBe(false);

    releaseSecond?.();
    await closing;
    expect(closed).toBe(true);
  });

  // protects=webPages.dropPurged() waits for all snapshot removals to settle before propagating a failure (#4910)
  it("webPages.dropPurged waits for sibling snapshot removals when one rm fails", async () => {
    const dataDir = await createTempDataFolder();
    const seed = startCore(dataDir);
    await seed.close();
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    try {
      const dirPath = join(dataDir, "not-a-file");
      const filePath = join(dataDir, "snap.html");
      await mkdir(dirPath, { recursive: true });
      await writeFile(filePath, "<html>bye</html>");
      const at = new Date().toISOString();
      db.run(
        `INSERT INTO documents (id, content_hash, name, kind, size, status, path, source_kind, relative_path, file_status, purged_at, created_at, updated_at)
         VALUES ('w1', 'h1', 'One', 'web', 10, 'ready', ?, 'data-folder', 'w1', 'available', ?, ?, ?),
                ('w2', 'h2', 'Two', 'web', 10, 'ready', ?, 'data-folder', 'w2', 'available', ?, ?, ?)`,
        [dirPath, at, at, at, filePath, at, at, at],
      );
      const webPages = createWebPages({
        db,
        dataDir,
        now: () => at,
        documents: {} as never,
        languages: () => ["en"],
        fetch: async () => {
          throw new Error("no network");
        },
        pictureFetch: async () => {
          throw new Error("no network");
        },
        keepLookByDefault: () => false,
        localOnly: () => true,
        signal: new AbortController().signal,
      });
      await expect(webPages.dropPurged()).rejects.toThrow();
      expect(existsSync(filePath)).toBe(false);
    } finally {
      db.close();
    }
  });

  // protects=a turn stopped by quitting does not query a closed database for held messages (#4910)
  it("does not query a closed database for held messages when forget unwinds after quit", async () => {
    const dataDir = await createTempDataFolder();
    const db = openDatabase(join(dataDir, "incarnamind.db"));
    const lifetime = new AbortController();
    const running = new Map();
    const preflighting = new Map();
    const held = new Map([
      [
        "conv-1",
        [
          {
            turnId: "turn-held",
            mindId: "mind-1",
            words: "follow up",
            pairing: { id: "pair-1", client: "claude-code" } as never,
            model: null,
            scope: null,
            editors: new Set<string>(),
          },
        ],
      ],
    ]);
    const deleting = new Map<string, number>();
    let releaseRun: (() => void) | undefined;
    const ended = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    running.set("conv-1", { conversationId: "conv-1", stop: new AbortController(), ended });

    const options = {
      now: () => new Date().toISOString(),
      newId: () => "id-1",
      lifetime: lifetime.signal,
      log: { info: () => {}, warn: () => {}, error: () => {}, exception: () => {} },
      agentName: () => "Claude Code",
      heldBack: () => null,
      titleOf: () => "Note",
    } as never;

    const heldTurns = createHeldTurns({
      options,
      db,
      running,
      preflighting,
      held: held as never,
      askers: new Map(),
      windowless: new Set(),
      formatOrCheckTurn: (() => ({ ok: true, words: "follow up" })) as never,
      unhold: () => null,
      toldHeld: () => {},
      isDeleting: (id) => (deleting.get(id) ?? 0) > 0,
      conversationById: (id) =>
        db.get("SELECT * FROM own_ai_conversations WHERE id = ?", [id]) ?? null,
      heldUnsent: () => {
        db.run("SELECT 1");
        return true;
      },
      preflightThenBegin: async () =>
        ({
          kind: "started",
          pairing: { id: "pair-1" },
          conversationId: "conv-1",
          turnId: "t",
        }) as never,
    });

    const forgetter = createForget({
      options,
      db,
      running,
      preflighting,
      held: held as never,
      deleting,
      fallbackPartBound: new Set(),
      chosenModes: new Map(),
      chosenModels: new Map(),
      ownModes: new Map(),
      modeBefore: new Map(),
      refusedModes: new Map(),
      ranOn: new Map(),
      checkNumberings: new Map(),
      lastEnded: new Map(),
      sessions: createConversationSessions(),
      closeWarmLeases: async () => undefined,
      filesCleanup: { clearAndPurge: async () => undefined } as never,
      nextHeld: heldTurns.nextHeld,
      conversationById: () => null,
    });

    const forgetting = forgetter.forget([{ id: "conv-1" }], (ids) => [...ids]);
    running.delete("conv-1");
    lifetime.abort();
    db.close();
    releaseRun?.();

    await expect(forgetting).resolves.toEqual([]);
  });

  // protects=turning connected AIs off and quitting at once does not fail with "database is not open" (#4910)
  it("does not fail with database is not open when turning connected AIs off right before close", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    await core.setAgentsEnabled(true);

    const disabling = core.setAgentsEnabled(false);
    const closing = core.close();
    const [disabledResult] = await Promise.allSettled([disabling, closing]);
    expect(disabledResult.status).toBe("fulfilled");
  });

  // protects=stale conversation-file copies written just as quit begins are still removed (#4910)
  it("removes conversation-file copies when their layout went stale just as the app quit", async () => {
    const closing = new AbortController();
    let releaseSync: (() => void) | undefined;
    const syncGate = new Promise<void>((resolve) => {
      releaseSync = resolve;
    });
    const cleared: string[] = [];
    const store: ConversationFilesAdapter = {
      sync: async (_id, _items, _index, libraryDir) => {
        await syncGate;
        return { libraryDir: libraryDir ?? "library" };
      },
      clear: async (id) => {
        cleared.push(id);
      },
      clearAll: async () => undefined,
    };
    const sync = createConversationFilesSync({
      store,
      closing: closing.signal,
      reach: () => ({
        documentIds: new Set<string>(),
        mindIds: new Set<string>(),
        notSharedCount: 0,
        nothingShared: false,
      }),
      folders: () => [],
      folderByDocument: () => new Map(),
      documents: () => [],
      minds: () => [],
      readUnits: () => [],
      readNoteText: () => "",
    });

    const preparing = sync.prepare("conv-stale", "pair-1", "mind-1");
    await new Promise((resolve) => setTimeout(resolve, 20));
    sync.cancelAsked("conv-stale");
    closing.abort();
    releaseSync?.();

    await preparing;
    expect(cleared).toContain("conv-stale");
  });

  // protects=closing immediately after start waits for startup library reconciliation and purge sweeps without touching a closed SQLite database; fails_when=startup library or wordImports work runs after db.close() and prints database is not open
  it("finishes startup scans and purge cleanups without touching a closed database", async () => {
    const errors: unknown[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args) => {
      errors.push(args);
    });
    try {
      for (let i = 0; i < 6; i++) {
        const dataDir = await createTempDataFolder();
        await mkdir(join(dataDir, WORD_PACKAGES_FOLDER), { recursive: true });
        await writeFile(join(dataDir, WORD_PACKAGES_FOLDER, `orphan-${i}.docx`), "orphan");
        const core = startCore(dataDir);
        await new Promise((resolve) => setTimeout(resolve, i * 5));
        await core.close();
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(
        errors.filter((args) => JSON.stringify(args).includes("database is not open")),
      ).toEqual([]);
    } finally {
      errorSpy.mockRestore();
    }
  });

  // protects=closing an idle core closes SQLite synchronously before close() returns so -wal and -shm are gone without awaiting; fails_when=db.close() waits on non-DB teardown when nothing DB-using is running
  it("closes the database before close() returns when nothing is under way", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir);
    await core.createMind({ title: "Idle close note" });

    const closed = core.close();
    expect(existsSync(join(dataDir, "incarnamind.db"))).toBe(true);
    expect(existsSync(join(dataDir, "incarnamind.db-wal"))).toBe(false);
    expect(existsSync(join(dataDir, "incarnamind.db-shm"))).toBe(false);
    await closed;
  });
});
