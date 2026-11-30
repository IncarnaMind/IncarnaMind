/**
 * Where a Note's conversations on the User's own AI keep their working folders (#3959): in a
 * folder beside IncarnaMind's data folder, named after it, never inside it. The database, the
 * secrets file and the log are all inside the data folder, so no folder a conversation works in,
 * nor any folder above it, holds one of them, for the default data folder and one the User chose
 * alike; and two data folders never share one.
 *
 * Conversations kept in the data folder before are moved there entry by entry. On one disk each
 * entry moves by a rename, which is never half done; across disks it is copied aside, checked,
 * put in place and only then removed from the data folder. Whatever stops a move, each file is in
 * one place or the other, and the move goes on at the next start.
 */
import { realpathSync } from "node:fs";
import { cp, lstat, mkdir, open, readdir, readlink, rename, rm, rmdir } from "node:fs/promises";
import nodePath from "node:path";

/** The folder inside the data folder that held the conversations' folders before #3959. */
export const FORMER_CONVERSATIONS = "Own AI conversations";

/**
 * The folder beside the data folder `dataDir` that holds each conversation's folder, or null for
 * a data folder with nothing above it (the top of a disk), which has no folder beside it.
 *
 * Claude Code files a conversation under its working folder's path with every character other
 * than a letter or a digit made "-" (ADR-0034), and `<parent>/<name> Own AI conversations/<id>`
 * reads so exactly as `<parent>/<name>/Own AI conversations/<id>`: a conversation begun inside
 * the data folder still resumes, with its history, from here.
 */
export function conversationsBeside(dataDir: string, path = nodePath): string | null {
  const parent = path.dirname(dataDir);
  if (parent === dataDir) return null;
  return path.join(parent, `${path.basename(dataDir)} ${FORMER_CONVERSATIONS}`);
}

/**
 * Where the runner keeps the conversations of the data folder `dataDir`, and where they were kept
 * before. Beside the data folder's real place, so a data folder reached through a link keeps its
 * conversations on its own disk.
 */
export function ownAiFolders(dataDir: string): {
  conversations: string | null;
  formerConversations: string;
} {
  let real = dataDir;
  try {
    real = realpathSync(dataDir);
  } catch (error) {
    console.warn("Could not find the data folder's real place:", codeOf(error));
  }
  return {
    conversations: conversationsBeside(real),
    formerConversations: nodePath.join(dataDir, FORMER_CONVERSATIONS),
  };
}

const codeOf = (error: unknown) =>
  error instanceof Error && "code" in error ? String(error.code) : "unknown";

type Kind = "none" | "folder" | "file" | "link";

async function kindOf(path: string): Promise<Kind> {
  try {
    const info = await lstat(path);
    return info.isDirectory() ? "folder" : info.isSymbolicLink() ? "link" : "file";
  } catch (error) {
    if (codeOf(error) === "ENOENT") return "none";
    throw error;
  }
}

/**
 * Moves `name` from the folder `from` into the folder `to`: true once nothing of it is left in
 * `from`. A folder both hold is merged. A file both hold with the same bytes is the same file
 * (a copy across disks put in place before its original went); with other bytes, the one moved
 * takes a name of its own beside it, so neither is lost. A move that fails (a file in use on
 * Windows, a full disk) leaves it where it was, logged, for the next try.
 */
export async function moveEntry(from: string, to: string, name: string): Promise<boolean> {
  const source = nodePath.join(from, name);
  try {
    const kind = await kindOf(source);
    if (kind === "none") return true;
    await mkdir(to, { recursive: true, mode: 0o700 });
    await rm(asideOf(nodePath.join(to, name)), { recursive: true, force: true });
    let target = nodePath.join(to, name);
    const there = await kindOf(target);
    if (there === "folder" && kind === "folder") return await moveInto(source, target);
    if (there !== "none") {
      if (kind === "file" && there === "file" && (await sameFile(source, target))) {
        await rm(source);
        return true;
      }
      target = nodePath.join(to, await freeName(to, name));
      console.warn("A conversation's file was in both places, so the one moved is kept beside.");
    }
    try {
      await rename(source, target);
    } catch (error) {
      if (codeOf(error) !== "EXDEV") throw error;
      await copyAcross(source, target);
    }
    return true;
  } catch (error) {
    console.warn("A conversation's files couldn't be moved beside the data folder yet:", {
      code: codeOf(error),
    });
    return false;
  }
}

/**
 * Moves everything the folder `from` holds into `to`, entry by entry, and removes `from` once it
 * is empty: true when it is gone.
 */
export async function moveInto(from: string, to: string): Promise<boolean> {
  let names: string[];
  try {
    names = await readdir(from);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return true;
    console.warn("Could not read the conversations kept in the data folder:", codeOf(error));
    return false;
  }
  let moved = true;
  for (const name of names) if (!(await moveEntry(from, to, name))) moved = false;
  if (!moved) return false;
  try {
    await rmdir(from);
    return true;
  } catch (error) {
    if (codeOf(error) === "ENOENT") return true;
    console.warn("Could not remove the emptied folder of conversations:", codeOf(error));
    return false;
  }
}

/** Where a copy of `target` is made before it is put in place: a copy cut short is left there. */
const asideOf = (target: string) =>
  nodePath.join(nodePath.dirname(target), `.moving-${nodePath.basename(target)}`);

/** Copies `source` aside in `target`'s folder, checks the copy, puts it in place, then removes `source`. */
async function copyAcross(source: string, target: string) {
  const aside = asideOf(target);
  await rm(aside, { recursive: true, force: true });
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
    await rename(aside, target);
  } catch (error) {
    await rm(aside, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  await rm(source, { recursive: true, force: true, maxRetries: 3 });
}

/** Whether `b` holds what `a` holds: the same names, kinds, links and bytes. */
async function sameTree(a: string, b: string): Promise<boolean> {
  const [kind, other] = await Promise.all([kindOf(a), kindOf(b)]);
  if (kind !== other) return false;
  if (kind === "file") return sameFile(a, b);
  if (kind === "link") return (await readlink(a)) === (await readlink(b));
  if (kind !== "folder") return true;
  const [names, others] = await Promise.all([readdir(a), readdir(b)]);
  if (names.length !== others.length) return false;
  for (const name of names) {
    if (!(await sameTree(nodePath.join(a, name), nodePath.join(b, name)))) return false;
  }
  return true;
}

async function sameFile(a: string, b: string): Promise<boolean> {
  const [one, two] = await Promise.all([open(a, "r"), open(b, "r")]);
  try {
    const [sizeOne, sizeTwo] = await Promise.all([one.stat(), two.stat()]);
    if (sizeOne.size !== sizeTwo.size) return false;
    const left = Buffer.alloc(64 * 1024);
    const right = Buffer.alloc(64 * 1024);
    for (let at = 0; at < sizeOne.size; ) {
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
    await Promise.all([one.close(), two.close()]);
  }
}

/** `name` with " (moved)" before its extension, numbered when that is taken too. */
async function freeName(folder: string, name: string): Promise<string> {
  const extension = nodePath.extname(name);
  const stem = name.slice(0, name.length - extension.length);
  for (let n = 1; ; n++) {
    const free = `${stem} (moved${n === 1 ? "" : ` ${n}`})${extension}`;
    if ((await kindOf(nodePath.join(folder, free))) === "none") return free;
  }
}
