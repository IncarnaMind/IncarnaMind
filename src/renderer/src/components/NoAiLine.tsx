import { useEffect, useState } from "react";
import type { AgentSettings } from "../../../core/api";
import { decideNoneNotice, type NoneNoticeDecision } from "../askNoneNotice";
import { core } from "../core";
import { logCaught } from "../errorLog";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { ProblemLine } from "./ProblemLine";

/** No way to ask in the example: no AI app connected (once that is read). */
export const noAiFor = (connected: readonly unknown[] | null): boolean =>
  connected !== null && connected.length === 0;

const decisionFromSettings = (agents: AgentSettings | null): NoneNoticeDecision | null => {
  if (!agents) return null;
  return decideNoneNotice(
    {
      pairings: Array.isArray(agents.pairings) ? agents.pairings : [],
      askable: [],
      hosted: [],
      enabled: agents.enabled ?? true,
      paused: agents.paused ?? null,
      tickedOnly: Array.isArray(agents.tickedOnly) ? agents.tickedOnly : [],
      consentTakenBack: Array.isArray(agents.consentTakenBack) ? agents.consentTakenBack : [],
      listenerUnavailable: agents.listenerUnavailable === true,
    },
    {},
  );
};

/**
 * Decides whether a foot with no askable AI should offer "Connect your AI" or name the paused
 * state of an already-connected AI (Local mode, "Connect AI agents" off, consent taken back in
 * Privacy, or program not installed) (#4292).
 */
export function useNoAiDecision(active: boolean): NoneNoticeDecision | null {
  const [agents, setAgents] = useState<AgentSettings | null>(null);

  useEffect(() => {
    if (!active) return;
    let current = true;
    const read = () => {
      void core
        .getAgents()
        .then((next) => {
          if (current) setAgents(next);
        })
        .catch((error: unknown) => {
          logCaught(error);
          if (current) setAgents(null);
        });
    };
    read();
    const stopAgents = core.on("agents.changed", (next) => {
      if (current) setAgents(next);
    });
    const stopSettings = core.on("settings.changed", read);
    const stopFlows = core.on("dataFlows.changed", read);
    return () => {
      current = false;
      stopAgents();
      stopSettings();
      stopFlows();
    };
  }, [active]);

  return active ? decisionFromSettings(agents) : null;
}

/**
 * Shown at a Note's foot or Home when no AI can be asked: "Asking needs your AI · Connect your AI"
 * only when no AI is connected, and otherwise each paused state's own line and Settings link (#4292).
 */
export function NoAiLine({ testId }: { testId: string }) {
  const t = useT();
  const openSettings = useAppStore((state) => state.openSettings);
  const decision = useNoAiDecision(true);
  if (!decision) {
    return (
      <span aria-hidden="true" className="font-sans text-ui leading-5">
        &nbsp;
      </span>
    );
  }
  if (decision.kind === "paused") {
    return (
      <ProblemLine
        role="status"
        testId={`${testId}-no-ai`}
        action={{
          label: t(decision.actionLabel),
          testId: `${testId}-settings`,
          onClick: () => openSettings(decision.settings),
        }}
      >
        {t(decision.wording.key, decision.wording.values)}
      </ProblemLine>
    );
  }
  return (
    <ProblemLine
      role="status"
      testId={`${testId}-no-ai`}
      action={{
        label: t("agents.install.connectYourAi"),
        testId: `${testId}-connect`,
        onClick: () => openSettings("ai"),
      }}
    >
      {t("noteAsk.noAi")}
    </ProblemLine>
  );
}
