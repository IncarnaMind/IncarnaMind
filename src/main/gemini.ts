/**
 * The User's own Gemini CLI for Note conversations and sealed background Checks (#4049, ADR-0026,
 * ADR-0032, ADR-0034): finding `gemini`, checking `--version >= 0.71.1`, probing `gemini --acp`
 * `initialize`, and inspecting any managed system settings file without ever dropping or replacing
 * administrator controls.
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { OwnAiStatus } from "../core/adapters";
import { probeAcp } from "./acpAdapter";
import { findOnPath, object, older, processes, short } from "./agentCommand";
import { isRunnableFile } from "./claudeBinary";

/** Lowest Gemini CLI version probed with ACP v1, `tools.core` allowlist and `--policy`. */
export const LOWEST_GEMINI = "0.71.1";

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

export type ManagedSettingsCheck =
  | { kind: "none" }
  | { kind: "allow"; hasMcpAllowed: boolean }
  | { kind: "blocked"; reason: string };

/**
 * Reads an existing managed system settings file (if present) without modifying or replacing it.
 * Fails closed (`blocked`) when the file exists but cannot be read/parsed or when an administrator
 * control disables MCP or blocks `serverName`.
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
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { kind: "blocked", reason: "system settings is not a JSON object" };
  }
  const mcp = object(object(parsed).mcp);
  if (mcp.enabled === false) return { kind: "blocked", reason: "system settings disables MCP" };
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
  return { kind: "allow", hasMcpAllowed: false };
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
  | { kind: "unsupported"; found?: string };

/** Checks `gemini --version` against `LOWEST_GEMINI` with no model call. */
export async function geminiVersion(
  path: string,
  signal?: AbortSignal,
): Promise<GeminiVersionResult> {
  const result = await short(path, ["--version"], {
    ...(signal && { signal }),
  });
  if (result.kind === "absent") return { kind: "absent" };
  const found = result.kind === "exited" ? result.stdout.match(/\d+\.\d+\.\d+/)?.[0] : undefined;
  if (result.kind !== "exited" || result.code !== 0 || !found || older(found, LOWEST_GEMINI)) {
    return { kind: "unsupported", ...(found !== undefined && { found }) };
  }
  return { kind: "ok", version: found };
}

/** Verifies `gemini --acp` answers ACP v1 `initialize` with no model call and no session opened. */
export function probeGeminiAcp(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
): Promise<boolean> {
  return probeAcp({
    agent: "Gemini CLI",
    path,
    args: ["--acp"],
    ...(signal && { signal }),
    ...(notedProcesses && { notedProcesses }),
  });
}

/** Whether Gemini CLI on this computer can run Note conversations and sealed Checks over ACP v1. */
export async function geminiStatus(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
): Promise<{ status: OwnAiStatus; version?: string }> {
  const version = await geminiVersion(path, signal);
  if (version.kind === "absent") return { status: { kind: "missing" } };
  if (version.kind === "unsupported") {
    console.info(
      `Gemini CLI ${version.found ?? "(no version)"} runs no conversation here (needs ${LOWEST_GEMINI} or later).`,
    );
    return { status: { kind: "unsupported" } };
  }
  if (!(await probeGeminiAcp(path, signal, notedProcesses))) {
    console.info(`Gemini CLI ${version.version} has no working ACP server here.`);
    return { status: { kind: "unsupported" } };
  }
  return { status: { kind: "ready" }, version: version.version };
}
