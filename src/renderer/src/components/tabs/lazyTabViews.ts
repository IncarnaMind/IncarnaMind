import { lazy } from "react";

export const LazyCanvasTab = lazy(() =>
  import("../canvases/CanvasTab").then((m) => ({ default: m.CanvasTab })),
);
export const LazyFigureScheduleTab = lazy(() =>
  import("../figures/FigureScheduleTab").then((m) => ({ default: m.FigureScheduleTab })),
);
export const LazyExportDialog = lazy(() =>
  import("../ExportDialog").then((m) => ({ default: m.ExportDialog })),
);
export const LazyShareDialog = lazy(() =>
  import("../ShareDialog").then((m) => ({ default: m.ShareDialog })),
);
