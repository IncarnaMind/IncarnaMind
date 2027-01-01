import type { Editor } from "@tiptap/core";
import { useMemo } from "react";
import type { MindComment } from "../../../core/api";
import { authorName, myName, placeOf, useCommentsUi } from "../comments";
import { EarlierCommentsLine } from "../components/EarlierCommentsLine";
import type { useEarlierComments } from "../earlierComments";
import { useT } from "../i18n";
import { Popover } from "./Popover";
import { commentListRowLabels } from "./siblingLabels";

/** Open and resolved comments, in the page's order, each a click that goes to its words. */
export function CommentsList({
  editor,
  mindId,
  comments,
  earlier,
  anchor,
  onClose,
}: {
  editor: Editor;
  mindId: string;
  comments: readonly MindComment[];
  earlier: ReturnType<typeof useEarlierComments>["earlier"];
  anchor: HTMLElement;
  onClose(): void;
}) {
  const t = useT();
  const me = myName();
  const ask = useCommentsUi((state) => state.ask);
  const inOrder = useMemo(() => {
    const placed = comments.map((comment) => ({ comment, place: placeOf(editor, comment.id) }));
    return placed.sort((a, b) => {
      if (a.place && b.place) return a.place.from - b.place.from;
      if (a.place) return -1;
      if (b.place) return 1;
      return a.comment.createdAt.localeCompare(b.comment.createdAt);
    });
  }, [comments, editor]);
  const rowLabels = useMemo(
    () =>
      commentListRowLabels(
        inOrder.map(({ comment, place }) => ({
          id: comment.id,
          author: authorName(comment.author, me, t("comments.someone")),
          text: comment.text,
          resolved: Boolean(comment.resolvedAt),
          quote: place ? editor.state.doc.textBetween(place.from, place.to, " ") : null,
        })),
        t,
      ),
    [inOrder, editor, me, t],
  );
  return (
    <Popover
      anchor={anchor}
      placement="bottom-end"
      aria-label={t("comments.list")}
      onDismiss={onClose}
      className="comments-list-popover"
    >
      <div className="comments-list" data-testid="comments-list">
        <div className="comments-list-head">{t("comments.list")}</div>
        {inOrder.map(({ comment, place }) => (
          <button
            key={comment.id}
            type="button"
            className="comments-list-row"
            data-testid={`comments-row-${comment.id}`}
            aria-label={rowLabels.get(comment.id)}
            onClick={() => {
              if (place) editor.chain().focus().setTextSelection(place).scrollIntoView().run();
              ask(mindId, comment.id);
              onClose();
            }}
          >
            <span className="comments-list-top">
              <span className="comment-author">
                {authorName(comment.author, me, t("comments.someone"))}
              </span>
              {comment.resolvedAt && (
                <span className="comment-resolved">{t("comments.resolved")}</span>
              )}
            </span>
            <span className="comments-list-text">
              {place ? comment.text : `${comment.text} · ${t("comments.textRemoved")}`}
            </span>
          </button>
        ))}
        <EarlierCommentsLine {...earlier} className="p-2" />
      </div>
    </Popover>
  );
}
