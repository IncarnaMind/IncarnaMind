import { type CSSProperties, memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  ChartReadResult,
  ChartSourceRange,
} from "../../../core/documents/formats/officeChart";
import type { SheetDrawing } from "../../../core/documents/formats/sheetLayout";
import type { useT } from "../i18n";
import { SheetChartDrawing } from "./SheetChartDrawing";

const ChartSheetItem = memo(function ChartSheetItem({
  drawing,
  result,
  left,
  top,
  width,
  height,
  t,
  onSelectSource,
}: {
  drawing: SheetDrawing;
  result: ChartReadResult | undefined;
  left: number;
  top: number;
  width: number;
  height: number;
  t: ReturnType<typeof useT>;
  onSelectSource: (source: ChartSourceRange) => void;
}) {
  const box = useMemo<CSSProperties>(
    () => ({ left, top, width, height }),
    [left, top, width, height],
  );
  return (
    <SheetChartDrawing
      drawing={drawing}
      result={result}
      box={box}
      width={width}
      height={height}
      t={t}
      onSelectSource={onSelectSource}
    />
  );
});

const NONE_DRAWINGS: readonly SheetDrawing[] = [];

/** Displays a dedicated Excel chart sheet (`xl/chartsheets/sheet*.xml`) sized to the viewer pane. */
export const SheetChartSheet = memo(function SheetChartSheet({
  drawings = NONE_DRAWINGS,
  charts,
  t,
  onSelectSource,
}: {
  drawings?: readonly SheetDrawing[];
  charts: ReadonlyMap<string, ChartReadResult>;
  t: ReturnType<typeof useT>;
  onSelectSource: (source: ChartSourceRange) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 720, height: 480 });

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize((prev) =>
          prev.width === rect.width && prev.height === rect.height
            ? prev
            : { width: rect.width, height: rect.height },
        );
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const pad = 24;
  const innerW = Math.max(240, size.width - pad * 2);
  const innerH = Math.max(180, size.height - pad * 2);

  return (
    <div
      ref={host}
      data-testid="viewer-chart-sheet"
      className="viewer-chart-sheet relative min-h-0 flex-1 overflow-auto bg-sheet"
    >
      {drawings.map((drawing, index) => {
        const rel = drawing.relAnchor ?? { x0: 0, y0: 0, x1: 1, y1: 1 };
        const left = pad + rel.x0 * innerW;
        const top = pad + rel.y0 * innerH;
        const width = Math.max(120, (rel.x1 - rel.x0) * innerW);
        const height = Math.max(120, (rel.y1 - rel.y0) * innerH);
        const result = drawing.chartPart ? charts.get(drawing.chartPart) : undefined;
        return (
          <ChartSheetItem
            // biome-ignore lint/suspicious/noArrayIndexKey: chart sheet drawings never reorder
            key={index}
            drawing={drawing}
            result={result}
            left={left}
            top={top}
            width={width}
            height={height}
            t={t}
            onSelectSource={onSelectSource}
          />
        );
      })}
    </div>
  );
});
