/**
 * Where a Note's conversations on the User's own AI keep their working folders (#3959): in the
 * system's per-user application-data folder, outside every data folder. The database, the secrets
 * file and the log are all inside the data folder, so no folder a conversation works in, nor any
 * folder above it, holds one of them; and nothing lands in a folder the User chose.
 *
 * Conversations kept in the data folder before are moved there entry by entry. On one disk each
 * entry moves by a rename, which is never half done; across disks it is copied into the
 * conversations' own `.moving` folder, checked, put in place and only then removed from the data
 * folder. Whatever stops a move, each file is in one place or the other, and the move goes on.
 */
import { createHash, randomUUID } from "node:crypto";
import { constants, lstatSync, realpathSync } from "node:fs";
import { cp, lstat, mkdir, open, readdir, readlink, rename, rm, rmdir } from "node:fs/promises";
import nodePath from "node:path";
import { clearFormerOpenCodeInstructions } from "./opencodeInstructions";

/** The folder inside the data folder that held the conversations' folders before #3959. */
export const FORMER_CONVERSATIONS = "Own AI conversations";

/** A conversation's key, which names its folder. */
export const CONVERSATION_KEY = /^[A-Za-z0-9-]{1,64}$/;

/** The key the app gives each conversation: only a folder so named is one it kept. */
const KEPT_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** IncarnaMind's records, beside the conversations' folders, of what their runs left running. */
export const RUNNING = ".running";
/** The same of each conversation's threads in Codex. */
export const CODEX_THREADS = ".codex-threads";
/** The same of each conversation's sessions in OpenCode. */
export const OPENCODE_SESSIONS = ".opencode-sessions";
/** The same of each conversation's sessions in Qwen Code. */
export const QWEN_SESSIONS = ".qwen-sessions";
/** The same of each conversation's sessions in Kimi Code. */
export const KIMI_SESSIONS = ".kimi-sessions";
/** The same of each conversation's sessions in Antigravity. */
export const ANTIGRAVITY_SESSIONS = ".antigravity-sessions";
/** The same of each conversation's sessions in Goose. */
export const GOOSE_SESSIONS = ".goose-sessions";
/** The same of each conversation's sessions in a user-configured ACP program. */
export const CUSTOM_ACP_SESSIONS = ".custom-acp-sessions";
export const SESSION_RECORD_DIRS = [
  CODEX_THREADS,
  OPENCODE_SESSIONS,
  QWEN_SESSIONS,
  KIMI_SESSIONS,
  ANTIGRAVITY_SESSIONS,
  GOOSE_SESSIONS,
  CUSTOM_ACP_SESSIONS,
] as const;
const RECORDS: readonly string[] = [RUNNING, ...SESSION_RECORD_DIRS];
/** A file of IncarnaMind's records of a conversation, by its key: its own, or one a move kept beside it. */
export const RECORD = /^([A-Za-z0-9-]{1,64})(?: \(moved(?: \d+)?\))?\.json$/;
/** A conversation's folder, by its key: its own, or one a move kept beside it. */
const CONVERSATION = /^([A-Za-z0-9-]{1,64})(?: \(moved(?: \d+)?\))?$/;

/** Where a copy across disks is made before it is put in place, in the conversations' folder. */
const MOVING = ".moving";

/** The longest name, in bytes, a file has on the disks the app runs on. */
const NAME_BYTES = 255;

/**
 * The system's per-user application-data folder, as Electron finds it, from `home` and the
 * environment: on macOS `app.getPath("appData")` ignores HOME, which the smoke tests point at a
 * temporary folder.
 */
export function appDataFolder(
  platform: NodeJS.Platform,
  home: string,
  env: Readonly<Record<string, string | undefined>>,
  path = nodePath,
): string {
  if (platform === "darwin") return path.join(home, "Library", "Application Support");
  if (platform === "win32") return env.APPDATA || path.join(home, "AppData", "Roaming");
  const config = env.XDG_CONFIG_HOME;
  return config && path.isAbsolute(config) ? config : path.join(home, ".config");
}

/**
 * The folder that holds each conversation's folder for the data folder `dataDir`, whose real
 * place is `real`: `isDefault` when it is the one Electron chose, not one the app was pointed at
 * (INCARNAMIND_DATA_DIR, the engine check), and `linked` when it is a link.
 *
 * For the default data folder it is `<name> Own AI conversations` beside it. Claude Code files a
 * conversation under its working folder's path with every character other than a letter or a
 * digit made "-" (ADR-0034), and that reads exactly as `<name>/Own AI conversations`: a
 * conversation begun inside the data folder resumes, with its history, from here. Any other data
 * folder's are in the same application-data folder, keyed by its real place, so two data
 * folders, or one reached through a link that later points at another, never share them.
 */
export function conversationsFolder(
  {
    dataDir,
    real,
    linked,
    isDefault,
    appData,
  }: { dataDir: string; real: string; linked: boolean; isDefault: boolean; appData: string },
  path = nodePath,
): string {
  if (isDefault && !linked) {
    return path.join(path.dirname(dataDir), `${path.basename(dataDir)} ${FORMER_CONVERSATIONS}`);
  }
  const key = createHash("sha256").update(real).digest("hex").slice(0, 12);
  return path.join(appData, `IncarnaMind ${FORMER_CONVERSATIONS} ${key}`);
}

/** Where the runner keeps the conversations of a data folder, and where they were kept before. */
export interface OwnAiPlaces {
  conversations: string;
  formerConversations: string;
}

/**
 * Where the runner keeps the conversations of the data folder `dataDir`, and where they were
 * kept before.
 */
export function ownAiFolders(
  dataDir: string,
  where: { isDefault: boolean; appData: string },
): OwnAiPlaces {
  let real = dataDir;
  let linked = false;
  try {
    real = realpathSync(dataDir);
    linked = lstatSync(dataDir).isSymbolicLink();
  } catch (error) {
    console.warn("Could not find the data folder's real place:", codeOf(error));
  }
  return {
    conversations: conversationsFolder({ dataDir, real, linked, ...where }),
    formerConversations: nodePath.join(dataDir, FORMER_CONVERSATIONS),
  };
}

/** The conversations' folder `root` with its links resolved, made or not. */
export function realFolder(root: string): string {
  const tries: [string, string][] = [
    [root, ""],
    [nodePath.dirname(root), nodePath.basename(root)],
  ];
  for (const [folder, rest] of tries) {
    try {
      return nodePath.join(realpathSync(folder), rest);
    } catch (error) {
      if (codeOf(error) !== "ENOENT") {
        console.warn("Could not find the conversations' folder's real place:", codeOf(error));
      }
    }
  }
  return root;
}

const codeOf = (error: unknown) =>
  error instanceof Error && "code" in error ? String(error.code) : "unknown";

/** "other": a pipe, a socket or a device, which is only ever renamed, never opened. */
type Kind = "none" | "folder" | "file" | "link" | "other";

async function kindOf(path: string): Promise<Kind> {
  try {
    const info = await lstat(path);
    if (info.isDirectory()) return "folder";
    if (info.isSymbolicLink()) return "link";
    return info.isFile() ? "file" : "other";
  } catch (error) {
    if (codeOf(error) === "ENOENT") return "none";
    throw error;
  }
}

/** The conversation `at` in the conversations' folder `root` is of: by its folder, or the file of its records it is. */
function conversationAt(root: string, at: string): string | null {
  const [first = "", second] = nodePath.relative(root, at).split(nodePath.sep);
  if ((SESSION_RECORD_DIRS as readonly string[]).includes(first))
    return second === undefined ? null : (RECORD.exec(second)?.[1] ?? null);
  return CONVERSATION.exec(first)?.[1] ?? null;
}

/**
 * The moves into the conversations' folder `root`. What a copy cut short left in its `.moving`
 * folder is removed as the mover is made; nothing else a move finds is removed, but an original
 * once its checked copy is in place. Nothing is put in place for a conversation `deleted` says is:
 * a copy of one made meanwhile is removed, and its original left to the delete (#3985).
 */
export function createMover(root: string, deleted: (key: string) => boolean = () => false) {
  const moving = nodePath.join(root, MOVING);
  let cleared: Promise<void> | null = null;
  const clear = () => {
    cleared ??= rm(moving, { recursive: true, force: true, maxRetries: 3 }).catch(
      (error: unknown) =>
        console.warn("Could not remove copies a move left unfinished:", codeOf(error)),
    );
    return cleared;
  };
  void clear();

  /** What is being written into `root` now, for `settled`. */
  const writes = new Set<Promise<boolean>>();
  /**
   * Starts `write`, which makes or puts something at `at` in `root`, unless it is a deleted
   * conversation's: false then. Asked and started in one step, so a delete that marks a
   * conversation and then waits for `settled` is never followed by a write of it.
   */
  const writing = (at: string, write: () => Promise<unknown>): Promise<boolean> => {
    const key = conversationAt(root, at);
    if (key !== null && deleted(key)) return Promise.resolve(false);
    const going = write().then(() => true);
    writes.add(going);
    const done = () => writes.delete(going);
    going.then(done, done);
    return going;
  };

  /**
   * Moves `name` from the folder `from` into the folder `to`: true once nothing of it is left in
   * `from`. A folder both hold is merged. A file both hold with the same bytes, or a link to the
   * same place, is the same one (a copy across disks put in place before its original went);
   * otherwise the one moved takes a name of its own beside it, so neither is lost. A move that
   * fails (a file in use on Windows, a full disk, a pipe across disks) leaves it where it was,
   * logged, for the next try.
   */
  async function moveEntry(from: string, to: string, name: string): Promise<boolean> {
    const source = nodePath.join(from, name);
    try {
      const kind = await kindOf(source);
      if (kind === "none") return true;
      if (!(await writing(to, () => mkdir(to, { recursive: true, mode: 0o700 })))) return false;
      const target = nodePath.join(to, name);
      let there = await kindOf(target);
      // Records go file by file, each its conversation's, so none of a deleted one comes back
      // with the rest; a non-directory at the destination stays unmoved rather than renamed aside,
      // since resume and purge read only the record store's own folder.
      if (kind === "folder" && to === root && RECORDS.includes(name)) {
        if (there === "none") {
          const made = () => mkdir(target, { recursive: true, mode: 0o700 });
          if (!(await writing(target, made))) return false;
          there = "folder";
        } else if (there !== "folder") {
          console.warn(
            "A conversation's records couldn't be moved out of the data folder yet because something else is in their place.",
          );
          return false;
        }
      }
      if (there === "none") return await put(source, target, kind);
      if (there === "folder" && kind === "folder") return await merge(source, target);
      if (await same(source, target, kind, there)) {
        await rm(source);
        return true;
      }
      console.warn("A conversation's file was in both places, so the one moved is kept beside.");
      return await put(source, nodePath.join(to, await freeName(to, name)), kind);
    } catch (error) {
      console.warn("A conversation's files couldn't be moved out of the data folder yet:", {
        code: codeOf(error),
      });
      return false;
    }
  }

  async function merge(from: string, to: string): Promise<boolean> {
    let moved = true;
    for (const name of await readdir(from)) if (!(await moveEntry(from, to, name))) moved = false;
    if (moved) await removeEmpty(from);
    return moved;
  }

  /** Puts `source` at `target`: false, `source` left where it is, for a deleted conversation's. */
  async function put(source: string, target: string, kind: Kind): Promise<boolean> {
    try {
      return await writing(target, () => rename(source, target));
    } catch (error) {
      if (codeOf(error) !== "EXDEV" || kind === "other") throw error;
      return copyAcross(source, target);
    }
  }

  /** Copies `source` into `.moving`, checks the copy, puts it in place, then removes `source`. */
  async function copyAcross(source: string, target: string): Promise<boolean> {
    await clear();
    await mkdir(moving, { recursive: true, mode: 0o700 });
    const aside = nodePath.join(moving, randomUUID());
    let placed: boolean;
    try {
      await cp(source, aside, {
        recursive: true,
        errorOnExist: true,
        force: false,
        preserveTimestamps: true,
        verbatimSymlinks: true,
      });
      if (!(await sameTree(source, aside))) {
        throw Object.assign(new Error("The copy differs."), { code: "ECOPY" });
      }
      placed = await writing(target, () => rename(aside, target));
    } catch (error) {
      await rm(aside, { recursive: true, force: true }).catch((removing: unknown) =>
        console.warn("Could not remove a copy a move left unfinished:", codeOf(removing)),
      );
      throw error;
    }
    if (!placed) {
      await rm(aside, { recursive: true, force: true, maxRetries: 3 });
      return false;
    }
    await rm(source, { recursive: true, force: true, maxRetries: 3 });
    return true;
  }

  return {
    moveEntry,
    /** Once every write into the conversations' folder started before it is asked has ended. */
    settled: async (): Promise<void> => {
      await Promise.allSettled([...writes]);
    },
    /**
     * Moves IncarnaMind's records the data folder kept in `former`, then each conversation, by
     * `each`, and removes `former` once empty. `former` is followed only as the folder the app
     * made: a link there, or anything else in it, is the User's and stays.
     */
    async moveAll(former: string, each: (name: string) => Promise<unknown>): Promise<void> {
      if (!(await isOwnFolder(former))) return;
      const names = await readdir(former);
      for (const name of [
        ...RECORDS.filter((record) => names.includes(record)),
        ...names.filter((name) => KEPT_KEY.test(name)),
      ]) {
        await each(name);
      }
      await clearFormerOpenCodeInstructions(former);
      await removeEmpty(former);
    },
  };
}

/** Whether `former` is a folder of its own, not a link: what the app made in the data folder. */
export async function isOwnFolder(former: string): Promise<boolean> {
  const kind = await kindOf(former).catch((error: unknown) => {
    console.warn("Could not look at the conversations kept in the data folder:", codeOf(error));
    return "none" as const;
  });
  if (kind === "folder") return true;
  if (kind !== "none") {
    console.warn("The data folder's conversations folder isn't a folder of its own; it stays.");
  }
  return false;
}

/** Removes `folder` once nothing is left in it. */
export async function removeEmpty(folder: string) {
  try {
    await rmdir(folder);
  } catch (error) {
    const code = codeOf(error);
    if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") {
      console.warn("Could not remove an emptied folder of conversations:", code);
    }
  }
}

/**
 * Whether `source` and `target` hold the same: only files and links are ever compared, and a file
 * that can't be read isn't known to be the same.
 */
async function same(source: string, target: string, kind: Kind, there: Kind): Promise<boolean> {
  if (kind !== there) return false;
  if (kind === "file") {
    return sameFile(source, target).catch((error: unknown) => {
      if (codeOf(error) !== "EACCES" && codeOf(error) !== "EPERM") throw error;
      return false;
    });
  }
  if (kind === "link") return (await readlink(source)) === (await readlink(target));
  return false;
}

/** Whether `b` holds what `a` holds: the same names, kinds, links and bytes. */
async function sameTree(a: string, b: string): Promise<boolean> {
  const [kind, other] = await Promise.all([kindOf(a), kindOf(b)]);
  if (kind !== other) return false;
  if (kind !== "folder") return same(a, b, kind, other);
  const [names, others] = await Promise.all([readdir(a), readdir(b)]);
  if (names.length !== others.length) return false;
  for (const name of names) {
    if (!(await sameTree(nodePath.join(a, name), nodePath.join(b, name)))) return false;
  }
  return true;
}

/** Opened without waiting, and read only once it is a file, so a pipe put in its place never holds a move. */
const READ_NOW = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

async function sameFile(a: string, b: string): Promise<boolean> {
  const one = await open(a, READ_NOW);
  try {
    const two = await open(b, READ_NOW);
    try {
      const [infoOne, infoTwo] = await Promise.all([one.stat(), two.stat()]);
      if (!infoOne.isFile() || !infoTwo.isFile() || infoOne.size !== infoTwo.size) return false;
      const left = Buffer.alloc(64 * 1024);
      const right = Buffer.alloc(64 * 1024);
      for (let at = 0; at < infoOne.size; ) {
        const [read, readToo] = await Promise.all([
          one.read(left, 0, left.length, at),
          two.read(right, 0, right.length, at),
        ]);
        if (read.bytesRead !== readToo.bytesRead || read.bytesRead === 0) return false;
        if (!left.subarray(0, read.bytesRead).equals(right.subarray(0, readToo.bytesRead))) {
          return false;
        }
        at += read.bytesRead;
      }
      return true;
    } finally {
      await two.close();
    }
  } finally {
    await one.close();
  }
}

/**
 * `name` with " (moved)" before its extension, numbered when that is taken too, its start cut so
 * it stays a name the disk takes.
 */
async function freeName(folder: string, name: string): Promise<string> {
  const ext = nodePath.extname(name);
  const extension = Buffer.byteLength(ext) > 32 ? "" : ext;
  const stem = name.slice(0, name.length - extension.length);
  for (let n = 1; ; n++) {
    const mark = ` (moved${n === 1 ? "" : ` ${n}`})${extension}`;
    const free = `${fitting(stem, NAME_BYTES - Buffer.byteLength(mark))}${mark}`;
    if ((await kindOf(nodePath.join(folder, free))) === "none") return free;
  }
}

/** The start of `text` that fits in `bytes` bytes, never a character cut in two. */
function fitting(text: string, bytes: number): string {
  let kept = "";
  for (const character of text) {
    if (Buffer.byteLength(kept + character) > bytes) break;
    kept += character;
  }
  return kept;
}
