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
import crossSpawn from "cross-spawn";
import type { AgentPeerProcess, HostedDescendantResult } from "../core/adapters";
import { HOSTED_RUN_ENV } from "../shared/agentSocket";

const MAX_ANCESTOR_DEPTH = 16;
// PowerShell's first start takes 2.5 s on an idle Windows computer, and 4.5 s on a busy one.
const SNAPSHOT_TIMEOUT_MS = process.platform === "win32" ? 15_000 : 2_000;
// Get-CimInstance is in a module, and without a module cache PowerShell looks for it in every
// installed one, which takes 23 to 33 s. This query needs no module.
const WINDOWS_PARENTS =
  '([wmisearcher]"SELECT ProcessId,ParentProcessId FROM Win32_Process").Get() | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }';

const activeHostedPids = new Set<number>();

const isValidPid = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 1;

/** Registers a live hosted AI child PID until it exits, closes, or errors, when marked by `INCARNAMIND_HOSTED_RUN=1`. */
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
  child.once("exit", cleanup);
  child.once("close", cleanup);
  child.once("error", cleanup);
}

/** Spawns a child via `cross-spawn` and registers its PID if marked with `INCARNAMIND_HOSTED_RUN=1`. */
export function spawnTrackedChild(
  command: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  options: { cwd?: string; processGroup?: boolean },
): Promise<ChildProcess> {
  return new Promise<ChildProcess>((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = crossSpawn(command, [...args], {
        cwd: options.cwd,
        env,
        stdio: "pipe",
        windowsHide: true,
        detached: options.processGroup === true && process.platform !== "win32",
      });
    } catch (error) {
      reject(error);
      return;
    }
    const onError = (error: Error) => {
      child.off("spawn", onSpawn);
      reject(error);
    };
    const onSpawn = () => {
      child.off("error", onError);
      // Later errors go to the caller's listeners; an unheard one mustn't crash the app.
      child.on("error", () => undefined);
      registerHostedChild(child, env);
      resolve(child);
    };
    child.once("error", onError);
    child.once("spawn", onSpawn);
  });
}

/**
 * Pure ancestor classification against a succeeded process snapshot.
 * Returns `"hosted"` if any ancestor is in `hostedPids`, `"outside"` if the chain reaches init/root
 * (PID <= 1), `stopPid`, or an exited parent absent from the snapshot (common on Windows desktop
 * chains after logon), or `"indeterminate"` on cycles or chains exceeding `MAX_ANCESTOR_DEPTH`.
 */
export function classifyHostedAncestor(
  startPid: number,
  parentOf: (pid: number) => number | null | undefined,
  hostedPids: ReadonlySet<number>,
  stopPid: number = process.pid,
): HostedDescendantResult {
  if (hostedPids.size === 0) return "outside";
  if (!isValidPid(startPid)) return startPid === 0 || startPid === 1 ? "outside" : "indeterminate";
  const visited = new Set<number>();
  let current: number = startPid;
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
    if (hostedPids.has(current)) return "hosted";
    if (current === stopPid) return "outside";
    if (visited.has(current)) return "indeterminate";
    visited.add(current);
    const parent = parentOf(current);
    if (parent === null || parent === undefined) return "outside";
    if (parent <= 1) return "outside";
    if (!Number.isSafeInteger(parent)) return "indeterminate";
    current = parent;
  }
  return "indeterminate";
}

/** Pure boolean wrapper kept for direct ancestry assertions. */
export function hasHostedAncestor(
  startPid: number,
  parentOf: (pid: number) => number | null,
  hostedPids: ReadonlySet<number>,
  stopPid: number = process.pid,
): boolean {
  return classifyHostedAncestor(startPid, parentOf, hostedPids, stopPid) === "hosted";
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

async function linuxClassifyHostedAncestor(
  startPid: number,
  hostedPids: ReadonlySet<number>,
): Promise<HostedDescendantResult> {
  const visited = new Set<number>();
  let current: number = startPid;
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
    if (hostedPids.has(current)) return "hosted";
    if (current === process.pid) return "outside";
    if (visited.has(current)) return "indeterminate";
    visited.add(current);
    try {
      const stat = await readFile(`/proc/${current}/stat`, "utf8");
      const parent = parseLinuxProcStatPpid(stat);
      if (parent === null) return "indeterminate";
      if (parent <= 1) return "outside";
      current = parent;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === "ENOENT" || code === "ESRCH") return "outside";
      return "indeterminate";
    }
  }
  return "indeterminate";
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
 * Classifies whether `peer` (reported by `agentShim` in the v2 handshake) sits inside any
 * currently running IncarnaMind-hosted AI child's process tree.
 * Returns `"outside"` when no hosted run is active or ancestry reaches init/root without matching,
 * `"hosted"` when a hosted ancestor is found, and `"indeterminate"` if ancestry could not be read
 * while a hosted run is active.
 */
export async function isInHostedProcessTree(
  peer: AgentPeerProcess,
): Promise<HostedDescendantResult> {
  if (activeHostedPids.size === 0) return "outside";
  if (isValidPid(peer.ppid) && activeHostedPids.has(peer.ppid)) return "hosted";
  if (isValidPid(peer.pid) && activeHostedPids.has(peer.pid)) return "hosted";
  const start = isValidPid(peer.ppid) ? peer.ppid : isValidPid(peer.pid) ? peer.pid : null;
  if (start === null) return "indeterminate";
  if (process.platform === "linux") {
    return linuxClassifyHostedAncestor(start, activeHostedPids);
  }
  const table =
    process.platform === "win32"
      ? await readSnapshot("powershell.exe", [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          WINDOWS_PARENTS,
        ])
      : await readSnapshot("ps", ["-eo", "pid=,ppid="]);
  if (!table || table.size === 0) return "indeterminate";
  return classifyHostedAncestor(start, (pid) => table.get(pid) ?? null, activeHostedPids);
}

/** Test-only helper to inspect or clear active hosted PIDs. */
export const hostedProcessTreeForTests = {
  size: () => activeHostedPids.size,
  has: (pid: number) => activeHostedPids.has(pid),
  clear: () => activeHostedPids.clear(),
};
