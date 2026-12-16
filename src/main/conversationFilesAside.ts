import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, realpath, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "../core/adapters";
import { foldFileKey } from "../core/agents/conversationFilesPaths";
import { errorCode, isStrictlyInside } from "./conversationFilesIo";

/**
 * Where copies taken out of a program's reach wait to be deleted (#4392): inside the conversations
 * root, which no program is given, and on the same volume as every conversation folder in it, so
 * getting there is one rename and never a copy. The data folder may sit on another volume.
 */
export const REMOVING_DIR = ".removing";

/**
 * A folder of copies that all go is renamed aside from this many copies up; below it they are
 * deleted one by one, so taking one Document away costs what it did (#4392).
 */
export const MOVE_ASIDE_MIN_FILES = 2;

export interface AsideBin {
  /**
   * Takes `target`, a folder strictly inside `root`, out of every program's reach in one rename
   * and deletes it in the background. False when it stays where it was: the caller removes it in
   * place.
   */
  moveAside(target: string, root: string): Promise<boolean>;
  /** Deletes what an earlier run moved aside and did not finish deleting. */
  finish(root: string): Promise<void>;
  /** Settles once every deletion started so far has ended. */
  settled(): Promise<void>;
}

export function createAsideBin(deps?: {
  /** Deletes one moved-aside folder; tests hold it to stand for a quit before the deletion. */
  readonly remove?: ((path: string) => Promise<void>) | undefined;
  readonly log?: Logger | undefined;
}): AsideBin {
  const remove =
    deps?.remove ?? ((path: string) => rm(path, { recursive: true, force: true, maxRetries: 3 }));
  const running = new Map<string, Promise<void>>();
  const bins = new Map<string, Promise<string | null>>();

  const track = (path: string) => {
    if (running.has(path)) return;
    const task = remove(path).catch((error: unknown) => {
      // Left for the next start's sweep; the text is already out of every program's reach.
      deps?.log?.warn("agents.conversationFiles.asideDeleteFailed", { error: errorCode(error) });
    });
    running.set(path, task);
    void task.finally(() => running.delete(path));
  };

  const settled = async () => {
    while (running.size > 0) await Promise.all([...running.values()]);
  };

  const verifiedBin = async (root: string, create: boolean): Promise<string | null> => {
    const realRoot = await realpath(root);
    const bin = join(root, REMOVING_DIR);
    if (create) {
      await mkdir(bin, { mode: 0o700 }).catch((error: unknown) => {
        if (errorCode(error) !== "EEXIST") throw error;
      });
    }
    const info = await lstat(bin);
    if (info.isSymbolicLink() || !info.isDirectory()) return null;
    const realBin = await realpath(bin);
    return isStrictlyInside(realRoot, realBin) ? bin : null;
  };

  const binOf = (root: string): Promise<string | null> => {
    let known = bins.get(root);
    if (!known) {
      known = verifiedBin(root, true).catch(() => null);
      bins.set(root, known);
    }
    return known;
  };

  return {
    async moveAside(target, root) {
      const bin = await binOf(root);
      if (!bin) {
        bins.delete(root);
        return false;
      }
      const moved = join(bin, randomUUID());
      try {
        await rename(target, moved);
      } catch (error: unknown) {
        const code = errorCode(error);
        if (code === "ENOENT") {
          // The bin itself may have been deleted by hand; the next move makes it again.
          bins.delete(root);
          return (await lstat(target).catch(() => null)) === null;
        }
        // EXDEV: the folder is on another volume; EPERM, EBUSY, EACCES: Windows refuses to
        // rename a folder while a program holds a file in it open.
        deps?.log?.warn("agents.conversationFiles.moveAsideFailed", { error: code });
        return false;
      }
      track(moved);
      return true;
    },

    async finish(root) {
      const bin = await verifiedBin(root, false).catch(() => null);
      if (!bin) return;
      for (const name of await readdir(bin).catch(() => [])) track(join(bin, name));
      await settled();
    },

    settled,
  };
}

/**
 * The folders under a conversation's library that hold only copies going away, at least `min` of
 * them each, outermost first: kept copies and listings still to be written keep their folders.
 * Paths are compared folded, as a case-insensitive disk sees them.
 */
export function foldersToMoveAside(
  gone: readonly string[],
  kept: Iterable<string>,
  min = MOVE_ASIDE_MIN_FILES,
): string[] {
  const keptDirs = new Set<string>();
  for (const rel of kept) {
    for (const dir of ancestorsOf(foldFileKey(rel))) keptDirs.add(dir);
  }
  const counts = new Map<string, { readonly dir: string; count: number }>();
  for (const rel of gone) {
    const parts = rel.split("/");
    for (let depth = 1; depth < parts.length; depth += 1) {
      const dir = parts.slice(0, depth).join("/");
      const folded = foldFileKey(dir);
      if (keptDirs.has(folded)) continue;
      const seen = counts.get(folded);
      if (seen) seen.count += 1;
      else counts.set(folded, { dir, count: 1 });
    }
  }
  const chosen: string[] = [];
  const chosenFolded: string[] = [];
  const byDepth = [...counts.entries()].sort(
    ([a], [b]) => a.split("/").length - b.split("/").length,
  );
  for (const [folded, { dir, count }] of byDepth) {
    if (count < min) continue;
    if (chosenFolded.some((outer) => folded.startsWith(`${outer}/`))) continue;
    chosen.push(dir);
    chosenFolded.push(folded);
  }
  return chosen;
}

function ancestorsOf(rel: string): string[] {
  const parts = rel.split("/");
  return parts.slice(0, -1).map((_, at) => parts.slice(0, at + 1).join("/"));
}

/**
 * True when `dir`, the library's `relDir`, holds nothing but copies in `gone`: a file of the
 * User's or a program's put among them keeps the folder in place (#4392).
 */
export async function holdsOnly(
  dir: string,
  relDir: string,
  gone: ReadonlySet<string>,
): Promise<boolean> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!entries) return false;
  for (const entry of entries) {
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!(await holdsOnly(join(dir, entry.name), rel, gone))) return false;
    } else if (!gone.has(rel)) {
      return false;
    }
  }
  return true;
}
