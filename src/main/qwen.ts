/**
 * The User's own Qwen Code CLI for Note conversations and version-gated sealed background Checks
 * (#4049, ADR-0026, ADR-0032, ADR-0034): finding `qwen`, checking `--version >= 0.29.1`, probing
 * `qwen --acp` `initialize`, and gating sealed Checks strictly on versions whose full built-in
 * tool list has been verified (`--safe-mode` ignores `--core-tools`, so unknown future versions
 * fall back to Note conversations only and never run an unverified denylist).
 */
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { OwnAiStatus } from "../core/adapters";
import { probeAcp } from "./acpAdapter";
import {
  inspectManagedSystemScopes,
  isolatedHomeEnv,
  type ManagedSettingsCheck,
  parseWholeSemver,
} from "./acpManagedSettings";
import { buildSealedCheckEnv, findOnPath, older, processes, short } from "./agentCommand";
import { isRunnableFile } from "./claudeBinary";

/** Lowest Qwen Code version probed with ACP v1 and `--disable-mcp-server`. */
export const LOWEST_QWEN = "0.29.1";

/**
 * Exact Qwen Code versions whose complete built-in tool registry has been read and matched against
 * `QWEN_BUILTIN_TOOLS`. Any version outside this set runs Note conversations only (never a sealed
 * background Check), so a future release adding a built-in tool never opens a hole.
 */
export const QWEN_SEALED_CHECK_VERSIONS: ReadonlySet<string> = new Set(["0.29.1"]);

/**
 * Every built-in tool in Qwen Code 0.29.1 (`ToolNames`), excluded alongside `--safe-mode` and
 * `--allowed-mcp-server-names incarnamind-note` during a sealed Check.
 */
export const QWEN_BUILTIN_TOOLS: readonly string[] = [
  "exec",
  "edit",
  "write_file",
  "read_file",
  "zoom_image",
  "grep_search",
  "glob",
  "run_shell_command",
  "todo_write",
  "save_memory",
  "manage_memory",
  "search_memory",
  "agent",
  "skill",
  "exit_plan_mode",
  "enter_plan_mode",
  "web_fetch",
  "web_search",
  "image_gen",
  "list_directory",
  "lsp",
  "ask_user_question",
  "cron_create",
  "cron_list",
  "cron_delete",
  "autofix_pr",
  "loop_wakeup",
  "create_sub_session",
  "list_agents",
  "task_stop",
  "task_create",
  "task_update",
  "task_list",
  "team_create",
  "team_delete",
  "team_plan_approval",
  "request_shutdown",
  "send_message",
  "structured_output",
  "monitor",
  "notebook_edit",
  "tool_call",
  "tool_search",
  "read_mcp_resource",
  "advisor",
  "enter_worktree",
  "exit_worktree",
  "workflow",
  "artifact",
  "record_artifact",
  "record_source",
  "report_findings",
  "get_goal",
  "update_goal",
  "omni_downsample_image",
  "omni_downscale_video",
  "omni_downsample_audio",
  "omni_extract_keyframes",
  "omni_extract_audio",
  "omni_clip_video",
  "omni_convert_image",
  "omni_transcribe_audio",
  "omni_clip_image",
  "omni_clip_audio",
  "omni_caption_image",
  "omni_caption_audio",
  "omni_ocr_image",
  "omni_understand_video_segments",
  "omni_recall_media_memory",
  "propose_goal",
  "display_image",
];

/** Extracts every string value from `var ToolNames={...}` in a Qwen Code bundle chunk. */
export function extractQwenToolNames(source: string): string[] {
  const match = /\bvar\s+ToolNames\s*=\s*\{([^}]*)\}/.exec(source);
  if (!match?.[1]) return [];
  const names: string[] = [];
  for (const entry of match[1].matchAll(/:\s*"([^"]+)"/g)) {
    if (entry[1]) names.push(entry[1]);
  }
  return names;
}

function hasEnvValue(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: NodeJS.Platform,
): boolean {
  const exact = environment[name];
  if (typeof exact === "string" && exact !== "") return true;
  if (platform !== "win32") return false;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(environment)) {
    if (key.toLowerCase() === lower && typeof value === "string" && value !== "") {
      return true;
    }
  }
  return false;
}

/**
 * Credential environment variables a sealed Qwen Code background Check may copy from the User's
 * login shell (ADR-0037). Nothing else from the login shell enters a sealed run besides
 * `SEALED_CHECK_BASE_ENV_KEYS`.
 */
export const QWEN_SEALED_CHECK_CREDENTIAL_ENV: readonly string[] = [
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_MODEL",
  "QWEN_MODEL",
];

/** Default machine-level Qwen Code system settings file by platform. */
export function defaultQwenSystemSettingsPath(
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "darwin") return "/Library/Application Support/QwenCode/settings.json";
  if (platform === "win32") return "C:\\ProgramData\\qwen-code\\settings.json";
  return "/etc/qwen-code/settings.json";
}

/** Default machine-level Qwen Code system defaults file by platform. */
export function defaultQwenSystemDefaultsPath(
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "darwin") return "/Library/Application Support/QwenCode/system-defaults.json";
  if (platform === "win32") return "C:\\ProgramData\\qwen-code\\system-defaults.json";
  return "/etc/qwen-code/system-defaults.json";
}

/**
 * Whether the login shell sets `QWEN_CODE_SYSTEM_SETTINGS_PATH` or
 * `QWEN_CODE_SYSTEM_DEFAULTS_PATH` (case-insensitively on Windows). Either override blocks sealed
 * background Checks on this computer with no path derivation (ADR-0037).
 */
export function hasQwenSystemSettingsEnvOverride(
  environment: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return (
    hasEnvValue(environment, "QWEN_CODE_SYSTEM_SETTINGS_PATH", platform) ||
    hasEnvValue(environment, "QWEN_CODE_SYSTEM_DEFAULTS_PATH", platform)
  );
}

/**
 * Shared managed-settings gate for both Settings eligibility and sealed Check launch (ADR-0037).
 * Blocks immediately when the login shell sets either system-settings override env variable;
 * otherwise inspects the platform's default managed files read-only without ever writing them.
 */
export async function inspectQwenManagedSettings(
  environment: Readonly<Record<string, string | undefined>>,
  serverName: string,
  options: {
    platform?: NodeJS.Platform;
    systemSettingsPath?: string;
    systemDefaultsPath?: string;
  } = {},
): Promise<ManagedSettingsCheck> {
  const platform = options.platform ?? process.platform;
  if (hasQwenSystemSettingsEnvOverride(environment, platform)) {
    return {
      kind: "blocked",
      reason: "login shell sets QWEN_CODE_SYSTEM_SETTINGS_PATH or QWEN_CODE_SYSTEM_DEFAULTS_PATH",
    };
  }
  const paths = [
    options.systemSettingsPath ?? defaultQwenSystemSettingsPath(platform),
    options.systemDefaultsPath ?? defaultQwenSystemDefaultsPath(platform),
  ];
  return inspectManagedSystemScopes(paths, serverName);
}

/** Allowlisted environment shared by Qwen Code's version check, ACP probe, and sealed Check. */
export function buildQwenSealedEnv(
  environment: Readonly<Record<string, string | undefined>>,
  scratchHome: string,
  scratchTmp: string,
  scratchQwenDir: string,
  extra?: Readonly<Record<string, string>>,
): Record<string, string> {
  return buildSealedCheckEnv(environment, {
    extraAllowed: QWEN_SEALED_CHECK_CREDENTIAL_ENV,
    overrides: {
      ...isolatedHomeEnv(scratchHome, scratchTmp),
      QWEN_HOME: scratchQwenDir,
      QWEN_USAGE_STATISTICS_ENABLED: "false",
      QWEN_TELEMETRY_ENABLED: "false",
      QWEN_CODE_SKIP_UPDATE_CHECK_ONCE: "true",
      ...extra,
    },
  });
}

export interface QwenScratchHome {
  scratch: string;
  home: string;
  tmp: string;
  qwenDir: string;
  cleanup(): Promise<void>;
}

/**
 * Creates a private `0700` scratch home for a Qwen Code version check, ACP probe, or sealed Check
 * with usage statistics disabled and empty `.env` stop-files so Qwen reads nothing under `~/.qwen`
 * or `~/.env`.
 */
export async function createQwenScratchHome(
  prefix: string,
  scratchRoot?: string,
  mark?: string,
): Promise<QwenScratchHome> {
  const root = scratchRoot ?? tmpdir();
  await mkdir(root, { recursive: true });
  const rawScratch = await mkdtemp(join(root, prefix));
  const cleanup = () =>
    rm(rawScratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      console.warn("Could not remove a temporary Qwen Code scratch folder.");
    });
  try {
    const scratch = await realpath(rawScratch);
    await chmod(scratch, 0o700);
    if (mark) await writeFile(join(scratch, mark), "", { mode: 0o600 });
    const home = join(scratch, "home");
    const tmp = join(scratch, "tmp");
    const qwenDir = join(home, ".qwen");
    await mkdir(qwenDir, { recursive: true, mode: 0o700 });
    await mkdir(tmp, { recursive: true, mode: 0o700 });
    await writeFile(
      join(qwenDir, "settings.json"),
      JSON.stringify(
        {
          privacy: { usageStatisticsEnabled: false },
          telemetry: { enabled: false },
          general: { disableAutoUpdate: true },
          model: { catalogRefresh: false },
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    await writeFile(join(qwenDir, ".env"), "", { mode: 0o600 });
    await writeFile(join(home, ".env"), "", { mode: 0o600 });
    return { scratch, home, tmp, qwenDir, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/** Resolves `command` on the login shell's PATH first, falling back to `~/.local/bin/qwen`. */
export async function findQwen(command = "qwen"): Promise<string | null> {
  const found = await findOnPath(command);
  if (found !== null) return found;
  if (command !== "qwen") return null;
  const environment = await processes.environment();
  const home = environment.HOME || environment.USERPROFILE || homedir();
  const local = join(home, ".local", "bin", process.platform === "win32" ? "qwen.cmd" : "qwen");
  return (await isRunnableFile(local, process.platform)) ? local : null;
}

export type QwenVersionResult =
  | { kind: "ok"; version: string }
  | { kind: "absent" }
  | { kind: "too-old"; found: string; lowest: string }
  | { kind: "unsupported"; found?: string };

export interface QwenVersionOptions {
  /** Existing scratch home `cwd` to reuse (sealed Check runs `--version` in the same scratch). */
  cwd?: string;
  /** Existing allowlisted env to reuse (sealed Check runs `--version` with the same env). */
  env?: Record<string, string>;
  /** Parent directory when `qwenVersion` creates its own scratch home. */
  scratchRoot?: string;
}

/**
 * Checks `qwen --version` against `LOWEST_QWEN` with no model call inside a scratch home and
 * allowlisted environment (reading nothing under `~/.qwen` or `~/.env`), requiring the whole
 * trimmed stdout to be the version.
 */
export async function qwenVersion(
  path: string,
  signal?: AbortSignal,
  options: QwenVersionOptions = {},
): Promise<QwenVersionResult> {
  let owned: QwenScratchHome | null = null;
  try {
    let cwd = options.cwd;
    let env = options.env;
    if (cwd === undefined || env === undefined) {
      owned = await createQwenScratchHome("incarnamind-qwen-ver-", options.scratchRoot);
      cwd = owned.home;
      env = buildQwenSealedEnv(await processes.environment(), owned.home, owned.tmp, owned.qwenDir);
    }
    const result = await short(path, ["--version"], {
      cwd,
      env,
      replaceEnv: true,
      ...(signal && { signal }),
    });
    if (result.kind === "absent") return { kind: "absent" };
    if (result.kind !== "exited" || result.code !== 0) {
      return { kind: "unsupported" };
    }
    const parsed = parseWholeSemver(result.stdout, { prefixes: ["qwen"] });
    if (!parsed) {
      const raw = result.stdout.trim();
      return { kind: "unsupported", ...(raw !== "" && { found: raw }) };
    }
    if (older(parsed.core, LOWEST_QWEN)) {
      return { kind: "too-old", found: parsed.version, lowest: LOWEST_QWEN };
    }
    return { kind: "ok", version: parsed.version };
  } finally {
    await owned?.cleanup();
  }
}

/**
 * Verifies `qwen --acp` answers ACP v1 `initialize` with no model call, no session opened,
 * usage statistics and catalog refreshes disabled, allowlisted env, and zero writes to `~/.qwen`.
 */
export async function probeQwenAcp(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<boolean> {
  const scratch = await createQwenScratchHome("incarnamind-qwen-probe-", scratchRoot);
  try {
    const env = buildQwenSealedEnv(
      await processes.environment(),
      scratch.home,
      scratch.tmp,
      scratch.qwenDir,
    );
    return await probeAcp({
      agent: "Qwen Code",
      path,
      args: ["--acp"],
      cwd: scratch.home,
      env,
      replaceEnv: true,
      ...(signal && { signal }),
      ...(notedProcesses && { notedProcesses }),
    });
  } finally {
    await scratch.cleanup();
  }
}

/** Whether Qwen Code on this computer can run Note conversations over ACP v1. */
export async function qwenStatus(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<{ status: OwnAiStatus; version?: string }> {
  const version = await qwenVersion(path, signal, { ...(scratchRoot && { scratchRoot }) });
  if (version.kind === "absent") return { status: { kind: "missing" } };
  if (version.kind === "too-old") {
    return { status: { kind: "too-old", found: version.found, lowest: version.lowest } };
  }
  if (version.kind === "unsupported") {
    console.info(
      `Qwen Code ${version.found ?? "(no version)"} runs no conversation here (needs ${LOWEST_QWEN} or later).`,
    );
    return { status: { kind: "unsupported" } };
  }
  if (!(await probeQwenAcp(path, signal, notedProcesses, scratchRoot))) {
    console.info(`Qwen Code ${version.version} has no working ACP server here.`);
    return { status: { kind: "unsupported" } };
  }
  return { status: { kind: "ready" }, version: version.version };
}
