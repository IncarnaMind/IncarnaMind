/**
 * Deny rules written into `<conversation>/.qwen/settings.json` on every turn so `Allow All Edits`
 * (`auto-edit`) cannot overwrite `~/.qwen`, `~/.env`, any resolved `QWEN_HOME`, their symlink
 * targets, or `<conversation>/.qwen` (#4228).
 */
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";

const SKIP_LINK_SCAN_DIRS = new Set([
  "sessions",
  "projects",
  "tmp",
  "file-history",
  "node_modules",
]);
const MAX_LINK_SCAN_DEPTH = 3;

const qwenAbsPathPattern = (pathStr: string, globSuffix: string): string =>
  `//${pathStr.replace(/\\/g, "/").replace(/\/+$/, "").replace(/^\/+/, "")}${globSuffix}`;

const realOrParent = async (resolved: string): Promise<string> =>
  (await realpath(resolved).catch(() => null)) ??
  (await realpath(dirname(resolved))
    .then((parent) => join(parent, basename(resolved)))
    .catch(() => resolved));

/** Covers Qwen Code's bundled dotenv reader (tabs after `export`, NBSP, `QWEN_HOME:\n<dir>`). */
const lenientHomeValues = (raw: string): string[] => {
  const out: string[] = [];
  for (const m of raw.matchAll(
    /^[\s\u00a0\ufeff]*(?:export[\s\u00a0]+)?QWEN_HOME[\s\u00a0]*[:=][\s\u00a0]*(.*)$/gm,
  )) {
    let value = (m[1] ?? "").trim();
    const quoted = /^(["'`])(.*?)\1/.exec(value);
    value = quoted ? (quoted[2] ?? "") : value.replace(/\s+#.*$/, "");
    if (value) out.push(value);
  }
  return out;
};

/** Union of every `QWEN_HOME` value either of Qwen Code's home `.env` readers could accept. */
const readQwenHomesFromEnvFiles = async (home: string): Promise<string[]> => {
  const found: string[] = [];
  for (const candidate of [join(home, ".qwen", ".env"), join(home, ".env")]) {
    const raw = await readFile(candidate, "utf8").catch(() => null);
    if (raw === null) continue;
    try {
      const source = raw
        .replace(/^\uFEFF/, "")
        .replace(/^(\s*(?:export\s+)?QWEN_HOME):[^\S\r\n]+/gm, "$1=");
      const configured = parseEnv(source).QWEN_HOME;
      if (configured) found.push(configured.trim());
    } catch {
      // Match Qwen Code's quiet handling of invalid home env files.
    }
    found.push(...lenientHomeValues(raw));
  }
  return found.filter(Boolean);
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
  const addLinkTargets = async (dir: string, depth = 0): Promise<void> => {
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      const full = join(dir, name);
      const st = await lstat(full).catch(() => null);
      if (!st) continue;
      if (st.isSymbolicLink()) {
        const real = await realpath(full).catch(() => null);
        if (!real) continue;
        patterns.add(qwenAbsPathPattern(real, ""));
        patterns.add(qwenAbsPathPattern(real, "/**"));
        continue;
      }
      if (st.isDirectory() && depth < MAX_LINK_SCAN_DEPTH && !SKIP_LINK_SCAN_DIRS.has(name)) {
        await addLinkTargets(full, depth + 1);
      }
    }
  };
  const home = environment.HOME?.trim() || environment.USERPROFILE?.trim() || homedir();
  const realCwd = await realpath(cwd).catch(() => resolve(cwd));
  const defaultQwenDir = join(home, ".qwen");
  await addPath(defaultQwenDir, "/**");
  await addLinkTargets(defaultQwenDir);
  await addPath(join(home, ".env"), "");
  const qwenHomes = (
    environment.QWEN_HOME !== undefined
      ? [environment.QWEN_HOME]
      : await readQwenHomesFromEnvFiles(home)
  )
    .map((value) => value.trim())
    .filter(Boolean);
  for (const qwenHome of qwenHomes) {
    if (/^~(?:[/\\]|$)/.test(qwenHome)) {
      const segs = qwenHome
        .slice(2)
        .split(/[/\\]+/)
        .filter(Boolean);
      patterns.add(segs.length > 0 ? `~/${segs.join("/")}/**` : "~/**");
      const expanded = join(home, ...segs);
      await addPath(expanded, "/**");
      await addLinkTargets(expanded);
    } else {
      await addPath(qwenHome, "/**", realCwd);
      await addLinkTargets(resolve(realCwd, qwenHome));
    }
  }
  await addPath(join(realCwd, ".qwen"), "/**");
  return [...patterns].flatMap((pattern) => [`Edit(${pattern})`, `Write(${pattern})`]);
}
