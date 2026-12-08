/**
 * Deny rules written into `<conversation>/.qwen/settings.json` on every turn so `Allow All Edits`
 * (`auto-edit`) cannot overwrite `~/.qwen`, `~/.env`, the resolved `QWEN_HOME`, or
 * `<conversation>/.qwen` (#4228).
 */
import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";

const qwenAbsPathPattern = (pathStr: string, globSuffix: string): string =>
  `//${pathStr.replace(/\\/g, "/").replace(/\/+$/, "").replace(/^\/+/, "")}${globSuffix}`;

const realOrParent = async (resolved: string): Promise<string> =>
  (await realpath(resolved).catch(() => null)) ??
  (await realpath(dirname(resolved))
    .then((parent) => join(parent, basename(resolved)))
    .catch(() => resolved));

/** Matches Qwen Code's `preResolveQwenHome`: reads `QWEN_HOME` from `~/.qwen/.env`, then `~/.env`. */
const readQwenHomeFromEnvFiles = async (home: string): Promise<string | undefined> => {
  for (const candidate of [join(home, ".qwen", ".env"), join(home, ".env")]) {
    const raw = await readFile(candidate, "utf8").catch(() => null);
    if (raw === null) continue;
    try {
      const source = raw
        .replace(/^\uFEFF/, "")
        .replace(/^(\s*(?:export\s+)?QWEN_HOME):[^\S\r\n]+/gm, "$1=");
      const configured = parseEnv(source).QWEN_HOME;
      if (configured) return configured.trim() || undefined;
    } catch {
      // Match Qwen Code's quiet handling of invalid home env files.
    }
  }
  return undefined;
};

export async function qwenProtectedSettingsDenyRules(
  cwd: string,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<string[]> {
  const patterns = new Set<string>(["~/.qwen/**", "~/.env", ".qwen/**"]);
  const addPath = async (target: string | undefined, globSuffix: string, base?: string) => {
    const trimmed = target?.trim();
    if (!trimmed) return;
    const resolved = base ? resolve(base, trimmed) : resolve(trimmed);
    patterns.add(qwenAbsPathPattern(resolved, globSuffix));
    const real = await realOrParent(resolved);
    if (real !== resolved) patterns.add(qwenAbsPathPattern(real, globSuffix));
  };
  const home = environment.HOME?.trim() || environment.USERPROFILE?.trim() || homedir();
  const realCwd = await realpath(cwd).catch(() => resolve(cwd));
  await addPath(join(home, ".qwen"), "/**");
  await addPath(join(home, ".env"), "");
  const qwenHome = (
    environment.QWEN_HOME !== undefined
      ? environment.QWEN_HOME
      : ((await readQwenHomeFromEnvFiles(home)) ?? "")
  ).trim();
  if (qwenHome) {
    if (/^~(?:[/\\]|$)/.test(qwenHome)) {
      const segs = qwenHome
        .slice(2)
        .split(/[/\\]+/)
        .filter(Boolean);
      patterns.add(segs.length > 0 ? `~/${segs.join("/")}/**` : "~/**");
      await addPath(join(home, ...segs), "/**");
    } else {
      await addPath(qwenHome, "/**", realCwd);
    }
  }
  await addPath(join(realCwd, ".qwen"), "/**");
  return [...patterns].flatMap((pattern) => [`Edit(${pattern})`, `Write(${pattern})`]);
}
