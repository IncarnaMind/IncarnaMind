// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import type { RefObject } from "react";
import type { AiOutput, AiOutputVersion } from "../../../../core/api";
import { useLanguage, useT } from "../../i18n";
import {
  ChevronLeftLineIcon,
  ChevronRightLineIcon,
  CloseLineIcon,
  ConversationLineIcon,
} from "../icons";
import { iconButtonClass } from "../ui";
import { ArtifactActions } from "./ArtifactActions";
import {
  artifactKindLabel,
  artifactMadeByLabel,
  artifactVersionName,
  formatArtifactFullWhen,
} from "./artifact-display-labels";

export function ArtifactDetailHeader({
  item,
  version,
  totalVersions,
  onSelectVersion,
  closeRef,
  onClose,
}: {
  item: AiOutput;
  version: AiOutputVersion | null;
  totalVersions: number;
  onSelectVersion: (next: number) => void;
  closeRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const t = useT();
  const language = useLanguage();
  const name = artifactVersionName(item, version, t);
  const kindLabel = artifactKindLabel(item, t);
  const madeBy = artifactMadeByLabel(version ?? item, t);
  const when = formatArtifactFullWhen(version?.createdAt ?? item.createdAt, language);
  const conversationTitle = version?.conversation?.title || item.conversation?.title || null;
  const currentVersion = version?.version ?? totalVersions;
  const metaLine = [kindLabel, madeBy, when].filter(Boolean).join(" · ");

  return (
    <header className="flex flex-col gap-1.5 border-b border-rule bg-sheet px-5 py-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 pt-0.5">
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
        <div className="flex shrink-0 items-center gap-2">
          {(item.kind === "note" || item.kind === "canvas") && (
            <ArtifactActions item={item} version={version} onOpened={onClose} />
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
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <p
          data-testid="artifact-drawer-meta"
          className="min-w-0 flex-1 truncate text-small text-ink-meta"
          title={metaLine}
        >
          {metaLine}
        </p>
        {totalVersions > 1 && (
          <div
            data-testid="artifact-version-switcher"
            className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-rule bg-frame px-1 py-0.5"
          >
            <button
              type="button"
              data-testid="artifact-version-prev"
              disabled={currentVersion <= 1}
              onClick={() => onSelectVersion(currentVersion - 1)}
              aria-label={t("artifacts.version.previous")}
              title={t("artifacts.version.previous")}
              className="inline-flex size-6 items-center justify-center rounded-sm text-ink-secondary transition-colors hover:bg-hover hover:text-ink disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-ink-secondary"
            >
              <ChevronLeftLineIcon />
            </button>
            <span
              data-testid="artifact-version-label"
              className="px-1.5 text-small tabular-nums text-ink-secondary select-none"
            >
              {t("artifacts.version.label", { current: currentVersion, total: totalVersions })}
            </span>
            <button
              type="button"
              data-testid="artifact-version-next"
              disabled={currentVersion >= totalVersions}
              onClick={() => onSelectVersion(currentVersion + 1)}
              aria-label={t("artifacts.version.next")}
              title={t("artifacts.version.next")}
              className="inline-flex size-6 items-center justify-center rounded-sm text-ink-secondary transition-colors hover:bg-hover hover:text-ink disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-ink-secondary"
            >
              <ChevronRightLineIcon />
            </button>
          </div>
        )}
      </div>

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
    </header>
  );
}
