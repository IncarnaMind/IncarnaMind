/**
 * Data-label flag and number-format helpers shared by `officeChart.ts` and
 * `officeChartSeries.ts`: honours DrawingML `CT_Boolean` defaults, separates pie/doughnut
 * percentage formats from value formats when both are on, and reads `<c:separator>` (#4925).
 */
import { boolElementOn, isPercentFormat, ownFormat, pickLabelFormat } from "./officeChartXml";
import { child, elements, local, textOf, type XmlElement } from "./xml";

/** It is drawn once per slice, so a file can't make thousands of labels endlessly long with it. */
const MAX_SEPARATOR_LENGTH = 32;

/**
 * What stands between a label's value and percentage: what the file has, spaces too. An empty one
 * would run the two into another number ("117%"), so it is a comma.
 */
function separatorOf(element: XmlElement, xml: string): string {
  const written = textOf(element).slice(0, MAX_SEPARATOR_LENGTH);
  if (/[\p{L}\p{N}\p{P}\p{S}]/u.test(written)) return written;
  // The parser drops spaces and line breaks that stand alone between two tags.
  const raw = written || xml.slice(element.openEnd, element.end).replace(/<\/[^<]*$/, "");
  if (/[\r\n]/.test(raw)) return "\n";
  return /^[\t\p{Zs}]+$/u.test(raw) ? raw.slice(0, MAX_SEPARATOR_LENGTH) : ", ";
}

/** Reads a `<c:dLbls>` boolean flag with series-over-group precedence. */
export function dLblFlag(
  ser: XmlElement | undefined,
  group: XmlElement | undefined,
  tag: "showVal" | "showPercent",
): boolean {
  const serDLbls = ser && child(ser, "dLbls");
  const own = serDLbls && child(serDLbls, tag);
  if (own) return boolElementOn(own);
  const grpDLbls = group && child(group, "dLbls");
  return boolElementOn(grpDLbls && child(grpDLbls, tag));
}

function seriesOwnFormat(
  ser: XmlElement | undefined,
  group: XmlElement | undefined,
): string | null {
  const serDLbls = ser && child(ser, "dLbls");
  if (serDLbls && child(serDLbls, "numFmt")) return ownFormat(serDLbls);
  return ownFormat(group && child(group, "dLbls"));
}

function pointOwnFormats(ser: XmlElement): Map<number, string> {
  const out = new Map<number, string>();
  const serDLbls = child(ser, "dLbls");
  if (!serDLbls) return out;
  for (const item of elements(serDLbls)) {
    if (local(item.name) !== "dLbl") continue;
    const raw = child(item, "idx")?.attrs.val;
    const at = raw !== undefined ? Number(raw) : -1;
    const fmt = ownFormat(item);
    if (Number.isInteger(at) && at >= 0 && fmt !== null) out.set(at, fmt);
  }
  return out;
}

/** Resolves value and per-point percentage label formats for one series. */
export function resolveSeriesLabelFormats(input: {
  ser: XmlElement;
  group: XmlElement;
  round: boolean;
  valuesLength: number;
  cellFormats: (string | null)[] | null;
  valFormats: (string | null)[];
  seriesCacheFmt: string | null;
  labelAxisFallback: string | null;
}): {
  labelFormat: string | null;
  pointFormats?: (string | null)[];
  pointPercentFormats?: (string | null)[];
} {
  const { ser, group, round, valuesLength, cellFormats, valFormats, seriesCacheFmt } = input;
  const ownSeriesFmt = seriesOwnFormat(ser, group);
  const pointFmts = pointOwnFormats(ser);
  const bothRound = round && dLblFlag(ser, group, "showVal") && dLblFlag(ser, group, "showPercent");
  const valueOwn = (fmt: string | null | undefined) =>
    bothRound && isPercentFormat(fmt) ? null : fmt;

  const pointFormats = Array.from({ length: valuesLength }, (_, at) =>
    pickLabelFormat({
      label: valueOwn(pointFmts.get(at) ?? ownSeriesFmt),
      cell: cellFormats?.[at],
      pointSaved: valFormats[at],
      seriesSaved: seriesCacheFmt,
      axis: input.labelAxisFallback,
    }),
  );
  const pointPercentFormats =
    round && pointFmts.size > 0
      ? Array.from({ length: valuesLength }, (_, at) => {
          const p = pointFmts.get(at);
          return p && (!bothRound || isPercentFormat(p)) ? p : null;
        })
      : undefined;
  const uniform = pointFormats.every((fmt) => fmt === pointFormats[0]);
  const labelFormat =
    pointFormats[0] ??
    pickLabelFormat({
      label: valueOwn(ownSeriesFmt),
      seriesSaved: seriesCacheFmt,
      axis: input.labelAxisFallback,
    });
  return {
    labelFormat,
    ...(!uniform && { pointFormats }),
    ...(pointPercentFormats?.some((fmt) => fmt !== null) && { pointPercentFormats }),
  };
}

/**
 * Reads chart-level data-label flags, pie percentage format, separator and text holder. A round
 * chart's labels are those of its first series that has any: a doughnut may name only its second.
 */
export function readChartLabelOptions(input: {
  xml: string;
  groups: readonly XmlElement[];
  allDirectSer: readonly XmlElement[];
  round: boolean;
}): {
  showVal: boolean;
  showPercent: boolean;
  percentLabelFormat: string | null;
  dataLabelSeparator: string | undefined;
  labelHolder: XmlElement | undefined;
  valueOwnFormat: string | null;
} {
  const { xml, groups, allDirectSer, round } = input;
  const group = groups[0];
  const labelled =
    allDirectSer.find(
      (ser) => dLblFlag(ser, group, "showVal") || dLblFlag(ser, group, "showPercent"),
    ) ?? allDirectSer[0];
  const labelEls = [
    ...groups.map((g) => child(g, "dLbls")),
    ...allDirectSer.map((ser) => child(ser, "dLbls")),
  ].filter((each): each is XmlElement => each !== undefined);
  const labelHolder =
    allDirectSer.map((ser) => child(ser, "dLbls")).find((each) => each !== undefined) ??
    groups.map((g) => child(g, "dLbls")).find((each) => each !== undefined);
  const showVal = round
    ? dLblFlag(labelled, group, "showVal")
    : labelEls.some((each) => boolElementOn(child(each, "showVal")));
  const showPercent = round
    ? dLblFlag(labelled, group, "showPercent")
    : labelEls.some((each) => boolElementOn(child(each, "showPercent")));
  const rawOwn = round ? seriesOwnFormat(labelled, group) : ownFormat(labelHolder);
  const percentLabelFormat =
    round && showPercent && rawOwn && (!showVal || isPercentFormat(rawOwn)) ? rawOwn : null;
  const serDLbls = labelled && child(labelled, "dLbls");
  const grpDLbls = group && child(group, "dLbls");
  const sepEl =
    (serDLbls && child(serDLbls, "separator")) ?? (grpDLbls && child(grpDLbls, "separator"));
  const dataLabelSeparator = sepEl && separatorOf(sepEl, xml);
  const valueOwnFormat = round && showVal && showPercent && isPercentFormat(rawOwn) ? null : rawOwn;
  return {
    showVal,
    showPercent,
    percentLabelFormat,
    dataLabelSeparator,
    labelHolder,
    valueOwnFormat,
  };
}
