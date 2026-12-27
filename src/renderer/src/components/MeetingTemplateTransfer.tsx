import { useState } from "react";
import {
  SKILL_LIMITS,
  type Skill,
  type SkillImportError,
  type SkillImportPreview,
} from "../../../core/api";
import { core, files } from "../core";
import { errorMessage } from "../errors";
import { showFileLabelKey } from "../fileInfo";
import { useT } from "../i18n";
import { savedFolderLabel } from "../outputFiles";
import { formatSize, skillTitle } from "../skills";
import { useAppStore } from "../store";
import { ProblemLine, ProblemMark } from "./ProblemLine";
import { errorTextClass, ghostButtonClass, noticeClass, primaryButtonClass } from "./ui";

/** How the last Export as zip went. */
export type TemplateExported =
  | { kind: "saved"; name: string; path: string; folder: string; inDefaultFolder: boolean }
  | { kind: "not-allowed"; skill: Skill; linkedFolderId: string; folder: string }
  | { kind: "failed"; message: string };

/** Where the zip went, with a way to see it there; or why it didn't, with the one thing that helps. */
export function TemplateExportStatus({
  exported,
  onExport,
}: {
  exported: TemplateExported;
  onExport(skill: Skill): void;
}) {
  const t = useT();
  const [problem, setProblem] = useState<string | null>(null);
  if (exported.kind === "saved") {
    return (
      <ProblemLine
        role="status"
        testId="skill-export-done"
        title={exported.path}
        action={{
          label: t(showFileLabelKey(navigator.platform)),
          testId: "skill-export-show",
          onClick: () =>
            void files.showSavedFile(exported.path).catch(useAppStore.getState().reportError),
        }}
      >
        {t("skills.settings.exported", {
          name: exported.name,
          folder: savedFolderLabel(exported, t),
        })}
      </ProblemLine>
    );
  }
  if (exported.kind === "not-allowed") {
    const { linkedFolderId, skill } = exported;
    return (
      <ProblemLine
        testId="skill-export-problem"
        action={{
          label: t("skills.settings.exportAllow"),
          onClick: () =>
            void core.setLinkedFolderWriting(linkedFolderId, true).then(
              () => onExport(skill),
              (error: unknown) => setProblem(errorMessage(error, t)),
            ),
        }}
      >
        {t("skills.settings.exportFailed", {
          reason: problem ?? t("skills.settings.exportNotAllowed", { folder: exported.folder }),
        })}
      </ProblemLine>
    );
  }
  return (
    <ProblemLine testId="skill-export-problem">
      {t("skills.settings.exportFailed", { reason: exported.message })}
    </ProblemLine>
  );
}

export function TemplatePreview({
  preview,
  importing,
  onImport,
  onCancel,
}: {
  preview: SkillImportPreview;
  importing: boolean;
  onImport(): void;
  onCancel(): void;
}) {
  const t = useT();
  const size = formatSize(preview.totalBytes, t);
  return (
    <div
      data-testid="skill-preview"
      className="flex flex-col gap-3 rounded-lg border border-rule bg-sheet p-4 text-ui text-ink"
    >
      <p className="text-small text-ink-meta">{t("skills.preview.title")}</p>
      <div className="flex flex-col gap-0.5">
        <p data-testid="skill-preview-name" className="text-ui text-ink">
          {skillTitle(preview.name, t)}
        </p>
        <p data-testid="skill-preview-description" className="text-ui leading-5 text-ink-secondary">
          {preview.description}
        </p>
        {preview.license && (
          <p className="text-small leading-[18px] text-ink-meta">
            {t("skills.preview.license", { license: preview.license })}
          </p>
        )}
        {preview.compatibility && (
          <p className="text-small leading-[18px] text-ink-meta">
            {t("skills.preview.compatibility", { compatibility: preview.compatibility })}
          </p>
        )}
      </div>
      {preview.replaces && (
        <p data-testid="skill-preview-replaces" className={noticeClass}>
          {t("skills.preview.replaces", { name: skillTitle(preview.replaces.name, t) })}
        </p>
      )}
      <details>
        <summary className="cursor-pointer text-ui leading-5 text-ink-secondary select-none hover:text-ink">
          {preview.files.length === 1
            ? t("skills.preview.files.one", { size })
            : t("skills.preview.files", { count: preview.files.length, size })}
        </summary>
        <ul className="mt-1 max-h-40 overflow-y-auto font-mono text-small leading-5 text-ink-secondary">
          {preview.files.map((file) => (
            <li key={file.path} data-testid="skill-preview-file" className="flex gap-2">
              <span className="truncate">{file.path}</span>
              <span className="shrink-0 text-ink-meta">{formatSize(file.size, t)}</span>
            </li>
          ))}
        </ul>
      </details>
      <div className="flex gap-2">
        <button
          type="button"
          data-testid="skill-import-confirm"
          disabled={importing}
          onClick={onImport}
          className={primaryButtonClass}
        >
          {importing ? t("skills.preview.importing") : t("skills.preview.import")}
        </button>
        <button type="button" disabled={importing} onClick={onCancel} className={ghostButtonClass}>
          {t("skills.preview.cancel")}
        </button>
      </div>
    </div>
  );
}

export function TemplateImportError({ error }: { error: SkillImportError | string }) {
  const t = useT();
  if (typeof error === "string") {
    return (
      <p role="alert" data-testid="skill-import-error" className={errorTextClass}>
        <ProblemMark />
        {t("error.action", { message: error })}
      </p>
    );
  }
  const path = error.path ?? "";
  const message =
    error.kind === "too-large"
      ? t("skills.error.too-large", {
          size: formatSize(SKILL_LIMITS.maxBytes, t),
          instructions: formatSize(SKILL_LIMITS.maxInstructionsBytes, t),
        })
      : error.kind === "too-many-files"
        ? t("skills.error.too-many-files", { count: SKILL_LIMITS.maxFiles })
        : t(`skills.error.${error.kind}`, { path });
  return (
    <div
      role="alert"
      data-testid="skill-import-error"
      data-kind={error.kind}
      className="flex flex-col gap-1 text-ui leading-5 text-ink"
    >
      <p>
        <ProblemMark />
        {message}
      </p>
      <details className="text-small text-ink-meta">
        <summary className="cursor-pointer">{t("skills.error.details")}</summary>
        <p className="mt-1 break-words">{error.message}</p>
      </details>
    </div>
  );
}
