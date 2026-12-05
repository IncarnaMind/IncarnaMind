// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import { type RefObject, useMemo, useRef, useState } from "react";
import type { AiOutput } from "../../../../core/api";
import { useLanguage, useT } from "../../i18n";
import { buttonStyle } from "../ui";
import { ArtifactListFilterMenu, ArtifactListFilterPills } from "./ArtifactListFilterMenu";
import { ArtifactListRows } from "./ArtifactListRows";
import { ArtifactListSearchField } from "./ArtifactListSearchField";
import { ArtifactListTableHeader } from "./ArtifactListTableHeader";
import { clampArtifactListSearchQuery, filterArtifactsBySearchQuery } from "./artifact-list-search";
import {
  type ArtifactListFilter,
  type ArtifactListSort,
  artifactKindOptions,
  artifactProgramOptions,
  countArtifactListFilters,
  DEFAULT_ARTIFACT_LIST_SORT,
  EMPTY_ARTIFACT_LIST_FILTER,
  filterArtifactList,
  nextArtifactListSort,
  sortArtifactList,
} from "./artifact-list-view";

function focusWithin(container: HTMLElement | null): boolean {
  const active = document.activeElement;
  return active instanceof Node && Boolean(container?.contains(active));
}

export function ArtifactCollection({
  items,
  filterButtonRef,
  restoreFocus,
  selectedId,
  onSelect,
}: {
  items: readonly AiOutput[];
  filterButtonRef: RefObject<HTMLButtonElement | null>;
  restoreFocus: () => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const t = useT();
  const language = useLanguage();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ArtifactListFilter>(EMPTY_ARTIFACT_LIST_FILTER);
  const [sort, setSort] = useState<ArtifactListSort>(DEFAULT_ARTIFACT_LIST_SORT);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const filterPillsRef = useRef<HTMLDivElement>(null);

  const onQueryChange = (next: string) => setQuery(clampArtifactListSearchQuery(next));
  const kindOptions = useMemo(() => artifactKindOptions(items, t), [items, t]);
  const programOptions = useMemo(() => artifactProgramOptions(items, t), [items, t]);
  const sorted = useMemo(
    () => sortArtifactList(items, sort, language, t),
    [items, sort, language, t],
  );
  const searched = useMemo(
    () => filterArtifactsBySearchQuery(sorted, query, t),
    [sorted, query, t],
  );
  const matches = useMemo(() => filterArtifactList(searched, filter, t), [searched, filter, t]);
  const activeFilters = countArtifactListFilters(filter);
  const narrowed = query.trim() !== "" || activeFilters > 0;

  return (
    <div className="@container/artifacts-list flex min-h-0 flex-1 flex-col">
      <div
        data-testid="artifacts-toolbar"
        className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-rule px-6 py-2.5 @max-[48rem]/artifacts-list:px-4"
      >
        <ArtifactListFilterMenu
          triggerRef={filterButtonRef}
          filter={filter}
          kindOptions={kindOptions}
          programOptions={programOptions}
          onChange={setFilter}
        />
        <ArtifactListSearchField
          inputRef={searchInputRef}
          query={query}
          onQueryChange={onQueryChange}
          onClear={() => onQueryChange("")}
        />
      </div>

      {activeFilters > 0 && (
        <div className="shrink-0 border-b border-rule bg-frame px-6 py-2 @max-[48rem]/artifacts-list:px-4">
          <ArtifactListFilterPills
            pillsRef={filterPillsRef}
            filter={filter}
            kindOptions={kindOptions}
            onChange={(next) => {
              const focusedInPills = focusWithin(filterPillsRef.current);
              setFilter(next);
              if (focusedInPills) restoreFocus();
            }}
          />
        </div>
      )}

      <div className="thin-scrollbar min-h-0 flex-1 overflow-auto">
        <ArtifactListTableHeader
          sort={sort}
          onSort={(field) => setSort(nextArtifactListSort(sort, field))}
        />
        {matches.length > 0 ? (
          <ArtifactListRows items={matches} selectedId={selectedId} onSelect={onSelect} />
        ) : (
          <div
            data-testid="artifacts-no-matches"
            className="flex flex-col items-center gap-2 px-6 py-10 text-center"
          >
            <p className="text-ui text-ink-meta">{t("artifacts.noMatches")}</p>
            {narrowed && (
              <button
                type="button"
                data-testid="artifacts-clear-all"
                onClick={(event) => {
                  const focused = event.currentTarget === document.activeElement;
                  setFilter(EMPTY_ARTIFACT_LIST_FILTER);
                  onQueryChange("");
                  if (focused) restoreFocus();
                }}
                className={buttonStyle("ghost", "sm")}
              >
                {t("artifacts.filter.clear")}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
