/**
 * Text extraction and date-serial cache parsing for DrawingML charts (`officeChart.ts`):
 * shared by PowerPoint search/AI indexing (`pptx.ts`) and slide fallback boxes (`pptxDrawing.ts`),
 * inheriting categories across combo groups and formatting date serials (#4908). Pure.
 */
import { isoDateToSerial } from "./numbers";
import {
  type ChartSourceRange,
  type ChartUnsupportedReason,
  type ChartValueResolver,
  MAX_FORMULA_LENGTH,
  MAX_SLIDE_POINTS,
} from "./officeChartTypes";
import {
  cached,
  cachedEntries,
  cachedFormat,
  chartTitleOf,
  completeCachedStrings,
  directChartGroups,
  directSeries,
  formatCachedCategories,
  formulaIn,
} from "./officeChartXml";
import { child, elements, local, parseXml, textOf, type XmlElement } from "./xml";

/** Parses an Excel serial number or ISO date string into an Excel serial day. */
export function parseDateSerial(raw: string, date1904: boolean): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const num = Number(trimmed);
  if (Number.isFinite(num)) return num;
  return isoDateToSerial(trimmed, date1904);
}

/** Resolves a `<c:cat>` element's labels, date serials (for `<c:dateAx>`) and cell/cache format. */
export function resolveCategoryData(input: {
  cat: XmlElement;
  plotVisOnly: boolean;
  date1904: boolean;
  isDateAxis: boolean;
  maxPoints: number;
  valOrientation: "rows" | "columns" | undefined;
  resolver: ChartValueResolver | undefined;
  sourceRange: ChartSourceRange | null;
}):
  | {
      ok: true;
      categories: string[];
      dateSerials: (number | null)[];
      categoryFormat: string | null;
      sourceRange: ChartSourceRange | null;
    }
  | { ok: false; reason: ChartUnsupportedReason; sourceRange: ChartSourceRange | null } {
  const { cat, plotVisOnly, date1904, isDateAxis, maxPoints, valOrientation, resolver } = input;
  let sourceRange = input.sourceRange;
  const catFormula = formulaIn(cat);
  if (resolver !== undefined && catFormula && catFormula.length > MAX_FORMULA_LENGTH) {
    return { ok: false, reason: "no-data", sourceRange: null };
  }
  const resolvedCat =
    catFormula && resolver
      ? resolver.resolveCategories(catFormula, plotVisOnly, valOrientation)
      : null;
  if (resolvedCat) {
    sourceRange ??= resolvedCat.range;
    if (resolvedCat.status === "ok") {
      return {
        ok: true,
        categories: resolvedCat.labels,
        dateSerials: isDateAxis
          ? (resolvedCat.serials ?? resolvedCat.labels.map((s) => parseDateSerial(s, date1904)))
          : [],
        categoryFormat: isDateAxis ? (resolvedCat.format ?? cachedFormat(cat)) : null,
        sourceRange,
      };
    }
    if (resolvedCat.status === "past-limit") {
      const catCache = cachedEntries(cat, maxPoints);
      const saved = completeCachedStrings(catCache, resolvedCat.expectedCount);
      if (!saved) {
        return { ok: false, reason: "no-data", sourceRange: resolvedCat.range ?? sourceRange };
      }
      return {
        ok: true,
        categories: formatCachedCategories(cat, saved, date1904, isDateAxis),
        dateSerials: isDateAxis ? saved.map((s) => parseDateSerial(s, date1904)) : [],
        categoryFormat: isDateAxis ? cachedFormat(cat) : null,
        sourceRange,
      };
    }
    return {
      ok: false,
      reason: resolvedCat.status === "unreadable" ? "no-data" : "too-many-points",
      sourceRange: resolvedCat.range ?? sourceRange,
    };
  }
  const rawCat = cached(cat, maxPoints);
  return {
    ok: true,
    categories: formatCachedCategories(cat, rawCat, date1904, isDateAxis),
    dateSerials: isDateAxis ? rawCat.map((s) => parseDateSerial(s, date1904)) : [],
    categoryFormat: isDateAxis ? cachedFormat(cat) : null,
    sourceRange,
  };
}

/** Reads raw date serials from a category cache (numeric serials or ISO date strings). */
export function cachedDateSerials(
  cat: XmlElement | undefined,
  date1904: boolean,
  maxPoints = MAX_SLIDE_POINTS,
): (number | null)[] {
  if (!cat) return [];
  return cached(cat, maxPoints).map((raw) => parseDateSerial(raw, date1904));
}

function readSeriesLines(xml: string): {
  title: string | null;
  series: { name: string; pairs: string }[];
} {
  const root = parseXml(xml);
  const chart = child(root, "chart");
  if (!chart) return { title: null, series: [] };
  const title = chartTitleOf(chart);
  const plot = child(chart, "plotArea");
  if (!plot) return { title, series: [] };
  const date1904Attr = child(root, "date1904")?.attrs.val;
  const date1904 = date1904Attr === "1" || date1904Attr === "true";
  const hasDateAx = elements(plot).some((each) => local(each.name) === "dateAx");
  let firstLabels: string[] = [];
  const series: { name: string; pairs: string }[] = [];
  for (const group of directChartGroups(plot)) {
    for (const ser of directSeries(group)) {
      const tx = child(ser, "tx");
      const name = tx ? (cached(tx)[0] ?? textOf(child(tx, "v") ?? "")).trim() : "";
      const catEl = child(ser, "cat") ?? child(ser, "xVal");
      const ownLabels = catEl
        ? formatCachedCategories(catEl, cached(catEl), date1904, hasDateAx)
        : [];
      if (firstLabels.length === 0 && ownLabels.length > 0) firstLabels = ownLabels;
      const labels = ownLabels.length > 0 ? ownLabels : firstLabels;
      const numbers = cached(child(ser, "val") ?? child(ser, "yVal"));
      const pairs = numbers
        .map((number, at) => (labels[at] ? `${labels[at]}: ${number}` : number))
        .join(", ");
      if (name || pairs) series.push({ name, pairs });
    }
  }
  return { title, series };
}

/** A chart's text for its labelled box: title, then each direct shown series with its values. */
export function chartLines(xml: string): string[] {
  const { title, series } = readSeriesLines(xml);
  const lines: string[] = [];
  if (title) lines.push(title);
  for (const each of series) {
    lines.push([each.name, each.pairs].filter(Boolean).join(" — "));
  }
  return lines.filter(Boolean);
}

/**
 * A chart's full text for search and AI indexing: title, then every direct shown series' name and
 * category/value pairs (sharing categories across combo groups and formatting date serials, #4908).
 */
export function chartText(xml: string): string {
  const { title, series } = readSeriesLines(xml);
  const pieces: string[] = [];
  if (title) pieces.push(title);
  for (const each of series) {
    if (each.name) pieces.push(each.name);
    if (each.pairs) pieces.push(each.pairs);
  }
  return pieces.filter(Boolean).join("\n");
}
