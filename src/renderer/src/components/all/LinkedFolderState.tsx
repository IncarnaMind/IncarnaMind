import type { LinkedFolder } from "../../../../core/api";
import { folderScope } from "../../../../shared/searchScope";
import { openNewNoteForScope } from "../../askScopeReach";
import { useLanguage, useT } from "../../i18n";
import {
  type LinkedFolderEmptyState,
  linkedFolderEmptyState,
  linkedFolderRowState,
  rowStateLabel,
} from "../../linkedFolders";
import { useAppStore } from "../../store";
import { MindLineIcon } from "../icons";
import { buttonStyle } from "../ui";

const useHasContents = (linked: LinkedFolder | undefined) =>
  useAppStore((state) =>
    linked ? state.documents.some((each) => each.linkedFolderId === linked.id) : false,
  );

/** A Linked folder's state on All's line for it: while it is read, paused, or out of reach. */
export function LinkedFolderState({ linked }: { linked: LinkedFolder }) {
  const t = useT();
  const language = useLanguage();
  const hasContents = useHasContents(linked);
  const state = linkedFolderRowState(linked, hasContents);
  const status = rowStateLabel(state, t, language);
  if (!status) return null;
  return (
    <span
      data-testid="folder-status"
      data-state={state.kind}
      title={status.full}
      className="min-w-0 shrink truncate text-small text-ink-meta"
    >
      {status.short}
    </span>
  );
}

/** State explaining why a Linked folder in All's filter currently shows no items. */
export function useLinkedFolderEmptyState(
  linked: LinkedFolder | undefined,
): LinkedFolderEmptyState | null {
  const hasContents = useHasContents(linked);
  return linkedFolderEmptyState(linked, hasContents);
}

/** Where All's items would be when a Linked folder has nothing shown yet (empty, reading, or paused). */
export function LinkedFolderEmptyNotice({
  state,
  name,
}: {
  state: LinkedFolderEmptyState;
  name: string;
}) {
  const t = useT();
  const language = useLanguage();
  if (state.kind === "empty") {
    return (
      <p
        role="status"
        data-testid="linked-folder-nothing-to-read"
        className="py-16 text-center text-ui text-ink-meta"
      >
        {t("linkedFolders.nothingToRead.notice", { folder: name })}
      </p>
    );
  }
  const status = rowStateLabel(state, t, language);
  if (!status) return null;
  return (
    <p
      role="status"
      data-testid={state.kind === "paused" ? "linked-folder-paused" : "linked-folder-reading"}
      data-state={state.kind}
      className="py-16 text-center text-ui text-ink-meta"
    >
      {status.full}
    </p>
  );
}

/** Labelled action on a Folder's or Linked folder's header line in All to start a scoped Note (#822). */
export function AllFolderNewNote({ scopeFolderId }: { scopeFolderId: string }) {
  const t = useT();
  return (
    <button
      type="button"
      data-testid="all-folder-new-note"
      onClick={() => void openNewNoteForScope(folderScope(scopeFolderId))}
      className={buttonStyle("secondary", "sm")}
    >
      <MindLineIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span>{t("menu.newMind")}</span>
    </button>
  );
}
