/**
 * A clear whose state write a full disk refuses (#4392): the record of the copies is written
 * before they are deleted, so a refused write leaves them in place, and the folder goes with the
 * failure so the User is told where they stay.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { UnverifiedConversationFolderError } from "../../src/core/agents/conversationFilesAdapter";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { clearOneConversationFolder } from "../../src/main/conversationFilesEvict";
import { createConversationFilesState } from "../../src/main/conversationFilesState";

const made: string[] = [];

afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("a clear the disk refuses to record (#4392)", () => {
  it("names the folder whose copies stay, and the next clear removes them", async () => {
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
    const copy = join(folder, "library", "Alpha", "Harbour.txt");
    const state = createConversationFilesState(stateFile);
    const deps = {
      state,
      knownKeys: new Set(["c1"]),
      knownFolders: new Map<string, string>(),
      folderOf: () => folder,
      currentRoot: async () => root,
    };
    const full = Object.assign(new Error("no space left on device"), { code: "ENOSPC" });

    const refused = await clearOneConversationFolder(
      { ...deps, state: { ...state, delete: () => Promise.reject(full) } },
      "c1",
    ).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(UnverifiedConversationFolderError);
    expect((refused as UnverifiedConversationFolderError).folderPath).toBe(folder);
    expect((refused as UnverifiedConversationFolderError).cause).toBe(full);
    expect(existsSync(copy)).toBe(true);

    expect(await clearOneConversationFolder(deps, "c1")).toBe("removed");
    expect(existsSync(copy)).toBe(false);
  });
});
