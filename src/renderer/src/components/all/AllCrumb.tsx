import { useAllView } from "../../allView";
import { useT } from "../../i18n";
import { ChevronRightLineIcon } from "../icons";

export function AllCrumb() {
  const t = useT();
  return (
    <span className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        data-testid="all-folder-clear"
        aria-label={t("all.filterSort.clear")}
        title={t("all.filterSort.clear")}
        onClick={() => useAllView.getState().clearFilters()}
        className="rounded-sm font-sans text-heading font-semibold text-ink-meta hover:text-ink"
      >
        {t("all.title")}
      </button>
      <ChevronRightLineIcon aria-hidden="true" className="shrink-0 text-ink-meta" />
    </span>
  );
}
