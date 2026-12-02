/**
 * What an outside agent is told when it checks a Note it wrote with its own model (#3342): the
 * rules IncarnaMind's own check judges by, and how to gather evidence and hand its results back.
 */
import type { JudgedVerdict } from "../answers/checks/judgedOutside";
import { judgingRules } from "../answers/checks/prompt";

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
    '- An amount is its number together with its unit, currency and scale. A table\'s caption, heading row or unit line gives them to its own cells alone, never to another table that has its own ("in thousands", "(£m)", "单位：万元"); a unit or scale stated once for the whole workbook (such as on a cover or notes sheet saying all amounts are in a unit unless stated) applies to any sheet that has no unit line of its own. The same amount written another way is the same amount: 1.2 million and 1,200,000; 5% and five per cent; 3.5亿 and 350 million; and a numeric cell in a table or workbook that displays an approximate Document figure as a plain number (such as 5.0% for "about 5%") states that figure rather than claiming exactness, unless the file\'s own words claim it is exact — a materially different number is still contradicted, and prose claiming exactness is overstated. A sentence that writes a cell\'s digits without the scale its table gives them, or with another unit or currency, states another amount (in a workbook, a numbered row takes its sheet\'s unit line — or the workbook\'s cover or notes sheet unit line if that sheet has none — from `sheets`, so do not flag a row for omitting a unit that its sheet\'s or cover sheet\'s unit line states); a sentence that adds a currency or scale the Document never states for that figure or its table states more than the Document does (not supported).',
  ],
  [
    "what they assume or choose to put beside the Documents' facts, the condition they attach to their own conclusion, and words about the Note itself, whatever they name (where its content came from, how it was made, what it uses or leaves out). A Document neither supports nor lacks them: a line naming a source is not supported because the source is among the Documents, nor not found because it is not. Leave them out of the verdict and judge what the sentence states as fact: a fact with the writer's opinion beside it is supported when the Passages state the fact.",
    "what the writer explicitly labels as their own assumption, estimate or placeholder — the writer choosing or estimating a quantity themselves, whatever it is about, when no Document contradicts it — the condition they attach to their own conclusion, and words about the Note or file itself, whatever they name (where its content came from, how it was made, what the Note or file itself uses, includes, excludes or leaves unreconciled, or what is missing from the Documents when search confirms no Document states it — if a Document does state what the sentence says is missing, or contradicts an assumption, mark it contradicted). Why two figures differ, what an underlying figure or source includes, excludes or is adjusted for, or the basis of an outside figure is a factual claim to check against the Documents (contradicted when a Document states another reason or basis, not found or partly supported when the Documents don't state it). A Document neither supports nor lacks the writer's own words: a line naming a source is not supported because the source is among the Documents, nor not found because it is not. Leave the writer's own words out of the verdict and judge what the sentence states as fact: a fact with the writer's opinion, advice, assumption or scope note beside it is supported when the Passages state every factual claim and condition in the sentence — never mark it partly supported solely because the writer's own part is not in the Documents, and always flag it if any stated figure, fact or condition is wrong, dropped or unstated. The line is between two acts: the writer estimating or assuming a quantity themselves (including under an Assumptions heading or for reference only, when no Document contradicts it) is their own view; reporting what an outside party, source or standard is, did, said, set or published — even under a label or hedge such as \"assumption\" or \"as we understand it\" — remains a factual statement to check (not found or partly supported when no Document states it, contradicted when a Document states otherwise).",
  ],
  [
    "- partly supported: the sentence states more than one thing, the Passages state at least one of them in full, and they say nothing of another: a detail, a name, a date or a reason they don't give.",
    "- partly supported: the sentence states more than one factual claim, the Passages state at least one of them in full, and they say nothing of another factual claim (a detail, a name, a date, an outside fact or a reason they don't give) — not because the rest of the sentence is the writer's own advice, opinion, assumption or scope note.",
  ],
  [
    "an evaluation, a forecast or a likely cause or result that the writer infers and the facts leave open, a term the writer defines for the Note",
    "an evaluation, a forecast or a likely cause or result that the writer infers and the facts leave open, a quantity the writer explicitly labels as their own assumption, estimate or placeholder (including under an Assumptions heading) when no Document contradicts it — never a statement reporting what an outside party, source or standard is, did, said, set or published under such a label — a note that a fact or figure is missing from the Documents when search confirms no Document states it, a term the writer defines for the Note",
  ],
  [
    "A vaguer or partial match isn't support. Where the Document and the sentence could both be true, the verdict is never contradicted: it is overstated, partly supported or not found.",
    'A vaguer or partial match isn\'t support. Where the Document and the sentence could both be true — including when the sentence adds a label or qualifier the Passage never states or denies (such as "old", "new", "only" or "prior") alongside a different description, or the Passage is about a different period, item or party from the sentence\'s subject — the verdict is never contradicted: it is overstated, partly supported or not found. Where the Passage states the party, date, period or figure for the sentence\'s own subject and the sentence states a different one, the verdict is still contradicted (with its `change`).',
  ],
];

function ownJudgingRules(): string {
  let text = judgingRules();
  for (const [from, to] of OWN_RULE_UPDATES) {
    if (!text.includes(from)) {
      throw new Error(`Expected base rule fragment in judgingRules(): ${from.slice(0, 60)}`);
    }
    text = text.replace(from, to);
  }
  return text;
}

const searchFirst = (folderId: string | null) =>
  `For each sentence: search the Documents with \`search\`${folderId === null ? "" : `, with folderIds ["${folderId}"]`}, in the Documents' language, again with other words if the Passages don't decide it (three searches at most); whenever a Passage is cut short (ending in …) or holds an amount in brackets or parentheses (...) in prose, call \`read_passages\` to read the rest of that Document before deciding. Get a Citation with \`cite\` for every quote that decides the sentence. A supported or contradicted result needs one, unless it rests on a run; for overstated, partly supported and own view, cite what the Passages do state.`;

/**
 * A check IncarnaMind started gives each sentence its Passages, found by code before the model is
 * asked, and hands out the next sentences with each report (#3946).
 */
const givenFirst = (folderId: string | null) =>
  `For each sentence: read first the Passages its \`passages\` names by \`ref\` from this task's \`passages\`: those its Citations quote, then the best a search for its words found. Its \`cited\` holds the [cite:…] of each quote it cites: when that quote decides it, give that [cite:…] in \`cites\` as it is. Each other sentence of a given Passage comes after its own [cite:…]: give the one just before the words that decide the sentence, as it is, with no call to \`cite\`. Only when they don't decide it, search the Documents with \`search\`${folderId === null ? "" : `, with folderIds ["${folderId}"]`}, in the Documents' language (two searches at most), and \`cite\` the quote that decides it; whenever the words that decide it are cut short (a Passage ending in …) or hold an amount in brackets or parentheses (...) in prose, call \`read_passages\` to read the rest of that Document before deciding. A supported or contradicted result needs a Citation, unless it rests on a run; for overstated, partly supported and own view, cite what the Passages do state.`;

// Asked again beside the task, in the sentence that lists what a report holds: a model that builds
// its report from this sentence alone left `rows` out though the line above `sheets` asked (#3986).
const ROWS_ASKED =
  ', `rows` (for each row the line above `sheets` lists, "all" or the figures it applies to)';
const reportEach = (rows: boolean) =>
  `Then call \`report_check\` with the task given here${rows ? ROWS_ASKED : ""} and a result for every one of its sentences: `;
const nextSentences = (given: boolean) =>
  ` Its result gives the note's next sentences, with their own task${given ? " and Passages" : ""}, while any are left: judge them the same way and report them with their task, until it gives none.`;

/**
 * What the page of a sentence too long to come beside the rules carries in place of them, just
 * after they came alone (#3948), so that a model without them knows it and asks for them again; in
 * a check of every sentence again, that call says so, or it would start a check of the rest.
 */
export const rulesGivenLine = (again = false): string =>
  `Judge these sentences by the rules this check gave you. If those rules are no longer in front of you, call \`check_mind_yourself\` with this \`task\`${again ? " and `again: true`" : ""}: it returns them with as many of these sentences as fit beside them, or alone when the first is too long to come with them, or starts the check over if IncarnaMind no longer holds it.`;

export const RULES_GIVEN = rulesGivenLine();

/** What a check's rules are written for, so a page can tell whether the rules given cover it. */
export interface JudgingRules {
  /** A check IncarnaMind started, whose sentences come with their Passages. */
  given: boolean;
  folderId: string | null;
  framed: boolean;
  sheets: boolean;
  notRead: boolean;
  /** The page's `sheets` list rows without figures, which a report says what they apply to. */
  rows: boolean;
  /** Passages are sent once per session under their `ref`, with `read_passages` fallback (#4057). */
  oncePerSession?: boolean;
}

const SHEETS_LINE =
  "When `sheets` are included, they hold the workbook's sheets (titles, unit lines, cover or notes sheets, section headings and notes) as context for the numbered items to judge: an item with `cell` is one cell of its sheet (with `row` and `column` when present; when a numeric cell carries `grouped`, that is the same figure with thousands commas — copy `change.replace` from `text`) — read its row and sheet in `sheets` to tell its units (applying a sheet's own unit line first, or a whole-workbook unit line on a cover or notes sheet when that sheet has none), whether the cell states a factual claim against the Documents or only labels its row or notes the file itself (`nothing to check`), whether its row sits in a Sources or assumptions section, and whether a plain numeric cell displays an approximate Document outlook (never mark a plain numeric cell overstated solely for displaying \"about 5%\" as 5.0%); judge only the numbered items.";

// A run's report can name sheets outside the run in any check, so that half is always given.
const wholeLine = (notRead: boolean) =>
  `When ${notRead ? "`notRead` is included or " : ""}a run's report names sheets outside the run, a sentence speaking for a whole (a count of parts, a total, a largest or smallest, or that none exists) is supported only by evidence covering that whole: work it out over every part the claim speaks of with \`run_analysis\`, and never mark it supported while parts it speaks of stay ${notRead ? "unread or " : ""}outside the run.`;

const ONCE_PER_SESSION =
  "Each Passage is sent once in this session under its `ref` (such as P1); earlier Passages stay valid across later batches, and `read_passages` with `passageId` set to that `ref` gives one back if earlier context was compacted.";

// Measured with these words (#3342, #3363, #3393, #2525, #2578, #3506), sent as they are here.
export const howToJudge = (
  folderId: string | null,
  given = false,
  framed = false,
  holds: { sheets?: boolean; notRead?: boolean; rows?: boolean; oncePerSession?: boolean } = {},
): string =>
  [
    "Judge every sentence below by these rules, one sentence at a time, each on its own.",
    "",
    ownJudgingRules(),
    "- library unsettled: the sentence is about the User's Library or files as a collection — even without the word \"Library\" and even if a Passage touches one topic — nothing in the Library's lists or Passages contradicts it, and the lists (names, kinds, Folders, Tags and saved notes only) do not hold enough to settle the whole sentence (such as an unstored file property, what the files cover or are about, or a name with only a close or partial match).",
    "- nothing to check: the sentence says nothing about its subject for a Document to state. It is only about the note or file itself (a source or reference list line or table row that only names a source, its link or location, and what it was used for — any figure, benchmark or fact the row itself asserts is judged like any sentence — what the note covers or leaves out, how or for whom it was written, or a remark on the date the note is being written such as today's date), a greeting, a question, or a bare title. A sentence that states what currency, unit or scale the Documents use for their figures is a factual claim about the Documents, never nothing to check.",
    ...(holds.sheets ? [SHEETS_LINE] : []),
    wholeLine(holds.notRead === true),
    ...(framed
      ? [
          "When `frames` is included, an item's `frame` points to its entry in `frames` (the Note's enclosing headings, opening or lead-in lines, table caption, header row, or full row; table cells may also carry `row` and `column` — context from the Note, never a source): judge `text` in that context.",
        ]
      : []),
    "",
    given ? givenFirst(folderId) : searchFirst(folderId),
    ...(given && holds.oncePerSession ? [ONCE_PER_SESSION] : []),
    "A figure no Passage states rests on how it was worked out, not on a quote that doesn't state it. A total or a count over a sheet's rows, or a count of the Documents, Folders or Notes you may read, is worked out with `run_analysis`: give its id as `run`. For a sentence about the User's Library or files as a collection, count the lists with `run_analysis` before searching; never judge what the files cover from words in their names, Folders or Tags (a low or zero word count in labels leaves what they cover unsettled, unless an exact stored fact such as a count, kind, Folder or Tag contradicts the sentence), and when checking a name, count both exact matches and close or partial matches as numbers without printing names (zero exact with a close match is `library unsettled`). One worked out from numbers Passages give (a sum, a difference, a share, a product) you work out yourself and give as `working`: each input's number as a plain value with the [cite:…] whose quote holds it, the expression over their names, and the figure it gives, with its unit: for a sentence it contradicts, that right figure, not the sentence's. IncarnaMind confirms each number in its quote and that the expression gives the figure: a number the expression writes itself, other than 0, 1, 2 or 100, is in no quote, so give it as an input with its Citation, and a scale or a unit in the input's own value (the quote's digits moved by a power of ten).",
    "A sentence you wrote from a file IncarnaMind doesn't hold, citing it by its path, is judged against that file as it is now: read it again, and `cite` the quote that decides it with the file's `path`.",
    reportEach(holds.rows === true) +
      "`n`, `verdict`, `cites` (its [cite:…] Citations), the `run` or `working` it rests on, `explanation` (one plain sentence in the note's language), and, for a sentence that needs a look, `otherwise` (each of its Citations whose quote says otherwise, a contradicting one too) and `change` (the sentence's own words to `replace`, and the words to put `with` them, so it states what its quotes say of its own subject — always give `change` when contradicted and the quote states the right figure, date, name or party for that same subject, copying the full wording from the quote however long; give none where the quotes are about another period, item or subject, or do not state it)." +
      nextSentences(given),
  ].join("\n");

export const rulesText = (rules: JudgingRules): string =>
  howToJudge(rules.folderId, rules.given, rules.framed, {
    sheets: rules.sheets,
    notRead: rules.notRead,
    rows: rules.rows,
    ...(rules.oncePerSession && { oncePerSession: true }),
  });
