/**
 * Text extraction and date-serial cache parsing for DrawingML charts (`officeChart.ts`):
 * shared by PowerPoint search/AI indexing (`pptx.ts`) and slide fallback boxes (`pptxDrawing.ts`),
 * inheriting categories across combo groups and formatting date serials (#4908). Pure.
 */
import { numberAttr } from "./drawingml";
import { displayNumber } from "./numberDisplay";
import { isDateFormat, isoDateToSerial } from "./numbers";
import { formatNumber } from "./numberText";
import {
  type CachedEntries,
  type ChartSourceRange,
  type ChartUnsupportedReason,
  type ChartValueResolver,
  MAX_FORMULA_LENGTH,
} from "./officeChartTypes";
import {
  boolElementOn,
  cached,
  cachedCategoryFormat,
  cachedEntries,
  cachedFormat,
  categoryAxisOf,
  chartTitleOf,
  completeCachedStrings,
  directChartGroups,
  directSeries,
  formatCachedCategories,
  formulaIn,
  isDaySerial,
  isGeneralFormat,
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

/** Resolves a `<c:cat>` element's labels, their dates where the axis or the cells write dates, and their cell/cache format. */
export function resolveCategoryData(input: {
  cat: XmlElement;
  plotVisOnly: boolean;
  date1904: boolean;
  categoryAxisEl: XmlElement | undefined;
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
  const { cat, plotVisOnly, date1904, categoryAxisEl, maxPoints, valOrientation, resolver } = input;
  const fromCache = (entries: CachedEntries) => {
    const format = cachedCategoryFormat(cat, entries);
    const numbers = entries.values.map((raw) => {
      const number = Number(raw);
      return raw.trim() !== "" && Number.isFinite(number) ? number : null;
    });
    return {
      ok: true as const,
      categories: formatCachedCategories(cat, entries.values, date1904),
      dateSerials: categoryAxisEl
        ? dateSerials(categoryAxisEl, entries.values, numbers, format, date1904)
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
        dateSerials: categoryAxisEl
          ? dateSerials(
              categoryAxisEl,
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
 * Writes the dates on a `<c:catAx>` in the axis' own date format, and flags the ones a coarse
 * format such as `yyyy-mm` makes read the same, so that the axis names each change once (#4925).
 * Labels that all read the same stay as they are, on every point, as in Excel.
 */
export function refineCategoryDates(input: {
  categories: string[];
  dateSerials: readonly (number | null)[];
  categoryFormat: string | null;
  catAxisOwnFormat: string | null;
  date1904: boolean;
}): { categories: string[]; dedupeCategoryLabels: boolean } {
  const { categories, dateSerials, categoryFormat, catAxisOwnFormat, date1904 } = input;
  const effectiveFmt = catAxisOwnFormat ?? categoryFormat;
  if (
    categories.length < 2 ||
    dateSerials.length === 0 ||
    !effectiveFmt ||
    !isDateFormat(effectiveFmt)
  ) {
    return { categories, dedupeCategoryLabels: false };
  }
  const serialSet = new Set<number>();
  for (const s of dateSerials) {
    if (s !== null && Number.isFinite(s)) serialSet.add(s);
  }
  if (serialSet.size < 2) return { categories, dedupeCategoryLabels: false };

  // A year written as a plain number is no serial: 2021 would read 1905.
  const cellsAreDates = categoryFormat !== null && isDateFormat(categoryFormat);
  const holdsYears = !cellsAreDates && [...serialSet].some((s) => s >= 1000 && s < 3000);
  const formatted =
    catAxisOwnFormat && isDateFormat(catAxisOwnFormat) && !holdsYears
      ? categories.map((raw, at) => {
          const s = dateSerials[at];
          return s !== null && s !== undefined && Number.isFinite(s)
            ? displayNumber(s, catAxisOwnFormat, { date1904, generalWidth: 11 }).text
            : raw;
        })
      : categories;

  const labelSet = new Set<string>();
  let hasConsecutiveRepeat = false;
  for (let at = 0; at < formatted.length; at++) {
    const s = dateSerials[at];
    if (s === null || s === undefined || !Number.isFinite(s)) continue;
    const label = formatted[at] ?? "";
    if (label !== "") labelSet.add(label);
    if (at > 0 && label !== "" && label === formatted[at - 1] && s !== dateSerials[at - 1]) {
      hasConsecutiveRepeat = true;
    }
  }
  return { categories: formatted, dedupeCategoryLabels: hasConsecutiveRepeat && labelSet.size > 1 };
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

/** A series' values as its cells' number formats show them, as a sheet's cells are read (#5198). */
function shownValues(values: XmlElement | undefined, date1904: boolean): string[] {
  const { values: numbers, formats } = cachedEntries(values);
  const format = values ? cachedFormat(values) : null;
  return numbers.map((raw, at) => {
    const code = formats[at] ?? format;
    const number = Number(raw);
    const plain = !code || isGeneralFormat(code) || raw.trim() === "" || !Number.isFinite(number);
    return plain ? raw : formatNumber(number, code, date1904).trim();
  });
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
  const date1904 = boolElementOn(child(root, "date1904"));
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
      const numbers = shownValues(child(ser, "val") ?? child(ser, "yVal"), date1904);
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

/** A chart's text for its labelled box: title, axes, then each direct shown series with its values. */
export function chartLines(xml: string): string[] {
  const { title, axisTitles, series } = readSeriesLines(xml);
  const lines: string[] = [];
  if (title) lines.push(title);
  for (const axis of axisTitles) lines.push(axis);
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
