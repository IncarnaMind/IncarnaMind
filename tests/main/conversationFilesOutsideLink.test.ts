import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { CONVERSATION_INDEX_HEADER } from "../../src/core/agents/conversationFilesFormat";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { MAX_UNSAFE_RECORD_SKIPS } from "../../src/main/conversationFilesEvict";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    open: vi.fn(actual.open),
    readdir: vi.fn(actual.readdir),
    realpath: vi.fn(actual.realpath),
  };
});

let base = "";
afterEach(async () => {
  if (base) await fs.rm(base, { recursive: true, force: true });
  base = "";
});

it.skipIf(process.platform === "win32")(
  "never opens or inspects an outside target when clearing its conversation link",
  async () => {
    base = await fs.mkdtemp(join(tmpdir(), "im-clear-outside-"));
    const root = join(base, "conversations");
    const outside = join(base, "outside");
    const link = join(root, "first");
    await fs.mkdir(root, { recursive: true });
    const store = createConversationFilesStore({
      folderOf: (key) => join(root, key),
      conversationsRoot: () => root,
      stateFile: join(base, "state.json"),
    });
    await store.sync(
      "first",
      [{ relPath: "note.txt", contentKey: "one", readContent: () => "copy" }],
      `${CONVERSATION_INDEX_HEADER}\n`,
    );
    await fs.rename(link, outside);
    await fs.symlink(outside, link);
    vi.mocked(fs.lstat).mockClear();
    vi.mocked(fs.open).mockClear();
    vi.mocked(fs.readdir).mockClear();
    vi.mocked(fs.realpath).mockClear();
    for (let i = 0; i <= MAX_UNSAFE_RECORD_SKIPS; i++) {
      await expect(store.clear("first")).rejects.toMatchObject({ folderPath: link });
    }
    const calls = [
      ...vi.mocked(fs.lstat).mock.calls,
      ...vi.mocked(fs.open).mock.calls,
      ...vi.mocked(fs.readdir).mock.calls,
      ...vi.mocked(fs.realpath).mock.calls,
    ];
    const paths = calls.map(([path]) => String(path));
    expect(paths.some((path) => path === outside || path.startsWith(`${outside}${sep}`))).toBe(
      false,
    );
    expect(vi.mocked(fs.realpath).mock.calls.map(([path]) => String(path))).not.toContain(link);
  },
);
