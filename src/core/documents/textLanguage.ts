/**
 * The language a Document is written in, told from a sample of its text, so
 * the search Tool can tell an Answer which languages the Documents in scope
 * are in (ADR-0007). Search matches a query best in a Document's own
 * language: the built-in embedding model and keyword search don't bridge
 * languages well (ADR-0009), so a Question in another language is also
 * searched in theirs.
 *
 * Small on purpose: CJK languages by their scripts, and a few Latin-script
 * languages by their most common words. Anything else is no language, and
 * isn't named.
 */

/** A language as the model is told it, in English. */
export type TextLanguage = string;

/** Common words that tell Latin-script languages apart: few appear in more than one list. */
const LATIN_WORDS: Readonly<Record<TextLanguage, ReadonlySet<string>>> = {
  English: new Set(
    "the and of to is that with for this are was from which have has not be by it as what how why who where when does did can about my your you there any all please".split(
      " ",
    ),
  ),
  French: new Set("les des est une dans pour qui sur avec pas sont du ce cette aux".split(" ")),
  German: new Set("der die und das ist nicht mit sich auf für eine dem werden auch".split(" ")),
  Spanish: new Set("el los las y por para del se es como más pero sus".split(" ")),
  Italian: new Set("il di che per non della sono gli nel anche delle alla".split(" ")),
  Portuguese: new Set("os do da em não uma são mais ao das dos pelo".split(" ")),
  Dutch: new Set("het een van en dat op voor niet zijn worden ook maar".split(" ")),
};

/** At least this many common words, so a few names or figures aren't a language. */
const MIN_COMMON_WORDS = 3;

const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

/** The kanji Japanese writes most with: the first level of its own character set. */
let commonKanji: ReadonlySet<string> | undefined;
function isCommonKanji(char: string): boolean {
  if (!commonKanji) {
    const bytes: number[] = [];
    for (let code = 0x889f; code <= 0x9872; code++) {
      const low = code & 0xff;
      if (low >= 0x40 && low !== 0x7f && low <= 0xfc) bytes.push(code >> 8, low);
    }
    commonKanji = new Set(new TextDecoder("shift_jis").decode(new Uint8Array(bytes)));
  }
  return commonKanji.has(char);
}

/** More than this share of characters Japanese seldom writes is Chinese, which may quote some kana. */
const UNCOMMON_KANJI = 0.1;

/** Whether kana are the text's own, though few beside its kanji, as in a line of figures. */
function writesKana(text: string): boolean {
  if (!/\p{Script=Hiragana}/u.test(text)) return false;
  const han = text.match(/\p{Script=Han}/gu) ?? [];
  return han.filter((char) => !isCommonKanji(char)).length <= han.length * UNCOMMON_KANJI;
}

/** The language `text` is mostly written in, or null when it can't tell. */
export function detectLanguage(text: string, minimumWords = MIN_COMMON_WORDS): TextLanguage | null {
  const han = count(text, /\p{Script=Han}/gu);
  const kana = count(text, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  const hangul = count(text, /\p{Script=Hangul}/gu);
  const words = text.toLowerCase().match(/\p{Script=Latin}+/gu) ?? [];
  // A CJK character stands for about a word.
  const cjk = han + kana + hangul;
  if (cjk > 0 && cjk >= words.length) {
    if (hangul > han + kana) return "Korean";
    if (kana >= (han + kana) * 0.2 || writesKana(text)) return "Japanese";
    return "Chinese";
  }
  let best: TextLanguage | null = null;
  let bestCount = 0;
  for (const [language, common] of Object.entries(LATIN_WORDS)) {
    const found = words.filter((word) => common.has(word)).length;
    if (found > bestCount) {
      best = language;
      bestCount = found;
    }
  }
  return bestCount >= minimumWords ? best : null;
}

/** What a text quotes or adds in brackets, on one line. */
const SET_APART =
  /“[^”\n]*”|"[^"\n]*"|「[^」\n]*」|『[^』\n]*』|‘[^’\n]*’|《[^》\n]*》|\([^()\n]*\)|（[^（）\n]*）/gu;

/**
 * The language a text's own words are in: an English report that quotes a Chinese contract's
 * clauses is English, though most of its characters are the contract's (#5125).
 */
export const detectOwnLanguage = (text: string): TextLanguage | null =>
  detectLanguage(text.replace(SET_APART, " ")) ?? detectLanguage(text);

const REQUEST_QUOTED = /“[^“”]*”|"[^"]*"|「[^」]*」/gu;
const NON_LATIN_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}]/u;

/** The language a request's own words are in, or null when mixed or too short to tell. */
export function requestLanguage(request: string): TextLanguage | null {
  const words = request.replace(REQUEST_QUOTED, " ");
  if (/\p{Script=Latin}/u.test(words) && NON_LATIN_SCRIPT.test(words)) return null;
  return detectOwnLanguage(words);
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/** Whether two texts are in different languages; one too short to tell is told by its script. */
export function inDifferentLanguages(one: string, other: string): boolean {
  if (!/\p{L}/u.test(one) || !/\p{L}/u.test(other)) return false;
  const [first, second] = [detectOwnLanguage(one), detectOwnLanguage(other)];
  if (first !== null && second !== null) return first !== second;
  const scriptOf = (text: string, known: TextLanguage | null) => {
    const latin = count(text, /\p{Script=Latin}+/gu);
    const cjk = count(text, CJK);
    const cyrillic = count(text, /\p{Script=Cyrillic}+/gu);
    if (cjk > 0 && cjk >= latin && cjk >= cyrillic) return "cjk";
    if (cyrillic > 0 && (cyrillic >= latin || (known === null && cyrillic >= 2)) && cyrillic >= cjk)
      return "cyrillic";
    return "latin";
  };
  return scriptOf(one, first) !== scriptOf(other, second);
}

/** A language holds a fair part of a text from this share of it: two halves of a call, not a quotation. */
const FAIR_PART = 0.25;
/** About a paragraph, so each half of a text that changes language is told by itself. */
const PIECE = 500;
/** How many words a CJK character says, so an hour of each language weighs about the same. */
const CJK_WORDS = 0.6;

/**
 * The languages a fair part of `text` is written in, the most of it first: both of a call that
 * changes language halfway or of a contract in two (#5036), and one of a Chinese text with
 * English names in it.
 */
export function detectLanguages(text: string): TextLanguage[] {
  const parts = new Map<TextLanguage | null, number>();
  const add = (language: TextLanguage | null, amount: number) => {
    if (amount > 0) parts.set(language, (parts.get(language) ?? 0) + amount);
  };
  for (let at = 0; at < text.length; at += PIECE) {
    const piece = text.slice(at, at + PIECE);
    // Each script by itself: a paragraph and its translation can stand in one piece.
    const latin = piece.match(/\p{Script=Latin}+/gu) ?? [];
    const cjk = piece.match(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu,
    );
    add(detectLanguage(latin.join(" ")), latin.length);
    if (cjk) add(detectLanguage(cjk.join("")), cjk.length * CJK_WORDS);
  }
  const whole = [...parts.values()].reduce((sum, amount) => sum + amount, 0);
  const fair = [...parts]
    .sort(([, a], [, b]) => b - a)
    .flatMap(([language, amount]) => (language && amount >= whole * FAIR_PART ? [language] : []));
  if (fair.length > 0) return fair;
  const mostly = detectLanguage(text);
  return mostly ? [mostly] : [];
}

/** How much of a text its language is told from: the start of a long Mind says it as well as all of it. */
export const LANGUAGE_SAMPLE = 4000;

export const writtenInChinese = (text: string): boolean =>
  detectLanguage(text.slice(0, LANGUAGE_SAMPLE)) === "Chinese";

const CJK_LANGUAGES: ReadonlySet<TextLanguage | null> = new Set(["Chinese", "Japanese", "Korean"]);

export const writtenInCjk = (text: string): boolean => CJK_LANGUAGES.has(detectLanguage(text));

/** How many Documents are in each language, one in two counted for both: the most common first, then by name. */
export function languageList(
  languages: Iterable<TextLanguage>,
): { language: TextLanguage; documents: number }[] {
  const counts = new Map<TextLanguage, number>();
  for (const language of languages) counts.set(language, (counts.get(language) ?? 0) + 1);
  return [...counts]
    .map(([language, documents]) => ({ language, documents }))
    .sort((a, b) => b.documents - a.documents || a.language.localeCompare(b.language));
}
