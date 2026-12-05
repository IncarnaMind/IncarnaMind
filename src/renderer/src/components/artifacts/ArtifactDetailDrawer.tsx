// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import { useEffect, useRef, useState } from "react";
import type { AiOutput } from "../../../../core/api";
import { resolveOutputVersion } from "../../aiOutputsStore";
import { useT } from "../../i18n";
import { ArtifactDetailHeader } from "./ArtifactDetailHeader";
import { ArtifactPreview } from "./ArtifactPreview";
import { artifactVersionName } from "./artifact-display-labels";

export type ArtifactDrawerVariant = "page" | "beside-column" | "beside-groups";

const VARIANT_CLASSES: Record<ArtifactDrawerVariant, string> = {
  page: "flex h-full w-[min(640px,54%)] min-w-[340px] max-w-full shrink-0 flex-col border-l border-rule bg-sheet @max-[48rem]/artifacts-page:absolute @max-[48rem]/artifacts-page:inset-0 @max-[48rem]/artifacts-page:z-30 @max-[48rem]/artifacts-page:w-full @max-[48rem]/artifacts-page:min-w-0 @max-[48rem]/artifacts-page:border-l-0",
  "beside-column": "absolute inset-0 z-20 flex h-full w-full flex-col bg-sheet",
  "beside-groups":
    "flex h-full w-[min(560px,46%)] min-w-[340px] max-w-full shrink-0 flex-col border-l border-rule bg-sheet",
};

/**
 * Side-by-side preview drawer with no backdrop over its list or conversation. Avoids CSS
 * transforms on itself and its ancestors because Electron `<webview>` (Canvas preview) cannot
 * paint reliably under transformed ancestors.
 */
export function ArtifactDetailDrawer({
  item,
  initialVersion = null,
  variant = "page",
  onClose,
  onClosed,
}: {
  item: AiOutput | null;
  initialVersion?: number | null;
  variant?: ArtifactDrawerVariant;
  onClose: () => void;
  onClosed?: () => void;
}) {
  const t = useT();
  const closeRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const [selectedVersion, setSelectedVersion] = useState<{
    key: string;
    version: number | null;
  } | null>(null);

  const selectionKey = item ? `${item.id}:${initialVersion ?? "latest"}` : "";
  const effectiveRequested =
    selectedVersion?.key === selectionKey ? selectedVersion.version : initialVersion;
  const activeVersion = item ? resolveOutputVersion(item, effectiveRequested) : null;

  useEffect(() => {
    const isOpen = item !== null;
    if (isOpen && !wasOpen.current) {
      closeRef.current?.focus({ preventScroll: true });
    } else if (!isOpen && wasOpen.current) {
      onClosed?.();
    }
    wasOpen.current = isOpen;
  }, [item, onClosed]);

  if (!item) return null;

  const totalVersions = Math.max(1, item.versions.length);

  return (
    <aside
      aria-label={t("artifacts.drawer.label", {
        name: artifactVersionName(item, activeVersion, t),
      })}
      data-testid="artifact-drawer"
      data-artifact-id={item.id}
      data-artifact-version={activeVersion?.version}
      data-drawer-variant={variant}
      className={VARIANT_CLASSES[variant]}
    >
      <ArtifactDetailHeader
        item={item}
        version={activeVersion}
        totalVersions={totalVersions}
        onSelectVersion={(next) => {
          const clamped = Math.min(Math.max(1, next), totalVersions);
          setSelectedVersion({ key: selectionKey, version: clamped });
        }}
        closeRef={closeRef}
        onClose={onClose}
      />
      <ArtifactPreview item={item} version={activeVersion} onOpened={onClose} />
    </aside>
  );
}
