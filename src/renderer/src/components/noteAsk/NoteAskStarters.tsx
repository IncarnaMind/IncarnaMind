import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useEffect } from "react";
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
import { useMeetingFootShown } from "../meetings/MeetingFoot";

/**
 * Two things to ask, over an empty Note just above its box (#3894). They go at the first character
 * typed in the box or the Note, or once the Note has a conversation, and stay gone for that Note.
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
  onAsk: (words: string) => void;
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
  const transcript = useAppStore(
    (state) =>
      scope !== null &&
      scope.documentIds.length === 1 &&
      scope.folderIds.length === 0 &&
      scope.tagIds.length === 0 &&
      state.documents.some(
        (each) => each.id === scope.documentIds[0] && each.meetingMindId === mindId,
      ),
  );
  const count = useScopeDocumentCount(scope);
  const used = !empty || typed;
  useEffect(() => {
    if (used) rememberStartersGone(mindId);
  }, [used, mindId]);
  if (gone || used || conversed || example || isLive(meeting) || count === null) return null;
  const keys = startersFor(
    transcript
      ? { kind: "transcript", writeNotesShown: footShown && meeting?.fill?.state === "own-ai" }
      : { kind: "documents", count },
  );
  if (keys.length === 0) return null;
  return (
    <div className="note-ask-starters" data-testid="note-ask-starters">
      {keys.map((key) => (
        <button
          key={key}
          type="button"
          className="note-ask-starter"
          data-testid="note-ask-starter"
          onClick={() => onAsk(t(key))}
        >
          {t(key)}
        </button>
      ))}
    </div>
  );
}
