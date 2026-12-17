import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { Logger } from "../../src/core/adapters";
import {
  UnverifiedConversationFolderError,
  unverifiedFolderPathsOf,
} from "../../src/core/agents/conversationFilesAdapter";
import {
  clearPairingAfterStop,
  createCoreConversationFilesLifecycle,
  markPairingPendingClear,
} from "../../src/core/agents/conversationFilesCleanup";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_HEADER,
  CONVERSATION_LIBRARY_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import type { Database } from "../../src/core/storage";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MAX_UNSAFE_RECORD_SKIPS } from "../../src/main/conversationFilesEvict";
import { createHostConversationFilesAdapters } from "../../src/main/conversationFilesHost";
import { MANIFEST_FILE } from "../../src/main/conversationFilesIo";
import { startCore } from "../helpers/core";

function captureWarnings() {
  const warnings: Array<{ event: string; fields?: Record<string, unknown> }> = [];
  const log: Logger = {
    info: () => undefined,
    warn: (event, fields) => {
      warnings.push({ event, fields: fields as Record<string, unknown> | undefined });
    },
    error: () => undefined,
  };
  return { log, warnings };
}

function makeGate() {
  let open = () => {};
  const shut = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, shut };
}

const sampleItem = (relPath = "Docs/Note.txt", content = "Sample content\n") => ({
  relPath,
  contentKey: `key:${relPath}:${content}`,
  readContent: () => content,
});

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

describe("conversationFiles eviction hardening (#4392)", () => {
  async function clearLinksAmongCopies(kind: "symlinks" | "junction") {
    const base = await makeTempDir("im-4392-nested-link-");
    const root = join(base, "conversations");
    const outside = join(base, "outside-folder");
    const outsideFile = join(base, "outside-file");
    const fileBytes = Buffer.from([0, 255, 17, 128, 2]);
    const nestedBytes = Buffer.from([31, 0, 9, 254]);
    await mkdir(root, { recursive: true });
    await mkdir(join(outside, "nested"), { recursive: true });
    await writeFile(outsideFile, fileBytes);
    await writeFile(join(outside, "nested", "keep.bin"), nestedBytes);
    const store = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile: join(base, "state.json"),
    });
    await store.sync("first", [sampleItem()], `${CONVERSATION_INDEX_HEADER}\n`);
    const library = join(root, "first", CONVERSATION_LIBRARY_DIR);
    const folderLink = join(library, "Docs", "outside-folder");
    const fileLink = join(library, "Docs", "outside-file");
    await symlink(outside, folderLink, kind === "junction" ? "junction" : "dir");
    if (kind === "symlinks") await symlink(outsideFile, fileLink, "file");
    await expect(store.clear("first")).resolves.toBeUndefined();
    expect(existsSync(library)).toBe(false);
    expect(existsSync(folderLink)).toBe(false);
    expect(existsSync(fileLink)).toBe(false);
    expect(await readFile(outsideFile)).toEqual(fileBytes);
    expect(await readFile(join(outside, "nested", "keep.bin"))).toEqual(nestedBytes);
  }
  // Windows symlinks need extra privileges; the next test uses a junction instead.
  test.skipIf(process.platform === "win32")(
    "clears file and folder links without changing their targets",
    () => clearLinksAmongCopies("symlinks"),
  );
  test.skipIf(process.platform !== "win32")("clears a junction without changing its target", () =>
    clearLinksAmongCopies("junction"),
  );
  test.skipIf(process.platform === "win32")(
    "does not clean an old root reached through a new parent link",
    async () => {
      const base = await realpath(await makeTempDir("im-4392-parent-link-"));
      const oldParent = join(base, "old-parent");
      const oldRoot = join(oldParent, "conversations");
      const newRoot = join(base, "new");
      const stateFile = join(base, "state.json");
      await mkdir(oldRoot, { recursive: true });
      await mkdir(newRoot, { recursive: true });
      const oldStore = createConversationFilesStore({
        folderOf: (key) => join(oldRoot, key),
        conversationsRoot: () => oldRoot,
        stateFile,
      });
      await oldStore.sync("first", [sampleItem()], `${CONVERSATION_INDEX_HEADER}\n`);
      const moved = join(base, "moved-parent");
      await rename(oldParent, moved);
      await symlink(moved, oldParent);
      const store = createConversationFilesStore({
        folderOf: (key) => join(newRoot, key),
        conversationsRoot: () => newRoot,
        stateFile,
      });
      for (let i = 0; i <= MAX_UNSAFE_RECORD_SKIPS; i++) {
        await store.clear("first").catch(() => undefined);
      }
      expect(
        await readFile(
          join(moved, "conversations", "first", CONVERSATION_LIBRARY_DIR, "Docs/Note.txt"),
          "utf8",
        ),
      ).toBe("Sample content\n");
    },
  );
  test.skipIf(process.platform === "win32")(
    "cleans an old root whose parent link was present when recorded",
    async () => {
      const base = await realpath(await makeTempDir("im-4392-existing-parent-"));
      const actual = join(base, "actual");
      const alias = join(base, "alias");
      const oldRoot = join(alias, "conversations");
      const newRoot = join(base, "new");
      const stateFile = join(base, "state.json");
      await mkdir(join(actual, "conversations"), { recursive: true });
      await mkdir(newRoot, { recursive: true });
      await symlink(actual, alias);
      const oldStore = createConversationFilesStore({
        folderOf: (key) => join(oldRoot, key),
        conversationsRoot: () => oldRoot,
        stateFile,
      });
      await oldStore.sync("first", [sampleItem()], `${CONVERSATION_INDEX_HEADER}\n`);
      const store = createConversationFilesStore({
        folderOf: (key) => join(newRoot, key),
        conversationsRoot: () => newRoot,
        stateFile,
      });
      for (let i = 0; i < MAX_UNSAFE_RECORD_SKIPS; i++) {
        await store.clear("first").catch(() => undefined);
      }
      expect(existsSync(join(actual, "conversations", "first", CONVERSATION_LIBRARY_DIR))).toBe(
        false,
      );
    },
  );
  test("refuses and logs a recorded folder containing a parent traversal", async () => {
    const base = await makeTempDir("im-4392-traversal-");
    const oldRoot = join(base, "old");
    const newRoot = join(base, "new");
    const stateFile = join(base, "state.json");
    await mkdir(oldRoot, { recursive: true });
    await mkdir(newRoot, { recursive: true });
    const oldStore = createConversationFilesStore({
      folderOf: (key) => join(oldRoot, key),
      conversationsRoot: () => oldRoot,
      stateFile,
    });
    await oldStore.sync("first", [sampleItem()], `${CONVERSATION_INDEX_HEADER}\n`);
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    state.conversations.first.folder = `${oldRoot}/../old/first`;
    await writeFile(stateFile, JSON.stringify(state));
    const { log, warnings } = captureWarnings();
    const store = createConversationFilesStore({
      folderOf: (key) => join(newRoot, key),
      conversationsRoot: () => newRoot,
      stateFile,
      log,
    });
    for (let i = 0; i <= MAX_UNSAFE_RECORD_SKIPS; i++) {
      await store.clear("first").catch(() => undefined);
    }
    expect(
      await readFile(join(oldRoot, "first", CONVERSATION_LIBRARY_DIR, "Docs/Note.txt"), "utf8"),
    ).toBe("Sample content\n");
    expect(warnings).toContainEqual(
      expect.objectContaining({
        event: "agents.conversationFiles.droppedUnsafeRecord",
        fields: { reason: "invalid-record" },
      }),
    );
  });
  test.skipIf(process.platform === "win32")(
    "clear all leaves an outside link and clears the other conversation",
    async () => {
      const base = await makeTempDir("im-4392-clear-links-");
      const root = join(base, "conversations");
      const stateFile = join(base, "state.json");
      await mkdir(root, { recursive: true });
      const store = createConversationFilesStore({
        folderOf: (key) => join(root, key),
        conversationsRoot: () => root,
        stateFile,
      });
      await store.sync("first", [sampleItem()], `${CONVERSATION_INDEX_HEADER}\n`);
      await store.sync("second", [sampleItem()], `${CONVERSATION_INDEX_HEADER}\n`);
      const link = join(root, "first");
      const outside = join(base, "outside");
      await rename(link, outside);
      await symlink(outside, link);
      const untracked = join(root, "untracked");
      await symlink(outside, untracked);
      await expect(store.clear("first")).rejects.toMatchObject({ folderPath: link });
      for (let attempt = 0; attempt <= MAX_UNSAFE_RECORD_SKIPS; attempt++) {
        let error: unknown;
        try {
          await store.clearAll();
        } catch (caught) {
          error = caught;
        }
        expect(unverifiedFolderPathsOf(error)).toContain(link);
        expect(unverifiedFolderPathsOf(error)).toContain(untracked);
        expect(existsSync(link)).toBe(true);
        expect(existsSync(join(root, "second", CONVERSATION_LIBRARY_DIR))).toBe(false);
        expect(
          await readFile(join(outside, CONVERSATION_LIBRARY_DIR, "Docs/Note.txt"), "utf8"),
        ).toBe("Sample content\n");
      }
      await rm(link);
      await rm(untracked);
      await expect(store.clear("first")).resolves.toBeUndefined();
      await expect(store.clearAll()).resolves.toBeUndefined();
      expect(await readFile(join(outside, CONVERSATION_LIBRARY_DIR, "Docs/Note.txt"), "utf8")).toBe(
        "Sample content\n",
      );
    },
  );
  test("box 1: unrecorded clean-up rejects bare manifests, non-candidate dirs, regular files, and unlisted files; removes only verified mirrored dirs and unlinks only symlinks", async () => {
    const base = await makeTempDir("im-4392-box1-");
    const root = join(base, "conversations");
    const stateFile = join(base, "state.json");
    await mkdir(root, { recursive: true });

    // (a) Bare manifest `{ version: 1, files: {} }` beside User's library/mine.txt.
    const bareDir = join(root, "conv-bare");
    await mkdir(join(bareDir, CONVERSATION_LIBRARY_DIR), { recursive: true });
    await writeFile(join(bareDir, CONVERSATION_LIBRARY_DIR, "mine.txt"), "keep bare\n", "utf8");
    await writeFile(
      join(bareDir, MANIFEST_FILE),
      JSON.stringify({ version: 1, files: {} }),
      "utf8",
    );

    // (b) Manifest naming an arbitrary folder `"my-work"`.
    const otherDir = join(root, "conv-other");
    await mkdir(join(otherDir, "my-work"), { recursive: true });
    await writeFile(join(otherDir, "my-work", "keep.txt"), "keep other\n", "utf8");
    await writeFile(
      join(otherDir, MANIFEST_FILE),
      JSON.stringify({ version: 1, libraryDir: "my-work", files: {} }),
      "utf8",
    );

    // (c) Manifest naming a regular file `"report.txt"`.
    const regFileDir = join(root, "conv-regfile");
    await mkdir(regFileDir, { recursive: true });
    await writeFile(join(regFileDir, "report.txt"), "keep regular file\n", "utf8");
    await writeFile(
      join(regFileDir, MANIFEST_FILE),
      JSON.stringify({ version: 1, libraryDir: "report.txt", files: {} }),
      "utf8",
    );

    // (d) Genuine crash leftover where User also placed an unlisted file inside library/.
    const extraFileDir = join(root, "conv-extra");
    const setupStore = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
    });
    await setupStore.sync(
      "conv-extra",
      [sampleItem("Docs/Plan.txt", "Mirrored copy\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    await writeFile(
      join(extraFileDir, CONVERSATION_LIBRARY_DIR, "user-added.txt"),
      "user file\n",
      "utf8",
    );

    // (e) Clean crash leftover (only manifest-listed files + matching INDEX.txt).
    const cleanCrashDir = join(root, "conv-clean-crash");
    await setupStore.sync(
      "conv-clean-crash",
      [sampleItem("Docs/Clean.txt", "Clean mirrored copy\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );

    // Remove records to simulate crash leftovers.
    await writeFile(stateFile, JSON.stringify({ version: 1, conversations: {} }), "utf8");

    const sweepStore = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
    });
    const removed = await sweepStore.evict?.({ nowMs: 2_000, idleMs: 60_000 });
    expect(removed).toBe(1);
    expect(existsSync(join(cleanCrashDir, CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(existsSync(join(cleanCrashDir, MANIFEST_FILE))).toBe(false);
    expect(await readFile(join(bareDir, CONVERSATION_LIBRARY_DIR, "mine.txt"), "utf8")).toBe(
      "keep bare\n",
    );
    expect(await readFile(join(otherDir, "my-work", "keep.txt"), "utf8")).toBe("keep other\n");
    expect(await readFile(join(regFileDir, "report.txt"), "utf8")).toBe("keep regular file\n");
    expect(
      await readFile(join(extraFileDir, CONVERSATION_LIBRARY_DIR, "user-added.txt"), "utf8"),
    ).toBe("user file\n");

    // (f) Recorded folder whose owned subfolder was replaced by a regular file is NEVER unlinked,
    // while a symbolic link at the owned subfolder path IS unlinked without touching its target.
    const recordedFileDir = join(root, "conv-recorded-reg");
    await sweepStore.sync(
      "conv-recorded-reg",
      [sampleItem("Docs/A.txt", "A\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    await rm(join(recordedFileDir, CONVERSATION_LIBRARY_DIR), { recursive: true, force: true });
    await writeFile(join(recordedFileDir, CONVERSATION_LIBRARY_DIR), "user regular file\n", "utf8");
    await expect(sweepStore.clear("conv-recorded-reg")).rejects.toThrow();
    expect(await readFile(join(recordedFileDir, CONVERSATION_LIBRARY_DIR), "utf8")).toBe(
      "user regular file\n",
    );

    const outsideTarget = join(base, "symlink-target");
    await mkdir(outsideTarget, { recursive: true });
    await writeFile(join(outsideTarget, "victim.txt"), "stay safe\n", "utf8");
    const recordedLinkDir = join(root, "conv-recorded-link");
    await sweepStore.sync(
      "conv-recorded-link",
      [sampleItem("Docs/B.txt", "B\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    await rm(join(recordedLinkDir, CONVERSATION_LIBRARY_DIR), { recursive: true, force: true });
    await symlink(outsideTarget, join(recordedLinkDir, CONVERSATION_LIBRARY_DIR));
    await sweepStore.clear("conv-recorded-link");
    expect(existsSync(join(recordedLinkDir, CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(await readFile(join(outsideTarget, "victim.txt"), "utf8")).toBe("stay safe\n");
  });

  test("box 2: unrecorded clean-up serializes through the conversation queue and re-reads protected set at removal time", async () => {
    // (a) Concurrent sync adopts an unrecorded folder while evict is in progress.
    const baseA = await makeTempDir("im-4392-box2a-");
    const rootA = join(baseA, "conversations");
    const stateFileA = join(baseA, "state.json");
    await mkdir(rootA, { recursive: true });

    const setupA = createConversationFilesStore({
      folderOf: (key) => join(rootA, key),
      conversationsRoot: () => rootA,
      stateFile: stateFileA,
    });
    await setupA.sync(
      "conv-adopt",
      [sampleItem("Docs/Old.txt", "Old copy\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    await writeFile(stateFileA, JSON.stringify({ version: 1, conversations: {} }), "utf8");

    const enteredAdopt = makeGate();
    const releaseAdopt = makeGate();
    let holdAdopt = true;
    const storeA = createConversationFilesStore({
      folderOf: async (key) => {
        if (key === "conv-adopt" && holdAdopt) {
          holdAdopt = false;
          enteredAdopt.open();
          await releaseAdopt.shut;
        }
        return join(rootA, key);
      },
      conversationsRoot: () => rootA,
      stateFile: stateFileA,
    });
    const evictA = storeA.evict?.({ nowMs: 2_000, idleMs: 60_000 });
    await enteredAdopt.shut;
    await storeA.sync(
      "conv-adopt",
      [sampleItem("Docs/Fresh.txt", "Fresh adopted copy\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      2_000,
    );
    releaseAdopt.open();
    expect(await evictA).toBe(0);
    expect(
      await readFile(join(rootA, "conv-adopt", CONVERSATION_LIBRARY_DIR, "Docs/Fresh.txt"), "utf8"),
    ).toBe("Fresh adopted copy\n");

    // (b) Folder becomes protected after evict starts, before removal runs: re-reading
    // `isProtected` inside the queue spares it.
    const baseB = await makeTempDir("im-4392-box2b-");
    const rootB = join(baseB, "conversations");
    const stateFileB = join(baseB, "state.json");
    await mkdir(rootB, { recursive: true });

    const setupB = createConversationFilesStore({
      folderOf: (key) => join(rootB, key),
      conversationsRoot: () => rootB,
      stateFile: stateFileB,
    });
    await setupB.sync(
      "conv-prot",
      [sampleItem("Docs/Prot.txt", "Protected copy\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    await writeFile(stateFileB, JSON.stringify({ version: 1, conversations: {} }), "utf8");

    const enteredProt = makeGate();
    const releaseProt = makeGate();
    let holdProt = true;
    let protBecameActive = false;
    const storeB = createConversationFilesStore({
      folderOf: async (key) => {
        if (key === "conv-prot" && holdProt) {
          holdProt = false;
          enteredProt.open();
          await releaseProt.shut;
        }
        return join(rootB, key);
      },
      conversationsRoot: () => rootB,
      stateFile: stateFileB,
    });
    const evictB = storeB.evict?.({
      nowMs: 2_000,
      idleMs: 60_000,
      isProtected: (key) => key === "conv-prot" && protBecameActive,
    });
    await enteredProt.shut;
    protBecameActive = true;
    releaseProt.open();
    expect(await evictB).toBe(0);
    expect(
      await readFile(join(rootB, "conv-prot", CONVERSATION_LIBRARY_DIR, "Docs/Prot.txt"), "utf8"),
    ).toBe("Protected copy\n");
  });

  test("box 3: damaged state file holds back start-up and idle unrecorded clean-up while clearAll still clears and repairs", async () => {
    const base = await makeTempDir("im-4392-box3-");
    const root = join(base, "conversations");
    const stateFile = join(base, "state.json");
    await mkdir(root, { recursive: true });

    const setupStore = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
    });
    await setupStore.sync(
      "conv-a",
      [sampleItem("Docs/A.txt", "Copy A\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    await setupStore.sync(
      "conv-b",
      [sampleItem("Docs/B.txt", "Copy B\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );

    // Damage the state file before restart.
    await writeFile(stateFile, "{truncated-state-json", "utf8");

    const { log, warnings } = captureWarnings();
    const restarted = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile,
      log,
    });
    const removed = await restarted.evict?.({ nowMs: 2_000, idleMs: 60_000 });
    expect(removed).toBe(0);
    expect(
      await readFile(join(root, "conv-a", CONVERSATION_LIBRARY_DIR, "Docs/A.txt"), "utf8"),
    ).toBe("Copy A\n");
    expect(
      await readFile(join(root, "conv-b", CONVERSATION_LIBRARY_DIR, "Docs/B.txt"), "utf8"),
    ).toBe("Copy B\n");
    expect(
      warnings.filter((w) => w.event === "agents.conversationFiles.corruptState"),
    ).toHaveLength(1);

    // Explicit clearAll still clears both verified folders and repairs the state file.
    await restarted.clearAll();
    expect(existsSync(join(root, "conv-a", CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(existsSync(join(root, "conv-b", CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toEqual({
      version: 1,
      conversations: {},
    });
  });

  test("box 4: pendingClear saved during an in-flight sync is not overwritten when that sync settles, while a later sync clears it", async () => {
    const base = await makeTempDir("im-4392-box4-");
    const root = join(base, "conversations");
    const stateFile = join(base, "state.json");
    await mkdir(root, { recursive: true });

    // (a) Hold a second sync in `folderOf`, persist pendingClear while it is in flight, then release it.
    // Without bump in markPendingClear, the in-flight sync finishes and overwrites pendingClear: true.
    const enteredFolder = makeGate();
    const releaseFolder = makeGate();
    let holdSecondSync = false;

    const store = createConversationFilesStore({
      folderOf: async (key) => {
        if (key === "conv-flight" && holdSecondSync) {
          holdSecondSync = false;
          enteredFolder.open();
          await releaseFolder.shut;
        }
        return join(root, key);
      },
      conversationsRoot: () => root,
      stateFile,
    });
    await store.sync(
      "conv-flight",
      [sampleItem("Docs/V1.txt", "Version 1\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );

    holdSecondSync = true;
    const inFlightSync = store.sync(
      "conv-flight",
      [sampleItem("Docs/V2.txt", "Version 2\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      2_000,
    );
    await enteredFolder.shut;
    await store.markPendingClear?.("conv-flight");
    releaseFolder.open();
    await inFlightSync;

    const savedA = JSON.parse(await readFile(stateFile, "utf8")) as {
      conversations: Record<string, { pendingClear?: true }>;
    };
    expect(savedA.conversations["conv-flight"]?.pendingClear).toBe(true);
    expect(existsSync(join(root, "conv-flight", CONVERSATION_LIBRARY_DIR, "Docs/V2.txt"))).toBe(
      false,
    );

    // (b) markPendingClear triggered mid-sync during readContent (after prepareSyncLibraryDir):
    // in-flight sync aborts and either cleans up or keeps pendingClear: true (never leaves a live
    // record without pendingClear).
    await store.sync(
      "conv-mid",
      [sampleItem("Docs/M1.txt", "Mid 1\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    let markPromise: Promise<void> | undefined;
    const midSync = store.sync(
      "conv-mid",
      [
        {
          relPath: "Docs/M2.txt",
          contentKey: "key:m2",
          readContent: () => {
            markPromise = store.markPendingClear?.("conv-mid");
            return "Mid 2\n";
          },
        },
      ],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      2_000,
    );
    await midSync;
    await markPromise;

    const savedB = JSON.parse(await readFile(stateFile, "utf8")) as {
      conversations: Record<string, { pendingClear?: true }>;
    };
    const recB = savedB.conversations["conv-mid"];
    if (recB) {
      expect(recB.pendingClear).toBe(true);
    } else {
      expect(existsSync(join(root, "conv-mid", CONVERSATION_LIBRARY_DIR))).toBe(false);
    }

    // (c) A brand-new sync after re-consent succeeds cleanly and writes a live record without pendingClear.
    await store.sync(
      "conv-flight",
      [sampleItem("Docs/V3.txt", "Version 3\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      3_000,
    );
    const afterReconsent = JSON.parse(await readFile(stateFile, "utf8")) as {
      conversations: Record<string, { pendingClear?: true }>;
    };
    expect(afterReconsent.conversations["conv-flight"]).toBeDefined();
    expect(afterReconsent.conversations["conv-flight"]?.pendingClear).toBeUndefined();
    expect(
      await readFile(join(root, "conv-flight", CONVERSATION_LIBRARY_DIR, "Docs/V3.txt"), "utf8"),
    ).toBe("Version 3\n");
  });

  test("box 5: permanently unsafe records stop failing forever after MAX_UNSAFE_RECORD_SKIPS (outside-root and symlink)", async () => {
    const base = await makeTempDir("im-4392-box5-");
    const oldRoot = join(base, "old-conversations");
    const newRoot = join(base, "new-conversations");
    const outsideTarget = join(base, "outside-target");
    const stateFile = join(base, "state.json");
    await mkdir(oldRoot, { recursive: true });
    await mkdir(newRoot, { recursive: true });
    await mkdir(outsideTarget, { recursive: true });

    // (a) conversationsRoot moved while old folder still sits at oldRoot: after
    // MAX_UNSAFE_RECORD_SKIPS consecutive failures, verifies and removes the old copy before
    // dropping the record so sweeps and clears stop failing forever without leaving stale copies.
    const oldStore = createConversationFilesStore({
      folderOf: (key) => join(oldRoot, key),
      conversationsRoot: () => oldRoot,
      stateFile,
    });
    await oldStore.sync(
      "conv-moved-root",
      [sampleItem("Docs/OldRoot.txt", "Old root file\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );

    const movedLog = captureWarnings();
    const newStore = createConversationFilesStore({
      folderOf: (key) => join(newRoot, key),
      conversationsRoot: () => newRoot,
      stateFile,
      log: movedLog.log,
    });
    for (let i = 1; i <= MAX_UNSAFE_RECORD_SKIPS; i += 1) {
      await newStore.evict?.({ nowMs: 100_000 + i * 1_000, idleMs: 1_000 });
    }
    expect(existsSync(join(oldRoot, "conv-moved-root", CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(existsSync(join(oldRoot, "conv-moved-root", MANIFEST_FILE))).toBe(false);
    const afterMovedDrop = JSON.parse(await readFile(stateFile, "utf8")) as {
      conversations: Record<string, unknown>;
    };
    expect(afterMovedDrop.conversations["conv-moved-root"]).toBeUndefined();

    const warnsAfterMovedDrop = movedLog.warnings.length;
    await newStore.evict?.({ nowMs: 200_000, idleMs: 1_000 });
    await expect(newStore.clear("conv-moved-root")).resolves.toBeUndefined();
    expect(movedLog.warnings.length).toBe(warnsAfterMovedDrop);

    // (b) Folder moved outside root and replaced by a symbolic link: NOTHING outside our root is
    // ever removed from (even when intact). Keeps record, keeps failing, reports the link.
    await newStore.sync(
      "conv-symlink-outside",
      [sampleItem("Docs/LinkOut.txt", "Outside link content\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    const outsideLinkDir = join(newRoot, "conv-symlink-outside");
    const movedOutsideTarget = join(outsideTarget, "conv-symlink-outside");
    await rename(outsideLinkDir, movedOutsideTarget);
    await writeFile(join(movedOutsideTarget, "user-sibling.txt"), "Keep user file\n", "utf8");
    await symlink(movedOutsideTarget, outsideLinkDir);

    for (let i = 1; i <= MAX_UNSAFE_RECORD_SKIPS + 1; i += 1) {
      let caught: unknown;
      try {
        await newStore.clear("conv-symlink-outside");
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(UnverifiedConversationFolderError);
      expect((caught as UnverifiedConversationFolderError).folderPath).toBe(outsideLinkDir);
    }
    expect(
      await readFile(
        join(movedOutsideTarget, CONVERSATION_LIBRARY_DIR, "Docs/LinkOut.txt"),
        "utf8",
      ),
    ).toBe("Outside link content\n");
    expect(existsSync(join(movedOutsideTarget, MANIFEST_FILE))).toBe(true);
    expect(await readFile(join(movedOutsideTarget, "user-sibling.txt"), "utf8")).toBe(
      "Keep user file\n",
    );
    const stateAfterOutside = JSON.parse(await readFile(stateFile, "utf8")) as {
      conversations: Record<string, unknown>;
    };
    expect(stateAfterOutside.conversations["conv-symlink-outside"]).toBeDefined();

    // (c) Folder moved INSIDE root and replaced by a symbolic link: fails up to
    // MAX_UNSAFE_RECORD_SKIPS - 1, and on the MAX_UNSAFE_RECORD_SKIPS-th attempt verifies the moved
    // copy by manifest, removes ONLY our verified copy and manifest, keeps sibling User files
    // untouched, and drops the record.
    await newStore.sync(
      "conv-symlink-inside",
      [sampleItem("Docs/Link.txt", "Symlink content\n")],
      `${CONVERSATION_INDEX_HEADER}\n`,
      undefined,
      1_000,
    );
    const linkDir = join(newRoot, "conv-symlink-inside");
    const movedInsideTarget = join(newRoot, "moved-inside-target");
    await rename(linkDir, movedInsideTarget);
    await writeFile(join(movedInsideTarget, "user-sibling.txt"), "Keep user file\n", "utf8");
    await symlink(movedInsideTarget, linkDir);

    for (let i = 1; i < MAX_UNSAFE_RECORD_SKIPS; i += 1) {
      await expect(newStore.clear("conv-symlink-inside")).rejects.toThrow();
      expect(existsSync(join(movedInsideTarget, CONVERSATION_LIBRARY_DIR, "Docs/Link.txt"))).toBe(
        true,
      );
    }
    await expect(newStore.clear("conv-symlink-inside")).resolves.toBeUndefined();
    const afterDrop = JSON.parse(await readFile(stateFile, "utf8")) as {
      conversations: Record<string, unknown>;
    };
    expect(afterDrop.conversations["conv-symlink-inside"]).toBeUndefined();
    expect(existsSync(join(movedInsideTarget, CONVERSATION_LIBRARY_DIR))).toBe(false);
    expect(existsSync(join(movedInsideTarget, MANIFEST_FILE))).toBe(false);
    expect(await readFile(join(movedInsideTarget, "user-sibling.txt"), "utf8")).toBe(
      "Keep user file\n",
    );

    const warnsAfterDrop = movedLog.warnings.length;
    await newStore.evict?.({ nowMs: 300_000, idleMs: 1_000 });
    expect(movedLog.warnings.length).toBe(warnsAfterDrop);
    await expect(newStore.clear("conv-symlink-inside")).resolves.toBeUndefined();
  });

  test("box 6: switch off does not log ambiguousOrphan for a conversation folder holding the User's own library/INDEX.txt and no manifest", async () => {
    const base = await makeTempDir("im-4392-box6-");
    const root = join(base, "conversations");
    const stateFile = join(base, "state.json");
    const dataDir = await makeTempDir("im-4392-box6-data-");
    const userConv = join(root, "conv-user-index");
    await mkdir(join(userConv, CONVERSATION_LIBRARY_DIR), { recursive: true });
    await writeFile(
      join(userConv, CONVERSATION_LIBRARY_DIR, CONVERSATION_INDEX_FILE),
      "User's own index\n",
      "utf8",
    );

    // Switch OFF: startup sweep via Core produces 0 ambiguousOrphan warnings and keeps the file.
    const offLog = captureWarnings();
    const offAdapters = createHostConversationFilesAdapters(
      undefined,
      () => root,
      stateFile,
      [],
      {},
      offLog.log,
    );
    expect(offAdapters.conversationFiles).toBeUndefined();
    const coreOff = await startCore(dataDir, {
      ...offAdapters,
      log: offLog.log,
    });
    try {
      // Wait for startCore's own startup sweep and run an un-overridden evict sweep.
      await new Promise((resolve) => setTimeout(resolve, 100));
      await offAdapters.conversationFilesStore.evict?.({
        nowMs: 2_000,
        idleMs: 60_000,
      });
    } finally {
      await coreOff.close();
    }
    expect(
      offLog.warnings.filter((w) => w.event === "agents.conversationFiles.ambiguousOrphan"),
    ).toHaveLength(0);
    expect(
      await readFile(join(userConv, CONVERSATION_LIBRARY_DIR, CONVERSATION_INDEX_FILE), "utf8"),
    ).toBe("User's own index\n");

    // Switch ON: ambiguousOrphan IS still logged once per folder.
    const onLog = captureWarnings();
    const onAdapters = createHostConversationFilesAdapters(
      undefined,
      () => root,
      stateFile,
      ["--conversation-files"],
      {},
      onLog.log,
    );
    expect(onAdapters.conversationFiles).toBe(true);
    await onAdapters.conversationFilesStore.evict?.({ nowMs: 2_000, idleMs: 60_000 });
    expect(
      onLog.warnings.filter((w) => w.event === "agents.conversationFiles.ambiguousOrphan"),
    ).toHaveLength(1);
  });

  test("box 7: a lookup error in markPairingPendingClear logs and still runs the notice, the clear, and revoking cleanup", async () => {
    // (a) clearPairingAfterStop: db.all throws during markPairingPendingClear, succeeds on clear.
    const stopLog = captureWarnings();
    let stopLookups = 0;
    const stopDb = {
      all: () => {
        stopLookups += 1;
        if (stopLookups === 1) throw new Error("db lookup failed");
        return [{ id: "conv-stop-1" }];
      },
    } as unknown as Database;
    const clearedBatches: string[][] = [];
    const stopFiles = {
      clear: async () => undefined,
      clearMany: async (ids: readonly string[]) => {
        clearedBatches.push([...ids]);
      },
      clearAll: async () => undefined,
      markPendingClear: async () => undefined,
    };
    await expect(
      clearPairingAfterStop(stopDb, stopFiles, "pair-stop", false, stopLog.log),
    ).resolves.toBeUndefined();
    expect(
      stopLog.warnings.filter((w) => w.event === "agents.conversationFiles.markPendingClearFailed"),
    ).toHaveLength(1);
    expect(clearedBatches).toEqual([["conv-stop-1"]]);

    // (b) withRevokePairing: both a throwing db.all in markPairingPendingClear and a directly
    // rejecting markPairingConversationFilesPendingClear must log, run the data-flow notice,
    // clear the pairing's files, and release the revoking guard.
    for (const mode of ["db-lookup", "direct-reject"] as const) {
      const revokeLog = captureWarnings();
      let dataFlowsRan = 0;
      const clearedPairings: string[] = [];
      const stopCalls: Array<{ pairingId: string; skipFilesClear?: boolean }> = [];
      const throwingDb = {
        all: () => {
          throw new Error("db lookup failed");
        },
      } as unknown as Database;
      const controller = new AbortController();
      const lifecycle = createCoreConversationFilesLifecycle(
        true,
        {
          clearConversationFiles: async () => undefined,
          markPairingConversationFilesPendingClear: (pairingId) =>
            mode === "db-lookup"
              ? markPairingPendingClear(throwingDb, stopFiles, pairingId, false, revokeLog.log)
              : Promise.reject(new Error("mark rejected")),
          clearPairingConversationFiles: async (pairingId) => {
            clearedPairings.push(pairingId);
          },
          clearMindConversationFiles: async () => undefined,
          clearMindsConversationFiles: async () => undefined,
          pairingsWithConversations: () => ["pair-revoke"],
          stopPairing: async (pairingId, opts) => {
            stopCalls.push({ pairingId, skipFilesClear: opts?.skipFilesClear });
          },
          activeConversationIds: () => new Set(),
        },
        { recordFilesClearFailed: () => undefined },
        controller.signal,
        revokeLog.log,
      );

      await expect(
        lifecycle.withRevokePairing("hosted-agents", "agent:pair-revoke", async () => {
          dataFlowsRan += 1;
        }),
      ).resolves.toBeUndefined();
      // Let clearPairingFilesWithRetry's background promise settle.
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(
        revokeLog.warnings.filter(
          (w) => w.event === "agents.conversationFiles.markPendingClearFailed",
        ),
      ).toHaveLength(1);
      expect(dataFlowsRan).toBe(1);
      expect(clearedPairings).toEqual(["pair-revoke"]);

      lifecycle.onDataFlowsChanged();
      expect(stopCalls).toEqual([{ pairingId: "pair-revoke", skipFilesClear: false }]);
      controller.abort();
    }
  });
});
