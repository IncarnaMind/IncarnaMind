import { type CSSProperties, memo } from "react";
import type {
  ChartData,
  ChartReadResult,
  ChartSourceRange,
} from "../../../core/documents/formats/officeChart";
import type { SheetDrawing } from "../../../core/documents/formats/sheetLayout";
import type { MessageKey } from "../../../shared/i18n";
import type { useT } from "../i18n";
import { OfficeChartView } from "./charts/OfficeChartView";

const KIND_KEY: Record<ChartData["kind"], MessageKey> = {
  column: "viewer.sheet.chart.kind.column",
  bar: "viewer.sheet.chart.kind.bar",
  line: "viewer.sheet.chart.kind.line",
  area: "viewer.sheet.chart.kind.area",
  pie: "viewer.sheet.chart.kind.pie",
  doughnut: "viewer.sheet.chart.kind.doughnut",
  combo: "viewer.sheet.chart.kind.combo",
};

function chartAltText(chart: ChartData, t: ReturnType<typeof useT>): string {
  const kind = t(KIND_KEY[chart.kind]);
  const head = chart.title ? `${chart.title} — ${kind}` : kind;
  const names = chart.series
    .map(
      (series, index) => series.name || t("viewer.sheet.chart.seriesDefault", { index: index + 1 }),
    )
    .filter(Boolean);
  return names.length > 0 ? `${head}: ${names.join(", ")}` : head;
}

function unsupportedMessage(
  reason: "unsupported-kind" | "too-many-points" | "no-data" | "unsupported-axis",
  t: ReturnType<typeof useT>,
): string {
  if (reason === "too-many-points") return t("viewer.sheet.chart.tooManyPoints");
  if (reason === "no-data") return t("viewer.sheet.chart.noData");
  return t("viewer.sheet.chart.notShown");
}

/**
 * Draws an Excel chart over a sheet's cells (or on a chart sheet), or its plain placeholder box
 * with a keyboard-reachable button to select the local source range (#2079).
 */
export const SheetChartDrawing = memo(function SheetChartDrawing({
  drawing,
  result,
  box,
  width,
  height,
  t,
  onSelectSource,
}: {
  drawing: SheetDrawing;
  /** Undefined while the chart part is still being read asynchronously. */
  result: ChartReadResult | undefined;
  box: CSSProperties;
  width: number;
  height: number;
  t: ReturnType<typeof useT>;
  onSelectSource?: (source: ChartSourceRange) => void;
}) {
  if (drawing.chartPart && result === undefined) {
    return (
      <div
        data-testid="viewer-sheet-chart-loading"
        className="viewer-sheet-drawing viewer-sheet-chart"
        style={box}
      />
    );
  }

  if (result?.kind === "chart") {
    return (
      <div
        data-testid="viewer-sheet-chart"
        data-chart-kind={result.data.kind}
        className="viewer-sheet-drawing viewer-sheet-chart"
        style={box}
      >
        <OfficeChartView
          chart={result.data}
          width={width}
          height={height}
          className="viewer-sheet-chart-svg"
          ariaLabel={chartAltText(result.data, t)}
          seriesLabel={(index) => t("viewer.sheet.chart.seriesDefault", { index })}
        />
      </div>
    );
  }

  const title = result?.title ?? drawing.text ?? null;
  const reason = result?.reason ?? "unsupported-kind";
  const source = result?.source ?? null;

  return (
    <div
      data-testid="viewer-sheet-placeholder"
      data-kind="chart"
      data-reason={reason}
      className="viewer-sheet-drawing viewer-sheet-placeholder"
      style={box}
    >
      <span className="viewer-sheet-placeholder-kind">{t("viewer.sheet.chart")}</span>
      {title && <span className="viewer-sheet-placeholder-title">{title}</span>}
      <span className="viewer-sheet-placeholder-note">{unsupportedMessage(reason, t)}</span>
      {source && onSelectSource && (
        <button
          type="button"
          data-testid="viewer-sheet-chart-source"
          className="viewer-sheet-chart-source"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => onSelectSource(source)}
        >
          {t("viewer.sheet.chart.showSource")}
        </button>
      )}
    </div>
  );
});
