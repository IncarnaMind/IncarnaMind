/**
 * Removes orphaned per-run ACP scratch folders whose owning process has exited.
 */
import { lstat, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const errorCode = (error: unknown) =>
  error instanceof Error && "code" in error ? String(error.code) : "unknown";

const alive = (pid: number) => {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
};

const lstatOrNull = (path: string, agent: string) =>
  lstat(path).catch((error: unknown) => {
    if (errorCode(error) !== "ENOENT") {
      console.warn(`Could not look at ${path} left by the ${agent} run:`, errorCode(error));
    }
    return null;
  });

/** Removes per-run scratch folders whose owning process is gone. */
export async function sweepAcpRuns(
  prefix: string,
  mark: string,
  agent: string,
  folder = tmpdir(),
): Promise<void> {
  const names = await readdir(folder).catch((error: unknown) => {
    if (errorCode(error) !== "ENOENT") {
      console.warn(`Could not look for ${agent} runs left in ${folder}:`, errorCode(error));
    }
    return [];
  });
  await Promise.all(
    names.map(async (name) => {
      if (!name.startsWith(prefix)) return;
      const pidPart = name.slice(prefix.length).split("-")[0] ?? "";
      if (!/^\d+$/.test(pidPart)) return;
      const pid = Number(pidPart);
      if (!Number.isSafeInteger(pid) || pid <= 0 || alive(pid)) return;
      const entryPath = join(folder, name);
      const dirStat = await lstatOrNull(entryPath, agent);
      if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;
      const markStat = await lstatOrNull(join(entryPath, mark), agent);
      if (!markStat || markStat.isSymbolicLink() || !markStat.isFile()) return;
      await rm(entryPath, { recursive: true, force: true, maxRetries: 3 }).catch((error: unknown) =>
        console.warn(`Could not remove ${entryPath} left by the ${agent} run:`, errorCode(error)),
      );
    }),
  );
}
