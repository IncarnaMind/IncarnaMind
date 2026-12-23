import { lstatSync } from "node:fs";
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

/** Copies a directory tree while skipping Unix domain sockets (e.g. an unclosed `agents.sock` after SIGKILL). */
export async function copyTree(from: string, to: string): Promise<void> {
  await cp(from, to, {
    recursive: true,
    // A file that looks changed since would be read as the User's edit of it.
    preserveTimestamps: true,
    filter: (src) => !lstatSync(src).isSocket(),
  });
}

/**
 * Puts a kept profile back at the path the earlier version used, which its database names:
 * emptied first, never removed, as it may be a disk mounted there.
 */
export async function restore(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(to))
    await rm(join(to, entry), { recursive: true, force: true });
  await copyTree(from, to);
}
