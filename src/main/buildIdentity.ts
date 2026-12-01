import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** Replaced at build time (electron.vite.config.ts, scripts/buildId.ts); undefined where nothing builds the code, as in tests. */
declare const __BUILD_ID__: string | undefined;

/**
 * This build's identity (`CoreAdapters.build`): its version, and the commit and time of its build,
 * since builds of one version, a release's too, may hold other code (#3986). Run from its folder, it
 * also gives each of its main-process files' name, size and time: `electron-vite dev --watch` builds
 * them again on a change, and keeps its build's time.
 */
export function buildIdentity(version: string, packaged: boolean, mainFolder: string): string {
  const built = `${version}+${typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "unbuilt"}`;
  if (packaged) return built;
  const files = createHash("sha256");
  for (const name of readdirSync(mainFolder, { recursive: true, encoding: "utf8" }).sort()) {
    const file = statSync(join(mainFolder, name));
    if (file.isFile()) files.update(`${name}\0${file.size}\0${file.mtimeMs}\n`);
  }
  return `${built}.${files.digest("base64url").slice(0, 16)}`;
}
