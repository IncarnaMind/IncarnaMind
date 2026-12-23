import type { UnreadFile } from "../../../core/api";
import { stillBeingRead } from "../addedDraft";
import { useAllView } from "../allView";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { useUnreadFiles } from "../unreadFiles";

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
