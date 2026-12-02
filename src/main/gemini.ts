import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { OwnAiStatus } from "../core/adapters";
import { probeAcp } from "./acpAdapter";
import { isolatedHomeEnv, parseWholeSemver } from "./acpManagedSettings";
import { findOnPath, older, processes, short } from "./agentCommand";
import { isRunnableFile } from "./claudeBinary";

/** Lowest Gemini CLI version probed with ACP v1. */
export const LOWEST_GEMINI = "0.71.1";

/**
 * Exact Gemini CLI versions verified for sealed background Checks (ADR-0037). Any other version
 * runs Note conversations only so an untested release never runs sealed.
 */
export const GEMINI_SEALED_CHECK_VERSIONS: ReadonlySet<string> = new Set(["0.71.1"]);

/** Default machine-level Gemini CLI system settings file by platform (matches `Storage.getSystemSettingsPath`). */
export function defaultGeminiSystemSettingsPath(
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "darwin") return "/Library/Application Support/GeminiCli/settings.json";
  if (platform === "win32") return "C:\\ProgramData\\gemini-cli\\settings.json";
  return "/etc/gemini-cli/settings.json";
}

/** Resolved machine-level Gemini CLI system settings path (env override or OS default). */
export function geminiSystemSettingsPath(
  environment: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): string {
  const configured = environment.GEMINI_CLI_SYSTEM_SETTINGS_PATH?.trim();
  return configured ? configured : defaultGeminiSystemSettingsPath(platform);
}

/** Resolves `command` on the login shell's PATH first, falling back to `~/.local/bin/gemini`. */
export async function findGemini(command = "gemini"): Promise<string | null> {
  const found = await findOnPath(command);
  if (found !== null) return found;
  if (command !== "gemini") return null;
  const environment = await processes.environment();
  const home = environment.HOME || environment.USERPROFILE || homedir();
  const local = join(home, ".local", "bin", process.platform === "win32" ? "gemini.cmd" : "gemini");
  return (await isRunnableFile(local, process.platform)) ? local : null;
}

export type GeminiVersionResult =
  | { kind: "ok"; version: string }
  | { kind: "absent" }
  | { kind: "too-old"; found: string; lowest: string }
  | { kind: "unsupported"; found?: string };

/** Checks `gemini --version` against `LOWEST_GEMINI` with no model call, keeping the whole version string. */
export async function geminiVersion(
  path: string,
  signal?: AbortSignal,
): Promise<GeminiVersionResult> {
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
  if (older(parsed.core, LOWEST_GEMINI)) {
    return { kind: "too-old", found: parsed.version, lowest: LOWEST_GEMINI };
  }
  return { kind: "ok", version: parsed.version };
}

/**
 * Verifies `gemini --acp` answers ACP v1 `initialize` with no model call, no session opened,
 * usage statistics disabled, and zero writes to the User's own `~/.gemini`.
 */
export async function probeGeminiAcp(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<boolean> {
  const scratch = await realpath(
    await mkdtemp(join(scratchRoot ?? tmpdir(), `incarnamind-gemini-probe-`)),
  );
  try {
    await chmod(scratch, 0o700);
    const probeHome = join(scratch, "home");
    const probeTmp = join(scratch, "tmp");
    const geminiDir = join(probeHome, ".gemini");
    const workspaceGemini = join(scratch, ".gemini");
    await mkdir(geminiDir, { recursive: true, mode: 0o700 });
    await mkdir(workspaceGemini, { recursive: true, mode: 0o700 });
    await mkdir(probeTmp, { recursive: true, mode: 0o700 });
    const quietSettings = JSON.stringify(
      {
        privacy: { usageStatisticsEnabled: false },
        telemetry: { enabled: false },
        general: { enableAutoUpdate: false },
      },
      null,
      2,
    );
    await writeFile(join(geminiDir, "settings.json"), quietSettings, { mode: 0o600 });
    await writeFile(join(workspaceGemini, "settings.json"), quietSettings, { mode: 0o600 });
    await writeFile(join(workspaceGemini, ".env"), "", { mode: 0o600 });
    await writeFile(join(scratch, ".env"), "", { mode: 0o600 });
    return await probeAcp({
      agent: "Gemini CLI",
      path,
      args: ["--acp"],
      cwd: scratch,
      env: {
        ...isolatedHomeEnv(probeHome, probeTmp),
        GEMINI_CLI_HOME: probeHome,
        GEMINI_CLI_TRUST_WORKSPACE: "true",
      },
      ...(signal && { signal }),
      ...(notedProcesses && { notedProcesses }),
    });
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

/** Whether Gemini CLI on this computer can run Note conversations and sealed Checks over ACP v1. */
export async function geminiStatus(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<{ status: OwnAiStatus; version?: string }> {
  const version = await geminiVersion(path, signal);
  if (version.kind === "absent") return { status: { kind: "missing" } };
  if (version.kind === "too-old") {
    return { status: { kind: "too-old", found: version.found, lowest: version.lowest } };
  }
  if (version.kind === "unsupported") {
    console.info(
      `Gemini CLI ${version.found ?? "(no version)"} runs no conversation here (needs ${LOWEST_GEMINI} or later).`,
    );
    return { status: { kind: "unsupported" } };
  }
  if (!(await probeGeminiAcp(path, signal, notedProcesses, scratchRoot))) {
    console.info(`Gemini CLI ${version.version} has no working ACP server here.`);
    return { status: { kind: "unsupported" } };
  }
  return { status: { kind: "ready" }, version: version.version };
}
