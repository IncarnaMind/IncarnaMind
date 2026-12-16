import { writeSync } from "node:fs";
import { join } from "node:path";
import { identity, readJson } from "./instanceFiles";

/**
 * Formats one plain terminal line telling a developer which running copy holds `folder`,
 * including its PID and start time from `instance-info.json` when available.
 */
export function anotherCopyTerminalLine(folder: string): string {
  let info: unknown = null;
  try {
    info = readJson(join(folder, "instance-info.json"));
  } catch {
    info = null;
  }
  const owner = identity(info) ? ` (pid ${info.pid}, started ${info.startedAt})` : "";
  return `Another copy of IncarnaMind is already running with ${folder}${owner}. Quit it to start this one.`;
}

/**
 * Writes the terminal notice before exiting on an unpackaged second launch; packaged second
 * launches stay silent and let the running owner bring its window forward.
 */
export function notifyAnotherCopyInDev(
  folder: string,
  packaged: boolean,
  report?: (what: string, error: unknown) => void,
  write: (line: string) => void = (line) => writeSync(2, `${line}\n`),
): void {
  if (packaged) return;
  try {
    write(anotherCopyTerminalLine(folder));
  } catch (error) {
    report?.("app.anotherCopyNoticeFailed", error);
  }
}
