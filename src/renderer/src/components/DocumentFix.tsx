import { type ReactNode, useState } from "react";
import type { Document } from "../../../core/api";
import { commands } from "../commands/registry";
import { core } from "../core";
import { canOpenFix, documentFix, fixReason } from "../documentFix";
import { useT } from "../i18n";
import { useAppStore } from "../store";
import { ViewerMessage } from "../viewer/ViewerMessage";
import type { ProblemAction } from "./ProblemLine";
import { useOfficeConverter } from "./SkippedFilesLine";

/**
 * A Document that needs attention, in its viewer (#763): why in plain words, with the reader's
 * own message on hover, then its next step; `fallback` shows when it has no fix.
 */
export function DocumentFix({
  document,
  fallback = null,
  message,
  reload,
}: {
  document: Document;
  fallback?: ReactNode;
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
      if (result.outcome === "added") {
        await useAppStore
          .getState()
          .openDocument({ documentId: result.document.id }, { as: "here" });
      } else setConvertFailed(true);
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
      : fixReason(fix, t);
  const open = () =>
    void commands
      .run("document.openExternally", {
        focus: { kind: "document", id: document.id },
        surface: "viewer",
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
      testId: "viewer-fix-convert",
      disabled: converting,
      onClick: () => void convert(),
    });
  }
  if (canOpenFix(document)) {
    actions.push({
      label: t("library.fix.open"),
      testId: "viewer-fix-open",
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
      testId: fix.retry === "print" ? "viewer-fix-print" : "viewer-retry",
      onClick: retry,
    });
  }
  const failedLine = convertFailed && (
    <span data-testid="library-fix-convert-failed">{t("skipped.convert.failed")}</span>
  );
  return (
    <ViewerMessage tone="error" action={actions[0]} also={actions[1]}>
      <span title={message || undefined}>{reason}</span>
      {failedLine && <> {failedLine}</>}
    </ViewerMessage>
  );
}
