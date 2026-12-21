/**
 * DrawingML chart XML, cache, colour and axis helpers shared by `officeChart.ts` and
 * `officeChartSeries.ts`. Pure.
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
import {
  type CachedEntries,
  type ChartAxisScale,
  type ChartData,
  type ChartSeries,
  type ChartSourceRange,
  type ChartValueResolver,
  MAX_CHART_POINTS,
  MAX_FORMULA_LENGTH,
  MAX_SLIDE_POINTS,
} from "./officeChartTypes";
import { child, descendants, local, parseXml, textOf, type XmlElement } from "./xml";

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

export function cachedEntries(
  element: XmlElement | undefined,
  maxPoints = MAX_SLIDE_POINTS,
): CachedEntries {
  if (!element) return { values: [], present: [], formats: [] };
  const count = numberAttr(descendants(element, "ptCount")[0], "val", 0);
  const length = Math.min(Math.max(0, count), maxPoints + 1);
  const values: string[] = Array.from({ length }, () => "");
  const present: boolean[] = Array.from({ length }, () => false);
  const formats: (string | null)[] = Array.from({ length }, () => null);
  const level = descendants(element, "lvl")[0] ?? element;
  for (const point of descendants(level, "pt")) {
    const index = numberAttr(point, "idx", values.length);
    if (index < 0 || index > maxPoints) continue;
    values[index] = textOf(child(point, "v") ?? point);
    present[index] = true;
    const fmt = point.attrs.formatCode?.trim();
    if (fmt && fmt !== "General") formats[index] = fmt;
  }
  return { values, present, formats };
}

export function cached(element: XmlElement | undefined, maxPoints = MAX_SLIDE_POINTS): string[] {
  return cachedEntries(element, maxPoints).values;
}

export function completeCachedNumbers(
  entries: CachedEntries,
  expected: number,
): (number | null)[] | null {
  if (expected <= 0 || expected > MAX_CHART_POINTS || entries.values.length !== expected) {
    return null;
  }
  const out: (number | null)[] = [];
  for (let i = 0; i < expected; i++) {
    if (!entries.present[i]) return null;
    const raw = entries.values[i] ?? "";
    const num = Number(raw);
    if (raw === "" || !Number.isFinite(num)) return null;
    out.push(num);
  }
  return out;
}

export function completeCachedStrings(entries: CachedEntries, expected: number): string[] | null {
  if (expected <= 0 || expected > MAX_CHART_POINTS || entries.values.length !== expected) {
    return null;
  }
  for (let i = 0; i < expected; i++) if (!entries.present[i]) return null;
  return entries.values;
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
      if (!formula || formula.length > MAX_FORMULA_LENGTH) continue;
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
  if (formula && formula.length <= MAX_FORMULA_LENGTH && resolver) {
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
