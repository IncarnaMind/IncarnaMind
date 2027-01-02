/**
 * The Canvases outside agents publish (#3406), as the window knows them: read once as the window
 * starts (the store's `load`), then kept as the core says the list changed.
 */
import { create } from "zustand";
import type { Canvas } from "../../core/api";
import { canvasHostOf } from "../../shared/canvases";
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

export interface DrawnCanvasEntry {
  canvasId: string;
  version: number;
  frameUrl: string;
  host: string;
  tabId?: string;
}

const useDrawnCanvases = create<{ entries: readonly DrawnCanvasEntry[] }>()(() => ({
  entries: [],
}));

const hostWaiters = new Set<() => void>();

/** Says where a Canvas is drawn, until the returned function says it no longer is. */
export function drawnCanvas(
  canvasId: string,
  frameUrl: string,
  options?: { version?: number; tabId?: string },
): () => void {
  const host = canvasHostOf(frameUrl);
  if (!host) return () => undefined;
  const entry: DrawnCanvasEntry = {
    canvasId,
    version: options?.version ?? canvasOf(canvasId)?.version ?? 1,
    frameUrl,
    host,
    ...(options?.tabId !== undefined && { tabId: options.tabId }),
  };
  useDrawnCanvases.setState((state) => ({
    entries: [...state.entries.filter((each) => each.frameUrl !== frameUrl), entry],
  }));
  for (const notify of hostWaiters) notify();
  return () => {
    useDrawnCanvases.setState((state) => ({
      entries: state.entries.filter((each) => each.frameUrl !== frameUrl),
    }));
  };
}

/** The live showing for `canvasId` (preferring `tabId` when given); null while none is drawn. */
export function drawnCanvasHost(
  canvasId: string,
  tabId?: string,
): { host: string; version: number } | null {
  const { entries } = useDrawnCanvases.getState();
  const byTab =
    tabId !== undefined
      ? entries.find((each) => each.tabId === tabId && each.canvasId === canvasId)
      : undefined;
  const found = byTab ?? entries.find((each) => each.canvasId === canvasId);
  return found ? { host: found.host, version: found.version } : null;
}

/** Reactive live host for a Canvas (preferring `tabId` when given). */
export function useDrawnCanvasHost(canvasId: string, tabId?: string): string | null {
  return useDrawnCanvases((state) => {
    const byTab =
      tabId !== undefined
        ? state.entries.find((each) => each.tabId === tabId && each.canvasId === canvasId)
        : undefined;
    return (byTab ?? state.entries.find((each) => each.canvasId === canvasId))?.host ?? null;
  });
}

/** Waits until a live showing for `canvasId` mounts, or resolves null after `timeoutMs`. */
export function waitForCanvasHost(
  canvasId: string,
  tabId?: string,
  timeoutMs = 15_000,
): Promise<{ host: string; version: number } | null> {
  const immediate = drawnCanvasHost(canvasId, tabId);
  if (immediate) return Promise.resolve(immediate);
  return new Promise((resolve) => {
    const done = (found: { host: string; version: number } | null) => {
      clearTimeout(timer);
      hostWaiters.delete(check);
      resolve(found);
    };
    const check = () => {
      const found = drawnCanvasHost(canvasId, tabId);
      if (found) done(found);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    hostWaiters.add(check);
    check();
  });
}
