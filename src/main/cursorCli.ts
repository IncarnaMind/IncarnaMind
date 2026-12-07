/**
 * The User's own Cursor CLI (`cursor-agent` or `agent`) for Note conversations over ACP v1
 * (#4049, ADR-0026, ADR-0034): finding `cursor-agent` or `agent` (never the editor launcher
 * `cursor`), checking its CalVer `--version >= 2026.12.04`, and probing `acp` `initialize` in an
 * isolated scratch home with no model call and no session opened.
 */
import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { OwnAiStatus } from "../core/adapters";
import { probeAcp } from "./acpAdapter";
import { isolatedHomeEnv } from "./acpManagedSettings";
import { findOnPath, processes, short } from "./agentCommand";
import { isRunnableFile } from "./claudeBinary";

/** Lowest Cursor CLI version probed with ACP v1 (`cursor-agent acp`, per-session MCP, asks, cancel). */
export const LOWEST_CURSOR_CLI = "2026.12.04";
const LOWEST_CURSOR_PARTS: readonly [number, number, number] = [2026, 12, 4];

const CALVER_LINE =
  /^(?:(?:cursor-agent|agent)\s+)?v?(\d{4})\.(\d{1,2})\.(\d{1,2})(?:-[0-9A-Za-z._-]+)?$/;

/**
 * Parses a Cursor CLI CalVer `--version` output such as `2026.12.04-3564be9` into its numeric
 * `[year, month, day]` tuple. Rejects unrelated `agent` binaries that emit non-CalVer text.
 */
export function parseCursorCliVersion(
  output: string,
): { version: string; parts: readonly [number, number, number] } | null {
  const firstLine = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "");
  if (!firstLine) return null;
  const match = CALVER_LINE.exec(firstLine);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const version = firstLine.replace(/^(?:(?:cursor-agent|agent)\s+)?v?/, "");
  return { version, parts: [year, month, day] };
}

function olderCalVer(
  [foundYear, foundMonth, foundDay]: readonly [number, number, number],
  [lowYear, lowMonth, lowDay]: readonly [number, number, number],
): boolean {
  if (foundYear !== lowYear) return foundYear < lowYear;
  if (foundMonth !== lowMonth) return foundMonth < lowMonth;
  return foundDay < lowDay;
}

/**
 * Resolves `cursor-agent` (then `agent`) on the login shell's PATH or under `~/.local/bin`,
 * never looking for the editor launcher `cursor`.
 */
export async function findCursorCli(command?: string): Promise<string | null> {
  if (command !== undefined && command !== "cursor-agent") {
    return findOnPath(command);
  }
  const environment = await processes.environment();
  const home = environment.HOME || environment.USERPROFILE || homedir();
  const names = command === "cursor-agent" ? ["cursor-agent", "agent"] : ["cursor-agent", "agent"];
  for (const name of names) {
    const onPath = await findOnPath(name);
    if (onPath !== null) return onPath;
    const binary = process.platform === "win32" ? `${name}.exe` : name;
    const local = join(home, ".local", "bin", binary);
    if (await isRunnableFile(local, process.platform)) return local;
  }
  return null;
}

export type CursorCliVersionResult =
  | { kind: "ok"; version: string }
  | { kind: "absent" }
  | { kind: "too-old"; found: string; lowest: string }
  | { kind: "unsupported"; found?: string };

/** Checks `cursor-agent --version` against `LOWEST_CURSOR_CLI` with no model call. */
export async function cursorCliVersion(
  path: string,
  signal?: AbortSignal,
): Promise<CursorCliVersionResult> {
  const result = await short(path, ["--version"], {
    ...(signal && { signal }),
  });
  if (result.kind === "absent") return { kind: "absent" };
  if (result.kind !== "exited" || result.code !== 0) {
    return { kind: "unsupported" };
  }
  const parsed = parseCursorCliVersion(result.stdout);
  if (!parsed) {
    const raw = result.stdout.trim();
    return { kind: "unsupported", ...(raw !== "" && { found: raw }) };
  }
  if (olderCalVer(parsed.parts, LOWEST_CURSOR_PARTS)) {
    return { kind: "too-old", found: parsed.version, lowest: LOWEST_CURSOR_CLI };
  }
  return { kind: "ok", version: parsed.version };
}

/**
 * Verifies `cursor-agent acp` answers ACP v1 `initialize` with no model call, no session opened,
 * and zero writes to the User's own `~/.cursor`.
 */
export async function probeCursorCliAcp(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<boolean> {
  let rawScratch: string | null = null;
  try {
    rawScratch = await mkdtemp(join(scratchRoot ?? tmpdir(), "incarnamind-cursor-probe-"));
    const scratch = await realpath(rawScratch);
    await chmod(scratch, 0o700);
    const probeHome = join(scratch, "home");
    const probeTmp = join(scratch, "tmp");
    await mkdir(probeHome, { recursive: true, mode: 0o700 });
    await mkdir(probeTmp, { recursive: true, mode: 0o700 });
    return await probeAcp({
      agent: "Cursor CLI",
      path,
      args: ["acp"],
      cwd: probeHome,
      env: isolatedHomeEnv(probeHome, probeTmp),
      ...(signal && { signal }),
      ...(notedProcesses && { notedProcesses }),
    });
  } catch (error) {
    console.warn("Could not prepare scratch folder for Cursor CLI ACP probe:", error);
    return false;
  } finally {
    if (rawScratch !== null) {
      await rm(rawScratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }
}

/** Whether Cursor CLI on this computer can run Note conversations over ACP v1. */
export async function cursorCliStatus(
  path: string,
  signal?: AbortSignal,
  notedProcesses?: string,
  scratchRoot?: string,
): Promise<{ status: OwnAiStatus; version?: string }> {
  const version = await cursorCliVersion(path, signal);
  if (version.kind === "absent") return { status: { kind: "missing" } };
  if (version.kind === "too-old") {
    return { status: { kind: "too-old", found: version.found, lowest: version.lowest } };
  }
  if (version.kind === "unsupported") {
    console.info(
      `Cursor CLI ${version.found ?? "(no version)"} runs no conversation here (needs ${LOWEST_CURSOR_CLI} or later).`,
    );
    return { status: { kind: "unsupported" } };
  }
  if (!(await probeCursorCliAcp(path, signal, notedProcesses, scratchRoot))) {
    console.info(`Cursor CLI ${version.version} has no working ACP server here.`);
    return { status: { kind: "unsupported" } };
  }
  return { status: { kind: "ready" }, version: version.version };
}
