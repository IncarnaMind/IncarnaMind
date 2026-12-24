import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * A value of Codex's `-c key=value`, which it reads as TOML: a JSON string or array is one. What
 * Windows' cmd.exe acts on is written as a TOML escape, so a path holding `&` or `%` reaches Codex
 * whole through npm's `codex.cmd`, whose `%*` reads the command line a second time.
 */
export const toml = (value: string | readonly string[]) =>
  JSON.stringify(value).replace(
    /[&|<>^%!()\u007f]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

/**
 * Instructions on Codex's command line. As TOML, a line break is written `\n`: none reaches the
 * command line, which on Windows cmd.exe would cut at it.
 */
export const instructionsGiven = (text: string): string[] => [
  "-c",
  `developer_instructions=${toml(text)}`,
];

/**
 * Instructions as the settings of the run's own working folder, which Codex reads once told to
 * trust that folder: a check's rules are too long for a Windows command line, which through a .cmd
 * file ends at about 8,000 characters (#4036).
 */
export async function instructionsInFolder(work: string, text: string): Promise<string[]> {
  const settings = join(work, ".codex");
  await mkdir(settings, { mode: 0o700 });
  await writeFile(join(settings, "config.toml"), `developer_instructions = ${toml(text)}\n`, {
    mode: 0o600,
  });
  const trusted = [...new Set([work, await realpath(work)])].map(
    (path) => `${toml(path)}={trust_level="trusted"}`,
  );
  return ["-c", `projects={${trusted.join(",")}}`];
}

/** Whether what Codex would send its model, as its preflight prints it, holds `text` whole. */
export function sendsText(printed: string, text: string): boolean {
  try {
    return JSON.stringify(JSON.parse(printed)).includes(JSON.stringify(text).slice(1, -1));
  } catch {
    return false;
  }
}
