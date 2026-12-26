/**
 * A supported sentence whose amount is its foreign quote's but for a power of ten: 3,200万 beside
 * "3.2 million" is ten times it, and an AI asked to explain a right sentence marks it right (#5125).
 * The AI still decides; code only finds the two amounts, and never makes a sentence supported.
 */
import {
  CURRENCY_ISO_CODES,
  type Figure,
  FiguresNotRead,
  type FigureUnit,
  measureOf,
  readFigures,
  readStatedUnits,
  type StatedUnit,
} from "../../../shared/figures";
import { inDifferentLanguages } from "../../documents/textLanguage";
import { documentFigureContext } from "../calculations";

/** Below this both languages write a figure in the same digits. */
const SAME_DIGITS_BELOW = 1e4;
/** 万 taken for a unit, or the other way round: a larger gap is between two unlike amounts. */
const MOST_ZEROS = 4;
const ENDS_SENTENCE = /[.。!！?？;；]["'”’」』)）\]]*$/u;
const CURRENCY_MARK = new RegExp(
  `(?<!\\p{L})(?:${CURRENCY_ISO_CODES}|(?:US|U\\.S\\.|HK|AU|NZ|SG|MX|CA|NT|A|C|S|R)[ \\u00a0]?\\$|CN¥|JP¥|Rs\\.?)(?!\\p{L})`,
  "giu",
);
/** The same measure in both languages. Others are another amount of the same thing: 1 t is 1,000 kg. */
const SAME_MEASURES = [
  /^(?:t|tonnes?|tons?|t-?CO2e?|吨)$/i,
  /^(?:kg|kilograms?|千克|公斤)$/i,
  /^(?:km|kilomet(?:re|er)s?|公里|千米)$/i,
  /^(?:m|met(?:re|er)s?|米)$/i,
  /^(?:hectares?|ha|公顷)$/i,
  /^(?:m2|m²|㎡|sq\.? ?m|square met(?:re|er)s?|平方米|平米)$/i,
  /^(?:km2|km²|square kilomet(?:re|er)s?|平方公里)$/i,
  /^(?:m3|m³|cubic met(?:re|er)s?|立方米)$/i,
  /^(?:l|lit(?:re|er)s?|升)$/i,
  /^(?:barrels?|bbl|桶)$/i,
  /^(?:kW|kilowatts?|千瓦)$/i,
  /^(?:MW|megawatts?|兆瓦)$/i,
  /^(?:GW|gigawatts?|吉瓦)$/i,
  /^(?:kWh|kilowatt[- ]hours?|千瓦时)$/i,
  /^(?:MWh|megawatt[- ]hours?|兆瓦时)$/i,
];

export interface QuoteRead {
  quote: string;
  /** The text around the quote, whose heading may give a table's figures their scale. */
  around?: () => string | undefined;
}

export interface ScaleSlip {
  /** The amounts as written, and in full. */
  said: string;
  saidValue: number;
  stated: string;
  statedValue: number;
  /** Neither amount can take a scale from elsewhere, so the quote can't support the sentence. */
  settled: boolean;
}

interface Amount {
  figure: Figure;
  value: number;
  /** Its value under each scale its table states. */
  scaled: number[];
  /** Written with its scale, or in full in a sentence. */
  whole: boolean;
  unscaled?: Amount;
}

const figuresOf = (text: string): Figure[] =>
  readFigures(text, documentFigureContext([{ text }])).filter(
    ({ unit }) => unit.kind !== "percent" && unit.kind !== "points" && unit.kind !== "times",
  );

const scalesOf = (text: string): StatedUnit[] =>
  readStatedUnits(text).filter(({ scale }) => scale > 1);

function amountsOf(text: string, stated: readonly StatedUnit[] = []): Amount[] {
  const inSentence = ENDS_SENTENCE.test(text.trim());
  return figuresOf(text).flatMap((figure) =>
    [figure.value, ...(figure.rangeTo === null ? [] : [figure.rangeTo])].map((given) => {
      const value = Math.abs(given);
      const own = figure.scaleWord !== null;
      return {
        figure,
        value,
        scaled: own ? [] : [...new Set(stated.map(({ scale }) => value * scale))],
        whole: own || (inSentence && stated.length === 0),
      };
    }),
  );
}

function amountsInTable(amounts: readonly Amount[], contexts: readonly string[]): Amount[] {
  const stated = contexts.flatMap(scalesOf);
  if (stated.some((unit) => unit.except || unit.unplacedCurrency)) return [];
  if (new Set(stated.map((unit) => unit.scale)).size !== 1) return [];
  const named = stated.filter((unit) => unit.unit.kind !== "plain");
  if (new Set(named.map((unit) => JSON.stringify(unit.unit))).size > 1) return [];
  const unit = named[0] ?? stated[0];
  if (!unit) return [];
  return amounts.flatMap((amount) => {
    const figure = amount.figure;
    if (figure.scaleWord !== null || !sameKind(figure.unit, unit.unit)) return [];
    return [
      {
        ...amount,
        figure: {
          ...figure,
          unit: figure.unit.kind === "plain" ? unit.unit : figure.unit,
          precision: figure.precision == null ? figure.precision : figure.precision * unit.scale,
        },
        value: amount.value * unit.scale,
        whole: true,
        unscaled: amount,
      },
    ];
  });
}

/** Whether two figures give one amount, the one rounded as the other is written. */
const near = (one: Amount, value: number, other: Amount) =>
  Math.abs(one.value - value) <=
  Math.max(
    1e-9 * one.value,
    (one.figure.precision ?? 0) / 2,
    ((other.figure.precision ?? 0) * (value / (other.value || 1))) / 2,
  );

const isMoney = (unit: FigureUnit) => unit.kind === "currency";

/** Whether the quote's figure gives the sentence's amount, in any way its text lets it be read. */
function gives(quoted: Amount, said: Amount): boolean {
  const read = quoted.figure.ambiguous.flatMap(({ readings }) =>
    readings.map(({ value }) => Math.abs(value)),
  );
  // Money under a heading in thousands isn't the figure as it stands.
  const underScale =
    quoted.scaled.length > 0 && isMoney(said.figure.unit) && quoted.value >= SAME_DIGITS_BELOW;
  return [...(underScale ? [] : [quoted.value, ...read]), ...quoted.scaled].some((value) =>
    near(said, value, quoted),
  );
}

const givesEither = (quoted: Amount, said: Amount): boolean =>
  gives(quoted, said) || (said.unscaled !== undefined && gives(quoted, said.unscaled));

function sameKind(one: FigureUnit, other: FigureUnit): boolean {
  if (one.kind === "plain" || other.kind === "plain") return true;
  if (one.kind === "currency" && other.kind === "currency") return one.code === other.code;
  if (one.kind !== "other" || other.kind !== "other") return false;
  // A counted thing can bear a measure's name: 5.6 million electricity meters.
  if (measureOf(one) === null || measureOf(other) === null) return true;
  return SAME_MEASURES.some((each) => each.test(one.word) && each.test(other.word));
}

/** How many zeros apart two amounts of the same digits are; 0 for any others. */
function zerosApart(one: Amount, other: Amount, value: number): number {
  if (one.value === 0 || value === 0) return 0;
  const zeros = Math.round(Math.log10(one.value / value));
  if (Math.abs(zeros) > MOST_ZEROS) return 0;
  if (sameDigits(one.value, value)) return zeros;
  return digitsOf(one) > 1 && digitsOf(other) > 1 && near(one, value * 10 ** zeros, other)
    ? zeros
    : 0;
}

const sameDigits = (one: number, other: number) => {
  const zeros = Math.round(Math.log10(one / other));
  return Math.abs(one / (other * 10 ** zeros) - 1) < 1e-9;
};

/** How many digits an amount is written with, the zeros that end it left out. */
const digitsOf = ({ value }: Amount) =>
  value
    .toPrecision(12)
    .replace(/e.*$/, "")
    .replace(".", "")
    .replace(/^0+|0+$/g, "").length;

/** 100 and 1,000 are a power of ten apart by chance; 3.2 and 32 hardly are. */
const oneDigit = (value: number) => /^\d(?:e|$)/.test(value.toExponential());

function slipBetween(said: Amount, quoted: Amount, inQuote: boolean): ScaleSlip | null {
  if (!sameKind(said.figure.unit, quoted.figure.unit)) return null;
  const value = [...quoted.scaled, quoted.value].find(
    (each) => zerosApart(said, quoted, each) !== 0,
  );
  if (value === undefined || Math.max(said.value, value) < SAME_DIGITS_BELOW) return null;
  const measures = [said, quoted].filter(({ figure }) => measureOf(figure.unit) !== null);
  return {
    said: said.figure.chars,
    saidValue: said.value,
    stated: quoted.figure.chars,
    statedValue: value,
    settled:
      inQuote &&
      quoted.whole &&
      said.unscaled === undefined &&
      !said.figure.approximate &&
      !quoted.figure.approximate &&
      said.figure.rangeTo === null &&
      quoted.figure.rangeTo === null &&
      measures.length !== 1 &&
      !oneDigit(said.value) &&
      (sameDigits(said.value, value) || Math.min(digitsOf(said), digitsOf(quoted)) > 2),
  };
}

/**
 * The amount of `sentence` that none of `quotes` gives and that one of them in another language, or
 * `says` (the AI's own words on it), gives but for its zeros. Null where there is none.
 */
export function scaleSlipOf(
  sentence: string,
  quotes: readonly QuoteRead[],
  says: string | null,
  tableContext: readonly string[] = [],
): ScaleSlip | null {
  const hasWords = /\p{L}/u.test(sentence.replace(CURRENCY_MARK, ""));
  const languageText = hasWords ? sentence : tableContext.join(" ");
  if (!quotes.some(({ quote }) => inDifferentLanguages(quote, languageText))) return null;
  try {
    // A cell alone takes its scale from its table's heading, which isn't in its words.
    const raw = amountsOf(sentence);
    const inTable =
      !(hasWords && ENDS_SENTENCE.test(sentence.trim())) &&
      raw.every(({ figure }) => figure.scaleWord === null)
        ? amountsInTable(raw, tableContext)
        : [];
    const unique = new Set(inTable.map(({ value }) => value));
    const converted = new Set(inTable.map(({ unscaled }) => unscaled));
    const said =
      unique.size === 1
        ? [...inTable, ...raw.filter((amount) => amount.whole && !converted.has(amount))]
        : raw.filter(({ whole }) => whole);
    if (said.length === 0) return null;
    const read = quotes.map(({ quote, around }) => ({
      foreign: inDifferentLanguages(quote, languageText),
      amounts: amountsOf(quote, scalesOf(`${quote}\n${around?.() ?? ""}`)),
    }));
    const quoted = read.flatMap(({ amounts }) => amounts);
    const missing = said.filter((each) => !quoted.some((other) => givesEither(other, each)));
    if (missing.length === 0) return null;
    const left = (amounts: readonly Amount[]) =>
      amounts.filter((each) => !said.some((other) => givesEither(each, other)));
    const inQuotes = left(read.flatMap(({ foreign, amounts }) => (foreign ? amounts : [])));
    const inSays = says === null ? [] : left(amountsOf(says));
    const slips = missing.flatMap((each) => [
      ...inQuotes.flatMap((other) => slipBetween(each, other, true) ?? []),
      ...inSays.flatMap((other) => slipBetween(each, other, false) ?? []),
    ]);
    return slips.find(({ settled }) => settled) ?? slips[0] ?? null;
  } catch (error) {
    // The AI's verdict stands, as it does where no figure is read.
    if (error instanceof FiguresNotRead) return null;
    throw error;
  }
}
