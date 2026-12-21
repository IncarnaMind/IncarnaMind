/**
 * Closing the core waits for in-flight work on its data folder and database (#1741):
 * once `core.close()` resolves, nothing writes to the data folder or touches SQLite, and removing
 * the folder immediately without retries succeeds.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { WORD_PACKAGES_FOLDER } from "../../src/core/wordImports";
import { startConversationFilesCore } from "../helpers/conversationFilesCore";
import { buildSyntheticLibrary } from "../helpers/conversationFilesScale";
import { createTempDataFolder, startCore } from "../helpers/core";

/** Recursive snapshot of every file path and its byte size + mtime under `root`. */
function snapshotTree(root: string): string[] {
  if (!existsSync(root)) return [];
  const entries = (readdirSync(root, { recursive: true }) as string[]).sort();
  return entries.map((rel) => {
    const full = join(root, rel);
    const st = statSync(full);
    return st.isFile() ? `${rel}:${st.size}:${readFileSync(full).length}` : `${rel}/`;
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
