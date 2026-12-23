import { constants } from "node:fs";
import { access, mkdir, realpath, stat } from "node:fs/promises";
import type { OutputFolderProblem } from "./api";
import { InvalidInputError } from "./errors";

/** A folder's real path, links followed; throws if it isn't a folder. */
export async function realFolder(path: string): Promise<string> {
  const real = await realpath(path);
  if (!(await stat(real)).isDirectory())
    throw new InvalidInputError({ key: "error.path.notFolder" });
  return real;
}

export const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;
export const isGone = (error: unknown) => codeOf(error) === "ENOENT";
export const isRefused = (error: unknown) =>
  ["EACCES", "EPERM", "EROFS"].includes(codeOf(error) ?? "");

/**
 * The default Output location, made with the folders above it if need be, or
 * why it can't take new files.
 */
export async function usableDefault(
  folder: string,
): Promise<{ ok: true; real: string } | { ok: false; reason: OutputFolderProblem }> {
  try {
    await mkdir(folder, { recursive: true });
    const real = await realpath(folder);
    await access(real, constants.W_OK);
    return { ok: true, real };
  } catch (error) {
    if (isRefused(error)) return { ok: false, reason: "not-writable" };
    // A file where a folder on the way should be.
    if (["EEXIST", "ENOTDIR", "ENOENT"].includes(codeOf(error) ?? "")) {
      return { ok: false, reason: "missing" };
    }
    throw error;
  }
}
