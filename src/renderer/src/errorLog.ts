import type { RendererErrorReport } from "../../shared/bridge";
import { MAX_NOTE_ASK_CHARS } from "../../shared/noteAsk";
import type { PanelName } from "../../shared/panels";
import { isNoAskableAgentKey } from "./askNoneNotice";
import { files, wasAskedError } from "./core";
import { describeError } from "./errors";
import { type ErrorNotice, useNotices } from "./notices";

/** Chromium's notice that layout took two passes: harmless, and frequent. */
const RESIZE_OBSERVER_NOTICE = /^ResizeObserver loop/;

function report(
  kind: RendererErrorReport["kind"],
  reason: unknown,
  panel?: Pick<RendererErrorReport, "panel" | "componentStack">,
  step?: string,
): void {
  const error = reason instanceof Error ? reason : null;
  const raw = error ? error.message : typeof reason === "string" ? reason : "";
  if (RESIZE_OBSERVER_NOTICE.test(raw)) return;
  const message = step ? (raw ? `${step}: ${raw}` : step) : raw;
  try {
    files.logError({
      kind,
      name: error?.name ?? typeof reason,
      message,
      stack: error?.stack ?? "",
      ...panel,
    });
  } catch {
    // The log is a help, never a reason for another error.
  }
}

export const logCaught = (reason: unknown, step?: string): void =>
  report("error", reason, undefined, step);

/** An error a panel's boundary caught while it drew, with the components it was drawing. */
export const logPanelFailure = (panel: PanelName, reason: unknown, componentStack: string): void =>
  report("error", reason, { panel, componentStack });

/** Expected User-input refusals: shown where they happened, never logged as uncaught window errors (#822). */
const PROGRAM_OR_SELECTION_REFUSAL_KEYS: ReadonlySet<string> = new Set([
  "error.noteAsk.documentNotShared",
  "error.noteAsk.quoteUnverifiable",
  "error.noteAsk.tooMuchForProgram",
  "error.noteAsk.fixAllTooMuchForProgram",
  "error.noteAsk.typedInProposal",
  "error.agent.selectionTooLong",
]);

const FORMATTED_MAX_NOTE_ASK_CHARS = new Intl.NumberFormat("en").format(MAX_NOTE_ASK_CHARS);

function isExpectedUserRefusal(notice: ErrorNotice): boolean {
  if (!notice.wording) return false;
  if (notice.wording.key === "error.calendar.localMode") return true;
  if (notice.call === null && !notice.programError && isNoAskableAgentKey(notice.wording.key)) {
    return true;
  }
  if (!notice.directInvalidInput) return false;
  if (notice.wording.key === "error.noteAsk.tooLong") {
    return (
      notice.wording.values?.max === MAX_NOTE_ASK_CHARS ||
      notice.wording.values?.max === FORMATTED_MAX_NOTE_ASK_CHARS
    );
  }
  return PROGRAM_OR_SELECTION_REFUSAL_KEYS.has(notice.wording.key);
}

/**
 * Sends errors nothing in the window caught to the log in the data folder.
 * The main process scrubs them of the User's content before writing them.
 */
export function installErrorLog(): void {
  window.addEventListener("error", (event) => report("error", event.error ?? event.message));
  window.addEventListener("unhandledrejection", (event) => {
    const { className } = describeError(event.reason);
    if (
      wasAskedError(event.reason) &&
      className !== "AbortError" &&
      className !== "FileWriteCancelledError"
    ) {
      useNotices.getState().showError(event.reason);
      return;
    }
    report("rejection", event.reason);
  });
  // A notice's Details are plain words, so the technical text of what it says goes to the log.
  useNotices.subscribe((state, before) => {
    for (const notice of state.errors) {
      if (before.errors.includes(notice)) continue;
      if (isExpectedUserRefusal(notice)) continue;
      report("error", new Error(notice.log));
    }
  });
}
