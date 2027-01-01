import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import { isRecord } from "../src/core/errors";
import { homeEnv } from "../tests/helpers/home";

export interface OwnerFileHolder {
  pid: number;
  release(): Promise<void>;
}

export interface HoldOptions {
  /** What other programs may still do with the file: read it, as Word leaves it, or nothing. */
  share?: "Read" | "None";
  /** What the holder opens it for. With `share` "None", only "ReadWrite" keeps Node from reading it. */
  access?: "Read" | "ReadWrite";
  /** A file the holder saves as a new `file` in the old one's place, held from its first byte. */
  saving?: string;
}

/** Holds a file open in a process of its own, as another program does on Windows. */
export async function holdOwnerFile(
  file: string,
  log: string,
  { share = "Read", saving, access = "Read" }: HoldOptions = {},
): Promise<OwnerFileHolder> {
  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$file = $env:INCARNAMIND_TEST_OWNER_FILE
$log = $env:INCARNAMIND_TEST_OWNER_HOLDER_LOG
function Write-Event($value) {
  $json = $value | ConvertTo-Json -Compress
  [System.IO.File]::AppendAllText($log, $json + [System.Environment]::NewLine, [System.Text.UTF8Encoding]::new($false))
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}
$stream = $null
$started = $null
try {
  if ($env:INCARNAMIND_TEST_OWNER_SAVING) {
    # Held from its first byte: between a finished save and the hold, the app could read it (#4184).
    $saved = [System.IO.File]::ReadAllBytes($env:INCARNAMIND_TEST_OWNER_SAVING)
    [System.IO.File]::Delete($file)
    $stream = [System.IO.File]::Open($file, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::${share})
    $stream.Write($saved, 0, $saved.Length)
    $stream.Flush($true)
  } else {
    $stream = [System.IO.File]::Open($file, [System.IO.FileMode]::Open, [System.IO.FileAccess]::${access}, [System.IO.FileShare]::${share})
  }
  $started = [System.DateTimeOffset]::UtcNow
  Write-Event(@{ event = 'holding'; pid = $PID; at = $started.ToString('o'); file = $file; share = '${share}'; deleteShared = $false })
  if ([Console]::In.ReadLine() -ne 'release') { throw 'The owner-file holder closed without being released.' }
} finally {
  if ($stream) {
    $stream.Dispose()
    $ended = [System.DateTimeOffset]::UtcNow
    Write-Event(@{ event = 'released'; pid = $PID; at = $ended.ToString('o'); file = $file; heldMs = [long]($ended - $started).TotalMilliseconds })
  }
}
`;
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: {
      ...process.env,
      ...homeEnv(dirname(log)),
      INCARNAMIND_TEST_OWNER_FILE: file,
      INCARNAMIND_TEST_OWNER_HOLDER_LOG: log,
      INCARNAMIND_TEST_OWNER_SAVING: saving ?? "",
    },
    windowsHide: true,
    stdio: "pipe",
  });
  const errors: string[] = [];
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (text: string) => errors.push(text));
  child.stdin.on("error", (error) => errors.push(String(error)));
  const closed = once(child, "close");
  const pid = await bounded(waitForHolder(child, errors), closed, child, errors, "startup");
  let released: Promise<void> | undefined;
  const release = async () => {
    child.stdin.end("release\n");
    const [code, signal] = await bounded(closed, closed, child, errors, "release");
    if (code !== 0 || signal !== null)
      throw new Error(`The owner-file holder failed: ${code}/${signal}. ${errors.join("")}`);
  };
  return { pid, release: () => (released ??= release()) };
}

async function bounded<T>(
  promise: Promise<T>,
  closed: Promise<unknown>,
  child: ChildProcessWithoutNullStreams,
  errors: string[],
  action: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`The owner-file holder ${action} timed out. ${errors.join("")}`)),
      30_000,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function waitForHolder(child: ChildProcessWithoutNullStreams, errors: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    let ready = false;
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (!ready)
        reject(
          new Error(`The owner-file holder ended early: ${code}/${signal}. ${errors.join("")}`),
        );
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (ready) return;
      try {
        const value: unknown = JSON.parse(line.replace(/^\uFEFF/, ""));
        if (
          !isRecord(value) ||
          value.event !== "holding" ||
          value.pid !== child.pid ||
          value.deleteShared !== false
        )
          throw new Error("The owner-file holder did not confirm its no-delete-sharing handle.");
        ready = true;
        resolve(value.pid as number);
      } catch (error) {
        reject(error);
      }
    });
  });
}
