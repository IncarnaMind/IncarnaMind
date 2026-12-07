/**
 * The User's own Gemini CLI (`gemini`) for Note conversations over ACP v1 (#4049, ADR-0026,
 * ADR-0034): finding `gemini`, checking `--version >= 0.71.1`, and probing `gemini --acp`
 * `initialize` in an isolated scratch home with no model call and no session opened.
 */
import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { OwnAiStatus } from "../core/adapters";
import { probeAcp } from "./acpAdapter";
import { isolatedHomeEnv, parseWholeSemver } from "./acpManagedSettings";
import { findOnPath, older, processes, short } from "./agentCommand";
import { isRunnableFile } from "./claudeBinary";

/** Lowest Gemini CLI version probed with ACP v1 (`gemini --acp`, `session/new`, `session/cancel`). */
export const LOWEST_GEMINI = "0.71.1";

/**
 * Resolves `command` on the login shell's PATH first, falling back to `~/.local/bin/gemini`.
 */
export async function findGemini(command = "gemini"): Promise<string | null> {
  const found = await findOnPath(command);
  if (found !== null) return found;
  if (command !== "gemini") return null;
  const environment = await processes.environment();
  const home = environment.HOME || environment.USERPROFILE || homedir();
  const binary = process.platform === "win32" ? "gemini.exe" : "gemini";
  const local = join(home, ".local", "bin", binary);
  if (await isRunnableFile(local, process.platform)) return local;
  return null;
}

export type GeminiVersionResult =
  | { kind: "ok"; version: string }
  | { kind: "absent" }
  | { kind: "too-old"; found: string; lowest: string }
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
  if (result.kind !== "exited" || result.code !== 0) {
    return { kind: "unsupported" };
  }
  const parsed = parseWholeSemver(result.stdout);
  if (!parsed) {
    const raw = result.stdout.trim();
    return { kind: "unsupported", ...(raw !== "" && { found: raw }) };
  }
  if (older(parsed.core, LOWEST_GEMINI) || (parsed.core === LOWEST_GEMINI && parsed.prerelease)) {
    return { kind: "too-old", found: parsed.version, lowest: LOWEST_GEMINI };
  }
  return { kind: "ok", version: parsed.version };
}

/**
 * Verifies `gemini --acp` answers ACP v1 `initialize` with no model call, no session opened, and
 * zero writes to the User's own `~/.gemini`.
 */
export async function probeGeminiAcp(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<boolean> {
  let rawScratch: string | null = null;
  try {
    rawScratch = await mkdtemp(join(scratchRoot ?? tmpdir(), "incarnamind-gemini-probe-"));
    const scratch = await realpath(rawScratch);
    await chmod(scratch, 0o700);
    const probeHome = join(scratch, "home");
    const probeTmp = join(scratch, "tmp");
    const geminiDir = join(probeHome, ".gemini");
    await mkdir(geminiDir, { recursive: true, mode: 0o700 });
    await mkdir(probeTmp, { recursive: true, mode: 0o700 });
    return await probeAcp({
      agent: "Gemini CLI",
      path,
      args: ["--acp"],
      cwd: probeHome,
      env: {
        ...isolatedHomeEnv(probeHome, probeTmp),
        GEMINI_CLI_HOME: geminiDir,
        NO_BROWSER: "true",
      },
      ...(signal && { signal }),
      ...(notedProcesses && { notedProcesses }),
    });
  } catch (error) {
    console.warn("Could not prepare scratch folder for Gemini CLI ACP probe:", error);
    return false;
  } finally {
    if (rawScratch !== null) {
      await rm(rawScratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }
}

/** Whether Gemini CLI on this computer can run Note conversations over ACP v1. */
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
  const env = await processes.environment();
  if (env.GEMINI_RESTRICTED_MODE === "true") {
    console.info(
      "Gemini CLI cannot start IncarnaMind's Tools while GEMINI_RESTRICTED_MODE=true is set.",
    );
    return { status: { kind: "restricted-mode" } };
  }
  return { status: { kind: "ready" }, version: version.version };
}
