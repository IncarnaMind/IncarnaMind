import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { replaceFile } from "../fileNames";
import { isHeldToReplace } from "../heldFile";
import { inTurn } from "../turns";

/** Reads a settings file as UTF-8, or null when it doesn't exist yet. */
export async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Where a settings file really is: the file a link points to, so a link the User keeps (a
 * dotfiles manager's) stays a link and its target is what changes. Throws for a link to nothing,
 * which is no place to write.
 */
export async function settingsTarget(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const dangling = await lstat(path).then(
    (found) => found.isSymbolicLink(),
    () => false,
  );
  if (dangling) throw new Error("The settings file is a link to a file that isn't there.");
  return path;
}

/** The updates of each settings file waiting their turn, by where the file really is. */
const settingsTurns = new Map<string, Promise<void>>();

/**
 * One update of a settings file at a time (a set-up, an Undo, a Disconnect): the others on it wait
 * for their turn, so none reads a file another is half way through changing, or writes over what
 * it changed.
 */
export async function exclusive<T>(path: string, update: () => Promise<T>): Promise<T> {
  return inTurn(settingsTurns, await settingsTarget(path).catch(() => path), update);
}

/**
 * Replaces a settings file whole via `replaceFile`, following a link and keeping its mode.
 * Returns false (leaving the file alone) if it changed before or between rename tries.
 */
export async function tryReplace(
  path: string,
  text: string,
  expected: string | null,
): Promise<boolean> {
  const target = await settingsTarget(path);
  const mode = await stat(target).then(
    (found) => found.mode & 0o777,
    () => 0o600,
  );
  let moved = false;
  try {
    return await replaceFile(
      target,
      new TextEncoder().encode(text),
      async () => {
        const same = (await readText(path)) === expected;
        if (!same) moved = true;
        return same;
      },
      mode,
    );
  } catch (error) {
    if (moved && isHeldToReplace(error)) return false;
    throw error;
  }
}
