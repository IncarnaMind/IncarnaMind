import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { errorDetails, errorLine } from "../errorDetails";
import { useDismissOnEscape } from "../escapeDismiss";
import { useLanguage, useT } from "../i18n";
import { useMeetings } from "../meetings";
import { type ErrorNotice as ErrorNoticeState, useNotices } from "../notices";
import { useAppStore } from "../store";
import { LibraryDamageNotice, useLibraryDamageShown } from "./LibraryDamageNotice";
import { ProblemMark } from "./ProblemLine";
import { UnsavedNotices, useUnsavedShown } from "./UnsavedNotice";
import { buttonStyle } from "./ui";
import { useTopModal } from "./useModal";

const TAB_BAND_PX = 44;

function useMeetingFootVisible(): boolean {
  const layout = useAppStore((state) => state.layout);
  const meetings = useMeetings((state) => state.meetings);
  if (!layout) return false;
  const openMindIds = new Set<string>();
  for (const group of layout.groups) {
    const active = group.tabs.find((tab) => tab.id === group.activeTabId);
    if (active?.item.kind === "mind") openMindIds.add(active.item.mindId);
  }
  return meetings.some(
    (each) => each.kind === "meeting" && each.status !== "ready" && openMindIds.has(each.mindId),
  );
}

/**
 * What failed where the action had no line of its own, in plain words, bottom right (DESIGN.md,
 * Problems). When a meeting footer is visible (outside a modal), notices move below the pane
 * header at the top right and reserve clearance so neither the recording controls nor an open
 * Transcript sheet header is covered.
 * Each stays until the User dismisses it, with its button or Esc: it never goes by
 * itself, as an error the User didn't read would be lost. What was said, what was being done and
 * what to do are one click away under Details, in plain words. Nothing here shows Electron's
 * wrapping, a stack, or the name of a method or class.
 *
 * With a modal dialog open (Settings, say), they are drawn inside it: it makes all else inert, so
 * a notice outside would be hidden or unclickable (#754).
 */
export function ErrorNotices() {
  const errors = useNotices((state) => state.errors);
  const unsaved = useUnsavedShown();
  const damaged = useLibraryDamageShown();
  const modal = useTopModal();
  const meetingFoot = useMeetingFootVisible();
  const container = useRef<HTMLDivElement>(null);
  const visible = errors.length > 0 || unsaved || damaged;
  const topDocked = visible && !modal && meetingFoot;

  useLayoutEffect(() => {
    const root = document.documentElement;
    const element = container.current;
    if (!topDocked || !element) {
      root.style.removeProperty("--meeting-notice-clear");
      return;
    }
    const update = () => {
      const clear = Math.max(
        0,
        Math.ceil(element.getBoundingClientRect().bottom - TAB_BAND_PX + 8),
      );
      root.style.setProperty("--meeting-notice-clear", `${clear}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--meeting-notice-clear");
    };
  }, [topDocked]);

  if (!visible) return null;
  const position = topDocked ? "top-14 right-4" : "right-4 bottom-4";
  const list = (
    <div
      ref={container}
      className={`fixed ${position} z-30 flex max-w-[min(24rem,calc(100vw-2rem))] flex-col gap-2`}
    >
      <LibraryDamageNotice />
      <UnsavedNotices />
      {errors.map((notice) => (
        <Notice key={notice.id} notice={notice} />
      ))}
    </div>
  );
  return modal ? createPortal(list, modal) : list;
}

function Notice({ notice }: { notice: ErrorNoticeState }) {
  const t = useT();
  const language = useLanguage();
  const dismiss = () => useNotices.getState().dismissError(notice.id);
  useDismissOnEscape(true, dismiss);
  const line = errorLine(t, notice);
  return (
    <div
      role="alert"
      data-testid="error-notice"
      className="flex items-start gap-3 rounded-lg bg-sheet py-2.5 pr-2.5 pl-4 text-ui leading-5 text-ink shadow-popover"
    >
      <ProblemMark className="mt-2 -mr-1.5" />
      <div className="min-w-0 flex-1 py-1">
        {/* A long one is cut here and kept whole under Details. */}
        <p data-testid="error-notice-message" title={line} className="line-clamp-4 break-words">
          {line}
        </p>
        <details data-testid="error-notice-details" className="mt-1 text-ink-meta">
          <summary className="w-fit cursor-default rounded-sm">{t("error.details")}</summary>
          <p className="mt-1 max-h-40 overflow-y-auto break-words whitespace-pre-wrap">
            {errorDetails(t, language, notice).join("\n")}
          </p>
        </details>
      </div>
      {notice.action && (
        <button
          type="button"
          data-testid="error-notice-action"
          onClick={() => {
            const { action } = notice;
            dismiss();
            Promise.resolve(action?.run()).catch((error: unknown) =>
              useNotices.getState().showError(error),
            );
          }}
          className={buttonStyle("secondary", "sm")}
        >
          {notice.action.label(t)}
        </button>
      )}
      <button
        type="button"
        data-testid="error-notice-dismiss"
        onClick={dismiss}
        className={buttonStyle("ghost", "sm")}
      >
        {t("error.dismiss")}
      </button>
    </div>
  );
}
