import type { AgentClientId, AgentPairing } from "../api";

export interface AgentSettings {
  /**
   * Connecting agents is on. Off by default; Settings and first run turn it on as the User connects
   * an agent (`agentConnector`); off, nothing listens.
   */
  enabled: boolean;
  /**
   * "local-mode": Local mode pauses every pairing, because an agent sends what
   * it reads to an AI model IncarnaMind can't see. Null when nothing pauses them.
   */
  paused: "local-mode" | null;
  pairings: AgentPairing[];
  /** The pairings whose agent has IncarnaMind's current Skill installed. */
  skills: string[];
  /**
   * The pairings whose agent reads a Skill IncarnaMind wrote and the User changed, after the
   * Skill's text changed: it was left as it is, and `replaceAgentSkill` replaces it (#3430).
   */
  skillsOutOfDate: string[];
  /**
   * The pairings whose agent installs an install file IncarnaMind made, hasn't been used and isn't
   * connected now: the file waits for it, and `openAgentInstallAgain` makes it and opens it once
   * more. After a restart, one whose agent connected but was never used is among them until its
   * agent connects again (#3523).
   */
  awaitingInstall: string[];
  /**
   * The pairings whose agent last connected with a legacy v1 shim instead of the mutual HMAC
   * handshake (ADR-0036, #2049): still accepted so existing installs aren't cut off, with a line
   * asking the User to reinstall or reconnect. Cleared once that pairing connects with v2.
   */
  shimsOutOfDate: string[];
  /**
   * Command-line AI programs currently ticked on for Note conversations and background runs
   * (live pairing with "hosted-agents" consent).
   */
  hostedEnabled?: AgentClientId[];
  /**
   * Command-line AI programs with a legacy check-only consent (switch stays Off until Note use is
   * explicitly allowed).
   */
  checksOnly?: AgentClientId[];
  /**
   * Pairings created only by ticking a found program in Settings › AI, with no external settings
   * file or Skill written yet.
   */
  tickedOnly?: string[];
  /** Live pairings whose outside or hosted permission was taken back in Settings › Privacy (#4275). */
  consentTakenBack?: string[];
  /** True when the local agent listener could not open so installed AIs cannot be reached (#4292). */
  listenerUnavailable?: true;
  /** Names of previously connected pairings that were disconnected, keyed by pairing id. */
  disconnectedNames?: Record<string, string>;
  /** Saved command for "Another program…" (custom ACP v1 CLI) on this device (#4049). */
  customAcpCommand?: string | null;
  /** True when per-conversation mirrored Library files (`--conversation-files`) are enabled (#4392). */
  conversationFiles?: true;
}
