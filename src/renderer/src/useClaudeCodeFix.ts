import { useState } from "react";
import { GIT_FOR_WINDOWS_URL } from "../../shared/claudeCodeGitBash";
import type { Translate } from "../../shared/locations";
import {
  cancelClaudeCodeInstall,
  claudeCodeSignInSince,
  openClaudeCodeSignIn,
  startClaudeCodeInstall,
  useClaudeCodeInstallAvailability,
  useClaudeCodeInstallState,
} from "./claudeCodeInstall";
import { installFailureKey } from "./components/agents/ClaudeCodeInstallRow";
import type { ProblemAction } from "./components/ProblemLine";
import { useT } from "./i18n";
import { useAppStore } from "./store";

type Need = "sign-in" | "update";

export interface ClaudeCodeFix {
  /** Where it stands, in place of the problem's own words; null until it starts. */
  words: string | null;
  /** None once it is done: trying again is what helps then. */
  action: ProblemAction | undefined;
  /** In place of trying again, where that can't help; null while there is nothing to do but wait. */
  instead?: ProblemAction | null;
}

/** What Claude Code needs before it can answer: signing in, or an update of the copy Anthropic's installer put here. */
export const claudeCodeNeed = (
  problem: string | null | undefined,
  client: string | null | undefined,
): Need | null =>
  client !== "claude-code"
    ? null
    : problem === "signed-out"
      ? "sign-in"
      : problem === "too-old"
        ? "update"
        : null;

/**
 * Puts Claude Code right from the line that says what is wrong with it: the browser opens behind
 * this window or in front of it, so the line itself says how that goes. `at`, an ISO time, is when
 * the problem came: a sign-in that ended before it says nothing about it.
 */
export function useClaudeCodeFix(
  need: Need | null,
  testId: string,
  at?: string | null,
): ClaudeCodeFix | null {
  const t = useT();
  const state = useClaudeCodeInstallState();
  const updatable = useClaudeCodeInstallAvailability()?.updatable === true;
  const localOnly = useAppStore((each) => each.embedding?.localOnly === true);
  const [seen, setSeen] = useState(() => ({ need, at: Date.now() }));
  if (seen.need !== need) setSeen({ need, at: Date.now() });
  if (need === null || (need === "update" && (!updatable || localOnly))) return null;
  const problemAt = at ? Date.parse(at) : seen.at;
  return stepOf(need, state, claudeCodeSignInSince() >= problemAt, testId, t);
}

function stepOf(
  need: Need,
  state: ReturnType<typeof useClaudeCodeInstallState>,
  since: boolean,
  testId: string,
  t: Translate,
): ClaudeCodeFix {
  const signIn = (label: string): ProblemAction => ({
    label,
    testId: `${testId}-sign-in`,
    onClick: () => void openClaudeCodeSignIn(),
  });
  const update = (label: string): ProblemAction => ({
    label,
    testId: `${testId}-update`,
    onClick: () => void startClaudeCodeInstall({ update: true }),
  });
  const useAnother: ProblemAction = {
    label: t("agents.install.useAnother"),
    testId: `${testId}-use-another`,
    onClick: () => useAppStore.getState().openSettings("ai"),
  };
  if (need === "update" && since && state.kind === "installing") {
    return {
      words: t("agents.install.update.running"),
      action: {
        label: t("agents.install.progress.cancel"),
        testId: `${testId}-update-cancel`,
        onClick: () => void cancelClaudeCodeInstall(),
      },
      instead: null,
    };
  }
  if (state.kind === "awaiting-sign-in") {
    return {
      words: t("setupPage.ai.install.signIn"),
      action: signIn(t("agents.install.signIn.reopen")),
    };
  }
  if (since && state.kind === "signed-in") {
    return {
      words: t(need === "update" ? "agents.install.update.done" : "agents.install.signIn.signedIn"),
      action: undefined,
    };
  }
  if (since && state.kind === "no-plan") {
    return {
      words: t("agents.install.failed.noPlan"),
      action: signIn(t("agents.install.noPlan.tryOther")),
      instead: useAnother,
    };
  }
  if (since && state.kind === "failed") {
    const { reason } = state;
    const gitWindows: ProblemAction = {
      label: t("agents.install.failed.gitBashLink"),
      testId: `${testId}-git-windows`,
      onClick: () => window.open(GIT_FOR_WINDOWS_URL, "_blank", "noreferrer"),
    };
    return {
      words: t(installFailureKey(reason)),
      action:
        need === "sign-in" || reason === "sign-in-failed"
          ? signIn(
              t(
                reason === "git-bash"
                  ? "agents.install.failed.retry"
                  : "agents.install.signIn.reopen",
              ),
            )
          : update(t("agents.install.failed.retry")),
      ...(reason === "network" && { instead: useAnother }),
      ...(reason === "git-bash" && { instead: gitWindows }),
    };
  }
  return {
    words: null,
    action: need === "update" ? update(t("agents.install.update")) : signIn(t("noteAsk.signIn")),
  };
}
