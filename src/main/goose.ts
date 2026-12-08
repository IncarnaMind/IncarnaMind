/**
 * The User's own Goose CLI (`goose`) for Note conversations over ACP v1 (#4049, ADR-0026,
 * ADR-0034): finding `goose`, checking `--version >= 1.61.1`, and probing `goose acp` `initialize`
 * in an isolated scratch home with no model call and no session opened.
 */
import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { OwnAiStatus } from "../core/adapters";
import { probeAcp } from "./acpAdapter";
import { isolatedHomeEnv, parseWholeSemver } from "./acpManagedSettings";
import { findOnPath, older, processes, short } from "./agentCommand";
import { isRunnableFile } from "./claudeBinary";

/** Lowest Goose CLI version probed with ACP v1 (`goose acp`, `session/new`, `session/cancel`). */
export const LOWEST_GOOSE = "1.61.1";

/**
 * Resolves `command` on the login shell's PATH first, falling back to `~/.local/bin/goose`.
 */
export async function findGoose(command = "goose"): Promise<string | null> {
  const found = await findOnPath(command);
  if (found !== null) return found;
  if (command !== "goose") return null;
  const environment = await processes.environment();
  const home = environment.HOME || environment.USERPROFILE || homedir();
  const binary = process.platform === "win32" ? "goose.exe" : "goose";
  const local = join(home, ".local", "bin", binary);
  if (await isRunnableFile(local, process.platform)) return local;
  return null;
}

export type GooseVersionResult =
  | { kind: "ok"; version: string }
  | { kind: "absent" }
  | { kind: "too-old"; found: string; lowest: string }
  | { kind: "unsupported"; found?: string };

/** Checks `goose --version` against `LOWEST_GOOSE` with no model call. */
export async function gooseVersion(
  path: string,
  signal?: AbortSignal,
): Promise<GooseVersionResult> {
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
  if (older(parsed.core, LOWEST_GOOSE) || (parsed.core === LOWEST_GOOSE && parsed.prerelease)) {
    return { kind: "too-old", found: parsed.version, lowest: LOWEST_GOOSE };
  }
  return { kind: "ok", version: parsed.version };
}

/**
 * Verifies `goose acp` answers ACP v1 `initialize` with no model call, no session opened, and
 * zero writes to the User's own `~/.config/goose`.
 */
export async function probeGooseAcp(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<boolean> {
  let rawScratch: string | null = null;
  try {
    rawScratch = await mkdtemp(join(scratchRoot ?? tmpdir(), "incarnamind-goose-probe-"));
    const scratch = await realpath(rawScratch);
    await chmod(scratch, 0o700);
    const probeHome = join(scratch, "home");
    const probeTmp = join(scratch, "tmp");
    await mkdir(probeHome, { recursive: true, mode: 0o700 });
    await mkdir(probeTmp, { recursive: true, mode: 0o700 });
    return await probeAcp({
      agent: "Goose",
      path,
      args: ["acp"],
      cwd: probeHome,
      env: {
        ...isolatedHomeEnv(probeHome, probeTmp),
        GOOSE_PATH_ROOT: probeHome,
        GOOSE_MODE: "approve",
        GOOSE_DISABLE_KEYRING: "1",
      },
      ...(signal && { signal }),
      ...(notedProcesses && { notedProcesses }),
    });
  } catch (error) {
    console.warn("Could not prepare scratch folder for Goose ACP probe:", error);
    return false;
  } finally {
    if (rawScratch !== null) {
      await rm(rawScratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }
}

/** Whether Goose on this computer can run Note conversations over ACP v1. */
export async function gooseStatus(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<{ status: OwnAiStatus; version?: string }> {
  const version = await gooseVersion(path, signal);
  if (version.kind === "absent") return { status: { kind: "missing" } };
  if (version.kind === "too-old") {
    return { status: { kind: "too-old", found: version.found, lowest: version.lowest } };
  }
  if (version.kind === "unsupported") {
    console.info(
      `Goose ${version.found ?? "(no version)"} runs no conversation here (needs ${LOWEST_GOOSE} or later).`,
    );
    return { status: { kind: "unsupported" } };
  }
  if (!(await probeGooseAcp(path, signal, notedProcesses, scratchRoot))) {
    console.info(`Goose ${version.version} has no working ACP server here.`);
    return { status: { kind: "unsupported" } };
  }
  return { status: { kind: "ready" }, version: version.version };
}
