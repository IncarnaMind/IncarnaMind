/**
 * What runs of the User's own AI a crash or a forced end left running on Windows (#5168). Nothing
 * follows a run's tree there, so only its first process is noted, and one started as a `.cmd` has
 * ended by the next start while the program under it goes on.
 */
import { execFile } from "node:child_process";
import type { SeenProcess } from "./agentProcessTree";

export interface WindowsProcess {
  pid: number;
  ppid: number;
  startedMs: number;
}

/** Noted a moment after it started: a process with the same number and another start is not it. */
const SAME_START_MS = 10_000;
// PowerShell's first start takes 4.5 s on a busy computer.
const LIST_MS = 30_000;
// No cmdlet of a module: PowerShell can look for one for half a minute.
const LIST =
  '([wmisearcher]"SELECT ProcessId,ParentProcessId,CreationDate FROM Win32_Process").Get() | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate)" }';

/** Reads `pid ppid yyyymmddHHMMSS.ffffff±minutes`, the time as WMI gives it, with its offset from UTC. */
export function windowsProcessesOf(output: string): WindowsProcess[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const [, pid, ppid, y, mo, d, h, mi, s, ms, offset] =
      /^(\d+) (\d+) (\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)\.(\d{3})\d*([+-]\d+)$/.exec(
        line.trim(),
      ) ?? [];
    if (pid === undefined) return [];
    const local = Date.UTC(
      Number(y),
      Number(mo) - 1,
      Number(d),
      Number(h),
      Number(mi),
      Number(s),
      Number(ms),
    );
    const startedMs = local - Number(offset) * 60_000;
    return [{ pid: Number(pid), ppid: Number(ppid), startedMs }];
  });
}

/** The processes to end, each with what is under it: those noted, or what one that has ended started at once. */
export function leftOnWindows(
  noted: readonly SeenProcess[],
  rows: readonly WindowsProcess[],
): number[] {
  return noted.flatMap(({ pid, started }) => {
    const startedMs = Date.parse(started);
    const then = rows.filter((row) => Math.abs(row.startedMs - startedMs) <= SAME_START_MS);
    const itself = then.filter((row) => row.pid === pid);
    const left = itself.length > 0 ? itself : then.filter((row) => row.ppid === pid);
    return left.map((row) => row.pid);
  });
}

export const listOnWindows = (): Promise<WindowsProcess[] | null> =>
  new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", LIST],
      { timeout: LIST_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (error, out) => {
        if (error) console.warn("Could not list the computer's processes:", error.message);
        resolve(error ? null : windowsProcessesOf(out));
      },
    );
  });

export const endOnWindows = (pid: number): Promise<void> =>
  new Promise((resolve) => {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve());
  });
