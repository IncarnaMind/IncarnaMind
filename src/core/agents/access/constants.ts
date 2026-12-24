import type { CheckRow } from "../../../shared/noteHealth";
import type { Effect } from "../../api";
import type { AgentCheckedClaim } from "./checkTypes";

/** Results per page of a search. */
export const SEARCH_PAGE_SIZE = 5;

/**
 * The most Passages of one Document its result shows in a search by Document (#3989).
 */
export const SEARCH_PASSAGES_PER_RESULT = 2;

/** The most Passages read before or after one. */
export const MAX_AROUND = 3;

/**
 * The most tokens one part of a Document carries, as `estimateTokens` counts its result: an
 * hour-long interview in two or three parts. Codex cuts the middle out of a Tool result over
 * 10,000 tokens, Claude Code saves one over 25,000 to a file (#3573).
 */
export const READ_PART_TOKENS = 8_000;

export const PART_BATCH = 64;

/**
 * The most quotes one `cite` call checks, in order while their answers fit in `READ_PART_TOKENS`:
 * a Note's, for an agent that read its Documents whole (#3585). A quote by path reads its file.
 */
export const MAX_CITES = 40;

/** The most sentences `check_citations` lists as uncited. */
export const MAX_UNCITED = 20;

/** The most characters of a Mind one `read_mind` returns. */
export const MIND_PAGE_CHARS = 20_000;

/** The longest search, quote, Question or draft accepted, in characters. */
export const MAX_QUERY_CHARS = 1_000;

export const MAX_QUOTE_CHARS = 2_000;

export const MAX_DRAFT_CHARS = 100_000;

/** The most changes one `propose_changes` call makes: bounded by the call's characters (#4033). */
export const MAX_CHANGES = MAX_DRAFT_CHARS;

/** The longest text of one `propose_changes` call, in characters (#4033). */
export const MAX_CHANGE_CHARS = MAX_DRAFT_CHARS;

/** The most versions of a Note a pairing was told that a change may still be built on. */
export const MAX_TOLD = 8;

/** The longest name of a Note an agent writes. */
export const MAX_TITLE_CHARS = 200;

/** The most Notes one pairing writes in an hour. */
export const MAX_NOTES_AN_HOUR = 20;

/** The most checks of its Notes one pairing starts in an hour. */
export const MAX_CHECKS_AN_HOUR = 20;

/** The most results one `report_check` takes: more than a Note an agent writes holds. */
export const MAX_REPORTED_SENTENCES = 2000;

/** The call for the next sentences, which in a check of every sentence again must say so. */
/**
 * How many sentences that need a look the report that ends a check names: a model that lost its
 * context named only its last page's to the User (#3948).
 */
export const LOOK_LISTED = 20;

/** About how many tokens of a sentence's first words name it there. */
export const LOOK_WORDS_TOKENS = 10;

/** The most Documents `list_minds` names in one Folder; `documents` counts them all. */
export const MAX_LISTED_DOCUMENTS = 50;

/** The part plans one connection keeps (#3970). */
export const MAX_PART_PLANS = 16;

/** The places a follow from a part's planned segment reads on from that one connection keeps. */
export const MAX_SEGMENT_PLACES = 1_000;

/** Passages whose size and repeated start one connection keeps: more than a listing weighs. */
export const MAX_SERVED_SIZES = 20_000;

/** How many parts' worth of a grown end a part reads at most, whatever of it shows (#3970). */
export const MAX_TAIL_PARTS = 4;

/**
 * The most Passage text `list_minds` weighs into parts, all Folders together (#3970): over a
 * hundred parts even in English, more than one turn asks for, so a large Library lists quickly.
 */
export const MAX_LISTED_PART_CHARS = 4_000_000;

/** The most Documents one page of a phrase search weighs (#3970). */
export const MAX_PHRASE_PAGE_DOCUMENTS = 400;

/** How many times `check_mind` reads its record while what the agent reaches changes under it. */
export const MAX_RECORD_READS = 3;

/** Checks asked for in chat kept at once, all AIs' together: the oldest beyond is forgotten. */
export const DIRECT_CHECKS_KEPT = 200;

/** The checks of a Note by one AI kept before the one going on, for their reports heard late. */
export const DIRECT_CHECKS_BEFORE = 16;

/** The most claims `check_mind` lists as needing a look. */
export const MAX_CHECKED_CLAIMS = 60;

/**
 * How long a Note check Tool waits before it answers "running": under the shortest Tool
 * time limit of the agents there are (a minute).
 */
export const CHECK_WAIT_MS = 45_000;

export const HOUR_MS = 3_600_000;

/** The longest summary kept of a call for the activity list. */
export const SUMMARY_CHARS = 300;

/** The longest sentence of a search result a result's text is centred on, and of a quote given back. */
export const READY_QUOTE_CHARS = 300;

/** The longest explanation of a check's result kept: one sentence, which the card shows whole. */
export const EXPLANATION_CHARS = 1_000;

/** The longest Location a result names: a heading's path, a page, a time. */
export const LOCATION_CHARS = 200;

/**
 * The longest naming of the results a check holds that leads its pages: past it they are counted
 * by task, then by how many tasks gave them. The line leads the rules, and a page that cannot fit
 * both would lose the rules' end (#3948).
 */
export const HELD_CHARS = 2_000;

/** The most of `rows` a report tells back it couldn't read, each as long as this at most. */
export const ROWS_NOT_GIVEN = 20;

export const ROW_NAME_CHARS = 100;

export const FOR_CHAT =
  "In external chat outside IncarnaMind, replace each found token with its document name and location if given. Keep the exact tokens in Notes, Note-conversation replies, and check drafts.";

export const WORKINGS_NOT_CITED =
  "That Passage is from the User's own working file, which is read but never cited.";

/** Token budget for Passage excerpts carried on unconfirmed inline citations (#3753). */
export const INLINE_EXCERPT_BUDGET = Math.floor(READ_PART_TOKENS / 2);

/** Max characters quoted per refused sentence in `report_check` feedback (#3973). */
export const REFUSED_SENTENCE_CHARS = 200;

/** How a Check that sent something to the AI model ended. */
export const SENT: ReadonlySet<string> = new Set(["checked", "failed", "cancelled"]);

export const CLAIM_RESULTS = {
  // A supported sentence, a view or a figure that adds up is told only when one of its Citations isn't found: it needs a look.
  supported: "citation-not-found",
  ownView: "citation-not-found",
  worksOut: "citation-not-found",
  unsupported: "unsupported",
  contradicted: "contradicted",
  notFound: "not-found",
  notChecked: "not-checked",
  needsRecheck: "needs-recheck",
  changed: "changed",
} as const satisfies Record<string, AgentCheckedClaim["result"]>;

/**
 * The rows of the Note's check card an agent is told sentences of, with the count the page gives
 * each, in the order `claims` lists them: what needs a look first, so the cap never hides it.
 */
export const CLAIM_GROUPS: readonly (readonly [readonly CheckRow[], AgentCheckedClaim["group"]])[] =
  [
    [["look"], "needLook"],
    [["toCheck", "cantCheck"], "notChecked"],
    [["notYetCited"], "canBeCited"],
  ];

export const READ_DOCUMENTS: Effect = { action: "read", scope: { kind: "documents" } };

/** Between a Passage's id and where a part ended inside it, in a part's `next` (#3941). */
export const PIECE = "~";

export const STOPS = new Set([".", "!", "?", "。", "！", "？"]);

export const CLOSERS = new Set(['"', "'", "”", "’", ")", "]"]);

export const HAN = /\p{Script=Han}/gu;
