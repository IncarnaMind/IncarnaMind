import { flip, offset, shift } from "@floating-ui/dom";
import { type KeyboardEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ItemVersion, ItemVersionList, VersionTarget } from "../../../../core/api";
import { type FoldedVersionRow, foldAutosaves } from "../../../../core/versions/folding";
import { Popover } from "../../editor/Popover";
import { errorMessage } from "../../errors";
import { useLanguage, useT } from "../../i18n";
import { dayZoneKey, useMinuteClock } from "../../minuteClock";
import { InlineName } from "../InlineName";
import { ChevronDownLineIcon, ChevronRightLineIcon, PencilLineIcon } from "../icons";
import { ProblemLine } from "../ProblemLine";
import { iconButtonClass } from "../ui";
import { focusPageFallback } from "../useFocusReturn";
import { renameItemVersion } from "./useVersions";
import {
  versionCheckBadge,
  versionDayHeading,
  versionDayKey,
  versionRowMetaParts,
  versionTitle,
} from "./versionLabels";

interface DayGroup {
  key: string;
  iso: string;
  rows: FoldedVersionRow[];
}

function groupByDay(rows: readonly FoldedVersionRow[]): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const row of rows) {
    const key = versionDayKey(row.version.createdAt);
    const last = groups.at(-1);
    if (last && last.key === key) last.rows.push(row);
    else groups.push({ key, iso: row.version.createdAt, rows: [row] });
  }
  return groups;
}

/**
 * The one version list popover shared by every kind of item: newest first, grouped by day,
 * consecutive unnamed user autosaves folded under one expandable row, inline rename for Notes,
 * and a plain read-only explanation when older versions only keep extracted text.
 */
export function VersionListPopover({
  anchor,
  target,
  list,
  problem,
  onRetry,
  activeVersionId,
  onSelect,
  onClose,
}: {
  anchor: Element;
  target: VersionTarget;
  list: ItemVersionList;
  problem?: unknown | null;
  onRetry?(): void;
  /** The version currently shown in the tab, or null when viewing current. */
  activeVersionId: string | null;
  onSelect(version: ItemVersion): void;
  onClose(): void;
}) {
  const t = useT();
  const language = useLanguage();
  const now = useMinuteClock();
  const dayKey = dayZoneKey(now);
  const panel = useRef<HTMLElement>(null);
  const firstRow = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [renamingId, setRenamingId] = useState<string | null>(null);

  const groups = useMemo(
    () => (dayKey ? groupByDay(foldAutosaves(list.versions)) : []),
    [list.versions, dayKey],
  );
  const effectiveActiveId =
    activeVersionId ?? list.versions.find((each) => each.current)?.id ?? null;

  const toggleFold = (headId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(headId)) next.delete(headId);
      else next.add(headId);
      return next;
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (renamingId !== null) return;
    const container = panel.current;
    if (!container) return;
    if (event.key === "F2") {
      const focused = document.activeElement;
      const versionId =
        focused instanceof HTMLElement ? focused.dataset.renameableVersionId : undefined;
      if (versionId) {
        event.preventDefault();
        setRenamingId(versionId);
      }
      return;
    }
    const items = Array.from(container.querySelectorAll<HTMLElement>('[data-version-nav="true"]'));
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    if (event.key === "ArrowDown") next = items[(current + 1) % items.length];
    else if (event.key === "ArrowUp") next = items[(current - 1 + items.length) % items.length];
    else if (event.key === "Home") next = items[0];
    else if (event.key === "End") next = items.at(-1);
    if (!next) return;
    event.preventDefault();
    next.focus();
  };

  const firstVisibleId = groups[0]?.rows[0]?.version.id ?? null;
  useLayoutEffect(() => {
    if (firstVisibleId === null) return;
    const active = document.activeElement;
    if (
      (active === document.body || active === document.documentElement) &&
      firstRow.current &&
      panel.current?.closest(":popover-open")
    ) {
      firstRow.current.focus({ preventScroll: true });
    }
  }, [firstVisibleId]);
  const formatNum = (n: number) => new Intl.NumberFormat(language).format(n);

  const renderRow = (version: ItemVersion) => {
    const isActive = version.id === effectiveActiveId;
    const isRenaming = renamingId === version.id;
    const badge = versionCheckBadge(version.check, language, t);
    const title = versionTitle(version, list.numbered, language, t, now);
    const { actor, time } = versionRowMetaParts(version, list, language, t, now);
    const meta = time ? `${actor} · ${time}` : actor;

    if (isRenaming) {
      return (
        <div
          key={version.id}
          data-testid="version-row"
          data-version-id={version.id}
          className="version-row-wrap"
        >
          <div className="version-rename-wrap">
            <InlineName
              value={version.name ?? ""}
              draftKey={`version:${target.kind}:${target.id}:${version.id}`}
              label={t("versions.name.label")}
              placeholder={t("versions.name.add")}
              clearable
              testId="version-rename-input"
              onCommit={(name) => {
                setRenamingId(null);
                return renameItemVersion(target, version.id, name || null);
              }}
              onCancel={() => setRenamingId(null)}
            />
          </div>
        </div>
      );
    }

    return (
      <div
        key={version.id}
        data-testid="version-row"
        data-version-id={version.id}
        data-active={isActive || undefined}
        className="version-row-wrap"
      >
        <button
          ref={version.id === firstVisibleId ? firstRow : undefined}
          type="button"
          data-version-nav="true"
          data-renameable-version-id={version.canRename ? version.id : undefined}
          aria-current={isActive ? "true" : undefined}
          className="version-row"
          onClick={() => {
            onSelect(version);
            onClose();
            if (anchor instanceof HTMLElement && anchor.isConnected) {
              anchor.focus({ preventScroll: true });
            } else {
              focusPageFallback(anchor instanceof HTMLElement ? anchor : null);
            }
          }}
        >
          <span className="version-row-title">{title}</span>
          <span className="version-row-meta" title={meta}>
            <span className="version-row-actor">{actor}</span>
            {time && <span className="version-row-time">{` · ${time}`}</span>}
          </span>
          {badge && (
            <span
              className="version-row-badge"
              data-testid="version-check-badge"
              data-tone={badge.tone}
            >
              {badge.label}
            </span>
          )}
        </button>
        {version.canRename && (
          <button
            type="button"
            data-testid="version-rename-btn"
            aria-label={version.name ? t("versions.name.edit") : t("versions.name.add")}
            title={version.name ? t("versions.name.edit") : t("versions.name.add")}
            className={`${iconButtonClass} version-row-rename`}
            onClick={(event) => {
              event.stopPropagation();
              setRenamingId(version.id);
            }}
          >
            <PencilLineIcon />
          </button>
        )}
      </div>
    );
  };

  return (
    <Popover
      anchor={anchor}
      placement="bottom-start"
      middleware={() => [offset(6), flip(), shift({ padding: 8 })]}
      onDismiss={() => {
        if (renamingId !== null) setRenamingId(null);
        else onClose();
      }}
      initialFocus={firstRow}
      returnFocus
      aria-label={t("versions.list.label")}
      data-testid="version-list-popover"
    >
      <section
        ref={panel}
        aria-label={t("versions.list.label")}
        onKeyDown={handleKeyDown}
        className="version-popover"
      >
        {problem != null && (
          <ProblemLine
            testId="version-list-problem"
            className="version-footer"
            action={onRetry ? { label: t("answer.error.retry"), onClick: onRetry } : undefined}
          >
            {errorMessage(problem, t)}
          </ProblemLine>
        )}
        {groups.length === 0 ? (
          <p className="version-footer">{t("versions.list.empty")}</p>
        ) : (
          groups.map((group) => (
            <div key={group.key}>
              <div className="version-day" data-testid="version-day-heading">
                {versionDayHeading(group.iso, language, t, now)}
              </div>
              {group.rows.map((row) => {
                const isOpen = expanded.has(row.version.id);
                return (
                  <div key={row.version.id}>
                    {renderRow(row.version)}
                    {row.folded.length > 0 && (
                      <>
                        <button
                          type="button"
                          data-version-nav="true"
                          data-testid="version-fold-toggle"
                          aria-expanded={isOpen}
                          className="version-fold-btn"
                          onClick={() => toggleFold(row.version.id)}
                        >
                          {isOpen ? <ChevronDownLineIcon /> : <ChevronRightLineIcon />}
                          <span>
                            {t(
                              row.folded.length === 1
                                ? "versions.row.autosaves.one"
                                : "versions.row.autosaves.other",
                              { count: formatNum(row.folded.length) },
                            )}
                          </span>
                        </button>
                        {isOpen && (
                          <div className="version-folded-list" data-testid="version-folded-list">
                            {row.folded.map((child) => renderRow(child))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ))
        )}
        {list.readOnlyHistory && (
          <p className="version-footer" data-testid="version-readonly-footer">
            {t("versions.readOnly.footer")}
          </p>
        )}
      </section>
    </Popover>
  );
}
