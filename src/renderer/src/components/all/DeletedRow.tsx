import type { DeletedItem } from "../../../../core/api";
import { useT } from "../../i18n";
import { deletedName } from "../../recentlyDeleted";
import { useSelectable, useSelection } from "../../selection";
import {
  ConversationLineIcon,
  DocumentLineIcon,
  FolderLineIcon,
  MindLineIcon,
  TagLineIcon,
} from "../icons";
import { ObjectMenu, useObjectMenu } from "../ObjectMenu";
import { rowActionButtonClass } from "../sidebarRows";
import { buttonStyle } from "../ui";

const iconClass = "size-4 shrink-0 text-ink-meta";
export const boxClass = "size-4 shrink-0 cursor-pointer accent-accent";

function KindIcon({ item }: { item: DeletedItem }) {
  if (item.kind === "document") {
    return <DocumentLineIcon kind={item.documentKind ?? "text"} className={iconClass} />;
  }
  if (item.kind === "canvas") return <DocumentLineIcon kind="html" className={iconClass} />;
  const Icon = {
    mind: MindLineIcon,
    conversation: ConversationLineIcon,
    folder: FolderLineIcon,
    tag: TagLineIcon,
  }[item.kind];
  return <Icon className={iconClass} />;
}

/** A deleted item: its name, where it was, when it was deleted and the days left, Restore and Delete Permanently. */
export function DeletedRow({
  item,
  wasIn,
  when,
  left,
  selecting,
  onRestore,
  onDelete,
}: {
  item: DeletedItem;
  wasIn: string;
  when: string;
  left: number;
  selecting: boolean;
  onRestore(items: readonly DeletedItem[]): void;
  onDelete(items: readonly DeletedItem[]): void;
}) {
  const t = useT();
  const name = deletedName(item);
  const target = { kind: "deleted", id: item.id } as const;
  const objectMenu = useObjectMenu(target);
  // A click on the row selects just it; there is nothing to open.
  const select = useSelectable(target, "deleted", () => undefined);
  const selected = select.selected;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the checkbox is the keyboard's way to select the row.
    // biome-ignore lint/a11y/useSemanticElements: the row is laid out as columns, not as a table row.
    // biome-ignore lint/a11y/useFocusableInteractive: the row's buttons and checkbox take the focus.
    <div
      role="row"
      {...select.rowProps}
      data-testid="deleted-item"
      data-kind={item.kind}
      data-deleted-id={item.id}
      data-selected={selected ? "" : undefined}
      {...objectMenu.rowProps}
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest("button, input, [role=menu]"))
          return;
        select.onClick(event);
      }}
      className={`group/row relative border-b border-rule ${
        selected ? "bg-accent-wash" : "hover:bg-row-hover"
      }`}
    >
      {/* biome-ignore lint/a11y/useSemanticElements: a cell of a flex grid row, not a table cell. */}
      {/* biome-ignore lint/a11y/useFocusableInteractive: the row's checkbox and buttons take the focus. */}
      <div
        role="gridcell"
        className="flex min-h-[39px] flex-wrap items-center gap-x-3 gap-y-1 py-1 pr-1.5 pl-8"
      >
        <input
          type="checkbox"
          data-testid="deleted-select"
          aria-label={t("deleted.select", { name })}
          checked={selected}
          onChange={(event) => {
            const { toggle, extendTo } = useSelection.getState();
            if ((event.nativeEvent as MouseEvent).shiftKey) extendTo("deleted", target);
            else toggle("deleted", target);
          }}
          className={`${boxClass} absolute top-3 left-1.5 ${
            selected || selecting
              ? ""
              : "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100"
          }`}
        />
        <span className="flex min-w-0 flex-[1_1_216px] items-center gap-2">
          <KindIcon item={item} />
          <span
            data-testid="deleted-name"
            title={name}
            className="min-w-0 truncate text-ui text-ink"
          >
            {name}
          </span>
          <span className="sr-only">{t(`deleted.kind.${item.kind}`)}</span>
        </span>
        <span
          data-testid="deleted-was-in"
          className="w-[150px] shrink-0 truncate text-ui text-ink-secondary @max-[624px]/all:hidden"
        >
          {wasIn}
        </span>
        <span className="flex w-[196px] shrink-0 items-baseline gap-1 text-ui whitespace-nowrap text-ink-secondary @max-[512px]/all:hidden">
          <span data-testid="deleted-when" className="truncate">
            {when}
          </span>
          <span aria-hidden="true">·</span>
          <span data-testid="deleted-left" className="tabular-nums">
            {t(left === 1 ? "deleted.days.one" : "deleted.days", { count: left })}
          </span>
        </span>
        <span className="ml-auto flex shrink-0 items-center justify-end gap-1">
          {!selected && (
            <span className="flex flex-row-reverse items-center gap-1">
              <button
                type="button"
                data-testid="deleted-restore"
                className={buttonStyle("ghost", "sm")}
                onClick={() => onRestore([item])}
              >
                {t("deleted.restore")}
              </button>
              <button
                type="button"
                data-testid="deleted-delete"
                className={`${buttonStyle("ghost", "sm")} opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100`}
                onClick={() => onDelete([item])}
              >
                {t("deleted.deletePermanently")}
              </button>
            </span>
          )}
          <ObjectMenu
            target={target}
            label={t("deleted.more", { name })}
            className={`${rowActionButtonClass} opacity-0 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 aria-expanded:opacity-100`}
          />
        </span>
      </div>
    </div>
  );
}
