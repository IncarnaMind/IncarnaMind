/** A quotation, by the marks each language opens and closes it with. */
const QUOTATION =
  /"([^"]+)"|“([^”]+)”|„([^“”]+)[“”]|‘(.+?)’(?!\p{L})|「([^」]+)」|『([^』]+)』|«([^»]+)»/gsu;
/** "…", "...", ". . .", "[…]", "（……）" with words before and after it. */
const JOIN =
  /[\p{L}\p{N}][^\p{L}\p{N}…]{0,3}?\s*[[(（【]?\s*(?:…+|⋯+|\.(?:\s?\.){2,}|。{3,}|·{3,})\s*[\])）】]?[^\p{L}\p{N}]{0,3}[\p{L}\p{N}]/u;

/** Whether words in quotation marks leave some out between them (#5143). */
export const joinsQuotation = (text: string): boolean =>
  [...text.matchAll(QUOTATION)].some((match) =>
    match.slice(1).some((words) => words !== undefined && JOIN.test(words)),
  );

const YEAR = "(?:1[89]|20)\\d{2}[a-z]?";
const MONTH_OR_PERIOD =
  "(?:Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sept?|Oct|Nov|Dec)[a-z]*|Q[1-4]|H[12]|FY|Spring|Summer|Autumn|Fall|Winter";
const NAMED_PAPER = [
  // "Sato and Whitfield (2020)", "Okafor et al. (2021, p. 4)", "佐藤和惠特菲尔德（2020）"; an initial
  // before the year is an entry of a reference list: "Sato, H. (2020)."
  new RegExp(
    `(?:\\p{Lu}[\\p{L}\\p{M}’'-]*\\p{L}|\\p{Script=Han}|\\bal\\.?|\\bcolleagues|\\bothers)\\s*[(（[]\\s*${YEAR}\\s*(?:[,，;；:：][^()（）]*)?[)）\\]]`,
    "u",
  ),
  // "(Sato & Whitfield, 2020)", "（张伟等，2021）", "(see Brandt 2019; Lind 2020)"
  new RegExp(
    `[(（][^()（）]*(?:(?<![\\p{L}\\d])(?!(?:${MONTH_OR_PERIOD})\\b)\\p{Lu}[\\p{L}\\p{M}’'.-]*|\\bal\\.?|\\p{Script=Han})\\s*[,，]?\\s*${YEAR}(?!\\d|\\s*[年月-])[^()（）]*[)）]`,
    "u",
  ),
];

/** Whether it names a paper by its author and year (#5143). */
export const namesPaper = (text: string): boolean =>
  NAMED_PAPER.some((pattern) => pattern.test(text));
