// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import type { AiOutput } from "../../../../core/api";
import { useLanguage, useT } from "../../i18n";
import { ArtifactKindIcon, MoreLineIcon, OpenLineIcon } from "../icons";
import { iconButtonClass, menuClass, menuItemClass, menuItemUnavailableClass } from "../ui";
import { usePopoverMenu } from "../usePopoverMenu";
import {
  artifactKindLabel,
  artifactMadeByLabel,
  artifactModelLabel,
  artifactName,
  artifactProgramLabel,
  formatArtifactFullWhen,
  formatArtifactWhen,
} from "./artifact-display-labels";
import { canOpenArtifact, openArtifact } from "./artifact-open";
import {
  ARTIFACTS_TABLE_GRID_CLASS,
  ARTIFACTS_TABLE_NARROW_ONLY_CLASS,
  ARTIFACTS_TABLE_WIDE_ONLY_CLASS,
} from "./artifacts-table-layout";

function ArtifactTypeIcon({ item }: { item: AiOutput }) {
  return (
    <ArtifactKindIcon
      kind={item.kind}
      fileKind={item.file?.fileKind}
      className="shrink-0 text-ink-meta"
    />
  );
}

export function ArtifactListRow({
  item,
  isSelected,
  showDivider,
  onSelect,
}: {
  item: AiOutput;
  isSelected: boolean;
  showDivider: boolean;
  onSelect: (id: string) => void;
}) {
  const t = useT();
  const language = useLanguage();
  const menu = usePopoverMenu({ align: "end" });
  const name = artifactName(item, t);
  const kindLabel = artifactKindLabel(item, t);
  const program = artifactProgramLabel(item, t);
  const model = artifactModelLabel(item);
  const madeBy = artifactMadeByLabel(item, t);
  const when = formatArtifactWhen(item.createdAt, language);
  const fullWhen = formatArtifactFullWhen(item.createdAt, language);
  const conversationTitle = item.conversation?.title || null;
  const openable = canOpenArtifact(item);
  const openLabel =
    item.kind === "word" || item.kind === "file"
      ? t("artifacts.openInLibrary")
      : t("artifacts.open");

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: sibling controls (name button and row menu) keep buttons unnested while clicking anywhere on the row selects it, as Orca's ArtifactListRow does.
    // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard activation lives on the row's focusable name button.
    <div
      data-testid="artifact-row"
      data-artifact-id={item.id}
      data-artifact-kind={item.kind}
      data-artifact-deleted={item.deleted ? "true" : undefined}
      data-current={isSelected ? "true" : undefined}
      onClick={(event) => {
        if ((event.target as HTMLElement | null)?.closest("[data-row-menu]")) return;
        onSelect(item.id);
      }}
      className={`group/artifact-row w-full cursor-pointer items-center gap-3 px-6 py-2.5 text-left text-ui transition-colors @max-[48rem]/artifacts-list:px-4 ${ARTIFACTS_TABLE_GRID_CLASS} ${
        showDivider ? "border-b border-rule" : ""
      } ${isSelected ? "bg-press" : "hover:bg-hover"}`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <ArtifactTypeIcon item={item} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              data-testid="artifact-row-name"
              onClick={(event) => {
                event.stopPropagation();
                onSelect(item.id);
              }}
              onDoubleClick={(event) => {
                event.stopPropagation();
                if (openable) openArtifact(item);
              }}
              title={name}
              className={`min-w-0 truncate rounded-sm text-left text-ui ${
                item.deleted ? "text-ink-meta" : "text-ink"
              }`}
            >
              {name}
            </button>
            {item.deleted && (
              <span
                data-testid="artifact-row-deleted"
                className="shrink-0 rounded-sm bg-chip px-1.5 text-small text-ink-meta"
              >
                {t("artifacts.deleted.badge")}
              </span>
            )}
          </div>
          <div
            className={`${ARTIFACTS_TABLE_NARROW_ONLY_CLASS} mt-0.5 min-w-0 items-center gap-1.5 text-small text-ink-meta`}
          >
            <span className="truncate">
              {[kindLabel, madeBy, conversationTitle].filter(Boolean).join(" · ")}
            </span>
          </div>
        </div>
      </div>

      <span
        data-testid="artifact-row-kind"
        className={`min-w-0 truncate text-ui text-ink-secondary ${ARTIFACTS_TABLE_WIDE_ONLY_CLASS}`}
        title={kindLabel}
      >
        {kindLabel}
      </span>

      <span
        data-testid="artifact-row-program"
        className={`min-w-0 truncate text-ui text-ink-secondary ${ARTIFACTS_TABLE_WIDE_ONLY_CLASS}`}
        title={item.model ? `${program} · ${item.model}` : program}
      >
        <span>{program}</span>
        {model && <span className="text-ink-meta"> · {model}</span>}
      </span>

      <span
        data-testid="artifact-row-conversation"
        className={`min-w-0 truncate text-ui text-ink-meta ${ARTIFACTS_TABLE_WIDE_ONLY_CLASS}`}
        title={conversationTitle ?? undefined}
      >
        {conversationTitle ?? "—"}
      </span>

      <span
        data-testid="artifact-row-when"
        className="min-w-0 truncate text-small tabular-nums whitespace-nowrap text-ink-meta"
        title={fullWhen}
      >
        {when}
      </span>

      <div data-row-menu="" className="justify-self-end">
        <button
          {...menu.buttonProps}
          type="button"
          data-testid="artifact-row-actions"
          aria-label={t("artifacts.actions.more", { name })}
          title={t("artifacts.actions.more", { name })}
          onClick={(event) => {
            event.stopPropagation();
          }}
          className={iconButtonClass}
        >
          <MoreLineIcon />
        </button>
        <div
          {...menu.menuProps}
          role="menu"
          aria-label={t("artifacts.actions.more", { name })}
          data-testid="artifact-row-menu"
          className={menuClass}
        >
          {menu.open && (
            <>
              <button
                type="button"
                role="menuitem"
                data-testid="artifact-row-preview"
                onClick={(event) => {
                  event.stopPropagation();
                  menu.close();
                  onSelect(item.id);
                }}
                className={`${menuItemClass} pl-2`}
              >
                <span className="min-w-0 flex-1 truncate">{t("artifacts.preview.action")}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="artifact-row-open"
                aria-disabled={!openable || undefined}
                title={
                  item.deleted
                    ? t(item.kind === "note" ? "artifacts.deleted.note" : "artifacts.deleted.file")
                    : undefined
                }
                onClick={(event) => {
                  event.stopPropagation();
                  if (!openable) return;
                  menu.close();
                  openArtifact(item);
                }}
                className={`${menuItemClass} ${menuItemUnavailableClass} pl-2`}
              >
                <OpenLineIcon className="shrink-0 text-ink-meta" />
                <span className="min-w-0 flex-1 truncate">{openLabel}</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
