import type { Editor } from "@tiptap/core";
import { useMemo } from "react";
import type * as Y from "yjs";
import { create } from "zustand";
import type { MindComment } from "../../core/api";
import { isEarlierCheckComment } from "../../shared/checkComments";
import { commentsOf } from "./comments";
import { COMMENTS_REDRAWN } from "./editor/commentSchema";

/**
 * The open Notes, by their document's guid, whose comments from an earlier check are shown. An
 * export wrote them about the words as they were, so they stay out of the way until asked for.
 */
const useEarlierShown = create<Readonly<Record<string, boolean>>>(() => ({}));

const drawn = (comments: readonly MindComment[], all: boolean) =>
  all ? [...comments] : comments.filter((each) => !isEarlierCheckComment(each));

/** The ids of the comments a Note's text marks now. */
export const drawnCommentIds = (doc: Y.Doc | null): ReadonlySet<string> =>
  new Set(
    drawn(commentsOf(doc), doc !== null && useEarlierShown.getState()[doc.guid] === true).map(
      (each) => each.id,
    ),
  );

/** The comments shown beside a Note's text, and those an earlier check left in its file. */
export function useEarlierComments(editor: Editor, doc: Y.Doc, comments: MindComment[]) {
  const open = useEarlierShown((state) => state[doc.guid] === true);
  const shown = useMemo(() => drawn(comments, open), [comments, open]);
  const count = useMemo(() => comments.filter(isEarlierCheckComment).length, [comments]);
  const toggle = () => {
    useEarlierShown.setState({ [doc.guid]: !open });
    if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(COMMENTS_REDRAWN, true));
  };
  return { shown, earlier: { count, open, toggle } };
}
