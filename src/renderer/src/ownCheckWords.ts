import { useEffect, useState } from "react";
import type { OwnAiCheckProblem, OwnAiCheckSaid, SharedTextDocument } from "../../core/api";
import type { Language } from "../../core/language";
import { daysAfter } from "../../shared/dates";
import type { Translate } from "../../shared/locations";
import { ownCheckProblemKey } from "./components/agents/agentWords";
import { formatResetTime } from "./cost";

export interface OwnCheckFailure extends OwnAiCheckSaid {
  problem: OwnAiCheckProblem;
  versions?: { found: string; lowest: string };
  count?: number;
  /** For "no-documents": a Document left out that the User can count (#5011). */
  sharedText?: SharedTextDocument;
}

/** The latest a timer can be set for: a later one fires at once. */
const TIMER_MOST_MS = 2 ** 31 - 1;

const waitUntil = (at: string | undefined): number | null => {
  const wait = at === undefined ? Number.NaN : Date.parse(at) - Date.now();
  return wait > 0 ? wait : null;
};

/** Draws again once the reset has passed, when its time is no longer said. */
export function useResetPassing(resetsAt: string | undefined): void {
  const [, passed] = useState(0);
  useEffect(() => {
    const wait = waitUntil(resetsAt);
    if (wait === null) return;
    const timer = setTimeout(() => passed((times) => times + 1), Math.min(wait, TIMER_MOST_MS));
    return () => clearTimeout(timer);
  }, [resetsAt]);
}

/** Why a Check on the User's own AI ended, with when a limit resets while that is still to come (#4995). */
export function ownCheckWords(
  { problem, versions, count, limit, sharedText }: OwnCheckFailure,
  { agent, client }: { agent: string; client: string | null },
  options: { background: boolean; item: boolean },
  t: Translate,
  language: Language,
): string {
  if (sharedText) {
    return t("checks.problem.no-documents.sharedText", { name: sharedText.documentName });
  }
  const why =
    problem === "plan-limit" && limit?.kind === "plan"
      ? t("agents.ownCheck.problem.plan-limit.plan", {
          plan: client === "claude-code" ? "Claude" : agent,
        })
      : t(
          ownCheckProblemKey(problem, client, {
            ...options,
            ...(count !== undefined && { count }),
          }),
          {
            agent,
            found: versions?.found ?? "",
            lowest: versions?.lowest ?? "",
            ...(count !== undefined && { count: String(count) }),
          },
        );
  const resetsAt = limit?.resetsAt;
  if (resetsAt === undefined || waitUntil(resetsAt) === null) return why;
  return t(daysAfter(resetsAt) === 0 ? "agents.ownCheck.resetsAt" : "agents.ownCheck.resetsOn", {
    why,
    time: formatResetTime(resetsAt, language),
  });
}

/** The program's own sentence, named as its own, under ours (#4995). */
export const saidLine = (said: string | undefined, agent: string, t: Translate): string | null =>
  said === undefined ? null : t("agents.ownCheck.said", { agent, words: said });

/** That nothing comes from the program checking, or that it can't reach its AI service. */
export const silentLine = (
  silent: true | "unreached" | undefined,
  agent: string,
  t: Translate,
): string | null =>
  silent
    ? t(silent === "unreached" ? "agents.ownCheck.unreached" : "agents.ownCheck.quiet", { agent })
    : null;

const ANOTHER_CAN: ReadonlySet<OwnAiCheckProblem> = new Set<OwnAiCheckProblem>([
  "plan-limit",
  "billing",
  "org-plan-off",
  "certificate",
  "safety",
  "signed-out",
  "git-bash",
  "missing",
  "too-old",
  "unreachable",
  "service",
  "failed",
]);

/** What nothing here mends, trying again included: it's changed in the program or the network. */
const MENDED_ELSEWHERE: ReadonlySet<OwnAiCheckProblem> = new Set<OwnAiCheckProblem>([
  "org-plan-off",
  "certificate",
]);

export const mendedElsewhere = (problem: OwnAiCheckProblem | undefined): boolean =>
  problem !== undefined && MENDED_ELSEWHERE.has(problem);

/** Whether another of the User's programs is offered in words: this one can't go on by itself now (#4995). */
export const anotherCanCheck = (problem: OwnAiCheckProblem | undefined): boolean =>
  problem !== undefined && ANOTHER_CAN.has(problem);
