import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isWindowsCloudAttributes } from "../core/decks/places";

function powershellPath(): string {
  const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || "C:\\Windows";
  const systemPowershell = join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  return existsSync(systemPowershell) ? systemPowershell : "powershell.exe";
}

// Asks for a file's attributes only, which never downloads it. Paths come by standard input: their
// characters aren't those of the console's code page, and a folder's are too long for one command.
// No cmdlet, not even New-Object: PowerShell looks for the module of one, which can take forever.
export const WINDOWS_ATTRIBUTES_SCRIPT = [
  "$in = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)",
  "while ($null -ne ($p = $in.ReadLine())) {",
  "  try { [int][IO.File]::GetAttributes($p) } catch {",
  "    $lp = if ($p.StartsWith('\\\\?\\')) { $p } elseif ($p.StartsWith('\\\\')) { '\\\\?\\UNC\\' + $p.Substring(2) } else { '\\\\?\\' + $p }",
  "    try { [int][IO.File]::GetAttributes($lp) } catch { -1 }",
  "  }",
  "}",
].join("\n");

const START_MS = 10_000;
const EACH_MS = 20;

/** The Win32 attributes of each file, -1 where they can't be told. */
export function windowsAttributes(paths: readonly string[]): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      powershellPath(),
      ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_ATTRIBUTES_SCRIPT],
      {
        windowsHide: true,
        timeout: START_MS + EACH_MS * paths.length,
        stdio: ["pipe", "pipe", "ignore"],
      },
    );
    let answered = "";
    child.stdout.setEncoding("utf8").on("data", (piece: string) => {
      answered += piece;
    });
    child.stdin.on("error", reject).end(`${paths.join("\r\n")}\r\n`);
    child.once("error", reject);
    child.once("close", () => {
      const lines = answered.trim().split(/\r?\n/).map(Number);
      if (lines.length === paths.length) resolve(lines);
      else reject(new Error(`Asked ${paths.length} files' attributes, told ${lines.length}.`));
    });
  });
}

const TOGETHER_MS = 25;

/**
 * Whether a file on Windows is a cloud placeholder (OneDrive's online-only files), told without
 * downloading it; false when it can't be told. One process at a time answers all that wait.
 *
 * Of the files stored here, only those small enough for NTFS to keep in its own table are asked
 * about. One told to be stored isn't asked about again at the same `size`.
 */
export function createCloudPlaceholderCheck(attributes = windowsAttributes) {
  let asked: { path: string; answer: (is: boolean | null) => void }[] = [];
  let looking = false;
  const stored = new Set<string>();

  const look = async () => {
    const batch = asked;
    asked = [];
    try {
      const told = await attributes(batch.map(({ path }) => path));
      batch.forEach(({ answer }, at) => {
        const its = told[at] ?? -1;
        answer(its < 0 ? null : isWindowsCloudAttributes(its));
      });
    } catch (error) {
      console.warn(`Couldn't tell which of ${batch.length} files are online-only.`, error);
      for (const { answer } of batch) answer(null);
    }
    looking = false;
    lookSoon();
  };
  const lookSoon = () => {
    if (looking || asked.length === 0) return;
    looking = true;
    setTimeout(() => void look(), TOGETHER_MS);
  };

  return async (path: string, size?: number): Promise<boolean> => {
    const file = `${size}:${path}`;
    if (size !== undefined && stored.has(file)) return false;
    const is = await new Promise<boolean | null>((answer) => {
      asked.push({ path, answer });
      lookSoon();
    });
    if (is === false && size !== undefined) stored.add(file);
    return is ?? false;
  };
}

export const isWindowsPlaceholder =
  process.platform === "win32" ? createCloudPlaceholderCheck() : undefined;
