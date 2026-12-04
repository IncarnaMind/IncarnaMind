// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import type { RefObject } from "react";
import type { AiOutputKind } from "../../../../core/api";
import { useLanguage, useT } from "../../i18n";
import { formatCount } from "../../linkedFolders";
import { CheckLineIcon, CloseLineIcon, FilterLineIcon } from "../icons";
import { buttonStyle, menuClass, menuItemClass, menuRuleClass, menuTitleClass } from "../ui";
import { usePopoverMenu } from "../usePopoverMenu";
import { artifactFilterKindLabel } from "./artifact-display-labels";
import {
  type ArtifactKindOption,
  type ArtifactListFilter,
  type ArtifactProgramOption,
  countArtifactListFilters,
  EMPTY_ARTIFACT_LIST_FILTER,
} from "./artifact-list-view";

export function ArtifactListFilterMenu({
  filter,
  kindOptions,
  programOptions,
  onChange,
  triggerRef,
}: {
  filter: ArtifactListFilter;
  kindOptions: readonly ArtifactKindOption[];
  programOptions: readonly ArtifactProgramOption[];
  onChange: (next: ArtifactListFilter) => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const t = useT();
  const language = useLanguage();
  const menu = usePopoverMenu({ focus: "first" });
  const activeCount = countArtifactListFilters(filter);

  // Keep any selected kind/program visible even if its count drops to 0, so it can be unchecked.
  const listedKinds: readonly ArtifactKindOption[] = [
    ...kindOptions,
    ...filter.kinds
      .filter((kind) => !kindOptions.some((option) => option.kind === kind))
      .map((kind) => ({ kind, label: artifactFilterKindLabel(kind, t), count: 0 })),
  ];
  const listedPrograms: readonly ArtifactProgramOption[] = [
    ...programOptions,
    ...filter.programs
      .filter((program) => !programOptions.some((option) => option.program === program))
      .map((program) => ({ program, label: program, count: 0 })),
  ];

  const toggleKind = (kind: AiOutputKind) => {
    const kinds = filter.kinds.includes(kind)
      ? filter.kinds.filter((selected) => selected !== kind)
      : [...filter.kinds, kind];
    onChange({ ...filter, kinds });
  };

  const toggleProgram = (program: string) => {
    const programs = filter.programs.includes(program)
      ? filter.programs.filter((selected) => selected !== program)
      : [...filter.programs, program];
    onChange({ ...filter, programs });
  };

  const filterLabel = t("artifacts.filter.button");
  const { ref: menuButtonRef, ...restButtonProps } = menu.buttonProps;
  const attachButton = (node: HTMLButtonElement | null) => {
    menuButtonRef.current = node;
    triggerRef.current = node;
  };

  return (
    <>
      <button
        ref={attachButton}
        {...restButtonProps}
        type="button"
        data-testid="artifacts-filter-button"
        aria-label={activeCount > 0 ? `${filterLabel} (${activeCount})` : filterLabel}
        className={buttonStyle("secondary", "md")}
      >
        <FilterLineIcon className="text-ink-meta" />
        <span className="@max-[34rem]/artifacts-list:hidden">{filterLabel}</span>
        {activeCount > 0 && (
          <span
            data-testid="artifacts-filter-count"
            className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-chip px-1 text-small tabular-nums text-ink"
          >
            {activeCount}
          </span>
        )}
      </button>
      <div
        {...menu.menuProps}
        role="menu"
        aria-label={filterLabel}
        data-testid="artifacts-filter-menu"
        className={menuClass}
      >
        {menu.open && (
          <>
            <p className={menuTitleClass}>{t("artifacts.column.kind")}</p>
            {listedKinds.map((option) => {
              const selected = filter.kinds.includes(option.kind);
              return (
                <button
                  key={option.kind}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={selected}
                  data-testid="artifacts-filter-kind"
                  data-value={option.kind}
                  onClick={() => toggleKind(option.kind)}
                  className={`${menuItemClass} pl-2`}
                >
                  <CheckLineIcon className={`shrink-0 ${selected ? "text-ink" : "invisible"}`} />
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  <span className="shrink-0 text-small tabular-nums text-ink-meta">
                    {formatCount(option.count, language)}
                  </span>
                </button>
              );
            })}
            {listedPrograms.length > 0 && (
              <>
                <div className={menuRuleClass} />
                <p className={menuTitleClass}>{t("artifacts.filter.program")}</p>
                {listedPrograms.map((option) => {
                  const selected = filter.programs.includes(option.program);
                  return (
                    <button
                      key={option.program}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={selected}
                      data-testid="artifacts-filter-program"
                      data-value={option.program}
                      onClick={() => toggleProgram(option.program)}
                      className={`${menuItemClass} pl-2`}
                    >
                      <CheckLineIcon
                        className={`shrink-0 ${selected ? "text-ink" : "invisible"}`}
                      />
                      <span className="min-w-0 flex-1 truncate">{option.label}</span>
                      <span className="shrink-0 text-small tabular-nums text-ink-meta">
                        {formatCount(option.count, language)}
                      </span>
                    </button>
                  );
                })}
              </>
            )}
            {activeCount > 0 && (
              <>
                <div className={menuRuleClass} />
                <button
                  type="button"
                  role="menuitem"
                  data-testid="artifacts-filter-clear"
                  onClick={() => {
                    onChange(EMPTY_ARTIFACT_LIST_FILTER);
                    menu.close();
                  }}
                  className={`${menuItemClass} pl-2 text-ink-secondary`}
                >
                  <span className="min-w-0 flex-1 truncate">{t("artifacts.filter.clear")}</span>
                </button>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}

/** Active filter chips rendered under the toolbar when Kind or Program filters are active. */
export function ArtifactListFilterPills({
  pillsRef,
  filter,
  kindOptions,
  onChange,
}: {
  pillsRef: RefObject<HTMLDivElement | null>;
  filter: ArtifactListFilter;
  kindOptions: readonly ArtifactKindOption[];
  onChange: (next: ArtifactListFilter) => void;
}) {
  const t = useT();
  if (countArtifactListFilters(filter) === 0) return null;
  const kindValue = filter.kinds
    .map(
      (kind) =>
        kindOptions.find((option) => option.kind === kind)?.label ??
        artifactFilterKindLabel(kind, t),
    )
    .join(", ");
  const programValue = filter.programs.join(", ");

  return (
    <div
      ref={pillsRef}
      data-testid="artifacts-filter-pills"
      className="flex flex-wrap items-center gap-1.5"
    >
      {filter.kinds.length > 0 && (
        <FilterPill
          testId="artifacts-pill-kind"
          label={t("artifacts.column.kind")}
          value={kindValue}
          onClear={() => onChange({ ...filter, kinds: [] })}
        />
      )}
      {filter.programs.length > 0 && (
        <FilterPill
          testId="artifacts-pill-program"
          label={t("artifacts.filter.program")}
          value={programValue}
          onClear={() => onChange({ ...filter, programs: [] })}
        />
      )}
    </div>
  );
}

function FilterPill({
  testId,
  label,
  value,
  onClear,
}: {
  testId: string;
  label: string;
  value: string;
  onClear: () => void;
}) {
  const t = useT();
  return (
    <span
      data-testid={testId}
      className="inline-flex h-6 max-w-72 min-w-0 items-center gap-1 rounded-sm bg-chip pr-1 pl-2 text-small text-ink-secondary"
    >
      <span className="shrink-0 text-ink-meta">{label}:</span>
      <span className="min-w-0 truncate text-ink" title={value}>
        {value}
      </span>
      <button
        type="button"
        aria-label={t("artifacts.filter.remove", { filter: label })}
        title={t("artifacts.filter.remove", { filter: label })}
        onClick={onClear}
        className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-ink-meta hover:bg-hover hover:text-ink"
      >
        <CloseLineIcon />
      </button>
    </span>
  );
}
