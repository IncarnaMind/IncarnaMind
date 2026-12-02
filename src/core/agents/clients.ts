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
import type { AgentClientId, AgentLaunch, AgentSetupKind } from "../api";
import { isRecord } from "../errors";
import { SKILL_NAME } from "./skill";

/** The name IncarnaMind has in every agent's settings. */
export const SERVER_KEY = "incarnamind";

export type SettingsFormat = "mcp-servers-json" | "codex-toml";

export interface SettingsFile {
  /** Under the home folder. */
  path: readonly string[];
  format: SettingsFormat;
  /**
   * The agent keeps its own state in this file and rewrites it itself, so a copy of it, as it was,
   * is kept beside it until the pairing goes (#3487).
   */
  backup?: true;
  /** IncarnaMind's entry under `mcpServers`, where the agent's shape differs from `serverEntry`. */
  entry?(launch: AgentLaunch): object;
}

export interface ClientDefinition {
  id: AgentClientId;
  /** Its own name, which no language translates; "other" is named by the interface. */
  name: string;
  /** Other names the User may know it by, to find it by typing. */
  otherNames?: readonly string[];
  /** A chat app, where the User talks to the AI; listed before the coding tools (#3487). */
  chat?: true;
  setup: AgentSetupKind;
  /**
   * Its app, where each system's installer puts it, under one of `InstallPlaces.applications`:
   * the `.app` on macOS, the program on Windows, the launcher on Linux.
   */
  installs?: Partial<Record<"darwin" | "win32" | "linux", readonly (readonly string[])[]>>;
  /** The commands it puts on the PATH. */
  commands?: readonly string[];
  /** Its program under the home folder, where its installer puts it off the PATH. */
  homePrograms?: readonly (readonly string[])[];
  /** Its id as an extension of a code editor (`publisher.name`). */
  extension?: string;
  /**
   * The settings files a "file" setup writes. A list so that a setup can
   * write a second file (an Agent Skill, #378) beside the server's entry.
   */
  files?: readonly SettingsFile[];
  /**
   * The folders under the home folder whose subfolders the agent reads as
   * Agent Skills (#378), cited beside each agent below; IncarnaMind writes its
   * Skill into the first, `~/.agents/skills` where the agent reads it, since
   * several agents share it. Left out where the agent's docs give no such
   * folder: it gets the workflow from the server's instructions, and "Copy
   * settings" carries the Skill for the User to add.
   */
  skills?: readonly (readonly string[])[];
  /**
   * Its own line that adds IncarnaMind, for the User to run; IncarnaMind runs no agent's command.
   * The setup of a "command" agent; for a "file" agent, what the User is given when its file can't
   * be written.
   */
  command?(launch: AgentLaunch, platform: NodeJS.Platform): string;
  /** "link": the link its app installs IncarnaMind from. */
  link?(launch: AgentLaunch): string;
  /** The settings to paste, in the form its own screen takes; `mcpServers` when not given. */
  pasted?(launch: AgentLaunch): string;
  /** The link its app documents that opens it with a prompt typed and not sent (#3373). */
  prompt?: PromptLink;
  /**
   * The link its app documents that brings it to the front where the User can go back to a chat
   * they have, starting none (#3588); none where its documentation gives no such link.
   */
  front?: string;
  /**
   * IncarnaMind runs this command-line AI directly for a Note's conversation (ADR-0034), so
   * asking in a Note needs no settings file or pasted line once the command is on this computer (#3968).
   */
  noteConversation?: true;
  /** Where the User gets this command-line AI when it isn't installed on this computer. */
  installUrl?: string;
}

export interface PromptLink {
  link(prompt: string): string;
  /** The most characters its documentation lets the prompt have, or the whole link (`of: "link"`). */
  most: number;
  of: "prompt" | "link";
}

const SHARED_SKILLS = [".agents", "skills"] as const;

const CLIENT_DEFINITIONS = [
  {
    id: "claude-desktop",
    name: "Claude",
    chat: true,
    setup: "bundle",
    // https://support.claude.com/en/articles/14729294: a new chat, its prompt filled "so you can
    // review and send it"; `q` is cut at roughly 14,000 characters.
    prompt: {
      link: (prompt) => `claude://claude.ai/new?q=${encodeURIComponent(prompt)}`,
      most: 12_000,
      of: "prompt",
    },
    // The same page: a chat link whose ID "is missing or invalid" opens "your recent chats"
    // instead, so it starts no chat. Claude Code's, Codex's and Cursor's pages document none.
    front: "claude://claude.ai/chat/",
    installs: {
      darwin: [["Claude.app"]],
      // The Store's package runs from WindowsApps, which can't be read; its alias can. The installer
      // before it, AnthropicClaude.
      win32: [
        ["Microsoft", "WindowsApps", "claude-desktop.exe"],
        ["AnthropicClaude", "claude.exe"],
      ],
      linux: [["com.anthropic.Claude.desktop"]],
    },
    commands: ["claude-desktop"],
  },
  {
    // https://code.claude.com/docs/en/mcp: user-scoped servers "are stored in ~/.claude.json", the
    // file Claude Code also keeps its own state in and rewrites itself, and the page names no
    // hand-editing of it (only of a project's .mcp.json). So it is written whole, with a copy of it
    // kept, and the line it documents stays for a file IncarnaMind can't read (#3487).
    id: "claude-code",
    name: "Claude Code",
    setup: "file",
    noteConversation: true,
    installUrl: "https://code.claude.com/docs/en/setup",
    command: claudeCodeCommand,
    files: [
      {
        path: [".claude.json"],
        format: "mcp-servers-json",
        backup: true,
        entry: (launch) => ({ type: "stdio", ...serverEntry(launch) }),
      },
    ],
    // https://code.claude.com/docs/en/deep-links: "populated but not sent until you press Enter";
    // `q` holds at most 5,000 characters.
    prompt: {
      link: (prompt) => `claude-cli://open?q=${encodeURIComponent(prompt)}`,
      most: 5_000,
      of: "prompt",
    },
    commands: ["claude"],
    // The native installer's link; the older local install, which a shell alias runs.
    homePrograms: [
      [".local", "bin", "claude"],
      [".local", "bin", "claude.exe"],
      [".claude", "local", "claude"],
    ],
    // https://code.claude.com/docs/en/skills (personal skills): its own folder only.
    skills: [[".claude", "skills"]],
  },
  {
    // One entry for both: https://learn.chatgpt.com/docs/extend/mcp says "The ChatGPT desktop app,
    // Codex CLI, and IDE extension share this configuration". A file, not `codex mcp add`, which
    // can't give the two minutes `ask` needs (`tool_timeout_sec`, see codexTable).
    id: "codex",
    name: "ChatGPT",
    otherNames: ["ChatGPT", "Codex", "OpenAI"],
    chat: true,
    setup: "file",
    noteConversation: true,
    installUrl: "https://learn.chatgpt.com/docs/",
    // https://learn.chatgpt.com/docs/reference/commands: `codex://new?prompt=` "doesn't send the
    // prompt automatically". It names no limit: held to Claude Code's, the strictest documented.
    prompt: {
      link: (prompt) => `codex://new?prompt=${encodeURIComponent(prompt)}`,
      most: 5_000,
      of: "prompt",
    },
    installs: {
      darwin: [["ChatGPT.app"], ["Codex.app"]],
      win32: [
        ["Microsoft", "WindowsApps", "chatgpt-desktop.exe"],
        ["OpenAI", "Codex", "bin", "codex.exe"],
      ],
      linux: [["chatgpt.desktop"]],
    },
    commands: ["codex"],
    homePrograms: [[".local", "bin", "codex"]],
    files: [{ path: [".codex", "config.toml"], format: "codex-toml" }],
    // https://learn.chatgpt.com/docs/build-skills (user skills, shared with the ChatGPT desktop app).
    skills: [SHARED_SKILLS],
  },
  {
    id: "cursor",
    name: "Cursor",
    setup: "link",
    link: cursorLink,
    // https://cursor.com/docs/integrations/deeplinks: "Deeplinks never trigger automatic
    // execution"; a link is at most 10,000 characters once encoded.
    prompt: {
      link: (prompt) =>
        `cursor://anysphere.cursor-deeplink/prompt?text=${encodeURIComponent(prompt)}`,
      most: 10_000,
      of: "link",
    },
    installs: {
      darwin: [["Cursor.app"]],
      win32: [["cursor", "Cursor.exe"]],
      linux: [["cursor.desktop"]],
    },
    commands: ["cursor"],
    // https://cursor.com/docs/context/skills (user-level, and Claude's and Codex's for compatibility).
    skills: [SHARED_SKILLS, [".cursor", "skills"], [".claude", "skills"], [".codex", "skills"]],
  },
  {
    // https://code.visualstudio.com/docs/agents/reference/mcp-configuration: Copilot's own file,
    // which "doesn't synchronize configuration across machines" and is the one the page gives for
    // new configurations. Not `code --add-mcp` or its install link: they write the profile's
    // mcp.json, which Settings Sync carries to other computers with the pairing's key in it.
    id: "vscode",
    name: "VS Code",
    otherNames: ["Visual Studio Code", "Copilot", "GitHub Copilot"],
    setup: "file",
    installs: {
      darwin: [["Visual Studio Code.app"], ["Visual Studio Code - Insiders.app"]],
      win32: [
        ["Microsoft VS Code", "Code.exe"],
        ["Microsoft VS Code Insiders", "Code - Insiders.exe"],
      ],
      linux: [
        ["com.microsoft.VSCode.desktop"],
        ["code.desktop"],
        ["com.microsoft.VSCodeInsiders.desktop"],
        ["code_code.desktop"],
        ["com.visualstudio.code.desktop"],
      ],
    },
    commands: ["code", "code-insiders"],
    files: [
      {
        path: [".copilot", "mcp-config.json"],
        format: "mcp-servers-json",
        entry: (launch) => ({ type: "stdio", ...serverEntry(launch), tools: ["*"] }),
      },
    ],
    // https://code.visualstudio.com/docs/copilot/customization/agent-skills (Copilot, personal).
    skills: [[".copilot", "skills"]],
  },
  {
    // https://opencode.ai/docs/mcp-servers/: its file may hold comments (JSONC), so its command.
    id: "opencode",
    name: "OpenCode",
    setup: "command",
    noteConversation: true,
    installUrl: "https://opencode.ai/docs/",
    command: (launch, platform) =>
      [
        `opencode mcp add ${SERVER_KEY} --global`,
        ...envFlags("--env", launch, platform),
        "--",
        ...commandWords(launch, platform),
      ].join(" "),
    // Its setup is a line of its command, so its command is what counts, not the desktop app.
    commands: ["opencode"],
    homePrograms: [
      [".opencode", "bin", "opencode"],
      [".opencode", "bin", "opencode.exe"],
    ],
    // https://opencode.ai/docs/skills/ (global, and the shared and Claude folders it also reads).
    skills: [SHARED_SKILLS, [".config", "opencode", "skills"], [".claude", "skills"]],
  },
  {
    // https://docs.openclaw.ai/cli/mcp/registry: the Gateway owns its JSON5 settings, and `add`
    // refuses while it runs unless told not to try the server first.
    id: "openclaw",
    name: "OpenClaw",
    setup: "command",
    command: (launch, platform) =>
      [
        `openclaw mcp add ${SERVER_KEY} --command`,
        quote(launch.command, platform),
        ...launch.args.flatMap((arg) => ["--arg", quote(arg, platform)]),
        ...envFlags("--env", launch, platform),
        "--no-probe",
      ].join(" "),
    commands: ["openclaw"],
    homePrograms: [
      [".openclaw", "bin", "openclaw"],
      [".local", "bin", "openclaw"],
    ],
    // https://docs.openclaw.ai/tools/skills
    skills: [SHARED_SKILLS, [".openclaw", "skills"]],
  },
  {
    // https://www.antigravity.google/docs/mcp/ gives ~/.gemini/config/mcp_config.json.
    id: "antigravity",
    name: "Antigravity",
    otherNames: ["Google Antigravity", "Gemini"],
    setup: "file",
    installs: {
      darwin: [["Antigravity.app"], ["Antigravity IDE.app"]],
      win32: [
        ["Antigravity IDE", "Antigravity IDE.exe"],
        ["antigravity", "Antigravity.exe"],
      ],
    },
    commands: ["antigravity-ide", "agy-ide"],
    files: [{ path: [".gemini", "config", "mcp_config.json"], format: "mcp-servers-json" }],
    // https://www.antigravity.google/docs/skills (global skills, Antigravity 2.0 and the IDE).
    skills: [[".gemini", "config", "skills"]],
  },
  {
    // https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md (`-s user`).
    id: "gemini-cli",
    name: "Gemini CLI",
    otherNames: ["Gemini"],
    setup: "command",
    command: (launch, platform) =>
      [
        "gemini mcp add -s user",
        ...envFlags("-e", launch, platform),
        SERVER_KEY,
        ...commandWords(launch, platform),
      ].join(" "),
    commands: ["gemini"],
    // https://geminicli.com/docs/cli/skills/ (user skills; the shared alias comes first).
    skills: [SHARED_SKILLS, [".gemini", "skills"]],
  },
  {
    // https://docs.devin.ai/desktop/cascade/mcp: no form to add a server, only its config file,
    // whose documented examples carry comments, so the settings to paste there.
    id: "devin",
    name: "Devin Desktop",
    otherNames: ["Windsurf", "Devin"],
    setup: "manual",
    installs: {
      darwin: [["Devin.app"], ["Devin - Next.app"], ["Windsurf.app"]],
      win32: [
        ["Devin", "Devin.exe"],
        ["Windsurf", "Windsurf.exe"],
      ],
      linux: [["devin-desktop.desktop"], ["windsurf.desktop"]],
    },
    commands: ["devin-desktop", "windsurf"],
    skills: [SHARED_SKILLS, [".config", "devin", "skills"]],
  },
  {
    // https://docs.cline.bot/cline-cli/configuration: one file for its IDE, CLI and SDK, given to
    // the User to edit. Not `cline mcp add`, which takes no environment.
    id: "cline",
    name: "Cline",
    setup: "file",
    extension: "saoudrizwan.claude-dev",
    commands: ["cline"],
    files: [
      {
        path: [".cline", "data", "settings", "cline_mcp_settings.json"],
        format: "mcp-servers-json",
      },
    ],
    // https://docs.cline.bot/customization/skills
    skills: [[".cline", "skills"]],
  },
  {
    // https://kilo.ai/docs/automate/mcp/using-in-kilo-code: a form with the command, arguments and
    // environment; its own file may hold comments (kilo.jsonc).
    id: "kilo-code",
    name: "Kilo Code",
    otherNames: ["Kilo"],
    setup: "manual",
    extension: "kilocode.kilo-code",
    commands: ["kilo", "kilocode"],
    homePrograms: [[".kilo", "bin", "kilo"]],
    // https://kilo.ai/docs/customize/skills
    skills: [SHARED_SKILLS, [".kilo", "skills"]],
  },
  {
    // https://zed.dev/docs/ai/mcp: Add Local Server takes one server keyed by its name, without
    // `context_servers` (crates/agent_ui/src/agent_configuration/configure_context_server_modal.rs).
    // Its settings.json takes comments, so it is never written.
    id: "zed",
    name: "Zed",
    setup: "manual",
    pasted: (launch) => `${JSON.stringify({ [SERVER_KEY]: serverEntry(launch) }, null, 2)}\n`,
    installs: {
      darwin: [["Zed.app"], ["Zed Preview.app"]],
      win32: [["Zed", "Zed.exe"]],
      linux: [["dev.zed.Zed.desktop"]],
    },
    // Some Linux packages name its command zeditor or zedit.
    commands: ["zed", "zeditor", "zedit"],
  },
  {
    // https://docs.trae.cn/ide_add-mcp-servers: Settings › MCP › Add › Add Manually.
    id: "trae",
    name: "Trae",
    setup: "manual",
    installs: {
      darwin: [["Trae.app"], ["Trae CN.app"]],
      win32: [
        ["Trae", "Trae.exe"],
        ["Trae CN", "Trae CN.exe"],
      ],
      linux: [["trae.desktop"], ["trae-cn.desktop"]],
    },
    commands: ["trae", "trae-cn"],
  },
  {
    // https://docs.qoder.com/user-guide/chat/model-context-protocol: My Servers › + Add.
    id: "qoder",
    name: "Qoder",
    setup: "manual",
    installs: {
      darwin: [["Qoder.app"], ["Qoder IDE.app"], ["Qoder CN.app"]],
      win32: [
        ["Qoder", "Qoder.exe"],
        ["Qoder IDE", "Qoder.exe"],
      ],
      linux: [["qoder.desktop"]],
    },
    commands: ["qoder", "qodercli"],
    // https://docs.qoder.com/cli/Skills (user-level), and the shared folder its IDE also reads.
    skills: [[".qoder", "skills"], SHARED_SKILLS],
  },
  {
    // https://www.codebuddy.ai/docs/cli/mcp: the IDE's Add MCP takes `mcpServers`, `type` given.
    // Its CLI adds a server with no environment, and which user file it reads depends on which
    // of three exist, so nothing is written.
    id: "codebuddy",
    name: "CodeBuddy",
    setup: "manual",
    pasted: (launch) => typedSnippet(launch),
    installs: {
      darwin: [["CodeBuddy.app"], ["CodeBuddy CN.app"]],
      win32: [
        ["CodeBuddy", "CodeBuddy.exe"],
        ["CodeBuddy CN", "CodeBuddy CN.exe"],
      ],
    },
    commands: ["codebuddy", "cbc"],
    // https://www.codebuddy.ai/docs/cli/skills (user-level).
    skills: [[".codebuddy", "skills"]],
  },
  {
    // https://github.com/QwenLM/qwen-code/blob/main/docs/users/features/mcp.md
    id: "qwen-code",
    name: "Qwen Code",
    otherNames: ["Qwen", "通义"],
    setup: "command",
    command: (launch, platform) =>
      [
        "qwen mcp add --scope user",
        ...envFlags("-e", launch, platform),
        SERVER_KEY,
        ...commandWords(launch, platform),
      ].join(" "),
    installs: { win32: [["qwen-code", "bin", "qwen.cmd"]] },
    commands: ["qwen"],
    homePrograms: [[".local", "bin", "qwen"]],
    // https://github.com/QwenLM/qwen-code/blob/main/docs/users/features/skills.md
    skills: [SHARED_SKILLS, [".qwen", "skills"]],
  },
  {
    // https://www.kimi.com/code/docs/kimi-code-cli/customization/mcp.html: the user-level file,
    // shared across projects; Kimi Code CLI documents no command that adds a server.
    id: "kimi-code",
    name: "Kimi Code",
    otherNames: ["Kimi"],
    setup: "file",
    // The Kimi CLI before it was also `kimi`, but its installer renames that one kimi-legacy.
    commands: ["kimi"],
    homePrograms: [
      [".kimi-code", "bin", "kimi"],
      [".kimi-code", "bin", "kimi.exe"],
    ],
    files: [{ path: [".kimi-code", "mcp.json"], format: "mcp-servers-json" }],
    // https://www.kimi.com/code/docs/kimi-code-cli/customization/skills.html
    skills: [SHARED_SKILLS, [".kimi-code", "skills"]],
  },
  {
    // https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/MCP-Guide
    // gives ~/.workbuddy/mcp.json for every project.
    id: "workbuddy",
    name: "WorkBuddy",
    chat: true,
    setup: "file",
    installs: {
      darwin: [["WorkBuddy.app"], ["WorkBuddy AI.app"]],
      win32: [
        ["WorkBuddy", "WorkBuddy.exe"],
        ["WorkBuddyAI", "WorkBuddyAI.exe"],
      ],
    },
    files: [{ path: [".workbuddy", "mcp.json"], format: "mcp-servers-json" }],
  },
  {
    // https://code.minimax.io/docs/code/agents/mcp.md: MCP Servers takes a full `mcpServers`
    // object in its JSON mode; its file's place is given only as "for example".
    id: "minimax-code",
    name: "MiniMax Code",
    otherNames: ["MiniMax"],
    setup: "manual",
    pasted: (launch) => typedSnippet(launch),
    installs: {
      darwin: [["MiniMax Code.app"]],
      win32: [["MiniMax Code", "MiniMax Code.exe"]],
    },
    commands: ["mcode"],
    homePrograms: [
      [".minimax-code", "bin", "mcode"],
      [".minimax-code", "mcode.cmd"],
    ],
  },
  { id: "other", name: "", setup: "manual" },
] as const satisfies readonly ClientDefinition[];

export const AGENT_CLIENT_DEFINITIONS: readonly ClientDefinition[] = CLIENT_DEFINITIONS;

/** Command-line AIs IncarnaMind runs directly for a Note's conversation, from their definitions. */
export type NoteConversationClientId = Extract<
  (typeof CLIENT_DEFINITIONS)[number],
  { readonly noteConversation: true }
>["id"];

/** Every client whose definition enables direct Note conversations, in catalog order. */
export const NOTE_CONVERSATION_CLIENTS: readonly NoteConversationClientId[] =
  CLIENT_DEFINITIONS.flatMap((client) =>
    "noteConversation" in client && client.noteConversation === true ? [client.id] : [],
  );

const NOTE_CONVERSATION_CLIENT_SET: ReadonlySet<string> = new Set(NOTE_CONVERSATION_CLIENTS);

/** Whether `client` is a command-line AI whose definition enables direct Note conversations. */
export const isNoteConversationClient = (
  client: string | null | undefined,
): client is NoteConversationClientId =>
  typeof client === "string" && NOTE_CONVERSATION_CLIENT_SET.has(client);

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
): Promise<boolean> {
  const candidates: string[] = [
    ...(client.commands ?? []).flatMap((command) =>
      (places.platform === "win32"
        ? WINDOWS_COMMAND_ENDINGS.map((end) => command + end)
        : [command]
      ).flatMap((name) => places.commandFolders.map((folder) => join(folder, name))),
    ),
    ...(client.homePrograms ?? []).map((segments) => join(places.home, ...segments)),
  ];
  for (const path of candidates) {
    if (await look.runnable(path)) return true;
  }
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
  if (await isCommandInstalled(client, places, look)) return true;
  if (!client.extension) return false;
  return extensionInstalled(client.extension, places.home, look);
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
const typedSnippet = (launch: AgentLaunch) =>
  `${JSON.stringify({ mcpServers: { [SERVER_KEY]: { type: "stdio", ...serverEntry(launch) } } }, null, 2)}\n`;

/** A word quoted for the User's shell: Windows' (PowerShell) or a POSIX one. */
function quote(word: string, platform: NodeJS.Platform): string {
  if (platform === "win32") return `"${word.replaceAll('"', '`"')}"`;
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

/** The server's environment as a command's flags: `--env NAME=value` for each. */
function envFlags(flag: string, launch: AgentLaunch, platform: NodeJS.Platform): string[] {
  return Object.entries(launch.env).flatMap(([name, value]) => [
    flag,
    quote(`${name}=${value}`, platform),
  ]);
}

/** The server's command and its arguments, quoted for the User's shell. */
const commandWords = (launch: AgentLaunch, platform: NodeJS.Platform) =>
  [launch.command, ...launch.args].map((word) => quote(word, platform));

/** The line that adds IncarnaMind to Claude Code, for every project. */
export function claudeCodeCommand(launch: AgentLaunch, platform: NodeJS.Platform): string {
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
  const config = Buffer.from(JSON.stringify(serverEntry(launch))).toString("base64");
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=${SERVER_KEY}&config=${encodeURIComponent(config)}`;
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
