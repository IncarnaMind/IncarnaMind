// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import { useEffect, useRef } from "react";
import type { AiOutput } from "../../../../core/api";
import { useT } from "../../i18n";
import { ArtifactDetailHeader } from "./ArtifactDetailHeader";
import { ArtifactPreview } from "./ArtifactPreview";
import { artifactName } from "./artifact-display-labels";

/**
 * Right-side preview pane sitting beside the list with no backdrop over it (and filling the pane
 * on narrow windows). Avoids CSS transforms on itself and its ancestors because Electron `<webview>`
 * (Canvas preview) cannot paint reliably under transformed ancestors.
 */
export function ArtifactDetailDrawer({
  item,
  onClose,
  onClosed,
}: {
  item: AiOutput | null;
  onClose: () => void;
  onClosed: () => void;
}) {
  const t = useT();
  const closeRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    const isOpen = item !== null;
    if (isOpen && !wasOpen.current) {
      closeRef.current?.focus({ preventScroll: true });
    } else if (!isOpen && wasOpen.current) {
      onClosed();
    }
    wasOpen.current = isOpen;
  }, [item, onClosed]);

  if (!item) return null;

  return (
    <aside
      aria-label={t("artifacts.drawer.label", { name: artifactName(item, t) })}
      data-testid="artifact-drawer"
      className="flex h-full w-[min(640px,54%)] min-w-[340px] max-w-full shrink-0 flex-col border-l border-rule bg-sheet @max-[48rem]/artifacts-page:absolute @max-[48rem]/artifacts-page:inset-0 @max-[48rem]/artifacts-page:z-30 @max-[48rem]/artifacts-page:w-full @max-[48rem]/artifacts-page:min-w-0 @max-[48rem]/artifacts-page:border-l-0"
    >
      <ArtifactDetailHeader item={item} closeRef={closeRef} onClose={onClose} />
      <ArtifactPreview item={item} onOpened={onClose} />
    </aside>
  );
}
