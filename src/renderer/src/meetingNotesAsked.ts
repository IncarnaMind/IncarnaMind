import { useEffect, useState } from "react";
import { create } from "zustand";
import type { Meeting, NoteTurn } from "../../core/api";
import { translate } from "../../shared/i18n";
import { core } from "./core";
import { useNoteAsks } from "./ownAiInNote";
import { useAppStore } from "./store";

/** The words Write notes asks with, in either language: the Note's conversation keeps them. */
const REQUESTS: ReadonlySet<string> = new Set(
  (["en", "zh-CN"] as const).flatMap((language) => [
    translate(language, "meetings.foot.writeNotesRequest"),
    translate(language, "meetings.memo.writeNotesRequest"),
  ]),
);

export type CallStop = Pick<Meeting, "id" | "mindId" | "stoppedAt">;

/**
 * Write notes asked and not settled yet, or handed to the User's own app by its link, which the
 * Note's conversation never holds: by Meeting, the Stop it was asked after.
 */
const useWriting = create<{ asked: Readonly<Record<string, string | null>> }>(() => ({
  asked: {},
}));

export function setWriting(meeting: CallStop, asked: boolean): void {
  useWriting.setState((state) => {
    const { [meeting.id]: _, ...rest } = state.asked;
    return { asked: asked ? { ...rest, [meeting.id]: meeting.stoppedAt } : rest };
  });
}

const sinceStop = (at: string | null, meeting: CallStop) =>
  meeting.stoppedAt === null || (at !== null && Date.parse(at) >= Date.parse(meeting.stoppedAt));

const asksForNotes = (words: string, state: NoteTurn["outcome"]) =>
  REQUESTS.has(words) && (state === "working" || state === "landed");

/**
 * Whether Write notes was asked for the call since its last Stop, read from the Note's turns, so
 * a Note opened again knows: a request of its words working or done, or one asked in this window
 * that hasn't settled or went by the link. Null until read; nothing is read while `readable` is false.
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
  if (ask && asksForNotes(ask.asked.words, ask.state) && sinceStop(ask.startedAt, meeting))
    return true;
  if (read?.mindId !== meeting.mindId) return null;
  return read.turns.some(
    (turn) => asksForNotes(turn.request, turn.outcome) && sinceStop(turn.at, meeting),
  );
}
