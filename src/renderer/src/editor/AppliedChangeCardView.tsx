/**
 * Side or narrow-mode card for an already-applied AI change with Undo (#3655).
 * Stays marked across typing elsewhere and across reloads until undone or kept.
 */
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { type MouseEvent as ReactMouseEvent, useMemo, useState } from "react";
import type * as Y from "yjs";
import type { AppliedChangeRecord } from "../../../shared/appliedChangeRecord";
import { formatDateTime } from "../../../shared/dates";
import { dismissAppliedChange, hasLiveUndoForRecord, undoAppliedChange } from "../appliedEdits";
import { CheckLineIcon } from "../components/icons";
import { useLanguage, useT } from "../i18n";
import { useMinuteClock } from "../minuteClock";
import { repeatedClick } from "../repeatedClick";
import { AppliedNoUndoLine } from "./AppliedNoUndoLine";
import { undoStateOnce } from "./appliedUndoState";
import { describeAppliedChange } from "./changeCards";

export function AppliedChangeCardView({
  editor,
  mindId,
  doc,
  record,
  onSelect,
}: {
  editor: Editor;
  mindId: string;
  doc: Y.Doc;
  record: AppliedChangeRecord;
  onSelect?(): void;
}) {
  const t = useT();
  const language = useLanguage();
  const now = useMinuteClock();
  const [undoing, setUndoing] = useState(false);
  const author = record.agent ?? t("proposal.byAssistant");
  const when = formatDateTime(record.appliedAt, language, { now }) || null;
  const summary = describeAppliedChange(record, t);
  const undoStateOf = useMemo(() => undoStateOnce(), []);
  const undoState = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      undoStateOf(doc, current.state.doc, record, hasLiveUndoForRecord(current, record.id)),
  });
  const canUndo = undoState === "undoable";

  const onUndo = async (event: ReactMouseEvent) => {
    event.stopPropagation();
    if (repeatedClick(event.nativeEvent) || undoing) return;
    setUndoing(true);
    try {
      await undoAppliedChange(editor, mindId, doc);
      if (!editor.isDestroyed) editor.commands.focus();
    } finally {
      setUndoing(false);
    }
  };

  const onDismiss = (event: ReactMouseEvent) => {
    event.stopPropagation();
    if (repeatedClick(event.nativeEvent)) return;
    dismissAppliedChange(doc);
    if (!editor.isDestroyed) editor.commands.focus();
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: card for an already-applied change with Undo.
    <div
      role="group"
      aria-label={t("proposal.applied.label")}
      data-testid="applied-change-card"
      data-applied-change-id={record.id}
      className="change-card change-card--applied"
      onClick={(event) => {
        if ((event.target as Element).closest("button")) return;
        onSelect?.();
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect?.();
        }
      }}
    >
      <div className="change-card-head">
        <span data-testid="applied-card-author" className="change-card-author" title={author}>
          {author}
        </span>
        {when && (
          <time
            data-testid="applied-card-when"
            dateTime={record.appliedAt}
            className="change-card-when"
          >
            {when}
          </time>
        )}
        <span data-testid="applied-card-badge" className="change-card-applied-badge">
          {t("proposal.applied.badge")}
        </span>
      </div>
      <p data-testid="applied-card-summary" className="change-card-summary" title={summary}>
        {summary}
      </p>
      {!canUndo && <AppliedNoUndoLine mindId={mindId} record={record} />}
      <div className="change-card-actions">
        <span className="change-bar-actions">
          {canUndo && (
            <button
              type="button"
              data-testid="applied-card-undo"
              disabled={undoing}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => void onUndo(event)}
              className="change-bar-btn change-bar-btn--quiet"
            >
              {t("edit.applied.undo")}
            </button>
          )}
          <button
            type="button"
            data-testid="applied-card-dismiss"
            aria-label={t("proposal.applied.keep")}
            title={t("proposal.applied.keep")}
            onMouseDown={(event) => event.preventDefault()}
            onClick={onDismiss}
            className="change-bar-btn change-bar-btn--quiet"
          >
            <CheckLineIcon className="change-bar-icon" />
            <span>{t("proposal.applied.keep")}</span>
          </button>
        </span>
      </div>
    </div>
  );
}
