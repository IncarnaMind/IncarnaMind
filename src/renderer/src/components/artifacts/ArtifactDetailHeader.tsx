// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import type { RefObject } from "react";
import type { AiOutput } from "../../../../core/api";
import { useLanguage, useT } from "../../i18n";
import { CloseLineIcon, ConversationLineIcon } from "../icons";
import { iconButtonClass } from "../ui";
import { ArtifactActions } from "./ArtifactActions";
import {
  artifactKindLabel,
  artifactMadeByLabel,
  artifactName,
  formatArtifactFullWhen,
} from "./artifact-display-labels";

export function ArtifactDetailHeader({
  item,
  closeRef,
  onClose,
}: {
  item: AiOutput;
  closeRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const t = useT();
  const language = useLanguage();
  const name = artifactName(item, t);
  const kindLabel = artifactKindLabel(item, t);
  const madeBy = artifactMadeByLabel(item, t);
  const when = formatArtifactFullWhen(item.createdAt, language);
  const conversationTitle = item.conversation?.title || null;

  return (
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-rule bg-sheet px-5 py-3.5">
      <div className="min-w-40 flex-1 space-y-1">
        <div className="flex min-w-0 items-center gap-2">
          <h2
            data-testid="artifact-drawer-title"
            title={name}
            className="min-w-0 truncate font-sans text-heading font-semibold text-ink"
          >
            {name}
          </h2>
          {item.deleted && (
            <span
              data-testid="artifact-drawer-deleted-badge"
              className="shrink-0 rounded-sm bg-chip px-1.5 text-small text-ink-meta"
            >
              {t("artifacts.deleted.badge")}
            </span>
          )}
        </div>
        <p
          data-testid="artifact-drawer-meta"
          className="truncate text-small text-ink-meta"
          title={[kindLabel, madeBy, when].filter(Boolean).join(" · ")}
        >
          {[kindLabel, madeBy, when].filter(Boolean).join(" · ")}
        </p>
        {conversationTitle && (
          <p
            data-testid="artifact-drawer-conversation"
            title={conversationTitle}
            className="flex min-w-0 items-center gap-1.5 text-small text-ink-secondary"
          >
            <ConversationLineIcon className="shrink-0 text-ink-meta" />
            <span className="min-w-0 truncate">{conversationTitle}</span>
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {(item.kind === "note" || item.kind === "canvas") && (
          <ArtifactActions item={item} onOpened={onClose} />
        )}
        <button
          ref={closeRef}
          type="button"
          data-testid="artifact-drawer-close"
          onClick={onClose}
          aria-label={t("artifacts.drawer.close")}
          title={t("artifacts.drawer.close")}
          className={iconButtonClass}
        >
          <CloseLineIcon />
        </button>
      </div>
    </header>
  );
}
