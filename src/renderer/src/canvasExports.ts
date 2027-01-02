import { create } from "zustand";
import type { SavedCanvasExport, UnnamedSources } from "../../core/api";
import type { MessageKey } from "../../shared/i18n";
import { drawnCanvasHost, waitForCanvasHost } from "./canvases";
import { useVersionView } from "./components/versions/useVersions";
import { core, files } from "./core";
import { describeError, saveErrorMessage } from "./errors";
import { translateNow } from "./i18n";
import { isShown } from "./layoutSlice";
import { folderName } from "./linkedFolders";
import { useAppStore } from "./store";

export const CANVAS_EXPORT_FORMATS = ["html", "pdf", "png"] as const;
export type CanvasExportFormat = (typeof CANVAS_EXPORT_FORMATS)[number];

export const CANVAS_FORMAT_LABELS: Readonly<Record<CanvasExportFormat, MessageKey>> = {
  html: "canvas.export.webPage",
  pdf: "export.format.pdf",
  png: "canvas.export.picture",
};

export type CanvasExportResult =
  | { canvasId: string; state: "saving"; format: CanvasExportFormat }
  | {
      canvasId: string;
      state: "saved";
      format: CanvasExportFormat;
      path: string;
      name: string;
      folder: string;
      inDefaultFolder: boolean;
      defaulted: boolean;
      at: number;
      unnamedSources?: UnnamedSources;
      enteredDataOmitted?: true;
      clipped?: true;
      tabId?: string;
      version?: number;
    }
  | {
      canvasId: string;
      state: "failed";
      format: CanvasExportFormat;
      message: string;
      /** Page capture failed or timed out: retry rather than changing the Output location. */
      pageProblem: boolean;
      tabId?: string;
      version?: number;
    }
  | {
      canvasId: string;
      state: "not-allowed";
      format: CanvasExportFormat;
      linkedFolderId: string;
      folder: string;
      tabId?: string;
      version?: number;
    };

export const useCanvasExports = create<{
  result: CanvasExportResult | null;
  dismiss(): void;
}>()((set) => ({
  result: null,
  dismiss: () => set({ result: null }),
}));

const PAGE_PROBLEM_KEYS: readonly MessageKey[] = [
  "error.canvas.exportTimeout",
  "error.canvas.exportNotReady",
  "error.canvas.exportFailed",
  "error.canvas.notFound",
  "error.canvas.versionNotFound",
];

type Settle = ((next: CanvasExportResult | null) => void) & { back(): void };

function begin(canvasId: string, format: CanvasExportFormat): Settle | null {
  const { result } = useCanvasExports.getState();
  if (result?.canvasId === canvasId && result.state === "saving") return null;
  useCanvasExports.setState({ result: { canvasId, state: "saving", format } });
  const settle = (next: CanvasExportResult | null) => {
    const current = useCanvasExports.getState().result;
    if (current?.canvasId === canvasId && current.state === "saving") {
      useCanvasExports.setState({ result: next });
    }
  };
  return Object.assign(settle, { back: () => settle(result) });
}

function toResult(
  canvasId: string,
  format: CanvasExportFormat,
  saved: SavedCanvasExport,
  meta: { tabId?: string; version?: number },
): CanvasExportResult | null {
  if (saved.status === "saved") {
    return {
      canvasId,
      state: "saved",
      format,
      path: saved.file.path,
      name: saved.file.name,
      folder: saved.file.folder,
      inDefaultFolder: saved.file.inDefaultFolder,
      defaulted: saved.file.defaulted,
      at: Date.now(),
      ...(saved.unnamedSources && { unnamedSources: saved.unnamedSources }),
      ...(saved.enteredDataOmitted && { enteredDataOmitted: true }),
      ...(saved.clipped && { clipped: true }),
      ...meta,
    };
  }
  if (saved.status === "not-allowed") {
    return {
      canvasId,
      state: "not-allowed",
      format,
      linkedFolderId: saved.linkedFolderId,
      folder: folderName(saved.linkedFolderPath),
      ...meta,
    };
  }
  return null;
}

function shownVersionOf(canvasId: string, tabId?: string): number | undefined {
  if (!tabId) return undefined;
  const viewing = useVersionView.getState().byTab[tabId];
  if (viewing?.target.kind === "canvas" && viewing.target.id === canvasId) {
    return viewing.version.number ?? undefined;
  }
  return undefined;
}

async function ensureCanvasOpen(canvasId: string): Promise<void> {
  const store = useAppStore.getState();
  if (!isShown(store.layout, { kind: "canvas", canvasId })) {
    await store.changeLayout({
      type: "open",
      item: { kind: "canvas", canvasId },
      where: { in: "place" },
    });
  }
}

export async function exportCanvas(
  canvasId: string,
  format: CanvasExportFormat,
  options?: { tabId?: string; version?: number; first?: () => Promise<boolean> },
): Promise<void> {
  const settle = begin(canvasId, format);
  if (!settle) return;
  const tabId = options?.tabId;
  const version = options?.version ?? shownVersionOf(canvasId, tabId);
  const meta = {
    ...(tabId !== undefined && { tabId }),
    ...(version !== undefined && { version }),
  };
  try {
    if (options?.first && !(await options.first())) {
      settle.back();
      return;
    }
    if (format === "html") {
      await ensureCanvasOpen(canvasId);
      const saved = await core.saveCanvasHtmlExport(canvasId, version);
      settle(toResult(canvasId, format, saved, meta));
      return;
    }
    let shown = drawnCanvasHost(canvasId, tabId);
    if (!shown) {
      await ensureCanvasOpen(canvasId);
      shown = await waitForCanvasHost(canvasId, tabId);
    }
    if (!shown) {
      settle({
        canvasId,
        state: "failed",
        format,
        message: translateNow("error.canvas.exportNotReady"),
        pageProblem: true,
        ...meta,
      });
      return;
    }
    const saved =
      format === "pdf"
        ? await files.exportCanvasPdf(shown.host)
        : await files.exportCanvasPicture(shown.host);
    settle(toResult(canvasId, format, saved, meta));
  } catch (failure) {
    const key = describeError(failure).wording?.key;
    settle({
      canvasId,
      state: "failed",
      format,
      message: saveErrorMessage(failure, translateNow),
      pageProblem: key !== undefined && PAGE_PROBLEM_KEYS.includes(key),
      ...meta,
    });
  }
}
