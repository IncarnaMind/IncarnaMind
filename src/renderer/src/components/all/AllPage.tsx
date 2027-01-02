import {
  type ClipboardEvent,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AllKind,
  filterFolders,
  foldersWithin,
  isUnfiled,
  NO_FOLDER_FILTER,
  shownItems,
  sortedItems,
} from "../../allItems";
import { useUnboundLinked } from "../../allLinked";
import { withSubfolders } from "../../allPlaces";
import { allUnreadScope, filterUnreadFiles } from "../../allUnread";
import { showAllOf, useAllView } from "../../allView";
import { useFindSources } from "../../findSources";
import { useMindSnippets } from "../../home";
import { useLanguage, useT } from "../../i18n";
import { folderName } from "../../linkedFolders";
import { useMinuteClock } from "../../minuteClock";
import { useOpened } from "../../openedItems";
import { useSelectionWithin } from "../../selection";
import { useAppStore } from "../../store";
import { useUnreadFiles } from "../../unreadFiles";
import { useAllItems } from "../../useAllItems";
import { linksIn, useWebPages } from "../../webPages";
import { ActionProblemLine } from "../ActionProblemLine";
import { FindSourcesPanel } from "../FindSourcesPanel";
import { SearchLineIcon } from "../icons";
import { ReferenceImportPanel } from "../ReferenceImportPanel";
import { UnreadFilesLine } from "../UnreadFilesLine";
import { buttonStyle } from "../ui";
import { AllDeleted } from "./AllDeleted";
import { AllEmpty } from "./AllEmpty";
import { AllFolderLine } from "./AllFolderLine";
import { AllHeader } from "./AllHeader";
import { AllItems } from "./AllItems";
import { AllLinkedLine } from "./AllLinkedLine";
import { AllSelectionBar } from "./AllSelectionBar";
import { kindWords } from "./itemWords";
import {
  LinkedFolderEmptied,
  LinkedFolderNoAccess,
  UnreadableFoldersLine,
} from "./LinkedFolderAccess";
import { LinkedFolderEmptyNotice, useLinkedFolderEmptyState } from "./LinkedFolderState";
import { useFocusKept } from "./useFocusKept";

const NO_GROUPS: readonly never[] = [];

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
 * A Folder the filter shows that is deleted, or a Linked folder filed as a Folder no more, leaves
 * the filter, so All doesn't go blank. Only one known before: a Folder just made shows at once,
 * before the Library lists it.
 */
function useForgetGoneFolders(folders: readonly { id: string }[]) {
  const known = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const now = new Set(folders.map((each) => each.id));
    const gone = [...known.current].filter((id) => !now.has(id));
    known.current = now;
    if (gone.length === 0) return;
    useAllView.setState((state) => {
      const kept = [...state.folderIds].filter(
        (id) => id === NO_FOLDER_FILTER || !gone.includes(id),
      );
      return kept.length === state.folderIds.size ? state : { folderIds: new Set(kept) };
    });
  }, [folders]);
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
  const items = useAllItems();
  const snippets = useMindSnippets();
  const opened = useOpened((state) => state.opened);
  const groups = useAppStore((state) => state.library?.groups) ?? NO_GROUPS;
  const view = useAllView();
  const now = useMinuteClock();
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const findingSources = useFindSources((state) => state.open);
  const unbound = useUnboundLinked();
  const disk = useAppStore((state) => state.folders);
  const documents = useAppStore((state) => state.documents);

  const folders = useMemo(() => {
    const collator = new Intl.Collator(language, { numeric: true, sensitivity: "base" });
    const linked = unbound.map(({ linked, name }) => ({
      id: linked.id,
      name,
      boundFolderId: linked.folderId,
    }));
    const listed = [...filterFolders(groups, items, language), ...linked].sort((a, b) =>
      collator.compare(a.name, b.name),
    );
    const used = new Set(items.flatMap((item) => (item.placeId === null ? [] : [item.placeId])));
    return withSubfolders(listed, disk, used, language);
  }, [groups, items, language, unbound, disk]);
  const kinds = useMemo(() => {
    const collator = new Intl.Collator(language, { numeric: true, sensitivity: "base" });
    const found = new Set<AllKind>(items.map((item) => item.kind));
    return [...found].sort((a, b) =>
      collator.compare(kindWords(a, false, t), kindWords(b, false, t)),
    );
  }, [items, language, t]);
  const within = useMemo(
    () => foldersWithin(view.folderIds, [...groups, ...disk]),
    [view.folderIds, groups, disk],
  );
  const shown = useMemo(
    () =>
      sortedItems(
        shownItems(items, {
          filter: view.filter,
          batchIds: view.batchIds,
          folderIds: within,
          kinds: view.kinds,
          search: view.search,
        }),
        view.sort,
        opened,
        language,
      ),
    [
      items,
      view.filter,
      view.batchIds,
      within,
      view.kinds,
      view.search,
      view.sort,
      opened,
      language,
    ],
  );
  const unreadScope = useMemo(
    () => allUnreadScope(view.folderIds, within, groups, unbound, items, documents),
    [view.folderIds, within, groups, unbound, items, documents],
  );
  const rawUnread = useUnreadFiles(unreadScope);
  const unread = useMemo(
    () =>
      filterUnreadFiles(rawUnread, {
        shown,
        documents,
        batchIds: view.batchIds,
        filter: view.filter,
        folderIds: view.folderIds,
        kinds: view.kinds,
        search: view.search,
      }),
    [
      rawUnread,
      shown,
      documents,
      view.batchIds,
      view.filter,
      view.folderIds,
      view.kinds,
      view.search,
    ],
  );
  const onlyUnread =
    view.batchIds !== null && unread.length > 0 && unread.length === view.batchIds.size;
  const hasUnfiled = useMemo(() => items.some(isUnfiled), [items]);
  const [onlyFolder] = view.folderIds.size === 1 ? view.folderIds : [];
  const folder =
    onlyFolder === undefined ? undefined : groups.find((each) => each.id === onlyFolder);
  const linkedShown = unbound.find((each) => each.linked.id === onlyFolder);
  const folderLinked = useAppStore((state) =>
    folder?.boundFolderId
      ? state.linkedFolders.find((each) => each.folderId === folder.boundFolderId)
      : undefined,
  );
  const shownLinked = linkedShown?.linked ?? folderLinked;
  const emptyLinked = useLinkedFolderEmptyState(shownLinked);
  const refused = useAppStore((state) =>
    state.linkedFolders.find((each) => each.status === "unavailable" && each.noAccess),
  );
  const noAccess =
    shownLinked?.status === "unavailable" && shownLinked.noAccess
      ? { linked: shownLinked, name: linkedShown?.name ?? folder?.name ?? "" }
      : view.folderIds.size === 0 && items.length === 0 && refused
        ? { linked: refused, name: folderName(refused.path) }
        : null;
  const extraFilter = view.filter !== "all" || view.search.trim() !== "" || view.kinds.size > 0;
  const folderIsEmpty = onlyFolder !== undefined && !extraFilter && view.batchIds === null;
  useForgetGoneFolders(folders);
  useFocusKept(shown, scroller);
  useSelectionWithin("library", shown, [
    view.batchIds,
    view.filter,
    view.folderIds,
    view.kinds,
    view.search,
  ]);
  const narrowed =
    view.batchIds !== null ||
    view.filter !== "all" ||
    view.search !== "" ||
    view.folderIds.size + view.kinds.size > 0;

  return (
    <main
      data-testid="all-page"
      data-surface="library"
      onKeyDown={askSearch}
      onPaste={(event) => pasteLinks(event, folder?.id ?? null)}
      className="@container/all flex min-h-0 min-w-0 flex-1 flex-col bg-sheet"
    >
      <AllHeader
        folders={folders}
        hasUnfiled={hasUnfiled}
        kinds={kinds}
        place={
          folder ? (
            <AllFolderLine folder={folder} />
          ) : linkedShown ? (
            <AllLinkedLine linked={linkedShown} />
          ) : null
        }
      />
      {view.batchIds && (
        <div className="mx-auto flex w-full max-w-[1184px] items-center gap-2 px-8 pt-2 text-ui text-ink-secondary @max-[640px]/all:px-4">
          {t("all.added")}
          <button
            type="button"
            data-testid="all-show-all"
            className={buttonStyle("ghost", "sm")}
            onClick={() => showAllOf(null)}
          >
            {t("all.showAll")}
          </button>
        </div>
      )}
      <div
        ref={setScroller}
        data-testid="all-scroller"
        className="thin-scrollbar relative min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto max-w-[1184px] px-8 pt-5 pb-8 @max-[640px]/all:px-4">
          {noAccess && <LinkedFolderNoAccess linked={noAccess.linked} name={noAccess.name} />}
          {shownLinked?.status === "unavailable" && shownLinked.emptied && (
            <LinkedFolderEmptied
              linked={shownLinked}
              name={linkedShown?.name ?? folder?.name ?? folderName(shownLinked.path)}
            />
          )}
          {shownLinked && <UnreadableFoldersLine linked={shownLinked} />}
          <UnreadFilesLine
            key={String(onlyUnread)}
            files={unread}
            testId="all-unread"
            className="mb-3"
            startsOpen={onlyUnread}
          />
          <ActionProblemLine place="library" className="mb-3" />
          {findingSources && <FindSourcesPanel />}
          <ReferenceImportPanel />
          {noAccess &&
          shown.length === 0 &&
          !extraFilter &&
          view.batchIds === null ? null : shown.length === 0 &&
            !extraFilter &&
            emptyLinked !== null ? (
            <LinkedFolderEmptyNotice
              state={emptyLinked}
              name={linkedShown?.name ?? folder?.name ?? ""}
            />
          ) : items.length === 0 && !noAccess ? (
            <AllEmpty />
          ) : shown.length === 0 ? (
            <div data-testid="all-no-matches" className="flex flex-col items-center gap-2 py-16">
              {!folderIsEmpty && (
                <SearchLineIcon aria-hidden="true" data-size="18" className="text-ink-meta" />
              )}
              <p className="text-ui text-ink">
                {t(folderIsEmpty ? "all.folderEmpty" : "all.noMatches")}
              </p>
              {folderIsEmpty ? (
                folder ? (
                  <button
                    type="button"
                    data-testid="all-folder-add-files"
                    onClick={() => void useAppStore.getState().pickDocumentsIntoFolder(folder.id)}
                    className={buttonStyle("secondary", "sm")}
                  >
                    {t("all.folderEmpty.addFiles")}
                  </button>
                ) : null
              ) : (
                narrowed && (
                  <button
                    type="button"
                    data-testid="all-clear-all"
                    onClick={() => {
                      view.clearFilters();
                      useAllView.setState({ filter: "all", search: "" });
                    }}
                    className={buttonStyle("secondary", "sm")}
                  >
                    {t("all.filterSort.clear")}
                  </button>
                )
              )}
            </div>
          ) : (
            <AllItems
              shown={shown}
              grid={view.shown === "grid"}
              scroller={scroller}
              opened={opened}
              snippets={snippets}
              now={now}
            />
          )}
          <AllDeleted />
          <AllSelectionBar />
        </div>
      </div>
    </main>
  );
}
