/**
 * The User's own Antigravity CLI (`agy`) for Note conversations over ACP v1 (#4049, ADR-0026,
 * ADR-0034): resolving the binary by its full path, checking `--version >= 1.5.20`, and probing
 * `agy acp --disable-telemetry` `initialize` in an isolated scratch home with no model call and
 * no session opened.
 */
import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { OwnAiStatus } from "../core/adapters";
import { probeAcpResult } from "./acpAdapter";
import { isolatedHomeEnv, parseWholeSemver } from "./acpManagedSettings";
import { findOnPath, older, processes, short } from "./agentCommand";
import { isRunnableFile } from "./claudeBinary";

/** Lowest Antigravity CLI version probed with ACP v1 (`agy acp`, `session/new`, `session/cancel`). */
export const LOWEST_ANTIGRAVITY = "1.5.20";

/**
 * Resolves `command` to its full executable path on the login shell's PATH (never a shell alias),
 * falling back to `~/.local/bin/agy`.
 */
export async function findAntigravity(command = "agy"): Promise<string | null> {
  const found = await findOnPath(command);
  if (found !== null) return isAbsolute(found) ? found : null;
  if (command !== "agy") return null;
  const environment = await processes.environment();
  const home = environment.HOME || environment.USERPROFILE || homedir();
  const binary = process.platform === "win32" ? "agy.exe" : "agy";
  const local = join(home, ".local", "bin", binary);
  if (await isRunnableFile(local, process.platform)) return local;
  return null;
}

export type AntigravityVersionResult =
  | { kind: "ok"; version: string }
  | { kind: "absent" }
  | { kind: "no-answer" }
  | { kind: "too-old"; found: string; lowest: string }
  | { kind: "unsupported"; found?: string };

/** Checks `agy --version` against `LOWEST_ANTIGRAVITY` with no model call. */
export async function antigravityVersion(
  path: string,
  signal?: AbortSignal,
): Promise<AntigravityVersionResult> {
  if (!isAbsolute(path)) return { kind: "absent" };
  const result = await short(path, ["--version"], {
    ...(signal && { signal }),
  });
  if (result.kind === "absent") return { kind: "absent" };
  if (result.kind === "no-answer") return { kind: "no-answer" };
  if (result.kind !== "exited" || result.code !== 0) {
    return { kind: "unsupported" };
  }
  const parsed = parseWholeSemver(result.stdout);
  if (!parsed) {
    const raw = result.stdout.trim();
    return { kind: "unsupported", ...(raw !== "" && { found: raw }) };
  }
  if (
    older(parsed.core, LOWEST_ANTIGRAVITY) ||
    (parsed.core === LOWEST_ANTIGRAVITY && parsed.prerelease)
  ) {
    return { kind: "too-old", found: parsed.version, lowest: LOWEST_ANTIGRAVITY };
  }
  return { kind: "ok", version: parsed.version };
}

/**
 * Verifies `agy acp --disable-telemetry` answers ACP v1 `initialize` with no model call, no
 * session opened, and zero writes to the User's own `~/.gemini`.
 */
async function antigravityProbe(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<"ready" | "unsupported" | "no-answer"> {
  if (!isAbsolute(path)) return "unsupported";
  let rawScratch: string | null = null;
  try {
    rawScratch = await mkdtemp(join(scratchRoot ?? tmpdir(), "incarnamind-agy-probe-"));
    const scratch = await realpath(rawScratch);
    await chmod(scratch, 0o700);
    const probeHome = join(scratch, "home");
    const probeTmp = join(scratch, "tmp");
    await mkdir(probeHome, { recursive: true, mode: 0o700 });
    await mkdir(probeTmp, { recursive: true, mode: 0o700 });
    return await probeAcpResult({
      agent: "Antigravity",
      path,
      args: ["acp", "--disable-telemetry"],
      cwd: probeHome,
      env: isolatedHomeEnv(probeHome, probeTmp),
      ...(signal && { signal }),
      ...(notedProcesses && { notedProcesses }),
    });
  } catch (error) {
    console.warn("Could not prepare scratch folder for Antigravity ACP probe:", error);
    return "unsupported";
  } finally {
    if (rawScratch !== null) {
      await rm(rawScratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }
}

export async function probeAntigravityAcp(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<boolean> {
  return (await antigravityProbe(path, signal, notedProcesses, scratchRoot)) === "ready";
}

/** Whether Antigravity on this computer can run Note conversations over ACP v1. */
export async function antigravityStatus(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<{ status: OwnAiStatus; version?: string }> {
  const version = await antigravityVersion(path, signal);
  if (version.kind === "absent") return { status: { kind: "missing" } };
  if (version.kind === "no-answer") return { status: { kind: "unknown" } };
  if (version.kind === "too-old") {
    return { status: { kind: "too-old", found: version.found, lowest: version.lowest } };
  }
  if (version.kind === "unsupported") {
    console.info(
      `Antigravity ${version.found ?? "(no version)"} runs no conversation here (needs ${LOWEST_ANTIGRAVITY} or later).`,
    );
    return { status: { kind: "unsupported" } };
  }
  const probe = await antigravityProbe(path, signal, notedProcesses, scratchRoot);
  if (probe === "no-answer") return { status: { kind: "unknown" } };
  if (probe !== "ready") {
    console.info(`Antigravity ${version.version} has no working ACP server here.`);
    return { status: { kind: "unsupported" } };
  }
  return { status: { kind: "ready" }, version: version.version };
}
