/**
 * Pure agent client catalog (no Node built-ins so both main and renderer typechecks share the exact
 * derived `NoteConversationClientId` and `SealedCheckClientId` types; #351, ADR-0019, #4049).
 */
import type { AgentClientId, AgentLaunch, AgentSetupKind } from "../api";

export type ClientPlatform = "darwin" | "win32" | "linux" | (string & {});

function toBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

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
  command?(launch: AgentLaunch, platform: ClientPlatform): string;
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
  /**
   * IncarnaMind can run a sealed background Check on this command-line AI with its own tools off
   * and only IncarnaMind's Check Tools attached (ADR-0032, #4049).
   */
  sealedCheck?: true;
  /**
   * Sealed Checks on this client wait for our MCP server's initial `tools/list` before prompting,
   * because its ACP session opens while MCP tool discovery connects asynchronously (#4049).
   */
  waitsForToolsListed?: true;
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
    sealedCheck: true,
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
    sealedCheck: true,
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
    homePrograms: [[".local", "bin", "gemini"]],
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
    noteConversation: true,
    sealedCheck: true,
    waitsForToolsListed: true,
    installUrl: "https://github.com/QwenLM/qwen-code",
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
    noteConversation: true,
    installUrl: "https://moonshotai.github.io/kimi-code/",
    // The Kimi CLI before it was also `kimi`, but its installer renames that one kimi-legacy.
    commands: ["kimi"],
    homePrograms: [
      [".kimi-code", "bin", "kimi"],
      [".kimi-code", "bin", "kimi.exe"],
      [".local", "bin", "kimi"],
      [".local", "bin", "kimi.exe"],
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

/** The MCP server name each Note-conversation program registers for a Note's conversation. */
export const NOTE_CONVERSATION_SERVERS: Readonly<Record<NoteConversationClientId, string>> = {
  "claude-code": SERVER_KEY,
  codex: "incarnamind_note",
  opencode: "incarnamind_note",
  "qwen-code": "incarnamind-note",
  "kimi-code": SERVER_KEY,
};

/** Every MCP server name IncarnaMind registers across standing settings and Note conversations. */
export const REGISTERED_SERVER_NAMES: readonly string[] = [
  ...new Set([SERVER_KEY, ...Object.values(NOTE_CONVERSATION_SERVERS)]),
];

const NOTE_CONVERSATION_CLIENT_SET: ReadonlySet<string> = new Set(NOTE_CONVERSATION_CLIENTS);

/** Whether `client` is a command-line AI whose definition enables direct Note conversations. */
export const isNoteConversationClient = (
  client: string | null | undefined,
): client is NoteConversationClientId =>
  typeof client === "string" && NOTE_CONVERSATION_CLIENT_SET.has(client);

/** Command-line AIs whose definitions support sealed background Checks. */
export type SealedCheckClientId = Extract<
  (typeof CLIENT_DEFINITIONS)[number],
  { readonly sealedCheck: true }
>["id"];

const SEALED_CHECK_CLIENT_SET: ReadonlySet<string> = new Set(
  CLIENT_DEFINITIONS.flatMap((client) =>
    "sealedCheck" in client && client.sealedCheck === true ? [client.id] : [],
  ),
);

/** Whether `client` is a command-line AI whose definition supports sealed background Checks. */
export const isSealedCheckClient = (
  client: string | null | undefined,
): client is SealedCheckClientId =>
  typeof client === "string" && SEALED_CHECK_CLIENT_SET.has(client);

const WAITS_FOR_TOOLS_LISTED_SET: ReadonlySet<string> = new Set(
  CLIENT_DEFINITIONS.flatMap((client) =>
    "waitsForToolsListed" in client && client.waitsForToolsListed === true ? [client.id] : [],
  ),
);

/** Whether sealed Checks on `client` wait for our MCP server's initial `tools/list`. */
export const clientWaitsForToolsListed = (client: string | null | undefined): boolean =>
  typeof client === "string" && WAITS_FOR_TOOLS_LISTED_SET.has(client);

const COMMAND_LINE_PROGRAM_SET: ReadonlySet<string> = new Set(
  CLIENT_DEFINITIONS.flatMap((client) => {
    const isChat = "chat" in client && client.chat === true;
    const hasCli =
      ("commands" in client && client.commands.length > 0) ||
      ("homePrograms" in client && client.homePrograms.length > 0);
    return !isChat && hasCli ? [client.id] : [];
  }),
);

/** Non-chat programs with a command line (not desktop chat apps like Claude Desktop). */
export const isCommandLineProgram = (client: string | null | undefined): boolean =>
  typeof client === "string" && COMMAND_LINE_PROGRAM_SET.has(client);

/**
 * Whether the Note's foot should tell the User to ask `client` in its own window: true only for
 * non-chat programs whose definition does not run in a Note's conversation (#4049).
 */
export const asksOutsideNote = (client: string | null | undefined): boolean =>
  isCommandLineProgram(client) && !isNoteConversationClient(client);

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
function quote(word: string, platform: ClientPlatform): string {
  if (platform === "win32") return `"${word.replaceAll('"', '`"')}"`;
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

/** The server's environment as a command's flags: `--env NAME=value` for each. */
function envFlags(flag: string, launch: AgentLaunch, platform: ClientPlatform): string[] {
  return Object.entries(launch.env).flatMap(([name, value]) => [
    flag,
    quote(`${name}=${value}`, platform),
  ]);
}

/** The server's command and its arguments, quoted for the User's shell. */
const commandWords = (launch: AgentLaunch, platform: ClientPlatform) =>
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
