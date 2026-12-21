import { translate } from "../../shared/i18n";
import type { MeetingHelpKind } from "../../shared/meetingHelp";
import { cueTarget } from "../../shared/units";
import { silentLogger } from "../activityLog";
import { serviceOf } from "../agents";
import type { AgentPairing, ConversationAskResult, DataKind, Meeting } from "../api";
import type { QuestionInput } from "../conversations";
import { InvalidInputError, NotFoundError } from "../errors";
import * as agentHelp from "../meetings/agentHelp";
import type { Stage23 } from "./setupMeetings";

export function setupMeetingHelp(ctx: Stage23) {
  const {
    adapters,
    answers,
    chat,
    citing,
    consent,
    conversations,
    db,
    embedding,
    events,
    helpConversations,
    late,
    lifetime,
    liveDocument,
    meetings,
    minds,
    modelInUseIn,
    now,
    publishConversation,
    settings,
    transcripts,
    typedQuestions,
  } = ctx;
  /** The Meeting of a call that records or is paused, whose help this is; never a voice memo's. */
  const liveCall = (meetingId: unknown): Meeting => {
    const meeting = meetings.get(meetingId);
    if (meeting.status !== "recording" && meeting.status !== "paused") {
      throw new InvalidInputError({ key: "error.meeting.notBeingRecorded" });
    }
    if (meeting.kind === "memo") {
      throw new InvalidInputError({ key: "error.meeting.memoHelp" });
    }
    return meeting;
  };
  type AgentPress = ReturnType<typeof prepareAgentPress>;
  interface CallAsk {
    conversationId?: unknown;
    typed?: boolean;
    kind?: MeetingHelpKind;
  }
  /** Each live Meeting's ask under way, which the next waits for: so it goes on in its conversation. */
  const asking = new Map<string, Promise<unknown>>();
  /**
   * Asks `text` from a live call's Mind, in `conversationId`, or where its help went last (a new
   * conversation if that one was deleted), which the next ask goes on in; `typed`, as a question
   * typed in its panel. Once the Meeting's ask before it has begun its Answer, and only while the
   * call is still live.
   */
  const askInCall = (meeting: Meeting, text: string, how: CallAsk = {}) => {
    const pairingId = settings.get().device.meetingCallHelpAgentId;
    const selectedAgent = pairingId ? prepareAgentPress(meeting, pairingId, text, how.kind) : null;
    let ownAgent: AgentPress | null = null;
    const ask = (asking.get(meeting.id) ?? Promise.resolve())
      .then(async () => {
        if (!selectedAgent) ownAgent = await ownCallAgent(liveCall(meeting.id), text, how.kind);
        return askNow(liveCall(meeting.id), text, how, selectedAgent ?? ownAgent);
      })
      .finally(() => (selectedAgent ?? ownAgent)?.close());
    // A failed ask is its caller's to tell; the next one goes on.
    asking.set(
      meeting.id,
      ask.catch(() => undefined),
    );
    return ask;
  };
  const askNow = async (
    meeting: Meeting,
    text: string,
    { conversationId, typed = false, kind }: CallAsk,
    selectedAgent: AgentPress | null,
  ): Promise<ConversationAskResult> => {
    const { folderId } = minds.get(meeting.mindId);
    const kept = (questionId: string) => {
      typedQuestions.set(meeting.id, new Set(typedQuestions.get(meeting.id)).add(questionId));
    };
    const question = (id: unknown): QuestionInput => ({
      ...conversations.parseQuestion({
        conversationId: id,
        text,
        mindId: meeting.mindId,
        scope: folderId ? { folderIds: [folderId], tagIds: [], documentIds: [] } : null,
        model: selectedAgent ? null : modelInUseIn(meeting.mindId),
      }),
      ...(typed && { kept }),
    });
    let asked: QuestionInput;
    if (conversationId !== undefined) asked = question(conversationId);
    else {
      try {
        asked = question(helpConversations.get(meeting.id) ?? null);
      } catch (error) {
        // The conversation it went to last was deleted: a new one.
        if (!(error instanceof NotFoundError)) throw error;
        asked = question(null);
      }
    }
    const result = selectedAgent
      ? await askSelectedCallAgent(meeting, selectedAgent, asked, kind)
      : await answers.askInConversation(asked);
    if (result.asked) helpConversations.set(meeting.id, result.conversation.id);
    return result;
  };
  /** What call help through the User's own AI sends it: the question typed and the speech. */
  const CALL_HELP_SENDS: readonly DataKind[] = ["note-requests", "scoped-passages"];
  /**
   * Whether the User's own AI may answer call help they didn't choose it for: its consent to run in
   * the background, given where they connected it, already covers what call help sends (#3762).
   */
  const ownCallAgentAllowed = (pairing: AgentPairing) =>
    (pairing.client === "claude-code" || pairing.client === "codex") &&
    consent.covers("hosted-agents", serviceOf(pairing), CALL_HELP_SENDS);
  /**
   * With no model set up and no AI chosen for call help, the User's own AI a request at this
   * meeting's Note would run, reading the Note and its Transcript, within the consent it has; it
   * asks nothing (#3762). Null for none: the ask goes on to say a model is needed.
   */
  async function ownCallAgent(
    meeting: Meeting,
    text: string,
    kind?: MeetingHelpKind,
  ): Promise<AgentPress | null> {
    if (!adapters.summarizeWithMeetingAgent || embedding.localOnly()) return null;
    if (settings.get().device.meetingCallHelpAgentId !== null) return null;
    const documentId = meeting.transcript?.documentId ?? undefined;
    // Refused for the AI chosen for call help too: the Transcript is gone or kept from citing.
    if (documentId && liveDocument(documentId)?.notCited !== false) return null;
    const own = late.agents.askable(meeting.mindId, documentId).filter(ownCallAgentAllowed);
    if (own.length === 0) return null;
    const choice = await chat.answeringModel(modelInUseIn(meeting.mindId) ?? undefined);
    const readiness = await chat.readiness(choice);
    if (readiness.ready || readiness.reason !== "no-provider") return null;
    for (const pairing of own) {
      const client = pairing.client === "codex" ? "codex" : "claude-code";
      if (!((await adapters.ownAi?.installed(client)) ?? true)) continue;
      return prepareAgentPress(meeting, pairing.id, text, kind, false);
    }
    return null;
  }
  /** `chosen`: the AI the User chose for call help; otherwise their own AI it falls back to. */
  function prepareAgentPress(
    meeting: Meeting,
    pairingId: string,
    text: string,
    kind?: MeetingHelpKind,
    chosen = true,
  ) {
    const documentId = meeting.transcript?.documentId ?? null;
    const selectedClient = () => {
      const document = documentId ? liveDocument(documentId) : undefined;
      const current = meetings.list().find((each) => each.id === meeting.id);
      const callHelpAgent = settings.get().device.meetingCallHelpAgentId;
      if (
        !current ||
        (current.status !== "recording" && current.status !== "paused") ||
        current.mindId !== meeting.mindId ||
        (current.transcript?.documentId ?? null) !== documentId ||
        callHelpAgent !== (chosen ? pairingId : null) ||
        (documentId && (!document || document.notCited))
      )
        return null;
      const pairing = late.agents
        .askable(current.mindId, documentId ?? undefined)
        .find((each) => each.id === pairingId);
      if (!pairing) return null;
      if (chosen && consent.takenBack("hosted-agents", serviceOf(pairing)))
        return "consent" as const;
      if (!chosen && !ownCallAgentAllowed(pairing)) return null;
      return pairing.client === "claude-code" || pairing.client === "codex" ? pairing.client : null;
    };
    const client = selectedClient();
    const run = adapters.summarizeWithMeetingAgent;
    if (client === "consent") throw agentHelp.deniedCallHelpConsent();
    if (!client || !run) throw agentHelp.deniedCallHelp();
    const request = agentHelp.prepareCallHelp(
      documentId ? (transcripts?.confirmedCues(meeting.id) ?? []) : [],
      text,
      kind ?? "question",
      meeting.transcript?.partials ?? [],
    );
    return {
      pairingId,
      documentId,
      client,
      request,
      run,
      ...agentHelp.watchCallHelpAccess(events, lifetime.signal, documentId, () => {
        const nowClient = selectedClient();
        return nowClient === "consent" ? "consent" : nowClient === client;
      }),
    } as const;
  }
  async function askSelectedCallAgent(
    meeting: Meeting,
    { pairingId, documentId, request, signal, run, client, check }: AgentPress,
    question: QuestionInput,
    kind?: MeetingHelpKind,
  ): Promise<ConversationAskResult> {
    try {
      const sentAt = now();
      check();
      signal.throwIfAborted();
      const reply = await agentHelp.answerWithMeetingAgent({
        request,
        client,
        run,
        signal,
        insufficient: translate(settings.get().language, "meetings.help.agent.insufficient"),
        async cite(sources) {
          if (!documentId) return [];
          const version = await transcripts?.refresh(meeting.id);
          signal.throwIfAborted();
          const indexed = await late.transcriptCues(documentId, version ?? undefined);
          return sources.map((source) => {
            const matches = indexed.filter(
              (cue) =>
                cue.target === cueTarget(source.startMs, source.endMs) && cue.text === source.text,
            );
            const [cue] = matches;
            return cue && matches.length === 1
              ? citing.citeUnit(cue.passageId, cue.text, cue.page, cue.at)
              : null;
          });
        },
      });
      check();
      signal.throwIfAborted();
      const { turn, answer } = db.transaction(() => {
        const { turn } = conversations.add(
          {
            ...question,
            scope: documentId ? { folderIds: [], tagIds: [], documentIds: [documentId] } : null,
            model: null,
          },
          null,
          null,
          undefined,
          kind ?? null,
        );
        const answer = conversations.writeAnswer(turn.answer.id, {
          text: reply.text,
          citations: reply.citations,
          figures: [],
          analyses: [],
          toolCalls: [],
          support: null,
          textOrigin: null,
          read: null,
          steps: {
            sentAt: reply.sent ? sentAt : null,
            finishedAt: now(),
            phases: [],
            reasoning: null,
            meetingHelpAgent: { meetingId: meeting.id, pairingId, client },
            ...(kind && { pressed: kind }),
          },
          outcome: { status: "done", error: null },
        });
        return { turn, answer };
      });
      question.kept?.(turn.question.id);
      publishConversation({ ...turn, answer: answer ?? turn.answer });
      return {
        asked: true,
        conversation: turn.conversation,
        questionId: turn.question.id,
        answerId: turn.answer.id,
      };
    } catch (error) {
      if (signal.aborted) {
        throw signal.reason instanceof InvalidInputError
          ? signal.reason
          : agentHelp.deniedCallHelp();
      }
      if (error instanceof InvalidInputError) throw error;
      (adapters.log ?? silentLogger).warn("meeting.callHelpAgentFailed", {
        kind: error instanceof Error ? error.name : "unknown",
      });
      throw new InvalidInputError({ key: "error.meeting.callHelpAgentFailed" });
    }
  }
  return { askInCall, liveCall };
}

export type Stage24 = Stage23 & ReturnType<typeof setupMeetingHelp>;
