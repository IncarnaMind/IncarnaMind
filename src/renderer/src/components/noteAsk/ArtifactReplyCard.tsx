import type { ReactNode } from "react";
import type { AiOutputKind, HandedFile } from "../../../../core/api";
import { ArtifactKindIcon } from "../icons";

/**
 * Shared reply card for everything an AI reply made or changed (Note, Canvas, Word file, handed
 * file): pressing it goes to the thing itself in its tab.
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
  onPress,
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
  onPress?: () => void;
  actions?: ReactNode;
  footer?: ReactNode;
  extraData?: Record<string, string | undefined>;
}) {
  const canPress = !disabled && Boolean(onPress);

  return (
    <div
      data-testid={testId}
      data-artifact-kind={kind}
      data-artifact-id={outputId || undefined}
      data-artifact-version={version ?? undefined}
      data-clickable={canPress ? "true" : undefined}
      data-disabled={disabled ? "true" : undefined}
      className="note-column-made-card"
      {...extraData}
    >
      <div className="note-column-made-row">
        <button
          type="button"
          data-testid={`${testId}-main`}
          disabled={!canPress}
          onClick={onPress}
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
