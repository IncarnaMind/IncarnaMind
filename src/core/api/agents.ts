import type { NoteComposedRequest } from "../agents/noteAskRestoreTypes";
import type { CitationLocation } from "./citations";
import type { SearchScope } from "./comparison";

/**
 * Stands for Not in a Folder where a Folder's id goes in a pairing's scope and in an
 * agent's `folderIds`. A Folder's id is a random UUID, so it can't be one.
 */
export const NOT_IN_A_FOLDER_ID = "not-in-a-folder";

/**
 * Stands for all of the User's Documents and Notes, those added later too, where a pairing's
 * Folders go (#3544): every Folder outside a work wall at the time of each call, the Documents
 * and Notes in no Folder, and never the examples. A walled Folder is never part of it, and can't
 * be shared with it. An older version drops it as a Folder that doesn't exist, which shares less.
 */
export const ALL_SHARED_ID = "all";

/**
 * An outside agent the User connected: an AI agent they run themselves, such
 * as Claude Code or Codex, that uses IncarnaMind as an MCP server. One pairing
 * per agent, on this device only: the agent runs on this computer.
 */
export interface AgentPairing {
  id: string;
  /** What the User calls it, e.g. "Claude Code". Unique among pairings, ignoring case. */
  name: string;
  /**
   * The Folders it may search and read, with their Minds, and `NOT_IN_A_FOLDER_ID` for the
   * Documents in no Folder at the time of each call, without their Minds; or `ALL_SHARED_ID`
   * alone. None until the User chooses.
   */
  folderIds: string[];
  /** The agent it was set up in, e.g. "codex"; null for one set up by hand. */
  client: string | null;
  /**
   * It may propose changes to the Notes in its Folders (#352), which wait for the User as
   * Proposals; never applied by the agent. Off unless the User allows it.
   */
  propose: boolean;
  /** When it last called IncarnaMind, ISO 8601, UTC; null if it never has. */
  lastUsedAt: string | null;
  createdAt: string;
}

/** What Disconnect left behind (#3430). */
export interface AgentDisconnected {
  /**
   * The Skill files it left in place because the User changed them: each one's full path, and
   * the same with the home folder written as "~", as a line for the User names it.
   */
  skillsLeft: { path: string; shown: string }[];
  /**
   * The agent's settings files that still hold an entry for IncarnaMind, which it couldn't take out
   * because the connection's key couldn't be read here; as `skillsLeft` gives them. Only when there are.
   */
  settingsLeft?: { path: string; shown: string }[];
}

export interface ConnectAgentInput {
  /** Trimmed; must not be empty, nor another pairing's name (ignoring case). */
  name: string;
  /** Folders (by id, or `NOT_IN_A_FOLDER_ID`), or `ALL_SHARED_ID`, it may read; none by default. */
  folderIds?: string[];
  /** The agent it is set up in, e.g. "codex": lower-case letters, digits and hyphens. */
  client?: string;
  /** It may propose changes to the Notes in its Folders (`AgentPairing.propose`); off by default. */
  propose?: boolean;
}

export interface UpdateAgentInput {
  name?: string;
  folderIds?: string[];
  propose?: boolean;
}

/** How an agent starts IncarnaMind's server: the command for its MCP settings. */
export interface AgentLaunch {
  command: string;
  args: string[];
  /** Holds the pairing's token: write it only into that agent's own settings, never show or log it. */
  env: Record<string, string>;
}

/** A new pairing, and how its agent starts IncarnaMind's server. */
export interface ConnectedAgent {
  pairing: AgentPairing;
  launch: AgentLaunch;
}

/**
 * The Tools an outside agent can call (see src/core/agents/mcp.ts). `list_sorting`,
 * `propose_sorting`, `ask` and `calculate` are no longer served: their names stay so the steps
 * and activity of earlier conversations still read.
 */
export const AGENT_TOOLS = [
  "search",
  "read_passages",
  "cite",
  "check_citations",
  "show_citation",
  "list_sorting",
  "propose_sorting",
  "list_minds",
  "read_mind",
  "ask",
  "propose_changes",
  "create_mind",
  "check_mind",
  "check_this_note",
  "check_mind_yourself",
  "report_check",
  "calculate",
  "run_analysis",
  "publish_canvas",
  "read_canvas",
  "update_canvas",
  "read_request",
  "hand_over_file",
  "save_as_word",
  "read_deck",
  "propose_deck_changes",
] as const;

/**
 * The agents Settings → AI sets IncarnaMind up in, and "other" for the
 * rest (see src/core/agents/clients.ts). A pairing made before an agent
 * stopped being listed keeps its own id, so a pairing's `client` is any text.
 */
export const AGENT_CLIENT_IDS = [
  "claude-desktop",
  "claude-code",
  "codex",
  "cursor",
  "vscode",
  "opencode",
  "openclaw",
  "antigravity",
  "gemini-cli",
  "devin",
  "cline",
  "kilo-code",
  "zed",
  "trae",
  "qoder",
  "codebuddy",
  "qwen-code",
  "kimi-code",
  "goose",
  "workbuddy",
  "minimax-code",
  "custom-acp",
  "other",
] as const;

export type AgentClientId = (typeof AGENT_CLIENT_IDS)[number];

/**
 * How an agent takes IncarnaMind: "bundle", a file its app installs when
 * opened (Claude); "link", a link its app installs from (Cursor);
 * "file", IncarnaMind adds itself to the agent's settings file; "command", one
 * line to paste into a terminal; "manual", settings to paste
 * into the agent's own screen.
 */
export type AgentSetupKind = "bundle" | "link" | "file" | "command" | "manual";

export interface AgentClient {
  id: AgentClientId;
  /** Its own name; empty for "other", which the interface names. */
  name: string;
  /** Other names the User may know it by ("Windsurf", "Copilot"), to find it by typing. */
  otherNames: string[];
  /** A chat app, not a coding tool: chat apps are listed first. */
  chat: boolean;
  /** It is installed on this computer (see `isInstalled`): such agents are listed first of their kind. */
  installed: boolean;
  setup: AgentSetupKind;
  /** Where setting it up puts the Skill that tells it when to use IncarnaMind; null if it reads none. */
  skillPath: string | null;
  /**
   * IncarnaMind runs this command-line AI directly for a Note's conversation (ADR-0034), so
   * asking in a Note needs no settings file or pasted line once the command is installed (#3968).
   */
  noteConversation?: boolean;
  /** True when `noteConversation` is supported and the command itself is installed on this computer. */
  noteConversationReady?: boolean;
  /** Managed system settings on this computer block sealed background Checks (Note conversations only; #4049). */
  sealedCheckBlocked?: "managed-settings";
  /** Where the User gets it when it isn't installed on this computer. */
  installUrl?: string;
  /** Its maker's way to install it is a command to type. */
  installsByCommand?: boolean;
}

export type ClaudeCodeInstallStage = "downloading" | "installing";

export type ClaudeCodeInstallFailureReason =
  | "network"
  | "checksum"
  | "unsupported"
  | "git-bash"
  | "local-mode"
  | "root"
  | "sign-in-failed"
  | "failed";

/** Lifecycle state of the one-press Claude Code installation and browser sign-in flow (#3638). */
export type ClaudeCodeInstallState =
  | { kind: "idle" }
  | { kind: "installing"; stage: ClaudeCodeInstallStage; directory: string }
  | { kind: "awaiting-sign-in"; notYet?: boolean }
  | { kind: "signed-in" }
  | { kind: "no-plan" }
  | { kind: "failed"; reason: ClaudeCodeInstallFailureReason; detail?: string };

/** Whether one-press Claude Code installation is offered on this computer (#3638). */
export interface ClaudeCodeInstallAvailability {
  /** True when the host supplies an installer adapter (desktop macOS, Linux, Windows). */
  supported: boolean;
  /** True when a `claude` executable is already present on this computer. */
  installed: boolean;
  /** True when Anthropic's own installer put that copy here, so running it again updates it. */
  updatable: boolean;
  /** True when any command-line AI is already detected, so the Install offer stays hidden. */
  cliAgentPresent: boolean;
  /** Display path where Anthropic's installer places the launcher (e.g. `~/.local/bin`). */
  directory: string;
}

/** What setting an agent up will change in its settings file, the pairing's key hidden. */
export interface AgentSetupPreview {
  path: string;
  /** The lines IncarnaMind adds (or puts in place of its own earlier ones). */
  change: string;
  /** Where a copy of the file as it is now is kept until Disconnect, for a file the agent keeps its own state in; null: none is. */
  backup: string | null;
}

/**
 * How setting an agent up went:
 * - "opened": its app opened to finish (Install, in its own dialog);
 * - "wrote": IncarnaMind added itself to its settings file at `path`;
 * - "copy": something for the User to paste (`text`, which holds the key;
 *   `shown` hides it): a command line, or settings for the agent's screen, or
 *   for its settings file at `path` when IncarnaMind couldn't read that file.
 */
export type AgentSetupResult =
  | { kind: "opened"; how: "bundle" | "link" }
  | { kind: "wrote"; path: string }
  | {
      kind: "copy";
      how: "command" | "settings";
      text: string;
      shown: string;
      path?: string;
      /**
       * The Skill (SKILL.md) for the User to add to the agent's own skills
       * folder, by hand, where IncarnaMind couldn't install it. Apart from
       * `text`, which is pasted into a settings field that takes only the settings.
       */
      skill: string;
    };

export interface SetUpAgentInput {
  client: AgentClientId;
  /** The Folders it may read, or `ALL_SHARED_ID`; the User picks at least one. */
  folderIds: string[];
  /** The name the User gave it ("Other agent" only); otherwise its own name. */
  name?: string;
  /** It may propose changes to the Notes in its Folders (`AgentPairing.propose`); off by default. */
  propose?: boolean;
}

export interface SetUpAgent {
  pairing: AgentPairing;
  result: AgentSetupResult;
}

/** What a check said of a sentence that needs a look, as a request to the User's own AI names it (#3373). */
export const ASK_VERDICTS = [
  "unsupported",
  "contradicted",
  "not-found",
  "overstated",
  "partly-supported",
  "units-may-differ",
  "doesnt-add-up",
  "record-cite",
] as const;

export type AskVerdict = (typeof ASK_VERDICTS)[number];

/** A sentence of the Note that needs a look, as the check found it (#3373). */
export interface AskedSentence {
  sentence: string;
  verdict: AskVerdict;
  /** The check's result (`ClaimCheckAttributes.id`): the card says the request waits while it stands. */
  checkId?: string;
  /** The quote the check found that the Documents say otherwise in, which a fix rests on (#3383). */
  quote?: string;
}

/** The most sentences one request to the User's own AI names (#3419). */
export const MAX_ASKED_SENTENCES = 30;

/**
 * What the User asks their own AI to do with words they selected (#3612): a Note's selection menu
 * explains or changes them ("edit": as their message says); a Document's, "ask", leaves the
 * question to their message.
 */
export const SELECTION_ACTIONS = [
  "explain",
  "improve",
  "shorten",
  "translate",
  "edit",
  "ask",
] as const;

export type SelectionAction = (typeof SELECTION_ACTIONS)[number];

/** Words selected in a Note, or in a Document (`documentId`, with where they are in it). */
export interface AskedSelection {
  kind: "selection";
  action: SelectionAction;
  /** As the selection holds them, a line per paragraph. */
  text: string;
  /** Optional Block ids covered by a Note selection so waiting changes can be noted for the AI. */
  blockIds?: readonly string[];
  /** For "translate": the language, as Translate… names it; absent from ⌘K, where the User says it. */
  language?: string;
  /** For "edit": what the User typed in Edit with AI…; absent when they say it in their own AI. */
  instruction?: string;
  documentId?: string;
  pageFrom?: number | null;
  pageTo?: number | null;
  location?: CitationLocation | null;
}

/**
 * What the User asks their own AI from IncarnaMind (#3373): to fix the sentences of the Note that
 * need a look (one, or all of them, #3419), the words they typed in the chat box, or only the Note
 * named, to go on in their AI; or to check the Note, with no model set up in IncarnaMind to do it
 * (#3533); or to do something with the words they selected (#3612). A question's words may be
 * none, for one the User types in their AI about the Documents named (#3612).
 */
export type AgentAsk =
  | { kind: "meeting"; meetingId: string; templateId?: string | null }
  | { kind: "fix"; sentences: AskedSentence[] }
  | {
      kind: "question";
      text: string;
      composed?: Extract<NoteComposedRequest, { kind: "web-search" | "update-citation" }>;
    }
  | { kind: "note" }
  | { kind: "check" }
  | {
      kind: "deck-edit";
      documentId: string;
      slide: number;
      shapeId?: string;
      shapeName?: string;
      text?: string;
      instruction: string;
    }
  | AskedSelection;

export interface AskAgentInput {
  pairingId: string;
  /** The Note it is about, named by its title; null for a question about no Note. */
  mindId: string | null;
  ask: AgentAsk;
  /**
   * With a question: the Documents open on screen, by id, the focused group's first:
   * what "this document" means. Only those the agent can read
   * are named or kept (#3533).
   */
  onScreen?: string[] | null;
  /** With a question: the chat box's Search scope; only the Folders and Documents of it that the agent can read are named or kept. */
  scope?: SearchScope | null;
  /**
   * Continue in the chat the User has open (#3588): the request is kept as an Ask keeps it, the
   * line comes back to copy, and no link opens. `frontAgent` brings the app forward once it is
   * copied.
   */
  openChat?: boolean;
}

/**
 * "opened": the agent's app opened with the request's line typed in it; "copy": the line, `text`,
 * for the User to paste. The rest of the request waits in IncarnaMind for that agent (#3419).
 */
export type AskAgentResult =
  | { kind: "opened"; templateFallback?: true }
  | { kind: "copy"; text: string; templateFallback?: true };
