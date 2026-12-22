import type { OwnAiCheckProblem } from "../../core/api";
import type { Translate } from "../../shared/locations";
import { openClaudeCodeSignIn } from "./claudeCodeInstall";
import type { ProblemAction } from "./components/ProblemLine";
import { useAppStore } from "./store";

/** What has to be done before a check a program refused is tried again: signing in (#4956), or installing it (#4995). */
export function fixFirst(
  problem: OwnAiCheckProblem | undefined,
  client: string | null | undefined,
  testId: string,
  t: Translate,
): ProblemAction | undefined {
  if (problem === "missing") {
    return {
      label: t("agents.ownCheck.openSettings"),
      testId: `${testId}-open-settings`,
      onClick: () => useAppStore.getState().openSettings("ai"),
    };
  }
  return problem === "signed-out" && client === "claude-code"
    ? {
        label: t("noteAsk.signIn"),
        testId: `${testId}-sign-in`,
        onClick: () => void openClaudeCodeSignIn(),
      }
    : undefined;
}
