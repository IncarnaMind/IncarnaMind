import { useCallback, useMemo, useRef } from "react";
import { type AllItem, openedOrChanged } from "../../allItems";
import type { HomeNoteReading } from "../../homeNoteStates";
import { useT } from "../../i18n";
import { useSelectionOrder } from "../../selection";
import { useAppStore } from "../../store";
import { AllCard } from "./AllCard";
import { AllRow, LIST_COLUMNS } from "./AllRow";
import { checkWords, placeWords } from "./itemWords";
import { useAllKeys } from "./useAllKeys";
import { useWindowed } from "./useWindowed";

const CARD_HEIGHT = 152;
const GRID_GAP = 14;
const GRID = { minWidth: 200, gap: GRID_GAP } as const;
const ROW_HEIGHT = 40;
const LIST_HEAD = 32;

/**
 * All's items, as a grid of cards or a list of rows: only those in view are drawn, so a Library of
 * thousands scrolls as one of ten. The selection, ⌘A and Shift-click reach every item shown.
 */
export function AllItems({
  shown,
  grid,
  scroller,
  readings,
  opened,
  snippets,
  now,
}: {
  shown: readonly AllItem[];
  grid: boolean;
  scroller: HTMLElement | null;
  readings: ReadonlyMap<string, HomeNoteReading>;
  opened: ReadonlyMap<string, string>;
  snippets: ReadonlyMap<string, string>;
  now: Date;
}) {
  const t = useT();
  const body = useRef<HTMLDivElement>(null);
  const groups = useAppStore((state) => state.library?.groups) ?? [];
  const folders = useAppStore((state) => state.folders);
  const disk = useMemo(() => new Map(folders.map((each) => [each.id, each])), [folders]);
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

  const drawn = shown.slice(view.from * columns, view.to * columns);
  const total = Math.ceil(count / columns);
  const above = view.from * lineHeight;
  const below = Math.max(0, (total - view.to) * lineHeight);
  const props = (item: AllItem) => ({
    item,
    check: checkWords(item, readings, t),
    at: openedOrChanged(item, opened),
    now,
    snippet: item.ref.kind === "mind" ? snippets.get(item.ref.id) : undefined,
  });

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
        <div role="grid" aria-multiselectable="true" aria-label={t("all.title")}>
          <div style={{ height: above }} />
          {/* biome-ignore lint/a11y/useSemanticElements: the cards' line of a grid that selects as a list does. */}
          {/* biome-ignore lint/a11y/useFocusableInteractive: each card's name takes the focus. */}
          <div
            role="row"
            className="grid"
            style={{
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              gridAutoRows: CARD_HEIGHT,
              gap: GRID_GAP,
            }}
          >
            {drawn.map((item) => (
              <AllCard key={item.key} {...props(item)} />
            ))}
          </div>
          <div style={{ height: below }} />
        </div>
      ) : (
        // biome-ignore lint/a11y/useSemanticElements: rows of a list that selects as the sidebar does, not a table.
        <div role="grid" aria-multiselectable="true" aria-label={t("all.title")}>
          <div
            aria-hidden="true"
            className={`sticky top-0 z-10 h-8 border-b border-rule bg-sheet px-1.5 text-small text-ink-meta ${LIST_COLUMNS}`}
          >
            <span />
            <span>{t("all.column.name")}</span>
            <span className="@max-[640px]/all:hidden">{t("all.column.folder")}</span>
            <span>{t("all.column.check")}</span>
            <span className="text-right">{t("all.column.opened")}</span>
            <span />
          </div>
          <div style={{ height: above }} />
          {drawn.map((item) => (
            <AllRow key={item.key} {...props(item)} folder={placeWords(item, groups, disk, t)} />
          ))}
          <div style={{ height: below }} />
        </div>
      )}
    </div>
  );
}
