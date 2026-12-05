import { type RefObject, useEffect } from "react";
import { useLanguage, useT } from "../../i18n";
import { formatCount } from "../../linkedFolders";
import { typesText } from "../../undo";
import { AddDocumentsMenu } from "../AddDocumentsMenu";
import { CloseLineIcon, SearchLineIcon } from "../icons";
import { buttonStyle } from "../ui";
import { OrganizeButton } from "./OrganizeButton";

const looseDocuments = { ids: null };

/**
 * The page's head: "Library" and how many Documents it holds, as the
 * sidebar says, "All sorted" once nothing is left to sort, the one primary
 * ("Organize {n} Documents" for a first sort, or "Add Documents ▾"), and
 * under them the wide search field, which `/` focuses from anywhere on the
 * page but a field, and ↓ leaves for the first row; Enter asks about it when
 * nothing matches.
 */
export function LibraryHeader({
  count,
  shownCount,
  sorted,
  organizeCount,
  sortIntoFolders = false,
  sorting = false,
  canAdd = true,
  search,
  onSearch,
  onDown,
  onEnter,
  field,
}: {
  count: number;
  /** Matches currently shown while a search or filter narrows the Library. */
  shownCount?: number | undefined;
  /** Every Document is through Organize and nothing waits: nothing is left to look at. */
  sorted: boolean;
  /** How many Documents the primary Organize would sort. */
  organizeCount: number;
  /**
   * Sorting loose Documents into Folders, when there are enough of them and no Folder yet
   * (#1942): then it is the page's one primary action and Add Documents steps back.
   */
  sortIntoFolders?: boolean;
  /** Organize is already reading or sorting them: the action waits. */
  sorting?: boolean;
  /** Whether the header offers "Add Documents": not while the empty page holds the one place to add. */
  canAdd?: boolean;
  search: string;
  onSearch(search: string): void;
  /** ↓ in the search field. */
  onDown(): void;
  /** Enter in the search field, when it does something: asking about what nothing matches. */
  onEnter?: (() => void) | undefined;
  field: RefObject<HTMLInputElement | null>;
}) {
  const t = useT();
  const language = useLanguage();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.defaultPrevented || typesText(event.target) || !field.current) return;
      if (document.querySelector("dialog[open], :popover-open")) return;
      event.preventDefault();
      field.current.focus();
      field.current.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [field]);

  return (
    <header>
      <div className="flex min-w-0 items-center gap-3">
        <h1
          data-testid="library-heading"
          className="flex min-w-0 shrink-0 items-baseline gap-2 font-sans text-heading font-semibold text-ink"
        >
          <span className="truncate">{t("library.title")}</span>
          <span
            data-testid="library-count"
            className="shrink-0 font-sans text-ui font-normal tabular-nums text-ink-meta"
          >
            {shownCount !== undefined
              ? t("library.count.of", {
                  shown: formatCount(shownCount, language),
                  total: formatCount(count, language),
                })
              : formatCount(count, language)}
          </span>
        </h1>
        {sorted && (
          <span data-testid="library-sorted" className="shrink-0 text-ui text-ink-meta">
            {t("library.sorted.all")}
          </span>
        )}
        <span className="min-w-0 flex-1" />
        {sortIntoFolders && (
          <OrganizeButton
            target={looseDocuments}
            testId="library-sort-into-folders"
            disabled={sorting}
            className={buttonStyle("primary")}
          >
            {t("library.organizeCount", { count: formatCount(organizeCount, language) })}
          </OrganizeButton>
        )}
        {canAdd && <AddDocumentsMenu secondary={sortIntoFolders} />}
      </div>
      <label
        title={t("library.search.hint")}
        className="mt-3 flex h-10 min-w-0 cursor-text items-center gap-2.5 rounded-md border border-rule-strong bg-sheet px-3 focus-within:border-accent"
      >
        <SearchLineIcon className="shrink-0 text-ink-meta" />
        <input
          ref={field}
          data-testid="library-search"
          aria-label={t("library.search.label")}
          placeholder={t("library.search")}
          type="search"
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && search !== "") {
              event.preventDefault();
              event.stopPropagation();
              onSearch("");
            } else if (event.key === "ArrowDown" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              onDown();
            } else if (event.key === "Enter" && onEnter && !event.nativeEvent.isComposing) {
              event.preventDefault();
              onEnter();
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-ui text-ink outline-0 placeholder:text-ink-placeholder [&::-webkit-search-cancel-button]:hidden"
        />
        {search === "" ? (
          <kbd className="shrink-0 rounded-sm bg-chip px-1.5 font-sans text-small leading-4 text-ink-meta">
            /
          </kbd>
        ) : (
          <button
            type="button"
            data-testid="library-search-clear"
            aria-label={t("library.search.clear")}
            title={t("library.search.clear")}
            onClick={() => {
              onSearch("");
              field.current?.focus();
            }}
            className="-mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-ink-meta hover:bg-hover hover:text-ink"
          >
            <CloseLineIcon />
          </button>
        )}
      </label>
    </header>
  );
}
