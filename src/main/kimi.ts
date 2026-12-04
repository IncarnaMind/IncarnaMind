/**
 * The User's own Kimi Code CLI for Note conversations over ACP v1 (#4049, ADR-0026, ADR-0034):
 * finding `kimi`, checking `--version >= 2.3.1` with whole-semver parsing, and probing `kimi acp`
 * `initialize` inside an isolated scratch home with no model call and no session opened.
 */
import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { OwnAiStatus } from "../core/adapters";
import { probeAcp } from "./acpAdapter";
import { isolatedHomeEnv, parseWholeSemver } from "./acpManagedSettings";
import { findOnPath, older, processes, short } from "./agentCommand";
import { isRunnableFile } from "./claudeBinary";

/** Lowest Kimi Code CLI version probed with ACP v1 (`kimi acp`, `loadSession`, `configOptions`). */
export const LOWEST_KIMI = "2.3.1";

/**
 * Resolves `command` on the login shell's PATH first, falling back to `~/.kimi-code/bin/kimi`
 * and `~/.local/bin/kimi`.
 */
export async function findKimi(command = "kimi"): Promise<string | null> {
  const found = await findOnPath(command);
  if (found !== null) return found;
  if (command !== "kimi") return null;
  const environment = await processes.environment();
  const home = environment.HOME || environment.USERPROFILE || homedir();
  const binary = process.platform === "win32" ? "kimi.exe" : "kimi";
  for (const candidate of [
    join(home, ".kimi-code", "bin", binary),
    join(home, ".local", "bin", binary),
  ]) {
    if (await isRunnableFile(candidate, process.platform)) return candidate;
  }
  return null;
}

export type KimiVersionResult =
  | { kind: "ok"; version: string }
  | { kind: "absent" }
  | { kind: "too-old"; found: string; lowest: string }
  | { kind: "unsupported"; found?: string };

/** Checks `kimi --version` against `LOWEST_KIMI` with no model call, keeping the whole version string. */
export async function kimiVersion(path: string, signal?: AbortSignal): Promise<KimiVersionResult> {
  const result = await short(path, ["--version"], {
    ...(signal && { signal }),
  });
  if (result.kind === "absent") return { kind: "absent" };
  if (result.kind !== "exited" || result.code !== 0) {
    return { kind: "unsupported" };
  }
  const parsed = parseWholeSemver(result.stdout, { prefixes: ["kimi"] });
  if (!parsed) {
    const raw = result.stdout.trim();
    return { kind: "unsupported", ...(raw !== "" && { found: raw }) };
  }
  if (older(parsed.core, LOWEST_KIMI) || (parsed.core === LOWEST_KIMI && parsed.prerelease)) {
    return { kind: "too-old", found: parsed.version, lowest: LOWEST_KIMI };
  }
  return { kind: "ok", version: parsed.version };
}

/**
 * Verifies `kimi acp` answers ACP v1 `initialize` with no model call, no session opened, and
 * zero writes to the User's own `~/.kimi-code`.
 */
export async function probeKimiAcp(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<boolean> {
  let rawScratch: string | null = null;
  try {
    rawScratch = await mkdtemp(join(scratchRoot ?? tmpdir(), "incarnamind-kimi-probe-"));
    const scratch = await realpath(rawScratch);
    await chmod(scratch, 0o700);
    const probeHome = join(scratch, "home");
    const probeTmp = join(scratch, "tmp");
    const kimiDir = join(probeHome, ".kimi-code");
    await mkdir(kimiDir, { recursive: true, mode: 0o700 });
    await mkdir(probeTmp, { recursive: true, mode: 0o700 });
    return await probeAcp({
      agent: "Kimi Code",
      path,
      args: ["acp"],
      cwd: probeHome,
      env: {
        ...isolatedHomeEnv(probeHome, probeTmp),
        KIMI_CODE_HOME: kimiDir,
      },
      ...(signal && { signal }),
      ...(notedProcesses && { notedProcesses }),
    });
  } catch (error) {
    console.warn("Could not prepare scratch folder for Kimi Code ACP probe:", error);
    return false;
  } finally {
    if (rawScratch !== null) {
      await rm(rawScratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }
}

/** Whether Kimi Code on this computer can run Note conversations over ACP v1. */
export async function kimiStatus(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<{ status: OwnAiStatus; version?: string }> {
  const version = await kimiVersion(path, signal);
  if (version.kind === "absent") return { status: { kind: "missing" } };
  if (version.kind === "too-old") {
    return { status: { kind: "too-old", found: version.found, lowest: version.lowest } };
  }
  if (version.kind === "unsupported") {
    console.info(
      `Kimi Code ${version.found ?? "(no version)"} runs no conversation here (needs ${LOWEST_KIMI} or later).`,
    );
    return { status: { kind: "unsupported" } };
  }
  if (!(await probeKimiAcp(path, signal, notedProcesses, scratchRoot))) {
    console.info(`Kimi Code ${version.version} has no working ACP server here.`);
    return { status: { kind: "unsupported" } };
  }
  return { status: { kind: "ready" }, version: version.version };
}
