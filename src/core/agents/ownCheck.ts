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

// Measured with these words (#3342, #3363, #3393, #2525, #2578), sent as they are here.
export const howToJudge = (folderId: string | null): string =>
  [
    "Judge every sentence below by these rules, one sentence at a time, each on its own.",
    "",
    judgingRules(),
    "- library unsettled: the sentence is about the User's Library or files as a collection — even without the word \"Library\" and even if a Passage touches one topic — nothing in the Library's lists or Passages contradicts it, and the lists (names, kinds, Folders, Tags and saved notes only) do not hold enough to settle the whole sentence (such as an unstored file property, what the files cover or are about, or a name with only a close or partial match).",
    "- nothing to check: the sentence says nothing about its subject for a Document to state. It is only about the note or file itself (where its figures come from, a source or reference list line or table row naming a source and what it was used for — even when it mentions a figure or URL taken from that source — what the note covers or leaves out, how or for whom it was written, or a remark on the date the note is being written such as today's date), a greeting, a question, or a bare title. A sentence that states what currency, unit or scale the Documents use for their figures is a factual claim about the Documents, never nothing to check.",
    "When `sheets` are included, they hold the workbook's sheets (titles, unit lines, section headings and notes) as context for the numbered rows to judge: read them to tell each row's units, whether a row sits in a Sources or assumptions section, and whether a plain numeric cell displays an approximate Document outlook (never mark a plain numeric cell overstated solely for displaying \"about 5%\" as 5.0%); judge only the numbered sentences.",
    "",
    `For each sentence: search the Documents with \`search\`${folderId === null ? "" : `, with folderIds ["${folderId}"]`}, in the Documents' language, again with other words if the Passages don't decide it (three searches at most); whenever a Passage is cut short (ending in …) or holds an amount in brackets or parentheses (...) in prose, call \`read_passages\` to read the rest of that Document before deciding. Get a Citation with \`cite\` for every quote that decides the sentence. A supported or contradicted result needs one, unless it rests on a run; for overstated, partly supported and own view, cite what the Passages do state.`,
    "A figure no Passage states rests on how it was worked out, not on a quote that doesn't state it. A total or a count over a sheet's rows, or a count of the Documents, Folders or Notes you may read, is worked out with `run_analysis`: give its id as `run`. For a sentence about the User's Library or files as a collection, count the lists with `run_analysis` before searching; never judge what the files cover from words in their names, Folders or Tags (a low or zero word count in labels leaves what they cover unsettled, unless an exact stored fact such as a count, kind, Folder or Tag contradicts the sentence), and when checking a name, count both exact matches and close or partial matches as numbers without printing names (zero exact with a close match is `library unsettled`). One worked out from numbers Passages give (a sum, a difference, a share, a product) you work out yourself and give as `working`: each input's number as a plain value with the [cite:…] whose quote holds it, the expression over their names, and the figure it gives, with its unit: for a sentence it contradicts, that right figure, not the sentence's. IncarnaMind confirms each number in its quote and that the expression gives the figure: a number the expression writes itself, other than 0, 1, 2 or 100, is in no quote, so give it as an input with its Citation, and a scale or a unit in the input's own value (the quote's digits moved by a power of ten).",
    "A sentence you wrote from a file IncarnaMind doesn't hold, citing it by its path, is judged against that file as it is now: read it again, and `cite` the quote that decides it with the file's `path`.",
    "Then call `report_check` once, with the task given here and a result for every sentence: `n`, `verdict`, `cites` (its [cite:…] Citations), the `run` or `working` it rests on, `explanation` (one plain sentence in the note's language), and, for a sentence that needs a look, `otherwise` (each of its Citations whose quote says otherwise, a contradicting one too) and `change` (the sentence's own words to `replace`, and the words to put `with` them, so it states what its quotes say of its own subject — always give `change` when contradicted and the quote states the right figure, date, name or party for that same subject, copying the full wording from the quote however long; give none where the quotes are about another period, item or subject, or do not state it).",
  ].join("\n");
