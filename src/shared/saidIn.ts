import { INLINE_NODE } from "./sentences";

const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
export const DATE = [
  "\\d{1,4}[-/.]\\d{1,2}[-/.]\\d{1,4}",
  `\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}(?:,?\\s+\\d{4})?`,
  `${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?(?!\\d)`,
  `${MONTH},?\\s+\\d{4}`,
  "\\d{4}\\s*年(?:\\s*\\d{1,2}\\s*月)?(?:\\s*\\d{1,2}\\s*日)?",
  "\\d{1,2}\\s*月(?:\\s*\\d{1,2}\\s*日)?",
  "(?<![\\d.,])(?:19|20)\\d{2}(?![\\d%]|[.,]\\d)",
].join("|");
export const PAGE =
  "(?:pages?|pp?\\.)\\s*\\d+(?:\\s*[-–—]\\s*\\d+)?(?:\\s*(?:of|/)\\s*\\d+)?|第\\s*\\d+\\s*[页頁](?:\\s*[,，/]?\\s*共\\s*\\d+\\s*[页頁])?";
/** A date, a page number or a list's number, with nothing beside it. */
const ALONE = new RegExp(
  `^(?:${DATE}|${PAGE}|[-–—]\\s*\\d+\\s*[-–—]|\\(?(?:\\d+(?:\\.\\d+)*|[a-z]|[ivx]+)[.)、）])$`,
  "iu",
);
export const ENDS_A_SENTENCE = /[.!?。！？؟।…]["'”’»)\]」』】]*$/u;
const WORDS = /[\p{L}\p{N}]/u;
/** More than one word: in a script without spaces, more characters than a word mostly has. */
const SEVERAL_WORDS =
  /[\p{L}\p{N}]\S*\s+\S*[\p{L}\p{N}]|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]{3}/u;

const says = (line: string): boolean =>
  WORDS.test(line) &&
  !ALONE.test(line) &&
  (/\d/.test(line) || ENDS_A_SENTENCE.test(line) || SEVERAL_WORDS.test(line));

/**
 * The first line that may say something; null for none. In doubt it does (#4978): "Not read" is
 * true of a title too, while "All supported" over a claim nobody read is not.
 */
export function saidIn(text: string): string | null {
  const lines = text.replaceAll(INLINE_NODE, " ").split("\n");
  return lines.map((line) => line.trim()).find(says) ?? null;
}
