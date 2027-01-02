import { useCanvases, useDrawnCanvasHost } from "../../canvases";
import { useTabPlace } from "../tabs/tabItems";
import { ReadOnlyVersionView } from "../versions/ReadOnlyVersionView";
import { useVersionView } from "../versions/useVersions";
import { CanvasCheckHeader } from "./CanvasCheckHeader";
import { CanvasExportResultLine } from "./CanvasExportResultLine";
import { CanvasSandbox } from "./CanvasSandbox";

/**
 * A Canvas in its tab (#3406), drawn as the agent designed it in `CanvasSandbox`.
 */
export function CanvasTab({ canvasId }: { canvasId: string }) {
  const place = useTabPlace();
  const tabId = place?.tabId;
  const canvas = useCanvases(
    (state) => state.canvases.find((each) => each.id === canvasId) ?? null,
  );
  const liveHost = useDrawnCanvasHost(canvasId, tabId);
  const viewing = useVersionView((state) => (tabId ? (state.byTab[tabId] ?? null) : null));
  const viewingThis =
    tabId !== undefined &&
    viewing !== null &&
    viewing.target.kind === "canvas" &&
    viewing.target.id === canvasId;

  if (viewingThis && viewing && tabId && canvas) {
    return (
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-sheet">
        <CanvasCheckHeader
          canvas={canvas}
          version={viewing.version.number ?? canvas.version}
          host={liveHost}
          tabId={tabId}
        />
        <ReadOnlyVersionView
          target={viewing.target}
          version={viewing.version}
          numbered={viewing.numbered}
          totalVersions={viewing.totalVersions}
          comparing={viewing.comparing}
          onToggleCompare={() => useVersionView.getState().toggleCompare(tabId)}
          onBack={() => useVersionView.getState().close(tabId)}
        />
        <CanvasExportResultLine canvasId={canvasId} />
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-sheet">
      <CanvasSandbox
        canvasId={canvasId}
        groupId={place?.groupId}
        tabId={tabId}
        bottomPaddingClass=""
        trackDrawn
        checks
      />
      <CanvasExportResultLine canvasId={canvasId} />
    </div>
  );
}
