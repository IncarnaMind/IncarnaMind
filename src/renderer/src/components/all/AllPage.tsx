import { type ClipboardEvent, type KeyboardEvent, useEffect, useMemo, useState } from "react";
import {
  type AllKind,
  filterFolders,
  foldersWithin,
  shownItems,
  sortedItems,
} from "../../allItems";
import { useAllView } from "../../allView";
import { useFindSources } from "../../findSources";
import { useMindSnippets } from "../../home";
import { useLanguage, useT } from "../../i18n";
import { useOpened } from "../../openedItems";
import { useAppStore } from "../../store";
import { useAllItems } from "../../useAllItems";
import { linksIn, useWebPages } from "../../webPages";
import { FindSourcesPanel } from "../FindSourcesPanel";
import { ReferenceImportPanel } from "../ReferenceImportPanel";
import { buttonStyle } from "../ui";
import { AllDeleted } from "./AllDeleted";
import { AllFolderLine } from "./AllFolderLine";
import { AllHeader } from "./AllHeader";
import { AllItems } from "./AllItems";
import { AllSelectionBar } from "./AllSelectionBar";

const NO_GROUPS: readonly never[] = [];
const MINUTE = 60_000;

/** The time the page's "17 hours ago" counts from, a minute at a time. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), MINUTE);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function askSearch(event: KeyboardEvent<HTMLElement>) {
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
  if (target?.isContentEditable || target?.closest("input, textarea")) return;
  event.preventDefault();
  useAllView.setState((state) => ({ searchAsked: state.searchAsked + 1 }));
}

/** Links pasted on All are saved as web pages, in the Folder All shows if it shows one. */
function pasteLinks(event: ClipboardEvent<HTMLElement>, folderId: string | null) {
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (target?.isContentEditable || target?.closest("input, textarea")) return;
  const addresses = linksIn(event.clipboardData);
  if (addresses.length === 0) return;
  event.preventDefault();
  void useWebPages.getState().add(addresses, folderId);
}

/**
 * All (#4169): every Document, Note, meeting and page the User has, in one list, as Claude's
 * Artifacts page lists them. Filters for Documents, what AI made and Meetings; Search; Filter and
 * sort; a grid of previews or a list with each Folder; Recently deleted at the foot. Pressing an
 * item opens it in its tab.
 */
export function AllPage() {
  const t = useT();
  const language = useLanguage();
  const { items, readings } = useAllItems();
  const snippets = useMindSnippets();
  const opened = useOpened((state) => state.opened);
  const groups = useAppStore((state) => state.library?.groups) ?? NO_GROUPS;
  const view = useAllView();
  const now = useNow();
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const findingSources = useFindSources((state) => state.open);

  const folders = useMemo(() => filterFolders(groups, items, language), [groups, items, language]);
  const kinds = useMemo(() => {
    const found = new Set<AllKind>(items.map((item) => item.kind));
    return [...found].sort();
  }, [items]);
  const within = useMemo(() => foldersWithin(view.folderIds, groups), [view.folderIds, groups]);
  const shown = useMemo(
    () =>
      sortedItems(
        shownItems(items, {
          filter: view.filter,
          folderIds: within,
          kinds: view.kinds,
          search: view.search,
        }),
        view.sort,
        opened,
        language,
      ),
    [items, view.filter, within, view.kinds, view.search, view.sort, opened, language],
  );
  const [onlyFolder] = view.folderIds.size === 1 ? view.folderIds : [];
  const folder =
    onlyFolder === undefined ? undefined : groups.find((each) => each.id === onlyFolder);
  const narrowed =
    view.filter !== "all" || view.search !== "" || view.folderIds.size + view.kinds.size > 0;

  return (
    <main
      data-testid="all-page"
      data-surface="library"
      onKeyDown={askSearch}
      onPaste={(event) => pasteLinks(event, folder?.id ?? null)}
      className="@container/all flex min-h-0 min-w-0 flex-1 flex-col bg-sheet"
    >
      <AllHeader folders={folders} kinds={kinds} />
      <div
        ref={setScroller}
        data-testid="all-scroller"
        className="thin-scrollbar relative min-h-0 flex-1 overflow-y-auto px-8 pt-4 @max-[640px]/all:px-4"
      >
        {folder && <AllFolderLine folder={folder} />}
        {findingSources && <FindSourcesPanel />}
        <ReferenceImportPanel />
        {items.length === 0 ? (
          <p data-testid="all-empty" className="py-16 text-center text-ui text-ink-meta">
            {t("all.empty")}
          </p>
        ) : shown.length === 0 ? (
          <div data-testid="all-no-matches" className="flex flex-col items-center gap-2 py-16">
            <p className="text-ui text-ink-meta">{t("all.noMatches")}</p>
            {narrowed && (
              <button
                type="button"
                data-testid="all-clear-all"
                onClick={() => {
                  view.clearFilters();
                  useAllView.setState({ filter: "all", search: "" });
                }}
                className={buttonStyle("ghost", "sm")}
              >
                {t("all.filterSort.clear")}
              </button>
            )}
          </div>
        ) : (
          <AllItems
            shown={shown}
            grid={view.shown === "grid"}
            scroller={scroller}
            readings={readings}
            opened={opened}
            snippets={snippets}
            now={now}
          />
        )}
        <AllDeleted />
        <AllSelectionBar />
      </div>
    </main>
  );
}
