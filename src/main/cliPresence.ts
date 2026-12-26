/**
 * Local command-line AI presence and PATH resolution: combines the process PATH, the User's
 * login-shell PATH, version-manager bin folders (nvm, volta, asdf, fnm, mise, pnpm, yarn, bun),
 * and standard installer directories so installed programs are found without a restart.
 *
 * Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f032f4e586e661282b3524c8814c915),
 * licensed under the MIT License (see NOTICE):
 *   - src/main/agent-hooks/installation/local-agent-cli-presence.ts
 *   - src/shared/shell/command-resolution/node-cli-command-resolution.ts
 *   - src/shared/shell/command-resolution/nvm-version-directories.ts
 *   - src/shared/shell/command-resolution/fnm-default-alias-dirs.ts
 *   - src/shared/shell/command-resolution/system-cli-install-dirs.ts
 */
import { readdir, readFile } from "node:fs/promises";
import { delimiter, join } from "node:path";

const NVM_ALIAS_CHAIN_LIMIT = 10;
const DEFAULT_WINDOWS_EXTENSIONS = [".COM", ".EXE", ".BAT", ".CMD"];

const stripWindowsPathQuotes = (entry: string): string => entry.replace(/^"(.*)"$/, "$1");

/** Trims and unquotes a Windows PATH entry; POSIX entries are returned unchanged. */
export function normalizePathEntry(platform: NodeJS.Platform, entry: string): string {
  return platform === "win32" ? stripWindowsPathQuotes(entry.trim()).trim() : entry.trim();
}

export function envPathValue(
  env: Readonly<Record<string, string | undefined>> | undefined,
  name: string,
): string {
  if (!env) return "";
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === name.toUpperCase() && typeof value === "string") return value;
  }
  return "";
}

export function splitSearchPath(
  pathEnv: string | null | undefined,
  platform: NodeJS.Platform,
  pathDelimiter: string = platform === "win32" ? ";" : delimiter,
): string[] {
  if (!pathEnv) return [];
  return pathEnv
    .split(pathDelimiter)
    .map((entry) => normalizePathEntry(platform, entry))
    .filter(Boolean);
}

export function windowsPathExts(value: string | undefined): string[] {
  const source = value?.length ? value : DEFAULT_WINDOWS_EXTENSIONS.join(";");
  return [
    ...new Set(
      source
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => (part.startsWith(".") ? part : `.${part}`))
        .map((part) => part.toUpperCase()),
    ),
  ];
}

function parseVersionSegment(raw: string): number[] {
  return raw
    .replace(/^v/i, "")
    .split(".")
    .map((segment) => Number.parseInt(segment, 10))
    .map((segment) => (Number.isFinite(segment) ? segment : 0));
}

function compareVersionDesc(left: string, right: string): number {
  const leftParts = parseVersionSegment(left);
  const rightParts = parseVersionSegment(right);
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const delta = (rightParts[index] ?? 0) - (leftParts[index] ?? 0);
    if (delta !== 0) return delta;
  }
  return right.localeCompare(left);
}

function matchNvmVersion(token: string, installed: readonly string[]): string | null {
  if (!/^v?(0|[1-9]\d*)(\.(0|[1-9]\d*))*$/.test(token)) return null;
  const wanted = parseVersionSegment(token);
  const matches = installed.filter((entry) => {
    const parts = parseVersionSegment(entry);
    return wanted.every((segment, index) => parts[index] === segment);
  });
  return matches.sort(compareVersionDesc)[0] ?? null;
}

async function readNvmAlias(aliasPath: string): Promise<string | null> {
  if (aliasPath.includes("..")) return null;
  const text = await readFile(aliasPath, "utf8").catch(() => null);
  const value = text?.trim() ?? "";
  return value.length > 0 ? value : null;
}

async function resolveNvmDefaultVersion(
  nvmVersionsDir: string,
  installed: readonly string[],
): Promise<string | null> {
  const aliasDir = join(nvmVersionsDir, "..", "..", "alias");
  let token = await readNvmAlias(join(aliasDir, "default"));
  const seen = new Set<string>();
  for (let hop = 0; token && hop < NVM_ALIAS_CHAIN_LIMIT; hop += 1) {
    if (seen.has(token)) return null;
    seen.add(token);
    const next = await readNvmAlias(join(aliasDir, token));
    if (!next) break;
    token = next;
  }
  if (!token || token === "system" || token === "node" || token === "stable") return null;
  return matchNvmVersion(token, installed);
}

/** nvm's bin directories, default alias first. */
async function nvmVersionDirsAsync(homePath: string): Promise<string[]> {
  const nvmVersionsDir = join(homePath, ".nvm", "versions", "node");
  const dirents = await readdir(nvmVersionsDir, { withFileTypes: true }).catch(() => null);
  if (!dirents) return [];
  const installed = dirents
    .filter((each) => each.isDirectory())
    .map((each) => each.name)
    .sort(compareVersionDesc);
  if (installed.length === 0) return [];
  const preferred = await resolveNvmDefaultVersion(nvmVersionsDir, installed);
  const ordered = preferred
    ? [preferred, ...installed.filter((entry) => entry !== preferred)]
    : installed;
  return ordered.map((entry) => join(nvmVersionsDir, entry, "bin"));
}

function fnmDefaultAliasDirs(
  platform: NodeJS.Platform,
  homePath: string,
  env?: Readonly<Record<string, string | undefined>>,
): string[] {
  if (platform !== "win32") {
    return [join(homePath, ".fnm", "aliases", "default", "bin")];
  }
  const fnmDir = envPathValue(env, "FNM_DIR");
  const appData = envPathValue(env, "APPDATA") || join(homePath, "AppData", "Roaming");
  const baseDirs = fnmDir ? [fnmDir] : [join(appData, "fnm"), join(homePath, ".fnm")];
  return baseDirs.map((baseDir) => join(baseDir, "aliases", "default"));
}

function baseVersionManagerDirs(
  platform: NodeJS.Platform,
  homePath: string,
  env?: Readonly<Record<string, string | undefined>>,
): string[] {
  const dirs = [
    join(homePath, ".volta", "bin"),
    join(homePath, ".asdf", "shims"),
    ...fnmDefaultAliasDirs(platform, homePath, env),
    join(homePath, ".local", "share", "mise", "shims"),
  ];
  if (platform === "win32") {
    dirs.push(
      join(homePath, ".local", "bin"),
      join(homePath, "AppData", "Local", "Programs", "OpenAI", "Codex", "bin"),
      join(homePath, "AppData", "Local", "qwen-code", "bin"),
      join(homePath, "AppData", "Roaming", "npm"),
      join(homePath, "AppData", "Local", "pnpm"),
      join(homePath, "AppData", "Local", "Yarn", "bin"),
    );
  } else {
    dirs.push(
      join(homePath, ".local", "bin"),
      platform === "darwin"
        ? join(homePath, "Library", "pnpm")
        : join(homePath, ".local", "share", "pnpm"),
      join(homePath, ".yarn", "bin"),
    );
  }
  dirs.push(join(homePath, ".bun", "bin"));
  return dirs;
}

function systemCliInstallDirs(platform: NodeJS.Platform, homePath: string): string[] {
  if (platform === "win32") return [];
  const dirs: string[] = [];
  if (platform === "darwin") dirs.push("/opt/homebrew/bin");
  dirs.push("/usr/local/bin");
  if (platform === "linux") dirs.push("/snap/bin", "/home/linuxbrew/.linuxbrew/bin");
  dirs.push(
    "/nix/var/nix/profiles/default/bin",
    join(homePath, ".nix-profile", "bin"),
    join(homePath, ".opencode", "bin"),
    join(homePath, ".kimi-code", "bin"),
  );
  if (platform === "darwin") dirs.push("/opt/local/bin");
  return dirs;
}

/**
 * Ordered, deduplicated search folders combining the User's login-shell PATH, inherited process
 * PATH, version-manager bin directories, and standard CLI install locations.
 */
export async function cliSearchFolders(options: {
  processEnv?: Readonly<Record<string, string | undefined>>;
  shellEnv?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
  home: string;
}): Promise<string[]> {
  const platform = options.platform ?? process.platform;
  const fromShell = splitSearchPath(envPathValue(options.shellEnv, "PATH"), platform);
  const fromProcess = splitSearchPath(envPathValue(options.processEnv, "PATH"), platform);
  const nvmDirs = platform === "win32" ? [] : await nvmVersionDirsAsync(options.home);
  const vmDirs = baseVersionManagerDirs(
    platform,
    options.home,
    options.shellEnv ?? options.processEnv,
  );
  const sysDirs = systemCliInstallDirs(platform, options.home);
  return [...new Set([...fromShell, ...fromProcess, ...nvmDirs, ...vmDirs, ...sysDirs])];
}

/** Looks up CLI search folders, re-reading the login-shell environment when `refresh` is set. */
export function createCliFolderLookup(options: {
  processEnv?: Readonly<Record<string, string | undefined>>;
  shellEnv(): Promise<Readonly<Record<string, string | undefined>>>;
  refreshShellEnv(): Promise<Readonly<Record<string, string | undefined>>>;
  platform?: NodeJS.Platform;
  home(): string;
  override?: readonly string[];
}): (scan?: { refresh?: boolean }) => Promise<readonly string[]> {
  return async (scan) =>
    options.override ??
    cliSearchFolders({
      processEnv: options.processEnv,
      shellEnv: await (scan?.refresh ? options.refreshShellEnv() : options.shellEnv()),
      platform: options.platform,
      home: options.home(),
    });
}
