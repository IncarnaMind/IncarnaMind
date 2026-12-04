import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from "node:fs/promises";
import { join } from "node:path";

export type ManagedSettingsCheck =
  | { kind: "none" }
  | { kind: "allow"; hasMcpAllowed: boolean }
  | { kind: "blocked"; reason: string };

type AllowedLeaf = "boolean" | "string" | "string[]";
type AllowedSchema = AllowedLeaf | { readonly [key: string]: AllowedSchema };

/**
 * Exhaustive allowlist of machine-level system settings keys proven unable to add a tool, command,
 * hook, server, or extension during a sealed background Check (#4049, ADR-0037). Every other key
 * (including `tools`, `hooks`, `hooksConfig`, `mcpServers`, `extensions`, `skills`, `context`,
 * `experimental`, `admin`, and any future unknown key) fails closed to Note conversations only.
 */
export const MANAGED_SETTINGS_ALLOWLIST = {
  $schema: "string",
  mcp: {
    enabled: "boolean",
    allowed: "string[]",
    excluded: "string[]",
  },
  privacy: {
    usageStatisticsEnabled: "boolean",
  },
  telemetry: {
    enabled: "boolean",
    logPrompts: "boolean",
  },
  general: {
    enableAutoUpdate: "boolean",
    disableAutoUpdate: "boolean",
  },
  security: {
    auth: {
      selectedType: "string",
      enforcedType: "string",
    },
    folderTrust: {
      enabled: "boolean",
    },
  },
  model: {
    name: "string",
    catalogRefresh: "boolean",
  },
  ui: {
    theme: "string",
    hideBanner: "boolean",
    hideTips: "boolean",
  },
} as const satisfies { readonly [key: string]: AllowedSchema };

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function validateAgainstAllowlist(
  value: unknown,
  schema: AllowedSchema,
  path: string,
): string | null {
  if (schema === "boolean") {
    return typeof value === "boolean" ? null : `system settings ${path} is not a boolean`;
  }
  if (schema === "string") {
    return typeof value === "string" ? null : `system settings ${path} is not a string`;
  }
  if (schema === "string[]") {
    return Array.isArray(value) && value.every((each) => typeof each === "string")
      ? null
      : `system settings ${path} is not a string array`;
  }
  if (!isPlainObject(value)) {
    return `system settings ${path || "root"} is not a JSON object`;
  }
  for (const [key, child] of Object.entries(value)) {
    const childPath = path === "" ? key : `${path}.${key}`;
    if (!Object.hasOwn(schema, key)) {
      return `system settings sets unallowlisted key ${childPath}`;
    }
    const childSchema = schema[key];
    if (childSchema === undefined) {
      return `system settings sets unallowlisted key ${childPath}`;
    }
    const invalid = validateAgainstAllowlist(child, childSchema, childPath);
    if (invalid !== null) return invalid;
  }
  return null;
}

/**
 * Reads an existing managed system settings file (if present) without modifying or replacing it.
 * Fails closed (`blocked`) when the file cannot be read or parsed, contains any key outside
 * `MANAGED_SETTINGS_ALLOWLIST`, or disables/excludes `serverName` via `mcp`.
 */
export async function inspectManagedSystemSettings(
  filePath: string,
  serverName: string,
): Promise<ManagedSettingsCheck> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error: unknown) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "none" };
    return { kind: "blocked", reason: `unreadable system settings (${code || "error"})` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "blocked", reason: "invalid system settings JSON" };
  }
  const invalid = validateAgainstAllowlist(parsed, MANAGED_SETTINGS_ALLOWLIST, "");
  if (invalid !== null) {
    return { kind: "blocked", reason: invalid };
  }
  if (!isPlainObject(parsed)) {
    return { kind: "blocked", reason: "system settings is not a JSON object" };
  }
  const privacy = isPlainObject(parsed.privacy) ? parsed.privacy : null;
  if (privacy?.usageStatisticsEnabled === true) {
    return { kind: "blocked", reason: "system settings enables usage statistics" };
  }
  const telemetry = isPlainObject(parsed.telemetry) ? parsed.telemetry : null;
  if (telemetry?.enabled === true) {
    return { kind: "blocked", reason: "system settings enables telemetry" };
  }
  const model = isPlainObject(parsed.model) ? parsed.model : null;
  if (model?.catalogRefresh === true) {
    return { kind: "blocked", reason: "system settings enables model catalog refresh" };
  }
  const general = isPlainObject(parsed.general) ? parsed.general : null;
  if (general?.enableAutoUpdate === true || general?.disableAutoUpdate === false) {
    return { kind: "blocked", reason: "system settings enables auto-update" };
  }
  const mcp = isPlainObject(parsed.mcp) ? parsed.mcp : null;
  if (mcp) {
    if (mcp.enabled === false) {
      return { kind: "blocked", reason: "system settings disables MCP" };
    }
    if (Array.isArray(mcp.excluded)) {
      const excluded = mcp.excluded.filter((each): each is string => typeof each === "string");
      if (excluded.includes("*") || excluded.includes(serverName)) {
        return { kind: "blocked", reason: `system settings excludes ${serverName}` };
      }
    }
    if (Array.isArray(mcp.allowed)) {
      const allowed = mcp.allowed.filter((each): each is string => typeof each === "string");
      if (!allowed.includes("*") && !allowed.includes(serverName)) {
        return { kind: "blocked", reason: `system settings mcp.allowed omits ${serverName}` };
      }
      return { kind: "allow", hasMcpAllowed: true };
    }
  }
  return { kind: "allow", hasMcpAllowed: false };
}

/**
 * Inspects every machine-level managed scope (e.g. both `settings.json` and `system-defaults.json`)
 * through one shared gate so eligibility checks and launch checks agree (#4049, ADR-0037).
 */
export async function inspectManagedSystemScopes(
  filePaths: readonly string[],
  serverName: string,
): Promise<ManagedSettingsCheck> {
  let seenAny = false;
  let hasMcpAllowed = false;
  for (const filePath of new Set(filePaths)) {
    const checked = await inspectManagedSystemSettings(filePath, serverName);
    if (checked.kind === "blocked") return checked;
    if (checked.kind === "allow") {
      seenAny = true;
      hasMcpAllowed = hasMcpAllowed || checked.hasMcpAllowed;
    }
  }
  return seenAny ? { kind: "allow", hasMcpAllowed } : { kind: "none" };
}

export type SafeSettingsWriteResult = { ok: true } | { ok: false; reason: string };

const errorCode = (error: unknown): string =>
  error instanceof Error && "code" in error ? String(error.code) : "";

/**
 * Safely replaces `<cwd>/<subdir>/<filename>` without ever following symlinks: verifies the real
 * path of `cwd`, refuses symlinks or non-directories at `<subdir>`, verifies `<subdir>` resolves
 * strictly inside `cwd`, refuses symlinks or non-regular files at `<filename>`, writes an
 * exclusive temporary file (`O_CREAT | O_EXCL | O_NOFOLLOW`, `0o600`), and renames it into place.
 */
export async function replaceWorkspaceSettingsFile(
  cwd: string,
  subdir: string,
  filename: string,
  content: string,
): Promise<SafeSettingsWriteResult> {
  let realCwd: string;
  try {
    realCwd = await realpath(cwd);
    const cwdStat = await lstat(realCwd);
    if (!cwdStat.isDirectory()) return { ok: false, reason: "workspace is not a directory" };
  } catch (error: unknown) {
    return { ok: false, reason: `unreadable workspace (${errorCode(error) || "error"})` };
  }

  const dir = join(realCwd, subdir);
  try {
    const dirStat = await lstat(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return { ok: false, reason: `${subdir} is a symlink or not a directory` };
    }
  } catch (error: unknown) {
    if (errorCode(error) !== "ENOENT") {
      return { ok: false, reason: `could not inspect ${subdir} (${errorCode(error) || "error"})` };
    }
    try {
      await mkdir(dir, { mode: 0o700 });
    } catch (mkdirError: unknown) {
      if (errorCode(mkdirError) !== "EEXIST") {
        return {
          ok: false,
          reason: `could not create ${subdir} (${errorCode(mkdirError) || "error"})`,
        };
      }
    }
  }

  let realDir: string;
  try {
    const dirStat = await lstat(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return { ok: false, reason: `${subdir} is a symlink or not a directory` };
    }
    realDir = await realpath(dir);
    if (realDir !== dir) {
      return { ok: false, reason: `${subdir} resolved outside workspace` };
    }
  } catch (error: unknown) {
    return { ok: false, reason: `could not verify ${subdir} (${errorCode(error) || "error"})` };
  }

  const target = join(realDir, filename);
  try {
    const targetStat = await lstat(target);
    if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
      return { ok: false, reason: `${subdir}/${filename} is a symlink or not a regular file` };
    }
  } catch (error: unknown) {
    if (errorCode(error) !== "ENOENT") {
      return {
        ok: false,
        reason: `could not inspect ${subdir}/${filename} (${errorCode(error) || "error"})`,
      };
    }
  }

  const tempPath = join(realDir, `.${filename}.${randomBytes(8).toString("hex")}.tmp`);
  const flags =
    fsConstants.O_WRONLY |
    fsConstants.O_CREAT |
    fsConstants.O_EXCL |
    (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0);
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(tempPath, flags, 0o600);
    await handle.writeFile(content, "utf8");
    await handle.close();
    handle = null;
    await rename(tempPath, target);
    return { ok: true };
  } catch (error: unknown) {
    if (handle !== null) await handle.close().catch(() => {});
    await unlink(tempPath).catch(() => {});
    return {
      ok: false,
      reason: `could not replace ${subdir}/${filename} (${errorCode(error) || "error"})`,
    };
  }
}

/** Delivers multi-line Note instructions in the first JSON-RPC prompt rather than on argv. */
export function formatAcpFirstPrompt(instructions: string, prompt: string): string {
  const trimmed = instructions.trim();
  if (trimmed === "") return prompt;
  return `<instructions>\n${trimmed}\n</instructions>\n\n${prompt}`;
}

const STRICT_SEMVER = /^(\d+\.\d+\.\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export interface WholeSemverOptions {
  /** Allowed program-name prefixes before the version token; omitted allows any single token prefix. */
  prefixes?: readonly string[];
  /** Optional trailing label separated from the version by whitespace (e.g. `"(Claude Code)"`). */
  suffix?: string;
}

/**
 * Parses a whole semver token from `--version` stdout: the whole trimmed output must be the
 * version (with an optional allowed prefix or suffix), rejecting multi-line output and non-semver
 * suffixes such as `"0.71.1.4"`, `"0.71.1~rc1"`, or `"0.29.1\nextra"`.
 */
export function parseWholeSemver(
  stdout: string,
  options: WholeSemverOptions = {},
): { version: string; core: string; prerelease: boolean } | null {
  const trimmed = stdout.trim();
  if (trimmed === "" || /[\r\n]/.test(trimmed)) return null;
  let body = trimmed;
  if (
    options.suffix !== undefined &&
    body.endsWith(options.suffix) &&
    /\s/.test(body.charAt(body.length - options.suffix.length - 1))
  ) {
    body = body.slice(0, -options.suffix.length).trimEnd();
  }
  const tokens = body.split(/\s+/);
  let candidate: string | undefined;
  if (tokens.length === 1) {
    candidate = tokens[0];
  } else if (
    tokens.length === 2 &&
    (options.prefixes === undefined || options.prefixes.includes(tokens[0] ?? ""))
  ) {
    candidate = tokens[1];
  }
  if (!candidate) return null;
  const stripped = candidate.startsWith("v") ? candidate.slice(1) : candidate;
  const match = STRICT_SEMVER.exec(stripped);
  if (!match?.[1]) return null;
  return { version: stripped, core: match[1], prerelease: match[2] !== undefined };
}

/**
 * Environment variables confining a child ACP process's home, XDG folders, and temporary writes
 * strictly inside a per-run scratch folder (#4049, ADR-0037).
 */
export function isolatedHomeEnv(homeDir: string, tmpDir: string): Record<string, string> {
  return {
    HOME: homeDir,
    USERPROFILE: homeDir,
    TMPDIR: tmpDir,
    TMP: tmpDir,
    TEMP: tmpDir,
    XDG_CONFIG_HOME: join(homeDir, ".config"),
    XDG_CACHE_HOME: join(homeDir, ".cache"),
    XDG_DATA_HOME: join(homeDir, ".local", "share"),
    XDG_STATE_HOME: join(homeDir, ".local", "state"),
  };
}
