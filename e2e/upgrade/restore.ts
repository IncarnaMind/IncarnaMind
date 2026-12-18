import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

/**
 * Puts a kept profile back at the path the earlier version used, which its database names:
 * emptied first, never removed, as it may be a disk mounted there.
 */
export async function restore(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(to))
    await rm(join(to, entry), { recursive: true, force: true });
  await cp(from, to, { recursive: true });
}
