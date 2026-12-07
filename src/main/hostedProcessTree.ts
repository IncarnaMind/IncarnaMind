/**
 * Tracks active hosted AI child processes spawned by IncarnaMind (`INCARNAMIND_HOSTED_RUN=1`) and
 * checks whether an incoming `agentShim` connection belongs to one of their process trees (#4049).
 *
 * This complements the `INCARNAMIND_HOSTED_RUN=1` shim check for host CLIs (such as Codex 0.170.0
 * or Cursor CLI) that scrub environment variables before starting MCP servers: a standing pairing
 * token arriving from inside a hosted run's process tree is refused on the core side, while a
 * separate window of the same program opened by the User keeps working uninterrupted.
 */
import { type ChildProcess, execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import type { AgentPeerProcess } from "../core/adapters";
import { HOSTED_RUN_ENV } from "../shared/agentSocket";

const MAX_ANCESTOR_DEPTH = 16;
const SNAPSHOT_TIMEOUT_MS = 2_000;

const activeHostedPids = new Set<number>();

const isValidPid = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 1;

/** Registers a live hosted AI child PID until it closes or errors, when marked by `INCARNAMIND_HOSTED_RUN=1`. */
export function registerHostedChild(
  child: Pick<ChildProcess, "pid" | "once">,
  env?: Readonly<Record<string, string | undefined>>,
): void {
  if (env !== undefined && env[HOSTED_RUN_ENV] !== "1") return;
  const pid = child.pid;
  if (!isValidPid(pid)) return;
  activeHostedPids.add(pid);
  const cleanup = () => {
    activeHostedPids.delete(pid);
  };
  child.once("close", cleanup);
  child.once("error", cleanup);
}

/** Pure ancestor walk for testing and cross-platform reuse. */
export function hasHostedAncestor(
  startPid: number,
  parentOf: (pid: number) => number | null,
  hostedPids: ReadonlySet<number>,
  stopPid: number = process.pid,
): boolean {
  if (hostedPids.size === 0 || !isValidPid(startPid)) return false;
  const visited = new Set<number>();
  let current: number | null = startPid;
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH && current !== null; depth += 1) {
    if (!isValidPid(current) || visited.has(current)) return false;
    if (hostedPids.has(current)) return true;
    if (current === stopPid) return false;
    visited.add(current);
    current = parentOf(current);
  }
  return false;
}

/** Parses `ppid` from a Linux `/proc/<pid>/stat` line (comm in parentheses may contain spaces/parens). */
export function parseLinuxProcStatPpid(statContent: string): number | null {
  const closeParen = statContent.lastIndexOf(")");
  if (closeParen === -1) return null;
  const fields = statContent
    .slice(closeParen + 1)
    .trim()
    .split(/\s+/);
  // After ')': field 0 is process state, field 1 is ppid.
  const ppid = Number(fields[1]);
  return Number.isSafeInteger(ppid) && ppid >= 0 ? ppid : null;
}

/** Parses `pid ppid` lines from `ps -eo pid=,ppid=` or PowerShell Win32_Process output. */
export function parseProcessParentTable(output: string): Map<number, number> {
  const parents = new Map<number, number>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    if (Number.isSafeInteger(pid) && Number.isSafeInteger(ppid)) parents.set(pid, ppid);
  }
  return parents;
}

async function linuxHasHostedAncestor(
  startPid: number,
  hostedPids: ReadonlySet<number>,
): Promise<boolean> {
  const visited = new Set<number>();
  let current: number | null = startPid;
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH && current !== null; depth += 1) {
    if (!isValidPid(current) || visited.has(current)) return false;
    if (hostedPids.has(current)) return true;
    if (current === process.pid) return false;
    visited.add(current);
    try {
      const stat = await readFile(`/proc/${current}/stat`, "utf8");
      current = parseLinuxProcStatPpid(stat);
    } catch {
      return false;
    }
  }
  return false;
}

function readSnapshot(
  command: string,
  args: readonly string[],
): Promise<Map<number, number> | null> {
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { encoding: "utf8", timeout: SNAPSHOT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        resolve(parseProcessParentTable(stdout));
      },
    );
  });
}

/**
 * Reports whether `peer` (reported by `agentShim` in the v2 handshake) sits inside any currently
 * running IncarnaMind-hosted AI child's process tree.
 */
export async function isInHostedProcessTree(peer: AgentPeerProcess): Promise<boolean> {
  if (activeHostedPids.size === 0) return false;
  if (isValidPid(peer.ppid) && activeHostedPids.has(peer.ppid)) return true;
  if (isValidPid(peer.pid) && activeHostedPids.has(peer.pid)) return true;
  const start = isValidPid(peer.ppid) ? peer.ppid : isValidPid(peer.pid) ? peer.pid : null;
  if (start === null) return false;
  if (process.platform === "linux") {
    return linuxHasHostedAncestor(start, activeHostedPids);
  }
  const table =
    process.platform === "win32"
      ? await readSnapshot("powershell.exe", [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }',
        ])
      : await readSnapshot("ps", ["-eo", "pid=,ppid="]);
  if (!table) return false;
  return hasHostedAncestor(start, (pid) => table.get(pid) ?? null, activeHostedPids);
}

/** Test-only helper to inspect or clear active hosted PIDs. */
export const hostedProcessTreeForTests = {
  size: () => activeHostedPids.size,
  has: (pid: number) => activeHostedPids.has(pid),
  clear: () => activeHostedPids.clear(),
};
