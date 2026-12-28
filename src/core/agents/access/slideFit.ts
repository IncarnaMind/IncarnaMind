import { safeSlice } from "../resultBound";

const NOTES_LINE = "[speaker notes]";
const CHART_POINT_STEPS = [12, 6, 2, 1, 0] as const;
const NOTE_CHAR_STEPS = [2_000, 800, 200] as const;

interface SlideBoxPart {
  readonly header: string;
  readonly isChart: boolean;
  readonly lines: readonly string[];
}

function parseSlide(raw: string): { boxes: SlideBoxPart[]; notes: string[] } {
  const boxes: SlideBoxPart[] = [];
  const notes: string[] = [];
  let inNotes = false;
  let header: string | null = null;
  let lines: string[] = [];

  const flush = () => {
    if (header === null) return;
    boxes.push({
      header,
      isChart: header.startsWith("[chart,") || header === "[chart]",
      lines,
    });
    header = null;
    lines = [];
  };

  for (const row of raw.split("\n")) {
    if (row === NOTES_LINE) {
      flush();
      inNotes = true;
      continue;
    }
    if (inNotes) {
      notes.push(row);
      continue;
    }
    const match = /^(\[[^\]]+\])\s?(.*)$/u.exec(row);
    if (match) {
      flush();
      header = match[1] ?? "";
      lines = [match[2] ?? ""];
    } else if (header !== null) {
      lines.push(row.startsWith("  ") ? row.slice(2) : row);
    } else {
      boxes.push({ header: "", isChart: false, lines: [row] });
    }
  }
  flush();
  return { boxes, notes };
}

function renderSlide(boxes: readonly SlideBoxPart[], notes: readonly string[]): string {
  const out: string[] = [];
  for (const box of boxes) {
    if (!box.header) {
      out.push(...box.lines);
      continue;
    }
    out.push(box.lines.length > 0 ? `${box.header} ${box.lines.join("\n  ")}` : box.header);
  }
  if (notes.length > 0) out.push(NOTES_LINE, ...notes);
  return out.join("\n");
}

function isChartPoint(part: string): boolean {
  const trimmed = part.trim();
  return trimmed.includes(": ") || /^[-+$€£¥]?\d/u.test(trimmed);
}

function looksLikePointSeries(parts: readonly string[]): boolean {
  if (parts.length < 2) return false;
  let matched = 0;
  for (const part of parts.slice(0, 4)) {
    if (isChartPoint(part)) matched += 1;
  }
  return matched >= 2;
}

function shortenChartLine(line: string, maxPoints: number): string {
  const dash = line.indexOf(" — ");
  if (dash !== -1) {
    const head = line.slice(0, dash);
    const tail = line.slice(dash + 3);
    const parts = tail.split(", ").filter((each) => each !== "…");
    const isSeries =
      parts.length >= 2 || (parts.length === 1 && parts[0] !== undefined && isChartPoint(parts[0]));
    if (isSeries && parts.length > maxPoints) {
      return maxPoints > 0 ? `${head} — ${parts.slice(0, maxPoints).join(", ")}, …` : `${head} — …`;
    }
    return line;
  }
  const parts = line.split(", ").filter((each) => each !== "…");
  if (parts.length > maxPoints && looksLikePointSeries(parts)) {
    return maxPoints > 0 ? `${parts.slice(0, maxPoints).join(", ")}, …` : "…";
  }
  return line;
}

function shortenChartBoxes(boxes: readonly SlideBoxPart[], maxPoints: number): SlideBoxPart[] {
  return boxes.map((box) =>
    box.isChart
      ? { ...box, lines: box.lines.map((line) => shortenChartLine(line, maxPoints)) }
      : box,
  );
}

function clipNotes(notes: readonly string[], limit: number): string[] {
  const joined = notes.join("\n");
  if (joined.length <= limit) return [...notes];
  const cut = safeSlice(joined, Math.max(0, limit - 1))
    .trimEnd()
    .replace(/…+$/u, "");
  return cut ? [`${cut}…`] : [];
}

/**
 * Progressively shorter versions of a slide's text when keeping it whole would push a single
 * sentence past the result bound: chart points first (preserving title, axes, series names and
 * first points with "…"), then speaker notes, stopping before dropping the slide altogether.
 */
export function slideCandidates(raw: string): string[] {
  const { boxes, notes } = parseSlide(raw);
  const out: string[] = [];
  const seen = new Set<string>([raw]);
  const push = (text: string) => {
    if (text && text.length < raw.length && !seen.has(text)) {
      seen.add(text);
      out.push(text);
    }
  };

  const chartBoxesByStep = new Map<number, SlideBoxPart[]>();
  let chartsShortened = false;
  for (const pts of CHART_POINT_STEPS) {
    const shortened = shortenChartBoxes(boxes, pts);
    chartBoxesByStep.set(pts, shortened);
    const rendered = renderSlide(shortened, notes);
    if (rendered.length < raw.length) chartsShortened = true;
    push(rendered);
  }

  if (notes.length > 0) {
    const noteBaseBoxes = chartsShortened ? (chartBoxesByStep.get(6) ?? boxes) : boxes;
    for (const limit of NOTE_CHAR_STEPS) {
      push(renderSlide(noteBaseBoxes, clipNotes(notes, limit)));
    }
    push(renderSlide(noteBaseBoxes, []));
    if (chartsShortened) {
      push(renderSlide(chartBoxesByStep.get(1) ?? noteBaseBoxes, []));
      push(renderSlide(chartBoxesByStep.get(0) ?? noteBaseBoxes, []));
    }
  }
  return out;
}
