import { useEffect, useRef } from "react";
import { ChevronLeftLineIcon, ChevronRightLineIcon } from "../components/icons";
import { useT } from "../i18n";
import type { CitationRun } from "./peek";

const STEP_CLASS =
  "inline-flex size-6 items-center justify-center rounded-sm text-ink-secondary transition-colors hover:bg-hover hover:text-ink disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-ink-secondary";

/** The cards of Citations side by side whose words were pressed (#4155): this one's place, and the way to the others. */
export function CitationRunPager({ run }: { run: CitationRun }) {
  const t = useT();
  const previous = useRef<HTMLButtonElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  // The card a step showed takes the focus where the step was pressed, or the other step at an end.
  useEffect(() => {
    if (run.came === undefined) return;
    const ahead = run.came === 1 ? run.at < run.total : run.at <= 1;
    (ahead ? next : previous).current?.focus();
  }, [run]);
  return (
    <div data-testid="citation-run" className="citation-run flex items-center justify-end">
      <button
        ref={previous}
        type="button"
        data-testid="citation-run-previous"
        disabled={run.at <= 1}
        onClick={() => run.go(-1)}
        aria-label={t("citation.run.previous")}
        title={t("citation.run.previous")}
        className={STEP_CLASS}
      >
        <ChevronLeftLineIcon />
      </button>
      <span
        data-testid="citation-run-count"
        className="px-1.5 text-small tabular-nums text-ink-secondary select-none"
      >
        {t("citation.run.count", { at: run.at, total: run.total })}
      </span>
      <button
        ref={next}
        type="button"
        data-testid="citation-run-next"
        disabled={run.at >= run.total}
        onClick={() => run.go(1)}
        aria-label={t("citation.run.next")}
        title={t("citation.run.next")}
        className={STEP_CLASS}
      >
        <ChevronRightLineIcon />
      </button>
    </div>
  );
}
