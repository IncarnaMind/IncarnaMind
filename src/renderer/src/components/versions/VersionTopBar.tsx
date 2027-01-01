import { useLayoutEffect, useRef, useState } from "react";
import type { ItemVersion, VersionTarget } from "../../../../core/api";
import { useLanguage, useT } from "../../i18n";
import { useMinuteClock } from "../../minuteClock";
import { useAppStore } from "../../store";
import { InlineName } from "../InlineName";
import { PencilLineIcon } from "../icons";
import { buttonStyle, iconButtonClass } from "../ui";
import { focusPageFallback } from "../useFocusReturn";
import { putBackItemVersion, renameItemVersion } from "./useVersions";
import { versionActorLabel, versionMoment, versionTitle } from "./versionLabels";

/**
 * The single top line shown when an older version is open read-only in its tab:
 * which version, who made it and when, optional inline rename, Compare with current,
 * Put back this version (when possible), and Back to current.
 */
export function VersionTopBar({
  target,
  version,
  numbered,
  totalVersions,
  comparing,
  onToggleCompare,
  onBack,
}: {
  target: VersionTarget;
  version: ItemVersion;
  numbered: boolean;
  totalVersions: number;
  comparing: boolean;
  onToggleCompare(): void;
  onBack(): void;
}) {
  const t = useT();
  const language = useLanguage();
  const now = useMinuteClock();
  const [renaming, setRenaming] = useState(false);
  const [puttingBack, setPuttingBack] = useState(false);
  const renameButton = useRef<HTMLButtonElement>(null);
  const restoreRenameFocus = useRef(false);

  useLayoutEffect(() => {
    if (renaming || !restoreRenameFocus.current) return;
    restoreRenameFocus.current = false;
    if (renameButton.current) renameButton.current.focus();
    else focusPageFallback(null);
  }, [renaming]);

  const label = versionTitle({ ...version, current: false }, numbered, language, t, now);
  const actor = versionActorLabel(version, totalVersions, language, t);
  const when = versionMoment(version.createdAt, language, "bar", t, now);

  const handlePutBack = async () => {
    if (puttingBack) return;
    setPuttingBack(true);
    try {
      await putBackItemVersion(target, version, numbered, onBack);
    } catch (error) {
      useAppStore.getState().reportError(error);
    } finally {
      setPuttingBack(false);
    }
  };

  return (
    <section className="version-top-bar" data-testid="version-top-bar" aria-label={label}>
      <div className="version-top-bar-info">
        {renaming ? (
          <InlineName
            value={version.name ?? ""}
            draftKey={`version:${target.kind}:${target.id}:${version.id}`}
            label={t("versions.name.label")}
            placeholder={t("versions.name.add")}
            clearable
            testId="version-bar-rename-input"
            onCommit={(name) => {
              restoreRenameFocus.current = true;
              setRenaming(false);
              return renameItemVersion(target, version.id, name || null);
            }}
            onCancel={() => {
              restoreRenameFocus.current = true;
              setRenaming(false);
            }}
          />
        ) : (
          <>
            <span className="truncate font-medium" data-testid="version-bar-title">
              {t("versions.bar.viewing", { version: label })}
            </span>
            <span className="truncate text-ink-secondary" data-testid="version-bar-meta">
              · {actor} · {when}
            </span>
            {version.canRename && (
              <button
                ref={renameButton}
                type="button"
                data-testid="version-bar-rename"
                aria-label={version.name ? t("versions.name.edit") : t("versions.name.add")}
                title={version.name ? t("versions.name.edit") : t("versions.name.add")}
                className={iconButtonClass}
                onClick={() => setRenaming(true)}
              >
                <PencilLineIcon />
              </button>
            )}
          </>
        )}
      </div>
      <div className="version-top-bar-actions">
        {version.canCompare && (
          <button
            type="button"
            data-testid="version-bar-compare"
            aria-pressed={comparing}
            className={buttonStyle("secondary", "sm")}
            onClick={onToggleCompare}
          >
            {comparing ? t("versions.bar.comparing") : t("versions.bar.compare")}
          </button>
        )}
        {version.canPutBack && (
          <button
            type="button"
            data-testid="version-bar-put-back"
            disabled={puttingBack}
            className={buttonStyle("primary", "sm")}
            onClick={() => void handlePutBack()}
          >
            {t("versions.bar.putBack")}
          </button>
        )}
        <button
          type="button"
          data-testid="version-bar-back"
          className={buttonStyle("ghost", "sm")}
          onClick={onBack}
        >
          {t("versions.bar.back")}
        </button>
      </div>
    </section>
  );
}
