import {
  CLAUSES_LINE,
  FIRST_ROW_LINE,
  type JudgingRules,
  LISTS_LINE,
  languagesLine,
  NUMBERS_LINE,
  OPENING_LINE,
  ROWS_ASKED,
  rulesText,
  SHEETS_LINE,
  SUMS_LINE,
  sameSources,
  WORKINGS_LINE,
  wholeLine,
} from "./ownCheck";

/** What a session's instructions call the rules, and each of its pages after them. */
const NAME = "IncarnaMind's rules for judging sentences";

/**
 * The rules every page of a whole check judges by, as an agent keeps them in a session's own
 * instructions (#4036): with each page they were a third of what a long Note's check sent. What
 * only some pages need stays on those pages.
 */
export function sessionRules(folderId: string | null): { held: JudgingRules; text: string } {
  const held: JudgingRules = {
    given: true,
    folderId,
    framed: true,
    sheets: false,
    notRead: false,
    rows: false,
  };
  return { held, text: `# ${NAME}\n\n${rulesText(held)}` };
}

/** What a page's results hold beside their verdicts, of what its own lines ask. */
function withAsked({ framed, opening, sums, workings }: JudgingRules): string {
  const asked = [
    ...(framed && opening ? ["`opening: true`"] : []),
    ...(sums || workings ? ["`doesntAddUp`"] : []),
    ...(workings ? ["`worksOut`"] : []),
  ].map((each) => `${each} (as asked above, when it applies)`);
  return asked.length > 0 ? `, with ${asked.join(" and ")}` : "";
}

/**
 * What a page carries in place of the rules a session's instructions hold; undefined where they
 * aren't the ones it needs. It names them, so that a model without them knows it and has them whole
 * with one call.
 */
export function sessionPageRules(
  held: JudgingRules | undefined,
  need: JudgingRules,
): string | undefined {
  const { languages, ...sources } = need;
  if (!held || !need.given || !sameSources(held, sources)) return undefined;
  const opening = need.framed && need.opening;
  return [
    `Judge every sentence below by ${NAME}, which your instructions hold under that name, one sentence at a time, each on its own. If you don't have those rules in front of you, call \`check_mind_yourself\` with this \`task\` before you judge: it returns them whole, with as many of these sentences as fit beside them.`,
    ...(need.sheets ? [SHEETS_LINE] : []),
    ...(opening ? [OPENING_LINE] : []),
    ...(need.sums ? [SUMS_LINE] : []),
    ...(need.workings ? [WORKINGS_LINE] : []),
    ...(need.clauses ? [CLAUSES_LINE] : []),
    ...(need.numbers ? [NUMBERS_LINE] : []),
    ...(need.firstRow ? [FIRST_ROW_LINE] : []),
    ...(need.lists ? [LISTS_LINE] : []),
    ...(need.notRead ? [wholeLine(true)] : []),
    ...(languages ? [languagesLine(languages, false)] : []),
    `Then call \`report_check\` with the task given here${need.rows ? ROWS_ASKED : ""} and a result for every one of its sentences, as those rules say${withAsked(need)}.`,
  ].join("\n");
}
