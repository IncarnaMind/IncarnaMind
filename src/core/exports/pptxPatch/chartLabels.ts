/**
 * The labels typed by hand on a chart's points (#5062). PowerPoint draws a point's own value where
 * nobody typed one, and leaves a typed one as it is, so a corrected bar would keep its old number.
 */
import type { Figure, Reading } from "../../../shared/figures";
import {
  child,
  descendants,
  elements,
  local,
  textOf,
  type XmlElement,
} from "../../documents/formats/xml";
import { figuresIn, NOT_WORDS } from "../packagePatch/leftFigures";
import { closeTag, endOf, type Splice, startOf } from "../packagePatch/text";
import { escapeXml } from "../wordml";

/** A point's new value, and the element that holds the one the chart draws. */
export interface PointWrite {
  shown: XmlElement;
  value: number;
}

const NUMBER = /\d(?:[\d.,' \u00a0\u202f]*\d)?/g;

/** Up to twelve digits, so 0.1 + 0.2 is written as 0.3. */
const tidy = (value: number): number => Number(value.toPrecision(12));
const decimalsOf = (value: number): number => String(tidy(value)).split(".")[1]?.length ?? 0;
const same = (a: number, b: number): boolean => Math.abs(a - b) <= Math.abs(b) * 1e-9;

/** How many of the plotted value one of the written number stands for: 1e6 in "4.2 million", 1 in "4.2". */
function stepsOf(
  { rangeTo }: Figure,
  { value, scale, unit, decimals }: Reading,
  plotted: number,
  alone: boolean,
) {
  if (rangeTo !== null || unit.kind === "points") return null;
  const written = unit.kind === "percent" ? value * 100 : value / scale;
  // "13 regions" beside 12.5 counts something else; "13" alone is the value rounded.
  const mayRound = Math.abs(written) >= 10 ** (1 - decimals) && (decimals > 0 || alone);
  for (const step of new Set([1, unit.kind === "percent" ? 0.01 : scale])) {
    const whole = plotted / step;
    if (same(written, whole)) return { step, decimals, rounded: false };
    if (mayRound && same(written, Number(whole.toFixed(decimals))))
      return { step, decimals, rounded: true };
  }
  return null;
}

/** `value` in the way `old` is written, which has `decimals` of them. */
function writtenAs(old: string, value: number, decimals: number, rounded: boolean): string {
  const marks = [...old].filter((char) => !/\d/.test(char));
  const mark = decimals > 0 ? (marks.pop() ?? ".") : marks[0] === "." ? "," : ".";
  const digits = tidy(Math.abs(value)).toFixed(
    rounded ? decimals : Math.max(decimals, decimalsOf(value)),
  );
  const [whole = "", part] = digits.split(".");
  const grouped = marks[0] ? whole.replace(/\B(?=(?:\d{3})+$)/g, marks[0]) : whole;
  return part ? `${grouped}${mark}${part}` : grouped;
}

/** Where a label's text says the old value, and the new one in its place; null unless it does once. */
function correctionIn(
  text: string,
  old: number,
  value: number,
): { from: number; to: number; text: string } | null {
  if (old === 0 || old < 0 !== value < 0) return null;
  // Full-width digits read as others; each is one character still.
  const plain = text.replace(/[\uff0c\uff0e\uff10-\uff19]/g, (char) => char.normalize("NFKC"));
  const said = figuresIn(plain).flatMap((figure) => {
    const readings = [figure, ...figure.ambiguous.flatMap((each) => each.readings)];
    const alone = figure.chars === plain.trim();
    const [found] = readings.flatMap((each) => stepsOf(figure, each, old, alone) ?? []);
    const numbers = [...plain.slice(figure.start, figure.end).matchAll(NUMBER)];
    const [number] = numbers;
    if (!found || !number || numbers.length > 1) return [];
    const from = figure.start + number.index;
    return [
      {
        from,
        to: from + number[0].length,
        text: writtenAs(number[0], value / found.step, found.decimals, found.rounded),
      },
    ];
  });
  return said.length === 1 ? (said[0] ?? null) : null;
}

/** The label's words with the new value in them, in the runs the old one stood in. */
function labelSplices(label: XmlElement, old: number, value: number): Splice[] {
  const pieces: { run: XmlElement | null; text: string; from: number }[] = [];
  let text = "";
  const add = (run: XmlElement | null, words: string) => {
    pieces.push({ run, text: words, from: text.length });
    text += words;
  };
  for (const paragraph of descendants(label, "a:p")) {
    for (const part of elements(paragraph)) {
      const run = part.name === "a:r" ? child(part, "a:t") : undefined;
      // A field's words are PowerPoint's own to fill in.
      if (run) add(run, textOf(run));
      else if (part.name === "a:fld" || part.name === "a:br") add(null, NOT_WORDS);
    }
    add(null, "\n");
  }
  const change = correctionIn(text, old, value);
  if (!change) return [];
  let put = false;
  return pieces.flatMap(({ run, text: words, from }) => {
    const [start, end] = [Math.max(change.from - from, 0), change.to - from];
    if (!run || start >= words.length || end <= 0) return [];
    const now = `${words.slice(0, start)}${put ? "" : change.text}${words.slice(end)}`;
    put = true;
    return [
      {
        from: run.openEnd ?? startOf(run),
        to: endOf(run) - closeTag(run).length,
        text: escapeXml(now),
      },
    ];
  });
}

/** Writes the points' values in the chart part, and in the labels typed on those points. */
export function pointSplices(root: XmlElement, writes: readonly PointWrite[]): Splice[] {
  const written = new Map(writes.map(({ shown, value }) => [shown, value]));
  const splices = writes.map(({ shown, value }) => ({
    from: startOf(shown),
    to: endOf(shown),
    text: `<c:v>${value}</c:v>`,
  }));
  for (const series of descendants(root, "c:ser")) {
    const values = child(series, "c:val") ?? child(series, "c:yVal");
    const labels = child(series, "c:dLbls");
    if (!values || !labels) continue;
    const points = new Map(descendants(values, "c:pt").map((each) => [each.attrs.idx, each]));
    for (const label of elements(labels).filter((each) => local(each.name) === "dLbl")) {
      const point = points.get(child(label, "c:idx")?.attrs.val);
      const shown = point && child(point, "c:v");
      const value = shown && written.get(shown);
      const typed = child(label, "c:tx");
      if (shown && value !== undefined && typed)
        splices.push(...labelSplices(typed, Number(textOf(shown)), value));
    }
  }
  return splices;
}
