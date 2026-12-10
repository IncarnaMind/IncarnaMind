/**
 * The agents IncarnaMind is set up in (#351, ADR-0019, #3374): the agents in
 * wide use, each set up the least-effort way its own documentation gives,
 * and "Other agent" for the rest, with settings to copy. A setup is one of:
 *
 * - "bundle": Claude's desktop app installs an `.mcpb` bundle opened with it
 *   (the shim inside, run on the app's own Node);
 * - "link": the agent's app installs a server from a link of its own (Cursor);
 * - "command": the agent's own line that adds a server, for the User to run;
 *   IncarnaMind never runs another program's command;
 * - "file": IncarnaMind adds itself to the agent's settings file, shown first,
 *   with Undo, only where the file is plain JSON or TOML that is neither synced
 *   nor managed, and holds no comments; a file the agent also keeps its own state
 *   in (Claude Code's) is written with a backup and only whole (`SettingsFile.backup`);
 * - "manual": the settings to paste, worded for the agent's own screen.
 *
 * An agent is on this computer where its installer left it: its app, a command
 * on the PATH, its program, or its extension in an editor (`isInstalled`). The
 * documentation each setup follows is cited beside it, as it stood on 2026-11-19.
 */
import { join } from "node:path";
import { AGENT_SOCKET_ENV, HIDDEN_KEY } from "../../shared/agentSocket";
import type { AgentLaunch } from "../api";
import { isRecord } from "../errors";
import {
  AGENT_CLIENT_DEFINITIONS,
  asksOutsideNote,
  type ClientDefinition,
  claudeCodeCommand,
  clientWaitsForToolsListed,
  cursorLink,
  isCommandLineProgram,
  isNoteConversationClient,
  isSealedCheckClient,
  mcpServersSnippet,
  NOTE_CONVERSATION_CLIENTS,
  type NoteConversationClientId,
  type PromptLink,
  SERVER_KEY,
  type SealedCheckClientId,
  type SettingsFile,
  type SettingsFormat,
  serverEntry,
} from "./clientDefinitions";
import { SKILL_NAME } from "./skill";

export { isAcpCheckClient, VERIFIED_ACP_CHECK_CLIENTS } from "./clientDefinitions";
export {
  AGENT_CLIENT_DEFINITIONS,
  asksOutsideNote,
  type ClientDefinition,
  claudeCodeCommand,
  clientWaitsForToolsListed,
  cursorLink,
  isCommandLineProgram,
  isNoteConversationClient,
  isSealedCheckClient,
  mcpServersSnippet,
  NOTE_CONVERSATION_CLIENTS,
  type NoteConversationClientId,
  type PromptLink,
  SERVER_KEY,
  type SealedCheckClientId,
  type SettingsFile,
  type SettingsFormat,
  serverEntry,
};

/** The settings files IncarnaMind wrote for a pairing's agent, if it writes any. */
export function settingsFilesFor(client: string | null): readonly SettingsFile[] {
  return clientDefinition(client)?.files ?? [];
}

/** The Agent Skill's file in each folder the agent reads Skills from, the one IncarnaMind writes first. */
export function skillPathsFor(home: string, client: string | null): string[] {
  return (clientDefinition(client)?.skills ?? []).map((folder) =>
    join(home, ...folder, SKILL_NAME, "SKILL.md"),
  );
}

/** The Skill's file in every folder any agent reads Skills from: the only places IncarnaMind writes one. */
export function everySkillPath(home: string): string[] {
  return [...new Set(AGENT_CLIENT_DEFINITIONS.flatMap((each) => skillPathsFor(home, each.id)))];
}

export function clientDefinition(id: unknown): ClientDefinition | null {
  return AGENT_CLIENT_DEFINITIONS.find((each) => each.id === id) ?? null;
}

/** The link that opens the agent with `prompt` typed; null where it has none, or the prompt is too long for it. */
export function promptLinkFor(client: string | null, prompt: string): string | null {
  const form = clientDefinition(client)?.prompt;
  if (!form) return null;
  const link = form.link(prompt);
  return (form.of === "link" ? link.length : prompt.length) <= form.most ? link : null;
}

/** The link that brings the agent's app forward without starting a chat; null where it has none. */
export const frontLinkFor = (client: string | null): string | null =>
  clientDefinition(client)?.front ?? null;

/** Where this computer has its apps and commands, to tell which agents are installed (#3644). */
export interface InstallPlaces {
  home: string;
  platform: NodeJS.Platform;
  /**
   * The folders apps are installed in: macOS's Applications folders, Windows' program folders,
   * Linux's folders of launchers (`.desktop` files).
   */
  applications: readonly string[];
  /** The folders on the PATH a terminal of the User's has. */
  commandFolders: readonly string[];
}

/** How `isInstalled` reads the disk. */
export interface InstallLook {
  exists(path: string): Promise<boolean>;
  /** A file the User's account may run. */
  runnable(path: string): Promise<boolean>;
  /** The file's text; null where there is none. */
  read(path: string): Promise<string | null>;
  /** The names in a folder; none where there is no folder. */
  list(folder: string): Promise<readonly string[]>;
}

/** The folders under the home folder each editor keeps its extensions in. */
const EXTENSION_FOLDERS = [
  [".vscode", "extensions"],
  [".vscode-insiders", "extensions"],
  [".vscode-oss", "extensions"],
  [".cursor", "extensions"],
  [".devin", "extensions"],
  [".windsurf", "extensions"],
] as const;

/**
 * Whether an editor has the extension `id` (`publisher.name`). The editor lists the extensions it
 * has in `extensions.json`; one uninstalled stays in the folder until the editor restarts, named in
 * `.obsolete`, so the folder is read only where there is no list.
 */
async function extensionInstalled(id: string, home: string, look: InstallLook): Promise<boolean> {
  const wanted = id.toLowerCase();
  for (const segments of EXTENSION_FOLDERS) {
    const folder = join(home, ...segments);
    const listed = listedExtensions(await look.read(join(folder, "extensions.json")));
    if (listed !== null) {
      if (listed.includes(wanted)) return true;
      continue;
    }
    const obsolete = Object.keys(parsedObject(await look.read(join(folder, ".obsolete"))));
    const names = await look.list(folder);
    if (
      names.some((name) => name.toLowerCase().startsWith(`${wanted}-`) && !obsolete.includes(name))
    ) {
      return true;
    }
  }
  return false;
}

/** The ids in an editor's `extensions.json`, lowercased; null where it has no such list. */
function listedExtensions(text: string | null): string[] | null {
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  return parsed.flatMap((entry) => {
    const id = isRecord(entry) && isRecord(entry.identifier) ? entry.identifier.id : undefined;
    return typeof id === "string" ? [id.toLowerCase()] : [];
  });
}

function parsedObject(text: string | null): Record<string, unknown> {
  if (text === null) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** What a command may be called on Windows, where its name carries the kind of file it is. */
const WINDOWS_COMMAND_ENDINGS = [".exe", ".cmd", ".bat", ".com"];

/** Whether the agent's own command-line program is installed on this computer (`commands` or `homePrograms`). */
export async function isCommandInstalled(
  client: ClientDefinition,
  places: Pick<InstallPlaces, "home" | "platform" | "commandFolders">,
  look: Pick<InstallLook, "runnable">,
  commands = client.noteCommands ?? client.commands,
): Promise<boolean> {
  const candidates: string[] = [
    ...(commands ?? []).flatMap((command) =>
      (places.platform === "win32"
        ? WINDOWS_COMMAND_ENDINGS.map((end) => command + end)
        : [command]
      ).flatMap((name) => places.commandFolders.map((folder) => join(folder, name))),
    ),
    ...(client.homePrograms ?? []).map((segments) => join(places.home, ...segments)),
  ];
  for (const path of candidates) if (await look.runnable(path)) return true;
  return false;
}

/**
 * Whether the agent is installed: its app, a command of its on the PATH, its program in the home
 * folder, or its extension in an editor. A folder it keeps settings in is no sign, since it stays
 * when the agent is uninstalled (#3644).
 */
export async function isInstalled(
  client: ClientDefinition,
  places: InstallPlaces,
  look: InstallLook,
): Promise<boolean> {
  const system =
    places.platform === "darwin" || places.platform === "win32" ? places.platform : "linux";
  for (const segments of client.installs?.[system] ?? []) {
    for (const folder of places.applications) {
      if (await look.exists(join(folder, ...segments))) return true;
    }
  }
  if (await isCommandInstalled(client, places, look, client.commands)) return true;
  if (!client.extension) return false;
  return extensionInstalled(client.extension, places.home, look);
}

/** A TOML basic string: JSON's escapes are TOML's. */
const tomlString = (value: string) => JSON.stringify(value);

/**
 * Codex's table for IncarnaMind. `ask` writes a whole Answer (47 s at the
 * 95th percentile under load in the agent evaluation), close to Codex's
 * default Tool timeout of 60 s, so IncarnaMind's Tools get 2 minutes.
 */
export function codexTable(launch: AgentLaunch): string {
  const env = Object.entries(launch.env)
    .map(([name, value]) => `${name} = ${tomlString(value)}`)
    .join(", ");
  return [
    `[mcp_servers.${SERVER_KEY}]`,
    `command = ${tomlString(launch.command)}`,
    `args = [${launch.args.map(tomlString).join(", ")}]`,
    `env = { ${env} }`,
    "tool_timeout_sec = 120",
    "",
  ].join("\n");
}

/** Codex's settings with IncarnaMind's table in place of any it had, or added at the end. */
export function withCodexTable(before: string | null, table: string): string {
  const text = before ?? "";
  const without = withoutCodexTable(text);
  const base = without.trimEnd();
  return base === "" ? table : `${base}\n\n${table}`;
}

/** Codex's settings without IncarnaMind's table; unchanged if it has none. */
export function withoutCodexTable(text: string): string {
  const lines = text.split("\n");
  const header = `[mcp_servers.${SERVER_KEY}]`;
  const start = lines.findIndex((line) => line.trim() === header);
  if (start === -1) return text;
  let end = lines.findIndex((line, index) => index > start && /^\s*\[/.test(line));
  if (end === -1) end = lines.length;
  return [...lines.slice(0, start), ...lines.slice(end)].join("\n").replace(/\n{3,}/g, "\n\n");
}

/** A TOML basic string, as `tomlString` writes one. */
const BASIC = /"(?:[^"\\]|\\.)*"/.source;
const COMMAND_LINE = new RegExp(`^\\s*command\\s*=\\s*(${BASIC})\\s*(?:#.*)?$`);
const ENV_LINE = /^\s*env\s*=(.*)$/;
/** One `NAME = "value"` of an inline table, and the comma after it or the brace that closes it. */
const INLINE_PAIR = new RegExp(`([A-Za-z0-9_-]+)\\s*=\\s*(${BASIC})\\s*(?:,\\s*|(?=\\}))`, "y");

/** A basic string's value; null where its escapes aren't the ones JSON shares with TOML. */
function basicValue(quoted: string): string | null {
  try {
    const value: unknown = JSON.parse(quoted);
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

/**
 * A TOML inline table of basic strings as `codexTable` writes one (`{ NAME = "value", … }`, with a
 * comment allowed after it), read pair by pair from its opening brace to its closing one; null for
 * anything else.
 */
function inlineStrings(text: string): Map<string, string> | null {
  const open = /^\s*\{\s*/.exec(text);
  if (!open) return null;
  const pairs = new Map<string, string>();
  INLINE_PAIR.lastIndex = open[0].length;
  let at = INLINE_PAIR.lastIndex;
  for (let found = INLINE_PAIR.exec(text); found !== null; found = INLINE_PAIR.exec(text)) {
    const [, name = "", quoted = ""] = found;
    const value = basicValue(quoted);
    if (value === null) return null;
    pairs.set(name, value);
    at = INLINE_PAIR.lastIndex;
  }
  return /^\}\s*(?:#.*)?$/.test(text.slice(at)) ? pairs : null;
}

/**
 * IncarnaMind's entry in a settings file, as written there, where that entry holds `token` (the
 * pairing's key, or "" for any): the program it starts and the socket it reaches, each null where
 * the entry gives it in no form this reads; null where the file holds no such entry or can't be
 * read. Nothing else in the file is read.
 */
export function writtenEntry(
  format: SettingsFormat,
  text: string,
  token: string,
): { command: string | null; socket: string | null } | null {
  if (format === "codex-toml") {
    const lines = text.split("\n");
    const start = lines.findIndex((line) => line.trim() === `[mcp_servers.${SERVER_KEY}]`);
    if (start === -1) return null;
    const end = lines.findIndex((line, index) => index > start && /^\s*\[/.test(line));
    const table = lines.slice(start + 1, end === -1 ? undefined : end);
    if (!table.some((line) => line.includes(token))) return null;
    const command = table.map((line) => COMMAND_LINE.exec(line)?.[1]).find(Boolean);
    const env = table.map((line) => ENV_LINE.exec(line)?.[1]).find((found) => found !== undefined);
    return {
      command: command === undefined ? null : basicValue(command),
      socket: env === undefined ? null : (inlineStrings(env)?.get(AGENT_SOCKET_ENV) ?? null),
    };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    const servers = isRecord(parsed) ? parsed.mcpServers : null;
    const entry = isRecord(servers) ? servers[SERVER_KEY] : undefined;
    if (entry === undefined || !JSON.stringify(entry).includes(token)) return null;
    if (!isRecord(entry)) return { command: null, socket: null };
    const socket = isRecord(entry.env) ? entry.env[AGENT_SOCKET_ENV] : null;
    return {
      command: typeof entry.command === "string" ? entry.command : null,
      socket: typeof socket === "string" ? socket : null,
    };
  } catch {
    return null;
  }
}

/** The program IncarnaMind's entry starts, as `writtenEntry` reads it. */
export const writtenCommand = (format: SettingsFormat, text: string, token: string) =>
  writtenEntry(format, text, token)?.command ?? null;

/** Whether a settings file holds nothing but the empty frame IncarnaMind's entry left. */
export function isEmptySettings(format: SettingsFormat, text: string): boolean {
  if (text.trim() === "") return true;
  if (format === "codex-toml") return false;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
    const entries = Object.entries(parsed);
    const [only] = entries;
    return (
      entries.length === 1 &&
      only?.[0] === "mcpServers" &&
      typeof only[1] === "object" &&
      only[1] !== null &&
      Object.keys(only[1]).length === 0
    );
  } catch {
    return false;
  }
}

/** Where the copy of a state file, as it was before IncarnaMind's entry, is kept. */
export const backupPathOf = (path: string) => `${path}.incarnamind-backup`;

/**
 * Whether `JSON.parse` has already lost digits of a number, which can't be written back as it
 * was. It judges the value alone, not the source text some runtimes leave out of a reviver, so
 * where that is missing it refuses too: any whole number past the safe range, however written.
 */
export const isInexactNumber = (value: unknown) =>
  typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value);

/**
 * An `mcpServers` settings file with IncarnaMind's entry set (`entry`) or
 * taken out (null). Throws when the file isn't a JSON object, or holds a whole number JSON
 * can't write back exactly, so nothing of the User's is lost: they are given the settings to
 * paste instead.
 */
export function withMcpServersEntry(
  before: string | null,
  entry: object | null,
  dropEmpty = false,
): string {
  let settings: Record<string, unknown> = {};
  if (before !== null && before.trim() !== "") {
    let inexact = false;
    const parsed: unknown = JSON.parse(before, (_key, value: unknown) => {
      if (isInexactNumber(value)) inexact = true;
      return value;
    });
    if (inexact) throw new Error("The settings file holds a number that can't be kept exactly.");
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("The settings file isn't a JSON object.");
    }
    settings = parsed as Record<string, unknown>;
  }
  const servers = settings.mcpServers;
  if (
    servers !== undefined &&
    (typeof servers !== "object" || servers === null || Array.isArray(servers))
  ) {
    throw new Error("The settings file's mcpServers isn't an object.");
  }
  const next: Record<string, unknown> = { ...(servers as Record<string, unknown> | undefined) };
  if (entry) next[SERVER_KEY] = entry;
  else delete next[SERVER_KEY];
  // `dropEmpty`: the file had no `mcpServers` before IncarnaMind's entry, so none is left behind.
  if (dropEmpty && Object.keys(next).length === 0) {
    const { mcpServers: _none, ...rest } = settings;
    return `${JSON.stringify(rest, null, 2)}\n`;
  }
  return `${JSON.stringify({ ...settings, mcpServers: next }, null, 2)}\n`;
}

/** Whether a JSON settings text has an `mcpServers` of its own. */
export function holdsMcpServers(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && Object.hasOwn(parsed, "mcpServers");
  } catch {
    return true;
  }
}

/** A settings text with the pairing's key hidden. */
export const hideToken = (text: string, token: string) =>
  token === "" ? text : text.replaceAll(token, HIDDEN_KEY);
