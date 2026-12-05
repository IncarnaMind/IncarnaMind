import { type ReactNode, useState } from "react";
import type { Document } from "../../../core/api";
import { commands } from "../commands/registry";
import { core } from "../core";
import { canOpenFix, documentFix } from "../documentFix";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { ViewerMessage } from "../viewer/ViewerMessage";
import { actionParts, MetaLine } from "./MetaLine";
import type { ProblemAction } from "./ProblemLine";
import { useOfficeConverter } from "./SkippedFilesLine";

/**
 * A Document that needs attention, in one place (#763): why in plain words,
 * then its next step. The Library row and the viewer both show this, so their
 * words and buttons cannot disagree; `fallback` shows when it has no fix.
 */
export function DocumentFix({
  document,
  fallback = null,
  view = false,
  message,
  reload,
}: {
  document: Document;
  fallback?: ReactNode;
  /** The viewer's line, with the reader's own message on hover: not the Library's row. */
  view?: boolean;
  message?: string;
  /** Opens the file again in place, for a view that keeps its own copy of it. */
  reload?: () => void;
}) {
  const t = useT();
  const fix = documentFix(document);
  const [converting, setConverting] = useState(false);
  const [convertFailed, setConvertFailed] = useState(false);
  // An older Office file under a newer one's name converts as a skipped one does (#4032).
  const canConvert = fix?.convert !== undefined && document.fileStatus === "available";
  const convertible = useOfficeConverter(canConvert) && canConvert;
  if (!fix) return <>{fallback}</>;
  const convert = async () => {
    if (converting) return;
    setConverting(true);
    setConvertFailed(false);
    try {
      const result = await core.convertWithOffice(document.path);
      if (result.outcome !== "added") setConvertFailed(true);
    } catch (error) {
      setConvertFailed(true);
      useAppStore.getState().reportError(error);
    } finally {
      setConverting(false);
    }
  };
  const reason =
    convertible && fix.convert
      ? t("skipped.next.convert", { ext: `.${fix.convert}` })
      : t(fix.reason, fix.params);
  const open = () =>
    void commands
      .run("document.openExternally", {
        focus: { kind: "document", id: document.id },
        surface: view ? "viewer" : "library",
      })
      .catch(useAppStore.getState().reportError);
  const retry = () => {
    if (fix.retry === "print") {
      open();
      return;
    }
    reload?.();
    void useAppStore.getState().retryDocument(document.id);
  };
  const actions: ProblemAction[] = [];
  if (convertible) {
    actions.push({
      label: t(converting ? "skipped.converting" : "skipped.convert"),
      testId: view ? "viewer-fix-convert" : "library-fix-convert",
      disabled: converting,
      onClick: () => void convert(),
    });
  }
  if (canOpenFix(document)) {
    actions.push({
      label: t("library.fix.open"),
      testId: view ? "viewer-fix-open" : "library-fix-open",
      onClick: open,
    });
  }
  if (fix.retry) {
    actions.push({
      label: t(
        fix.retry === "readAgain"
          ? "library.fix.readAgain"
          : fix.retry === "print"
            ? "documents.printToPdfAction"
            : "library.fix.retry",
      ),
      testId: view
        ? fix.retry === "print"
          ? "viewer-fix-print"
          : "viewer-retry"
        : fix.retry === "print"
          ? "library-fix-print"
          : "library-fix-retry",
      onClick: retry,
    });
  }
  const failedLine = convertFailed && (
    <span data-testid="library-fix-convert-failed">{t("skipped.convert.failed")}</span>
  );
  if (view) {
    return (
      <ViewerMessage tone="error" action={actions[0]} also={actions[1]}>
        <span title={message || undefined}>{reason}</span>
        {failedLine && <> {failedLine}</>}
      </ViewerMessage>
    );
  }
  const showDot = document.status === "failed" && document.failure?.reason !== "pages-unread";
  return (
    <div data-testid="library-fix" className="pl-6 text-ui leading-5 text-ink-meta">
      <p data-testid="library-fix-reason">
        {showDot && (
          <span
            aria-hidden="true"
            className="mr-1.5 mb-px inline-block size-1.5 rounded-full bg-attention align-middle"
          />
        )}
        {reason}
      </p>
      {failedLine && <p>{failedLine}</p>}
      {actions.length > 0 && (
        <MetaLine
          parts={actionParts(
            actions.map((action) => (
              <button
                key={action.testId}
                type="button"
                data-testid={action.testId}
                onClick={action.onClick}
                disabled={action.disabled}
                className="shrink-0 rounded-sm text-ui text-ink-secondary hover:text-ink hover:underline disabled:opacity-50 disabled:hover:no-underline"
              >
                {action.label}
              </button>
            )),
          )}
        />
      )}
    </div>
  );
}
