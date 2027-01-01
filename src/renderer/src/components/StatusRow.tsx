import type { ReactNode } from "react";
import { alreadyAddedLine, skippedNamesLine } from "../fileNoticeLines";
import { useLanguage, useT } from "../i18n";
import { useAppStore } from "../store";
import { CloseLineIcon } from "./icons";
import { useSkippedFilesDetails } from "./SkippedFilesLine";
import { rowActionButtonClass } from "./sidebarRows";

export const statusActionClass =
  "group inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded-md text-small text-ink-secondary focus-visible:outline-offset-0 aria-disabled:cursor-default aria-disabled:opacity-50";

export const statusActionPillClass =
  "inline-flex h-6 items-center rounded-md px-2 group-hover:bg-rule group-hover:text-ink";

/** In progress (a blue dot), waiting for the User or failed (amber), or for information (grey). */
export type StatusTone = "progress" | "waiting" | "error" | "info";

const dotTones: Record<StatusTone, string> = {
  progress: "bg-accent",
  waiting: "bg-attention",
  error: "bg-attention",
  info: "bg-ink-placeholder",
};

export interface SidebarStatusItem {
  testId: string;
  tone: StatusTone;
  /** What the row shows: short enough for one line. It gives way to `figure`. */
  short: string;
  /** How far along it is ("3/22 MB"): shown after `short`, never cut. */
  figure?: string;
  /** All of it: the tooltip, and what a screen reader reads. */
  full: string;
  /** `busy`: its work is under way, so the action shows it and takes no second press. */
  action?: { label: string; testId?: string; title?: string; busy?: boolean; run(): void };
  dismiss?: () => void;
  /** What the dismissing control says, where "Dismiss" isn't what it does. */
  dismissLabel?: string;
  /** It may take two lines, its action said after it, so nothing it names is cut off. */
  wraps?: boolean;
  /** A failed model download's Details or skipped files' rows: their toggle in the line, their panel under it. */
  details?: { toggle: ReactNode; panel: ReactNode };
}

/** Notices for files skipped or already in the Library during an add, shown in the sidebar or the hidden-sidebar pill. */
export function useAddFileNotices(): SidebarStatusItem[] {
  const t = useT();
  const language = useLanguage();
  const skipped = useAppStore((state) => state.skippedFiles);
  const alreadyAdded = useAppStore((state) => state.alreadyAdded);
  const dismissSkipped = useAppStore((state) => state.dismissSkippedFiles);
  const dismissAlreadyAdded = useAppStore((state) => state.dismissAlreadyAdded);
  const skippedDetails = useSkippedFilesDetails(skipped, "skipped-files");
  const notices: SidebarStatusItem[] = [];

  if (skipped.length > 0) {
    notices.push({
      testId: "skipped-files",
      tone: "waiting",
      short:
        skipped.length === 1
          ? t("skipped.count.one")
          : t("skipped.count.other", { count: skipped.length }),
      full: skippedNamesLine(skipped, language),
      wraps: true,
      details: skippedDetails,
      dismiss: dismissSkipped,
    });
  }

  if (alreadyAdded.length > 0) {
    notices.push({
      testId: "already-added",
      tone: "info",
      short:
        alreadyAdded.length === 1
          ? t("status.alreadyAdded.one")
          : t("status.alreadyAdded.other", { count: alreadyAdded.length }),
      full: alreadyAddedLine(t, language, alreadyAdded),
      dismiss: dismissAlreadyAdded,
    });
  }

  return notices;
}

export function StatusRow({
  status,
  children,
}: {
  status: SidebarStatusItem;
  children?: ReactNode;
}) {
  const t = useT();
  const { tone, short, figure, full, action, dismiss, details } = status;
  const wraps = status.wraps === true || details !== undefined;
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      data-testid={status.testId}
      title={full}
      className={`flex shrink-0 gap-2 pr-1 pl-2 text-ui leading-5 text-ink-meta ${
        wraps ? "min-h-7 items-start py-1" : "h-7 items-center"
      }`}
    >
      <span aria-hidden="true" className="flex h-5 w-4 shrink-0 items-center justify-center">
        <span
          className={`size-1.5 rounded-full ${dotTones[tone]} ${
            tone === "progress" ? "motion-safe:animate-pulse" : ""
          }`}
        />
      </span>
      {wraps ? (
        <span className="min-w-0 flex-1">
          <span aria-hidden="true" data-testid="status-label">
            {short}
          </span>
          {action && (
            <span className="whitespace-nowrap">
              <span aria-hidden="true"> · </span>
              <button
                type="button"
                data-testid={action.testId}
                title={action.title}
                onClick={action.run}
                aria-busy={action.busy || undefined}
                aria-disabled={action.busy || undefined}
                className="rounded-sm px-0.5 text-accent hover:text-accent-strong aria-disabled:cursor-default aria-disabled:opacity-50"
              >
                {action.label}
              </button>
            </span>
          )}
          {details && (
            <span className="whitespace-nowrap">
              <span aria-hidden="true"> · </span>
              {details.toggle}
            </span>
          )}
          {details?.panel}
        </span>
      ) : (
        <span aria-hidden="true" className="flex min-w-0 flex-1 items-center gap-1">
          <span data-testid="status-label" className="min-w-0 truncate">
            {figure ? `${short} ·` : short}
          </span>
          {figure && (
            <span data-testid="status-figure" className="shrink-0 tabular-nums">
              {figure}
            </span>
          )}
        </span>
      )}
      <span className="sr-only">{full}</span>
      {children}
      {action && !wraps && (
        <>
          <span aria-hidden="true" className="-mx-1 shrink-0">
            ·
          </span>
          <button
            type="button"
            data-testid={action.testId}
            title={action.title}
            onClick={action.run}
            aria-busy={action.busy || undefined}
            aria-disabled={action.busy || undefined}
            className={statusActionClass}
          >
            <span className={statusActionPillClass}>{action.label}</span>
          </button>
        </>
      )}
      {dismiss && (
        <button
          type="button"
          aria-label={status.dismissLabel ?? t("error.dismiss")}
          title={status.dismissLabel ?? t("error.dismiss")}
          onClick={dismiss}
          className={rowActionButtonClass}
        >
          <CloseLineIcon />
        </button>
      )}
    </div>
  );
}
