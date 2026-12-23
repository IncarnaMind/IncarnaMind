/**
 * Where a Note's conversations on the User's own AI keep their folders (#3959): in the system's
 * application-data folder, for any data folder, and how those kept inside it before move out, a
 * move cut short at any point included.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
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
import path, { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core/core";
import {
  appDataFolder,
  canonicalFolder,
  conversationsFolder,
  createMover,
  FORMER_CONVERSATIONS,
  ownAiFolders,
  QWEN_SESSIONS,
} from "../../src/main/conversationsFolder";
import { LOG_FILE } from "../../src/main/log";
import { OPENCODE_INSTRUCTIONS } from "../../src/main/opencodeInstructions";
import { createOwnAi } from "../../src/main/ownAi";
import { SECRETS_FILE } from "../../src/main/secretsFile";
import { homeEnv } from "../helpers/home";

/**
 * How the file system fails a move: `rename` lists the codes each next rename fails with ("" for
 * none); `disk` is a folder on a disk of its own, so a rename out of it fails as across disks;
 * `checking` holds the next opening of a copy being made, once, as a slow disk would.
 */
const failing = vi.hoisted(() => ({
  rename: [] as string[],
  disk: null as string | null,
  cp: null as string | null,
  checking: null as { reached: () => void; shut: Promise<void> } | null,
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
    open: async (...args: Parameters<typeof real.open>) => {
      const held = failing.checking;
      if (held && String(args[0]).includes(`${path.sep}.moving${path.sep}`)) {
        failing.checking = null;
        held.reached();
        await held.shut;
      }
      return real.open(...args);
    },
  };
});

/** How Claude Code 2.1.330 names the folder it files a working folder's conversations in (ADR-0034). */
const projectOf = (folder: string) => folder.replace(/[^a-zA-Z0-9]/g, "-");

const KEY = "3f0b9a2e-6c1d-4e8f-9a7b-2c5d8e1f0a3b";
const OTHER = "9c4e1d7a-2b3f-4a6e-8d1c-5f7a9b2e4c6d";
const POSIX = process.platform !== "win32" && process.getuid?.() !== 0;

describe("the folder that holds the conversations", () => {
  // protects=the default data folder keeps its conversations in `<name> Own AI conversations` beside it in the system's application-data folder, byte for byte as before, so Claude Code files a conversation begun inside the data folder under the same name; fails_when=the path changes, or a moved conversation's history isn't found
  it.each([
    ["/Users/sam/Library/Application Support", path.posix],
    ["/home/sam/.config", path.posix],
    ["C:\\Users\\sam\\AppData\\Roaming", path.win32],
  ] as const)("keeps the default data folder's in %s", (appData, kind) => {
    const dataDir = kind.join(appData, "IncarnaMind");
    const where = { dataDir, real: dataDir, linked: false, isDefault: true, appData };
    const folder = conversationsFolder(where, kind);
    expect(folder).toBe(kind.join(appData, "IncarnaMind Own AI conversations"));
    expect(projectOf(kind.join(folder, KEY))).toBe(
      projectOf(kind.join(dataDir, FORMER_CONVERSATIONS, KEY)),
    );
  });

  // protects=a data folder the app is pointed at, anywhere (the top of a disk, a network share, a synced folder), keeps its conversations in the application-data folder, never beside or inside it, one folder for each data folder; fails_when=a folder appears beside a folder the User chose, two data folders share one, or the top of a disk has none
  it.each([
    ["/Users/sam/IncarnaMind-test", path.posix, "/Users/sam/Library/Application Support"],
    ["/Volumes/Archive", path.posix, "/Users/sam/Library/Application Support"],
    ["/mnt/usb", path.posix, "/home/sam/.config"],
    ["D:\\", path.win32, "C:\\Users\\sam\\AppData\\Roaming"],
    ["\\\\harbour\\share\\IncarnaMind", path.win32, "C:\\Users\\sam\\AppData\\Roaming"],
  ] as const)("keeps those of %s in the application-data folder", (dataDir, kind, appData) => {
    const where = { dataDir, real: dataDir, linked: false, isDefault: false, appData };
    const folder = conversationsFolder(where, kind);
    expect(kind.dirname(folder)).toBe(appData);
    expect(kind.basename(folder)).toMatch(/^IncarnaMind Own AI conversations [0-9a-f]{12}$/);
    const between = kind.relative(dataDir, folder);
    expect(between.startsWith("..") || kind.isAbsolute(between)).toBe(true);
    expect(
      conversationsFolder({ ...where, dataDir: `${dataDir}x`, real: `${dataDir}x` }, kind),
    ).not.toBe(folder);
    expect(conversationsFolder(where, kind)).toBe(folder);
  });

  // protects=the per-user application-data folder is found as Electron finds it, from the home folder and the environment, on each system; fails_when=a test's home folder is ignored, or Linux's XDG_CONFIG_HOME isn't followed
  it("finds the application-data folder on each system", () => {
    expect(appDataFolder("darwin", "/Users/sam", {}, path.posix)).toBe(
      "/Users/sam/Library/Application Support",
    );
    expect(appDataFolder("linux", "/home/sam", {}, path.posix)).toBe("/home/sam/.config");
    expect(
      appDataFolder("linux", "/home/sam", { XDG_CONFIG_HOME: "/srv/config" }, path.posix),
    ).toBe("/srv/config");
    expect(appDataFolder("linux", "/home/sam", { XDG_CONFIG_HOME: "config" }, path.posix)).toBe(
      "/home/sam/.config",
    );
    expect(appDataFolder("win32", "C:\\Users\\sam", { APPDATA: "E:\\Roaming" }, path.win32)).toBe(
      "E:\\Roaming",
    );
    expect(appDataFolder("win32", "C:\\Users\\sam", {}, path.win32)).toBe(
      "C:\\Users\\sam\\AppData\\Roaming",
    );
  });

  // protects=a spec's or a scripted run's temporary home on Windows keeps the conversations of its temporary data folder inside that home, never in the machine's real application-data folder (#3959); fails_when=the home's variables leave APPDATA to the real profile, or the folder lands outside the home
  it("keeps a temporary Windows home's conversations inside that home", () => {
    const home = "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\incarnamind-home-Ab12Cd";
    const dataDir = "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\incarnamind-smoke-Ef34Gh";
    const env: Record<string, string | undefined> = {
      APPDATA: "C:\\Users\\runneradmin\\AppData\\Roaming",
      ...homeEnv(home),
    };
    const appData = appDataFolder("win32", home, env, path.win32);
    const where = { dataDir, real: dataDir, linked: false, isDefault: false, appData };
    const folder = conversationsFolder(where, path.win32);
    expect(path.win32.relative(home, folder)).toMatch(
      /^AppData\\Roaming\\IncarnaMind Own AI conversations [0-9a-f]{12}$/,
    );
    expect(path.win32.relative(home, path.win32.normalize(env.LOCALAPPDATA ?? ""))).toBe(
      "AppData\\Local",
    );
  });

  // protects=a default data folder that is a link keeps its conversations by its real place, so pointing the link at another data folder never shares them; fails_when=a linked default shares one folder with whatever it points at next
  it("keys a linked default data folder by its real place", async () => {
    const top = await realpath(await mkdtemp(join(tmpdir(), "conversations-link-")));
    try {
      const appData = join(top, "Application Support");
      const defaultDataDir = join(appData, "IncarnaMind");
      await mkdir(join(top, "disk", "one"), { recursive: true });
      await mkdir(join(top, "disk", "two"), { recursive: true });
      await mkdir(appData);
      await symlink(join(top, "disk", "one"), defaultDataDir, "dir");
      const one = ownAiFolders(defaultDataDir, { isDefault: true, appData });
      await rm(defaultDataDir);
      await symlink(join(top, "disk", "two"), defaultDataDir, "dir");
      const two = ownAiFolders(defaultDataDir, { isDefault: true, appData });
      expect(path.dirname(one.conversations)).toBe(appData);
      expect(one.conversations).not.toBe(two.conversations);
      expect(one.conversations).not.toBe(join(appData, "IncarnaMind Own AI conversations"));
      expect(one.formerConversations).toBe(join(defaultDataDir, FORMER_CONVERSATIONS));
    } finally {
      await rm(top, { recursive: true, force: true });
    }
  });
});

describe("moving the conversations kept in the data folder", () => {
  let top: string;
  let dataDir: string;
  let former: string;
  let root: string;
  beforeEach(async () => {
    failing.rename = [];
    failing.disk = null;
    failing.cp = null;
    top = await realpath(await mkdtemp(join(tmpdir(), "conversations-move-")));
    dataDir = join(top, "IncarnaMind");
    former = join(dataDir, FORMER_CONVERSATIONS);
    root = join(top, "IncarnaMind Own AI conversations");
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
  afterEach(async () => {
    await chmod(top, 0o755);
    if (existsSync(former)) await chmod(former, 0o755);
    await rm(top, { recursive: true, force: true });
  });

  const moveAll = (from = former) => {
    const mover = createMover(root);
    return mover.moveAll(from, (name) => mover.moveEntry(from, root, name));
  };
  const moveOne = (name = KEY) => createMover(root).moveEntry(former, root, name);

  /** Every file under `folder`, with what it holds. */
  async function filesIn(folder: string): Promise<Record<string, string>> {
    const found: Record<string, string> = {};
    if (!existsSync(folder)) return found;
    for (const name of await readdir(folder, { recursive: true })) {
      const at = join(folder, name);
      const info = await lstat(at);
      if (info.isFile()) found[name] = await readFile(at, "utf8").catch(() => "(unreadable)");
      else if (!info.isDirectory()) found[name] = "(not a file)";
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
    const [left, moved] = await Promise.all([filesIn(former), filesIn(root)]);
    expect({ ...left, ...moved }).toEqual(ALL);
    for (const name of Object.keys(left)) expect(moved).not.toHaveProperty(name);
    return { left, moved };
  }

  // protects=every file and record of every conversation moves out and the emptied folder goes; the database, secrets file and log stay, and anything else in the old folder is the User's and stays with it; fails_when=a file is lost or left, something of the data folder's own moves, or a file that isn't a conversation's is taken
  it("moves every conversation out, and nothing else", async () => {
    await moveAll();
    expect(existsSync(former)).toBe(false);
    expect(await filesIn(root)).toEqual(ALL);
    for (const name of [DATABASE_FILE, SECRETS_FILE, join("logs", LOG_FILE)]) {
      expect(existsSync(join(dataDir, name))).toBe(true);
    }

    await mkdir(join(former, OTHER), { recursive: true });
    await writeFile(join(former, OTHER, "tides.md"), "High water at 06:12.\n");
    await writeFile(join(former, "harbour plan.md"), "The User's own.\n");
    await mkdir(join(former, "Archive"));
    await moveAll();
    expect(await filesIn(former)).toEqual({ "harbour plan.md": "The User's own.\n" });
    expect(await filesIn(join(root, OTHER))).toEqual({ "tides.md": "High water at 06:12.\n" });
    expect(existsSync(join(root, "Archive"))).toBe(false);
  });

  // protects=a link where the data folder's conversations folder was is the User's: nothing is moved through it and nothing it points at is touched; fails_when=a file of the folder it points at moves, or the link goes
  it("never follows a link where the old folder was", async () => {
    const elsewhere = join(top, "Elsewhere");
    await mkdir(elsewhere);
    await writeFile(join(elsewhere, "ledger.md"), "Not a conversation.\n");
    await mkdir(join(elsewhere, KEY));
    await writeFile(join(elsewhere, KEY, "notes.md"), "Kept where it is.\n");
    await rm(former, { recursive: true });
    await symlink(elsewhere, former, "dir");
    await moveAll();
    expect((await lstat(former)).isSymbolicLink()).toBe(true);
    expect(await filesIn(elsewhere)).toEqual({
      "ledger.md": "Not a conversation.\n",
      [join(KEY, "notes.md")]: "Kept where it is.\n",
    });
    expect(existsSync(root)).toBe(false);
  });

  // protects=a merge removes nothing in a conversation's folder: a file named like a copy in the new folder stays, and one in the old folder moves with the file it is named after; fails_when=a file the move didn't make is deleted (#3959 review: `.moving-a` gone; `.moving-b` lost)
  it("removes nothing in a conversation's folder that it didn't put there", async () => {
    await mkdir(join(root, KEY), { recursive: true });
    await writeFile(join(root, KEY, ".moving-a"), "made by the AI");
    await writeFile(join(former, KEY, "a"), "a");
    await writeFile(join(former, KEY, ".moving-b"), "also made by the AI");
    await writeFile(join(former, KEY, "b"), "b");
    await moveAll();
    expect(existsSync(former)).toBe(false);
    expect(await filesIn(join(root, KEY))).toEqual({
      ".moving-a": "made by the AI",
      ".moving-b": "also made by the AI",
      a: "a",
      b: "b",
      "crossings.md": "07:40 late on 4 days\n",
      [join("drafts", "fares.md")]: "Fares rise in May.\n",
    });

    // Across disks too, where each file is copied before its original goes.
    await mkdir(join(root, OTHER), { recursive: true });
    await writeFile(join(root, OTHER, ".moving-c"), "made by the AI");
    await mkdir(join(former, OTHER), { recursive: true });
    await writeFile(join(former, OTHER, "c"), "c");
    await writeFile(join(former, OTHER, ".moving-d"), "also made by the AI");
    failing.disk = dataDir;
    await expect(moveOne(OTHER)).resolves.toBe(true);
    expect(await filesIn(join(root, OTHER))).toEqual({
      ".moving-c": "made by the AI",
      ".moving-d": "also made by the AI",
      c: "c",
    });
  });

  // protects=a move stopped part way (a file in use on Windows, a crash between two entries) leaves each file in one place or the other, never both and never neither, and the next try finishes it; fails_when=a file is lost, doubled, or the move never completes
  it("finishes a move cut short at the next try", async () => {
    failing.rename = ["", "EBUSY"];
    await moveAll();
    const { left } = await bothPlaces();
    expect(Object.keys(left).length).toBeGreaterThan(0);
    await moveAll();
    expect(existsSync(former)).toBe(false);
    expect(await filesIn(root)).toEqual(ALL);
  });

  // protects=across disks a folder is copied into the conversations' own `.moving`, checked, put in place and only then removed from the data folder; the folders made are the User's alone; fails_when=the original goes before the copy is whole, a copy is left behind, or a copy is made in a conversation's folder
  it("copies across disks, and removes the original only once the copy is in place", async () => {
    failing.disk = dataDir;
    await mkdir(join(root, KEY), { recursive: true });
    await moveAll();
    expect(existsSync(former)).toBe(false);
    expect(await filesIn(root)).toEqual(ALL);
    expect(await readdir(join(root, ".moving"))).toEqual([]);
    if (POSIX) expect((await stat(join(root, ".moving"))).mode & 0o777).toBe(0o700);
  });

  // protects=a disk that fills during a copy leaves the conversation whole in the data folder and nothing half made in it, a copy an earlier run cut short is cleared, and the move goes on once there is room; fails_when=the original is removed, or a partial copy is taken for the conversation
  it("keeps the conversation where it was when the disk fills", async () => {
    failing.disk = dataDir;
    failing.cp = "ENOSPC";
    await mkdir(join(root, ".moving", "left-by-a-crash"), { recursive: true });
    await writeFile(join(root, ".moving", "left-by-a-crash", "crossings.md"), "07:40 la");
    await expect(moveOne()).resolves.toBe(false);
    expect(await filesIn(former)).toEqual(ALL);
    expect(await filesIn(root)).toEqual({});
    failing.cp = null;
    await moveAll();
    expect(await filesIn(root)).toEqual(ALL);
  });

  // protects=a copy put in place whose original a crash kept is the same file, so the next try removes the original rather than keeping two; one with other bytes is kept beside, never written over; fails_when=the next try keeps both copies of one file, or loses one of two
  it("tells a copy put in place from a file of its own after a crash", async () => {
    await mkdir(join(root, KEY, "drafts"), { recursive: true });
    await writeFile(join(root, KEY, "crossings.md"), "07:40 late on 4 days\n");
    await writeFile(join(root, KEY, "drafts", "fares.md"), "Fares rise in May.\n");
    await writeFile(join(root, KEY, "tides.md"), "beside");
    await writeFile(join(former, KEY, "tides.md"), "inside");
    await writeFile(join(root, KEY, "Ebb.md"), "new");
    await writeFile(join(former, KEY, "ebb.md"), "old");
    await moveAll();
    expect(existsSync(former)).toBe(false);
    const moved = await filesIn(join(root, KEY));
    expect(moved).toMatchObject({
      "crossings.md": "07:40 late on 4 days\n",
      [join("drafts", "fares.md")]: "Fares rise in May.\n",
      "tides.md": "beside",
      "tides (moved).md": "inside",
      "Ebb.md": "new",
    });
    // On a disk that doesn't tell "ebb" from "Ebb", the one moved takes a name of its own.
    expect(Object.entries(moved).filter(([, held]) => held === "old")).toHaveLength(1);
    expect(Object.keys(moved)).toHaveLength(6);
  });

  // protects=a pipe, socket or device in a conversation's folder is never opened, so the move can't wait on it: it moves by a rename, kept beside a file of its name, and across disks it stays, the rest of that conversation's files with it; fails_when=the move hangs on a pipe (#3959 review), or a pipe is lost
  it.skipIf(!POSIX)("moves a pipe by its name, never opening it", async () => {
    execFileSync("mkfifo", [join(former, KEY, "pipe")]);
    await mkdir(join(root, KEY), { recursive: true });
    execFileSync("mkfifo", [join(root, KEY, "pipe")]);
    execFileSync("mkfifo", [join(former, KEY, "socket-like")]);
    await writeFile(join(root, KEY, "socket-like"), "a file of that name");
    // Opening a FIFO with no peer blocks forever; returning proves moveAll renamed without opening.
    await moveAll();
    expect(existsSync(former)).toBe(false);
    expect(await filesIn(join(root, KEY))).toMatchObject({
      pipe: "(not a file)",
      "pipe (moved)": "(not a file)",
      "socket-like": "a file of that name",
      "socket-like (moved)": "(not a file)",
    });

    await mkdir(join(former, OTHER), { recursive: true });
    execFileSync("mkfifo", [join(former, OTHER, "pipe")]);
    await writeFile(join(former, OTHER, "tides.md"), "High water at 06:12.\n");
    failing.disk = dataDir;
    await expect(moveOne(OTHER)).resolves.toBe(false);
    expect(await filesIn(join(former, OTHER))).toEqual({
      pipe: "(not a file)",
      "tides.md": "High water at 06:12.\n",
    });
  });

  // protects=a file the User can't read still moves on one disk, kept beside one of its name, and across disks its conversation stays whole where it was; fails_when=the move stops every conversation on it, or the file is lost
  it.skipIf(!POSIX)(
    "moves a file it can't read where it can, and keeps it where it can't",
    async () => {
      await mkdir(join(root, KEY), { recursive: true });
      await writeFile(join(root, KEY, "crossings.md"), "07:40 late on 3 days\n");
      await chmod(join(former, KEY, "crossings.md"), 0o000);
      await expect(moveOne()).resolves.toBe(true);
      expect(existsSync(join(former, KEY))).toBe(false);
      await chmod(join(root, KEY, "crossings (moved).md"), 0o600);
      expect(await readFile(join(root, KEY, "crossings (moved).md"), "utf8")).toBe(
        "07:40 late on 4 days\n",
      );

      await mkdir(join(former, OTHER), { recursive: true });
      await writeFile(join(former, OTHER, "tides.md"), "High water at 06:12.\n");
      await chmod(join(former, OTHER, "tides.md"), 0o000);
      failing.disk = dataDir;
      await expect(moveOne(OTHER)).resolves.toBe(false);
      await chmod(join(former, OTHER, "tides.md"), 0o600);
      expect(await filesIn(join(former, OTHER))).toEqual({ "tides.md": "High water at 06:12.\n" });
      expect(existsSync(join(root, OTHER))).toBe(false);
    },
  );

  // protects=a conversation whose folder can't leave the data folder (a folder there it can't write) stays whole there, and moves once it can; fails_when=a file is lost or half moved
  it.skipIf(!POSIX)(
    "keeps a conversation where it was while its folder can't be moved",
    async () => {
      await chmod(former, 0o555);
      await expect(moveOne()).resolves.toBe(false);
      expect(await filesIn(former)).toEqual(ALL);
      await chmod(former, 0o755);
      await expect(moveOne()).resolves.toBe(true);
      expect(await filesIn(join(root, KEY))).toEqual({
        "crossings.md": "07:40 late on 4 days\n",
        [join("drafts", "fares.md")]: "Fares rise in May.\n",
      });
    },
  );

  // protects=a file whose name is as long as a disk takes moves, across disks too, and one kept beside it takes a name the disk takes; fails_when=a long name stops the move with ENAMETOOLONG
  it("moves a file with a name as long as the disk takes", async () => {
    const long = `${"Ferry timetable, winter, ".repeat(10).slice(0, 244)}.md`;
    expect(Buffer.byteLength(long)).toBe(247);
    await writeFile(join(former, KEY, long), "inside");
    await mkdir(join(root, KEY), { recursive: true });
    await writeFile(join(root, KEY, long), "beside");
    failing.disk = dataDir;
    await expect(moveOne()).resolves.toBe(true);
    const names = await readdir(join(root, KEY));
    const kept = names.find((name) => name.includes("(moved)")) ?? "";
    expect(Buffer.byteLength(kept)).toBeLessThanOrEqual(255);
    expect(kept.endsWith(" (moved).md")).toBe(true);
    expect(await readFile(join(root, KEY, kept), "utf8")).toBe("inside");
    expect(await readFile(join(root, KEY, long), "utf8")).toBe("beside");
  });

  // protects=a record store whose destination is blocked by a non-directory stays in place rather than moving aside under a name resume and purge never read, and merges individual records once the destination is clear; fails_when=the store is renamed to `(moved)` or its records are lost
  it("keeps a record store in place when its destination is not a folder, then merges once clear", async () => {
    await mkdir(join(former, QWEN_SESSIONS), { recursive: true, mode: 0o700 });
    await writeFile(join(former, QWEN_SESSIONS, `${KEY}.json`), JSON.stringify(["sess-1"]));
    await mkdir(root, { recursive: true, mode: 0o700 });
    await writeFile(join(root, QWEN_SESSIONS), "not-a-directory");

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(moveOne(QWEN_SESSIONS)).resolves.toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
    expect(existsSync(join(former, QWEN_SESSIONS, `${KEY}.json`))).toBe(true);
    expect(await readdir(root)).toEqual([QWEN_SESSIONS]);

    await rm(join(root, QWEN_SESSIONS));
    await expect(moveOne(QWEN_SESSIONS)).resolves.toBe(true);
    expect(existsSync(join(former, QWEN_SESSIONS))).toBe(false);
    expect(await readFile(join(root, QWEN_SESSIONS, `${KEY}.json`), "utf8")).toBe(
      JSON.stringify(["sess-1"]),
    );
  });
});

describe("deleting a conversation while it moves (#3985)", () => {
  let top: string;
  let former: string;
  let root: string;
  beforeEach(async () => {
    failing.rename = [];
    failing.disk = null;
    failing.cp = null;
    failing.checking = null;
    top = await realpath(await mkdtemp(join(tmpdir(), "conversations-delete-")));
    const dataDir = join(top, "IncarnaMind");
    former = join(dataDir, FORMER_CONVERSATIONS);
    root = join(top, "IncarnaMind Own AI conversations");
    await mkdir(join(former, KEY), { recursive: true, mode: 0o700 });
    await writeFile(join(former, KEY, "crossings.md"), "07:40 late on 4 days\n");
    // Data folder and conversations' folder on two disks: each move is a copy.
    failing.disk = dataDir;
  });
  afterEach(async () => {
    failing.checking = null;
    await rm(top, { recursive: true, force: true });
  });
  /** The User's own AI as the app starts it, with no command line to ask. */
  const start = () =>
    createOwnAi({
      command: null,
      codexCommand: null,
      opencodeCommand: null,
      conversations: root,
      formerConversations: former,
      moveMs: 50,
      acpScratchRoot: join(top, "scratch"),
    });

  // protects=a conversation deleted while its copy to the conversations' folder on another disk is still being made never gets that copy put in place: once the copy ends nothing of it is left in the data folder, the conversations' folder or the folder copies are made in (#3985); fails_when=the copy lands in the conversations' folder after the delete, or stays in `.moving`
  it.skipIf(process.platform === "win32")(
    "removes a copy still being made when its conversation is deleted",
    async () => {
      let reached = () => {};
      const at = new Promise<void>((resolve) => {
        reached = resolve;
      });
      let release = () => {};
      const shut = new Promise<void>((resolve) => {
        release = resolve;
      });
      // Held as the copy is checked against the original, the original's file already open.
      failing.checking = { reached, shut };
      const own = start();
      await at;
      await own.purge(KEY);
      expect(existsSync(join(former, KEY))).toBe(false);
      release();
      await expect.poll(() => readdir(join(root, ".moving"))).toEqual([]);
      expect(existsSync(join(root, KEY))).toBe(false);
      expect(existsSync(join(former, KEY))).toBe(false);
    },
  );

  // protects=a copy a quit cut short, left in the conversations' folder's `.moving`, is removed as the app starts even when nothing is left to move, so a deleted conversation's copy never stays there (#3985); fails_when=it waits for a next copy that never comes
  it("removes a copy a quit left unfinished as the app starts", async () => {
    await rm(former, { recursive: true });
    await mkdir(join(root, ".moving", "left-by-a-quit"), { recursive: true });
    await writeFile(join(root, ".moving", "left-by-a-quit", "crossings.md"), "07:40 la");
    start();
    await expect.poll(() => existsSync(join(root, ".moving"))).toBe(false);
    expect(await readdir(root)).toEqual([]);
  });

  // protects=a regenerated OpenCode instructions file left in the former conversations folder is cleared during moveAll so the former folder is emptied and removed, while a symlink of that name is left untouched
  it("clears the regenerated OpenCode instructions file from the former folder, never a symlink", async () => {
    await writeFile(join(former, OPENCODE_INSTRUCTIONS), "instructions");
    const mover = createMover(root);
    await mover.moveAll(former, (name) => mover.moveEntry(former, root, name));
    expect(existsSync(former)).toBe(false);
    expect(existsSync(join(root, KEY, "crossings.md"))).toBe(true);

    if (POSIX) {
      const outside = join(top, "outside.txt");
      await writeFile(outside, "keep");
      await mkdir(former, { recursive: true });
      await symlink(outside, join(former, OPENCODE_INSTRUCTIONS));
      await mover.moveAll(former, (name) => mover.moveEntry(former, root, name));
      expect(existsSync(former)).toBe(true);
      expect(await readFile(outside, "utf8")).toBe("keep");
    }
  });

  // protects=canonicalFolder resolves symlinked conversation directories and missing leaf paths under symlinked parents into one canonical path shared across every AI program (#4253 item 4); fails_when=a symlinked folder or leaf child stays unresolved
  it("resolves symlinked conversation folders and missing leaf children through canonicalFolder (#4253)", async () => {
    if (!POSIX) return;
    const realTarget = join(top, "real-conversations");
    const linkRoot = join(top, "link-conversations");
    await mkdir(realTarget, { recursive: true });
    await symlink(realTarget, linkRoot);
    const expectedRoot = await realpath(realTarget);

    expect(await canonicalFolder(linkRoot)).toBe(expectedRoot);
    expect(await canonicalFolder(join(linkRoot, "new-conv-id"))).toBe(
      join(expectedRoot, "new-conv-id"),
    );
  });
});
