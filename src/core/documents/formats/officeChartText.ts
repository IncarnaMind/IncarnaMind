/**
 * Text extraction and date-serial cache parsing for DrawingML charts (`officeChart.ts`):
 * shared by PowerPoint search/AI indexing (`pptx.ts`) and slide fallback boxes (`pptxDrawing.ts`),
 * inheriting categories across combo groups and formatting date serials (#4908). Pure.
 */
import { numberAttr } from "./drawingml";
import { isoDateToSerial } from "./numbers";
import {
  type CachedEntries,
  type ChartSourceRange,
  type ChartUnsupportedReason,
  type ChartValueResolver,
  MAX_FORMULA_LENGTH,
} from "./officeChartTypes";
import {
  cached,
  cachedCategoryFormat,
  cachedEntries,
  categoryAxisOf,
  chartTitleOf,
  completeCachedStrings,
  directChartGroups,
  directSeries,
  formatCachedCategories,
  formulaIn,
  isDaySerial,
  numbersAreDates,
} from "./officeChartXml";
import { child, elements, local, parseXml, textOf, type XmlElement } from "./xml";

/** The day a category stands for on a `<c:dateAx>`; null for text, a blank and a number that isn't a date. */
function dateSerials(
  axis: XmlElement,
  labels: readonly string[],
  numbers: readonly (number | null)[],
  format: string | null,
  date1904: boolean,
): (number | null)[] {
  const areDates = numbersAreDates(axis, format);
  return labels.map((label, at) => {
    const number = numbers[at] ?? null;
    if (number === null) return isoDateToSerial(label, date1904);
    return areDates && isDaySerial(number) ? number : null;
  });
}

/** Resolves a `<c:cat>` element's labels, their dates on a `<c:dateAx>` and their cell/cache format. */
export function resolveCategoryData(input: {
  cat: XmlElement;
  plotVisOnly: boolean;
  date1904: boolean;
  dateAxisEl: XmlElement | undefined;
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
  const { cat, plotVisOnly, date1904, dateAxisEl, maxPoints, valOrientation, resolver } = input;
  const fromCache = (entries: CachedEntries) => {
    const format = cachedCategoryFormat(cat, entries);
    const numbers = entries.values.map((raw) => {
      const number = Number(raw);
      return raw.trim() !== "" && Number.isFinite(number) ? number : null;
    });
    return {
      ok: true as const,
      categories: formatCachedCategories(cat, entries.values, date1904),
      dateSerials: dateAxisEl
        ? dateSerials(dateAxisEl, entries.values, numbers, format, date1904)
        : [],
      categoryFormat: format,
      sourceRange,
    };
  };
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
        dateSerials: dateAxisEl
          ? dateSerials(
              dateAxisEl,
              resolvedCat.labels,
              resolvedCat.numbers,
              resolvedCat.format,
              date1904,
            )
          : [],
        categoryFormat: resolvedCat.format,
        sourceRange,
      };
    }
    if (resolvedCat.status === "past-limit") {
      const catCache = cachedEntries(cat, maxPoints);
      if (!completeCachedStrings(catCache, resolvedCat.expectedCount)) {
        return { ok: false, reason: "no-data", sourceRange: resolvedCat.range ?? sourceRange };
      }
      return fromCache(catCache);
    }
    return {
      ok: false,
      reason: resolvedCat.status === "unreadable" ? "no-data" : "too-many-points",
      sourceRange: resolvedCat.range ?? sourceRange,
    };
  }
  return fromCache(cachedEntries(cat, maxPoints));
}

/**
 * The outer levels of two-level categories, each with the inner ones it covers ("FY2023: Q1, Q2"),
 * apart from the values so that a quote of them reads as it did before the levels were told apart.
 */
function outerLevels(cat: XmlElement): string {
  const ref = child(cat, "multiLvlStrRef");
  const cache = ref && child(ref, "multiLvlStrCache");
  const inner = cached(cat);
  const lines: string[] = [];
  for (const level of cache ? elements(cache).filter((each) => local(each.name) === "lvl") : []) {
    const points = elements(level)
      .filter((each) => local(each.name) === "pt")
      .map((point) => ({
        at: numberAttr(point, "idx", 0),
        label: textOf(child(point, "v") ?? point),
      }))
      .sort((a, b) => a.at - b.at);
    lines.push(
      points
        .map(
          ({ at, label }, index) =>
            `${label}: ${inner
              .slice(at, points[index + 1]?.at)
              .filter(Boolean)
              .join(", ")}`,
        )
        .join("; "),
    );
  }
  return lines.slice(1).join("\n");
}

function readSeriesLines(xml: string): {
  title: string | null;
  axisTitles: string[];
  series: { name: string; pairs: string; levels: string }[];
} {
  const root = parseXml(xml);
  const chart = child(root, "chart");
  if (!chart) return { title: null, axisTitles: [], series: [] };
  const title = chartTitleOf(chart);
  const plot = child(chart, "plotArea");
  if (!plot) return { title, axisTitles: [], series: [] };
  const date1904Attr = child(root, "date1904")?.attrs.val;
  const date1904 = date1904Attr === "1" || date1904Attr === "true";
  const firstDateAxis = elements(plot).find((each) => local(each.name) === "dateAx");
  const axisTitles = elements(plot)
    .filter((each) => /Ax$/.test(local(each.name)))
    .flatMap((axis) => chartTitleOf(axis) ?? []);
  let firstLabels: string[] = [];
  const series: { name: string; pairs: string; levels: string }[] = [];
  let levelsSaid = "";
  for (const group of directChartGroups(plot)) {
    const axis = categoryAxisOf(group, plot, firstDateAxis);
    const dateAxisEl = axis && local(axis.name) === "dateAx" ? axis : undefined;
    for (const ser of directSeries(group)) {
      const tx = child(ser, "tx");
      const name = tx ? (cached(tx)[0] ?? textOf(child(tx, "v") ?? "")).trim() : "";
      const catEl = child(ser, "cat") ?? child(ser, "xVal");
      const ownLabels = catEl
        ? formatCachedCategories(
            catEl,
            cached(catEl),
            date1904,
            dateAxisEl &&
              numbersAreDates(dateAxisEl, cachedCategoryFormat(catEl, cachedEntries(catEl))),
          )
        : [];
      if (firstLabels.length === 0 && ownLabels.length > 0) firstLabels = ownLabels;
      const labels = ownLabels.length > 0 ? ownLabels : firstLabels;
      const numbers = cached(child(ser, "val") ?? child(ser, "yVal"));
      // A category the chart saves no value for is on the slide all the same.
      const valueless = ownLabels.slice(numbers.length).filter(Boolean);
      const pairs = [
        ...numbers.map((number, at) => (labels[at] ? `${labels[at]}: ${number}` : number)),
        ...valueless.map((label) => `${label}: `),
      ].join(", ");
      const outer = catEl ? outerLevels(catEl) : "";
      if (name || pairs) series.push({ name, pairs, levels: outer === levelsSaid ? "" : outer });
      if (outer) levelsSaid = outer;
    }
  }
  return { title, axisTitles, series };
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
 * A chart's full text for search and AI indexing: its title and its axes', then every direct shown
 * series' name and category/value pairs (sharing categories across combo groups and formatting date
 * serials, #4908), with the outer level of two-level categories.
 */
export function chartText(xml: string): string {
  const { title, axisTitles, series } = readSeriesLines(xml);
  const pieces: string[] = [title ?? "", ...axisTitles];
  for (const each of series) {
    pieces.push(each.name, each.pairs, each.levels);
  }
  return pieces.filter(Boolean).join("\n");
}
