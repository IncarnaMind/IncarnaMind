import { isMacOS } from "@tiptap/core";
import type { LinkedFolder } from "../../../../core/api";
import { showFileLabelKey } from "../../fileInfo";
import { useLanguage, useT } from "../../i18n";
import { formatCount } from "../../linkedFolders";
import { useAppStore } from "../../store";
import { ProblemLine } from "../ProblemLine";

/**
 * A Linked folder IncarnaMind isn't allowed to read, on its page: why, with the one way to let it.
 * Only macOS's own privacy rule has a place in Settings; a folder's own permissions are changed
 * where the folder is.
 */
export function LinkedFolderNoAccess({ linked, name }: { linked: LinkedFolder; name: string }) {
  const t = useT();
  const store = useAppStore.getState;
  const inSettings = linked.noAccess === "system" && isMacOS();
  return (
    <ProblemLine
      role="status"
      testId="linked-folder-no-access"
      className="mb-3"
      action={
        inSettings
          ? {
              label: t("meetings.line.openSettings.mac"),
              testId: "linked-folder-no-access-settings",
              onClick: () => void store().openFolderAccessSettings(),
            }
          : {
              label: t(showFileLabelKey(navigator.platform)),
              testId: "linked-folder-no-access-show",
              onClick: () => void store().showLinkedFolder(linked.id),
            }
      }
    >
      {t("linkedFolders.noAccess.notice", { folder: name })}
    </ProblemLine>
  );
}

/** Folders inside a Linked folder IncarnaMind isn't allowed to read: one quiet line, the first named. */
export function UnreadableFoldersLine({ linked }: { linked: LinkedFolder }) {
  const t = useT();
  const language = useLanguage();
  const folders = linked.unreadableFolders;
  if (!folders) return null;
  return (
    <p
      role="status"
      data-testid="linked-folder-unreadable-folders"
      className="mb-3 text-ui text-ink-meta"
    >
      {t(
        folders.count === 1
          ? "linkedFolders.unreadableFolders.one"
          : "linkedFolders.unreadableFolders.other",
        {
          folder: folders.first,
          count: formatCount(folders.count, language),
        },
      )}
    </p>
  );
}
