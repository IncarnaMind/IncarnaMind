/**
 * Types and XML helpers shared by the Office DrawingML chart reader (`officeChart.ts`). Pure.
 */
import {
  type ColourContext,
  containerColour,
  css,
  fillElement,
  numberAttr,
  PX_PER_PT,
} from "./drawingml";
import { isDateFormat, serialToIso } from "./numbers";
import { child, descendants, local, parseXml, textOf, type XmlElement } from "./xml";

/** Maximum plotted points across all series in one chart (#2079). */
export const MAX_CHART_POINTS = 5_000;

export interface ChartSeries {
  name: string;
  values: (number | null)[];
  colour: string;
  /** Per-point colours (a pie's slices, or points coloured by hand). */
  pointColours: (string | null)[];
  /** False when the file explicitly suppresses line markers (`<c:marker><c:symbol val="none"/>`). */
  markers?: boolean;
}

export interface ChartAxisScale {
  min?: number;
  max?: number;
  reversed?: boolean;
  logBase?: number;
}

export interface ChartData {
  kind: "bar" | "column" | "line" | "area" | "pie" | "doughnut";
  grouping: "clustered" | "stacked" | "percentStacked" | "standard";
  title: string | null;
  categories: string[];
  series: ChartSeries[];
  legend: "right" | "left" | "top" | "bottom" | null;
  /** Whether each value is written on its bar, point or slice. */
  dataLabels: boolean;
  /** Whether pie/doughnut data labels show percentages instead of raw values. */
  dataLabelPercent?: boolean;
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
  /** Whether serial dates in number formats use the 1904 epoch. */
  date1904?: boolean;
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

export interface ChartValueResolver {
  readonly date1904?: boolean;
  resolveText(formula: string): string | null;
  resolveCategories(
    formula: string,
    plotVisOnly: boolean,
    orientation?: "rows" | "columns",
  ): { labels: string[]; range: ChartSourceRange | null } | null;
  resolveValues(
    formula: string,
    plotVisOnly: boolean,
  ): {
    values: (number | null)[];
    formatCode: string | null;
    range: ChartSourceRange | null;
    orientation?: "rows" | "columns";
    unreadable?: boolean;
  } | null;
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

export function textStyle(
  holder: XmlElement | undefined,
  context: ColourContext,
): { size: number | null; colour: string | null } {
  const txPr = holder && child(holder, "txPr");
  const run = txPr ? descendants(txPr, "defRPr")[0] : undefined;
  const size = run?.attrs.sz !== undefined ? (Number(run.attrs.sz) / 100) * PX_PER_PT : null;
  return {
    size: size !== null && Number.isFinite(size) ? size : null,
    colour: run ? containerColour(fillElement(run), context) : null,
  };
}

export function lineColour(holder: XmlElement | undefined, context: ColourContext): string | null {
  const spPr = holder && child(holder, "spPr");
  const ln = spPr && child(spPr, "ln");
  return ln ? containerColour(fillElement(ln), context) : null;
}

export function ownFormat(holder: XmlElement | undefined): string | null {
  const format = holder && child(holder, "numFmt");
  if (!format || format.attrs.sourceLinked === "1") return null;
  const code = format.attrs.formatCode ?? "";
  return code && code !== "General" ? code : null;
}

const ACCENTS = ["accent1", "accent2", "accent3", "accent4", "accent5", "accent6"];

export function accentColour(index: number, context: ColourContext): string {
  const name = ACCENTS[index % ACCENTS.length] as string;
  const rgb = context.theme.colours[name] ?? { r: 68, g: 114, b: 196 };
  const round = Math.floor(index / ACCENTS.length);
  const factor = round === 0 ? 1 : round % 2 === 1 ? 0.6 : 0.8;
  return css({ r: rgb.r * factor, g: rgb.g * factor, b: rgb.b * factor, a: 1 });
}

export function cached(element: XmlElement | undefined, maxPoints?: number): string[] {
  if (!element) return [];
  const count = numberAttr(descendants(element, "ptCount")[0], "val", 0);
  const length = maxPoints !== undefined ? Math.min(count, maxPoints + 1) : count;
  const values: string[] = Array.from({ length }, () => "");
  const level = descendants(element, "lvl")[0] ?? element;
  for (const point of descendants(level, "pt")) {
    const index = numberAttr(point, "idx", values.length);
    if (maxPoints !== undefined && index > maxPoints) continue;
    values[index] = textOf(child(point, "v") ?? point);
  }
  return values;
}

export function cachedFormat(element: XmlElement | undefined): string | null {
  if (!element) return null;
  const code = descendants(element, "formatCode")[0];
  const text = code ? textOf(code).trim() : "";
  return text && text !== "General" ? text : null;
}

export function richText(element: XmlElement | undefined): string {
  if (!element) return "";
  return descendants(element, "p")
    .map((paragraph) => descendants(paragraph, "t").map(textOf).join(""))
    .join(" ")
    .trim();
}

export function formulaIn(element: XmlElement | undefined): string | null {
  if (!element) return null;
  const f = descendants(element, "f")[0];
  const text = f ? textOf(f).trim() : "";
  return text === "" ? null : text;
}

export function firstSourceRange(
  plot: XmlElement,
  resolver: ChartValueResolver | undefined,
): ChartSourceRange | null {
  if (!resolver) return null;
  let combined: ChartSourceRange | null = null;
  for (const ser of descendants(plot, "ser")) {
    for (const tag of ["val", "yVal", "cat", "xVal"] as const) {
      const formula = formulaIn(child(ser, tag));
      if (!formula) continue;
      const range = resolver.sourceRangeOf(formula);
      if (!range) continue;
      if (!combined) {
        combined = { ...range };
      } else if (combined.sheet === range.sheet) {
        combined.top = Math.min(combined.top, range.top);
        combined.bottom = Math.max(combined.bottom, range.bottom);
        combined.left = Math.min(combined.left, range.left);
        combined.right = Math.max(combined.right, range.right);
      }
    }
  }
  return combined;
}

export function chartTitleOf(chart: XmlElement, resolver?: ChartValueResolver): string | null {
  const titleElement = child(chart, "title");
  if (!titleElement) return null;
  const tx = child(titleElement, "tx");
  if (!tx) return null;
  const rich = richText(tx);
  if (rich) return rich;
  const formula = formulaIn(tx);
  if (formula && resolver) {
    const resolved = resolver.resolveText(formula);
    if (resolved) return resolved;
  }
  const str = cached(tx)[0]?.trim();
  return str || null;
}

export function readAxisScale(axis: XmlElement | undefined): ChartAxisScale | undefined {
  const scaling = axis && child(axis, "scaling");
  if (!scaling) return undefined;
  const minRaw = child(scaling, "min")?.attrs.val;
  const maxRaw = child(scaling, "max")?.attrs.val;
  const logRaw = child(scaling, "logBase")?.attrs.val;
  const reversed = child(scaling, "orientation")?.attrs.val === "maxMin";
  const min = minRaw !== undefined && Number.isFinite(Number(minRaw)) ? Number(minRaw) : undefined;
  const max = maxRaw !== undefined && Number.isFinite(Number(maxRaw)) ? Number(maxRaw) : undefined;
  const logBase =
    logRaw !== undefined && Number.isFinite(Number(logRaw)) ? Number(logRaw) : undefined;
  if (min === undefined && max === undefined && !reversed && logBase === undefined) {
    return undefined;
  }
  return {
    ...(min !== undefined && { min }),
    ...(max !== undefined && { max }),
    ...(reversed && { reversed: true }),
    ...(logBase !== undefined && { logBase }),
  };
}

export function formatCachedCategories(
  cat: XmlElement,
  values: string[],
  date1904: boolean,
): string[] {
  const fmt = cachedFormat(cat);
  if (!fmt || !isDateFormat(fmt)) return values;
  return values.map((raw) => {
    const n = Number(raw);
    return raw !== "" && Number.isFinite(n) ? serialToIso(n, date1904) : raw;
  });
}

export function defaultTextColour(context: ColourContext): string {
  const text = context.theme.colours[context.map.tx1 ?? "dk1"] ?? { r: 0, g: 0, b: 0 };
  const back = context.theme.colours[context.map.bg1 ?? "lt1"] ?? { r: 255, g: 255, b: 255 };
  const mix = (a: number, b: number) => a * 0.65 + b * 0.35;
  return css({ r: mix(text.r, back.r), g: mix(text.g, back.g), b: mix(text.b, back.b), a: 1 });
}

export function validateValueAxis(
  axis: ChartAxisScale | undefined,
  grouping: ChartData["grouping"],
  series: readonly ChartSeries[],
  strict: boolean,
): { scale: ChartAxisScale | undefined; invalid: boolean } {
  let valueAxis = axis;
  if (valueAxis?.logBase !== undefined) {
    const invalidLog =
      valueAxis.logBase <= 1 ||
      grouping === "stacked" ||
      grouping === "percentStacked" ||
      (valueAxis.min !== undefined && valueAxis.min <= 0) ||
      series.some((s) => s.values.some((v) => v !== null && v <= 0));
    if (invalidLog) {
      if (strict) return { scale: undefined, invalid: true };
      const { logBase: _drop, ...rest } = valueAxis;
      valueAxis = Object.keys(rest).length > 0 ? rest : undefined;
    }
  }
  if (
    valueAxis?.min !== undefined &&
    valueAxis?.max !== undefined &&
    valueAxis.min >= valueAxis.max
  ) {
    if (strict) return { scale: undefined, invalid: true };
    const { min: _min, max: _max, ...rest } = valueAxis;
    valueAxis = Object.keys(rest).length > 0 ? rest : undefined;
  }
  return { scale: valueAxis, invalid: false };
}

export function chartKindName(group: XmlElement | undefined): string | null {
  return group
    ? local(group.name)
        .replace(/3D/, "")
        .replace(/Chart$/, "")
    : null;
}

/** A chart's text for its labelled box: title, then each series with its values. */
export function chartLines(xml: string): string[] {
  const root = parseXml(xml);
  const lines: string[] = [];
  for (const title of descendants(root, "title")) {
    const text = descendants(title, "t").map(textOf).join("");
    if (text) lines.push(text);
  }
  for (const series of descendants(root, "ser")) {
    const name = descendants(child(series, "tx") ?? series, "v")[0];
    const categories = child(series, "cat");
    const values = child(series, "val") ?? child(series, "yVal");
    const labels = categories ? descendants(categories, "v").map(textOf) : [];
    const numbers = values ? descendants(values, "v").map(textOf) : [];
    const pairs = numbers.map((number, at) => (labels[at] ? `${labels[at]}: ${number}` : number));
    lines.push([name ? textOf(name) : "", pairs.join(", ")].filter(Boolean).join(" — "));
  }
  return lines.filter(Boolean);
}
