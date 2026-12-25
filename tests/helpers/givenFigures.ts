/** Numbers as an Excel file stores them, each with what Excel shows for it, worked out in decimals. */
import type { Random } from "./sentWords";

/**
 * `value` moved `shift` decimal places to the right and rounded to `places` as Excel rounds, half
 * away from zero, without its sign: a float's own rounding turns 28.5% into 28%.
 */
export function roundedDecimal(value: string, shift: number, places: number): string {
  const [whole = "0", fraction = ""] = value.replace(/^-/, "").split(".");
  const digits = BigInt(whole + fraction);
  const drop = fraction.length - shift - places;
  const scaled =
    drop <= 0
      ? digits * 10n ** BigInt(-drop)
      : (digits + 5n * 10n ** BigInt(drop - 1)) / 10n ** BigInt(drop);
  const text = scaled.toString().padStart(places + 1, "0");
  return places === 0 ? text : `${text.slice(0, -places)}.${text.slice(-places)}`;
}

const grouped = (text: string) => {
  const [whole = "", fraction] = text.split(".");
  const groups = whole.replace(/\B(?=(\d{3})+$)/g, ",");
  return fraction === undefined ? groups : `${groups}.${fraction}`;
};

export interface FigureFormat {
  /** For values of zero and up: what it shows below zero depends on the program that opens it. */
  above?: true;
  /** As `numFmts` writes it; "" is General, which has no style. */
  code: string;
  /** What Excel shows, without the spaces around it. */
  shown(value: string): string;
}

const negative = (value: string) => value.startsWith("-");
const signed = (value: string, text: string) =>
  negative(value) && /[1-9]/.test(text) ? `-${text}` : text;

/** A format of one pattern: `write` sets the rounded figure in its currency, unit or brackets. */
const format = (
  code: string,
  shift: number,
  places: number,
  write: (text: string, below: boolean) => string = (text, below) => (below ? `-${text}` : text),
): FigureFormat => ({
  code,
  shown: (value) => {
    const text = grouped(roundedDecimal(value, shift, places));
    return write(text, negative(value) && /[1-9]/.test(text));
  },
});

const minus = (below: boolean, text: string) => (below ? `-${text}` : text);

/** Amounts: thousands and up, positive and negative. */
export const AMOUNT_FORMATS: readonly FigureFormat[] = [
  format("#,##0", 0, 0),
  format("#,##0", 0, 0),
  format("#,##0.00", 0, 2),
  { code: "", shown: (value) => value },
  { code: "0", shown: (value) => signed(value, roundedDecimal(value, 0, 0)) },
  format('"£"#,##0.00', 0, 2, (text, below) => minus(below, `£${text}`)),
  format("[$¥-804]#,##0.00", 0, 2, (text, below) => minus(below, `¥${text}`)),
  format("#,##0.00\\ [$€-407]", 0, 2, (text, below) => minus(below, `${text} €`)),
  format("#,##0;(#,##0)", 0, 0, (text, below) => (below ? `(${text})` : text)),
  format("#,##0_);[Red]\\(#,##0\\)", 0, 0, (text, below) => (below ? `(${text})` : text)),
  format("#,##0;[Red]-#,##0", 0, 0),
  format("▲#,##0;▼#,##0", 0, 0, (text, below) => `${below ? "▼" : "▲"}${text}`),
  format('_("$"* #,##0_);_("$"* \\(#,##0\\);_("$"* "-"_);_(@_)', 0, 0, (text, below) =>
    below ? `$(${text})` : `$${text}`,
  ),
  format('_-* #,##0.00_-;-* #,##0.00_-;_-* "-"??_-;_-@_-', 0, 2),
  format("#,##0,", -3, 0),
  format('0.0,"k"', -3, 1, (text, below) => minus(below, `${text.replaceAll(",", "")}k`)),
  format('#,##0"元"', 0, 0, (text, below) => minus(below, `${text}元`)),
  { code: 'General"元"', shown: (value) => `${value}元` },
  { code: 'General" t"', shown: (value) => `${value} t` },
  // 万 (ten thousands) as Chinese workbooks write it: "!" and quotes both set the point as text.
  ...['0!.0,"万"', '0"."0,"万"'].map((code) => ({
    code,
    shown: (value: string) => signed(value, `${roundedDecimal(value, -4, 1)}万`),
  })),
  {
    above: true,
    code: '[>=1000000]0.00,,"m";[>=20000]0.0,"k";#,##0',
    shown: (value) =>
      Number(value) >= 1_000_000
        ? `${roundedDecimal(value, -6, 2)}m`
        : Number(value) >= 20_000
          ? `${roundedDecimal(value, -3, 1)}k`
          : grouped(roundedDecimal(value, 0, 0)),
  },
  {
    above: true,
    code: '[<50000]"low "#,##0;[<1000000]#,##0;0.0,,"m"',
    shown: (value) =>
      Number(value) < 50_000
        ? `low ${grouped(roundedDecimal(value, 0, 0))}`
        : Number(value) < 1_000_000
          ? grouped(roundedDecimal(value, 0, 0))
          : `${roundedDecimal(value, -6, 1)}m`,
  },
];

const percent = (code: string, places: number) =>
  format(code, 2, places, (text, below) => minus(below, `${text}%`));

/** Shares: a value below one shown as a percent. */
export const SHARE_FORMATS: readonly FigureFormat[] = [
  percent("0%", 0),
  percent("0.0%", 1),
  percent("0.00%", 2),
  format("0.0%;(0.0%)", 2, 1, (text, below) => (below ? `(${text}%)` : `${text}%`)),
  format("+0.0%;-0.0%;0.0%", 2, 1, (text, below) => (below ? `-${text}%` : `+${text}%`)),
  format("0.00\\ %", 2, 2, (text, below) => minus(below, `${text} %`)),
];

/** Rates and multiples: small numbers with decimals. */
export const RATE_FORMATS: readonly FigureFormat[] = [
  format("0.0", 0, 1),
  format("0.00", 0, 2),
  format('0.0"x"', 0, 1, (text, below) => minus(below, `${text}x`)),
  { code: "", shown: (value) => value },
];

/** Codes, not amounts: a number whose zeros or dashes are part of it. */
export const CODE_FORMATS: readonly FigureFormat[] = [
  { code: "00000000", shown: (value) => value.padStart(8, "0") },
  { code: "000-00000", shown: (value) => value.padStart(8, "0").replace(/(\d{5})$/, "-$1") },
  { code: '"No. "0', shown: (value) => `No. ${value}` },
];

export interface GivenFigure {
  /** The number as the file stores it. */
  stored: string;
  code: string;
  shown: string;
}

/** A figure of `digits` no other cell of the file has ("12,345"), as an amount, a share or a rate. */
export function givenFigure({ next, pick }: Random, digits: string): GivenFigure {
  const plain = digits.replace(",", "");
  const kind = next();
  const [formats, stored] =
    kind < 0.6
      ? ([
          AMOUNT_FORMATS,
          pick([plain, plain, `${plain}.5`, `${plain}.${plain.slice(3)}`, `${plain}000`]),
        ] as const)
      : kind < 0.8
        ? ([SHARE_FORMATS, `0.${plain}`] as const)
        : kind < 0.95
          ? ([RATE_FORMATS, `${plain.slice(0, 2)}.${plain.slice(2)}`] as const)
          : ([CODE_FORMATS, plain] as const);
  const { code, shown, above } = pick(formats);
  // "12.340" is written 12.34: a file stores no zeros at a number's end.
  const value = `${kind < 0.95 && next() < 0.2 && !above ? "-" : ""}${
    stored.includes(".") ? stored.replace(/\.?0+$/, "") : stored
  }`;
  return { stored: value, code, shown: shown(value) };
}

/** Excel's day number for a date (UTC), counted from 1900 or 1904. */
const serial = (ms: number, date1904: boolean) =>
  Math.round((ms - (date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30))) / 86_400_000);

const DATE_FORMATS = [
  "yyyy-mm-dd",
  "d-mmm-yy",
  "dd/mm/yyyy",
  "[$-409]d-mmm-yy;@",
  'yyyy"年"m"月"d"日";@',
  "[$-F800]dddd\\,\\ mmmm\\ dd\\,\\ yyyy",
];

/** A date, stored and read as ISO (ADR-0011) however the cell shows it. */
export function givenDate({ next, pick }: Random, date1904: boolean): GivenFigure {
  const ms = Date.UTC(
    2019 + Math.floor(next() * 9),
    Math.floor(next() * 12),
    1 + Math.floor(next() * 28),
  );
  return {
    stored: String(serial(ms, date1904)),
    code: pick(DATE_FORMATS),
    shown: new Date(ms).toISOString().slice(0, 10),
  };
}

const two = (value: number) => String(value).padStart(2, "0");

/** A time of day or a length of time: no date stands in the cell. */
export function givenTime({ next }: Random): GivenFigure {
  const minutes = 1 + Math.floor(next() * 1439);
  const long = next() < 0.5;
  const total = long ? minutes + 1440 * (1 + Math.floor(next() * 3)) : minutes;
  return {
    stored: String(total / 1440),
    code: long ? "[h]:mm" : "h:mm",
    shown: `${long ? two(Math.floor(total / 60)) : Math.floor(total / 60)}:${two(total % 60)}`,
  };
}
