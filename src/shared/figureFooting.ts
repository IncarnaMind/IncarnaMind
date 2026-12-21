import { type Figure, type FigureUnit, type Reading, readFigures } from "./figures";
import { evaluateFormula, type FormulaInput, sameNumber } from "./formula";

export interface FootingEntry {
  id: string;
  label: string;
  figure: Figure | null;
  role?: "detail" | "subtotal" | "total" | "grand-total";
}

export interface FigureFooting {
  id: string;
  role: "subtotal" | "total" | "grand-total";
  componentIds: string[];
  excludedIds: string[];
  sum: number | null;
  difference: number | null;
  agrees: boolean | null;
  inability?: "missing-figure" | "unsettled-figure" | "no-components" | "calculation" | "precision";
}

/**
 * What a row's or column's label alone makes it. Only the bare words count:
 * "Total revenue" atop a statement isn't the sum of the rows above it, and the
 * User marks a row like it with Treat as a total.
 */
export function labelRole(label: string): NonNullable<FootingEntry["role"]> {
  switch (label.trim().toLowerCase()) {
    case "subtotal":
    case "小计":
      return "subtotal";
    case "total":
    case "合计":
      return "total";
    case "grand total":
    case "grand-total":
    case "grandtotal":
    case "总计":
      return "grand-total";
    default:
      return "detail";
  }
}

/**
 * Broader bare total labels used only in confirm-only footing: trailing colons ("Total:", "合计："),
 * "Sub-total" / "Sub total", and "Net total" / "Net-total" / "Nettotal".
 */
export function extendedLabelRole(label: string): NonNullable<FootingEntry["role"]> {
  const strict = labelRole(label);
  if (strict !== "detail") return strict;
  const normalized = label
    .trim()
    .replace(/[:：]\s*$/u, "")
    .trim()
    .replace(/\s+/gu, " ")
    .toLowerCase();
  switch (normalized) {
    case "subtotal":
    case "sub-total":
    case "sub total":
    case "小计":
      return "subtotal";
    case "total":
    case "net total":
    case "net-total":
    case "nettotal":
    case "合计":
      return "total";
    case "grand total":
    case "grand-total":
    case "grandtotal":
    case "总计":
      return "grand-total";
    default:
      return "detail";
  }
}

/**
 * Whether a single cell's text states only a bare total label and one figure ("Total — 400",
 * "合计 400"), returning its footing role; null for any other line (including "Total Energy plc 400").
 */
export function singleCellTotalRole(
  text: string,
): Exclude<NonNullable<FootingEntry["role"]>, "detail"> | null {
  const found = readFigures(text);
  if (found.length !== 1) return null;
  const [only] = found;
  if (!only) return null;
  const after = text.slice(only.end).trim();
  if (after !== "" && !/^[.。]$/u.test(after)) return null;
  const before = text
    .slice(0, only.start)
    .trim()
    .replace(/(?:\s+[-–—‒]|[:：—–‒])\s*$/u, "")
    .trim();
  const role = extendedLabelRole(before);
  return role === "detail" ? null : role;
}

const STRICT_SUBTRACT = /^(?:less(?=\s|[:：]|$)|减(?=\s|[:：]|$))/iu;
const DEDUCTION_LABEL =
  /(?:\b(?:less|discounts?|deductions?|rebates?|credits?|refunds?)\b|(?:^|[\s（(])减(?=\s|[:：）)]|$)|折扣|扣除|优惠)/iu;

function roleOf(entry: FootingEntry): NonNullable<FootingEntry["role"]> {
  return entry.role ?? labelRole(entry.label);
}

function input(name: string, reading: Reading): FormulaInput {
  return { ...reading, name, approximate: false };
}

function settled(figure: Figure): boolean {
  return (
    figure.ambiguous.length === 0 &&
    figure.rangeTo === null &&
    Number.isFinite(figure.value) &&
    Number.isFinite(figure.scale) &&
    figure.scale > 0 &&
    Number.isInteger(figure.decimals) &&
    figure.decimals >= 0
  );
}

function sameUnit(a: FigureUnit, b: FigureUnit): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "currency") return b.kind === "currency" && a.code === b.code;
  if (a.kind === "other") return b.kind === "other" && a.word === b.word;
  return true;
}

function sumReading(
  facts: FigureFooting,
  components: readonly FootingEntry[],
  statedFigure: Figure,
  subtractLabel: RegExp,
): FigureFooting {
  const stated = input("stated", statedFigure);
  let acc = { ...stated, name: "acc", value: 0 };
  for (const each of components) {
    if (!each.figure) return { ...facts, inability: "missing-figure" };
    const subtract = each.figure.value > 0 && subtractLabel.test(each.label.trim());
    const sum = evaluateFormula(subtract ? "SUM(acc, -next)" : "SUM(acc, next)", [
      acc,
      input("next", each.figure),
    ]);
    if (!sum.ok || typeof sum.value !== "number") return { ...facts, inability: "calculation" };
    acc = { ...acc, value: sum.value };
  }
  const difference = evaluateFormula("acc - stated", [acc, stated]);
  if (!difference.ok || typeof difference.value !== "number")
    return { ...facts, inability: "calculation" };
  const computed = { ...facts, sum: acc.value, difference: difference.value };
  const precision = statedFigure.precision;
  if (precision === null) return { ...computed, agrees: sameNumber(acc.value, stated.value) };
  if (precision === undefined || !Number.isFinite(precision) || precision <= 0)
    return { ...computed, inability: "precision" };
  const quantum = input("quantum", {
    value: precision,
    scale: 1,
    scaleWord: null,
    unit: statedFigure.unit,
    decimals: 0,
  });
  const agrees = evaluateFormula("ROUND(acc / quantum, 0) = ROUND(stated / quantum, 0)", [
    acc,
    quantum,
    stated,
  ]);
  if (!agrees.ok || typeof agrees.value !== "boolean")
    return { ...computed, inability: "calculation" };
  return { ...computed, agrees: agrees.value };
}

function footing(
  entry: FootingEntry,
  role: FigureFooting["role"],
  candidates: readonly FootingEntry[],
): FigureFooting | null {
  const components: FootingEntry[] = [];
  const excludedIds: string[] = [];
  for (const candidate of candidates) {
    const label = candidate.label.trim();
    const figure = candidate.figure;
    if (
      (!figure && label === "") ||
      /^(?:of\s+which\b|including\b|其中)/iu.test(label) ||
      (figure &&
        entry.figure &&
        settled(figure) &&
        settled(entry.figure) &&
        (!sameUnit(figure.unit, entry.figure.unit) || figure.scale !== entry.figure.scale))
    )
      excludedIds.push(candidate.id);
    else components.push(candidate);
  }
  const facts: FigureFooting = {
    id: entry.id,
    role,
    componentIds: components.map((each) => each.id),
    excludedIds,
    sum: null,
    difference: null,
    agrees: null,
  };
  if (!entry.figure || components.some((each) => !each.figure))
    return { ...facts, inability: "missing-figure" };
  if (!settled(entry.figure) || components.some((each) => each.figure && !settled(each.figure)))
    return { ...facts, inability: "unsettled-figure" };
  if (components.length === 0) return { ...facts, inability: "no-components" };

  const primary = sumReading(facts, components, entry.figure, STRICT_SUBTRACT);
  if (primary.agrees !== false) return primary;

  // Before saying "doesn't add up", try subtracting positive rows labelled as deductions (#2994).
  const hasDeduction = components.some(
    (each) => each.figure && each.figure.value > 0 && DEDUCTION_LABEL.test(each.label.trim()),
  );
  if (!hasDeduction) return primary;
  const deducted = sumReading(facts, components, entry.figure, DEDUCTION_LABEL);
  if (deducted.agrees === true) return deducted;
  return null;
}

/** Footing for an ordered row or column axis; differences are sum minus stated, in base units. */
export function figureFooting(entries: readonly FootingEntry[]): FigureFooting[] {
  const facts: FigureFooting[] = [];
  const ranks = { detail: 0, subtotal: 1, total: 2, "grand-total": 3 };
  const frontier: { entry: FootingEntry; rank: number }[] = [];
  for (const entry of entries) {
    const role = roleOf(entry);
    const rank = ranks[role];
    if (role !== "detail") {
      const components: FootingEntry[] = [];
      while (true) {
        const previous = frontier.at(-1);
        if (!previous || previous.rank >= rank) break;
        frontier.pop();
        components.push(previous.entry);
      }
      components.reverse();
      const result = footing(entry, role, components);
      if (result) facts.push(result);
    }
    frontier.push({ entry, rank });
  }
  return facts;
}
