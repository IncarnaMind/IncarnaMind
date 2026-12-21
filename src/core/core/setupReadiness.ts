import type { DecisionHostStatus } from "../api";
import { newestReads, readNewest } from "../newest";
import {
  DECISION_HOST_ENTRIES,
  DECISION_HOSTS,
  type DecisionHost,
} from "../providers/catalog/decisions";
import type { Stage17 } from "./setupReferences";

export function setupReadiness(ctx: Stage17) {
  const { bind, chat, chatGpt, claudeAccount, copilot, events, jev, late, lifetime, settings } =
    ctx;
  /** The model chosen for checks goes with its host's key: the AI model checks every sentence again. */
  const checkDecisionKeyGone = (hosts: readonly DecisionHost[]) => {
    const chosen = settings.get().device.checkDecisionModel;
    if (chosen !== null && chosen !== "off" && hosts.includes(chosen.host))
      events.emit("settings.changed", settings.update({ device: { checkDecisionModel: null } }));
  };
  /** A decision model host's key or account was kept or forgotten: say so. */
  const decisionsChanged = async (hosts: DecisionHostStatus[]) => {
    if (lifetime.signal.aborted) return hosts;
    events.emit("decisions.changed", hosts);
    await late.dataFlowsChanged();
    return hosts;
  };
  /** The hosts that reach their decision models with this chat provider's key: OpenRouter's, OpenAI's, the Qwen key's. */
  const hostsOnKeyOf = async (providerId: string) => {
    const riding: DecisionHost[] = [];
    for (const host of DECISION_HOSTS) {
      const { key, provider } = DECISION_HOST_ENTRIES[host];
      if (key !== "provider" || !provider) continue;
      if ((await chat.apiKeyOf(provider))?.providerId === providerId) riding.push(host);
    }
    return riding;
  };
  /** Jev's key was kept or removed: say so. */
  const jevChanged = async () => {
    const status = await jev.status();
    if (lifetime.signal.aborted) return status;
    events.emit("jev.changed", status);
    return status;
  };
  const settingsChanged = () => events.emit("settings.changed", settings.get());
  const readinessRead = newestReads();
  const readinessChanged = async () => {
    const newest = readinessRead();
    try {
      const readiness = await readNewest(
        newest,
        () => chat.readiness(),
        () => lifetime.signal.aborted,
      );
      if (!lifetime.signal.aborted && newest()) {
        events.emit("chatReadiness.changed", readiness);
        late.agentsModelChanged(readiness.ready);
      }
    } catch (error) {
      // Reading the keychain is async, so the core may have closed meanwhile: nobody is listening.
      if (!lifetime.signal.aborted) throw error;
    }
  };
  bind({ readinessChanged });
  const chatGptRead = newestReads();
  bind({
    chatGptChanged: () => {
      const report = async () => {
        const newest = chatGptRead();
        // The status never rejects: a keychain failure reads as "unreadable" and a model-list
        // failure as the known models, so there is no failed newest read to retry (#2398).
        const status = await chatGpt.status();
        if (lifetime.signal.aborted) return;
        if (newest()) events.emit("chatGptPlan.changed", status);
        await readinessChanged();
      };
      report().catch((error: unknown) => {
        if (!lifetime.signal.aborted) console.error(error);
      });
    },
  });
  bind({
    claudeAccountChanged: () => {
      const report = async () => {
        const status = await claudeAccount.status();
        if (lifetime.signal.aborted) return;
        events.emit("claudeAccount.changed", status);
        await readinessChanged();
      };
      report().catch((error: unknown) => {
        if (!lifetime.signal.aborted) console.error(error);
      });
    },
  });
  // Not a readiness change: the renderer keeps its model lists.
  bind({
    chatGptLimitsChanged: () => {
      const newest = chatGptRead();
      // As the plan's status, this read never rejects (#2398).
      chatGpt.status().then(
        (status) => {
          if (!lifetime.signal.aborted && newest()) events.emit("chatGptPlan.changed", status);
        },
        (error: unknown) => {
          if (!lifetime.signal.aborted) console.error(error);
        },
      );
    },
  });
  const copilotRead = newestReads();
  bind({
    copilotChanged: () => {
      const report = async () => {
        const newest = copilotRead();
        // As the ChatGPT plan's status, this never rejects: a keychain failure reads as "unreadable",
        // so there is no failed newest read to retry (#2398).
        const status = await copilot.status();
        if (lifetime.signal.aborted) return;
        if (newest()) events.emit("copilot.changed", status);
        await readinessChanged();
      };
      report().catch((error: unknown) => {
        if (!lifetime.signal.aborted) console.error(error);
      });
    },
  });
  return {
    checkDecisionKeyGone,
    decisionsChanged,
    hostsOnKeyOf,
    jevChanged,
    readinessChanged,
    settingsChanged,
  };
}

export type Stage18 = Stage17 & ReturnType<typeof setupReadiness>;
