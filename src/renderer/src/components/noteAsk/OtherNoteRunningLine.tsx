import type { Editor } from "@tiptap/react";
import type { NoteUnseenTurn } from "../../../../core/api";
import { mindName } from "../../../../shared/naming";
import { useT } from "../../i18n";
import { type NoteAsk, selectConversation } from "../../ownAiInNote";
import { useAppStore } from "../../store";
import { MindLineIcon } from "../icons";
import { OtherNoteActivityLine } from "./NoteAskPill";
import { doingOf } from "./ownAskWords";

/**
 * Apart strip at the top of a folded Note's foot naming the selected conversation still running
 * in another Note, with its own way to open that Note, while the foot below controls this Note's
 * own run (#4260).
 */
export function OtherNoteRunningLine({ ask }: { ask: NoteAsk }) {
  const t = useT();
  const minds = useAppStore((state) => state.minds);
  const live = minds.find((each) => each.id === ask.mindId);
  const noteTitle = (live && mindName(live)) || t("mind.untitled");
  const openTarget = () => {
    if (ask.conversationId) selectConversation(ask.pairingId, ask.conversationId, ask.mindId);
    useAppStore.getState().openMind(ask.mindId);
  };
  return (
    <div
      data-testid="note-ask-other-note-running"
      data-mind-id={ask.mindId}
      className="note-ask-other-note"
    >
      <span aria-hidden="true" className="note-ask-dots">
        <span />
        <span />
        <span />
      </span>
      <button
        type="button"
        data-testid="note-ask-other-note-running-name"
        title={t("noteAsk.open", { title: noteTitle })}
        onMouseDown={(event) => event.preventDefault()}
        onClick={openTarget}
        className="note-ask-other-note-name"
      >
        <MindLineIcon className="note-ask-chip-icon" aria-hidden="true" />
        <span className="truncate">{noteTitle}</span>
      </button>
      <span aria-hidden="true" className="note-ask-other-note-sep">
        ·
      </span>
      <span
        data-testid="note-ask-other-note-running-status"
        className="note-ask-other-note-detail note-ask-pill-text"
      >
        {doingOf(ask, t)}
      </span>
      <button
        type="button"
        data-testid="note-ask-other-note-running-open"
        onMouseDown={(event) => event.preventDefault()}
        onClick={openTarget}
        className="note-ask-pill-action note-ask-pill-open-note"
      >
        {t("noteAsk.open", { title: noteTitle })}
      </button>
    </div>
  );
}

export function NoteAskOtherNotes({
  otherRunningAsk,
  otherNotices,
  shownOpen,
  mindId,
  editor,
}: {
  otherRunningAsk: NoteAsk | null;
  otherNotices: readonly NoteUnseenTurn[];
  shownOpen: boolean;
  mindId: string;
  editor: Editor;
}) {
  const showNotices = !shownOpen && otherNotices.length > 0;
  if (otherRunningAsk === null && !showNotices) return null;
  return (
    <>
      {otherRunningAsk !== null && <OtherNoteRunningLine ask={otherRunningAsk} />}
      {showNotices &&
        otherNotices.map((notice) => (
          <OtherNoteActivityLine
            key={notice.turnId}
            notice={notice}
            mindId={mindId}
            editor={editor}
          />
        ))}
    </>
  );
}

export function NoteAskQueuedStub({
  count,
  preview,
  onClick,
}: {
  count: number;
  preview: string;
  onClick: () => void;
}) {
  const t = useT();
  return (
    <button
      type="button"
      data-testid="note-ask-queued-stub"
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className="note-ask-queued-stub"
    >
      <span className="note-ask-queued-count">{t("noteAsk.queuedStub", { count })}</span>
      {preview !== "" && (
        <>
          <span aria-hidden="true" className="note-ask-queued-sep">
            ·
          </span>
          <span className="note-ask-queued-preview">{preview}</span>
        </>
      )}
    </button>
  );
}
