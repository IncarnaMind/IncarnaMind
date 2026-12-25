/** Which stops the segmenter ends a sentence at that end none, and the other way round (#5013). */

const FIRST_WORD = /^[“"‘'(（[]*(\p{Lu}\.|\p{Lu}\p{L}*)(?![\p{L}\p{N}-])/u;

/** Words that start a sentence and no name: a capital after "U.S.", "Inc." or "James D." is read by them. */
const STARTS_A_SENTENCE = new Set(
  (
    "a after all also although an and any as at because before both but by during each even every " +
    "few for from he her here his how however i if in instead it its many more most mr mrs ms no " +
    "not on once one or other our over she since so some such that the their then there these they " +
    "this those though through thus to today under unless until we what when where whether which " +
    "while who why with within without you your"
  ).split(" "),
);
const ADVERB_FIRST = /^\p{Lu}\p{Ll}+ly,/u;

const startsASentence = (next: string): boolean =>
  ADVERB_FIRST.test(next) || STARTS_A_SENTENCE.has(FIRST_WORD.exec(next)?.[1]?.toLowerCase() ?? "");

/** "Mr. Smith", "Fig. 2", "Smith v. Jones": what follows always goes on. */
const NEVER_ENDS = /(?:^|\s)(?:mr|mrs|dr|prof|vs|fig)\.$/iu;
const AGAINST = /(?:^|\s)v\.$/u;
/** "Acme Inc.", "etc.": these end a sentence as often as not. */
const MAY_END = /(?:^|\s)(?:ms|st|sr|jr|etc|no|inc|ltd|co|corp)\.$/iu;
/** Before a number or a bracket: "Art. 5", "Sec. 4(b)", "Jones et al. (2023)", "Sept. 2". */
const NUMBERED =
  /(?:^|[\s([（])(?:et al|approx|ca|cf|secs?|paras?|cl|vols?|chs?|pts?|eqs?|figs|nos|supp|Arts?|App|Regs?|Revs?|Stat|Refs?|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec|Secs?|Paras?|Cl|Vols?|Chs?|Pts?|Eqs?|Figs|Nos|Supp|Approx|Ca)\.$/u;
const NUMBER = /^\p{N}/u;
/** "(2010)", "[2019]", "(b)", "(“WSGR”)": a bracket a new sentence doesn't stand in. */
const BRACKET_GOES_ON = /^[([（](?:\p{N}|\p{Ll}|["“])/u;

/** "e.g.", "i.e." */
const FOR_EXAMPLE = /(?:^|[\s([（])(?:e\.g|i\.e)\.$/iu;
/** "U.S.", "J.K.", "B.V.", "non-U.S.", "Euro/U.S." */
const DOTTED = /(?:^|[\s([（“"‘/–—-])(?:\p{Lu}\.){2,}$/u;

const INITIAL = /(?:^|[\s([（“"‘-]|\p{Script=Han})\p{Lu}\.$/u;
const ANOTHER_INITIAL = /^\p{Lu}\./u;
const CAPITAL = /^\p{Lu}/u;
/** "J.", "S.," before an initial: more of the same name, or of a list of names. */
const INITIAL_BEFORE = /^(?:\p{Lu}\.-?)+,?$/u;
/** In Latin letters alone: the words that start a sentence are only known in them. */
const NAME_BEFORE = /^[“"‘(]?(?=\p{Script=Latin})\p{Lu}[\p{L}'’-]+,?$/u;
const TITLE_BEFORE = /^(?:Mr|Mrs|Ms|Dr|Prof)\.$/u;
const NAME_LINK = /^(?:and|&|by|with|from)$/u;
const ONE_LETTER = /^\p{Lu},?$/u;
/** "Schedule A.", "Appendix B.": a letter that names a part of a document, or one of a kind. */
const LETTERED =
  /^(?:appendix|annex|article|attachment|box|case|category|chapter|class|exhibit|figure|form|grade|group|hepatitis|item|level|note|option|panel|part|phase|plan|schedule|section|series|site|table|tier|type|unit|vitamin)$/iu;
/** "业主 A. Smith": Chinese ends no sentence with ".", so a name goes on, but for a lettered part: "方案 A. Costs". */
const AFTER_CHINESE = /(\p{Script=Han})\s?\p{Lu}\.$/u;
const LETTERED_IN_CHINESE = /[案录项表图类级组型栏章节分件划款区座楼股层等]/u;
const NAME_FIRST = /^\p{Lu}\p{Ll}/u;
/** Two names in a row, the first with its initial: "A. Smith and B. Jones", "A. Smith, B. Jones". */
const TWO_NAMES =
  /^\p{Lu}\.\s+\p{Lu}[\p{L}'’-]+(?:,|\s+(?:and|&)|,\s+(?:and|&))\s+(?:\p{Lu}\.\s*)+\p{Lu}\p{Ll}/u;

/** How far on from a stop a name is read. */
export const NAME_REACH = 80;

/** Whether a letter with a stop ("A.") at `at` starts a name, not a list's line: "J. K. Rowling". */
export const startsAName = (text: string, at: number): boolean =>
  /^\p{Lu}\.\s*\p{Lu}\.\s*\p{Lu}/u.test(text.slice(at, at + 12)) ||
  TWO_NAMES.test(text.slice(at, at + NAME_REACH));

function initialGoesOn(before: string, next: string): boolean {
  if (!INITIAL.test(before) || !CAPITAL.test(next) || startsASentence(next)) return false;
  const chinese = AFTER_CHINESE.exec(before)?.[1];
  if (chinese !== undefined && NAME_FIRST.test(next)) return !LETTERED_IN_CHINESE.test(chinese);
  const words = before.split(/\s+/u);
  const last = words.at(-2)?.replace(/^.*\p{Script=Han}(?=.)/u, "");
  if (last === undefined) return startsAName(`${before} ${next}`, 0);
  if (INITIAL_BEFORE.test(last) || TITLE_BEFORE.test(last)) return true;
  // "573 U. S., at 324"
  if (NUMBER.test(last)) return ANOTHER_INITIAL.test(next);
  if (NAME_LINK.test(last)) return !/;$/u.test(words.at(-3) ?? "") && !oneLetter(words.at(-3));
  if (LETTERED.test(last) || oneLetter(last)) return false;
  return NAME_BEFORE.test(last) || startsAName(`${before.slice(-2)} ${next}`, 0);
}

const oneLetter = (word: string | undefined): boolean =>
  word !== undefined && ONE_LETTER.test(word);

/** How far back from a stop its abbreviation, and the name it is in, are read. */
const REACH = 60;

/** Whether the abbreviation or initial `sentence` ends with goes on in `next`. */
function abbreviationGoesOn(sentence: string, next: string, nextLine: boolean): boolean {
  if (!sentence.endsWith(".")) return false;
  const before = sentence.slice(-REACH);
  if (NEVER_ENDS.test(before) || AGAINST.test(before)) return true;
  if (nextLine) return false;
  if (FOR_EXAMPLE.test(before)) return true;
  if (MAY_END.test(before)) return !startsASentence(next);
  if (NUMBERED.test(before)) return NUMBER.test(next) || BRACKET_GOES_ON.test(next);
  if (DOTTED.test(before))
    return CAPITAL.test(next) ? !startsASentence(next) : BRACKET_GOES_ON.test(next);
  return initialGoesOn(before, next);
}

/** Every abbreviation checks before #5013 read as going on, and the ones a decision's citation still follows. */
const ABBREVIATION = /(?:^|\s)(?:mr|mrs|ms|dr|prof|st|sr|jr|vs|etc|fig|no|inc|ltd|co|corp)\.$/iu;

/**
 * A page reference the segmenter ends a sentence at: "at p. 4" is one
 * sentence, but "the plan was p." followed by "4" would not be.
 */
const PAGE_REFERENCE = /(?:^|\s)(?:p|pp)\.$/iu;

/** A company's abbreviation ends a sentence when a court decision's citation follows it: "…bought from Acme Co. Smith v. Jones, …". */
const COMPANY_ABBREVIATION = /(?:^|\s)(?:inc|ltd|co|corp)\.$/iu;

/**
 * Whether the sentence the segmenter ends at `before` goes on in `next`, the words after it. In
 * doubt it doesn't: two sentences read as one hide one of them. `nextLine` is a line break between
 * them, `startsDecision` a court decision's citation where `next` starts, and `earlier` reads the
 * stop as checks before #5013 did.
 */
export function stopGoesOn(
  before: string,
  next: string,
  at: { nextLine: boolean; startsDecision: boolean; earlier: boolean },
): boolean {
  if (at.startsDecision && COMPANY_ABBREVIATION.test(before)) return false;
  if (PAGE_REFERENCE.test(before) && /^\d/u.test(next)) return true;
  if (at.earlier || at.startsDecision) return ABBREVIATION.test(before);
  return abbreviationGoesOn(before, next, at.nextLine);
}

/** An opening mark the segmenter leaves at the end of the sentence before: "…增长。“ | 十五五”时期". */
const OPENING_MARK_AT_END = /[“‘「『《〈（(〔【[]+$/u;

const WORD_FIRST = /^[\p{L}\p{N}]/u;

const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });

/** The segmenter's sentences, an opening mark it leaves at one's end moved to the next, which it opens. */
export function segmentsOf(text: string, earlier: boolean): { from: number; to: number }[] {
  const segments = Array.from(segmenter.segment(text), ({ segment, index }) => ({
    from: index,
    to: index + segment.length,
  }));
  if (earlier) return segments;
  segments.forEach((each, index) => {
    const next = segments[index + 1];
    if (!next || !WORD_FIRST.test(text.slice(next.from, next.from + 2))) return;
    const marks = OPENING_MARK_AT_END.exec(text.slice(each.from, each.to));
    if (marks && marks.index > 0) next.from = each.to = each.from + marks.index;
  });
  return segments;
}

/** A few words in one pair of brackets, with no stop at their end: a source's name, as "(City News)". */
export const ONLY_IN_BRACKETS =
  /^(?:\([^()\n]{0,79}[^()\n.!?。！？]\)\.?|（[^（）\n]{0,79}[^（）\n.!?。！？]）。?)$/u;

/** A source's number right after a full stop: "…的稳定性。[77] 最大的模型". */
export const SOURCE_NUMBER =
  /(?<=[.!?。！？]["'”’)）」』]?)(?:\[\p{Nd}{1,3}(?:[-–,，、]\s?\p{Nd}{1,3})*\])+/gu;

/** A workbook's error value, whose mark ends no sentence: a row reads on past "#DIV/0!" (#5198). */
const ERROR_VALUE = /#(?:DIV\/0|VALUE|REF|NUM|NULL|SPILL|CALC)!|#NAME\?/g;

/** `text`, as long as it was, with its error values as plain words. */
export const errorValuesAsWords = (text: string): string =>
  text.replace(ERROR_VALUE, (value) => `${value.slice(0, -1)}_`);
