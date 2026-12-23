import type { AgentPairing, Meeting, NoteRequestPurpose, Skill } from "../../core/api";
import { type MessageKey, translate } from "../../shared/i18n";
import { showNoAskableAgentNotice } from "./askScopeReach";
import { askAgent, askFirstAgent } from "./askYourAi";
import { core } from "./core";
import { languageNow } from "./i18n";
import { currentTabOf } from "./layoutSlice";
import { letGoOfUndoneFill } from "./meetingFillSteps";
import {
  type CallStop,
  notesAgentIdOf,
  pendingTemplateOf,
  pendingTemplateVersion,
  setPendingTemplate,
  setTemplateProblem,
  setWriting,
  useNotesAsked,
} from "./meetingNotesAsked";
import { checkFromAssistant } from "./mindCheck";
import { setSelectedPairingForMind } from "./noteConversations";
import { askInNote, turnApplied, useNoteAsks } from "./ownAiInNote";
import { skillTitle } from "./skillText";
import { useAppStore } from "./store";

export { useNotesAsked };

type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

/** Visible request text for Write notes, naming the chosen Meeting template when one applies (#4270). */
export function meetingWriteNotesRequest(
  meeting: Pick<CallStop, "kind" | "writeupTemplateId">,
  skills: readonly Skill[],
  t: Translate,
  templateId?: string | null,
): string {
  if (meeting.kind === "memo") return t("meetings.memo.writeNotesRequest");
  const chosenId = templateId !== undefined ? templateId : (meeting.writeupTemplateId ?? null);
  const chosen = chosenId
    ? skills.find((skill) => skill.id === chosenId && skill.meetingTemplate && skill.enabled)
    : undefined;
  return chosen
    ? t("meetings.foot.writeNotesRequestWithTemplate", { template: skillTitle(chosen.name, t) })
    : t("meetings.foot.writeNotesRequest");
}

const landed = (conversationId: string, turnId: string): Promise<{ changed: number } | null> =>
  new Promise((resolve) => {
    const settled = (state: ReturnType<typeof useNoteAsks.getState>) => {
      const ended = state.endedByTurn?.[turnId];
      if (ended) {
        resolve(ended.state === "landed" ? { changed: ended.changed } : null);
        return true;
      }
      const ask = state.byConversation[conversationId];
      if (!ask || ask.turnId !== turnId) return false;
      if (ask.state === "working") return false;
      resolve(ask.state === "landed" ? { changed: ask.changed } : null);
      return true;
    };
    if (settled(useNoteAsks.getState())) return;
    const stop = useNoteAsks.subscribe((state) => {
      if (settled(state)) stop();
    });
  });

/** The AI chosen for the notes, or null where it can't read both the Note and its Transcript. */
async function chosenAgent(
  { mindId, transcript }: CallStop,
  agentId: string,
): Promise<AgentPairing | null> {
  const documentId = transcript?.documentId ?? undefined;
  const allowed = await core.listAgentsToAsk(mindId, ...(documentId ? [documentId] : []));
  // One not let in from its own app may still run in the Note's conversation, by its own consent.
  const chosen =
    allowed.find((pairing) => pairing.id === agentId) ??
    (await core.listNoteAgents(mindId)).find((pairing) => pairing.id === agentId);
  if (chosen) return chosen;
  // With no AI to ask at all, the notice says why, as the Note's foot does (#4319).
  if (allowed.length === 0 && (await core.listAgentsToAsk(null)).length === 0) {
    await showNoAskableAgentNotice([], { ...(documentId && { documentId }) });
  }
  return null;
}

/**
 * Write notes (#3762): the meeting's Note asks its own AI to write the notes from the call, as
 * the Note's input asks, then checks what it wrote in the same press. An AI reached only through
 * its own app gets the request by its link, as the input sends one. Whether the request went.
 */
export async function writeMeetingNotes(
  meeting: CallStop,
  words: string,
  agentId?: string | null,
  options?: { templateId?: string | null },
): Promise<boolean> {
  const { mindId } = meeting;
  setWriting(meeting, true);
  let byLink = false;
  const templateId =
    meeting.kind === "memo"
      ? undefined
      : options?.templateId !== undefined
        ? options.templateId
        : meeting.writeupTemplateId !== undefined
          ? meeting.writeupTemplateId
          : undefined;
  const purpose: NoteRequestPurpose =
    templateId !== undefined ? { kind: "meeting-notes", templateId } : { kind: "meeting-notes" };
  const language = languageNow();
  // Pressed in the Note's tab, as the Note's input asks: closed, it doesn't come back (#4319).
  const front = currentTabOf(useAppStore.getState().layout);
  const tabId = front?.item.kind === "mind" && front.item.mindId === mindId ? front.id : undefined;
  const skills = useAppStore.getState().skills ?? [];
  const chosenTemplate =
    meeting.kind !== "memo" && templateId
      ? skills.find((skill) => skill.id === templateId && skill.meetingTemplate && skill.enabled)
      : undefined;
  const templateTitle = chosenTemplate
    ? skillTitle(chosenTemplate.name, (key, params) => translate(language, key, params))
    : undefined;
  try {
    const chosen = agentId ? await chosenAgent(meeting, agentId) : undefined;
    if (chosen === null) return false;
    const went = await askInNote(
      mindId,
      {
        words,
        quote: "",
        selection: null,
        caret: "",
        composed: {
          kind: "meeting-notes",
          memo: meeting.kind === "memo",
          ...(templateTitle !== undefined && { templateTitle }),
          language,
        },
      },
      {
        ...(agentId ? { pairingId: agentId } : {}),
        ...(tabId !== undefined && { tabId }),
        purpose,
      },
    );
    if (agentId && (went === "started" || went === "sent")) {
      setSelectedPairingForMind(mindId, agentId);
    }
    if (went === "link") {
      const linkAsk = {
        kind: "meeting" as const,
        meetingId: meeting.id,
        ...(templateId !== undefined && { templateId }),
      };
      if (chosen) {
        byLink = await askAgent(chosen, mindId, linkAsk);
        return byLink;
      }
      byLink = (await askFirstAgent(mindId, linkAsk, { reportNone: true })) === "asked";
      return byLink;
    }
    // Held behind a reply running, it went: the conversation shows it, and it runs once that ends.
    if (went === "sent") return true;
    // A problem is said on the line above the input, with what to do.
    if (went !== "started") return false;
    const started = useNoteAsks.getState().lastByMind[mindId];
    if (!started) return true;
    const ask = await landed(started.conversationId, started.turnId);
    if (ask && ask.changed > 0) {
      await turnApplied(started.turnId);
      // The Check opens the Note to read it: a tab the User closed waits for their own Check (#4319).
      const tabs = useAppStore.getState().layout?.groups.flatMap((group) => group.tabs) ?? [];
      const shown = tabs.some((tab) => tab.item.kind === "mind" && tab.item.mindId === mindId);
      if (tabId !== undefined && !shown) return true;
      await checkFromAssistant(mindId).catch(useAppStore.getState().reportError);
    }
    return true;
  } finally {
    if (!byLink) setWriting(meeting, false);
  }
}

let nextRetryToken = 0;
const activeRetries = new Map<string, { token: number; cancel: () => void }>();

/**
 * Retries filling a stopped meeting's notes and, if the User previously chose a template while no
 * AI was available, carries that choice straight into `writeMeetingNotes` once the meeting moves
 * onto the User's own AI (#4319).
 */
export async function retryMeetingNotes(
  meetingId: string,
  readMeetings: () => readonly Meeting[],
  subscribe: (listener: () => void) => () => void,
): Promise<void> {
  activeRetries.get(meetingId)?.cancel();
  const token = ++nextRetryToken;
  const versionAtStart = pendingTemplateVersion(meetingId);
  activeRetries.set(meetingId, { token, cancel: () => {} });
  const isCurrent = () =>
    activeRetries.get(meetingId)?.token === token &&
    pendingTemplateVersion(meetingId) === versionAtStart;
  const finish = () => {
    if (activeRetries.get(meetingId)?.token === token) activeRetries.delete(meetingId);
  };
  if (letGoOfUndoneFill(meetingId)) {
    await core.followMeetingFillUndo({ meetingId, undone: true });
  }
  const before = readMeetings().find((each) => each.id === meetingId);
  const savedPending = pendingTemplateOf(meetingId);
  const pending =
    savedPending !== undefined
      ? savedPending
      : before?.kind === "meeting" &&
          before.status === "stopped" &&
          before.fill?.state === "off" &&
          before.writeupTemplateId
        ? before.writeupTemplateId
        : undefined;
  await core.fillMeetingNotes(meetingId);
  if (pending === undefined || !isCurrent()) {
    finish();
    return;
  }
  const tryStart = (): boolean => {
    if (!isCurrent()) {
      finish();
      return true;
    }
    const current = readMeetings().find((each) => each.id === meetingId);
    if (current?.kind !== "meeting" || current.status !== "stopped") {
      finish();
      return true;
    }
    const state = current.fill?.state;
    if (state === "waiting" || state === "filling" || state === "filled") {
      finish();
      setPendingTemplate(meetingId, undefined);
      return true;
    }
    if (state !== "own-ai") return false;
    finish();
    setPendingTemplate(meetingId, undefined);
    const { skills, settings } = useAppStore.getState();
    const language = settings?.language ?? "en";
    const words = meetingWriteNotesRequest(
      current,
      skills,
      (key, params) => translate(language, key, params),
      pending,
    );
    const agentId = notesAgentIdOf(current);
    void writeMeetingNotes(current, words, agentId, { templateId: pending })
      .then((went) => {
        if (!went && agentId) setTemplateProblem(meetingId, { kind: "agent-unavailable", agentId });
      })
      .catch(useAppStore.getState().reportError);
    return true;
  };
  if (tryStart()) return;
  let stop: (() => void) | null = null;
  const cancel = () => {
    clearTimeout(timeout);
    stop?.();
    finish();
  };
  const timeout = setTimeout(cancel, 10_000);
  activeRetries.set(meetingId, { token, cancel });
  stop = subscribe(() => {
    if (tryStart()) cancel();
  });
}
