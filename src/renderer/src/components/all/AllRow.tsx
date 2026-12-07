import { memo, useRef } from "react";
import { timeAgo } from "../../dates";
import { useLanguage, useT } from "../../i18n";
import { onMiddleClick } from "../../middleClick";
import { openItem } from "../../openItem";
import { InlineName } from "../InlineName";
import { ObjectMenu } from "../ObjectMenu";
import { draggedRowClass } from "../sidebarRows";
import type { ItemShown } from "./AllCard";
import { AllCiteAs } from "./AllCiteAs";
import {
  AllKindMark,
  CheckChip,
  DocumentQuietLabels,
  DocumentState,
  RecordingDot,
} from "./AllParts";
import { renameLabel } from "./itemWords";
import { useAllRow } from "./useAllRow";

/** The list's columns, the header's and every row's alike. */
export const LIST_COLUMNS =
  "grid grid-cols-[26px_minmax(0,1fr)_minmax(0,160px)_minmax(0,136px)_96px_28px] items-center gap-2.5 @max-[640px]/all:grid-cols-[26px_minmax(0,1fr)_minmax(0,136px)_96px_28px]";

/** One item of the list: its kind and name, its Folder, its Check state, when it was opened, and ⋯. */
export const AllRow = memo(function AllRow({
  item,
  check,
  at,
  now,
  folder,
}: ItemShown & { folder: string }) {
  const t = useT();
  const language = useLanguage();
  const element = useRef<HTMLDivElement>(null);
  const row = useAllRow(item, () => element.current);
  const name = item.name || t("mind.untitled");
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a row of a list that selects as the sidebar does, not a table row. */}
      {/* biome-ignore lint/a11y/useFocusableInteractive: its name's button takes the focus. */}
      <div
        ref={element}
        role="row"
        data-testid="all-row"
        data-item={item.key}
        data-kind={item.kind}
        data-status={item.status ?? undefined}
        data-dragging={row.dragged || undefined}
        data-example={row.example || undefined}
        {...row.select.rowProps}
        {...(row.rename.renaming ? {} : row.peek)}
        {...(row.rename.renaming ? {} : row.objectMenu.rowProps)}
        {...(row.rename.renaming ? {} : row.dragSource)}
        className={`group relative h-10 border-b border-rule px-1.5 text-ui ${LIST_COLUMNS} ${
          row.select.selected
            ? "bg-accent-wash"
            : row.dragged
              ? ""
              : "hover:bg-row-hover has-[:focus-visible]:bg-row-hover"
        } ${row.dragged ? draggedRowClass : ""}`}
      >
        <AllKindMark kind={item.kind} size="row" />
        {row.rename.renaming ? (
          <InlineName
            value={item.name}
            label={renameLabel(item, name, t)}
            testId="all-rename"
            {...row.rename.field(row.commitName)}
          />
        ) : (
          <span className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              ref={row.rename.nameProps.ref}
              data-row-main
              data-all-open
              data-testid="all-open"
              title={name}
              onClick={row.select.onClick}
              {...onMiddleClick(() => openItem(item.ref))}
              onKeyDown={row.rename.nameProps.onKeyDown}
              className="min-w-0 truncate rounded-sm text-left text-ink after:absolute after:inset-0 after:content-['']"
            >
              {name}
            </button>
            <DocumentQuietLabels item={item} />
          </span>
        )}
        {/* Cut from its start, so a subfolder at the end, which tells two files apart, stays (#1507). */}
        <span
          data-testid="all-folder"
          dir="rtl"
          title={folder || undefined}
          className="min-w-0 truncate text-left text-small text-ink-meta @max-[640px]/all:hidden"
        >
          {folder ? <bdi dir="ltr">{folder}</bdi> : null}
        </span>
        <span data-testid="all-check-cell" className="flex min-w-0 items-center gap-1.5">
          <CheckChip check={check} />
          <DocumentState item={item} />
          <RecordingDot item={item} />
        </span>
        <span
          data-testid="all-opened"
          className="text-right text-small whitespace-nowrap text-ink-meta"
        >
          {timeAgo(new Date(at), now, language, t)}
        </span>
        <span className="relative flex justify-center opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 has-[[aria-expanded=true]]:opacity-100">
          {!row.rename.renaming && (
            <ObjectMenu
              target={row.object}
              label={t("all.more", { name })}
              tabIndex={-1}
              here={row.here}
            />
          )}
        </span>
      </div>
      {row.citing && item.ref.kind === "document" && (
        <AllCiteAs documentId={item.ref.id} anchor={element.current} onClose={row.closeCiting} />
      )}
    </>
  );
});
