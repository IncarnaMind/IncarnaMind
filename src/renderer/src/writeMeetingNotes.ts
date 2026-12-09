import type { NoteRequestPurpose, Skill } from "../../core/api";
import type { MessageKey } from "../../shared/i18n";
import { askAgent, askFirstAgent } from "./askYourAi";
import { core } from "./core";
import { type CallStop, setWriting, useNotesAsked } from "./meetingNotesAsked";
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

const templateUndoWatchers = new Map<string, () => void>();

function clearTemplateUndo(meetingId: string): void {
  templateUndoWatchers.get(meetingId)?.();
  templateUndoWatchers.delete(meetingId);
}

/** Keeps `writeupTemplateId` in step with editor Undo/Redo of an own-AI template refill (#4270). */
function followTemplateUndo(meetingId: string, mindId: string, turnId: string): void {
  clearTemplateUndo(meetingId);
  let cancelled = false;
  let unsub: (() => void) | null = null;
  templateUndoWatchers.set(meetingId, () => {
    cancelled = true;
    unsub?.();
  });
  void import("./askedChanges")
    .then(({ followedOf, useAskedChanges }) => {
      if (cancelled) return;
      let stopFollowed: (() => void) | null = null;
      let currentFollowed: ReturnType<typeof followedOf> = null;
      let lastUndone = false;
      const sync = () => {
        const followed = followedOf(turnId, mindId);
        if (followed !== currentFollowed) {
          stopFollowed?.();
          currentFollowed = followed;
          stopFollowed = followed ? followed.observe(sync) : null;
        }
        const outcome = useAskedChanges.getState().outcomes[turnId]?.[mindId];
        const state = followed?.state();
        const undone = outcome === "undone" || state === "undone";
        if (undone === lastUndone) return;
        if (!undone && outcome !== "applied" && state !== "done") return;
        lastUndone = undone;
        void core
          .followMeetingFillUndo({ meetingId, undone })
          .catch(useAppStore.getState().reportError);
      };
      const stopStore = useAskedChanges.subscribe(sync);
      unsub = () => {
        stopStore();
        stopFollowed?.();
      };
      sync();
    })
    .catch(useAppStore.getState().reportError);
}

/**
 * The Meeting turn once it has ended: what it changed, or null when it didn't land. Keyed by
 * turnId (through `endedByTurn`) so a follow-up taking the conversation's visible slot never
 * leaves Write notes hanging (#3731).
 */
function landed(conversationId: string, turnId: string): Promise<{ changed: number } | null> {
  return new Promise((resolve) => {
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
  options?: { templateId?: string | null; trackUndo?: boolean },
): Promise<boolean> {
  const { mindId } = meeting;
  clearTemplateUndo(meeting.id);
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
  try {
    const went = await askInNote(
      mindId,
      { words, quote: "", selection: null, caret: "" },
      {
        ...(agentId ? { pairingId: agentId } : {}),
        purpose,
      },
    );
    if (agentId && (went === "started" || went === "sent")) {
      setSelectedPairingForMind(mindId, agentId);
    }
    if (went === "link") {
      if (agentId) {
        const documentId = meeting.transcript?.documentId ?? undefined;
        const allowed = await core.listAgentsToAsk(mindId, ...(documentId ? [documentId] : []));
        const chosen = allowed.find((pairing) => pairing.id === agentId);
        if (!chosen) return false;
        byLink = await askAgent(chosen, mindId, { kind: "meeting", meetingId: meeting.id });
        return byLink;
      }
      byLink =
        (await askFirstAgent(mindId, { kind: "meeting", meetingId: meeting.id })) === "asked";
      return byLink;
    }
    // Held behind a reply running, it went: the conversation shows it, and it runs once that ends.
    if (went === "sent") return true;
    // A problem is said on the line above the input, with what to do.
    if (went !== "started") return false;
    const started = useNoteAsks.getState().lastByMind[mindId];
    if (!started) return true;
    if (options?.trackUndo) followTemplateUndo(meeting.id, mindId, started.turnId);
    const ask = await landed(started.conversationId, started.turnId);
    if (ask && ask.changed > 0) {
      await turnApplied(started.turnId);
      await checkFromAssistant(mindId).catch(useAppStore.getState().reportError);
    } else if (options?.trackUndo) {
      clearTemplateUndo(meeting.id);
      await core
        .followMeetingFillUndo({ meetingId: meeting.id, undone: true })
        .catch(useAppStore.getState().reportError);
    }
    return true;
  } finally {
    if (!byLink) setWriting(meeting, false);
  }
}
