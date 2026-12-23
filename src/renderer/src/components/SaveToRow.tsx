import { useEffect, useState } from "react";
import type { OutputSettings } from "../../../core/api";
import { core } from "../core";
import { errorMessage } from "../errors";
import { useT } from "../i18n";
import { chooseOutputLocation, outputFolderLabel } from "../outputFiles";
import { useAppStore } from "../store";
import { exportRowClass } from "./ExportSheet";
import { ProblemLine } from "./ProblemLine";
import { buttonClass } from "./ui";

/**
 * Where exports go: the Output location, Documents › IncarnaMind until the User picks another, and
 * how to change it. `newFolder` names the folder an export makes in it, once known.
 */
export function SaveToRow({
  newFolder,
  onChanged,
}: {
  newFolder?: string | null;
  onChanged?(): void;
}) {
  const t = useT();
  const [output, setOutput] = useState<OutputSettings | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    core.getOutputSettings().then(
      (found) => {
        if (current) setOutput(found);
      },
      (error: unknown) => useAppStore.getState().reportError(error),
    );
    return () => {
      current = false;
    };
  }, []);
  const change = async () => {
    setProblem(null);
    try {
      const next = await chooseOutputLocation();
      if (!next) return;
      setOutput(next);
      onChanged?.();
    } catch (failure) {
      setProblem(errorMessage(failure, t));
    }
  };
  const location = output ? (output.location ?? output.suggested) : null;
  return (
    <div className="flex flex-col gap-1 py-2">
      <div className={exportRowClass}>
        <div className="flex min-w-0 flex-col">
          <span className="text-ui text-ink">{t("export.saveTo")}</span>
          <span
            data-testid="export-save-to"
            title={location ?? undefined}
            className="truncate text-ui leading-5 text-ink-meta"
          >
            {output === null || location === null || newFolder === null
              ? "…"
              : [outputFolderLabel(location, output.suggested, t), newFolder]
                  .filter(Boolean)
                  .join(" › ")}
          </span>
        </div>
        <button
          type="button"
          data-testid="export-save-to-change"
          onClick={() => void change()}
          className={buttonClass}
        >
          {t("outputLocation.change")}
        </button>
      </div>
      {problem && (
        <ProblemLine testId="export-save-to-problem">
          {t("outputLocation.failed", { reason: problem })}
        </ProblemLine>
      )}
    </div>
  );
}
