import { memo, useLayoutEffect, useRef, useState } from "react";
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
import {
  fitPathSegments,
  LIST_COLUMNS,
  listColumnsClass,
  renameLabel,
  SEGMENT_SEP,
} from "./itemWords";
import { useAllRow } from "./useAllRow";

export { LIST_COLUMNS, listColumnsClass, SEGMENT_SEP };

let measureContext: CanvasRenderingContext2D | null = null;
function measureSmallText(text: string, font: string): number {
  if (!measureContext && typeof document !== "undefined") {
    measureContext = document.createElement("canvas").getContext("2d");
  }
  if (!measureContext) return text.length * 7;
  measureContext.font = font;
  return measureContext.measureText(text).width;
}

function FolderPathCell({ joined, full }: { joined: string; full: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(0);
  const [font, setFont] = useState("400 12px -apple-system, BlinkMacSystemFont, sans-serif");
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof getComputedStyle === "function") {
      const style = getComputedStyle(el);
      setFont(`${style.fontWeight} ${style.fontSize} ${style.fontFamily}`);
    }
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const segments = joined ? joined.split(SEGMENT_SEP) : [];
  const shown = fitPathSegments(segments, width, (text) => measureSmallText(text, font));
  return (
    /* Whole leading segments drop first; a single long segment cuts from its start (`dir="rtl"`) with `<bdi>` isolation (#1507, #4226). */
    // biome-ignore lint/a11y/useSemanticElements: a cell of a grid row laid out with CSS grid, not a table cell.
    // biome-ignore lint/a11y/useFocusableInteractive: the row's name button takes the focus.
    <span
      ref={ref}
      role="gridcell"
      data-testid="all-folder"
      dir="rtl"
      title={full || undefined}
      className="min-w-0 truncate text-left text-small text-ink-meta @max-[640px]/all:hidden"
    >
      {shown ? <bdi dir="ltr">{shown}</bdi> : null}
    </span>
  );
}

/** One item of the list: its kind and name, its Folder, its Check state, when it was opened, and ⋯. */
export const AllRow = memo(function AllRow({
  item,
  check,
  at,
  wasOpened,
  now,
  folderJoined,
  folderFull,
  showFolder = true,
  columnsClass = LIST_COLUMNS,
}: ItemShown & {
  wasOpened: boolean;
  folderJoined: string;
  folderFull: string;
  showFolder?: boolean;
  columnsClass?: string;
}) {
  const t = useT();
  const language = useLanguage();
  const element = useRef<HTMLDivElement>(null);
  const row = useAllRow(item, () => element.current);
  const name = item.name || t("mind.untitled");
  const relTime = timeAgo(new Date(at), now, language, t);
  const when = wasOpened
    ? relTime
    : t(item.changedAt > item.addedAt ? "all.changedAt" : "all.addedAt", { when: relTime });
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
        className={`group relative h-10 border-b border-rule px-1.5 text-ui ${columnsClass} ${
          row.select.selected
            ? "bg-accent-wash"
            : row.dragged
              ? ""
              : "hover:bg-row-hover has-[:focus-visible]:bg-row-hover"
        } ${row.dragged ? draggedRowClass : ""}`}
      >
        <AllKindMark kind={item.kind} size="row" />
        {row.rename.renaming ? (
          // biome-ignore lint/a11y/useSemanticElements: a cell of a grid row laid out with CSS grid, not a table cell.
          // biome-ignore lint/a11y/useFocusableInteractive: the rename field inside takes the focus.
          <span role="gridcell" className="flex min-w-0 items-center">
            <InlineName
              value={item.name}
              label={renameLabel(item, name, t)}
              testId="all-rename"
              {...row.rename.field(row.commitName)}
            />
          </span>
        ) : (
          // biome-ignore lint/a11y/useSemanticElements: a cell of a grid row laid out with CSS grid, not a table cell.
          // biome-ignore lint/a11y/useFocusableInteractive: its name button takes the focus.
          <span role="gridcell" className="flex min-w-0 items-center gap-2">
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
        {showFolder && <FolderPathCell joined={folderJoined} full={folderFull} />}
        {/* biome-ignore lint/a11y/useSemanticElements: a cell of a grid row laid out with CSS grid, not a table cell. */}
        {/* biome-ignore lint/a11y/useFocusableInteractive: the row's name button takes the focus. */}
        <span
          role="gridcell"
          data-testid="all-check-cell"
          className="flex min-w-0 items-center gap-1.5"
        >
          <CheckChip check={check} />
          <DocumentState item={item} />
          <RecordingDot item={item} />
        </span>
        {/* biome-ignore lint/a11y/useSemanticElements: a cell of a grid row laid out with CSS grid, not a table cell. */}
        {/* biome-ignore lint/a11y/useFocusableInteractive: the row's name button takes the focus. */}
        <span
          role="gridcell"
          data-testid="all-opened"
          className="text-right text-small whitespace-nowrap text-ink-meta"
        >
          {when}
        </span>
        {/* biome-ignore lint/a11y/useSemanticElements: a cell of a grid row laid out with CSS grid, not a table cell. */}
        {/* biome-ignore lint/a11y/useFocusableInteractive: its menu button takes the focus when opened. */}
        <span
          role="gridcell"
          className="relative flex justify-center opacity-0 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 has-[[aria-expanded=true]]:opacity-100"
        >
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
