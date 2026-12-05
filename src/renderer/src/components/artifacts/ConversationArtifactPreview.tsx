// Adapted from Orca (https://github.com/stablyai/orca, commit 4ecbd2556f), Copyright (c) 2026 Lovecast Inc., MIT License.
import { useEffect } from "react";
import { useAiOutputsStore, useAiOutputsSubscription } from "../../aiOutputsStore";
import { currentTabOf } from "../../layoutSlice";
import { useAppStore } from "../../store";
import { ArtifactDetailDrawer, type ArtifactDrawerVariant } from "./ArtifactDetailDrawer";

/**
 * Renders the shared artifact preview drawer beside the Note's conversation when the User clicks
 * a reply card, positioned cleanly beside `NoteColumn` (left column) or beside `.tab-groups`
 * (upward panel) with no backdrop over the conversation.
 */
export function ConversationArtifactPreview({
  variant,
}: {
  variant: Extract<ArtifactDrawerVariant, "beside-column" | "beside-groups">;
}) {
  const preview = useAiOutputsStore((state) => state.conversationPreview);
  const close = useAiOutputsStore((state) => state.closeConversationPreview);
  const items = useAiOutputsStore((state) => state.items);
  const onArtifactsPage = useAppStore(
    (state) => currentTabOf(state.layout)?.item.kind === "artifacts",
  );
  useAiOutputsSubscription();

  useEffect(() => {
    if (onArtifactsPage && preview !== null) close();
  }, [onArtifactsPage, preview, close]);

  useEffect(() => {
    if (!preview) return;
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector("dialog:modal, [popover]:popover-open")
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [preview, close]);

  if (!preview || onArtifactsPage) return null;

  const item = items.find((each) => each.id === preview.outputId) ?? null;
  if (!item) return null;

  return (
    <ArtifactDetailDrawer
      item={item}
      initialVersion={preview.version}
      variant={variant}
      onClose={close}
    />
  );
}
