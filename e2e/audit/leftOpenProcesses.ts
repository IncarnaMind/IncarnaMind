import { execFileSync } from "node:child_process";
import type { ElectronApplication } from "@playwright/test";

export interface Proc {
  pid: number;
  parent: number;
  name: string;
  /** When it started, so a number used again is not taken for the same process. */
  started: string;
  cpuS: number;
  workingMb: number;
  privateMb: number;
  handles: number;
  threads: number;
  writtenKb: number;
}

const powershell = (script: string) =>
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });

/** Names and numbers only: a command line may hold keys. */
const LIST = `
$ErrorActionPreference = 'Stop'
$rows = @(Get-CimInstance -Query 'SELECT ProcessId, ParentProcessId, Name, CreationDate, KernelModeTime, UserModeTime, WorkingSetSize, PrivatePageCount, HandleCount, ThreadCount, WriteTransferCount FROM Win32_Process' | Where-Object { $_.CreationDate } | ForEach-Object {
  @{ pid = [int]$_.ProcessId; parent = [int]$_.ParentProcessId; name = $_.Name; started = $_.CreationDate.ToString('o'); cpu = [double]($_.KernelModeTime + $_.UserModeTime) / 1e7; ws = [double]$_.WorkingSetSize; priv = [double]$_.PrivatePageCount; handles = [int]$_.HandleCount; threads = [int]$_.ThreadCount; written = [double]$_.WriteTransferCount }
})
ConvertTo-Json -InputObject $rows -Compress
`;

const mb = (bytes: number) => Math.round((bytes / 1_048_576) * 10) / 10;

export function allProcesses(): Proc[] {
  const rows = JSON.parse(powershell(LIST).replace(/^\uFEFF/, "")) as Record<string, never>[];
  return rows.map((row) => ({
    pid: Number(row.pid),
    parent: Number(row.parent),
    name: String(row.name),
    started: String(row.started),
    cpuS: Math.round(Number(row.cpu) * 1000) / 1000,
    workingMb: mb(Number(row.ws)),
    privateMb: mb(Number(row.priv)),
    handles: Number(row.handles),
    threads: Number(row.threads),
    writtenKb: Math.round(Number(row.written) / 1024),
  }));
}

/** The process `root` and every one below it. */
export function processTree(root: number, all = allProcesses()): Proc[] {
  const top = all.find((each) => each.pid === root);
  if (!top) return [];
  const tree = [top];
  for (let at = 0; at < tree.length; at++) {
    const parent = tree[at];
    if (!parent) break;
    for (const each of all)
      if (each.parent === parent.pid && each.started >= parent.started && !tree.includes(each))
        tree.push(each);
  }
  return tree;
}

/** Those of `before` that still run, and any other process one of them started since. */
export function stillRunning(before: readonly Proc[]): Proc[] {
  const all = allProcesses();
  const same = (each: Proc) =>
    before.some((was) => was.pid === each.pid && was.started === each.started);
  return all.filter(
    (each) =>
      same(each) ||
      before.some((was) => was.pid === each.parent && each.started >= was.started && !same(each)),
  );
}

export async function rolesOf(app: ElectronApplication): Promise<Record<number, string>> {
  return app.evaluate(({ app: electron }) =>
    Object.fromEntries(
      electron
        .getAppMetrics()
        .map((each) => [each.pid, each.name || each.serviceName || each.type] as const),
    ),
  );
}

export const total = (tree: readonly Proc[], of: "cpuS" | "workingMb" | "privateMb" | "handles") =>
  Math.round(tree.reduce((sum, each) => sum + each[of], 0) * 10) / 10;

export const tellTree = (tree: readonly Proc[], roles: Record<number, string> = {}) =>
  tree
    .map(
      (each) =>
        `${roles[each.pid] ?? each.name} ${each.privateMb}/${each.workingMb} MB ${each.handles} h ${each.threads} t`,
    )
    .join(" | ");

/** Processor seconds and KB written by each process between two lists. */
export function used(before: readonly Proc[], after: readonly Proc[], roles = {}) {
  const names = roles as Record<number, string>;
  return after
    .map((each) => {
      const was = before.find((one) => one.pid === each.pid && one.started === each.started);
      return {
        name: names[each.pid] ?? each.name,
        cpuS: Math.round((each.cpuS - (was?.cpuS ?? 0)) * 100) / 100,
        writtenKb: each.writtenKb - (was?.writtenKb ?? 0),
      };
    })
    .filter((each) => each.cpuS > 0 || each.writtenKb > 0)
    .sort((a, b) => b.cpuS - a.cpuS);
}

/** Stops every thread of these processes for `ms`, as the computer's sleep does: no timer fires, and the clock goes on. */
export function freeze(pids: readonly number[], ms: number): string {
  return powershell(`
$ErrorActionPreference = 'Stop'
Add-Type -Namespace LeftOpen -Name Nt -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h); [DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr h);'
$held = @()
foreach ($id in @(${pids.join(",")})) {
  try { $one = [System.Diagnostics.Process]::GetProcessById($id); $null = $one.Handle; $held += $one } catch { }
}
foreach ($one in $held) { $null = [LeftOpen.Nt]::NtSuspendProcess($one.Handle) }
try { Start-Sleep -Milliseconds ${Math.round(ms)} }
finally { foreach ($one in $held) { $null = [LeftOpen.Nt]::NtResumeProcess($one.Handle) } }
"$($held.Count) processes stood still"
`).trim();
}

/** Ends one process by its number, as Task Manager does, leaving those it started. */
export const endProcess = (pid: number) =>
  powershell(`Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue`);

/** Minimises (6) or restores (9) the front window of a process from outside. */
export const showWindow = (pid: number, how: 6 | 9) =>
  powershell(`
Add-Type -Namespace LeftOpen -Name User -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int how); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);'
$handle = [System.Diagnostics.Process]::GetProcessById(${pid}).MainWindowHandle
$null = [LeftOpen.User]::ShowWindowAsync($handle, ${how})
Start-Sleep -Milliseconds 1500
"window $($handle -ne 0), minimised $([LeftOpen.User]::IsIconic($handle))"
`).trim();
