import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AllItem, openedOrChanged } from "../../allItems";
import { useAllView } from "../../allView";
import { useMindNoteStates } from "../../home";
import { useT } from "../../i18n";
import { useSelectionOrder } from "../../selection";
import { useAppStore } from "../../store";
import { useWindowed } from "../../useWindowed";
import { AllCard } from "./AllCard";
import { documentHasStatus } from "./AllParts";
import { AllRow, listColumnsClass, SEGMENT_SEP } from "./AllRow";
import { checkWords, placeSegments } from "./itemWords";
import { useAllCheckStates } from "./useAllCheckStates";
import { useAllKeys } from "./useAllKeys";
import { useMindPreviews } from "./useMindPreviews";

const CARD_HEIGHT = 224;
const GRID_GAP = 18;
const GRID = { minWidth: 248, gap: GRID_GAP } as const;
const ROW_HEIGHT = 40;
const LIST_HEAD = 32;
const SETTLE_MS = 150;

type DrawnMind = { id: string; folderId: string | null };

/** Drawn Notes settled after scrolling stops, so scrolling past hundreds of Notes decodes none. */
function useSettledMinds(drawn: readonly AllItem[]): readonly DrawnMind[] {
  const current = useMemo(
    () =>
      drawn.flatMap((each) =>
        each.ref.kind === "mind" && each.madeBy === null
          ? [{ id: each.ref.id, folderId: each.folderId }]
          : [],
      ),
    [drawn],
  );
  const signature = current.map((each) => `${each.id}:${each.folderId ?? ""}`).join("|");
  const [settled, setSettled] = useState<readonly DrawnMind[]>(current);
  const latest = useRef(current);
  latest.current = current;
  const initialized = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: signature tracks the drawn Note ids and Folders.
  useEffect(() => {
    if (!initialized.current) {
      initialized.current = true;
      setSettled(latest.current);
      return;
    }
    const timer = setTimeout(() => setSettled(latest.current), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [signature]);
  return settled;
}

/**
 * All's items, as a grid of cards or a list of rows: only those in view are drawn, so a Library of
 * thousands scrolls as one of ten. The selection, ⌘A and Shift-click reach every item shown.
 */
export function AllItems({
  shown,
  grid,
  scroller,
  opened,
  snippets,
  now,
}: {
  shown: readonly AllItem[];
  grid: boolean;
  scroller: HTMLElement | null;
  opened: ReadonlyMap<string, string>;
  snippets: ReadonlyMap<string, string>;
  now: Date;
}) {
  const t = useT();
  const body = useRef<HTMLDivElement>(null);
  const groups = useAppStore((state) => state.library?.groups) ?? [];
  const folders = useAppStore((state) => state.folders);
  const documents = useAppStore((state) => state.documents);
  const activeFolderId = useAllView((state) =>
    state.folderIds.size === 1 ? ([...state.folderIds][0] ?? null) : null,
  );
  const disk = useMemo(() => new Map(folders.map((each) => [each.id, each])), [folders]);
  const docsById = useMemo(() => new Map(documents.map((each) => [each.id, each])), [documents]);
  const lineHeight = grid ? CARD_HEIGHT + GRID_GAP : ROW_HEIGHT;
  const count = shown.length;
  const lines = useCallback((columns: number) => Math.ceil(count / columns), [count]);
  const view = useWindowed(scroller, body, lines, lineHeight, grid ? GRID : null);
  const columns = grid ? view.columns : 1;
  useSelectionOrder("library", () => shown.map((each) => each.ref));

  const reveal = (index: number) => {
    const scrolling = scroller;
    const inner = body.current;
    if (!scrolling || !inner) return;
    const top = inner.offsetTop + (grid ? 0 : LIST_HEAD) + Math.floor(index / columns) * lineHeight;
    if (top < scrolling.scrollTop) scrolling.scrollTop = top;
    else if (top + lineHeight > scrolling.scrollTop + scrolling.clientHeight) {
      scrolling.scrollTop = top + lineHeight - scrolling.clientHeight;
    }
  };
  const onKeyDown = useAllKeys(shown, columns, scroller, reveal);

  const total = Math.ceil(count / columns);
  const gridHeight = total === 0 ? 0 : total * CARD_HEIGHT + (total - 1) * GRID_GAP;
  const rows = Array.from({ length: Math.max(0, view.to - view.from) }, (_, i) => view.from + i);
  const drawn = shown.slice(view.from * columns, view.to * columns);
  const checkStates = useAllCheckStates(drawn);
  const noteStates = useMindNoteStates(useSettledMinds(drawn));
  const mindPreviews = useMindPreviews(drawn, grid);
  // Decided from the whole list so scrolling never shifts Name or Folder (#4226).
  const anyCheckMark = useMemo(
    () =>
      shown.some((item) => {
        if (!item.added) return true;
        if (item.kind === "meeting") return true;
        if (item.ref.kind === "document" && documentHasStatus(docsById.get(item.ref.id)))
          return true;
        return false;
      }),
    [shown, docsById],
  );
  const showFolderColumn = useMemo(
    () =>
      activeFolderId === null ||
      shown.some(
        (item) => placeSegments(item, groups, disk, t, activeFolderId).segments.length > 0,
      ),
    [activeFolderId, shown, groups, disk, t],
  );
  const anyReading = useMemo(
    () =>
      shown.some(
        (item) =>
          item.ref.kind === "document" && docsById.get(item.ref.id)?.stillReading !== undefined,
      ),
    [shown, docsById],
  );
  const columnsClass = listColumnsClass(showFolderColumn, anyCheckMark, anyReading);
  const props = (item: AllItem) => {
    const writer = item.ref.kind === "mind" ? (noteStates.get(item.ref.id)?.writer ?? null) : null;
    const shownItem = item.madeBy === null && writer !== null ? { ...item, madeBy: writer } : item;
    return {
      item: shownItem,
      check: checkWords(shownItem, checkStates.get(item.key), t),
      at: openedOrChanged(shownItem, opened),
      now,
      snippet:
        item.ref.kind === "mind"
          ? (mindPreviews.get(item.ref.id) ?? snippets.get(item.ref.id))
          : undefined,
      scroller,
    };
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the arrows, Enter, F2 and ⌘⌫ go to the item focused in it.
    <div
      ref={body}
      onKeyDown={onKeyDown}
      data-testid="all-items"
      data-shown={grid ? "grid" : "list"}
    >
      {grid ? (
        // biome-ignore lint/a11y/useSemanticElements: a grid of cards that selects as a list does, not a table.
        <div
          role="grid"
          aria-multiselectable="true"
          aria-label={t("all.title")}
          className="relative"
          style={{ height: gridHeight }}
        >
          {rows.map((rowIndex) => (
            // biome-ignore lint/a11y/useSemanticElements: a line of cards in a grid that selects as a list does.
            // biome-ignore lint/a11y/useFocusableInteractive: each card's name takes the focus.
            <div
              key={rowIndex}
              role="row"
              className="absolute inset-x-0 grid"
              style={{
                top: rowIndex * lineHeight,
                gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                height: CARD_HEIGHT,
                gap: GRID_GAP,
              }}
            >
              {shown.slice(rowIndex * columns, (rowIndex + 1) * columns).map((item) => (
                <AllCard key={item.key} {...props(item)} />
              ))}
            </div>
          ))}
        </div>
      ) : (
        // biome-ignore lint/a11y/useSemanticElements: rows of a list that selects as the sidebar does, not a table.
        <div role="grid" aria-multiselectable="true" aria-label={t("all.title")}>
          <div
            aria-hidden="true"
            className={`sticky top-0 z-10 h-8 border-b border-rule bg-sheet px-1.5 text-small text-ink-meta ${columnsClass}`}
          >
            <span />
            <span>{t("all.column.name")}</span>
            {showFolderColumn && (
              <span className="@max-[640px]/all:hidden">{t("all.column.folder")}</span>
            )}
            <span>{t("all.column.check")}</span>
            <span className="text-right @max-[480px]/all:hidden">{t("all.column.opened")}</span>
            <span />
          </div>
          <div className="relative" style={{ height: total * ROW_HEIGHT }}>
            {drawn.map((item, offset) => {
              const place = showFolderColumn
                ? placeSegments(item, groups, disk, t, activeFolderId)
                : { segments: [], full: "" };
              return (
                <div
                  key={item.key}
                  className="absolute inset-x-0"
                  style={{ top: (view.from + offset) * ROW_HEIGHT }}
                >
                  <AllRow
                    {...props(item)}
                    wasOpened={opened.has(item.key)}
                    folderJoined={place.segments.join(SEGMENT_SEP)}
                    folderFull={place.full}
                    showFolder={showFolderColumn}
                    columnsClass={columnsClass}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
