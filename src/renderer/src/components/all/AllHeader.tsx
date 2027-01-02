import { type ReactNode, useEffect, useRef, useState } from "react";
import { ALL_FILTERS, type AllFilter, type AllKind } from "../../allItems";
import type { FilterFolder } from "../../allPlaces";
import { useAllView } from "../../allView";
import { useT } from "../../i18n";
import { CloseLineIcon, GridLineIcon, ListLineIcon, SearchLineIcon } from "../icons";
import { NewMenu } from "../NewMenu";
import { iconButtonClass } from "../ui";
import { AllFilterMenu } from "./AllFilterMenu";

const FILTER_KEYS = {
  all: "all.filter.all",
  added: "all.filter.added",
  ai: "all.filter.ai",
  meetings: "all.filter.meetings",
} as const satisfies Record<AllFilter, string>;

function SearchField() {
  const t = useT();
  const search = useAllView((state) => state.search);
  const asked = useAllView((state) => state.searchAsked);
  const [open, setOpen] = useState(search !== "");
  const field = useRef<HTMLInputElement>(null);
  // Only a new ask focuses the field: one made before All was last shown doesn't.
  const seen = useRef(asked);
  const [focusing, setFocusing] = useState(0);
  const pointerDown = useRef(false);
  const closeOnRelease = useRef(false);
  useEffect(() => {
    if (asked === seen.current) return;
    seen.current = asked;
    setOpen(true);
    setFocusing((count) => count + 1);
  }, [asked]);
  useEffect(() => {
    if (focusing === 0) return;
    field.current?.focus();
    field.current?.select();
  }, [focusing]);
  // Defer collapsing on blur during a pointer click so a wrapped narrow toolbar does not jump out
  // from under the cursor between mousedown and mouseup.
  useEffect(() => {
    if (!open) return;
    const onDown = () => {
      pointerDown.current = true;
    };
    const onUp = () => {
      pointerDown.current = false;
      if (!closeOnRelease.current) return;
      closeOnRelease.current = false;
      window.setTimeout(() => {
        if (useAllView.getState().search === "" && document.activeElement !== field.current) {
          setOpen(false);
        }
      }, 0);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    return () => {
      pointerDown.current = false;
      closeOnRelease.current = false;
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
    };
  }, [open]);
  if (!open && search === "") {
    return (
      <button
        type="button"
        data-testid="all-search-button"
        aria-label={t("all.search.label")}
        title={t("all.search.label")}
        onClick={() => useAllView.setState((state) => ({ searchAsked: state.searchAsked + 1 }))}
        className={`${iconButtonClass} text-ink-secondary`}
      >
        <SearchLineIcon />
      </button>
    );
  }
  return (
    <span className="flex h-7 min-w-0 flex-1 max-w-52 items-center gap-1.5 rounded-md border border-rule bg-sheet pr-1 pl-2 focus-within:border-accent">
      <SearchLineIcon aria-hidden="true" className="shrink-0 text-ink-meta" />
      <input
        ref={field}
        type="search"
        data-testid="all-search"
        data-escape-clears-value="true"
        aria-label={t("all.search.label")}
        placeholder={t("all.search.label")}
        value={search}
        onChange={(event) => useAllView.setState({ search: event.target.value })}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          if (search !== "") useAllView.setState({ search: "" });
          else setOpen(false);
        }}
        onBlur={() => {
          if (search !== "") return;
          if (pointerDown.current) closeOnRelease.current = true;
          else setOpen(false);
        }}
        className="min-w-0 flex-1 bg-transparent text-ui text-ink outline-none placeholder:text-ink-meta [&::-webkit-search-cancel-button]:hidden"
      />
      {search !== "" && (
        <button
          type="button"
          data-testid="all-search-clear"
          aria-label={t("all.search.clear")}
          title={t("all.search.clear")}
          onClick={() => {
            useAllView.setState({ search: "" });
            field.current?.focus();
          }}
          className="flex size-5 shrink-0 items-center justify-center rounded-sm text-ink-meta hover:bg-hover hover:text-ink"
        >
          <CloseLineIcon />
        </button>
      )}
    </span>
  );
}

/**
 * All's head, as Claude's Artifacts page has it: the title, then one row of filters (All,
 * Documents, Made by AI, Meetings) and, at its right, Search, Filter and sort, the switch
 * between grid and list, and + for a new Note, files or a Linked folder.
 */
export function AllHeader({
  folders,
  hasUnfiled,
  kinds,
  place,
}: {
  place: ReactNode;
  folders: readonly FilterFolder[];
  hasUnfiled: boolean;
  kinds: readonly AllKind[];
}) {
  const t = useT();
  const filter = useAllView((state) => state.filter);
  const shown = useAllView((state) => state.shown);
  const setShown = useAllView((state) => state.setShown);
  const nextShown = shown === "grid" ? "list" : "grid";
  return (
    <header className="mx-auto w-full max-w-[1184px] shrink-0 px-8 pt-7 @max-[640px]/all:px-4">
      {place ?? (
        <h1
          data-testid="all-heading"
          className="mb-2.5 font-sans text-heading font-semibold text-ink"
        >
          {t("all.title")}
        </h1>
      )}
      <div className="flex flex-wrap items-center gap-x-4 border-b border-rule">
        <div role="tablist" aria-label={t("all.filters")} className="flex flex-wrap gap-x-4">
          {ALL_FILTERS.map((each) => (
            <button
              key={each}
              type="button"
              role="tab"
              aria-selected={filter === each}
              data-testid="all-filter"
              data-value={each}
              onClick={() => useAllView.setState({ filter: each, batchIds: null })}
              className={`-mb-px h-9 border-b-2 pt-0.5 text-ui whitespace-nowrap ${
                filter === each
                  ? "border-ink text-ink"
                  : "border-transparent text-ink-secondary hover:text-ink"
              }`}
            >
              {t(FILTER_KEYS[each])}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center justify-end gap-1 py-1 has-[input]:min-w-56 has-[input]:flex-1">
          <SearchField />
          <AllFilterMenu
            folders={folders}
            hasUnfiled={hasUnfiled}
            kinds={kinds}
            folderTitle={place !== null}
          />
          <button
            type="button"
            data-testid="all-view-toggle"
            data-shown={shown}
            aria-label={t(nextShown === "grid" ? "all.view.grid" : "all.view.list")}
            title={t(nextShown === "grid" ? "all.view.grid" : "all.view.list")}
            onClick={() => setShown(nextShown)}
            className={`${iconButtonClass} text-ink-secondary`}
          >
            {nextShown === "grid" ? <GridLineIcon /> : <ListLineIcon />}
          </button>
          <NewMenu place="all" />
        </div>
      </div>
    </header>
  );
}
