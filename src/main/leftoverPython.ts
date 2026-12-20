import { lstat, readdir, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "../core/logger";

const PYTHON_RUNTIME_FOLDER = /^python-[0-9a-f]+$/i;

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Removes retired downloaded Python runtimes (`<dataDir>/runtimes/python-<hex>/`, #4689)
 * once at startup, then removes `runtimes/` if left empty. Never follows symlinks out of
 * `dataDir`, touches nothing else, and logs any failure without throwing.
 */
export async function removeLeftoverPython(dataDir: string, log: Logger): Promise<void> {
  const runtimesDir = join(dataDir, "runtimes");
  let runtimesStat: Awaited<ReturnType<typeof lstat>>;
  try {
    runtimesStat = await lstat(runtimesDir);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    log.warn("leftoverPython.statFailed", { path: runtimesDir, error: errorMessage(error) });
    return;
  }
  if (runtimesStat.isSymbolicLink() || !runtimesStat.isDirectory()) return;

  let names: string[];
  try {
    names = await readdir(runtimesDir);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    log.warn("leftoverPython.readFailed", { path: runtimesDir, error: errorMessage(error) });
    return;
  }

  let removedAny = false;
  for (const name of names) {
    if (!PYTHON_RUNTIME_FOLDER.test(name)) continue;
    const folder = join(runtimesDir, name);
    let stat: Awaited<ReturnType<typeof lstat>>;
    try {
      stat = await lstat(folder);
    } catch (error) {
      if (errorCode(error) === "ENOENT") continue;
      log.warn("leftoverPython.statFailed", { path: folder, error: errorMessage(error) });
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
    try {
      await rm(folder, { recursive: true, maxRetries: 2 });
      removedAny = true;
    } catch (error) {
      if (errorCode(error) === "ENOENT") continue;
      log.warn("leftoverPython.removeFailed", { path: folder, error: errorMessage(error) });
    }
  }

  if (!removedAny && names.length > 0) return;
  try {
    await rmdir(runtimesDir);
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTEMPTY" || code === "EEXIST") return;
    log.warn("leftoverPython.removeDirFailed", { path: runtimesDir, error: errorMessage(error) });
  }
}

export function scheduleLeftoverPythonCleanup(dataDir: string, log: Logger): void {
  const timer = setTimeout(() => {
    void removeLeftoverPython(dataDir, log);
  }, 0);
  timer.unref?.();
}
