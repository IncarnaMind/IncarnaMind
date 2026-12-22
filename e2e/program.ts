import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Where a stand-in for the User's program `name` is in `folder`: a `.cmd` on Windows, as npm installs it. */
export const programAt = (folder: string, name: string): string =>
  join(folder, process.platform === "win32" ? `${name}.cmd` : name);

/** Puts a program at `path` (`programAt`) that runs `script` with Node. */
export async function installProgram(path: string, script: string): Promise<void> {
  await writeFile(
    path,
    process.platform === "win32"
      ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
  );
  await chmod(path, 0o755);
}
