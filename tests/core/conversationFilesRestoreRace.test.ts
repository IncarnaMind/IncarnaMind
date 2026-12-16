/**
 * Proves that on a restored unrecorded folder, a User file written into an already-walked
 * subfolder while SHA-256 verification is hashing a later file survives both an idle sweep
 * (`evict`) and Clear all (`clearAll`), and is reported as left behind with one log line (#4392).
 */

import { cp, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Logger } from "../../src/core/adapters";
import { UnverifiedConversationFolderError } from "../../src/core/agents/conversationFilesAdapter";
import {
  CONVERSATION_INDEX_HEADER,
  CONVERSATION_LIBRARY_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import { createConversationFilesStore } from "../../src/main/conversationFiles";

type OpenHook = (absPath: string) => Promise<boolean> | boolean;
const hooks: { beforeOpen?: OpenHook } = {};

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const open: typeof actual.open = async (...args) => {
    const hook = hooks.beforeOpen;
    if (hook && typeof args[1] === "number" && (await hook(String(args[0])))) {
      hooks.beforeOpen = undefined;
    }
    return actual.open(...args);
  };
  return { ...actual, open, default: { ...actual, open } };
});

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  hooks.beforeOpen = undefined;
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function simulateBackupRestore(srcDir: string, destDir: string): Promise<void> {
  await cp(srcDir, destDir, { recursive: true, preserveTimestamps: false });
  const shifted = new Date(Date.now() - 120_000);
  const touchTree = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await touchTree(full);
      else if (entry.isFile()) await utimes(full, shifted, shifted);
    }
  };
  await touchTree(destDir);
}

describe("restored unrecorded folder removal race during SHA-256 verification (#4392)", () => {
  for (const action of ["sweep", "clearAll"] as const) {
    it(`preserves a User file written into an already-walked subfolder during hashing on ${action}, logs once, and reports left behind on clearAll`, async () => {
      const base = await makeTempDir(`im-4392-hash-race-${action}-`);
      const oldRoot = join(base, "old-convs");
      const restoredRoot = join(base, "restored-convs");
      await mkdir(oldRoot, { recursive: true });

      const seedStore = createConversationFilesStore({
        folderOf: (key) => join(oldRoot, key),
        conversationsRoot: () => oldRoot,
        stateFile: join(base, "old-state.json"),
      });
      await seedStore.sync(
        "conv-race",
        [
          { relPath: "Docs/A.txt", contentKey: "k-a", readContent: () => "alpha copy\n" },
          { relPath: "Docs/Sub/B.txt", contentKey: "k-b", readContent: () => "beta copy\n" },
        ],
        `${CONVERSATION_INDEX_HEADER}\n`,
        undefined,
        1_000,
      );

      await simulateBackupRestore(oldRoot, restoredRoot);
      await rm(oldRoot, { recursive: true, force: true });

      const convDir = join(restoredRoot, "conv-race");
      const lateFile = join(convDir, CONVERSATION_LIBRARY_DIR, "Docs", "late-during-hash.txt");
      const triggerSuffix = join("conv-race", CONVERSATION_LIBRARY_DIR, "Docs", "Sub", "B.txt");

      const warnings: Array<{ event: string; fields?: Record<string, unknown> }> = [];
      const log: Logger = {
        info: () => undefined,
        warn: (event, fields) =>
          warnings.push({ event, fields: fields as Record<string, unknown> | undefined }),
        error: () => undefined,
      };
      const store = createConversationFilesStore({
        folderOf: (key) => join(restoredRoot, key),
        conversationsRoot: () => restoredRoot,
        stateFile: join(base, "fresh-state.json"),
        log,
      });

      let hookFired = false;
      hooks.beforeOpen = async (absPath) => {
        if (!absPath.endsWith(triggerSuffix)) return false;
        await writeFile(lateFile, "User wrote this while hashing\n", "utf8");
        hookFired = true;
        return true;
      };

      if (action === "sweep") {
        const evicted = await store.evict?.({ nowMs: 500_000, idleMs: 1_000 });
        expect(hookFired).toBe(true);
        expect(evicted).toBe(0);
        expect(await readFile(lateFile, "utf8")).toBe("User wrote this while hashing\n");
        expect(
          warnings.filter((w) => w.event === "agents.conversationFiles.ambiguousOrphan"),
        ).toHaveLength(1);

        // A second sweep keeps the User file and does not repeat the warning.
        expect(await store.evict?.({ nowMs: 600_000, idleMs: 1_000 })).toBe(0);
        expect(await readFile(lateFile, "utf8")).toBe("User wrote this while hashing\n");
        expect(
          warnings.filter((w) => w.event === "agents.conversationFiles.ambiguousOrphan"),
        ).toHaveLength(1);
      } else {
        let caught: unknown;
        try {
          await store.clearAll();
        } catch (error) {
          caught = error;
        }
        expect(hookFired).toBe(true);
        expect(caught).toBeInstanceOf(UnverifiedConversationFolderError);
        expect((caught as UnverifiedConversationFolderError).folderPath).toBe(convDir);
        expect(await readFile(lateFile, "utf8")).toBe("User wrote this while hashing\n");
        expect(
          warnings.filter((w) => w.event === "agents.conversationFiles.ambiguousOrphan"),
        ).toHaveLength(1);
      }
    });
  }
});
