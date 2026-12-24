import type { OwnAiRunRequest } from "../core/agents/ownAiRunRequest";

/**
 * Programs that get a sealed check's instructions from a file, as the system prompt every request
 * begins with, so what they clear or compact never takes it. Codex has its own way in
 * (./codexInstructions).
 */
const FROM_A_FILE: ReadonlySet<string> = new Set(["claude-code", "opencode", "qwen-code"]);

export const instructionsWithRules = (
  instructions: string,
  rules: NonNullable<OwnAiRunRequest["rules"]>,
): string => `${instructions}\n\n${rules.text}`;

/** The run with a whole check's rules in its instructions, where its program keeps them (#4036). */
export function withCheckRules(request: OwnAiRunRequest): OwnAiRunRequest {
  const { rules, ...run } = request;
  if (!rules || !FROM_A_FILE.has(request.client)) return request;
  rules.held();
  return { ...run, instructions: instructionsWithRules(request.instructions, rules) };
}
