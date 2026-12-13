import type { LinkedFolder } from "../../../../core/api";
import { useLanguage, useT } from "../../i18n";
import { linkedFolderRowState, rowStateLabel } from "../../linkedFolders";
import { useAppStore } from "../../store";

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

/** Whether All, filtered to this Linked folder, shows it with nothing read in it yet (#763). */
export function useNothingToRead(linked: LinkedFolder | undefined): boolean {
  const hasContents = useHasContents(linked);
  return linked !== undefined && linkedFolderRowState(linked, hasContents).kind === "empty";
}

/** Where All's items would be: why a Linked folder shows nothing, as its line says it is empty. */
export function NothingToRead({ name }: { name: string }) {
  const t = useT();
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
