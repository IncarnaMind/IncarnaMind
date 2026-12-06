import { useHiddenForOwnAi } from "../../ownAiPanel";
import { useQuietAssistant } from "../../quietAssistant";
import { useTabPlace } from "../tabs/tabItems";
import { CanvasSandbox } from "./CanvasSandbox";

/**
 * A Canvas in its tab (#3406), drawn as the agent designed it in `CanvasSandbox`.
 */
export function CanvasTab({ canvasId }: { canvasId: string }) {
  const place = useTabPlace();
  const quiet = useQuietAssistant();
  const hiddenForOwnAi = useHiddenForOwnAi();
  return (
    <CanvasSandbox
      canvasId={canvasId}
      groupId={place?.groupId}
      bottomPaddingClass={quiet && !hiddenForOwnAi ? "pb-[68px]" : ""}
      trackDrawn
      checks
    />
  );
}
