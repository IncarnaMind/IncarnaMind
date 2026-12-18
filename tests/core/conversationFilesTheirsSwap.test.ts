/**
 * A folder of a restored library swapped for a link while a Clear checks a copy in it: the copy is
 * removed only where it was checked, so nothing behind the link goes (#4553).
 */
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_HEADER,
  CONVERSATION_LIBRARY_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import { createConversationFilesStore } from "../../src/main/conversationFiles";

const swap = vi.hoisted(() => ({ before: null as ((path: string) => Promise<void>) | null }));

vi.mock("../../src/main/conversationFilesVerifiedRemove", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/main/conversationFilesVerifiedRemove")>();
  return {
    ...actual,
    verifyFileForOwnership: async (
      ...args: Parameters<typeof actual.verifyFileForOwnership>
    ): ReturnType<typeof actual.verifyFileForOwnership> => {
      await swap.before?.(args[0]);
      return actual.verifyFileForOwnership(...args);
    },
  };
});

const KEY = "conv-swap";
const REPORT = "Report body\n";
const tempDirs: string[] = [];

afterEach(async () => {
  swap.before = null;
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("a Clear of a restored library while a folder in it becomes a link (#4553)", () => {
  for (const swapped of ["the library", "a folder of copies"] as const) {
    it(`keeps the file behind ${swapped}`, async () => {
      const base = await mkdtemp(join(tmpdir(), "im-swap-"));
      tempDirs.push(base);
      const root = join(base, "conversations");
      const stateFile = join(base, "state.json");
      const open = () =>
        createConversationFilesStore({
          folderOf: (key) => join(root, key),
          conversationsRoot: () => root,
          stateFile,
        });
      const folder = join(root, KEY);
      await open().sync(
        KEY,
        [{ relPath: "Docs/Report.txt", contentKey: "report", readContent: () => REPORT }],
        `${CONVERSATION_INDEX_HEADER}\n- Docs/Report.txt\n`,
      );
      await rm(stateFile);
      const library = join(folder, CONVERSATION_LIBRARY_DIR);
      await writeFile(join(library, "my-notes.txt"), "The person's own notes\n", "utf8");

      const [from, checked] =
        swapped === "the library"
          ? [library, CONVERSATION_INDEX_FILE]
          : [join(library, "Docs"), "Report.txt"];
      const moved = join(base, "moved");
      const behind = join(moved, checked);
      swap.before = async (path) => {
        if (!path.endsWith(checked) || existsSync(moved)) return;
        await rename(from, moved);
        await symlink(moved, from);
      };

      await expect(open().clear(KEY)).rejects.toMatchObject({ folderPath: folder });
      expect(existsSync(behind)).toBe(true);
      if (swapped === "a folder of copies") {
        expect(await readFile(behind, "utf8")).toBe(REPORT);
        expect(existsSync(join(library, CONVERSATION_INDEX_FILE))).toBe(false);
      }
    });
  }
});
