/**
 * Single-byte encoding evaluation (#4032). Pure, with no Node imports: reads chardet's SBCS
 * byte maps and per-language trigram tables directly without touching `node:fs`.
 */
import * as sbcs from "chardet/lib/encoding/sbcs";
import { decodedStrictly } from "./encodingUtf8";

export interface SingleByteReading {
  encoding: string;
  sample: string;
  fits: boolean;
  letters: number;
  /** Non-ASCII letters plus allowed everyday punctuation/symbols. */
  beyond: number;
  /** Non-ASCII letters alone. */
  beyondLetters: number;
  /** Words of at least 3 letters in the encoding's script (used for non-Latin sureness). */
  longWords: number;
  /** Language-coupled trigram score across only the languages whose alphabet fit this reading. */
  score: number;
  /** Same as `score`, including English for Windows-1252/ISO-8859-15 when all fitting pages agree. */
  loneScore: number;
}

const SINGLE_BYTE = [
  "windows-1252",
  "iso-8859-15",
  "windows-1250",
  "windows-1251",
  "koi8-r",
  "windows-1253",
  "windows-1254",
  "windows-1255",
  "windows-874",
  "windows-1256",
  "windows-1257",
  "windows-1258",
] as const;

/** Everyday letters beyond ASCII for each Latin-script language, lower case. */
const LATIN_LANGUAGES: Readonly<Record<string, string>> = {
  fr: "àâæçéèêëîïôœùûü",
  de: "äöüß",
  es: "áéíñóúü",
  pt: "áâãàçéêíóôõú",
  it: "àèéìíîòóùú",
  nl: "áéëïóöü",
  ca: "àçèéíïòóúü",
  sv: "åäöé",
  da: "æøåé",
  fi: "äöå",
  pl: "ąćęłńóśźż",
  cs: "áčďéěíňóřšťúůýž",
  sk: "áäčďéíĺľňóôŕšťúýž",
  hu: "áéíóöőúüű",
  sl: "čšž",
  hr: "čćđšž",
  ro: "ăâîşţșț",
  tr: "çğıöşüâîû",
  lt: "ąčęėįšųūž",
  lv: "āčēģīķļņšūž",
  et: "äöõüšž",
  vi: "ăâđêôơư",
};

const WRITES: Readonly<Record<string, readonly string[]>> = {
  "windows-1252": ["fr", "de", "es", "pt", "it", "nl", "ca", "sv", "da", "fi"],
  "iso-8859-15": ["fr", "de", "es", "pt", "it", "nl", "ca", "sv", "da", "fi"],
  "windows-1250": ["pl", "cs", "sk", "hu", "sl", "hr", "ro"],
  "windows-1254": ["tr"],
  "windows-1257": ["lt", "lv", "et"],
  "windows-1258": ["vi"],
};

const OTHER_ALPHABETS: Readonly<Record<string, readonly { lang: string; letters: string }[]>> = {
  "windows-1251": [
    { lang: "ru", letters: "абвгдеёжзийклмнопрстуфхцчшщъыьэюя" },
    { lang: "uk", letters: "абвгґдеєжзиіїйклмнопрстуфхцчшщьюя" },
    { lang: "be", letters: "абвгдеёжзійклмнопрстуўфхцчшыьэюя" },
    { lang: "bg", letters: "абвгдежзийклмнопрстуфхцчшщъьюяѝ" },
    { lang: "sr", letters: "абвгдђежзијклљмнњопрстћуфхцчџш" },
    { lang: "mk", letters: "абвгдѓежзѕијклљмнњопрстќуфхцчџш" },
  ],
  "koi8-r": [{ lang: "ru", letters: "абвгдеёжзийклмнопрстуфхцчшщъыьэюя" }],
  "windows-1253": [{ lang: "el", letters: "αβγδεζηθικλμνξοπρσςτυφχψωάέήίόύώϊϋΐΰ" }],
  "windows-1255": [{ lang: "he", letters: "אבגדהוזחטיךכלםמןנסעףפץצקרשת" }],
  "windows-1256": [{ lang: "ar", letters: "ءآأؤإئابةتثجحخدذرزسشصضطظعغفقكلمنهوىيپچژگک" }],
};

export const NON_LATIN_SCRIPT_OF: Readonly<Record<string, RegExp>> = {
  "windows-1251": /\p{Script=Cyrillic}/u,
  "koi8-r": /\p{Script=Cyrillic}/u,
  "windows-1253": /\p{Script=Greek}/u,
  "windows-1255": /\p{Script=Hebrew}/u,
  "windows-874": /\p{Script=Thai}/u,
  "windows-1256": /\p{Script=Arabic}/u,
};

/**
 * Everyday non-ASCII punctuation and symbols permitted in single-byte readings.
 * Spacing diacritics (¸ ¨ ´ ¯ ˆ ˜) and rare symbols (¤ ¦ ¬ ¶ ª º ¹ ƒ † ‡ ‹ › ‚) are excluded.
 */
const EVERYDAY_PUNCT_SYMBOL = new Set([
  "\u00a0",
  "¡",
  "¿",
  "«",
  "»",
  "·",
  "‘",
  "’",
  "“",
  "”",
  "„",
  "–",
  "—",
  "…",
  "•",
  "€",
  "£",
  "¥",
  "¢",
  "฿",
  "₪",
  "°",
  "©",
  "®",
  "™",
  "§",
  "±",
  "×",
  "÷",
  "µ",
  "‰",
  "²",
  "³",
  "½",
  "¼",
  "¾",
  "№",
  "،",
  "؛",
  "؟",
]);

const OPEN_PUNCT = new Set(["“", "‘", "„", "«", "¿", "¡"]);
const CLOSE_PUNCT = new Set(["”", "»"]);
const STANDALONE_SYMBOLS = new Set([
  "•",
  "€",
  "£",
  "¥",
  "¢",
  "฿",
  "₪",
  "©",
  "®",
  "™",
  "§",
  "±",
  "×",
  "÷",
  "‰",
  "½",
  "¼",
  "¾",
  "№",
]);
const IN_WORD = new Set(["'", "’", "·", "‐", "-"]);
const isAsciiDigitCode = (code: number) => code >= 0x30 && code <= 0x39;
const isWordChar = (char: string | undefined) => {
  if (char === undefined) return false;
  const code = char.charCodeAt(0);
  return code < 0x80 ? isAsciiLetterCode(code) || isAsciiDigitCode(code) : LETTER.test(char);
};

const LETTER = /[\p{L}\p{M}]/u;
const UPPER = /\p{Lu}/u;
const LOWER = /\p{Ll}/u;
const LATIN = /\p{Script=Latin}/u;
const COMBINING = /\p{M}/u;
const FORMAT_CHAR = /\p{Cf}/u;
const SLOVAK_BAD_SYLLABIC = /(?:^|[^\p{L}])[ŕĺ]|[ŕĺ](?:$|[^\p{L}])/iu;
const CYRILLIC_BAD_START = /(?:^|[^\p{L}])[ъьы]/iu;
const HEBREW_BAD_FINAL = /[ךםןףץ][\p{L}]/u;

const isAsciiUpper = (code: number) => code >= 0x41 && code <= 0x5a;
const isAsciiLower = (code: number) => code >= 0x61 && code <= 0x7a;
const isAsciiLetterCode = (code: number) => isAsciiUpper(code) || isAsciiLower(code);
const isAsciiLetter = (char: string | undefined) =>
  char !== undefined && char.length === 1 && isAsciiLetterCode(char.charCodeAt(0));
const isLetter = (char: string | undefined) => {
  if (char === undefined) return false;
  const code = char.charCodeAt(0);
  return code < 0x80 ? isAsciiLetterCode(code) : LETTER.test(char);
};

interface LanguageModel {
  byteMap: readonly number[];
  /** Per-language sorted trigram sets; a language with no direct table may alias closely related tables. */
  byLang: ReadonlyMap<string, readonly ReadonlySet<number>[]>;
  /** All language tables for this encoding (fallback when a non-Latin encoding has one language). */
  all: readonly ReadonlySet<number>[];
}

/** Encodes a list of 3-character lowercase trigrams into 24-bit byte integers under `encoding`. */
function compileTrigrams(encoding: string, trigrams: readonly string[]): ReadonlySet<number> {
  const dec = new TextDecoder(encoding);
  const encodeChar = new Map<string, number>([[" ", 0x20]]);
  for (let b = 0x21; b < 0x100; b++) {
    const ch = dec.decode(new Uint8Array([b]));
    if (ch !== "\ufffd" && !encodeChar.has(ch)) encodeChar.set(ch, b);
  }
  const out = new Set<number>();
  for (const trigram of trigrams) {
    const chars = [...trigram];
    if (chars.length !== 3) continue;
    const b0 = encodeChar.get(chars[0] as string);
    const b1 = encodeChar.get(chars[1] as string);
    const b2 = encodeChar.get(chars[2] as string);
    if (b0 !== undefined && b1 !== undefined && b2 !== undefined) {
      out.add((b0 << 16) | (b1 << 8) | b2);
    }
  }
  return out;
}

/** High-frequency Bulgarian trigrams for Windows-1251 (chardet ships only Russian for 1251). */
const BG_1251_TRIGRAMS = [
  " на",
  " за",
  " се",
  " от",
  " да",
  " по",
  " пр",
  " ст",
  " ка",
  " ко",
  " съ",
  " въ",
  " ще",
  " че",
  " не",
  " из",
  " об",
  " ра",
  " и ",
  " в ",
  "на ",
  "та ",
  "то ",
  "те ",
  "ия ",
  "ни ",
  "не ",
  "но ",
  "ат ",
  "от ",
  "за ",
  "се ",
  "да ",
  "по ",
  "ва ",
  "ът ",
  "ят ",
  "ли ",
  "ите",
  "ата",
  "ото",
  "ени",
  "ани",
  "ств",
  "пре",
  "при",
  "про",
  "раз",
  "ост",
  "ски",
  "ска",
  "ско",
  "ние",
  "ята",
  "ане",
  "ене",
  "ият",
  "ват",
  "нат",
  "под",
  "как",
  "кой",
  "същ",
  "до ",
] as const;

/** High-frequency Ukrainian trigrams for Windows-1251. */
const UK_1251_TRIGRAMS = [
  " на",
  " за",
  " до",
  " по",
  " пр",
  " ві",
  " пе",
  " ро",
  " ст",
  " сп",
  " не",
  " та",
  " як",
  " що",
  " дл",
  " пі",
  " ви",
  " у ",
  " і ",
  " з ",
  " в ",
  " є ",
  "на ",
  "ня ",
  "ти ",
  "ть ",
  "ся ",
  "го ",
  "му ",
  "ми ",
  "их ",
  "ій ",
  "їх ",
  "ів ",
  "ом ",
  "ни ",
  "но ",
  "ні ",
  "та ",
  "то ",
  "те ",
  "що ",
  "для",
  "від",
  "під",
  "про",
  "при",
  "пер",
  "роз",
  "ати",
  "ити",
  "ння",
  "ств",
  "ост",
  "ськ",
  "іст",
  "ані",
  "енн",
  "ува",
  "ова",
  "ого",
  "ому",
  "які",
  "він",
] as const;

/** High-frequency Slovak trigrams for Windows-1250. */
const SK_1250_TRIGRAMS = [
  " na",
  " sa",
  " po",
  " pr",
  " za",
  " do",
  " v ",
  " a ",
  " z ",
  " s ",
  " je",
  " ko",
  " st",
  " ne",
  " ro",
  " vy",
  " ob",
  " od",
  " aj",
  " kt",
  "na ",
  "sa ",
  "je ",
  "ho ",
  "mu ",
  "mi ",
  "ov ",
  "om ",
  "am ",
  "ou ",
  "ny ",
  "ne ",
  "no ",
  "ni ",
  "te ",
  "to ",
  "ta ",
  "ti ",
  "ie ",
  "ia ",
  "pre",
  "pri",
  "pro",
  "roz",
  "ost",
  "stv",
  "sko",
  "sky",
  "ska",
  "ova",
  "nie",
  "eni",
  "ani",
  "tor",
  "ako",
  "ale",
  "aby",
  "bol",
  "maj",
  "sme",
  "ste",
  "tie",
  "ná ",
  "né ",
] as const;

/** High-frequency Finnish trigrams for Windows-1252. */
const FI_1252_TRIGRAMS = [
  " ja",
  " on",
  " se",
  " ei",
  " ku",
  " ko",
  " ka",
  " ta",
  " to",
  " tu",
  " va",
  " vu",
  " ol",
  " mi",
  " ma",
  " sa",
  " su",
  " pu",
  " pä",
  " tä",
  "ja ",
  "on ",
  "en ",
  "an ",
  "in ",
  "än ",
  "ta ",
  "tä ",
  "sa ",
  "sä ",
  "la ",
  "lä ",
  "na ",
  "nä ",
  "ne ",
  "te ",
  "to ",
  "ti ",
  "si ",
  "sta",
  "stä",
  "ssa",
  "ssä",
  "lla",
  "llä",
  "lle",
  "lta",
  "ltä",
  "ksi",
  "nen",
  "sen",
  "set",
  "isi",
  "tta",
  "ttä",
  "een",
  "aan",
  "ään",
  "iin",
  "oon",
  "ist",
  "est",
  "ast",
  "kan",
] as const;

/** High-frequency Thai bigrams for Windows-874 (Thai prose has few spaces, so 64 space-weighted trigrams miss most text). */
const TH_874_BIGRAMS = [
  "กา",
  "าร",
  "ระ",
  "ปร",
  "าม",
  "าน",
  "อง",
  "ัง",
  "าย",
  "คว",
  "วา",
  "เป",
  "็น",
  "ที",
  "ี่",
  "ให",
  "ห้",
  "ได",
  "ด้",
  "ใน",
  "ขอ",
  "จะ",
  "มา",
  "แล",
  "ล้",
  "้ว",
  "ำห",
  "หร",
  "รั",
  "ับ",
  "หน",
  "ัก",
  "งา",
  "นิ",
  "ติ",
  "ริ",
  "สิ",
  "กร",
  "ตร",
  "พร",
  "คร",
  "สร",
  "ไม",
  "ม่",
  "ไป",
  "มี",
  "ดี",
  "ปี",
  "นี",
  "ี้",
  "นั",
  "ั้น",
  "ทั",
  "ั้ง",
  "จา",
  "าก",
  "แต",
  "ต่",
  "โด",
  "ดย",
  "อย",
  "ย่",
  "่า",
  "าง",
  "รา",
  "ลา",
  "สา",
  "หา",
  "ตา",
  "นา",
  "พา",
  "คา",
  "ชา",
  "ทา",
  "บา",
  "ปา",
  "ยา",
  "อา",
  "เด",
  "เก",
  "เค",
  "เท",
  "เน",
  "เพ",
  "เม",
  "เร",
  "เล",
  "เส",
  "เห",
  "เอ",
  "พื",
  "ื่อ",
  "วย",
  "รถ",
  "ต้",
  "้อง",
  "ทำ",
  "วั",
  "ัน",
  "คน",
  "กั",
  "ละ",
  "หื",
  "ือ",
  "ยู",
  "ู่",
  "คื",
  "ว่",
  "ข้",
  "้า",
  "ใจ",
  "งิ",
  "ิน",
  "ิด",
  "ิต",
  "ิก",
  "ิง",
  "ิม",
  "ิว",
  "ิส",
  "ึก",
  "ึง",
  "ึน",
  "ืน",
  "ุด",
  "ุน",
  "ุม",
  "ุร",
  "ุล",
  "ูง",
  "ูด",
  "ูล",
  "ู้",
  "่ง",
  "่น",
  "่ม",
  "้ง",
  "้น",
  "้ม",
  "หล",
  "หม",
  "หว",
  "แห",
  "ส่",
  "วน",
  "ผล",
  "ลง",
  "คง",
] as const;

function compileThaiBigrams(): ReadonlySet<number> {
  const dec = new TextDecoder("windows-874");
  const encodeChar = new Map<string, number>();
  for (let b = 0xa1; b <= 0xfb; b++) {
    const ch = dec.decode(new Uint8Array([b]));
    if (ch !== "\ufffd" && !encodeChar.has(ch)) encodeChar.set(ch, b);
  }
  const out = new Set<number>();
  for (const bigram of TH_874_BIGRAMS) {
    const chars = [...bigram];
    if (chars.length !== 2) continue;
    const b0 = encodeChar.get(chars[0] as string);
    const b1 = encodeChar.get(chars[1] as string);
    if (b0 !== undefined && b1 !== undefined) out.add((b0 << 8) | b1);
  }
  return out;
}

const THAI_BIGRAMS = compileThaiBigrams();

function buildModels(): ReadonlyMap<string, LanguageModel> {
  const addTable = (
    map: Map<string, ReadonlySet<number>[]>,
    lang: string,
    table: ReadonlySet<number>,
  ) => {
    const list = map.get(lang) ?? [];
    list.push(table);
    map.set(lang, list);
  };

  const fromMulti = (
    recogniser: {
      byteMap(): number[];
      ngrams(): { fLang: string; fNGrams: number[] }[];
    },
    extra: readonly [string, ReadonlySet<number>][] = [],
    aliases: readonly [string, readonly string[]][] = [],
  ): LanguageModel => {
    const byLang = new Map<string, ReadonlySet<number>[]>();
    const all: ReadonlySet<number>[] = [];
    for (const entry of recogniser.ngrams()) {
      const set = new Set(entry.fNGrams);
      addTable(byLang, entry.fLang, set);
      all.push(set);
    }
    for (const [lang, set] of extra) {
      addTable(byLang, lang, set);
      all.push(set);
    }
    for (const [alias, targets] of aliases) {
      for (const target of targets) {
        for (const set of byLang.get(target) ?? []) addTable(byLang, alias, set);
      }
    }
    return { byteMap: recogniser.byteMap(), byLang, all };
  };

  const fromSingle = (
    recogniser: { byteMap(): number[]; ngrams(): number[] },
    lang: string,
    extra: readonly [string, ReadonlySet<number>][] = [],
    aliases: readonly [string, readonly string[]][] = [],
  ): LanguageModel => {
    const byLang = new Map<string, ReadonlySet<number>[]>();
    const primary = new Set(recogniser.ngrams());
    addTable(byLang, lang, primary);
    const all: ReadonlySet<number>[] = [primary];
    for (const [extraLang, set] of extra) {
      addTable(byLang, extraLang, set);
      all.push(set);
    }
    for (const [alias, targets] of aliases) {
      for (const target of targets) {
        for (const set of byLang.get(target) ?? []) addTable(byLang, alias, set);
      }
    }
    return { byteMap: recogniser.byteMap(), byLang, all };
  };

  const latin1 = fromMulti(
    new sbcs.ISO_8859_1(),
    [["fi", compileTrigrams("windows-1252", FI_1252_TRIGRAMS)]],
    [["ca", ["es", "fr"]]],
  );
  const latin2 = fromMulti(
    new sbcs.ISO_8859_2(),
    [["sk", compileTrigrams("windows-1250", SK_1250_TRIGRAMS)]],
    [
      ["hr", ["cs", "sk"]],
      ["sl", ["cs", "sk"]],
    ],
  );
  const cyrillic1251 = fromSingle(
    new sbcs.windows_1251(),
    "ru",
    [
      ["bg", compileTrigrams("windows-1251", BG_1251_TRIGRAMS)],
      ["uk", compileTrigrams("windows-1251", UK_1251_TRIGRAMS)],
    ],
    [
      ["be", ["ru", "uk"]],
      ["sr", ["bg", "ru"]],
      ["mk", ["bg", "ru"]],
    ],
  );

  return new Map<string, LanguageModel>([
    ["windows-1252", latin1],
    ["iso-8859-15", latin1],
    ["windows-1250", latin2],
    ["windows-1251", cyrillic1251],
    ["koi8-r", fromSingle(new sbcs.KOI8_R(), "ru")],
    ["windows-1253", fromSingle(new sbcs.ISO_8859_7(), "el")],
    ["windows-1254", fromSingle(new sbcs.ISO_8859_9(), "tr")],
    ["windows-1255", fromMulti(new sbcs.ISO_8859_8())],
    ["windows-874", fromSingle(new sbcs.windows_874(), "th")],
    ["windows-1256", fromSingle(new sbcs.windows_1256(), "ar")],
    ["windows-1257", fromMulti(new sbcs.windows_1257())],
    ["windows-1258", fromSingle(new sbcs.windows_1258(), "vi")],
  ]);
}

const MODELS = buildModels();

function scoreTrigramTable(
  sample: Uint8Array,
  byteMap: readonly number[],
  ngrams: ReadonlySet<number>,
): number {
  let ngram = 0;
  let ngramCount = 0;
  let hitCount = 0;
  let ignoreSpace = false;
  for (let i = 0; i < sample.length; i++) {
    const mb = byteMap[sample[i] as number] ?? 0x20;
    if (mb !== 0) {
      if (!(mb === 0x20 && ignoreSpace)) {
        ngram = ((ngram << 8) + mb) & 0xffffff;
        ngramCount++;
        if (ngrams.has(ngram)) hitCount++;
      }
      ignoreSpace = mb === 0x20;
    }
  }
  ngram = ((ngram << 8) + 0x20) & 0xffffff;
  ngramCount++;
  if (ngrams.has(ngram)) hitCount++;
  if (ngramCount === 0) return 0;
  const rawPercent = hitCount / ngramCount;
  if (rawPercent > 0.33) return 98;
  return Math.floor(rawPercent * 300);
}

function scoreThaiBigrams(sample: Uint8Array): number {
  let total = 0;
  let hits = 0;
  for (let i = 0; i + 1 < sample.length; i++) {
    const b0 = sample[i] as number;
    const b1 = sample[i + 1] as number;
    if (b0 >= 0xa1 && b0 <= 0xfb && b1 >= 0xa1 && b1 <= 0xfb) {
      total++;
      if (THAI_BIGRAMS.has((b0 << 8) | b1)) hits++;
    }
  }
  if (total === 0) return 0;
  return Math.min(98, Math.floor((hits / total) * 220));
}

function scoreForLanguages(
  encoding: string,
  sample: Uint8Array,
  languages: readonly string[],
  includeEnglish: boolean,
): number {
  const model = MODELS.get(encoding);
  if (!model) return 0;
  const tables = new Set<ReadonlySet<number>>();
  for (const lang of languages) {
    for (const table of model.byLang.get(lang) ?? []) tables.add(table);
  }
  if (includeEnglish) {
    for (const table of model.byLang.get("en") ?? []) tables.add(table);
  }
  let best = 0;
  for (const table of tables) {
    const s = scoreTrigramTable(sample, model.byteMap, table);
    if (s > best) best = s;
  }
  if (encoding === "windows-874" && languages.includes("th")) {
    const bigramScore = scoreThaiBigrams(sample);
    if (bigramScore > best) best = bigramScore;
  }
  return best;
}

/** Evaluates all single-byte candidate encodings on `sample`, deduplicating identical decoded text. */
export function scoreSingleByte(sample: Uint8Array, whole: boolean): SingleByteReading[] {
  // ISO-8859-15 is identical to ISO-8859-1 except for 8 positions (€, Š, š, Ž, ž, Œ, œ, Ÿ);
  // only distinguish it when one of those 8 bytes appears and 0x80..0x9F (1252-only) does not.
  let hasIso15Byte = false;
  let has1252Only = false;
  for (let i = 0; i < sample.length; i++) {
    const b = sample[i] as number;
    if (b >= 0x80 && b <= 0x9f) has1252Only = true;
    else if (
      b === 0xa4 ||
      b === 0xa6 ||
      b === 0xa8 ||
      b === 0xb4 ||
      b === 0xb8 ||
      b === 0xbc ||
      b === 0xbd ||
      b === 0xbe
    ) {
      hasIso15Byte = true;
    }
  }

  const results: SingleByteReading[] = [];
  for (const encoding of SINGLE_BYTE) {
    if (encoding === "iso-8859-15" && (!hasIso15Byte || has1252Only)) continue;
    const text = decodedStrictly(encoding, sample, whole);
    if (text === null) continue;
    const check = inspectSingleByte(encoding, text);
    const includeEn = encoding === "windows-1252" || encoding === "iso-8859-15";
    const score = check.fits
      ? scoreForLanguages(encoding, sample, check.languages, includeEn && check.beyondLetters === 0)
      : 0;
    const loneScore = check.fits
      ? Math.max(score, includeEn ? scoreForLanguages(encoding, sample, check.languages, true) : 0)
      : 0;
    const known = results.find((reading) => reading.sample === text);
    if (known) {
      if (check.fits) {
        if (!known.fits) {
          known.encoding = encoding;
          known.fits = true;
          known.letters = check.letters;
          known.beyond = check.beyond;
          known.beyondLetters = check.beyondLetters;
          known.longWords = check.longWords;
          known.score = score;
          known.loneScore = loneScore;
        } else {
          if (score > known.score) {
            known.score = score;
            if (known.encoding !== "windows-1252") known.encoding = encoding;
          }
          if (loneScore > known.loneScore) known.loneScore = loneScore;
        }
      }
      continue;
    }
    results.push({
      encoding,
      sample: text,
      fits: check.fits,
      letters: check.letters,
      beyond: check.beyond,
      beyondLetters: check.beyondLetters,
      longWords: check.longWords,
      score,
      loneScore,
    });
  }
  return results;
}

/**
 * Whether a single-byte reading reads as ordinary text of a language its encoding writes: every
 * character beyond ASCII is either a letter of that language in a single-script word with normal
 * casing or an allowed everyday punctuation/symbol in a valid position.
 */
function inspectSingleByte(
  encoding: string,
  text: string,
): {
  fits: boolean;
  letters: number;
  beyond: number;
  beyondLetters: number;
  longWords: number;
  languages: readonly string[];
} {
  const reject = {
    fits: false,
    letters: 0,
    beyond: 0,
    beyondLetters: 0,
    longWords: 0,
    languages: [] as readonly string[],
  };
  const script = NON_LATIN_SCRIPT_OF[encoding] ?? LATIN;
  const letters = new Set<string>();
  let all = 0;
  let beyondLetters = 0;
  let beyondSymbols = 0;
  let longWords = 0;
  let currentScriptWord = 0;
  const seenPunct = new Set<string>();

  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    if (code < 0x80) {
      if (isAsciiLetterCode(code)) {
        all++;
        if (script === LATIN) currentScriptWord++;
        else {
          if (currentScriptWord >= 3) longWords++;
          currentScriptWord = 0;
        }
        continue;
      }
      if (currentScriptWord >= 3) longWords++;
      currentScriptWord = 0;
      if (
        code === 0x00 ||
        (code >= 0x02 && code <= 0x08) ||
        (code >= 0x0e && code <= 0x1a) ||
        code === 0x7f
      ) {
        return reject;
      }
      continue;
    }
    const char = text[at] as string;
    if ((code >= 0x80 && code <= 0x9f) || FORMAT_CHAR.test(char)) {
      return reject;
    }
    if (!LETTER.test(char)) {
      if (currentScriptWord >= 3) longWords++;
      currentScriptWord = 0;
      if (!EVERYDAY_PUNCT_SYMBOL.has(char)) return reject;
      const prev = at > 0 ? text[at - 1] : undefined;
      const next = at + 1 < text.length ? text[at + 1] : undefined;
      const prevLetter = isLetter(prev);
      const nextLetter = isLetter(next);
      const prevWord = isWordChar(prev);
      const nextWord = isWordChar(next);
      if (!IN_WORD.has(char) && prevLetter && nextLetter && char !== "—" && char !== "–") {
        return reject;
      }
      if (OPEN_PUNCT.has(char) && prevWord) return reject;
      if (CLOSE_PUNCT.has(char) && nextWord) return reject;
      if (STANDALONE_SYMBOLS.has(char) && (prevLetter || nextLetter)) return reject;
      if (char === "°" && prevLetter) return reject;
      if ((char === "—" || char === "–") && prevWord !== nextWord) return reject;
      if (char === "·" && !(prev === "l" && next === "l") && (prevWord || nextWord)) return reject;
      if (
        (char === "²" || char === "³") &&
        nextWord &&
        prev !== "m" &&
        prev !== "м" &&
        !isAsciiDigitCode(prev?.charCodeAt(0) ?? 0)
      ) {
        return reject;
      }
      if (
        (char === "²" || char === "³") &&
        prevLetter &&
        prev !== "m" &&
        prev !== "м" &&
        prev !== "t" &&
        prev !== "n"
      ) {
        return reject;
      }
      if ((char === "²" || char === "³") && prev === "n" && text[at - 2] !== "i") return reject;
      if (char === "’" && !prevLetter && isAsciiDigitCode(next?.charCodeAt(0) ?? 0)) return reject;
      seenPunct.add(char);
      beyondSymbols++;
      continue;
    }
    all++;
    beyondLetters++;
    const prev = at > 0 ? text[at - 1] : undefined;
    const next = at + 1 < text.length ? text[at + 1] : undefined;
    if (COMBINING.test(char) && !isLetter(prev)) return reject;
    if (!script.test(char) && !COMBINING.test(char)) return reject;
    if (script !== LATIN && (isAsciiLetter(prev) || isAsciiLetter(next))) return reject;
    if (!COMBINING.test(char)) currentScriptWord++;
    letters.add(char.toLowerCase());
  }
  if (currentScriptWord >= 3) longWords++;

  // Paired quotes and guillemets must not appear half-matched from a lone damaged byte.
  if (seenPunct.has("“") !== seenPunct.has("”")) return reject;
  if (seenPunct.has("«") !== seenPunct.has("»")) return reject;
  if (seenPunct.has("‘") && !seenPunct.has("’")) return reject;
  if (seenPunct.has("„") && !seenPunct.has("“") && !seenPunct.has("”")) return reject;

  const beyond = beyondLetters + beyondSymbols;
  if (beyond === 0) return { ...reject, letters: all };
  if (beyondLetters === 0) {
    if (script !== LATIN) return { ...reject, letters: all, beyond };
    return {
      fits: true,
      letters: all,
      beyond,
      beyondLetters: 0,
      longWords,
      languages: WRITES[encoding] ?? [],
    };
  }
  if (script === LATIN && (beyondLetters === all || (all >= 12 && beyondLetters * 4 > all * 3))) {
    return { ...reject, letters: all, beyond, beyondLetters, longWords };
  }
  if (!wordsHaveCase(text)) return { ...reject, letters: all, beyond, beyondLetters, longWords };
  if (encoding === "windows-1253" && /ς[\p{L}]/u.test(text)) {
    return { ...reject, letters: all, beyond, beyondLetters, longWords };
  }
  if (encoding === "windows-1255" && HEBREW_BAD_FINAL.test(text)) {
    return { ...reject, letters: all, beyond, beyondLetters, longWords };
  }
  if ((encoding === "windows-1251" || encoding === "koi8-r") && CYRILLIC_BAD_START.test(text)) {
    return { ...reject, letters: all, beyond, beyondLetters, longWords };
  }
  if (encoding === "windows-874") {
    if (!thaiSpelled(text)) return { ...reject, letters: all, beyond, beyondLetters, longWords };
    return { fits: true, letters: all, beyond, beyondLetters, longWords, languages: ["th"] };
  }

  const other = OTHER_ALPHABETS[encoding];
  if (other) {
    const matched = other
      .filter(({ letters: alphabet }) => [...letters].every((letter) => alphabet.includes(letter)))
      .map(({ lang }) => lang);
    return {
      fits: matched.length > 0,
      letters: all,
      beyond,
      beyondLetters,
      longWords,
      languages: matched,
    };
  }

  const latinLangs = WRITES[encoding] ?? [];
  const allowCombining = encoding === "windows-1258";
  const matched = latinLangs.filter((language) => {
    const alphabet = LATIN_LANGUAGES[language] ?? "";
    if (
      ![...letters].every(
        (letter) => (allowCombining && COMBINING.test(letter)) || alphabet.includes(letter),
      )
    ) {
      return false;
    }
    if (language === "sk" && SLOVAK_BAD_SYLLABIC.test(text)) return false;
    return true;
  });
  return {
    fits: matched.length > 0,
    letters: all,
    beyond,
    beyondLetters,
    longWords,
    languages: matched,
  };
}

const isThaiConsonant = (char: string | undefined) =>
  char !== undefined && char >= "\u0e01" && char <= "\u0e2e";
const isThaiVowelMark = (char: string | undefined) =>
  char !== undefined &&
  (char === "\u0e31" || char === "\u0e47" || (char >= "\u0e34" && char <= "\u0e3a"));
const isThaiToneMark = (char: string | undefined) =>
  char !== undefined && char >= "\u0e48" && char <= "\u0e4e";

function thaiSpelled(text: string): boolean {
  for (let at = 0; at < text.length; at++) {
    const char = text[at] as string;
    const before = at > 0 ? text[at - 1] : undefined;
    if (isThaiVowelMark(char) && !isThaiConsonant(before)) return false;
    if (isThaiToneMark(char) && !(isThaiConsonant(before) || isThaiVowelMark(before))) return false;
    if (
      (char === "\u0e30" || char === "\u0e32" || char === "\u0e33" || char === "\u0e45") &&
      !(isThaiConsonant(before) || isThaiVowelMark(before) || isThaiToneMark(before))
    ) {
      return false;
    }
    if (char >= "\u0e40" && char <= "\u0e44" && !isThaiConsonant(text[at + 1])) return false;
  }
  return true;
}

function wordsHaveCase(text: string): boolean {
  let upper = 0;
  let lower = 0;
  let firstUpper = false;
  let beyond = false;
  let length = 0;
  for (let at = 0; at <= text.length; at++) {
    if (at < text.length) {
      const code = text.charCodeAt(at);
      if (code < 0x80) {
        if (isAsciiUpper(code)) {
          upper++;
          if (length === 0) firstUpper = true;
          length++;
          continue;
        }
        if (isAsciiLower(code)) {
          lower++;
          length++;
          continue;
        }
      } else {
        const char = text[at] as string;
        if (LETTER.test(char)) {
          if (UPPER.test(char)) {
            upper++;
            if (length === 0) firstUpper = true;
          } else if (LOWER.test(char)) lower++;
          beyond = true;
          length++;
          continue;
        }
      }
    }
    if (beyond && upper > 0 && lower > 0 && !(upper === 1 && firstUpper)) return false;
    upper = 0;
    lower = 0;
    firstUpper = false;
    beyond = false;
    length = 0;
  }
  return true;
}
