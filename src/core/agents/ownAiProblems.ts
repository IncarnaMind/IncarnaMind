/**
 * Environment and workspace configuration problems that stop a hosted own-AI turn before it can run
 * (#4049).
 */
export type OwnAiEnvProblem =
  /** A workspace settings folder or file inside the conversation folder was a link or couldn't be replaced safely (#4049). */
  | "unsafe-settings"
  /** The program's own settings still list a standing IncarnaMind server that can't be suppressed per run (#4049). */
  | "standing-server"
  /** Restricted mode (`GEMINI_RESTRICTED_MODE=true`) in the shell environment stops our Tools from starting (#4049). */
  | "restricted-mode"
  /** A file the AI left in the conversation folder could not be removed before starting (#4049). */
  | "autorun-cleanup";
