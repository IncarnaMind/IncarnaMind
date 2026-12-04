import { createPortal } from "react-dom";
import { errorDetails, errorLine } from "../errorDetails";
import { useDismissOnEscape } from "../escapeDismiss";
import { useLanguage, useT } from "../i18n";
import { useMeetings } from "../meetings";
import { type ErrorNotice as ErrorNoticeState, useNotices } from "../notices";
import { useAppStore } from "../store";
import { ProblemMark } from "./ProblemLine";
import { UnsavedNotices, useUnsavedShown } from "./UnsavedNotice";
import { buttonStyle } from "./ui";
import { useTopModal } from "./useModal";

/** Whether any visible tab currently shows a meeting footer with recording controls. */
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
 * header at the top right so they never cover the recording controls at any window width.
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
  const modal = useTopModal();
  const meetingFoot = useMeetingFootVisible();
  if (errors.length === 0 && !unsaved) return null;
  const position = !modal && meetingFoot ? "top-14 right-4" : "right-4 bottom-4";
  const list = (
    <div
      className={`fixed ${position} z-30 flex max-w-[min(24rem,calc(100vw-2rem))] flex-col gap-2`}
    >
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
