import type { AgentAsked } from "../askedAgent";
import { openClaudeCodeSignIn } from "../claudeCodeInstall";
import type { ProblemAction } from "../components/ProblemLine";
import type { FileCheckOutcome } from "../itemCheck";

/** Signing in to Claude Code, before a check it refused or stopped for that is tried again (#4956). */
export function claudeSignIn(
  asked: AgentAsked | null,
  outcome: FileCheckOutcome | undefined,
  label: string,
): ProblemAction | undefined {
  const refused = outcome?.kind === "own-ai-refused" ? outcome : null;
  const problem = refused?.problem ?? asked?.problem?.problem;
  const client = refused?.client ?? asked?.agent.client;
  return problem === "signed-out" && client === "claude-code"
    ? { label, testId: "file-check-sign-in", onClick: () => void openClaudeCodeSignIn() }
    : undefined;
}
