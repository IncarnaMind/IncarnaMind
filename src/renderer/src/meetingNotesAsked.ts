import { useEffect, useState } from "react";
import { create } from "zustand";
import type { Meeting, MeetingFillProblem, NoteRequestPurpose, NoteTurn } from "../../core/api";
import { core } from "./core";
import { useNoteAsks } from "./ownAiInNote";
import { type AppState, useAppStore } from "./store";

export type CallStop = Pick<Meeting, "id" | "mindId" | "stoppedAt"> & {
  kind?: Meeting["kind"];
  writeupTemplateId?: string;
  transcript?: { documentId: string | null } | null;
};

export type MeetingTemplateProblem =
  | { kind: "agent-unavailable"; agentId: string }
  | { kind: "fill-problem"; problem: MeetingFillProblem };

/**
 * Write notes asked and not settled yet, or handed to the User's own app by its link, which the
 * Note's conversation never holds: by Meeting, the Stop it was asked after. Also holds a plain
 * problem when a stopped meeting's template press couldn't start (#4270).
 */
const useWriting = create<{
  asked: Readonly<Record<string, string | null>>;
  templateProblems: Readonly<Record<string, MeetingTemplateProblem>>;
  pendingTemplates: Readonly<Record<string, string | null>>;
}>(() => ({
  asked: {},
  templateProblems: {},
  pendingTemplates: {},
}));

let nextPendingVersion = 0;
const pendingVersions = new Map<string, number>();

const bumpPendingVersion = (meetingId: string): void => {
  pendingVersions.set(meetingId, ++nextPendingVersion);
};

export const pendingTemplateVersion = (meetingId: string): number =>
  pendingVersions.get(meetingId) ?? 0;

export function setWriting(meeting: CallStop, asked: boolean): void {
  if (asked) bumpPendingVersion(meeting.id);
  useWriting.setState((state) => {
    const { [meeting.id]: _, ...rest } = state.asked;
    if (!asked) return { asked: rest };
    const { [meeting.id]: _problem, ...templateProblems } = state.templateProblems;
    const { [meeting.id]: _pending, ...pendingTemplates } = state.pendingTemplates;
    return {
      asked: { ...rest, [meeting.id]: meeting.stoppedAt },
      templateProblems,
      pendingTemplates,
    };
  });
}

export function setPendingTemplate(meetingId: string, templateId: string | null | undefined): void {
  bumpPendingVersion(meetingId);
  useWriting.setState((state) => {
    const { [meetingId]: _, ...rest } = state.pendingTemplates;
    return {
      pendingTemplates: templateId !== undefined ? { ...rest, [meetingId]: templateId } : rest,
    };
  });
}

export function pendingTemplateOf(meetingId: string): string | null | undefined {
  const { pendingTemplates } = useWriting.getState();
  return meetingId in pendingTemplates ? pendingTemplates[meetingId] : undefined;
}

export function setTemplateProblem(
  meetingId: string,
  problem: MeetingTemplateProblem | null,
): void {
  useWriting.setState((state) => {
    const { [meetingId]: _, ...rest } = state.templateProblems;
    return { templateProblems: problem ? { ...rest, [meetingId]: problem } : rest };
  });
}

export const useTemplateProblem = (meetingId: string): MeetingTemplateProblem | null =>
  useWriting((state) => state.templateProblems[meetingId] ?? null);

/** The AI chosen for meeting notes, whichever AIs read the Note; with none chosen, the one the notes wait for. */
const agentIdIn = (state: Pick<AppState, "settings">, meeting: Pick<Meeting, "fill">) =>
  state.settings?.device.meetingNotesAgentId ?? meeting.fill?.agentId ?? null;
export const notesAgentIdOf = (meeting: Pick<Meeting, "fill">): string | null =>
  agentIdIn(useAppStore.getState(), meeting);
export const useNotesAgentId = (meeting: Pick<Meeting, "fill">): string | null =>
  useAppStore((state) => agentIdIn(state, meeting));

const sinceStop = (at: string | null, meeting: CallStop) =>
  meeting.stoppedAt === null || (at !== null && Date.parse(at) >= Date.parse(meeting.stoppedAt));

const asksForNotes = (purpose: NoteRequestPurpose | undefined, state: NoteTurn["outcome"]) =>
  purpose?.kind === "meeting-notes" && (state === "working" || state === "landed");

/**
 * Whether Write notes was asked for the call since its last Stop, read from the Note's turns, so
 * a Note opened again knows: a Write notes turn working or done, or one asked in this window that
 * hasn't settled or went by the link. Null until read; nothing is read while `readable` is false.
 */
export function useNotesAsked(meeting: CallStop, readable: boolean): boolean | null {
  const writing = useWriting(
    (state) => meeting.id in state.asked && state.asked[meeting.id] === meeting.stoppedAt,
  );
  const ask = useNoteAsks((state) =>
    Object.values(state.byConversation).find((each) => each.mindId === meeting.mindId),
  );
  const [read, setRead] = useState<{ mindId: string; turns: readonly NoteTurn[] } | null>(null);
  const changed = `${ask?.turnId ?? ""}:${ask?.state ?? ""}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again as each request starts and ends.
  useEffect(() => {
    if (!readable) return;
    let current = true;
    core
      .noteTurnsForMind(meeting.mindId)
      .then((turns) => {
        if (current) setRead({ mindId: meeting.mindId, turns });
      })
      .catch((error: unknown) => {
        useAppStore.getState().reportError(error);
        if (current) setRead({ mindId: meeting.mindId, turns: [] });
      });
    return () => {
      current = false;
    };
  }, [meeting.mindId, readable, changed]);
  if (writing) return true;
  if (ask && asksForNotes(ask.asked.purpose, ask.state) && sinceStop(ask.startedAt, meeting))
    return true;
  if (read?.mindId !== meeting.mindId) return null;
  return read.turns.some(
    (turn) => asksForNotes(turn.purpose, turn.outcome) && sinceStop(turn.at, meeting),
  );
}
