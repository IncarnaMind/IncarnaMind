/**
 * DrawingML chart XML, cache, colour, format-priority and axis helpers shared by `officeChart.ts`
 * and `officeChartSeries.ts`. Reads direct chart/series/cache children rather than deep
 * descendant walks so adversarial deeply-nested elements stay linear. Pure.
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
  type ChartSourceRange,
  type ChartValueResolver,
  MAX_CHART_POINTS,
  MAX_FORMULA_LENGTH,
  MAX_SLIDE_POINTS,
} from "./officeChartTypes";
import { child, elements, local, textOf, type XmlElement } from "./xml";

export const isGeneralFormat = (code: string | null | undefined): boolean =>
  code !== null && code !== undefined && /^general$/i.test(code.trim());

/** DrawingML `CT_Boolean`: a bare element with no `val` attribute means true. */
export const boolElementOn = (element: XmlElement | undefined): boolean =>
  element !== undefined && element.attrs.val !== "0" && element.attrs.val !== "false";

/** Whether the positive section of an Excel number format contains an unquoted `%`. */
export function isPercentFormat(code: string | null | undefined): boolean {
  if (!code) return false;
  for (let at = 0; at < code.length; at++) {
    const ch = code[at] as string;
    if (ch === ";") break;
    if (ch === '"') {
      const end = code.indexOf('"', at + 1);
      if (end < 0) break;
      at = end;
    } else if (ch === "[") {
      const end = code.indexOf("]", at + 1);
      if (end < 0) break;
      at = end;
    } else if (ch === "\\" || ch === "_" || ch === "*") {
      at++;
    } else if (ch === "%") {
      return true;
    }
  }
  return false;
}

/**
 * Picks a label's number format in Excel's order: the label's own, the cell's own, the point's
 * saved one, the series' saved one, then the axis' one. Explicit "General" at any step ends the
 * search and returns "General" rather than falling through to a later format.
 */
export function pickLabelFormat(steps: {
  label?: string | null;
  cell?: string | null;
  pointSaved?: string | null;
  seriesSaved?: string | null;
  axis?: string | null;
}): string | null {
  for (const candidate of [
    steps.label,
    steps.cell,
    steps.pointSaved,
    steps.seriesSaved,
    steps.axis,
  ]) {
    const trimmed = candidate?.trim();
    if (trimmed) return isGeneralFormat(trimmed) ? "General" : trimmed;
  }
  return null;
}

export function directChartGroups(plot: XmlElement): XmlElement[] {
  return elements(plot).filter((each) => /Chart$/.test(local(each.name)));
}

export function directSeries(group: XmlElement): XmlElement[] {
  return elements(group).filter((each) => local(each.name) === "ser");
}

/** The category axis a chart group names, or the plot's `other` when the file ties them by no id. */
export function categoryAxisOf(
  group: XmlElement,
  plot: XmlElement,
  other: XmlElement | undefined,
): XmlElement | undefined {
  const ids = new Set(
    elements(group)
      .filter((each) => local(each.name) === "axId")
      .map((each) => each.attrs.val),
  );
  return (
    elements(plot).find((axis) => {
      const id = child(axis, "axId")?.attrs.val;
      return /^(cat|date)Ax$/.test(local(axis.name)) && id !== undefined && ids.has(id);
    }) ?? other
  );
}

function refOrSelf(element: XmlElement): XmlElement {
  return (
    child(element, "numRef") ??
    child(element, "strRef") ??
    child(element, "multiLvlStrRef") ??
    element
  );
}

function cacheOf(element: XmlElement | undefined): XmlElement | undefined {
  if (!element) return undefined;
  const holder = refOrSelf(element);
  return (
    child(holder, "numCache") ??
    child(holder, "strCache") ??
    child(holder, "multiLvlStrCache") ??
    child(holder, "numLit") ??
    child(holder, "strLit")
  );
}

export function textStyle(
  holder: XmlElement | undefined,
  context: ColourContext,
): { size: number | null; colour: string | null } {
  const txPr = holder && child(holder, "txPr");
  const p = txPr && child(txPr, "p");
  const pPr = p && child(p, "pPr");
  const run = pPr && child(pPr, "defRPr");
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

/** Explicit unlinked `<c:numFmt formatCode="..."/>`; preserves "General" as a format. */
export function ownFormat(holder: XmlElement | undefined): string | null {
  const format = holder && child(holder, "numFmt");
  if (!format || format.attrs.sourceLinked === "1") return null;
  const code = (format.attrs.formatCode ?? "").trim();
  if (!code) return null;
  return isGeneralFormat(code) ? "General" : code;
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
  const cache = cacheOf(element);
  if (!cache) return { values: [], present: [], formats: [] };
  const count = numberAttr(child(cache, "ptCount"), "val", 0);
  const length = Math.min(Math.max(0, count), maxPoints + 1);
  const values: string[] = Array.from({ length }, () => "");
  const present: boolean[] = Array.from({ length }, () => false);
  const formats: (string | null)[] = Array.from({ length }, () => null);
  const level = child(cache, "lvl") ?? cache;
  for (const point of elements(level)) {
    if (local(point.name) !== "pt") continue;
    const index = numberAttr(point, "idx", values.length);
    if (index < 0 || index > maxPoints) continue;
    values[index] = textOf(child(point, "v") ?? point);
    present[index] = true;
    const fmt = point.attrs.formatCode?.trim();
    if (fmt) formats[index] = isGeneralFormat(fmt) ? "General" : fmt;
  }
  return { values, present, formats };
}

export function cached(element: XmlElement | undefined, maxPoints = MAX_SLIDE_POINTS): string[] {
  return cachedEntries(element, maxPoints).values;
}

export function completeCachedNumbers(
  entries: CachedEntries,
  expected: number | null,
): (number | null)[] | null {
  const len = entries.values.length;
  if (len <= 0 || len > MAX_CHART_POINTS) return null;
  if (expected !== null && len !== expected) return null;
  const out: (number | null)[] = [];
  for (let i = 0; i < len; i++) {
    if (!entries.present[i]) return null;
    const raw = entries.values[i] ?? "";
    const num = Number(raw);
    if (raw === "" || !Number.isFinite(num)) return null;
    out.push(num);
  }
  return out;
}

export function completeCachedStrings(
  entries: CachedEntries,
  expected: number | null,
): string[] | null {
  const len = entries.values.length;
  if (len <= 0 || len > MAX_CHART_POINTS) return null;
  if (expected !== null && len !== expected) return null;
  for (let i = 0; i < len; i++) if (!entries.present[i]) return null;
  return entries.values;
}

export function cachedFormat(element: XmlElement | undefined): string | null {
  const cache = cacheOf(element);
  const code = cache && child(cache, "formatCode");
  const text = code ? textOf(code).trim() : "";
  if (!text) return null;
  return isGeneralFormat(text) ? "General" : text;
}

export function richText(element: XmlElement | undefined): string {
  if (!element) return "";
  const rich = child(element, "rich") ?? element;
  return elements(rich)
    .filter((each) => local(each.name) === "p")
    .map((paragraph) =>
      elements(paragraph)
        .filter((each) => local(each.name) === "r" || local(each.name) === "fld")
        .map((run) => textOf(child(run, "t") ?? ""))
        .join(""),
    )
    .join(" ")
    .trim();
}

export function formulaIn(element: XmlElement | undefined): string | null {
  if (!element) return null;
  const f = child(refOrSelf(element), "f");
  const text = f ? textOf(f).trim() : "";
  return text === "" ? null : text;
}

export function firstSourceRange(
  plot: XmlElement,
  resolver: ChartValueResolver | undefined,
): ChartSourceRange | null {
  if (!resolver) return null;
  let combined: ChartSourceRange | null = null;
  for (const group of directChartGroups(plot)) {
    for (const ser of directSeries(group)) {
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
  const str = (cached(tx)[0] ?? textOf(child(tx, "v") ?? "")).trim();
  return str || null;
}

/** The saved categories' number format: one that isn't a date's when any of them has such a one. */
export function cachedCategoryFormat(cat: XmlElement, entries: CachedEntries): string | null {
  return entries.formats.find((code) => code && !isDateFormat(code)) ?? cachedFormat(cat);
}

/** The last day Excel writes, 31 December 9999. */
const LAST_SERIAL = 2_958_465;

export const isDaySerial = (value: number): boolean => value >= 0 && value < LAST_SERIAL + 1;

/**
 * Whether the numbers on a `<c:dateAx>` are dates: by the axis' own number format or their cells',
 * never by their size, so years written as plain numbers stay numbers.
 */
export function numbersAreDates(axis: XmlElement, cellFormat: string | null): boolean {
  const own = ownFormat(axis);
  if (own && isDateFormat(own)) return true;
  return isDateFormat(cellFormat ?? child(axis, "numFmt")?.attrs.formatCode ?? "General");
}

export function formatCachedCategories(
  cat: XmlElement,
  values: string[],
  date1904: boolean,
  areDates = false,
): string[] {
  const fmt = cachedFormat(cat);
  if (!areDates && (!fmt || !isDateFormat(fmt))) return values;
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

export function chartKindName(group: XmlElement | undefined): string | null {
  return group
    ? local(group.name)
        .replace(/3D/, "")
        .replace(/Chart$/, "")
    : null;
}
