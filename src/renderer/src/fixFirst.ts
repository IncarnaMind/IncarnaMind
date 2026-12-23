import type { OwnAiCheckProblem } from "../../core/api";
import { useT } from "./i18n";
import { useAppStore } from "./store";
import { type ClaudeCodeFix, claudeCodeNeed, useClaudeCodeFix } from "./useClaudeCodeFix";

/** What has to be done before a check a program refused is tried again: signing in (#4956), installing it (#4995) or updating it (#5055). */
export function useFixFirst(
  problem: OwnAiCheckProblem | undefined,
  client: string | null | undefined,
  testId: string,
  at?: string | null,
): { before: ClaudeCodeFix["action"] } & Pick<ClaudeCodeFix, "words" | "instead"> {
  const t = useT();
  const fix = useClaudeCodeFix(claudeCodeNeed(problem, client), testId, at);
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
  return { before: fix?.action, words: fix?.words ?? null, instead: fix?.instead };
}
