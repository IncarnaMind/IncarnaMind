import type { Editor } from "@tiptap/core";
import { useEffect, useState } from "react";
import type * as Y from "yjs";
import { MIND_COMMENTS_FIELD, type MindComment } from "../../../core/api";
import { commentsOf } from "../comments";
import { COMMENTS_REDRAWN } from "./commentSchema";

/** The comments of the Mind, read again whenever the map or the text changes. */
export function useLiveComments(editor: Editor, doc: Y.Doc): MindComment[] {
  const [comments, setComments] = useState(() => commentsOf(doc));
  useEffect(() => {
    const map = doc.getMap(MIND_COMMENTS_FIELD);
    const read = () =>
      setComments((prev) => {
        const next = commentsOf(doc);
        return prev.length === 0 && next.length === 0 ? prev : next;
      });
    const changed = () => {
      read();
      if (!editor.isDestroyed) {
        editor.view.dispatch(editor.state.tr.setMeta(COMMENTS_REDRAWN, true));
      }
    };
    read();
    map.observe(changed);
    editor.on("update", read);
    return () => {
      map.unobserve(changed);
      if (!editor.isDestroyed) editor.off("update", read);
    };
  }, [editor, doc]);
  return comments;
}
