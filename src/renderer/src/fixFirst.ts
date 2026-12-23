import type { OwnAiCheckProblem } from "../../core/api";
import type { ProblemAction } from "./components/ProblemLine";
import { useT } from "./i18n";
import { useAppStore } from "./store";
import { type ClaudeCodeSignIn, useClaudeCodeSignIn } from "./useClaudeCodeSignIn";

/** What has to be done before a check a program refused is tried again: signing in (#4956), or installing it (#4995). */
export function useFixFirst(
  problem: OwnAiCheckProblem | undefined,
  client: string | null | undefined,
  testId: string,
  at?: string | null,
): { before: ProblemAction | undefined; words: ClaudeCodeSignIn["words"] } {
  const t = useT();
  const signIn = useClaudeCodeSignIn(
    problem === "signed-out" && client === "claude-code",
    `${testId}-sign-in`,
    at,
  );
  if (problem === "missing") {
    return {
      before: {
        label: t("agents.ownCheck.openSettings"),
        testId: `${testId}-open-settings`,
        onClick: () => useAppStore.getState().openSettings("ai"),
      },
      words: null,
    };
  }
  return { before: signIn?.action, words: signIn?.words ?? null };
}
