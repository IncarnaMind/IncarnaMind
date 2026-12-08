/**
 * The User's own GitHub Copilot CLI (`copilot`) for Note conversations over ACP v1 (#4049,
 * ADR-0026, ADR-0034): finding `copilot` (never VS Code's `code` / `code-insiders`), checking
 * `--version >= 1.0.121`, and probing `copilot --acp` `initialize` in an isolated scratch home
 * with no model call and no session opened.
 */
import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { OwnAiStatus } from "../core/adapters";
import { probeAcp } from "./acpAdapter";
import { isolatedHomeEnv, parseWholeSemver } from "./acpManagedSettings";
import { findOnPath, older, processes, short } from "./agentCommand";
import { isRunnableFile } from "./claudeBinary";

/** Lowest GitHub Copilot CLI version probed with ACP v1 (`copilot --acp`). */
export const LOWEST_COPILOT_CLI = "1.0.121";

/**
 * Parses GitHub Copilot CLI `--version` output such as
 * `"GitHub Copilot CLI 1.0.121.\nRun 'copilot update' to check for updates."`.
 */
export function parseCopilotCliVersion(
  output: string,
): { core: string; version: string; prerelease: boolean } | null {
  const firstLine = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "");
  if (!firstLine) return null;
  const cleaned = firstLine.replace(/^GitHub Copilot CLI\s+/i, "").replace(/\.$/, "");
  return parseWholeSemver(cleaned);
}

/**
 * Resolves `copilot` on the login shell's PATH first, falling back to `~/.local/bin/copilot`,
 * never looking for VS Code's `code` or `code-insiders`.
 */
export async function findCopilotCli(command = "copilot"): Promise<string | null> {
  const found = await findOnPath(command);
  if (found !== null) return found;
  if (command !== "copilot") return null;
  const environment = await processes.environment();
  const home = environment.HOME || environment.USERPROFILE || homedir();
  const binary = process.platform === "win32" ? "copilot.exe" : "copilot";
  const local = join(home, ".local", "bin", binary);
  if (await isRunnableFile(local, process.platform)) return local;
  return null;
}

export type CopilotCliVersionResult =
  | { kind: "ok"; version: string }
  | { kind: "absent" }
  | { kind: "too-old"; found: string; lowest: string }
  | { kind: "unsupported"; found?: string };

/** Checks `copilot --version` against `LOWEST_COPILOT_CLI` with no model call. */
export async function copilotCliVersion(
  path: string,
  signal?: AbortSignal,
): Promise<CopilotCliVersionResult> {
  const result = await short(path, ["--version"], {
    ...(signal && { signal }),
  });
  if (result.kind === "absent") return { kind: "absent" };
  if (result.kind !== "exited" || result.code !== 0) {
    return { kind: "unsupported" };
  }
  const parsed = parseCopilotCliVersion(result.stdout);
  if (!parsed) {
    const raw = result.stdout.trim();
    return { kind: "unsupported", ...(raw !== "" && { found: raw }) };
  }
  if (
    older(parsed.core, LOWEST_COPILOT_CLI) ||
    (parsed.core === LOWEST_COPILOT_CLI && parsed.prerelease)
  ) {
    return { kind: "too-old", found: parsed.version, lowest: LOWEST_COPILOT_CLI };
  }
  return { kind: "ok", version: parsed.version };
}

/**
 * Verifies `copilot --acp` answers ACP v1 `initialize` with no model call, no session opened, and
 * zero writes to the User's own `~/.copilot` (or `$COPILOT_HOME`).
 */
export async function probeCopilotCliAcp(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<boolean> {
  let rawScratch: string | null = null;
  try {
    rawScratch = await mkdtemp(join(scratchRoot ?? tmpdir(), "incarnamind-copilot-probe-"));
    const scratch = await realpath(rawScratch);
    await chmod(scratch, 0o700);
    const probeHome = join(scratch, "home");
    const probeTmp = join(scratch, "tmp");
    const copilotDir = join(probeHome, ".copilot");
    await mkdir(copilotDir, { recursive: true, mode: 0o700 });
    await mkdir(probeTmp, { recursive: true, mode: 0o700 });
    return await probeAcp({
      agent: "GitHub Copilot CLI",
      path,
      args: ["--acp", "--sync-session=off"],
      cwd: probeHome,
      env: {
        ...isolatedHomeEnv(probeHome, probeTmp),
        COPILOT_HOME: copilotDir,
        COPILOT_ASSISTED_APPROVAL: "",
        COPILOT_AUTO_UPDATE: "false",
      },
      ...(signal && { signal }),
      ...(notedProcesses && { notedProcesses }),
    });
  } catch (error) {
    console.warn("Could not prepare scratch folder for GitHub Copilot CLI ACP probe:", error);
    return false;
  } finally {
    if (rawScratch !== null) {
      await rm(rawScratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }
}

/** Whether GitHub Copilot CLI on this computer can run Note conversations over ACP v1. */
export async function copilotCliStatus(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<{ status: OwnAiStatus; version?: string }> {
  const version = await copilotCliVersion(path, signal);
  if (version.kind === "absent") return { status: { kind: "missing" } };
  if (version.kind === "too-old") {
    return { status: { kind: "too-old", found: version.found, lowest: version.lowest } };
  }
  if (version.kind === "unsupported") {
    console.info(
      `GitHub Copilot CLI ${version.found ?? "(no version)"} runs no conversation here (needs ${LOWEST_COPILOT_CLI} or later).`,
    );
    return { status: { kind: "unsupported" } };
  }
  if (!(await probeCopilotCliAcp(path, signal, notedProcesses, scratchRoot))) {
    console.info(`GitHub Copilot CLI ${version.version} has no working ACP server here.`);
    return { status: { kind: "unsupported" } };
  }
  return { status: { kind: "ready" }, version: version.version };
}
