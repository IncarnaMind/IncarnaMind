// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import type { MessageKey } from "../../../../shared/i18n";
import { useT } from "../../i18n";
import type { ArtifactListSort, ArtifactListSortField } from "./artifact-list-view";
import {
  ARTIFACTS_TABLE_GRID_CLASS,
  ARTIFACTS_TABLE_WIDE_ONLY_CLASS,
} from "./artifacts-table-layout";

const COLUMNS: readonly {
  field: ArtifactListSortField | null;
  labelKey: MessageKey;
  wideOnly?: boolean;
}[] = [
  { field: "name", labelKey: "artifacts.column.name" },
  { field: "kind", labelKey: "artifacts.column.kind", wideOnly: true },
  { field: "program", labelKey: "artifacts.column.madeBy", wideOnly: true },
  { field: null, labelKey: "artifacts.column.conversation", wideOnly: true },
  { field: "when", labelKey: "artifacts.column.when" },
];

export function ArtifactListTableHeader({
  sort,
  onSort,
}: {
  sort: ArtifactListSort;
  onSort: (field: ArtifactListSortField) => void;
}) {
  const t = useT();
  return (
    <div
      data-testid="artifacts-table-header"
      className={`sticky top-0 z-20 h-8 items-center gap-3 border-b border-rule bg-frame px-6 text-small font-medium text-ink-meta @max-[48rem]/artifacts-list:px-4 ${ARTIFACTS_TABLE_GRID_CLASS}`}
    >
      {COLUMNS.map((column) => {
        const { field } = column;
        const label = t(column.labelKey);
        const active = field !== null && sort.field === field;
        const arrow = active ? (sort.direction === "asc" ? " ↑" : " ↓") : "";
        return (
          <span
            key={column.labelKey}
            className={`min-w-0 truncate ${column.wideOnly ? ARTIFACTS_TABLE_WIDE_ONLY_CLASS : ""}`}
          >
            {field ? (
              <button
                type="button"
                data-testid={`artifacts-sort-${field}`}
                data-sort-dir={active ? sort.direction : undefined}
                aria-pressed={active}
                onClick={() => onSort(field)}
                className="inline-flex max-w-full items-center gap-1 rounded-sm text-left text-small font-medium text-ink-meta hover:text-ink"
              >
                <span className="truncate">{label}</span>
                {arrow && <span aria-hidden="true">{arrow}</span>}
              </button>
            ) : (
              <span>{label}</span>
            )}
          </span>
        );
      })}
      <span className="sr-only">{t("artifacts.column.actions")}</span>
    </div>
  );
}
