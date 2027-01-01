import { useEffect, useRef } from "react";
import type { UnreadFile } from "../../../core/api";
import { stillBeingRead } from "../addedDraft";
import { useAllView } from "../allView";
import { core } from "../core";
import { logCaught } from "../errorLog";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { type Undoable, useUndo } from "../undo";
import { useUnreadFiles } from "../unreadFiles";

const watchedAdds = new WeakSet<Undoable>();

/**
 * Re-shows an add's undo line once every file of it is read and some couldn't be read, when the
 * line already went by itself before a slow scan finished (#5038).
 */
export function useAddedUnreadWatch(): void {
  const done = useUndo((state) => state.done);
  const documents = useAppStore((state) => state.documents);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    for (const change of done) {
      const ids = change.addedDocuments;
      if (!ids || ids.size === 0 || watchedAdds.has(change)) continue;
      if (!documents.some((doc) => ids.has(doc.id)) || stillBeingRead(documents, ids)) continue;
      watchedAdds.add(change);
      if (useUndo.getState().line?.change === change) continue;
      core
        .listUnreadFiles({ folderIds: [], tagIds: [], documentIds: [...ids] })
        .then((found) => {
          if (mounted.current && found.length > 0) useUndo.getState().show(change);
        })
        .catch(logCaught);
    }
  }, [done, documents]);
}

/** The files of an add that couldn't be read (#5038): none until every file of it is read. */
export function useAddedUnread(ids: ReadonlySet<string> | undefined): readonly UnreadFile[] {
  const read = useAppStore(({ documents }) => ids !== undefined && !stillBeingRead(documents, ids));
  return useUnreadFiles(
    ids && read ? { folderIds: [], tagIds: [], documentIds: [...ids] } : "none",
  );
}

/** "· 2 couldn't be read", in the line of the add: shows those files in All, each with what to do. */
export function AddedUnread({ files }: { files: readonly UnreadFile[] }) {
  const t = useT();
  const show = () => {
    useAppStore.getState().openLibrary("all");
    useAllView.setState({
      batchIds: new Set(files.flatMap((file) => file.documentId ?? [])),
    });
  };
  return (
    <>
      <span aria-hidden="true">{"\u00A0· "}</span>
      <button
        type="button"
        data-testid="show-added-unread"
        className="whitespace-nowrap rounded-sm text-accent underline-offset-2 hover:underline"
        onClick={show}
      >
        {t("undo.addedUnread", { count: files.length })}
      </button>
    </>
  );
}
