/**
 * A folder of a restored library swapped for a link while a Clear checks a copy in it: the copy is
 * removed only where it was checked, so nothing behind the link goes (#4553).
 */
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_INDEX_HEADER,
  CONVERSATION_LIBRARY_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import { createConversationFilesStore } from "../../src/main/conversationFiles";

type Swap = ((path: string) => Promise<void>) | null;
const swap = vi.hoisted(() => ({
  before: null as Swap,
  afterUnlink: null as Swap,
  failPart: "",
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    readdir: async (...args: Parameters<typeof fs.readdir>) => {
      const entries = await fs.readdir(...args);
      if (swap.failPart && String(args[0]) === dirname(swap.failPart)) {
        entries.sort(
          (a, b) =>
            Number(String(b.name) === "Report.txt") - Number(String(a.name) === "Report.txt"),
        );
      }
      return entries;
    },
    unlink: async (path: Parameters<typeof fs.unlink>[0]) => {
      if (swap.failPart === String(path)) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      await fs.unlink(path);
      await swap.afterUnlink?.(String(path));
    },
  };
});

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
  swap.afterUnlink = null;
  swap.failPart = "";
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function restored() {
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
  return { base, folder, library, open };
}

describe("a Clear of a restored library (#4553)", () => {
  for (const swapped of [
    "the library, its index checked",
    "the library, a copy checked",
    "a folder of copies",
  ] as const) {
    it(`keeps the file behind ${swapped}`, async () => {
      const { base, folder, library, open } = await restored();
      const [from, checked, inMoved] =
        swapped === "the library, its index checked"
          ? [library, CONVERSATION_INDEX_FILE, CONVERSATION_INDEX_FILE]
          : swapped === "the library, a copy checked"
            ? [library, "Report.txt", "Docs/Report.txt"]
            : [join(library, "Docs"), "Report.txt", "Report.txt"];
      const moved = join(base, "moved");
      const behind = join(moved, inMoved);
      swap.before = async (path) => {
        if (!path.endsWith(checked) || existsSync(moved)) return;
        await rename(from, moved);
        await symlink(moved, from);
      };

      await expect(open().clear(KEY)).rejects.toMatchObject({ folderPath: folder });
      expect(existsSync(behind)).toBe(true);
      if (swapped !== "the library, its index checked") {
        expect(await readFile(behind, "utf8")).toBe(REPORT);
      }
      if (swapped === "a folder of copies") {
        expect(existsSync(join(library, CONVERSATION_INDEX_FILE))).toBe(false);
      }
    });
  }

  it("keeps a copy moved behind a link inside the same conversation", async () => {
    const { folder, library, open } = await restored();
    const moved = join(folder, "moved");
    swap.before = async (path) => {
      if (!path.endsWith("Report.txt")) return;
      await rename(library, moved);
      await symlink(moved, library);
    };
    await expect(open().clear(KEY)).rejects.toMatchObject({ folderPath: folder });
    expect(await readFile(join(moved, "Docs/Report.txt"), "utf8")).toBe(REPORT);
    expect(existsSync(join(moved, CONVERSATION_INDEX_FILE))).toBe(true);
  });

  it("keeps a newly empty folder when the library became a link after unlink", async () => {
    const { base, folder, library, open } = await restored();
    const moved = join(base, "moved");
    swap.afterUnlink = async (path) => {
      if (!path.endsWith("Report.txt")) return;
      await rename(library, moved);
      await symlink(moved, library);
    };
    await expect(open().clear(KEY)).rejects.toMatchObject({ folderPath: folder });
    expect(existsSync(join(moved, "Docs"))).toBe(true);
  });

  it("retries an interrupted write even when the directory lists its target first", async () => {
    const { folder, library, open } = await restored();
    const temp = join(library, "Docs", ".Report.txt.1.2.incarnamind-part");
    await writeFile(temp, "Partial report");
    swap.failPart = temp;
    await expect(open().clear(KEY)).rejects.toMatchObject({ folderPath: folder });
    expect(existsSync(temp)).toBe(true);
    swap.failPart = "";
    await open().clear(KEY);
    expect(existsSync(temp)).toBe(false);
    expect(existsSync(join(library, "Docs/Report.txt"))).toBe(false);
    expect(await readFile(join(library, "my-notes.txt"), "utf8")).toBe("The person's own notes\n");
  });
});
