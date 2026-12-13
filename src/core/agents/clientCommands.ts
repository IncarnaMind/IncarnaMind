/**
 * Formatting helpers for agent MCP configuration snippets and CLI setup commands (#351, ADR-0019).
 */
import type { AgentLaunch } from "../api";

export type ClientPlatform = "darwin" | "win32" | "linux" | (string & {});

/** The name IncarnaMind has in every agent's settings. */
export const SERVER_KEY = "incarnamind";

function toBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The server's entry, as most agents' `mcpServers` settings take it. */
export const serverEntry = (launch: AgentLaunch) => ({
  command: launch.command,
  args: launch.args,
  env: launch.env,
});

/** Settings to paste: `{ "mcpServers": { "incarnamind": … } }`. */
export const mcpServersSnippet = (launch: AgentLaunch) =>
  `${JSON.stringify({ mcpServers: { [SERVER_KEY]: serverEntry(launch) } }, null, 2)}\n`;

/** Settings to paste where the agent's screen asks for the server's `type`. */
export const typedSnippet = (launch: AgentLaunch) =>
  `${JSON.stringify({ mcpServers: { [SERVER_KEY]: { type: "stdio", ...serverEntry(launch) } } }, null, 2)}\n`;

/** A word quoted for the User's shell: Windows' (PowerShell) or a POSIX one. */
export function quote(word: string, platform: ClientPlatform): string {
  if (platform === "win32") return `"${word.replaceAll('"', '`"')}"`;
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

/** The server's environment as a command's flags: `--env NAME=value` for each. */
export function envFlags(flag: string, launch: AgentLaunch, platform: ClientPlatform): string[] {
  return Object.entries(launch.env).flatMap(([name, value]) => [
    flag,
    quote(`${name}=${value}`, platform),
  ]);
}

/** The server's command and its arguments, quoted for the User's shell. */
export const commandWords = (launch: AgentLaunch, platform: ClientPlatform) =>
  [launch.command, ...launch.args].map((word) => quote(word, platform));

/** The line that adds IncarnaMind to Claude Code, for every project. */
export function claudeCodeCommand(launch: AgentLaunch, platform: ClientPlatform): string {
  return [
    "claude mcp add --scope user",
    // Claude Code's variadic --env consumes a server name placed after it (#1998).
    SERVER_KEY,
    ...envFlags("--env", launch, platform),
    "--",
    ...commandWords(launch, platform),
  ].join(" ");
}

/** Cursor's install link: it shows the server and asks the User to install it. */
export function cursorLink(launch: AgentLaunch): string {
  const config = toBase64(JSON.stringify(serverEntry(launch)));
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=${SERVER_KEY}&config=${encodeURIComponent(config)}`;
}
