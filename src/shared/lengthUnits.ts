/**
 * Measurement units for table column widths, row heights and picture sizes (#4045).
 * Everything stored in a Note is in canonical 96-DPI CSS pixels (1 in = 96 px = 1440 twips,
 * 1 px = 15 twips = 0.75 pt = 9525 EMU); the interface formats and parses them in the unit
 * the User's region uses (inches in the US, Liberia and Myanmar; centimetres elsewhere, as
 * Word and CLDR do).
 */

export type LengthUnit = "cm" | "in";

export const PX_PER_INCH = 96;
export const CM_PER_INCH = 2.54;
export const PX_PER_CM = PX_PER_INCH / CM_PER_INCH;
export const PX_PER_MM = PX_PER_CM / 10;
export const PX_PER_PT = PX_PER_INCH / 72;
export const TWIPS_PER_PX = 15;

const INCH_REGIONS: ReadonlySet<string> = new Set(["US", "LR", "MM"]);
const regionCache = new Map<string, string>();

/** Extracts an uppercase ISO 3166 region code from a bare region ("US") or BCP-47 tag ("en-US"). */
function regionCode(regionOrLocale: string): string {
  const trimmed = regionOrLocale.trim();
  if (!trimmed) return "";
  const cached = regionCache.get(trimmed);
  if (cached !== undefined) return cached;
  let region = "";
  if (/^[A-Za-z]{2}$/.test(trimmed)) {
    region = trimmed.toUpperCase();
  } else {
    // Read an explicit 2-letter BCP-47 region subtag before falling back to Intl.Locale.maximize(),
    // which loads ICU likely-subtags data synchronously on first call (#1741).
    const parts = trimmed.split(/[-_]/);
    if ((parts[0]?.length ?? 0) >= 2) {
      for (let i = 1; i < parts.length; i++) {
        const part = parts[i] ?? "";
        if (part.length === 1) break;
        if (/^[A-Za-z]{2}$/.test(part)) {
          const upper = part.toUpperCase();
          if (upper !== "ZZ") region = upper;
          break;
        }
      }
    }
    if (!region) {
      try {
        region = new Intl.Locale(trimmed.replace(/_/g, "-")).maximize().region?.toUpperCase() ?? "";
      } catch {
        const tail = parts[parts.length - 1] ?? "";
        region = /^[A-Za-z]{2}$/.test(tail) ? tail.toUpperCase() : "";
      }
    }
  }
  if (regionCache.size >= 64) regionCache.clear();
  regionCache.set(trimmed, region);
  return region;
}

/** The measurement unit a region uses in Word: inches for US/LR/MM, centimetres elsewhere. */
export function lengthUnitFor(regionOrLocale: string): LengthUnit {
  return INCH_REGIONS.has(regionCode(regionOrLocale)) ? "in" : "cm";
}

/** Canonical px to the chosen unit. */
export function pxToUnit(px: number, unit: LengthUnit): number {
  return unit === "in" ? px / PX_PER_INCH : px / PX_PER_CM;
}

/** Chosen unit to canonical px, rounded to 2 decimal places for exact twip round-trips. */
export function unitToPx(value: number, unit: LengthUnit): number {
  const raw = unit === "in" ? value * PX_PER_INCH : value * PX_PER_CM;
  return roundPx(raw);
}

/** Rounds canonical px to 2 decimal places: every integer twip round-trips losslessly (`15 * 0.005 < 0.5`). */
export function roundPx(px: number): number {
  return Math.round(px * 100) / 100;
}

/** Word twips (1/1440 in) to canonical 96-DPI px, lossless on round-trip via `pxToTwips`. */
export function twipsToExactPx(twips: number): number {
  return roundPx(twips / TWIPS_PER_PX);
}

/** Canonical 96-DPI px to integer Word twips (1/1440 in). */
export function pxToTwips(px: number): number {
  return Math.round(px * TWIPS_PER_PX);
}

/** Formats a numeric value in `unit` for an input field (up to 2 decimal places, trailing zeros trimmed). */
export function formatLengthValue(px: number, unit: LengthUnit): string {
  const value = pxToUnit(px, unit);
  const fixed = value.toFixed(2);
  return fixed.replace(/\.?0+$/, "") || "0";
}

/** Formats a length with its unit suffix ("4.2 cm" or "1.65 in"). */
export function formatLength(px: number, unit: LengthUnit): string {
  return `${formatLengthValue(px, unit)} ${unit}`;
}

const LENGTH_PATTERN =
  /^([0-9]+(?:[.,][0-9]+)?|[.,][0-9]+)\s*(cm|in|"|″|mm|pt|px|厘米|公分|英寸|毫米|磅|像素)?$/i;

/**
 * Parses a length typed by the User, accepting bare numbers in `defaultUnit` or an explicit
 * unit suffix (cm, in, ", mm, pt, px, and Chinese unit names). Returns canonical px or null.
 */
export function parseLength(input: string, defaultUnit: LengthUnit): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const match = LENGTH_PATTERN.exec(trimmed);
  if (!match) return null;
  const amount = Number(match[1]?.replace(",", "."));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const suffix = (match[2] ?? "").toLowerCase();
  let px: number;
  switch (suffix) {
    case "":
      px = unitToPx(amount, defaultUnit);
      break;
    case "cm":
    case "厘米":
    case "公分":
      px = amount * PX_PER_CM;
      break;
    case "in":
    case '"':
    case "″":
    case "英寸":
      px = amount * PX_PER_INCH;
      break;
    case "mm":
    case "毫米":
      px = amount * PX_PER_MM;
      break;
    case "pt":
    case "磅":
      px = amount * PX_PER_PT;
      break;
    case "px":
    case "像素":
      px = amount;
      break;
    default:
      return null;
  }
  return roundPx(px);
}
