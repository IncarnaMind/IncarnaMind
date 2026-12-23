import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join } from "node:path";

/** Where Anthropic's installer keeps the versions its launcher points at. */
export const claudeVersionsDir = (home: string): string => join(home, ".local", "share", "claude");

/**
 * Whether the `claude` found is the copy Anthropic's installer put there, which the same installer
 * updates (#5055); Homebrew, npm and WinGet copies are theirs to update.
 */
export async function installedByAnthropic(
  binary: string | null,
  { launcher, home }: { launcher: string; home: string },
): Promise<boolean> {
  if (binary === null || !existsSync(claudeVersionsDir(home))) return false;
  const real = (path: string) => realpath(path).catch(() => path);
  return (await real(binary)) === (await real(launcher));
}
