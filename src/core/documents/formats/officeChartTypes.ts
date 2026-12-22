/**
 * Shared DrawingML chart data and resolver types (`officeChart.ts`). Pure.
 */

/** Maximum plotted points across all series in one workbook chart (#2079). */
export const MAX_CHART_POINTS = 5_000;
/** Maximum point index read from a slide chart's cache (matches main's pptxChart limit). */
export const MAX_SLIDE_POINTS = 10_000;
/** Excel's maximum formula length. */
export const MAX_FORMULA_LENGTH = 8_192;

export type ChartSeriesKind = "column" | "line" | "area";
export type ChartTimeUnit = "days" | "months" | "years";

export interface ChartSeries {
  name: string;
  values: (number | null)[];
  colour: string;
  /** Per-point colours (a pie's slices, or points coloured by hand). */
  pointColours: (string | null)[];
  /** False when the file explicitly suppresses line markers (`<c:marker><c:symbol val="none"/>`). */
  markers?: boolean;
  /** Series-level number format for data labels (`null` means explicit General, never another series' format). */
  labelFormat?: string | null;
  /** Per-point number formats when points in one series carry different formats. */
  pointFormats?: (string | null)[];
  /** Per-point percentage formats when pie/doughnut slices carry different label formats. */
  pointPercentFormats?: (string | null)[];
  /** Plot kind for this series in a combination chart (#4908). */
  kind?: ChartSeriesKind;
  /** Stacking/clustering grouping of this series' chart group in a combination chart (#4908). */
  grouping?: ChartData["grouping"];
  /** Value axis this series plots against; defaults to `"primary"` (left). */
  axis?: "primary" | "secondary";
  /** Per-series data-label override when groups in a combo chart differ (#4908). */
  dataLabels?: boolean;
  /** Per-series Excel serial dates when a secondary group carries its own dates on a `c:dateAx` (#4908). */
  dates?: (number | null)[];
}

export interface ChartAxisScale {
  min?: number;
  max?: number;
  reversed?: boolean;
  logBase?: number;
  /** The step between ticks the file sets (`<c:majorUnit>`). */
  majorUnit?: number;
}

export interface ChartSecondaryAxis {
  scale?: ChartAxisScale;
  axisFormat: string | null;
  percentStacked?: boolean;
  gridlines?: boolean;
  textColour?: string | null;
  textSize?: number | null;
  axisColour?: string | null;
}

export interface ChartDateAxis {
  /** Excel serial date per category index; null only where a row has neither a date nor a value. */
  dates: (number | null)[];
  /** Explicit axis bounds in Excel serial days. */
  min?: number;
  max?: number;
  /** Number format code for date-axis tick labels. */
  format: string | null;
  /** What the axis counts in: all dates of one month stand at that month's place when "months". */
  baseUnit?: ChartTimeUnit;
  majorUnit?: number;
  majorTimeUnit?: ChartTimeUnit;
}

export interface ChartData {
  kind: "bar" | "column" | "line" | "area" | "pie" | "doughnut" | "combo";
  grouping: "clustered" | "stacked" | "percentStacked" | "standard";
  title: string | null;
  categories: string[];
  series: ChartSeries[];
  legend: "right" | "left" | "top" | "bottom" | null;
  /** Whether each value is written on its bar, point or slice. */
  dataLabels: boolean;
  /** Whether pie/doughnut data labels show percentages. */
  dataLabelPercent?: boolean;
  /** Whether pie/doughnut data labels show raw values (defaults to `!dataLabelPercent`). */
  dataLabelValue?: boolean;
  /** Explicit percentage number format on pie/doughnut data labels (defaults to `"0%"`). */
  percentLabelFormat?: string | null;
  /** Separator between value and percentage on pie/doughnut labels (defaults to `", "`). */
  dataLabelSeparator?: string;
  /** Whether the value axis draws its major gridlines. */
  gridlines: boolean;
  /** The text colour of the axes and labels, if the chart sets one. */
  textColour: string | null;
  /** The axes' text size, CSS pixels, if the chart sets one. */
  textSize: number | null;
  /** The data labels' size and colour, if set apart from the axes'. */
  labelSize: number | null;
  labelColour: string | null;
  /** The gridlines' and the axis line's colours, if the chart sets them. */
  gridColour: string | null;
  axisColour: string | null;
  /** Number formats (Excel's) for the data labels and the value axis, e.g. "#,##0"; null for General. */
  labelFormat: string | null;
  axisFormat: string | null;
  /** How blank points are drawn on line/area charts; omitted on slides (behaves as gap/0). */
  dispBlanksAs?: "gap" | "zero" | "span";
  /** Explicit value-axis bounds, reverse orientation or log base. */
  valueAxis?: ChartAxisScale;
  /** Category axis in reverse order (`orientation="maxMin"`). */
  categoryReversed?: boolean;
  /** Explicit category-label interval (`<c:tickLblSkip val="N"/>`). */
  categoryLabelSkip?: number;
  /** Draw each category label once per change when daily dates repeat under a coarse format. */
  dedupeCategoryLabels?: true;
  /** Whether serial dates in number formats use the 1904 epoch. */
  date1904?: boolean;
  /** Workbook pies/doughnuts use absolute values for slice sizes and percentages, keeping sign on value labels. */
  absRoundSlices?: true;
  /** Right-hand value axis when a chart plots series against a second value axis (#4908). */
  secondaryAxis?: ChartSecondaryAxis;
  /** Time-axis metadata when the horizontal axis is `<c:dateAx>` (#4908). */
  dateAxis?: ChartDateAxis;
}

/** A local workbook range a chart draws from, for the unsupported-chart box's "select range" action. */
export interface ChartSourceRange {
  sheet: string;
  /** 1-based inclusive row bounds. */
  top: number;
  bottom: number;
  /** 0-based inclusive column bounds. */
  left: number;
  right: number;
}

export type ResolvedCategories =
  | {
      status: "ok";
      labels: string[];
      /** Each cell's number; null for text and blank cells. */
      numbers: (number | null)[];
      /** The numbers' format, one that isn't a date's when any cell has such a one; null without numbers. */
      format: string | null;
      range: ChartSourceRange | null;
    }
  | { status: "unreadable" | "too-many-points"; range: ChartSourceRange | null }
  | { status: "past-limit"; expectedCount: number | null; range: ChartSourceRange | null };

export type ResolvedValues =
  | {
      status: "ok";
      values: (number | null)[];
      pointFormats: (string | null)[];
      range: ChartSourceRange | null;
      orientation?: "rows" | "columns";
    }
  | { status: "unreadable" | "too-many-points"; range: ChartSourceRange | null }
  | {
      status: "past-limit";
      expectedCount: number | null;
      range: ChartSourceRange | null;
      orientation?: "rows" | "columns";
    };

export interface ChartValueResolver {
  readonly date1904?: boolean;
  resolveText(formula: string): string | null;
  resolveCategories(
    formula: string,
    plotVisOnly: boolean,
    orientation?: "rows" | "columns",
  ): ResolvedCategories | null;
  resolveValues(formula: string, plotVisOnly: boolean): ResolvedValues | null;
  sourceRangeOf(formula: string): ChartSourceRange | null;
}

export interface ReadChartOptions {
  resolver?: ChartValueResolver;
}

export type ChartUnsupportedReason =
  | "unsupported-kind"
  | "too-many-points"
  | "no-data"
  | "unsupported-axis";

export type ChartReadResult =
  | { kind: "chart"; data: ChartData; source: ChartSourceRange | null }
  | {
      kind: "unsupported";
      title: string | null;
      chartType: string | null;
      reason: ChartUnsupportedReason;
      source: ChartSourceRange | null;
    };

export interface CachedEntries {
  values: string[];
  present: boolean[];
  formats: (string | null)[];
}
