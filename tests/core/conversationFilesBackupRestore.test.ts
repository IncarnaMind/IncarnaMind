/**
 * Tests for backup-restore / new-Mac / chmod / sync-tool metadata drift on mirrored conversation
 * copies (Part of `#4392`, comment 7749056889):
 * (a) A conversation's next request works and reads fresh copies.
 * (b) Old copies do not grow with each request or sweep and stay bounded (verified by SHA-256
 *     content hash + `CONVERSATION_INDEX_HEADER` even after inode / ctime / mtime change).
 * (c) Unverified folders (User file added, same-size byte edit, legacy manifest without SHA-256,
 *     or missing manifest) are left in place untouched, never reported to the User on idle sweep,
 *     and logged at most once per folder per run across five sweeps (zero when switch is off).
 */

import { createHash } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import type { Logger, OwnAiRunner } from "../../src/core/adapters";
import { UnverifiedConversationFolderError } from "../../src/core/agents/conversationFilesAdapter";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_HEADER,
  CONVERSATION_LIBRARY_DIR,
  CONVERSATION_LIBRARY_FALLBACK_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MAX_UNSAFE_RECORD_SKIPS } from "../../src/main/conversationFilesEvict";
import { createHostConversationFilesAdapters } from "../../src/main/conversationFilesHost";
import {
  MANIFEST_FILE,
  type ManifestData,
  parseManifest,
} from "../../src/main/conversationFilesIo";
import {
  removeVerifiedSubfolder,
  verifyManifestOwnsDirWithIds,
} from "../../src/main/conversationFilesVerifiedRemove";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

interface Agent {
  close?(): Promise<void>;
}

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await chmod(dir, 0o700).catch(() => undefined);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function captureWarnings() {
  const warnings: Array<{ event: string; fields?: Record<string, unknown> }> = [];
  const log: Logger = {
    info: () => undefined,
    warn: (event, fields) =>
      warnings.push({ event, fields: fields as Record<string, unknown> | undefined }),
    error: () => undefined,
  };
  return { log, warnings };
}

const sampleItem = (relPath: string, body: string) => ({
  relPath,
  contentKey: `k:${relPath}:${body}`,
  readContent: () => body,
});

/** Copies a directory to a new path so every file receives a fresh inode, ctime, and mtime. */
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

async function waitTurnEnded(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
): Promise<NoteTurnEvent> {
  if (start.kind !== "started" && start.kind !== "sent") {
    throw new Error(`Expected started/sent, got ${start.kind}`);
  }
  const { turnId } = start;
  const done = () =>
    events.find(
      (each) =>
        each.turnId === turnId &&
        (each.state === "landed" || each.state === "failed" || each.state === "stopped"),
    );
  const existing = done();
  if (existing) return existing;
  return new Promise<NoteTurnEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`Turn ${turnId} did not end in time`));
    }, 20_000);
    const off = core.on("agents.noteTurn", (event) => {
      if (
        event.turnId === turnId &&
        (event.state === "landed" || event.state === "failed" || event.state === "stopped")
      ) {
        clearTimeout(timer);
        off();
        resolve(event);
      }
    });
  });
}

describe("conversation files after backup restore, new Mac migration, or metadata touch (#4392)", () => {
  it("new Mac migration / backup restore: sweeps, clearAll, and moved-root/symlink clears remove restored copies by SHA-256 without leaving unbounded orphans or logging warnings", async () => {
    const base = await makeTempDir("im-4392-backup-migrate-");
    const oldRoot = join(base, "old-mac-convs");
    const newRoot = join(base, "new-mac-convs");
    const stateFile = join(base, "state.json");
    await mkdir(oldRoot, { recursive: true });

    const oldStore = createConversationFilesStore({
      folderOf: (key) => join(oldRoot, key),
      conversationsRoot: () => oldRoot,
      stateFile,
    });
    for (let i = 1; i <= 4; i += 1) {
      await oldStore.sync(
        `conv-${i}`,
        [sampleItem(`Docs/Report-${i}.txt`, `Report body ${i}\n`)],
        `${CONVERSATION_INDEX_HEADER}\n- library/Docs/Report-${i}.txt\n`,
        undefined,
        1_000,
      );
    }

    // Confirm original inodes differ after backup copy to newRoot (and oldRoot no longer exists on the new Mac).
    const origIno = lstatSync(
      join(oldRoot, "conv-1", CONVERSATION_LIBRARY_DIR, "Docs/Report-1.txt"),
      { bigint: true },
    ).ino;
    await simulateBackupRestore(oldRoot, newRoot);
    await rm(oldRoot, { recursive: true, force: true });
    const restoredIno = lstatSync(
      join(newRoot, "conv-1", CONVERSATION_LIBRARY_DIR, "Docs/Report-1.txt"),
      { bigint: true },
    ).ino;
    expect(restoredIno).not.toBe(origIno);

    // (1) Startup / idle sweep on the new Mac cleans ALL restored copies even though state.json pointed to oldRoot
    // and every file's inode, ctime, and mtime changed.
    const migrateLog = captureWarnings();
    const newStore = createConversationFilesStore({
      folderOf: (key) => join(newRoot, key),
      conversationsRoot: () => newRoot,
      stateFile,
      log: migrateLog.log,
    });
    const evicted = await newStore.evict?.({ nowMs: 500_000, idleMs: 1_000 });
    expect(evicted).toBe(4);
    for (let i = 1; i <= 4; i += 1) {
      expect(existsSync(join(newRoot, `conv-${i}`, CONVERSATION_LIBRARY_DIR))).toBe(false);
      expect(existsSync(join(newRoot, `conv-${i}`, MANIFEST_FILE))).toBe(false);
    }
    expect(migrateLog.warnings).toHaveLength(0);

    // (2) Backup restore with missing state.json: clearAll() (Local mode) and evict() still remove restored copies.
    const backupSrc = join(base, "src-no-state");
    const restoredRoot = join(base, "restored-no-state");
    await mkdir(backupSrc, { recursive: true });
    const seedStore = createConversationFilesStore({
      folderOf: (key) => join(backupSrc, key),
      conversationsRoot: () => backupSrc,
      stateFile: join(base, "seed-state.json"),
    });
    await seedStore.sync(
      "conv-local",
      [sampleItem("Docs/Local.txt", "Local copy\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    await simulateBackupRestore(backupSrc, restoredRoot);
    const localLog = captureWarnings();
    const clearAllStore = createConversationFilesStore({
      folderOf: (key) => join(restoredRoot, key),
      conversationsRoot: () => restoredRoot,
      stateFile: join(base, "empty-state.json"),
      log: localLog.log,
    });
    await clearAllStore.clearAll();
    expect(existsSync(join(restoredRoot, "conv-local", CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(existsSync(join(restoredRoot, "conv-local", MANIFEST_FILE))).toBe(false);
    expect(localLog.warnings).toHaveLength(0);

    // (3) chmod / utimes (ctime/mtime drift):
    // - symlink pointing INSIDE root verifies via SHA-256 and removes on attempt 3;
    // - recorded old root verifies via SHA-256 and removes on attempt 3;
    // - symlink pointing OUTSIDE root is NEVER removed from (even with matching SHA-256), keeps
    //   record, and reports the target folder path.
    const symRoot = join(base, "sym-root");
    const symOldRoot = join(base, "sym-old-root");
    const symOutside = join(base, "sym-outside");
    const symState = join(base, "sym-state.json");
    await mkdir(symRoot, { recursive: true });
    await mkdir(symOldRoot, { recursive: true });
    await mkdir(symOutside, { recursive: true });

    const oldChmodStore = createConversationFilesStore({
      folderOf: (key) => join(symOldRoot, key),
      conversationsRoot: () => symOldRoot,
      stateFile: symState,
    });
    await oldChmodStore.sync(
      "conv-old-chmod",
      [sampleItem("Docs/OldChmod.txt", "Old root chmod body\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    if (process.platform !== "win32") {
      await chmod(
        join(symOldRoot, "conv-old-chmod", CONVERSATION_LIBRARY_DIR, "Docs/OldChmod.txt"),
        0o644,
      );
    }

    const symStore = createConversationFilesStore({
      folderOf: (key) => join(symRoot, key),
      conversationsRoot: () => symRoot,
      stateFile: symState,
    });
    for (let i = 1; i < MAX_UNSAFE_RECORD_SKIPS; i += 1) {
      await expect(symStore.clear("conv-old-chmod")).rejects.toThrow();
    }
    await expect(symStore.clear("conv-old-chmod")).resolves.toBeUndefined();
    expect(existsSync(join(symOldRoot, "conv-old-chmod", CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(existsSync(join(symOldRoot, "conv-old-chmod", MANIFEST_FILE))).toBe(false);

    await symStore.sync(
      "conv-chmod-inside",
      [sampleItem("Docs/Chmod.txt", "Chmod body\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    const movedChmodInside = join(symRoot, "moved-chmod-inside");
    await simulateBackupRestore(join(symRoot, "conv-chmod-inside"), movedChmodInside);
    await rm(join(symRoot, "conv-chmod-inside"), { recursive: true, force: true });
    if (process.platform !== "win32") {
      await chmod(join(movedChmodInside, CONVERSATION_LIBRARY_DIR, "Docs/Chmod.txt"), 0o644);
    }
    await symlink(movedChmodInside, join(symRoot, "conv-chmod-inside"));

    for (let i = 1; i < MAX_UNSAFE_RECORD_SKIPS; i += 1) {
      await expect(symStore.clear("conv-chmod-inside")).rejects.toThrow();
    }
    await expect(symStore.clear("conv-chmod-inside")).resolves.toBeUndefined();
    expect(existsSync(join(movedChmodInside, CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(existsSync(join(movedChmodInside, MANIFEST_FILE))).toBe(false);

    await symStore.sync(
      "conv-chmod-outside",
      [sampleItem("Docs/ChmodOut.txt", "Outside chmod body\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    const movedChmodOutside = join(symOutside, "conv-chmod-outside");
    await simulateBackupRestore(join(symRoot, "conv-chmod-outside"), movedChmodOutside);
    await rm(join(symRoot, "conv-chmod-outside"), { recursive: true, force: true });
    if (process.platform !== "win32") {
      await chmod(join(movedChmodOutside, CONVERSATION_LIBRARY_DIR, "Docs/ChmodOut.txt"), 0o644);
    }
    await symlink(movedChmodOutside, join(symRoot, "conv-chmod-outside"));

    for (let i = 1; i <= MAX_UNSAFE_RECORD_SKIPS + 1; i += 1) {
      let caught: unknown;
      try {
        await symStore.clear("conv-chmod-outside");
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(UnverifiedConversationFolderError);
      expect((caught as UnverifiedConversationFolderError).folderPath).toBe(
        join(symRoot, "conv-chmod-outside"),
      );
    }
    expect(
      await readFile(
        join(movedChmodOutside, CONVERSATION_LIBRARY_DIR, "Docs/ChmodOut.txt"),
        "utf8",
      ),
    ).toBe("Outside chmod body\n");
    expect(existsSync(join(movedChmodOutside, MANIFEST_FILE))).toBe(true);
  });

  it("next request after backup restore works, reads fresh updated copies, reuses library/ without multiplying fallback folders, and stays bounded across requests and sweeps", async () => {
    const base = await makeTempDir("im-4392-backup-next-turn-");
    const oldRoot = join(base, "old-convs");
    const newRoot = join(base, "new-convs");
    const stateFile = join(base, "state.json");
    await mkdir(oldRoot, { recursive: true });

    let activeRoot = oldRoot;
    const seenTexts: string[] = [];
    const folderFor = async (key: string) => {
      const dir = join(activeRoot, key);
      await mkdir(dir, { recursive: true });
      return dir;
    };
    const { log, warnings } = captureWarnings();
    const store = createConversationFilesStore({
      folderOf: folderFor,
      conversationsRoot: () => activeRoot,
      stateFile,
      log,
    });
    const runner: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready" }),
      choosesModes: () => false,
      folder: folderFor,
      purge: async () => true,
      async run(request: RunRequest): Promise<RunEnd> {
        const folder = request.conversation
          ? await folderFor(request.conversation.key)
          : activeRoot;
        const idx = await readFile(
          join(folder, CONVERSATION_LIBRARY_DIR, CONVERSATION_INDEX_FILE),
          "utf8",
        );
        const rels = [...idx.matchAll(/^- library\/([^\s|]+)/gm)].map((m) => m[1] ?? "");
        const contents = await Promise.all(
          rels.map((rel) => readFile(join(folder, CONVERSATION_LIBRARY_DIR, rel), "utf8")),
        );
        seenTexts.push(contents.join("\n---\n"));
        const agent = (await connectLegacyAgent(request.server)) as unknown as Agent;
        try {
          return { kind: "finished", reply: "Ok." };
        } finally {
          await agent.close?.();
        }
      },
    };
    const { core } = await startAgentsCore(checkingModel({}), {
      ownAi: runner,
      conversationFiles: true,
      conversationFilesStore: store,
      log,
    });
    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));

    try {
      const { pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });
      const folder = await core.createLibraryGroup({ name: "Backup", description: "" });
      const src = await createSourceFolder();
      const docFile = await writeSourceFile(src, "Brief.md", "Version one before backup.");
      const [doc] = await addAndProcess(core, [docFile]);
      if (!doc) throw new Error("Failed to add doc");
      await core.assignDocumentGroup(doc.id, folder.id);
      const mind = await core.createMind({ title: "Backup Note", folderId: folder.id });

      // Turn 1 on oldRoot.
      const t1 = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "First request.",
      });
      expect((await waitTurnEnded(core, t1, events)).state).toBe("landed");
      const convId = t1.kind === "started" ? t1.conversationId : "";
      expect(seenTexts[0]).toContain("Version one before backup.");

      // Simulate backup restore to newRoot (all inodes/ctimes/mtimes changed) and add a new Document.
      await simulateBackupRestore(oldRoot, newRoot);
      await rm(oldRoot, { recursive: true, force: true });
      activeRoot = newRoot;
      const freshFile = await writeSourceFile(
        src,
        "FreshAfterRestore.md",
        "Version two fresh after restore.",
      );
      const [freshDoc] = await addAndProcess(core, [freshFile]);
      if (!freshDoc) throw new Error("Failed to add fresh doc");
      await core.assignDocumentGroup(freshDoc.id, folder.id);

      // Turn 2 & Turn 3 after restore: read fresh copy, reuse library/, no fallback dirs created.
      for (const words of ["Second request after restore.", "Third request after restore."]) {
        const turn = await core.askInNote({
          mindId: mind.id,
          pairingId: pairing.id,
          conversationId: convId,
          words,
        });
        expect((await waitTurnEnded(core, turn, events)).state).toBe("landed");
      }
      expect(seenTexts[1]).toContain("Version one before backup.");
      expect(seenTexts[1]).toContain("Version two fresh after restore.");
      expect(seenTexts[2]).toContain("Version two fresh after restore.");
      const entries = await readdir(join(newRoot, convId));
      expect(entries.filter((name) => name.startsWith(CONVERSATION_LIBRARY_FALLBACK_DIR))).toEqual(
        [],
      );
      expect(warnings).toHaveLength(0);

      // Idle sweep after restore cleans up completely.
      await store.evict?.({ nowMs: Date.now() + 3_600_000 * 2, idleMs: 3_600_000 });
      expect(existsSync(join(newRoot, convId, CONVERSATION_LIBRARY_DIR))).toBe(false);
    } finally {
      await core.close();
    }
  });

  it("refuses restored copies whose bytes were altered (even same length), have an added User file, lack SHA-256, or lack a manifest — logging once per folder per run and bounding growth on next requests", async () => {
    const base = await makeTempDir("im-4392-backup-unverified-");
    const srcRoot = join(base, "src-convs");
    const restoredRoot = join(base, "restored-convs");
    await mkdir(srcRoot, { recursive: true });

    const seed = createConversationFilesStore({
      folderOf: (key) => join(srcRoot, key),
      conversationsRoot: () => srcRoot,
      stateFile: join(base, "seed-state.json"),
    });
    for (const id of [
      "conv-edited-same-len",
      "conv-edited-index-same-len",
      "conv-user-file",
      "conv-legacy-no-sha",
      "conv-no-manifest",
    ]) {
      await seed.sync(
        id,
        [sampleItem("Docs/File.txt", "1234567890\n")],
        `${CONVERSATION_INDEX_HEADER}\n- library/Docs/File.txt\n`,
        undefined,
        1_000,
      );
    }

    await simulateBackupRestore(srcRoot, restoredRoot);

    // 1) Same byte length edit in a mirrored file -> SHA-256 catches it.
    await writeFile(
      join(restoredRoot, "conv-edited-same-len", CONVERSATION_LIBRARY_DIR, "Docs/File.txt"),
      "ABCDEFGHIJ\n",
      "utf8",
    );
    // 2) Same byte length edit in INDEX.txt -> SHA-256 catches it.
    const origIdx = await readFile(
      join(
        restoredRoot,
        "conv-edited-index-same-len",
        CONVERSATION_LIBRARY_DIR,
        CONVERSATION_INDEX_FILE,
      ),
      "utf8",
    );
    await writeFile(
      join(
        restoredRoot,
        "conv-edited-index-same-len",
        CONVERSATION_LIBRARY_DIR,
        CONVERSATION_INDEX_FILE,
      ),
      origIdx.replace("File.txt", "Edit.txt"),
      "utf8",
    );
    // 3) Extra User file added inside library/.
    await writeFile(
      join(restoredRoot, "conv-user-file", CONVERSATION_LIBRARY_DIR, "user-note.txt"),
      "User work\n",
      "utf8",
    );
    // 4) Legacy manifest without sha256 fields after inode/ctime drift.
    const legacyManifestPath = join(restoredRoot, "conv-legacy-no-sha", MANIFEST_FILE);
    const legacyManifest = JSON.parse(await readFile(legacyManifestPath, "utf8")) as ManifestData;
    if (legacyManifest.index) delete legacyManifest.index.sha256;
    for (const entry of Object.values(legacyManifest.files)) delete entry.sha256;
    await writeFile(legacyManifestPath, JSON.stringify(legacyManifest), "utf8");
    // 5) Missing manifest completely (only library/INDEX.txt).
    await rm(join(restoredRoot, "conv-no-manifest", MANIFEST_FILE));

    const { log, warnings } = captureWarnings();
    const store = createConversationFilesStore({
      folderOf: (key) => join(restoredRoot, key),
      conversationsRoot: () => restoredRoot,
      stateFile: join(base, "fresh-state.json"),
      log,
    });

    // Five consecutive idle sweeps: none of the 5 unverified folders is removed, and each logs ONCE.
    for (let i = 1; i <= 5; i += 1) {
      expect(await store.evict?.({ nowMs: 100_000 + i * 10_000, idleMs: 1_000 })).toBe(0);
    }
    expect(
      warnings.filter((w) => w.event === "agents.conversationFiles.ambiguousOrphan"),
    ).toHaveLength(5);
    expect(
      await readFile(
        join(restoredRoot, "conv-edited-same-len", CONVERSATION_LIBRARY_DIR, "Docs/File.txt"),
        "utf8",
      ),
    ).toBe("ABCDEFGHIJ\n");
    expect(
      await readFile(
        join(restoredRoot, "conv-user-file", CONVERSATION_LIBRARY_DIR, "user-note.txt"),
        "utf8",
      ),
    ).toBe("User work\n");
    expect(existsSync(join(restoredRoot, "conv-legacy-no-sha", CONVERSATION_LIBRARY_DIR))).toBe(
      true,
    );
    expect(existsSync(join(restoredRoot, "conv-no-manifest", CONVERSATION_LIBRARY_DIR))).toBe(true);

    // Next requests on conv-no-manifest claim incarnamind-library/ ONCE and reuse it (never -2, -3).
    for (let turn = 1; turn <= 3; turn += 1) {
      const target = await store.resolveTarget?.("conv-no-manifest");
      await store.sync(
        "conv-no-manifest",
        [sampleItem("Docs/Fresh.txt", `Fresh ${turn}\n`)],
        `${CONVERSATION_INDEX_HEADER}\n`,
        target?.libraryDir,
        200_000 + turn * 1_000,
      );
    }
    const noManifestDirs = (await readdir(join(restoredRoot, "conv-no-manifest"))).sort();
    expect(noManifestDirs).toEqual([
      MANIFEST_FILE,
      CONVERSATION_LIBRARY_FALLBACK_DIR,
      CONVERSATION_LIBRARY_DIR,
    ]);
    await expect(store.clear("conv-no-manifest")).rejects.toMatchObject({
      folderPath: join(restoredRoot, "conv-no-manifest"),
    });
    expect(
      existsSync(join(restoredRoot, "conv-no-manifest", CONVERSATION_LIBRARY_FALLBACK_DIR)),
    ).toBe(false);
    expect(existsSync(join(restoredRoot, "conv-no-manifest", CONVERSATION_LIBRARY_DIR))).toBe(true);

    // Next request on conv-legacy-no-sha reuses library/, upgrades manifest with SHA-256, and later sweeps clean it.
    const legacyTarget = await store.resolveTarget?.("conv-legacy-no-sha");
    expect(legacyTarget?.libraryDir).toBe(CONVERSATION_LIBRARY_DIR);
    await store.sync(
      "conv-legacy-no-sha",
      [sampleItem("Docs/Upgraded.txt", "Fresh upgraded\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      legacyTarget?.libraryDir,
      300_000,
    );
    expect(await store.evict?.({ nowMs: 900_000, idleMs: 1_000 })).toBe(1);
    expect(existsSync(join(restoredRoot, "conv-legacy-no-sha", CONVERSATION_LIBRARY_DIR))).toBe(
      false,
    );

    // Switch OFF: zero ambiguousOrphan warnings on idle sweep.
    const offLog = captureWarnings();
    const offAdapters = createHostConversationFilesAdapters(
      undefined,
      () => restoredRoot,
      join(base, "off-state.json"),
      [],
      {},
      offLog.log,
    );
    expect(offAdapters.conversationFiles).toBeUndefined();
    await offAdapters.conversationFilesStore.evict?.({ nowMs: 999_999, idleMs: 1_000 });
    expect(offLog.warnings).toHaveLength(0);
  });

  it("TOCTOU after SHA-256 backup-restore verification still catches a same-length edit or symlink swap before unlink", async () => {
    const base = await makeTempDir("im-4392-backup-toctou-");
    const srcRoot = join(base, "src");
    const restoredRoot = join(base, "restored");
    const victim = join(base, "victim.txt");
    await mkdir(srcRoot, { recursive: true });
    await writeFile(victim, "Victim untouched\n", "utf8");

    const seed = createConversationFilesStore({
      folderOf: (key) => join(srcRoot, key),
      conversationsRoot: () => srcRoot,
      stateFile: join(base, "seed.json"),
    });
    await seed.sync(
      "conv-r",
      [sampleItem("Docs/Data.txt", "0123456789\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    await simulateBackupRestore(srcRoot, restoredRoot);
    const convDir = join(restoredRoot, "conv-r");
    const manifest = JSON.parse(
      await readFile(join(convDir, MANIFEST_FILE), "utf8"),
    ) as ManifestData;

    // Verify succeeds via SHA-256 fallback (inodes changed) and captures live stat identity.
    const verified = await verifyManifestOwnsDirWithIds(convDir, manifest);
    expect(verified).not.toBeNull();
    if (!verified) return;

    // Swap Docs/Data.txt to a symlink after verification -> removeVerifiedSubfolder aborts without touching victim.
    await rm(join(convDir, CONVERSATION_LIBRARY_DIR, "Docs/Data.txt"));
    await symlink(victim, join(convDir, CONVERSATION_LIBRARY_DIR, "Docs/Data.txt"));
    expect(await removeVerifiedSubfolder(convDir, verified)).toBe("skipped");
    expect(await readFile(victim, "utf8")).toBe("Victim untouched\n");
  });

  it("keeps unknown manifest fields (such as bindings from another feature) across parseManifest and store.sync rewrites, while still verifying ownership", async () => {
    const base = await makeTempDir("im-4392-unknown-manifest-fields-");
    const root = join(base, "conversations");
    const stateFile = join(base, "state.json");
    await mkdir(root, { recursive: true });

    const store = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
    });
    await store.sync(
      "conv-ext",
      [sampleItem("Docs/Keep.txt", "Keep content\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );

    // Inject an unknown top-level field (never used by any version), valid bindings, and unknown
    // entry fields on both a file entry and the index entry.
    const manifestPath = join(root, "conv-ext", MANIFEST_FILE);
    const existing = JSON.parse(await readFile(manifestPath, "utf8")) as ManifestData;
    const validBindings = {
      "Docs/Keep.txt": { documentId: "doc-1", name: "Keep", contentHash: "hash-keep-1" },
    };
    const withUnknown: Record<string, unknown> = {
      ...existing,
      bindings: validBindings,
      futureMeta: { "Docs/Keep.txt": { docId: "doc-1", version: 3 } },
      futureFlag: true,
      index: existing.index ? { ...existing.index, extraIndexField: "keep-index-meta" } : undefined,
      files: {
        ...existing.files,
        "Docs/Keep.txt": { ...existing.files["Docs/Keep.txt"], extraEntryField: "preserve-me" },
      },
    };
    const rawWithProto = JSON.stringify(withUnknown).replace(
      "{",
      '{"__proto__":{"polluted":true},',
    );
    await writeFile(manifestPath, rawWithProto, "utf8");

    // parseManifest keeps unknown fields and valid bindings, and ignores __proto__.
    const parsed = parseManifest(rawWithProto);
    expect(parsed).not.toBeNull();
    if (!parsed) return;
    expect(parsed.bindings).toEqual(validBindings);
    expect(parsed.futureMeta).toEqual({ "Docs/Keep.txt": { docId: "doc-1", version: 3 } });
    expect(parsed.futureFlag).toBe(true);
    expect(parsed.index?.extraIndexField).toBe("keep-index-meta");
    expect(parsed.files["Docs/Keep.txt"]?.extraEntryField).toBe("preserve-me");
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    expect(Object.hasOwn(parsed, "__proto__")).toBe(false);

    // Ownership verification still succeeds when unknown fields and bindings are present.
    expect(await verifyManifestOwnsDirWithIds(join(root, "conv-ext"), parsed)).not.toBeNull();

    // Rewriting the manifest via store.sync (adding a second file -> dirty=true) preserves unknown
    // top-level fields, valid bindings, AND unknown entry fields on unchanged files and index.
    await store.sync(
      "conv-ext",
      [
        sampleItem("Docs/Keep.txt", "Keep content\n"),
        sampleItem("Docs/Added.txt", "Added content\n"),
      ],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      2_000,
    );
    const rewritten = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
    expect(rewritten.bindings).toEqual(validBindings);
    expect(rewritten.futureMeta).toEqual({ "Docs/Keep.txt": { docId: "doc-1", version: 3 } });
    expect(rewritten.futureFlag).toBe(true);
    expect((rewritten.index as Record<string, unknown> | undefined)?.extraIndexField).toBe(
      "keep-index-meta",
    );
    const rewrittenFiles = rewritten.files as Record<string, Record<string, unknown>>;
    expect(rewrittenFiles["Docs/Keep.txt"]?.extraEntryField).toBe("preserve-me");
    expect(rewrittenFiles["Docs/Added.txt"]?.sha256).toMatch(/^[0-9a-f]{64}$/);

    // A second rewrite modifying an existing file still preserves top-level unknown fields and valid bindings.
    await store.sync(
      "conv-ext",
      [sampleItem("Docs/Keep.txt", "Updated content\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      3_000,
    );
    const rewrittenAgain = JSON.parse(await readFile(manifestPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(rewrittenAgain.bindings).toEqual(validBindings);
    expect(rewrittenAgain.futureMeta).toEqual({ "Docs/Keep.txt": { docId: "doc-1", version: 3 } });
    expect(rewrittenAgain.futureFlag).toBe(true);
  });

  it("requires CONVERSATION_INDEX_HEADER on the SHA-256 hash fallback path even when INDEX.txt matches its manifest sha256", async () => {
    const base = await makeTempDir("im-4392-index-header-hash-");
    const oldRoot = join(base, "old-convs");
    const restoredRoot = join(base, "restored-convs");
    await mkdir(oldRoot, { recursive: true });

    const seed = createConversationFilesStore({
      folderOf: (key) => join(oldRoot, key),
      conversationsRoot: () => oldRoot,
      stateFile: join(base, "old-state.json"),
    });
    await seed.sync(
      "conv-no-header",
      [sampleItem("Docs/Doc.txt", "Some content\n")],
      "User's own index without IncarnaMind header\n",
      undefined,
      1_000,
    );

    // Double-check the manifest actually has a matching sha256 for the non-header INDEX.txt.
    const oldManifest = JSON.parse(
      await readFile(join(oldRoot, "conv-no-header", MANIFEST_FILE), "utf8"),
    ) as ManifestData;
    const expectedIdxHash = createHash("sha256")
      .update("User's own index without IncarnaMind header\n", "utf8")
      .digest("hex");
    expect(oldManifest.index?.sha256).toBe(expectedIdxHash);

    // Restore to newRoot so (ino, ctimeNs, mtimeNs) drift and verification must use the SHA-256 path.
    await simulateBackupRestore(oldRoot, restoredRoot);
    await rm(oldRoot, { recursive: true, force: true });

    const convDir = join(restoredRoot, "conv-no-header");
    const restoredManifest = JSON.parse(
      await readFile(join(convDir, MANIFEST_FILE), "utf8"),
    ) as ManifestData;

    // Must fail verification because INDEX.txt lacks CONVERSATION_INDEX_HEADER on the hash path.
    expect(await verifyManifestOwnsDirWithIds(convDir, restoredManifest)).toBeNull();

    const { log, warnings } = captureWarnings();
    const store = createConversationFilesStore({
      folderOf: (key) => join(restoredRoot, key),
      conversationsRoot: () => restoredRoot,
      stateFile: join(base, "fresh-state.json"),
      log,
    });
    expect(await store.evict?.({ nowMs: 500_000, idleMs: 1_000 })).toBe(0);
    await expect(store.clearAll()).rejects.toMatchObject({ folderPath: convDir });
    expect(
      await readFile(join(convDir, CONVERSATION_LIBRARY_DIR, CONVERSATION_INDEX_FILE), "utf8"),
    ).toBe("User's own index without IncarnaMind header\n");
    // The copy is ours by its manifest and content; the index without our header is not (#4553).
    expect(existsSync(join(convDir, CONVERSATION_LIBRARY_DIR, "Docs/Doc.txt"))).toBe(false);
    expect(
      warnings.filter((w) => w.event === "agents.conversationFiles.ambiguousOrphan"),
    ).toHaveLength(1);
  });
});
