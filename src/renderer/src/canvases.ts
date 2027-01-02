/**
 * The Canvases outside agents publish (#3406), as the window knows them: read once as the window
 * starts (the store's `load`), then kept as the core says the list changed.
 */
import { create } from "zustand";
import type { Canvas } from "../../core/api";
import { core } from "./core";
import { onReadAgain, reapplyPendingOverlays } from "./mutate";

export const useCanvases = create<{ canvases: readonly Canvas[]; loaded: boolean }>()(() => ({
  canvases: [],
  loaded: false,
}));

export const canvasOf = (canvasId: string): Canvas | null =>
  useCanvases.getState().canvases.find((canvas) => canvas.id === canvasId) ?? null;

/** Whether a Canvas is gone: absent once the list has loaded (or holds other Canvases in tests). */
export const canvasMissing = (
  state: { canvases: readonly Canvas[]; loaded: boolean },
  live: Canvas | undefined,
): boolean => !live && (state.loaded || state.canvases.length > 0);

export async function loadCanvases(): Promise<void> {
  useCanvases.setState({ canvases: await core.listCanvases(), loaded: true });
}

onReadAgain(async (still) => {
  const canvases = await core.listCanvases();
  if (still()) useCanvases.setState({ canvases, loaded: true });
});

core.on("canvases.changed", (canvases) => {
  useCanvases.setState({ canvases, loaded: true });
  reapplyPendingOverlays("canvases");
});

/** Where each Canvas shown in this window is drawn now, by its id: for what asks about it. */
const drawnAt = new Map<string, string>();

/** Says where a Canvas is drawn, until the returned function says it no longer is. */
export function drawnCanvas(canvasId: string, frameUrl: string): () => void {
  drawnAt.set(canvasId, frameUrl);
  return () => {
    if (drawnAt.get(canvasId) === frameUrl) drawnAt.delete(canvasId);
  };
}
