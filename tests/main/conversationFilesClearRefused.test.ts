/**
 * A clear whose state write a full disk refuses (#4392): the record of the copies is written
 * before they are deleted, so a refused write leaves them in place, and the folder goes with the
 * failure so the User is told where they stay. A failure that leaves nothing behind is only logged.
 */
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Logger } from "../../src/core/adapters";
import { UnverifiedConversationFolderError } from "../../src/core/agents/conversationFilesAdapter";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { clearOneConversationFolder } from "../../src/main/conversationFilesEvict";
import {
  type ConversationFilesState,
  createConversationFilesState,
} from "../../src/main/conversationFilesState";
import { createKeyedQueue } from "../../src/main/conversationFilesVerify";

const made: string[] = [];

afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

const full = Object.assign(new Error("no space left on device"), { code: "ENOSPC" });

async function laidOut() {
  const root = await mkdtemp(join(tmpdir(), "incarnamind-refused-"));
  made.push(root);
  const folder = join(root, "conversation");
  await mkdir(folder);
  const stateFile = join(root, "state.json");
  const store = createConversationFilesStore({
    folderOf: () => folder,
    conversationsRoot: () => root,
    stateFile,
  });
  await store.sync(
    "c1",
    [{ relPath: "Alpha/Harbour.txt", contentKey: "h", readContent: () => "harbour text" }],
    "index",
  );
  const warned: string[] = [];
  const log: Logger = {
    info: () => undefined,
    warn: (event) => warned.push(event),
    error: (event) => warned.push(event),
  };
  const state = createConversationFilesState(stateFile);
  const clear = (own: string, withState: ConversationFilesState = state) =>
    clearOneConversationFolder(
      {
        state: withState,
        knownKeys: new Set(["c1"]),
        knownFolders: new Map<string, string>(),
        folderOf: () => own,
        currentRoot: async () => root,
        enqueueFolder: createKeyedQueue(),
        log,
      },
      "c1",
    );
  return {
    root,
    folder,
    state,
    clear,
    warned,
    copy: join(folder, "library", "Alpha", "Harbour.txt"),
  };
}

describe("a clear the disk refuses to record (#4392)", () => {
  it("names the folder whose copies stay, and the next clear removes them", async () => {
    const { folder, state, clear, copy } = await laidOut();

    const refused = await clear(folder, {
      ...state,
      deleteUnlessPending: () => Promise.reject(full),
    }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(UnverifiedConversationFolderError);
    expect((refused as UnverifiedConversationFolderError).folderPath).toBe(folder);
    expect((refused as UnverifiedConversationFolderError).cause).toBe(full);
    expect(existsSync(copy)).toBe(true);

    expect(await clear(folder)).toBe("removed");
    expect(existsSync(copy)).toBe(false);
  });

  it.each([
    ["its recorded folder is already gone", false],
    ["its recorded folder is gone and its own is empty", true],
  ])("tells the User nothing when %s, and logs the refusal", async (_, ownElsewhere) => {
    const { root, folder, state, clear, warned } = await laidOut();
    await rm(folder, { recursive: true });
    const own = ownElsewhere ? join(root, "other") : folder;
    if (ownElsewhere) await mkdir(own);

    expect(await clear(own, { ...state, deleteUnlessPending: () => Promise.reject(full) })).toBe(
      "already-absent",
    );
    expect(warned).toEqual(["agents.conversationFiles.clearFailedNothingLeft"]);
  });

  it("tells the User nothing when the state can't be read but the copies were removed", async () => {
    const { folder, state, clear, warned, copy } = await laidOut();

    expect(await clear(folder, { ...state, get: () => Promise.reject(full) })).toBe("removed");
    expect(existsSync(copy)).toBe(false);
    expect(warned).toEqual(["agents.conversationFiles.clearFailedNothingLeft"]);
  });

  it("rethrows a state it can't read when its own folder is empty and the copies are elsewhere", async () => {
    const { root, state, clear, warned, copy } = await laidOut();
    const own = join(root, "other");
    await mkdir(own);

    await expect(clear(own, { ...state, get: () => Promise.reject(full) })).rejects.toBe(full);
    expect(existsSync(copy)).toBe(true);
    expect(warned).not.toContain("agents.conversationFiles.clearFailedNothingLeft");
  });

  it("names its own folder when it skipped it and the record outside can't be written", async () => {
    const { folder, state, clear, warned } = await laidOut();
    const outside = await mkdtemp(join(tmpdir(), "incarnamind-refused-outside-"));
    made.push(outside);
    const recordedEmpty = join(outside, "empty");
    await mkdir(recordedEmpty);
    // The own folder is a link out of the conversations folder, so the clear skips it.
    const target = join(outside, "target");
    await rename(folder, target);
    await symlink(target, folder, "junction");
    const recorded = await state.get("c1");
    if (!recorded) throw new Error("Expected a record");
    await state.set("c1", { ...recorded, folder: recordedEmpty });

    const refused = await clear(folder, {
      ...state,
      set: () => Promise.reject(full),
      delete: () => Promise.reject(full),
    }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(UnverifiedConversationFolderError);
    expect((refused as UnverifiedConversationFolderError).cause).toBe(full);
    expect(existsSync(join(target, "library", "Alpha", "Harbour.txt"))).toBe(true);
    expect(warned).not.toContain("agents.conversationFiles.clearFailedNothingLeft");
  });

  // Root ignores a folder's permissions, and Windows has none of these.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "keeps a pending clear when the app quits while a retry can't remove the copies (#1741)",
    async () => {
      const { root, folder, state, clear, copy } = await laidOut();
      await state.markPendingClear("c1");
      const alpha = join(folder, "library", "Alpha");
      await chmod(alpha, 0o500);
      try {
        const quitBeforeMarkingAgain = { ...state, markPendingClear: () => Promise.reject(full) };
        await expect(clear(folder, quitBeforeMarkingAgain)).rejects.toThrow();
      } finally {
        await chmod(alpha, 0o700);
      }
      expect(existsSync(copy)).toBe(true);

      const nextStart = createConversationFilesStore({
        folderOf: () => folder,
        conversationsRoot: () => root,
        stateFile: join(root, "state.json"),
      });
      expect((await nextStart.laidOut?.())?.map((each) => each.pendingClear)).toEqual([true]);
      expect(await nextStart.evict?.({ nowMs: Date.now() })).toBe(1);
      expect(existsSync(copy)).toBe(false);
      expect(await nextStart.laidOut?.()).toEqual([]);
    },
  );
});
