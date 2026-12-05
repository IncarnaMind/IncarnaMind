import type { ReactNode } from "react";
import type { AiOutputKind, HandedFile } from "../../../../core/api";
import { useAiOutputsStore } from "../../aiOutputsStore";
import { useT } from "../../i18n";
import { ArtifactKindIcon } from "../icons";

/**
 * Shared reply card for everything an AI reply made or changed (Note, Canvas, Word file, handed
 * file): clicking the card opens the preview beside the conversation at that version; Open goes
 * to the real thing.
 */
export function ArtifactReplyCard({
  testId = "note-column-made",
  kind,
  fileKind,
  title,
  subtitle,
  subtitleTestId,
  outputId,
  version,
  disabled = false,
  onPreview,
  actions,
  footer,
  extraData,
}: {
  testId?: string;
  kind: AiOutputKind;
  fileKind?: HandedFile["kind"];
  title: string;
  subtitle?: string | null;
  subtitleTestId?: string;
  outputId?: string | null;
  version?: number | null;
  disabled?: boolean;
  onPreview?: () => void;
  actions?: ReactNode;
  footer?: ReactNode;
  extraData?: Record<string, string | undefined>;
}) {
  const t = useT();
  const current = useAiOutputsStore((state) => {
    if (!outputId || state.conversationPreview?.outputId !== outputId) return false;
    return version == null || state.conversationPreview.version === version;
  });
  const canPreview = !disabled && Boolean(onPreview);

  return (
    <div
      data-testid={testId}
      data-artifact-kind={kind}
      data-artifact-id={outputId || undefined}
      data-artifact-version={version ?? undefined}
      data-current={current ? "true" : undefined}
      data-clickable={canPreview ? "true" : undefined}
      data-disabled={disabled ? "true" : undefined}
      className="note-column-made-card"
      {...extraData}
    >
      <div className="note-column-made-row">
        <button
          type="button"
          data-testid={`${testId}-preview`}
          disabled={!canPreview}
          aria-label={t("noteColumn.made.previewLabel", { title })}
          onClick={() => {
            if (canPreview) onPreview?.();
          }}
          className="note-column-made-main"
        >
          <span className="note-column-made-icon" aria-hidden="true">
            <ArtifactKindIcon kind={kind} fileKind={fileKind} />
          </span>
          <span className="note-column-made-text">
            <span className="note-column-made-title" title={title}>
              {title}
            </span>
            {subtitle && (
              <span data-testid={subtitleTestId} className="note-column-made-kind">
                {subtitle}
              </span>
            )}
          </span>
        </button>
        {actions && <span className="note-column-saved-actions">{actions}</span>}
      </div>
      {footer}
    </div>
  );
}
