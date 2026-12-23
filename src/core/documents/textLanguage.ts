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

/** How much of a text its language is told from: the start of a long Mind says it as well as all of it. */
export const LANGUAGE_SAMPLE = 4000;

export const writtenInChinese = (text: string): boolean =>
  detectLanguage(text.slice(0, LANGUAGE_SAMPLE)) === "Chinese";

const CJK_LANGUAGES: ReadonlySet<TextLanguage | null> = new Set(["Chinese", "Japanese", "Korean"]);

export const writtenInCjk = (text: string): boolean => CJK_LANGUAGES.has(detectLanguage(text));

/** How many Documents are in each language: the most common first, then by name. */
export function languageList(
  languages: Iterable<TextLanguage | null>,
): { language: TextLanguage; documents: number }[] {
  const counts = new Map<TextLanguage, number>();
  for (const language of languages) {
    if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  return [...counts]
    .map(([language, documents]) => ({ language, documents }))
    .sort((a, b) => b.documents - a.documents || a.language.localeCompare(b.language));
}
