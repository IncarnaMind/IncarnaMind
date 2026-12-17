import type { AgentPairing } from "../../core/api";
import { pairingRunnerName as nameIn } from "./components/noteAsk/turnAgent";
import type { NoteAsk, NoteAsked } from "./ownAiInNote";

/** A request as it is sent, before the core answers: working, on the agent the Note's input runs. */
export function sendingAsk(
  agent: AgentPairing | null,
  mindId: string,
  conversationId: string | null,
  asked: NoteAsked,
): NoteAsk | null {
  if (!agent) return null;
  return {
    conversationId,
    mindId,
    turnId: null,
    pairingId: agent.id,
    agent: nameIn(agent),
    state: "working",
    doing: null,
    startedAt: new Date().toISOString(),
    problem: null,
    versions: null,
    reply: "",
    citations: [],
    checkDoc: null,
    changed: 0,
    waiting: [],
    made: [],
    fresh: false,
    quiet: false,
    documentsFound: 0,
    questions: [],
    mode: null,
    queued: [],
    held: [],
    asked,
  };
}
