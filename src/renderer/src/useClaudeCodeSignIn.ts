import { useState } from "react";
import type { Translate } from "../../shared/locations";
import {
  claudeCodeSignInSince,
  openClaudeCodeSignIn,
  useClaudeCodeInstallState,
} from "./claudeCodeInstall";
import { installFailureKey } from "./components/agents/ClaudeCodeInstallRow";
import type { ProblemAction } from "./components/ProblemLine";
import { useT } from "./i18n";

export interface ClaudeCodeSignIn {
  /** Where the sign-in stands, in place of the problem's own words; null until one starts. */
  words: string | null;
  /** None once signed in: trying again is what helps then. */
  action: ProblemAction | undefined;
}

/**
 * Signing in to Claude Code from the line that says it isn't: the browser opens behind this window
 * or in front of it, so the line itself says how that goes. `at`, an ISO time, is when the
 * problem came: a sign-in that ended before it says nothing about it.
 */
export function useClaudeCodeSignIn(
  signedOut: boolean,
  testId: string,
  at?: string | null,
): ClaudeCodeSignIn | null {
  const t = useT();
  const state = useClaudeCodeInstallState();
  const [seen] = useState(Date.now);
  if (!signedOut) return null;
  const problemAt = at ? Date.parse(at) : seen;
  return stepOf(state, claudeCodeSignInSince() >= problemAt, testId, t);
}

function stepOf(
  state: ReturnType<typeof useClaudeCodeInstallState>,
  since: boolean,
  testId: string,
  t: Translate,
): ClaudeCodeSignIn {
  const open = (label: string): ProblemAction => ({
    label,
    testId,
    onClick: () => void openClaudeCodeSignIn(),
  });
  if (state.kind === "awaiting-sign-in") {
    return {
      words: t("setupPage.ai.install.signIn"),
      action: open(t("agents.install.signIn.reopen")),
    };
  }
  if (since && state.kind === "signed-in") {
    return { words: t("agents.install.signIn.signedIn"), action: undefined };
  }
  if (since && state.kind === "no-plan") {
    return {
      words: t("agents.install.noPlan.title"),
      action: open(t("agents.install.noPlan.tryOther")),
    };
  }
  if (since && state.kind === "failed") {
    return {
      words: t(installFailureKey(state.reason)),
      action: open(t("agents.install.signIn.reopen")),
    };
  }
  return { words: null, action: open(t("noteAsk.signIn")) };
}
