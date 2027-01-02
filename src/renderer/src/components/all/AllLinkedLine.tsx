import type { UnboundLinked } from "../../allLinked";
import { useT } from "../../i18n";
import { ObjectMenu, useObjectMenu } from "../ObjectMenu";
import { AllCrumb } from "./AllCrumb";
import { AllFolderNewNote, LinkedFolderState } from "./LinkedFolderState";

/**
 * Shown while All is filtered to a Linked folder filed as no Folder (#3613): "All ›" and its name
 * as the page's title, its state while it is read or paused, its ⋯ (Pause, File as a Folder, Show
 * in Finder, Unlink…) and New note at the right.
 */
export function AllLinkedLine({ linked: { linked, name } }: { linked: UnboundLinked }) {
  const t = useT();
  const object = { kind: "linkedFolder", id: linked.id } as const;
  const objectMenu = useObjectMenu(object);
  return (
    <div
      data-testid="all-linked-line"
      data-linked-folder-id={linked.id}
      data-status={linked.status}
      {...objectMenu.rowProps}
      className="mb-2.5 flex min-h-[30px] items-center gap-2 rounded-sm text-ui text-ink"
    >
      <AllCrumb />
      <h1
        data-testid="all-folder-name"
        title={linked.path}
        className="min-w-0 truncate font-sans text-heading font-semibold"
      >
        {t("all.linked", { folder: name })}
      </h1>
      <LinkedFolderState linked={linked} />
      <ObjectMenu target={object} label={t("linkedFolders.more", { name })} />
      <span className="ml-auto flex shrink-0">
        <AllFolderNewNote scopeFolderId={linked.folderId} />
      </span>
    </div>
  );
}
