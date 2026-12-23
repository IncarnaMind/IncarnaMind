import type { AgentPairing, ChatReadiness } from "../../../core/api";
import { askAgent, useConnectedAgentsRead, useNoteAgents, useReadAgentsToAsk } from "../askYourAi";
import { checkOnceConnected } from "../checkOnceConnected";
import { dismissCheckProblem } from "../checks";
import { AskAgentLine } from "../components/AskAgentLine";
import { NoteCantReadLine } from "../components/noteAsk/NoteCantReadLine";
import { ProblemLine } from "../components/ProblemLine";
import {
  ReadinessExplanation,
  readinessAction,
  readinessAlso,
} from "../components/providers/ChatReadinessNotice";
import { useT } from "../i18n";
import { checkInBackground, lastAskedOf, pressCheck } from "../itemCheck";
import { useNoteAskShown } from "../ownAiInNote";
import { useAppStore } from "../store";
import { ConnectAiLine } from "./ConnectAiLine";

/**
 * Why a Check gave no marks while no model can run it, in the Note's card, which every Check
 * (the card's, the Note's bar, ⌘K) ends in (#3533). With no model set up and the User's own AI
 * connected, that AI is asked to check the Note, as it is asked in the chat box (#3373); with none,
 * the line says what a check needs.
 */
export function CheckNotReady({
  mindId,
  readiness,
}: {
  mindId: string;
  readiness: Extract<ChatReadiness, { ready: false }>;
}) {
  const t = useT();
  const openSettings = useAppStore((state) => state.openSettings);
  useReadAgentsToAsk(mindId);
  useReadAgentsToAsk(null);
  const agents = useConnectedAgentsRead(mindId);
  const noteAgents = useNoteAgents(mindId);
  const connected = useConnectedAgentsRead(null);
  const inNote = useNoteAskShown(mindId);
  const dismiss = () => dismissCheckProblem(mindId);
  const setUp = readinessAction(readiness, t, openSettings, t("question.setUp"), dismiss);
  const noModel = readiness.reason === "no-provider";
  // Until the agents are read the line holds its place, empty, so the card's height is right when
  // it comes.
  if (noModel && agents === null && noteAgents.length === 0) {
    return <p className="mind-health-line">{"\u00A0"}</p>;
  }
  const askableAgents = agents && agents.length > 0 ? agents : noteAgents;
  if (noModel && askableAgents.length > 0) {
    // An agent that runs here checks in the background, as the Note's Check does (#3606); with the
    // Note's own input there is no other chat to continue in (#3896).
    const ask = async (agent: AgentPairing, openChat = false) => {
      const went =
        (!openChat && (await checkInBackground({ kind: "note", mindId }, agent.id))) ||
        (await askAgent(agent, mindId, { kind: "check" }, undefined, { openChat }));
      if (went) dismiss();
    };
    return (
      <AskAgentLine
        agents={askableAgents}
        label={(agent) => t("agents.ask.action", { agent })}
        onAsk={(agent) => void ask(agent).catch(useAppStore.getState().reportError)}
        {...(!inNote && { onContinue: (agent: AgentPairing) => void ask(agent, true) })}
        testId="checks-ask-agent"
        className="mind-health-line"
      />
    );
  }
  if (noModel && connected === null) return <p className="mind-health-line">{"\u00A0"}</p>;
  if (noModel && connected !== null && connected.length > 0) {
    return (
      <NoteCantReadLine
        mindId={mindId}
        connected={connected}
        testId="checks-problem"
        className="mind-health-line"
        onMoved={dismiss}
        onOpenedSettings={dismiss}
      />
    );
  }
  if (noModel) {
    const item = { kind: "note", mindId } as const;
    const leave = () => {
      dismiss();
      const asked = lastAskedOf(item);
      checkOnceConnected(item, () => void pressCheck(item, undefined, undefined, asked));
    };
    return <ConnectAiLine testId="checks-problem" onLeave={leave} />;
  }
  return (
    <ProblemLine
      testId="checks-problem"
      className="mind-health-line"
      action={setUp}
      also={readinessAlso(readiness, t, openSettings, dismiss)}
    >
      <ReadinessExplanation readiness={readiness} inLine />
    </ProblemLine>
  );
}
