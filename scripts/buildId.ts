/**
 * What a build tells its main process of itself (src/main/buildIdentity.ts): the commit it was
 * built from, where it is a git checkout, and when, as "1a2b3c4.20261201T101500Z"; nothing else of
 * the machine. The build runs it (electron.vite.config.ts).
 */
import { execFileSync } from "node:child_process";

export function buildId(folder: string, at: Date = new Date()): string {
  const time = at.toISOString().replace(/[-:]|\.\d+/g, "");
  let commit: string;
  try {
    commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: folder,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    // A build from a folder that isn't a git checkout, as an unpacked source archive, is known by its time.
    console.warn(
      `The build's identity has no commit: ${error instanceof Error ? error.message : String(error)}`,
    );
    return time;
  }
  return `${commit}.${time}`;
}
