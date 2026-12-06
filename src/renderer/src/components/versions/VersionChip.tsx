import { useEffect, useMemo, useRef, useState } from "react";
import type { ItemVersion, VersionTarget } from "../../../../core/api";
import { useLanguage, useT } from "../../i18n";
import { ChevronDownLineIcon } from "../icons";
import { useItemVersions, useVersionView } from "./useVersions";
import { VersionListPopover } from "./VersionListPopover";
import { versionChipLabel } from "./versionLabels";

/**
 * The quiet version chip sitting beside an item's title in its tab header ("Version 5 ▾",
 * "第 5 版 ▾", or "3 Dec version ▾"). Clicking it opens the one version list for that item.
 */
export function VersionChip({
  tabId,
  target,
  openSignal = 0,
}: {
  tabId: string;
  target: VersionTarget;
  /** Incrementing this counter opens the list from a keyboard shortcut or ⌘K. */
  openSignal?: number;
}) {
  const t = useT();
  const language = useLanguage();
  const { list, reload } = useItemVersions(target);
  const viewing = useVersionView((state) => state.byTab[tabId] ?? null);
  const storeSignal = useVersionView((state) => state.openSignal[tabId] ?? 0);
  const openVersion = useVersionView((state) => state.open);
  const closeVersion = useVersionView((state) => state.close);
  const updateVersion = useVersionView((state) => state.updateVersion);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  const combinedSignal = openSignal + storeSignal;
  useEffect(() => {
    if (combinedSignal > 0) {
      reload();
      setOpen(true);
    }
  }, [combinedSignal, reload]);

  // Keep the open viewing bar's version metadata fresh (e.g. after renaming).
  useEffect(() => {
    if (!viewing || !list) return;
    const latest = list.versions.find((each) => each.id === viewing.version.id);
    if (latest && latest !== viewing.version && latest.name !== viewing.version.name) {
      updateVersion(tabId, latest);
    }
  }, [list, tabId, updateVersion, viewing]);

  const now = useMemo(() => new Date(), []);

  if (!list || list.versions.length === 0) return null;

  const activeVersion =
    viewing && viewing.target.kind === target.kind && viewing.target.id === target.id
      ? viewing.version
      : null;
  const label = versionChipLabel(list, activeVersion, language, t, now);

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
        ref={buttonRef}
        type="button"
        data-testid="version-chip"
        aria-label={`${label} — ${t("versions.chip.open")}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="version-chip"
        onClick={() => {
          if (!open) reload();
          setOpen((prev) => !prev);
        }}
      >
        <span>{label}</span>
        <ChevronDownLineIcon />
      </button>
      {open && buttonRef.current && (
        <VersionListPopover
          anchor={buttonRef.current}
          target={target}
          list={list}
          activeVersionId={activeVersion?.id ?? null}
          onSelect={handleSelect}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
