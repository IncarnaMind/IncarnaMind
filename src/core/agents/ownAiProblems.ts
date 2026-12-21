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
  | "restricted-mode";

/** Why a check on the User's own AI has nothing to search: told before anything is asked. */
export type OwnAiScopeProblem =
  /** None of the Documents it is checked against is read yet: some are still being read (#3906). */
  | "reading"
  /** No Document to check against: none at all, or only copies of the file checked (#4244). */
  | "no-documents";
