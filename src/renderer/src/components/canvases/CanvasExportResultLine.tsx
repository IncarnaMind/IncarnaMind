import { type RefObject, useEffect, useRef, useState } from "react";
import { nameInLine } from "../../../../shared/naming";
import {
  CANVAS_FORMAT_LABELS,
  type CanvasExportResult,
  exportCanvas,
  useCanvasExports,
} from "../../canvasExports";
import { core, files } from "../../core";
import { useDismissOnEscape } from "../../escapeDismiss";
import { unnamedSourcesPart } from "../../exportChecks";
import { showFileLabelKey } from "../../fileInfo";
import { useLanguage, useT } from "../../i18n";
import { enter } from "../../motion";
import {
  chooseOutputLocation,
  SAVED_OPEN_BUTTON,
  SAVED_SHOW_BUTTON,
  savedFolderLabel,
  showOutputLocationSetting,
  useSavedFileActions,
} from "../../outputFiles";
import { useHeld } from "../../useHeld";
import { CheckLineIcon, CloseLineIcon, ExportLineIcon } from "../icons";
import { PageFootToast } from "../PageFootToast";
import { type ProblemAction, ProblemLine } from "../ProblemLine";
import { SavedName, type SavedWithFile } from "../SavedFileName";
import { useTopModal } from "../useModal";

const SAVED_SHOWN_MS = 10_000;

/** Floating Saved / Exporting / Problem toast at the foot of a Canvas tab, matching Note exports. */
export function CanvasExportResultLine({ canvasId }: { canvasId: string }) {
  const modal = useTopModal();
  const result = useCanvasExports((state) =>
    state.result?.canvasId === canvasId ? state.result : null,
  );
  const dismiss = useCanvasExports((state) => state.dismiss);
  const line = useRef<HTMLDivElement>(null);
  const [stale] = useState(() =>
    result?.state === "saved" && Date.now() - result.at >= SAVED_SHOWN_MS ? result : null,
  );
  const expired = result !== null && result === stale;
  const shown = result !== null && !expired && modal === null;
  useEffect(() => {
    if (expired) dismiss();
    else if (shown && line.current) enter(line.current, { y: 8 });
  }, [expired, shown, dismiss]);
  if (!result || expired || modal !== null) return null;
  return (
    <PageFootToast shown={shown}>
      <div
        ref={line}
        data-testid="export-result"
        data-state={result.state}
        className="pointer-events-auto flex max-w-full min-w-0 items-start gap-2 rounded-lg bg-sheet py-2 pr-2 pl-3 font-sans shadow-popover"
      >
        <CanvasResultBody result={result} line={line} />
      </div>
    </PageFootToast>
  );
}

function CanvasResultBody({
  result,
  line,
}: {
  result: CanvasExportResult;
  line: RefObject<HTMLDivElement | null>;
}) {
  const t = useT();
  const language = useLanguage();
  const dismiss = useCanvasExports((state) => state.dismiss);
  const { problem: error, run } = useSavedFileActions(t);
  const held = useHeld(line, { focusHolds: true });
  useDismissOnEscape(result.state !== "saving", dismiss);

  useEffect(() => {
    if (result.state !== "saved" || error !== null || held) return;
    const timer = setTimeout(dismiss, SAVED_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [result.state, error, held, dismiss]);

  const retry = (first: () => Promise<boolean>) => {
    if (result.state === "saving") return;
    void exportCanvas(result.canvasId, result.format, {
      ...(result.tabId !== undefined && { tabId: result.tabId }),
      ...(result.version !== undefined && { version: result.version }),
      first,
    });
  };

  const fix = (): ProblemAction | undefined => {
    if (result.state === "failed" && !result.pageProblem) {
      return {
        label: t("export.changeLocation"),
        testId: "export-change-location",
        onClick: () => retry(async () => (await chooseOutputLocation()) !== null),
      };
    }
    if (result.state === "failed") {
      return {
        label: t("export.tryAgain"),
        testId: "export-try-again",
        onClick: () => retry(async () => true),
      };
    }
    if (result.state === "not-allowed") {
      const { linkedFolderId } = result;
      return {
        label: t("export.allow"),
        testId: "export-allow",
        onClick: () =>
          retry(async () => {
            await core.setLinkedFolderWriting(linkedFolderId, true);
            return true;
          }),
      };
    }
    return undefined;
  };

  const unnamed =
    result.state === "saved" ? unnamedSourcesPart(result.unnamedSources, t, language) : null;
  const withFile: SavedWithFile =
    result.state === "saved"
      ? [
          ...(result.enteredDataOmitted
            ? [
                {
                  testId: "export-entered-data-omitted",
                  text: t("canvas.export.enteredDataOmitted"),
                },
              ]
            : []),
          ...(result.clipped
            ? [{ testId: "export-clipped", text: t("canvas.export.clipped") }]
            : []),
          ...(unnamed ? [{ testId: "export-unnamed-sources", text: unnamed }] : []),
        ]
      : [];

  return (
    <>
      <div className="flex min-w-0 flex-col gap-0.5">
        {result.state === "saving" ? (
          <p
            role="status"
            data-testid="export-saving"
            className="flex items-center gap-2 py-1 text-ui leading-5 text-ink-meta"
          >
            <ExportLineIcon className="shrink-0" />
            {t("export.saving.line", { format: t(CANVAS_FORMAT_LABELS[result.format]) })}
          </p>
        ) : result.state === "saved" ? (
          <>
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
              <div
                role="status"
                data-testid="export-done"
                title={result.path}
                className={`flex min-w-0 items-start gap-2 text-ui leading-5 text-ink-secondary ${
                  withFile.length > 0 ? "grow basis-75" : ""
                }`}
              >
                <CheckLineIcon className="mt-0.5 shrink-0 text-ink" />
                <div className="min-w-0 grow">
                  <SavedName
                    name={nameInLine(result.name)}
                    withCsv={false}
                    folder={savedFolderLabel(result, t)}
                    withFile={withFile}
                  />
                </div>
              </div>
              <span className="flex shrink-0 gap-1">
                <button
                  type="button"
                  data-testid="export-open"
                  onClick={() => run(() => files.openSavedFile(result.path), "export.failed.open")}
                  className={SAVED_OPEN_BUTTON}
                >
                  {t("export.open")}
                </button>
                <button
                  type="button"
                  data-testid="export-show"
                  onClick={() => run(() => files.showSavedFile(result.path), "export.failed.show")}
                  className={SAVED_SHOW_BUTTON}
                >
                  {t(showFileLabelKey(navigator.platform))}
                </button>
                {result.defaulted && (
                  <button
                    type="button"
                    data-testid="export-change-folder"
                    onClick={showOutputLocationSetting}
                    className="h-7 rounded-md px-2.5 text-ui leading-5 text-ink-secondary hover:bg-hover hover:text-ink"
                  >
                    {t("export.changeFolder")}
                  </button>
                )}
              </span>
            </div>
            {error && <ProblemLine testId="export-problem">{error}</ProblemLine>}
          </>
        ) : (
          <ProblemLine testId="export-problem" action={fix()} className="py-1">
            {result.state === "not-allowed"
              ? t("export.failed.save", {
                  reason: t("export.failed.notAllowed", { folder: result.folder }),
                })
              : result.pageProblem
                ? result.message
                : t("export.failed.save", { reason: result.message })}
          </ProblemLine>
        )}
      </div>
      {result.state !== "saving" && (
        <button
          type="button"
          data-testid="export-dismiss"
          aria-label={t("export.dismiss")}
          title={t("export.dismiss")}
          onClick={dismiss}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-ink-meta hover:bg-hover hover:text-ink"
        >
          <CloseLineIcon />
        </button>
      )}
    </>
  );
}
