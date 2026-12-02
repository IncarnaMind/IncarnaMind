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
import { isolatedHomeEnv, parseWholeSemver } from "./acpManagedSettings";
import { findOnPath, older, processes, short } from "./agentCommand";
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

function envValue(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: NodeJS.Platform,
): string {
  const exact = environment[name]?.trim();
  if (exact) return exact;
  if (platform !== "win32") return "";
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(environment)) {
    if (key.toLowerCase() === lower && typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed !== "") return trimmed;
    }
  }
  return "";
}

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

/** Resolved machine-level Qwen Code system settings path (env override or OS default). */
export function qwenSystemSettingsPath(
  environment: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): string {
  const configured = envValue(environment, "QWEN_CODE_SYSTEM_SETTINGS_PATH", platform);
  return configured || defaultQwenSystemSettingsPath(platform);
}

/** Resolved machine-level Qwen Code system defaults path (env override or OS default). */
export function qwenSystemDefaultsPath(
  environment: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): string {
  const configured = envValue(environment, "QWEN_CODE_SYSTEM_DEFAULTS_PATH", platform);
  return configured || defaultQwenSystemDefaultsPath(platform);
}

/** Both machine-level managed scopes Qwen Code loads (system overrides + system defaults). */
export function qwenManagedSettingsPaths(
  environment: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): readonly [string, string] {
  return [
    qwenSystemSettingsPath(environment, platform),
    qwenSystemDefaultsPath(environment, platform),
  ];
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

/** Checks `qwen --version` against `LOWEST_QWEN` with no model call, keeping the whole version string. */
export async function qwenVersion(path: string, signal?: AbortSignal): Promise<QwenVersionResult> {
  const result = await short(path, ["--version"], {
    ...(signal && { signal }),
  });
  if (result.kind === "absent") return { kind: "absent" };
  if (result.kind !== "exited" || result.code !== 0) {
    return { kind: "unsupported" };
  }
  const parsed = parseWholeSemver(result.stdout);
  if (!parsed) {
    const raw = result.stdout.trim();
    return { kind: "unsupported", ...(raw !== "" && { found: raw }) };
  }
  if (older(parsed.core, LOWEST_QWEN)) {
    return { kind: "too-old", found: parsed.version, lowest: LOWEST_QWEN };
  }
  return { kind: "ok", version: parsed.version };
}

/**
 * Verifies `qwen --acp` answers ACP v1 `initialize` with no model call, no session opened,
 * usage statistics and catalog refreshes disabled, and zero writes to the User's own `~/.qwen`.
 */
export async function probeQwenAcp(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<boolean> {
  const scratch = await realpath(
    await mkdtemp(join(scratchRoot ?? tmpdir(), `incarnamind-qwen-probe-`)),
  );
  try {
    await chmod(scratch, 0o700);
    const probeHome = join(scratch, "home");
    const probeTmp = join(scratch, "tmp");
    const qwenDir = join(probeHome, ".qwen");
    await mkdir(qwenDir, { recursive: true, mode: 0o700 });
    await mkdir(probeTmp, { recursive: true, mode: 0o700 });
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
    await writeFile(join(probeHome, ".env"), "", { mode: 0o600 });
    return await probeAcp({
      agent: "Qwen Code",
      path,
      args: ["--acp"],
      cwd: probeHome,
      env: {
        ...isolatedHomeEnv(probeHome, probeTmp),
        QWEN_HOME: qwenDir,
        QWEN_USAGE_STATISTICS_ENABLED: "false",
        QWEN_TELEMETRY_ENABLED: "false",
        QWEN_CODE_SKIP_UPDATE_CHECK_ONCE: "true",
      },
      ...(signal && { signal }),
      ...(notedProcesses && { notedProcesses }),
    });
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

/** Whether Qwen Code on this computer can run Note conversations over ACP v1. */
export async function qwenStatus(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<{ status: OwnAiStatus; version?: string }> {
  const version = await qwenVersion(path, signal);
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
