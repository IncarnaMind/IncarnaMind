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
  /** Words of at least 3 letters in the encoding's script. */
  longWords: number;
  /** Words of at least 3 base letters lying wholly beyond ASCII. */
  beyondOnlyLongWords: number;
  /** Whether a Thai reading holds at least one Thai vowel sign (used for Thai sureness). */
  hasThaiVowel: boolean;
  /** Whether every non-ASCII symbol and punctuation character stands in its ordinary position. */
  symbolsInPlace: boolean;
  /** Language-coupled trigram score across only the languages whose alphabet fit this reading. */
  score: number;
  /** Same as `score`, including English for Windows-1252/ISO-8859-15 when all fitting pages agree. */
  loneScore: number;
  /** True when another fitting page decodes the sample identically but differs on bytes past it. */
  ambiguousTail: boolean;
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
  tr: "çğıöşüâîûİ",
  lt: "ąčęėįšųūž",
  lv: "āčēģīķļņšūž",
  et: "äöõüšž",
  vi: "ăâđêôơư",
};

/** Standalone one-letter words beyond ASCII for each Latin language, lower case. */
const ONE_LETTER_NON_ASCII: Readonly<Record<string, string>> = {
  fr: "àù",
  es: "áóú",
  pt: "éà",
  it: "è",
  ca: "à",
  sv: "öå",
  da: "øå",
  hu: "ő",
  lt: "į",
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
const CURRENCY_SYMBOLS = new Set(["€", "£", "¥", "¢", "฿", "₪"]);
const STANDALONE_SYMBOLS = new Set([
  "•",
  "€",
  "£",
  "¥",
  "¢",
  "฿",
  "₪",
  "©",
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
const MICRO_UNITS = new Set(["m", "g", "s", "l", "L", "A", "V", "W", "F", "H", "Ω"]);
const POWER_UNITS = new Set(["m", "cm", "mm", "km", "dm", "ft", "in", "м", "см", "мм", "км"]);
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
const CYRILLIC_BAD_START = /(?:^|[^\p{L}])[ьы]/iu;
// Russian never starts a word with ъ, whereas Bulgarian does (e.g. ъгъл, ъгломер).
const RUSSIAN_BAD_START = /(?:^|[^\p{L}])ъ/iu;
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

/** Supplemental high-frequency Italian trigrams including standalone one-letter words (`è`, `e`, `a`, `o`, `i`). */
const IT_1252_TRIGRAMS = [
  " è ",
  " e ",
  " a ",
  " o ",
  " i ",
  " il",
  " la",
  " le",
  " di",
  " de",
  " in",
  " un",
  " ch",
  " pe",
  " co",
  " no",
  " so",
  " si",
  " al",
  " da",
  " pr",
  " po",
  " pa",
  " re",
  " se",
  " st",
  " tu",
  " ve",
  " pi",
  " gi",
  " già",
  " più",
  "fè ",
  "cè ",
  "tà ",
  "iù ",
  "dì ",
  "già",
  "che",
  "per",
  "del",
  "con",
  "non",
  "una",
  "ell",
  "all",
  "ion",
  "zio",
  "nte",
  "ato",
  "ata",
  "ati",
  "ate",
  "ito",
  "ita",
  "ent",
  "ere",
  "are",
  "ire",
  "ono",
  "lla",
  "lle",
  "gli",
  "sta",
  "pro",
  "pre",
  "tra",
  "men",
  "com",
  "tto",
  "tti",
  "tte",
] as const;

/** High-frequency Slovenian trigrams for Windows-1250. */
const SL_1250_TRIGRAMS = [
  " je",
  " in",
  " na",
  " za",
  " se",
  " po",
  " so",
  " ki",
  " do",
  " pr",
  " ko",
  " ka",
  " bi",
  " bo",
  " ne",
  " od",
  " iz",
  " ob",
  " pa",
  " da",
  " te",
  " ta",
  " to",
  " vs",
  " v ",
  " s ",
  " z ",
  " o ",
  "je ",
  "ja ",
  "jo ",
  "ih ",
  "im ",
  "em ",
  "om ",
  "am ",
  "no ",
  "ni ",
  "na ",
  "ne ",
  "ti ",
  "te ",
  "ta ",
  "to ",
  "st ",
  "li ",
  "la ",
  "lo ",
  "le ",
  "ov ",
  "ev ",
  "ski",
  "ska",
  "sko",
  "nje",
  "ost",
  "pri",
  "pro",
  "pre",
  "raz",
  "pod",
  "pos",
  "pot",
  "ter",
  "ker",
  "kot",
  "vse",
  "bil",
  "ali",
  "rač",
  "čak",
  "nač",
  "let",
  "del",
] as const;

/** High-frequency Croatian trigrams for Windows-1250. */
const HR_1250_TRIGRAMS = [
  " je",
  " na",
  " za",
  " se",
  " po",
  " su",
  " da",
  " pr",
  " ko",
  " ka",
  " od",
  " iz",
  " do",
  " ne",
  " bi",
  " ov",
  " sv",
  " tr",
  " go",
  " u ",
  " i ",
  " s ",
  " o ",
  "je ",
  "ja ",
  "ju ",
  "ih ",
  "im ",
  "em ",
  "om ",
  "am ",
  "no ",
  "ni ",
  "na ",
  "ne ",
  "ti ",
  "te ",
  "ta ",
  "to ",
  "li ",
  "la ",
  "lo ",
  "le ",
  "ov ",
  "ev ",
  "ski",
  "ska",
  "sko",
  "nje",
  "ost",
  "pri",
  "pro",
  "pre",
  "raz",
  "pod",
  "pos",
  "pot",
  "kao",
  "ili",
  "ako",
  "sve",
  "bio",
  "što",
  "ćem",
  "rač",
  "ček",
  "tje",
  "dan",
  "god",
] as const;

/** General-prose Lithuanian trigrams for Windows-1257. */
const LT_1257_TRIGRAMS = [
  " ir",
  " pa",
  " pr",
  " su",
  " ne",
  " ka",
  " ta",
  " ko",
  " vi",
  " nu",
  " už",
  " ap",
  " at",
  " iš",
  " bu",
  " ik",
  " ši",
  " jū",
  " į ",
  "as ",
  "is ",
  "us ",
  "os ",
  "es ",
  "ės ",
  "ai ",
  "ių ",
  "ų ",
  "ti ",
  "te ",
  "to ",
  "ta ",
  "tu ",
  "io ",
  "ie ",
  "iu ",
  "ia ",
  "ja ",
  "je ",
  "mo ",
  "me ",
  "ma ",
  "no ",
  "ni ",
  "na ",
  "ra ",
  "ri ",
  "ro ",
  "si ",
  "sa ",
  "so ",
  "va ",
  "vi ",
  "vo ",
  "pri",
  "pro",
  "par",
  "pas",
  "pat",
  "sus",
  "kur",
  "kad",
  "tai",
  "bet",
  "dar",
  "nuo",
  "per",
  "kas",
  "vis",
  "kai",
  "šio",
  "ing",
  "ima",
  "imo",
  "ini",
  "yti",
  "oti",
  "ati",
  "čių",
  "žių",
  "šių",
] as const;

/** General-prose Latvian trigrams for Windows-1257. */
const LV_1257_TRIGRAMS = [
  " un",
  " ar",
  " pa",
  " pr",
  " sa",
  " iz",
  " no",
  " uz",
  " ir",
  " ka",
  " ko",
  " vi",
  " ne",
  " ap",
  " at",
  " ti",
  " ja",
  " šī",
  " va",
  " ga",
  " lī",
  " nā",
  " mū",
  " jū",
  "as ",
  "is ",
  "us ",
  "es ",
  "os ",
  "ai ",
  "am ",
  "em ",
  "im ",
  "um ",
  "ās ",
  "īs ",
  "ūs ",
  "ti ",
  "te ",
  "ta ",
  "to ",
  "tu ",
  "na ",
  "ni ",
  "no ",
  "nu ",
  "ra ",
  "ri ",
  "ro ",
  "ru ",
  "sa ",
  "si ",
  "so ",
  "su ",
  "va ",
  "vi ",
  "ja ",
  "je ",
  "ju ",
  "la ",
  "li ",
  "lu ",
  "da ",
  "di ",
  "du ",
  "ka ",
  "ki ",
  "ku ",
  "ma ",
  "mi ",
  "mu ",
  "ba ",
  "bi ",
  "ga ",
  "gi ",
  "pri",
  "pro",
  "par",
  "pas",
  "pat",
  "ap ",
  "tik",
  "vis",
  "kad",
  "kas",
  "bet",
  "pie",
  "pār",
  "šan",
  "ana",
  "ien",
  "iem",
  "ing",
  "isk",
  "āja",
  "ēja",
  "īja",
  "oja",
  "īšu",
  "oša",
  "uma",
  "umu",
  "ībā",
  "ību",
  "nie",
  "sta",
  "ste",
  "sti",
  "sto",
  "stu",
  "dz ",
  "līd",
  "īdz",
  "nāk",
  "jau",
  "sav",
  "var",
  "dar",
  "val",
  "gal",
  "maz",
  "lai",
  "kur",
  "tur",
  "mēs",
  "tas",
  "tās",
  "tie",
  "tām",
  "šīs",
  "šis",
] as const;

/** General-prose Estonian trigrams for Windows-1257. */
const ET_1257_TRIGRAMS = [
  " ja",
  " on",
  " se",
  " ka",
  " ko",
  " ku",
  " ke",
  " ki",
  " te",
  " ta",
  " to",
  " tu",
  " va",
  " vi",
  " pa",
  " pe",
  " pr",
  " ar",
  " aa",
  " ju",
  " ei",
  " et",
  " om",
  " ol",
  " uu",
  " ül",
  " kä",
  " nä",
  " pä",
  " tõ",
  "as ",
  "is ",
  "us ",
  "es ",
  "os ",
  "ad ",
  "ed ",
  "id ",
  "ud ",
  "da ",
  "de ",
  "te ",
  "ta ",
  "ti ",
  "to ",
  "se ",
  "sa ",
  "si ",
  "le ",
  "la ",
  "li ",
  "ne ",
  "na ",
  "ni ",
  "me ",
  "ma ",
  "ga ",
  "ks ",
  "lt ",
  "st ",
  "nd ",
  "el ",
  "al ",
  "ol ",
  "ul ",
  "il ",
  "en ",
  "an ",
  "in ",
  "on ",
  "un ",
  "ja ",
  "et ",
  "ei ",
  "ka ",
  "mis",
  "kas",
  "kui",
  "see",
  "sel",
  "est",
  "ste",
  "sti",
  "use",
  "dus",
  "lik",
  "ata",
  "ava",
  "aks",
  "ele",
  "elt",
  "ine",
  "ise",
  "ist",
  "ast",
  "ust",
  "ost",
  "ell",
  "all",
  "oll",
  "pär",
  "jär",
  "oma",
  "oli",
  "ole",
  "uus",
  "uue",
  "näd",
  "saa",
  "tee",
  "val",
  "üle",
  "ühe",
  "kog",
  "kõi",
  "lõp",
  "töö",
  "päe",
  "aeg",
] as const;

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
    [
      ["fi", compileTrigrams("windows-1252", FI_1252_TRIGRAMS)],
      ["it", compileTrigrams("windows-1252", IT_1252_TRIGRAMS)],
    ],
    [["ca", ["es", "fr"]]],
  );
  const latin2 = fromMulti(new sbcs.ISO_8859_2(), [
    ["sk", compileTrigrams("windows-1250", SK_1250_TRIGRAMS)],
    ["sl", compileTrigrams("windows-1250", SL_1250_TRIGRAMS)],
    ["hr", compileTrigrams("windows-1250", HR_1250_TRIGRAMS)],
  ]);
  const baltic1257 = fromMulti(new sbcs.windows_1257(), [
    ["lt", compileTrigrams("windows-1257", LT_1257_TRIGRAMS)],
    ["lv", compileTrigrams("windows-1257", LV_1257_TRIGRAMS)],
    ["et", compileTrigrams("windows-1257", ET_1257_TRIGRAMS)],
  ]);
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
    ["windows-1257", baltic1257],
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

/** English trigram score on `sample`, used to reject English text with stray high bytes on GB18030 override. */
export function scoreEnglishTrigrams(sample: Uint8Array): number {
  const model = MODELS.get("windows-1252");
  if (!model) return 0;
  let best = 0;
  for (const table of model.byLang.get("en") ?? []) {
    const s = scoreTrigramTable(sample, model.byteMap, table);
    if (s > best) best = s;
  }
  return best;
}

const singleByteTables = new Map<string, readonly (string | null)[]>();

function singleByteTable(encoding: string): readonly (string | null)[] {
  const cached = singleByteTables.get(encoding);
  if (cached) return cached;
  const table: (string | null)[] = new Array(128);
  for (let i = 0; i < 128; i++) {
    table[i] = decodedStrictly(encoding, new Uint8Array([0x80 + i]), true);
  }
  singleByteTables.set(encoding, table);
  return table;
}

function validOnTail(encoding: string, tailHighBytes: Uint8Array): boolean {
  const table = singleByteTable(encoding);
  for (let i = 0; i < 128; i++) {
    if (tailHighBytes[i] === 1 && table[i] === null) return false;
  }
  return true;
}

function sameOnTail(a: string, b: string, tailHighBytes: Uint8Array): boolean {
  const tableA = singleByteTable(a);
  const tableB = singleByteTable(b);
  for (let i = 0; i < 128; i++) {
    if (tailHighBytes[i] === 1 && tableA[i] !== tableB[i]) return false;
  }
  return true;
}

/** Evaluates all single-byte candidate encodings on `sample`, deduplicating identical decoded text. */
export function scoreSingleByte(
  sample: Uint8Array,
  whole: boolean,
  tailHighBytes: Uint8Array | null = null,
): SingleByteReading[] {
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
  if (tailHighBytes) {
    for (let i = 0; i < 0x20; i++) {
      if (tailHighBytes[i] === 1) {
        has1252Only = true;
        break;
      }
    }
    if (
      tailHighBytes[0xa4 - 0x80] === 1 ||
      tailHighBytes[0xa6 - 0x80] === 1 ||
      tailHighBytes[0xa8 - 0x80] === 1 ||
      tailHighBytes[0xb4 - 0x80] === 1 ||
      tailHighBytes[0xb8 - 0x80] === 1 ||
      tailHighBytes[0xbc - 0x80] === 1 ||
      tailHighBytes[0xbd - 0x80] === 1 ||
      tailHighBytes[0xbe - 0x80] === 1
    ) {
      hasIso15Byte = true;
    }
  }

  const results: SingleByteReading[] = [];
  for (const encoding of SINGLE_BYTE) {
    if (encoding === "iso-8859-15" && (!hasIso15Byte || has1252Only)) continue;
    if (tailHighBytes !== null && !validOnTail(encoding, tailHighBytes)) continue;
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
          known.beyondOnlyLongWords = check.beyondOnlyLongWords;
          known.hasThaiVowel = check.hasThaiVowel;
          known.symbolsInPlace = check.symbolsInPlace;
          known.score = score;
          known.loneScore = loneScore;
          known.ambiguousTail = false;
        } else {
          if (tailHighBytes !== null && !sameOnTail(known.encoding, encoding, tailHighBytes)) {
            known.ambiguousTail = true;
          }
          if (score > known.score) {
            known.score = score;
            if (known.ambiguousTail || known.encoding !== "windows-1252") {
              known.encoding = encoding;
            }
          }
          if (loneScore > known.loneScore) known.loneScore = loneScore;
          known.symbolsInPlace = known.symbolsInPlace && check.symbolsInPlace;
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
      beyondOnlyLongWords: check.beyondOnlyLongWords,
      hasThaiVowel: check.hasThaiVowel,
      symbolsInPlace: check.symbolsInPlace,
      score,
      loneScore,
      ambiguousTail: false,
    });
  }
  return results;
}

const isDigitAt = (text: string, at: number): boolean =>
  at >= 0 && at < text.length && isAsciiDigitCode(text.charCodeAt(at));
const isLetterAt = (text: string, at: number): boolean =>
  at >= 0 && at < text.length && isLetter(text[at]);
const isNumericSepBefore = (text: string, at: number): boolean =>
  at >= 2 && (text[at - 1] === "," || text[at - 1] === ".") && isDigitAt(text, at - 2);
const isNumericSepAfter = (text: string, at: number): boolean =>
  at + 2 < text.length && (text[at + 1] === "," || text[at + 1] === ".") && isDigitAt(text, at + 2);

function precedesPowerUnit(text: string, at: number): boolean {
  if (isDigitAt(text, at - 1)) return true;
  for (const len of [2, 1]) {
    if (at < len) continue;
    const token = text.slice(at - len, at);
    if (!POWER_UNITS.has(token)) continue;
    if (at === len || !isLetterAt(text, at - len - 1)) return true;
  }
  return false;
}

function precedesCapitalizedWord(text: string, at: number): boolean {
  let end = at - 1;
  if (end >= 0 && text[end] === " ") end--;
  if (end < 0 || !isLetterAt(text, end)) return false;
  let start = end;
  while (start > 0 && isLetterAt(text, start - 1)) start--;
  if (end - start + 1 < 2) return false;
  const first = text[start] as string;
  const code = first.charCodeAt(0);
  return code < 0x80 ? isAsciiUpper(code) : UPPER.test(first);
}

/**
 * Whether a non-ASCII symbol or punctuation character at `at` stands in its ordinary position
 * (#4032). A reading with any symbol or punctuation out of place stays unsure.
 */
function symbolOrPunctInPlace(
  text: string,
  at: number,
  char: string,
  encoding: string,
  openSingleQuote: boolean,
): boolean {
  const prev = at > 0 ? text[at - 1] : undefined;
  const next = at + 1 < text.length ? text[at + 1] : undefined;
  if (CURRENCY_SYMBOLS.has(char)) {
    const leading =
      !isLetterAt(text, at - 1) &&
      !isDigitAt(text, at - 1) &&
      !isNumericSepBefore(text, at) &&
      (isDigitAt(text, at + 1) || ((next === " " || next === "\u00a0") && isDigitAt(text, at + 2)));
    const trailing =
      !isLetterAt(text, at + 1) &&
      !isDigitAt(text, at + 1) &&
      !isNumericSepAfter(text, at) &&
      ((char === "¢" && isDigitAt(text, at - 1)) ||
        ((prev === " " || prev === "\u00a0") && isDigitAt(text, at - 2)));
    return leading !== trailing;
  }
  if (char === "°") {
    const afterNum =
      isDigitAt(text, at - 1) || ((prev === " " || prev === "\u00a0") && isDigitAt(text, at - 2));
    return (
      afterNum &&
      !isDigitAt(text, at + 1) &&
      (!isLetterAt(text, at + 1) || next === "C" || next === "F")
    );
  }
  if (char === "‰") {
    const afterNum =
      isDigitAt(text, at - 1) || ((prev === " " || prev === "\u00a0") && isDigitAt(text, at - 2));
    return afterNum && !isLetterAt(text, at + 1) && !isDigitAt(text, at + 1);
  }
  if (char === "©") {
    if (isDigitAt(text, at - 1) || isNumericSepBefore(text, at) || isLetterAt(text, at + 1)) {
      return false;
    }
    const afterWord = precedesCapitalizedWord(text, at);
    const beforeYear = /^ ?(?:19|20)\d\d(?:\D|$)/.test(text.slice(at + 1, at + 7));
    return afterWord || beforeYear;
  }
  if (char === "®" || char === "™") {
    if (isLetterAt(text, at + 1) || isDigitAt(text, at + 1)) return false;
    return precedesCapitalizedWord(text, at);
  }
  if (char === "×" || char === "÷") {
    const spaced = prev === " " && next === " ";
    if (spaced) return isDigitAt(text, at - 2) && isDigitAt(text, at + 2);
    return isDigitAt(text, at - 1) && isDigitAt(text, at + 1);
  }
  if (char === "±") {
    if (isNumericSepBefore(text, at)) return false;
    const beforeNextNum = isDigitAt(text, at + 1) || (next === " " && isDigitAt(text, at + 2));
    if (!beforeNextNum) return false;
    return !isDigitAt(text, at - 1) || isDigitAt(text, at + 1);
  }
  if (char === "–") {
    return (
      (prev === " " && next === " ") ||
      (isDigitAt(text, at - 1) && isDigitAt(text, at + 1) && next !== "0")
    );
  }
  if (char === "—") {
    return prev === " " && next === " ";
  }
  if (char === "\u00a0") {
    const thousandsGroup =
      isDigitAt(text, at - 1) &&
      isDigitAt(text, at + 1) &&
      isDigitAt(text, at + 2) &&
      isDigitAt(text, at + 3) &&
      !isDigitAt(text, at + 4);
    const numAndUnit =
      isDigitAt(text, at - 1) &&
      (isLetterAt(text, at + 1) ||
        thousandsGroup ||
        next === "°" ||
        next === "‰" ||
        next === "%" ||
        (next !== undefined && CURRENCY_SYMBOLS.has(next)));
    const frenchPunct =
      prev === "«" || next === "»" || next === ":" || next === ";" || next === "?" || next === "!";
    return numAndUnit || frenchPunct;
  }
  if (char === "§" || char === "№") {
    if (isLetterAt(text, at - 1) || isDigitAt(text, at - 1) || isNumericSepBefore(text, at)) {
      return false;
    }
    return isDigitAt(text, at + 1) || (next === " " && isDigitAt(text, at + 2));
  }
  if (char === "µ") {
    if (isLetterAt(text, at - 1) || isNumericSepBefore(text, at)) return false;
    const okLeft =
      prev === undefined || prev === " " || prev === "\u00a0" || isDigitAt(text, at - 1);
    return okLeft && next !== undefined && MICRO_UNITS.has(next);
  }
  if (char === "²" || char === "³") {
    return !isLetterAt(text, at + 1) && !isDigitAt(text, at + 1) && precedesPowerUnit(text, at);
  }
  if (char === "½" || char === "¼" || char === "¾") {
    return (
      !isLetterAt(text, at - 1) &&
      !isNumericSepBefore(text, at) &&
      !isLetterAt(text, at + 1) &&
      !isDigitAt(text, at + 1)
    );
  }
  if (char === "•") {
    return (prev === undefined || prev === "\n" || prev === " ") && next === " ";
  }
  if (char === "·") {
    return (prev === "l" && next === "l") || (prev === " " && next === " ");
  }
  if (char === "…") {
    return (
      !isDigitAt(text, at - 1) &&
      !isNumericSepBefore(text, at) &&
      !isLetterAt(text, at + 1) &&
      !isDigitAt(text, at + 1) &&
      next !== ","
    );
  }
  if (char === "’") {
    if (isLetterAt(text, at - 1) && isLetterAt(text, at + 1)) return true;
    if (openSingleQuote && !isLetterAt(text, at + 1)) return true;
    return (prev === "s" || prev === "S") && !isDigitAt(text, at + 1) && !isLetterAt(text, at + 1);
  }
  if (char === "،" || char === "؛" || char === "؟") {
    return encoding === "windows-1256";
  }
  if (char === "¿") return text.includes("?");
  if (char === "¡") return text.includes("!");
  return true;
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
  beyondOnlyLongWords: number;
  hasThaiVowel: boolean;
  symbolsInPlace: boolean;
  languages: readonly string[];
} {
  const reject = {
    fits: false,
    letters: 0,
    beyond: 0,
    beyondLetters: 0,
    longWords: 0,
    beyondOnlyLongWords: 0,
    hasThaiVowel: false,
    symbolsInPlace: false,
    languages: [] as readonly string[],
  };
  const script = NON_LATIN_SCRIPT_OF[encoding] ?? LATIN;
  const letters = new Set<string>();
  const oneLetterBeyond = new Set<string>();
  let all = 0;
  let beyondLetters = 0;
  let beyondSymbols = 0;
  let longWords = 0;
  let currentScriptWord = 0;
  let wordAscii = 0;
  let wordBeyond = 0;
  let lastBeyondChar = "";
  let beyondOnlyLongWords = 0;
  let symbolsInPlace = true;
  let openSingleQuotes = 0;
  const seenPunct = new Set<string>();

  const endWord = () => {
    if (currentScriptWord >= 3) longWords++;
    currentScriptWord = 0;
    if (wordAscii === 0 && wordBeyond > 0) {
      if (wordBeyond === 1) oneLetterBeyond.add(lastBeyondChar);
      if (wordBeyond >= 3) beyondOnlyLongWords++;
    }
    wordAscii = 0;
    wordBeyond = 0;
    lastBeyondChar = "";
  };

  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    if (code < 0x80) {
      if (isAsciiLetterCode(code)) {
        all++;
        wordAscii++;
        if (script === LATIN) currentScriptWord++;
        else {
          if (currentScriptWord >= 3) longWords++;
          currentScriptWord = 0;
        }
        continue;
      }
      endWord();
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
      endWord();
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
      if ((char === "®" || char === "™") && nextLetter) return reject;
      if (char === "°" && (prevLetter || (nextLetter && next !== "C" && next !== "F"))) {
        return reject;
      }
      if ((char === "—" || char === "–") && prevWord !== nextWord) return reject;
      if (char === "·" && !(prev === "l" && next === "l") && (prevWord || nextWord)) return reject;
      if ((char === "²" || char === "³") && !precedesPowerUnit(text, at)) {
        return reject;
      }
      if (char === "’" && !prevLetter && isAsciiDigitCode(next?.charCodeAt(0) ?? 0)) return reject;
      if (char === "‘") openSingleQuotes++;
      if (!symbolOrPunctInPlace(text, at, char, encoding, openSingleQuotes > 0)) {
        symbolsInPlace = false;
      }
      if (char === "’" && openSingleQuotes > 0 && !(prevLetter && nextLetter)) {
        openSingleQuotes--;
      }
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
    // JS lowercases Turkish dotted İ (U+0130) to two code units ("i\u0307"); keep it distinct.
    const lowered = char === "\u0130" ? "\u0130" : char.toLowerCase();
    if (!COMBINING.test(char)) {
      currentScriptWord++;
      wordBeyond++;
      lastBeyondChar = lowered;
    }
    letters.add(lowered);
  }
  endWord();

  // Paired quotes and guillemets must not appear half-matched from a lone damaged byte.
  if (seenPunct.has("“") !== seenPunct.has("”")) return reject;
  if (seenPunct.has("«") !== seenPunct.has("»")) return reject;
  if (seenPunct.has("‘") && !seenPunct.has("’")) return reject;
  if (openSingleQuotes > 0) symbolsInPlace = false;
  if (seenPunct.has("„") && !seenPunct.has("“") && !seenPunct.has("”")) return reject;

  const beyond = beyondLetters + beyondSymbols;
  const spanishPunct = seenPunct.has("¿") || seenPunct.has("¡");
  if (beyond === 0) return { ...reject, letters: all };
  if (beyondLetters === 0) {
    if (script !== LATIN) return { ...reject, letters: all, beyond };
    const langs = spanishPunct
      ? (WRITES[encoding] ?? []).filter((lang) => lang === "es" || lang === "ca")
      : (WRITES[encoding] ?? []);
    return {
      fits: langs.length > 0,
      letters: all,
      beyond,
      beyondLetters: 0,
      longWords,
      beyondOnlyLongWords,
      hasThaiVowel: false,
      symbolsInPlace,
      languages: langs,
    };
  }
  if (script === LATIN && beyondLetters === all) {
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
    const thai = inspectThai(text);
    if (!thai.spelled) return { ...reject, letters: all, beyond, beyondLetters, longWords };
    return {
      fits: true,
      letters: all,
      beyond,
      beyondLetters,
      longWords,
      beyondOnlyLongWords,
      hasThaiVowel: thai.hasVowel,
      symbolsInPlace,
      languages: ["th"],
    };
  }

  const other = OTHER_ALPHABETS[encoding];
  if (other) {
    const russianBadStart =
      encoding === "windows-1251" || encoding === "koi8-r" ? RUSSIAN_BAD_START.test(text) : false;
    const matched = other
      .filter(
        ({ lang, letters: alphabet }) =>
          !(lang === "ru" && russianBadStart) &&
          [...letters].every((letter) => alphabet.includes(letter)),
      )
      .map(({ lang }) => lang);
    return {
      fits: matched.length > 0,
      letters: all,
      beyond,
      beyondLetters,
      longWords,
      beyondOnlyLongWords,
      hasThaiVowel: false,
      symbolsInPlace,
      languages: matched,
    };
  }

  const latinLangs = WRITES[encoding] ?? [];
  const allowCombining = encoding === "windows-1258";
  const matched = latinLangs.filter((language) => {
    if (spanishPunct && language !== "es" && language !== "ca") return false;
    const oneLetterAllowed = ONE_LETTER_NON_ASCII[language] ?? "";
    for (const solo of oneLetterBeyond) {
      if (!oneLetterAllowed.includes(solo)) return false;
    }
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
    beyondOnlyLongWords,
    hasThaiVowel: false,
    symbolsInPlace,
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

function inspectThai(text: string): { spelled: boolean; hasVowel: boolean } {
  let hasVowel = false;
  for (let at = 0; at < text.length; at++) {
    const char = text[at] as string;
    const before = at > 0 ? text[at - 1] : undefined;
    if (isThaiVowelMark(char)) {
      if (!isThaiConsonant(before)) return { spelled: false, hasVowel };
      hasVowel = true;
    }
    if (isThaiToneMark(char) && !(isThaiConsonant(before) || isThaiVowelMark(before))) {
      return { spelled: false, hasVowel };
    }
    if (char === "\u0e30" || char === "\u0e32" || char === "\u0e33" || char === "\u0e45") {
      if (!(isThaiConsonant(before) || isThaiVowelMark(before) || isThaiToneMark(before))) {
        return { spelled: false, hasVowel };
      }
      hasVowel = true;
    }
    if (char >= "\u0e40" && char <= "\u0e44") {
      if (!isThaiConsonant(text[at + 1])) return { spelled: false, hasVowel };
      hasVowel = true;
    }
  }
  return { spelled: true, hasVowel };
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
