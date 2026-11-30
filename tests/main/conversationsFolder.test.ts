/**
 * Where a Note's conversations on the User's own AI keep their folders (#3959): beside the data
 * folder, for any data folder, and how those kept inside it before move out, a move cut short at
 * any point included.
 */
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core/core";
import {
  conversationsBeside,
  FORMER_CONVERSATIONS,
  moveInto,
  ownAiFolders,
} from "../../src/main/conversationsFolder";
import { LOG_FILE } from "../../src/main/log";
import { SECRETS_FILE } from "../../src/main/secretsFile";

/**
 * How the file system fails a move: `rename` lists the codes each next rename fails with ("" for
 * none); `disk` is a folder on a disk of its own, so a rename out of it fails as across disks.
 */
const failing = vi.hoisted(() => ({
  rename: [] as string[],
  disk: null as string | null,
  cp: null as string | null,
}));
vi.mock("node:fs/promises", async (actual) => {
  const real = await actual<typeof import("node:fs/promises")>();
  const fail = (code: string) => Object.assign(new Error(code), { code });
  const on = (folder: string, at: string) => at === folder || at.startsWith(`${folder}${path.sep}`);
  return {
    ...real,
    rename: async (from: string, to: string) => {
      const code = failing.rename.shift();
      if (code) throw fail(code);
      const { disk } = failing;
      if (disk && on(disk, from) !== on(disk, to)) throw fail("EXDEV");
      return real.rename(from, to);
    },
    cp: async (...args: Parameters<typeof real.cp>) => {
      if (failing.cp) throw fail(failing.cp);
      return real.cp(...args);
    },
  };
});

/** How Claude Code 2.1.330 names the folder it files a working folder's conversations in (ADR-0034). */
const projectOf = (folder: string) => folder.replace(/[^a-zA-Z0-9]/g, "-");

const KEY = "3f0b9a2e-6c1d-4e8f-9a7b-2c5d8e1f0a3b";

describe("the folder beside the data folder", () => {
  // protects=conversations go in a folder beside the data folder, named after it, for the default data folder and one the User chose, on macOS, Linux and Windows, a network share included; a data folder at the top of a disk has none; fails_when=they go inside the data folder, two data folders share one, or a disk's top gives a folder inside it
  it.each([
    ["/Users/sam/Library/Application Support/IncarnaMind", path.posix],
    ["/home/sam/.config/IncarnaMind", path.posix],
    ["/Volumes/Archive/IncarnaMind-test", path.posix],
    ["C:\\Users\\sam\\AppData\\Roaming\\IncarnaMind", path.win32],
    ["D:\\Notes\\IncarnaMind", path.win32],
    ["\\\\harbour\\share\\IncarnaMind", path.win32],
  ] as const)("keeps the conversations of %s beside it", (dataDir, kind) => {
    const beside = conversationsBeside(dataDir, kind) ?? "";
    expect(kind.dirname(beside)).toBe(kind.dirname(dataDir));
    expect(kind.basename(beside)).toBe(`${kind.basename(dataDir)} Own AI conversations`);
    expect(kind.relative(dataDir, beside).startsWith("..")).toBe(true);
    const folder = kind.join(beside, KEY);
    for (let above = folder; kind.dirname(above) !== above; above = kind.dirname(above)) {
      expect(above).not.toBe(dataDir);
    }
    // A conversation begun inside the data folder is filed by Claude Code where it is filed now.
    expect(projectOf(folder)).toBe(projectOf(kind.join(dataDir, FORMER_CONVERSATIONS, KEY)));
  });

  it.each([
    ["/", path.posix],
    ["D:\\", path.win32],
    ["\\\\harbour\\share\\", path.win32],
  ] as const)("has none beside %s, the top of a disk", (dataDir, kind) => {
    expect(conversationsBeside(dataDir, kind)).toBeNull();
  });

  it("gives two data folders a folder each", () => {
    const one = conversationsBeside("/Users/sam/IncarnaMind", path.posix);
    const two = conversationsBeside("/Users/sam/IncarnaMind-test", path.posix);
    const elsewhere = conversationsBeside("/Volumes/Archive/IncarnaMind", path.posix);
    expect(new Set([one, two, elsewhere]).size).toBe(3);
    expect((two ?? "").startsWith(`${one}${path.posix.sep}`)).toBe(false);
  });

  // protects=a data folder reached through a link keeps its conversations beside its real place, and what it kept before is found where it was; fails_when=they go beside the link, on another disk than the data folder
  it("follows a link to the data folder", async () => {
    const top = await realpath(await mkdtemp(join(tmpdir(), "conversations-link-")));
    try {
      await mkdir(join(top, "disk", "IncarnaMind"), { recursive: true });
      await symlink(join(top, "disk", "IncarnaMind"), join(top, "Linked"), "dir");
      expect(ownAiFolders(join(top, "Linked"))).toEqual({
        conversations: join(top, "disk", "IncarnaMind Own AI conversations"),
        formerConversations: join(top, "Linked", FORMER_CONVERSATIONS),
      });
    } finally {
      await rm(top, { recursive: true, force: true });
    }
  });
});

describe("moving the conversations kept in the data folder", () => {
  let top: string;
  let dataDir: string;
  let former: string;
  let beside: string;
  beforeEach(async () => {
    failing.rename = [];
    failing.disk = null;
    failing.cp = null;
    top = await realpath(await mkdtemp(join(tmpdir(), "conversations-move-")));
    dataDir = join(top, "IncarnaMind");
    former = join(dataDir, FORMER_CONVERSATIONS);
    beside = conversationsBeside(dataDir) ?? "";
    await mkdir(join(former, KEY, "drafts"), { recursive: true, mode: 0o700 });
    await writeFile(join(dataDir, DATABASE_FILE), "the Library");
    await writeFile(join(dataDir, SECRETS_FILE), "{}");
    await mkdir(join(dataDir, "logs"));
    await writeFile(join(dataDir, "logs", LOG_FILE), "started\n");
    await writeFile(join(former, KEY, "crossings.md"), "07:40 late on 4 days\n");
    await writeFile(join(former, KEY, "drafts", "fares.md"), "Fares rise in May.\n");
    await mkdir(join(former, ".codex-threads"));
    await writeFile(join(former, ".codex-threads", `${KEY}.json`), '["thread-1"]');
    await mkdir(join(former, ".running"));
    await writeFile(join(former, ".running", "run-1.json"), "[]");
  });
  afterEach(() => rm(top, { recursive: true, force: true }));

  /** Every file under `folder`, with what it holds. */
  async function filesIn(folder: string): Promise<Record<string, string>> {
    const found: Record<string, string> = {};
    if (!existsSync(folder)) return found;
    for (const name of await readdir(folder, { recursive: true })) {
      const at = join(folder, name);
      if ((await stat(at)).isFile()) found[name] = await readFile(at, "utf8");
    }
    return found;
  }
  const ALL = {
    [join(KEY, "crossings.md")]: "07:40 late on 4 days\n",
    [join(KEY, "drafts", "fares.md")]: "Fares rise in May.\n",
    [join(".codex-threads", `${KEY}.json`)]: '["thread-1"]',
    [join(".running", "run-1.json")]: "[]",
  };
  /** What each place holds, the two together being every file there was, each once. */
  async function bothPlaces() {
    const [left, moved] = await Promise.all([filesIn(former), filesIn(beside)]);
    expect({ ...left, ...moved }).toEqual(ALL);
    for (const name of Object.keys(left)) expect(moved).not.toHaveProperty(name);
    return { left, moved };
  }

  // protects=every file and record of every conversation moves beside the data folder and the emptied folder goes, the database, secrets file and log staying where they are; fails_when=a file is lost or left, or something of the data folder's own moves
  it("moves every conversation out, and nothing of the data folder's own", async () => {
    await expect(moveInto(former, beside)).resolves.toBe(true);
    expect(existsSync(former)).toBe(false);
    expect(await filesIn(beside)).toEqual(ALL);
    for (const name of [DATABASE_FILE, SECRETS_FILE, join("logs", LOG_FILE)]) {
      expect(existsSync(join(dataDir, name))).toBe(true);
    }
  });

  // protects=a move stopped part way (a file in use on Windows, a crash between two entries) leaves each file in one place or the other, never both and never neither, and the next start finishes it; fails_when=a file is lost, doubled, or the move never completes
  it("finishes a move cut short at the next try", async () => {
    failing.rename = ["", "EBUSY"];
    await expect(moveInto(former, beside)).resolves.toBe(false);
    const { left } = await bothPlaces();
    expect(Object.keys(left).length).toBeGreaterThan(0);
    await expect(moveInto(former, beside)).resolves.toBe(true);
    expect(existsSync(former)).toBe(false);
    expect(await filesIn(beside)).toEqual(ALL);
  });

  // protects=across disks a folder is copied aside, checked, put in place and only then removed from the data folder; fails_when=the original goes before the copy is whole, or the copy is left half made
  it("copies across disks, and removes the original only once the copy is in place", async () => {
    failing.disk = dataDir;
    await expect(moveInto(former, beside)).resolves.toBe(true);
    expect(existsSync(former)).toBe(false);
    expect(await filesIn(beside)).toEqual(ALL);
    expect((await readdir(beside)).filter((name) => name.startsWith(".moving-"))).toEqual([]);
    if (process.platform !== "win32") {
      expect((await stat(join(beside, KEY))).mode & 0o777).toBe(0o700);
    }
  });

  // protects=a disk that fills during a copy leaves the conversation whole in the data folder and nothing half made beside it, and the move goes on once there is room; fails_when=the original is removed, or a partial copy is taken for the conversation
  it("keeps the conversation where it was when the disk fills", async () => {
    failing.disk = dataDir;
    failing.cp = "ENOSPC";
    await mkdir(join(beside, `.moving-${KEY}`), { recursive: true });
    await writeFile(join(beside, `.moving-${KEY}`, "crossings.md"), "07:40 la");
    await expect(moveInto(former, beside)).resolves.toBe(false);
    expect(await filesIn(former)).toEqual(ALL);
    expect(await filesIn(beside)).toEqual({});
    failing.cp = null;
    await expect(moveInto(former, beside)).resolves.toBe(true);
    expect(await filesIn(beside)).toEqual(ALL);
  });

  // protects=a copy put in place whose original a crash kept is the same file, so the next start removes the original rather than keeping two; a half-made copy left aside is made again; fails_when=the next start keeps both, or takes the half-made copy
  it("tells a copy put in place from a file of its own after a crash", async () => {
    await mkdir(join(beside, KEY, "drafts"), { recursive: true });
    await writeFile(join(beside, KEY, "crossings.md"), "07:40 late on 4 days\n");
    await writeFile(join(beside, KEY, "drafts", "fares.md"), "Fares rise in May.\n");
    await writeFile(join(beside, KEY, "tides.md"), "beside");
    await writeFile(join(former, KEY, "tides.md"), "inside");
    await expect(moveInto(former, beside)).resolves.toBe(true);
    expect(existsSync(former)).toBe(false);
    expect(await filesIn(join(beside, KEY))).toEqual({
      "crossings.md": "07:40 late on 4 days\n",
      [join("drafts", "fares.md")]: "Fares rise in May.\n",
      "tides.md": "beside",
      "tides (moved).md": "inside",
    });
  });

  // protects=nothing is moved into a folder that isn't the User's alone; fails_when=the conversations' folder beside the data folder can be read by others
  it.skipIf(process.platform === "win32")(
    "makes the folder beside for the User alone",
    async () => {
      await moveInto(former, beside);
      expect((await stat(beside)).mode & 0o777).toBe(0o700);
      expect(dirname(beside)).toBe(top);
    },
  );
});
