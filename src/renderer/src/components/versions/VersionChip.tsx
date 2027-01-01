import { useEffect, useState } from "react";
import type { ItemVersion, VersionTarget } from "../../../../core/api";
import { useLanguage, useT } from "../../i18n";
import { useMinuteClock } from "../../minuteClock";
import { ChevronDownLineIcon, HistoryLineIcon } from "../icons";
import { MenuItemParts } from "../MenuItemParts";
import { menuItemClass } from "../ui";
import { useItemVersions, useVersionView } from "./useVersions";
import { VersionListPopover } from "./VersionListPopover";
import { versionChipLabel } from "./versionLabels";

function isVisibleAnchor(element: HTMLElement): boolean {
  if (typeof element.checkVisibility === "function") return element.checkVisibility();
  const box = element.getBoundingClientRect();
  return box.width > 0 || box.height > 0;
}

/** When a narrow strip or viewer header hides the chip, anchor the list to its ⋯ button. */
function resolveAnchor(chip: HTMLElement | null): HTMLElement | null {
  if (!chip) return null;
  if (isVisibleAnchor(chip)) return chip;
  return (
    chip
      .closest(".tab-strip")
      ?.querySelector<HTMLElement>('[data-testid="page-menu"], [data-testid="group-menu"]') ??
    chip
      .closest(".viewer-header")
      ?.querySelector<HTMLElement>('[data-testid="document-file-menu"]') ??
    chip
      .closest('[data-testid="tab-group"]')
      ?.querySelector<HTMLElement>(
        '[data-testid="page-menu"], [data-testid="document-file-menu"], [data-testid="group-menu"]',
      ) ??
    chip
  );
}

/** Menu row that opens this tab's version list after the parent ⋯ menu closes. */
export function VersionsMenuItem({
  tabId,
  testId,
  close,
}: {
  tabId: string | undefined;
  testId: string;
  close(): void;
}) {
  const t = useT();
  if (!tabId) return null;
  return (
    <button
      type="button"
      role="menuitem"
      data-testid={testId}
      onClick={() => {
        close();
        requestAnimationFrame(() => useVersionView.getState().requestOpen(tabId));
      }}
      className={`${menuItemClass} pl-2`}
    >
      <MenuItemParts icon={HistoryLineIcon} label={t("versions.command")} />
    </button>
  );
}

/**
 * The quiet version chip sitting in an item's tab header ("Version 5 ▾", "第 5 版 ▾", or
 * "3 Dec version ▾"). Clicking it opens the one version list for that item.
 */
export function VersionChip({ tabId, target }: { tabId: string; target: VersionTarget }) {
  const t = useT();
  const language = useLanguage();
  const { list, problem, reload } = useItemVersions(target);
  const viewing = useVersionView((state) => state.byTab[tabId] ?? null);
  const storeSignal = useVersionView((state) => state.openSignal[tabId] ?? 0);
  const consumeOpen = useVersionView((state) => state.consumeOpen);
  const openVersion = useVersionView((state) => state.open);
  const closeVersion = useVersionView((state) => state.close);
  const updateVersion = useVersionView((state) => state.updateVersion);
  const [button, setButton] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (storeSignal > 0) {
      consumeOpen(tabId);
      if (list && list.versions.length === 0) return;
      reload(true);
      setOpen(true);
    }
  }, [storeSignal, tabId, consumeOpen, reload, list]);

  useEffect(() => {
    if (open && list && list.versions.length === 0) setOpen(false);
  }, [open, list]);

  // Keep the open viewing bar's version metadata fresh (e.g. after renaming).
  useEffect(() => {
    if (!viewing || !list) return;
    const latest = list.versions.find((each) => each.id === viewing.version.id);
    if (latest && latest !== viewing.version && latest.name !== viewing.version.name) {
      updateVersion(tabId, latest);
    }
  }, [list, tabId, updateVersion, viewing]);

  const now = useMinuteClock();

  if (!list?.versions?.length) {
    if (!open || !problem) return null;
    const problemAnchor = resolveAnchor(button);
    return (
      <>
        <span ref={setButton} aria-hidden="true" className="hidden" />
        {problemAnchor && (
          <VersionListPopover
            anchor={problemAnchor}
            target={target}
            list={{
              target,
              storeKind: target.kind,
              numbered: false,
              readOnlyHistory: false,
              versions: [],
            }}
            problem={problem}
            onRetry={() => reload(true)}
            activeVersionId={null}
            onSelect={() => undefined}
            onClose={() => setOpen(false)}
          />
        )}
      </>
    );
  }

  const activeVersion =
    viewing && viewing.target.kind === target.kind && viewing.target.id === target.id
      ? viewing.version
      : null;
  const label = versionChipLabel(list, activeVersion, language, t, now);
  const anchor = open ? resolveAnchor(button) : null;

  const handleSelect = (version: ItemVersion) => {
    if (version.current) {
      closeVersion(tabId);
    } else {
      openVersion(tabId, target, version, list.numbered, list.versions.length);
    }
  };

  return (
    <>
      <button
        ref={setButton}
        type="button"
        data-testid="version-chip"
        aria-label={`${label} — ${t("versions.chip.open")}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="version-chip"
        onClick={() => {
          if (!open) reload(true);
          setOpen((prev) => !prev);
        }}
      >
        <span>{label}</span>
        <ChevronDownLineIcon />
      </button>
      {open && anchor && (
        <VersionListPopover
          anchor={anchor}
          target={target}
          list={list}
          problem={problem}
          onRetry={() => reload(true)}
          activeVersionId={activeVersion?.id ?? null}
          onSelect={handleSelect}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
