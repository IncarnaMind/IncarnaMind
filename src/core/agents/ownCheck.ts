/**
 * What an outside agent is told when it checks a Note it wrote with its own model (#3342): the
 * rules IncarnaMind's own check judges by, and how to gather evidence and hand its results back.
 */
import type { JudgedVerdict } from "../answers/checks/judgedOutside";
import { judgingRules } from "../answers/checks/prompt";
import type { BesideHolds } from "../answers/checks/sentenceFraming";
import { READ_CLAUSES } from "../answers/checks/textEndsTold";
import { CONVERSATION_LIBRARY_DIR, conversationIndexRel } from "./conversationFilesFormat";

/** The result an agent gives a sentence, in the words its rules use. */
export const OWN_VERDICTS = {
  supported: "supported",
  overstated: "overstated",
  "partly supported": "partly-supported",
  "not found": "not-found",
  contradicted: "contradicted",
  "own view": "own-view",
  "library unsettled": "library-unsettled",
  "nothing to check": "nothing-to-check",
} as const satisfies Record<string, JudgedVerdict>;

export type OwnVerdict = keyof typeof OWN_VERDICTS;

export const OWN_VERDICT_WORDS = Object.keys(OWN_VERDICTS) as [OwnVerdict, ...OwnVerdict[]];

/**
 * Own-AI-only refinements layered onto the shared rules (#3506) so the frozen in-app check's
 * prompt stays byte-for-byte unchanged while the own-AI check carries these rules.
 */
const OWN_RULE_UPDATES: readonly [string, string][] = [
  [
    '- An amount is its number together with its unit, currency and scale. A table\'s caption, heading row or unit line gives them to its cells ("in thousands", "(£m)", "单位：万元"). The same amount written another way is the same amount: 1.2 million and 1,200,000; 5% and five per cent; 3.5亿 and 350 million. A sentence that writes a cell\'s digits without the scale its table gives them, or with another unit or currency, states another amount.',
    '- An amount is its number together with its unit, currency and scale. A table\'s caption, heading row or unit line gives them to its own cells alone, never to another table that has its own ("in thousands", "(£m)", "单位：万元"); a unit or scale stated once for the whole workbook (such as on a cover or notes sheet saying all amounts are in a unit unless stated) applies to any sheet that has no unit line of its own; a money scale such as "($000)" is for a table\'s money, never for its counts (a headcount, a number of units). The same amount written another way is the same amount: 1.2 million and 1,200,000; 5% and five per cent; 3.5亿 and 350 million; and a numeric cell in a table or workbook that displays an approximate Document figure as a plain number (such as 5.0% for "about 5%") states that figure rather than claiming exactness, unless the file\'s own words claim it is exact — a materially different number is still contradicted, and prose claiming exactness is overstated. A sentence that writes a cell\'s digits without the scale its table gives them, or with another unit or currency, states another amount; a sentence that adds a currency or scale the Document never states for that figure or its table states more than the Document does (not supported).',
  ],
  [
    "supports it and needs no second source.",
    "supports it and needs no second source, unless another given Passage says otherwise.",
  ],
  [
    "the Passages state what the sentence says, all of it.",
    "the Passages state everything the sentence asserts as fact, including the conditions on those facts.",
  ],
  [
    "- contradicted: a Passage gives another value for the very thing the sentence states: the same subject and the same detail (its figure, date, party, place, direction or outcome, the parties the other way round, or may for must), so the Document and the sentence can't both be true.",
    "- contradicted: a Passage gives another value for the very thing the sentence states: the same subject and the same detail (its figure, date, party, place, direction or outcome, the parties the other way round, or may for must), so the Document and the sentence can't both be true. Also contradicted (never supported) when one Document states the sentence and another states otherwise for the same subject — read the Passages already given for the sentence for one that says otherwise before deciding (with no added search), cite the agreeing quote in `cites` and the disagreeing quote in `otherwise`, explain in one sentence what each Document says, and give no `change` when nothing tells which is right — unless a dated newer Document updates the older one, in which case the newer one decides and the older Document's quote goes in `replaced`, not in `cites` (say in `explanation` that it was replaced; where dates do not tell which is newer, it is contradicted). The year or month a Document reports on isn't its date: a 2026 report's other figure for 2025 replaces the 2025 report's only where it says it restates or corrects it.",
  ],
  [
    "- partly supported: the sentence states more than one thing, the Passages state at least one of them in full, and they say nothing of another: a detail, a name, a date or a reason they don't give.",
    "- partly supported: the sentence states more than one factual claim, the Passages state at least one of them in full, and they say nothing of another factual claim (a detail, a name, a date, an outside fact or a reason they don't give) — not because the rest of the sentence is the writer's own advice, opinion, assumption or scope note.",
  ],
  [
    "A vaguer or partial match isn't support. Where the Document and the sentence could both be true, the verdict is never contradicted: it is overstated, partly supported or not found.",
    'A vaguer or partial match isn\'t support. Where the Document and the sentence could both be true — including when the sentence adds a label or qualifier the Passage never states or denies (such as "old", "new", "only" or "prior") alongside a different description, or the Passage is about a different period, item or party from the sentence\'s subject — the verdict is never contradicted: it is overstated, partly supported or not found. Where the Passage states the party, date, period or figure for the sentence\'s own subject and the sentence states a different one, the verdict is still contradicted (with its `change`).',
  ],
];

// CLAIM_SCOPE decides what the writer asserts before the verdicts are read (#3506), so these
// shared lines are taken out rather than given a second, differing definition.
const REPLACED_RULES = ["- What is the writer's own", "- own view:"];

function ownJudgingRules(): string {
  const lines = judgingRules().split("\n");
  for (const start of REPLACED_RULES) {
    if (!lines.some((line) => line.startsWith(start))) {
      throw new Error(`Expected base rule line in judgingRules(): ${start}`);
    }
  }
  let text = lines
    .filter((line) => !REPLACED_RULES.some((start) => line.startsWith(start)))
    .join("\n");
  for (const [from, to] of OWN_RULE_UPDATES) {
    if (!text.includes(from)) {
      throw new Error(`Expected base rule fragment in judgingRules(): ${from.slice(0, 60)}`);
    }
    text = text.replace(from, to);
  }
  return text;
}

const CLAIM_SCOPE = [
  "First decide what this item is saying in context. Its heading, row label, lead-in and the sentences around it can tell you whose words, plan or figures these are and what the item refers to; they never supply a condition the item leaves out. A share in a breakdown (a list or table of parts) is a share of that breakdown's own total unless the item names another total. Judge each fact the writer states, with its conditions, also when their advice, interpretation or caveat sits beside it: the writer's own words beside a supported fact do not make it partly supported, and a wrong fact or a dropped condition still needs a mark. A fact that advice, a question or an evaluation only takes for granted is marked only when a Document contradicts it.",
  "- nothing to check: a bare title, heading, label, greeting, question, or a remark only about the file itself. This includes a source or reference list entry or row that only names material the writer used (its title, period, date, page or link) and what it was used for, which Documents the writer used or set aside and why, how the file was made, who it is for (but the customer, client or other party a quotation, invoice, order, claim or letter names is a fact to check), what the writer chose to include, leave out or leave unreconciled, a caveat that two of the Documents' figures differ in scope or basis without saying how, a remark on the date the note is being written such as the date the writer's own text bears, how long the writer's own quotation or offer stays valid when no Document sets it, and what is missing from the Documents when search confirms no Document states it. Any figure, benchmark or fact a source entry or row itself states is judged like any sentence. What an outside party or an underlying source says, did, measured or adjusted for, its period or year end, or the unit its data uses is a factual assertion, also in a caveat. A sentence that states what currency, unit or scale the Documents use for their figures is a factual claim about the Documents, never nothing to check.",
  "- own view: the writer's advice, plan, opinion, interpretation or forecast that the facts leave open, and what the writer explicitly labels as their own assumption, estimate or placeholder — the writer choosing or estimating a quantity themselves, whatever it is about, when no Document contradicts it. Under a heading or lead-in that names its lines assumptions, only the writer's own plan, choice or estimate is own view; a fact about the world stated there, such as what a standard or rule requires, a date, a period or a figure, is still checked against the Documents. A number or a date in the writer's own advice is part of that advice. A chosen input for a scenario and an observed figure are different things. Reporting what an outside party, source or standard is, did, said, set, requires or published is a factual statement to check, even under a label such as \"assumption\" or under an Assumptions or Sources heading.",
  "If a Document does state what the sentence says is missing, or contradicts an assumption, mark it contradicted.",
  "A conclusion that follows for certain from the facts is checkable, even when hedged: supported when it follows from them, contradicted when they make it false. Check any factual reason or comparison the writer asserts for a conclusion: where the stated facts run the other way, it is contradicted, a forecast too. A ranking that names several items (the largest, the fastest, the leading ones) must hold for every item it names on one measure: where the Documents' figures for those items make it true on no single measure, it is contradicted. Reporting what a Document recommends, requires or forecasts is also a factual assertion.",
];

const filesOnlyFirst = (dir: string) =>
  `For each sentence: read the relevant Document files in \`${dir}/\` (listed in \`${conversationIndexRel(dir)}\`). Check all unsettled sentences on a page in \`${dir}/\` and pull their quotes together in one pass before \`report_check\`. Give each deciding quote in \`cites\` as \`{ "file": "${dir}/...", "quote": "short exact span" }\` — keep each \`quote\` to the short exact span holding the deciding words or figure (no surrounding sentences), and give only the deciding quotes needed after checking every file the claim speaks of; IncarnaMind confirms the exact words in that Document. A supported or contradicted result needs one, unless it rests on a run; for overstated, partly supported and own view, cite what the Documents do state.`;

const givenFirstWithFiles = (dir: string) =>
  `For each sentence: read first the Passages its \`passages\` names by \`ref\` from this task's \`passages\`: those its Citations quote, then the closest Passages IncarnaMind found for its words. Its \`cited\` holds the [cite:…] of each quote it cites: when that quote decides it, give that [cite:…] in \`cites\` as it is after reading the sentence's other given Passages for one that says otherwise. Each other sentence of a given Passage comes after its own [:…]: give the one just before the words that decide the sentence, as it is. Only when the given Passages don't settle the sentence (e.g. across more files than they cover), or when the deciding Passage ends in … or holds a bracketed amount (...) in prose, open the Document's file in \`${dir}/\` (\`${conversationIndexRel(dir)}\`) and pass \`{ "file": "${dir}/...", "quote": "short exact span" }\` in \`cites\`/\`otherwise\`/\`replaced\`: quote only the short exact span holding the deciding words or figure, citing only the deciding quotes after checking every file it speaks of. Check all unsettled sentences on a page in \`${dir}/\` and pull their quotes in one pass before \`report_check\`. A supported or contradicted result needs a Citation, unless it rests on a run; for overstated, partly supported and own view, cite what the Documents do state.`;

const searchFirst = (folderId: string | null) =>
  `For each sentence: search the Documents with \`search\` (\`cited: true\`${folderId === null ? "" : `, folderIds ["${folderId}"]`}), in the Documents' language, again with other words if the Passages don't decide it (three searches at most); whenever a Passage is cut short (ending in …) or holds an amount in brackets or parentheses (...) in prose, call \`read_passages\` (\`cited: true\`) to read the rest of that Document before deciding. Give the [:…] just before the deciding words, as it is, with no call to \`cite\`. A supported or contradicted result needs one, unless it rests on a run; for overstated, partly supported and own view, cite what the Passages do state.`;

/**
 * A check IncarnaMind started gives each sentence its Passages, found by code before the model is
 * asked, and hands out the next sentences with each report (#3946).
 */
const givenFirst = (folderId: string | null) =>
  `For each sentence: read first the Passages its \`passages\` names by \`ref\` from this task's \`passages\`: those its Citations quote, then the best a search for its words found. Its \`cited\` holds the [cite:…] of each quote it cites: when that quote decides it, give that [cite:…] in \`cites\` as it is after reading the sentence's other given Passages for one that says otherwise (with no added search). Each other sentence of a given Passage comes after its own [:…]: give the one just before the words that decide the sentence, as it is, with no call to \`cite\`. Only when they don't decide it, search the Documents with \`search\` (\`cited: true\`${folderId === null ? "" : `, folderIds ["${folderId}"]`}), in the Documents' language (two searches at most), and give the [:…] just before the deciding words, as it is, with no call to \`cite\`; whenever the words that decide it are cut short (a Passage ending in …) or hold an amount in brackets or parentheses (...) in prose, call \`read_passages\` (\`cited: true\`) to read the rest of that Document before deciding. A supported or contradicted result needs a Citation, unless it rests on a run; for overstated, partly supported and own view, cite what the Passages do state.`;

// Asked again beside the task, in the sentence that lists what a report holds: a model that builds
// its report from this sentence alone left `rows` out though the line above `sheets` asked (#3986).
export const ROWS_ASKED =
  ', `rows` (for each row the line above `sheets` lists, "all" or the figures it applies to)';
const reportEach = (rows: boolean) =>
  `Then call \`report_check\` with the task given here${rows ? ROWS_ASKED : ""} and a result for every one of its sentences: `;
const nextSentences = (given: boolean, files = false) =>
  ` Its result gives the note's next sentences, with their own task${given ? (files ? " (and Passages when sent)" : " and Passages") : ""}, while any are left: judge them the same way and report them with their task, until it gives none.`;

/**
 * What the page of a sentence too long to come beside the rules carries in place of them, just
 * after they came alone (#3948), so that a model without them knows it and asks for them again; in
 * a check of every sentence again, that call says so, or it would start a check of the rest.
 */
export const rulesGivenLine = (again = false): string =>
  `Judge these sentences by the rules this check gave you. If those rules are no longer in front of you, call \`check_mind_yourself\` with this \`task\`${again ? " and `again: true`" : ""}: it returns them with as many of these sentences as fit beside them, or alone when the first is too long to come with them, or starts the check over if IncarnaMind no longer holds it.`;

export const RULES_GIVEN = rulesGivenLine();

/** What a check's rules are written for, so a page can tell whether the rules given cover it. */
export interface JudgingRules extends BesideHolds {
  /** A check whose sentences come with their Passages. */
  given: boolean;
  folderId: string | null;
  framed: boolean;
  sheets: boolean;
  slides?: boolean;
  notRead: boolean;
  /** The page's `sheets` list rows without figures, which a report says what they apply to. */
  rows: boolean;
  /** The page's `frames` hold a Note's opening lines, which a report says a sentence rests on (#4873). */
  opening?: boolean;
  /** Conversation runs with Documents mirrored in `library/` and no `search` / `read_passages` / `cite` Tools (#4392). */
  conversationFiles?: boolean;
  /** Mirrored Library subfolder name when different from `library` (#4392). */
  libraryDir?: string;
  /** The languages its Documents are in, when they are in more than one (#5036). */
  languages?: string;
}

/** Whether both are for the same Documents, reached the same way. */
export const sameSources = (a: JudgingRules, b: JudgingRules): boolean =>
  a.folderId === b.folderId &&
  Boolean(a.conversationFiles) === Boolean(b.conversationFiles) &&
  a.libraryDir === b.libraryDir &&
  a.languages === b.languages;

/** Whether rules given for `last` say all that a page of `need` needs. */
export const holdsAsMuch = (last: JudgingRules, need: JudgingRules): boolean =>
  (["framed", "opening", ...BESIDE, "sheets", "slides", "notRead", "rows"] as const).every(
    (each) => !need[each] || last[each],
  );

export type CheckHolds = BesideHolds &
  Pick<JudgingRules, "framed" | "opening" | "sheets" | "slides" | "rows">;

export const besideOf = (holds: BesideHolds): BesideHolds =>
  Object.fromEntries(BESIDE.filter((each) => holds[each]).map((each) => [each, true]));

/** What a page's frames and totals hold, for the rules it needs. */
export const frameHolds = (page: BesideHolds & { framed?: boolean; opening?: boolean }) => ({
  framed: page.framed === true,
  ...(page.opening && { opening: true }),
  ...besideOf(page),
});

export const languagesLine = (languages: string, files: boolean) =>
  `The Documents are in ${languages}, and ${files ? "words match only text in their own language" : "a search finds only the language it is in"}: before you mark a sentence \`not found\`, ${files ? "look once more in the files with its words in each of these it wasn't looked for in" : "search once more in each of these it wasn't looked for in, with `query` and several words for the same thing, not with `phrases`, which finds only those exact words"}. Where the quote a supported sentence rests on is in another language than the sentence, give its \`explanation\` too: one short sentence, in the sentence's own language, that says what the quote states, with its figures, and not that the sentence is right.`;

export const SHEETS_LINE =
  "When `sheets` are included, they hold the workbook's sheets (titles, unit lines, cover or notes sheets, section headings and notes) as context for the numbered items to judge: an item with `cell` is one cell of its sheet (with `row` and `column` when present; when a numeric cell carries `grouped`, that is the same figure with thousands commas — copy `change.replace` from `text`) — read its row and sheet in `sheets` to tell its units (the sheet's own unit line, or else the workbook's on a cover or notes sheet; a row isn't wrong for leaving out a unit stated there), whether the cell states a factual claim against the Documents or only labels its row or notes the file itself (`nothing to check`), whether its row sits in a Sources or assumptions section; judge only the numbered items.";

export const SLIDES_LINE =
  "When `slides` is included, each entry holds a slide as the file holds it (boxes with positions, chart titles and axes, and speaker notes) as context for items whose frame names that `slide`; judge only the numbered items.";

const TEXT_ENDS_LINE =
  'When `textEnds` is included, it holds how the text you are checking begins and ends. Read it only for the text\'s own date (the day its "last month", "so far" or "by now" counts from) and for who its "we" is. It is never a source for a sentence, and when it gives no date, don\'t assume one.';

export const OPENING_LINE =
  "When an item's frame has `opening`, those are the lines that open the Note or an outer section. Add `opening: true` to that item's result only if it cannot be read without them, because they supply its unit, scale, currency, period, or what its figures cover; leave it out when they are only an introduction or background.";

const CLAUSES_LINE = `An item's \`clauses\` are what stands, in the text you are checking, at each clause, section, annex or table the item names. ${READ_CLAUSES}`;

const NUMBERS_LINE =
  "`citedNumbers` says which paper each number a sentence cites (`[14]`, `[5–7]`, ¹²) stands for in the text's own list; it is never a source. Judge who found something by that paper: another paper's finding doesn't support it, a Document that reports that paper's finding does.";

const PAPERS_LINE =
  "A sentence that says which paper or author reported something is judged by that one: a later paper's other figure doesn't contradict it, a correction of that paper (an erratum) does. The year of a citation is only how the paper is named: that no Document gives it is nothing against the sentence.";

const JOINED_LINE =
  "Words in quotation marks joined by `…` must still say what the source says there: read what stands between them. Where the join gives the second part another subject or meaning, the sentence is overstated, though each part is in the source.";

const FIRST_ROW_LINE =
  "A frame's `firstRow` is the first row (or up to three leading rows, one per line) of the item's table in a file that doesn't say whether it names the columns; tell by the rows below it. Where a row names them (`Item | Amount`, `Name | Role | 2024`), it gives the other rows their columns' names, units and periods, and the item that is that row itself is `nothing to check`. Where it states a fact as the rows below do (`Client | Fernway Ltd` above `Fee | £4,000`), judge the item that is that row like any other, also when it holds no figure; it then says nothing of the rows below it.";

const LISTS_LINE =
  "A cell with `takesOnly` can hold only one of those values, so its `change` makes it one of them.";

const SUMS_LINE =
  "An item with `sums` states a table's total, so it is never `nothing to check`. Each entry gives that `total`, the `rows` above it that IncarnaMind added and what they add to (`addsTo`), which is not what the total says; `column` is the column's heading. First judge the item against the Documents as any other. Then, apart from its verdict, put an entry's `id` in the item's `doesntAddUp` only when you are sure the total is meant to be the plain sum of exactly those rows, so the file's own arithmetic is wrong. Leave it out when the total is or may be an average, a rate, a price, a balance, a latest or highest value, or a count that leaves out repeats (such as unique customers); when a row is or may be part of another row (a country under its region, an \"of which\" or memo line), a heading's year, a subtotal, a figure to take away, in another currency or unit, or not a part of the total; when the total may cover rows this table does not show; when rounding could explain the difference; or when you have any doubt. A total wrongly said not to add up is worse than one nothing is said about.";

const WORKINGS_LINE =
  "Each of an item's `workings` is a `figure` it states and what others in its file come to (`working`, `comesTo`). Where it `agrees` and you are sure the figure is meant to be exactly that, such as a price times its quantity or a tax on the total before it, put its `id` in the item's `worksOut`: it then needs no source, so judge what is left of the item, such as its quantity, price or rate and which total the rate is taken on; where nothing is left, it is `nothing to check`. Where it doesn't agree, put its `id` in `doesntAddUp`, apart from the verdict, only when you are sure it is meant to be exactly that, not when a discount, a minimum or rounding could explain it. A figure a Document states otherwise is still contradicted.";

const LINKS_LINE =
  "An item's `links` say which Document each link in it leads to: `on` is the words that carry the link, `footnote`, or the number or address it is written as; they are never a source. First see what a link is on. On the name of an organisation, a person or a place that the statement is about (`[Kestrel Bay] opened 40 berths`, `[凯斯特湾]新增40个泊位`) it is no source: judge the item as if it had no link, by all the Documents, so another Document that states it supports it and one that gives another value contradicts it. On any other words, also those for the thing it is about (`the [berth fee] is €12`, `[泊位费]为12欧元`), on a footnote or a number, the Document it leads to is the source of the statement: judge the statement by that one. Where it says nothing of it, another Document that states it doesn't support it: it is `not found`, and the `explanation` names both, the one it links to and the one that states it. A Document that reports what the linked one says does support it. A part of an item with no link of its own is judged as any other. Where several links stand on parts of one item, judge each part by its own.";

const BESIDE_LINES = {
  sums: SUMS_LINE,
  workings: WORKINGS_LINE,
  clauses: CLAUSES_LINE,
  numbers: NUMBERS_LINE,
  papers: PAPERS_LINE,
  joined: JOINED_LINE,
  firstRow: FIRST_ROW_LINE,
  lists: LISTS_LINE,
  links: LINKS_LINE,
} as const satisfies Record<keyof BesideHolds, string>;
const BESIDE = Object.keys(BESIDE_LINES) as (keyof BesideHolds)[];

/** The lines only a page that holds what they speak of needs. */
export const besideLines = (holds: BesideHolds): string[] =>
  BESIDE.filter((each) => holds[each]).map((each) => BESIDE_LINES[each]);

// A run's report can name sheets outside the run in any check, so that half is always given.
export const wholeLine = (notRead: boolean) =>
  `When ${notRead ? "`notRead` is included or " : ""}a run's report names sheets outside the run, a sentence speaking for a whole (a count of parts, a total, a largest or smallest, or that none exists) is supported only by evidence covering that whole: work it out over every part the claim speaks of with \`run_analysis\`, and never mark it supported while parts it speaks of stay ${notRead ? "unread or " : ""}outside the run.`;

const RUN_LINE =
  "Sentences on one sheet may share a run, and so may all those on the same sheet of several months (each month's \"Regions\"). Any other sentence gets its own run, over only the sheets it needs, the one its figure comes from first, all sent together: otherwise a run that read more than one sheet backs one sentence. The run gives the figure that decides the sentence (the right one, where the sentence is wrong), with nothing multiplied afterwards, and `cites` hold the quote of each number its code writes (a rate, a price, a headcount). A `working` input's `cite` may be the id of the run that gave it.";

// Measured with these words (#3342, #3363, #3393, #2525, #2578, #3506), sent as they are here.
export const howToJudge = (
  folderId: string | null,
  given = false,
  framed = false,
  holds: BesideHolds & {
    sheets?: boolean;
    slides?: boolean;
    notRead?: boolean;
    rows?: boolean;
    opening?: boolean;
    conversationFiles?: boolean;
    libraryDir?: string;
    languages?: string;
  } = {},
): string => {
  const files = holds.conversationFiles === true;
  const dir = holds.libraryDir || CONVERSATION_LIBRARY_DIR;
  const claimScope = files
    ? CLAIM_SCOPE.map((line) =>
        line.replace(
          "when search confirms no Document states it",
          "when checking the files confirms no Document states it",
        ),
      )
    : CLAIM_SCOPE;
  const judging = files
    ? ownJudgingRules()
        .replace("(with no added search)", "(before looking further)")
        .replace(
          "check its location heading and search or read that Document for context on that item first.",
          `check its location heading and read that Document's file in \`${dir}/\` for context on that item first.`,
        )
    : ownJudgingRules();
  const gatherLine = files
    ? given
      ? givenFirstWithFiles(dir)
      : filesOnlyFirst(dir)
    : given
      ? givenFirst(folderId)
      : searchFirst(folderId);
  const runLine = files
    ? `A figure no Passage states rests on how it was worked out, not on a quote that doesn't state it. \`run_analysis\` is only for a sheet/CSV's rows or Library list counts — never for text files in \`${dir}/\` (check those directly): give its id as \`run\`. ${RUN_LINE} For a sentence about the User's Library or files as a collection, count the lists with \`run_analysis\` first; never judge what the files cover from words in their names or Folders, and when checking a name, count both exact matches and close or partial matches as numbers without printing names. One worked out from at most 12 source numbers (a sum, difference, share or product) you work out yourself and give as \`working\`: each input's number as a plain value with the [:…], [cite:…], or \`{ file, quote }\` whose quote holds it, the expression over their names, and the figure it gives, with its unit: for a sentence it contradicts, that right figure, not the sentence's. IncarnaMind confirms each number in its quote and that the expression gives the figure: a number the expression writes itself, other than 0, 1, 2 or 100, is in no quote, so give it as an input with its Citation, and a scale or a unit in the input's own value (the quote's digits moved by a power of ten). For aggregates over many entries or text files in \`${dir}/\`, verify the exact figure over all of them and put deciding or boundary quotes in \`cites\` instead of \`working\`.`
    : "A figure no Passage states rests on how it was worked out, not on a quote that doesn't state it. A total or a count over a sheet's rows, or a count of the Documents, Folders or Notes you may read, is worked out with `run_analysis`: give its id as `run`. " +
      RUN_LINE +
      " For a sentence about the User's Library or files as a collection, count the lists with `run_analysis` before searching; never judge what the files cover from words in their names or Folders, and when checking a name, count both exact matches and close or partial matches as numbers without printing names. One worked out from numbers Passages give (a sum, a difference, a share, a product) you work out yourself and give as `working`: each input's number as a plain value with the [:…] or [cite:…] whose quote holds it, the expression over their names, and the figure it gives, with its unit: for a sentence it contradicts, that right figure, not the sentence's. IncarnaMind confirms each number in its quote and that the expression gives the figure: a number the expression writes itself, other than 0, 1, 2 or 100, is in no quote, so give it as an input with its Citation, and a scale or a unit in the input's own value (the quote's digits moved by a power of ten).";
  const citeArg = files ? "[:…], [cite:…], or `{ file, quote }`" : "[:…] or [cite:…]";
  return [
    "Judge every sentence below by these rules, one sentence at a time, each on its own.",
    holds.sheets ? SHEETS_LINE : TEXT_ENDS_LINE,
    ...(holds.slides ? [SLIDES_LINE] : []),
    ...(framed
      ? [
          "When `frames` is included, an item's `frame` points to its entry in `frames` (the Note's enclosing headings, opening or lead-in lines, `sectionOpening` of a long section, table caption, header row, full row, `tableNote` under the table, `notes` from footnotes or marker notes, or `slide` in `slides`; the first item may also carry `before`, the sentence before it, and table cells may carry `row` and `column` — context from the Note, never a source): judge `text` in that context.",
        ]
      : []),
    ...(framed && holds.opening ? [OPENING_LINE] : []),
    ...besideLines(holds),
    "",
    ...claimScope,
    "",
    judging,
    "- library unsettled: the sentence is about the User's Library or files as a collection — even without the word \"Library\" and even if a Passage touches one topic — nothing in the Library's lists or Passages contradicts it, and the lists (names, kinds, Folders and saved notes only) do not hold enough to settle the whole sentence (such as an unstored file property, what the files cover or are about, or a name with only a close or partial match).",
    wholeLine(holds.notRead === true),
    "",
    gatherLine,
    ...(holds.languages ? [languagesLine(holds.languages, files)] : []),
    runLine,
    ...(files
      ? []
      : [
          "A sentence you wrote from a file IncarnaMind doesn't hold, citing it by its path, is judged against that file as it is now: read it again, and `cite` the quote that decides it with the file's `path`.",
        ]),
    reportEach(holds.rows === true) +
      `\`n\`, \`verdict\`, \`cites\` (its ${citeArg} Citations), the \`run\` or \`working\` it rests on, \`explanation\` (one plain sentence in the note's language — on supported only for a quote in another language or to say a newer dated Document replaced an older one), \`replaced\` (on supported only, each ${citeArg} Citation from an older dated Document that a newer one replaced; put it here, not in \`cites\`)${holds.opening ? ", `opening: true` (as asked above, when it applies)" : ""}${holds.sums || holds.workings ? ", `doesntAddUp` (as asked above, when it applies)" : ""}${holds.workings ? ", `worksOut` (as asked above, when it applies)" : ""}, and, for a sentence that needs a look, \`otherwise\` (each of its Citations whose quote says otherwise, a contradicting one too) and \`change\` (the sentence's own words to \`replace\`, and the words to put \`with\` them, so it states what its quotes say of its own subject — always give \`change\` when contradicted and the quote states the right figure, date, name or party for that same subject, copying the full wording from the quote however long; give none where the quotes are about another period, item or subject, do not state it, or disagree with nothing telling which Document is right).` +
      nextSentences(given, files),
  ].join("\n");
};

export const rulesText = (rules: JudgingRules): string =>
  howToJudge(rules.folderId, rules.given, rules.framed, {
    sheets: rules.sheets,
    ...(rules.slides && { slides: true }),
    notRead: rules.notRead,
    rows: rules.rows,
    ...(rules.opening && { opening: true }),
    ...besideOf(rules),
    ...(rules.conversationFiles && { conversationFiles: true }),
    ...(rules.libraryDir && { libraryDir: rules.libraryDir }),
    ...(rules.languages && { languages: rules.languages }),
  });
