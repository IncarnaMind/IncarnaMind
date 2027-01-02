import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import type { SearchScope } from "../../../../core/api";
import { useT } from "../../i18n";
import { isLive, useMeetingOf } from "../../meetings";
import {
  nothingWritten,
  rememberStartersGone,
  startersFor,
  useStartersGone,
} from "../../noteStarters";
import { useNoteColumns, useNoteConversations } from "../../ownAiInNote";
import { useScopeDocumentCount } from "../../scopeDocuments";
import { useAppStore } from "../../store";
import { useIsExample } from "../GettingStarted";
import { CornerDownRightLineIcon } from "../icons";
import { useMeetingFootShown } from "../meetings/MeetingFoot";

/**
 * Two things to ask, over an empty Note just above its box (#3894). They go at the first character
 * typed in the box or the Note, or once the Note has a conversation, and stay gone for that Note.
 * None while a request goes, when `onAsk` is not given.
 */
export function NoteAskStarters({
  mindId,
  editor,
  scope,
  onAsk,
}: {
  mindId: string;
  editor: Editor;
  scope: SearchScope | null;
  onAsk: ((now: boolean, words: string) => Promise<boolean>) | undefined;
}) {
  const t = useT();
  const empty = useEditorState({
    editor,
    selector: ({ editor: current }) => nothingWritten(current.state.doc),
  });
  const typed = useNoteColumns((state) => (state.draftByMind[mindId] ?? "").trim() !== "");
  const conversed = useNoteConversations(
    (state) =>
      !state.loaded || state.list.some((each) => each.notes.some((note) => note.mindId === mindId)),
  );
  const gone = useStartersGone((state) => state.gone[mindId] === true);
  const example = useIsExample(mindId);
  const meeting = useMeetingOf(mindId);
  const footShown = useMeetingFootShown(mindId);
  // A meeting's Note whose box can read its Transcript is about that meeting, whatever else it reads.
  const transcript = useAppStore((state) =>
    state.documents.some(
      (each) =>
        each.meetingMindId === mindId && (scope === null || scope.documentIds.includes(each.id)),
    ),
  );
  const count = useScopeDocumentCount(scope);
  const used = !empty || typed;
  const keys =
    count === null
      ? []
      : startersFor(
          transcript
            ? {
                kind: "transcript",
                writeNotesShown: footShown && meeting?.fill?.state === "own-ai",
              }
            : { kind: "documents", count: meeting ? 0 : count },
        );
  // Gone at the press, before its request is in the list: a second press would send it again.
  const [pressed, setPressed] = useState<string | null>(null);
  const pressing = useRef(false);
  const showing =
    pressed !== mindId &&
    onAsk !== undefined &&
    !gone &&
    !used &&
    !conversed &&
    !example &&
    !isLive(meeting) &&
    keys.length > 0;
  // Only a Note that showed them is remembered: the saved list doesn't grow by every Note opened.
  const shownFor = useRef<string | null>(null);
  useEffect(() => {
    if (showing) shownFor.current = mindId;
  }, [showing, mindId]);
  useEffect(() => {
    if (used && shownFor.current === mindId) rememberStartersGone(mindId);
  }, [used, mindId]);
  if (!showing) return null;
  const press = (words: string) => {
    if (pressing.current) return;
    pressing.current = true;
    setPressed(mindId);
    void onAsk(false, words).then((left) => {
      pressing.current = false;
      if (left) rememberStartersGone(mindId);
      else setPressed(null);
    });
  };
  return (
    <div className="note-ask-starters" data-testid="note-ask-starters">
      {keys.map((key) => (
        <button
          key={key}
          type="button"
          className="note-ask-starter"
          data-testid="note-ask-starter"
          onClick={() => press(t(key))}
        >
          <CornerDownRightLineIcon />
          <span>{t(key)}</span>
        </button>
      ))}
    </div>
  );
}
