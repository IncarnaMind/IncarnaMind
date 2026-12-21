import type { RunStop } from "./accounts";
import type { RetainedAnalysisTable, RetainedFigureValue } from "./citationRecords";
import type {
  CommandDone,
  CommandProblem,
  CommandsFound,
  UncalculatedFigure,
  UserQuestion,
} from "./comparison";
import type { ProviderError } from "./consent";
import type { ChangeRefusalKind, EditAction } from "./editActions";
import type { AnswerAnalysis, Citation } from "./figures";
import type {
  AnalysisCall,
  ChartProblem,
  FiguresLeftOut,
  PlaceInNote,
  RemovedParagraphs,
  SentenceChanges,
  SkillScriptRun,
  ToolCallApproval,
  TouchedParagraphs,
  WebPageCall,
} from "./mindEdits";
import type {
  OutsideAgentRequest,
  ProposalMaker,
  RequestedChange,
  WordChangeRequest,
} from "./minds";

/**
 * A run kept once by a Note, with only the values its figures still use (ADR-0021): a finished
 * run's results, and the numbers any run printed (#2351).
 */
export interface RetainedFigureAnalysis
  extends Pick<
    AnswerAnalysis,
    "title" | "language" | "code" | "inputs" | "versions" | "codeSha256" | "ranAt"
  > {
  id: string;
  values: RetainedFigureValue[];
  /** Its tables a Note holds, each one calculated object (#2378); absent when it holds none. */
  tables?: RetainedAnalysisTable[];
}

/**
 * What made a request's Proposals: Edit with AI (#93), with what it was asked
 * so a change can be made again (regenerated) once it is out of date;
 * Regenerate of an Answer the User had edited (#94); an Answer from the
 * assistant added to a new Mind, as changes to accept (#201); or Compare
 * Documents, whose comparison table is one change (#98); or a Research
 * Task's cited draft (#130). The assistant (#202) and Enhance (#114) add theirs.
 */
export type ProposalRequest =
  | (ProposalMaker & {
      source: "edit-with-ai";
      requested?: RequestedChange;
      /** Absent on requests made before #94: their changes can't be regenerated. */
      action?: EditAction;
      /** What the User asked for ("translate", "instruction"); "" for none. */
      instruction?: string;
      /** Why the model changed the text, in its few words (#202); absent when it didn't say. */
      reason?: string;
      /** The assistant said the User asked only for text to go: a change that does more waits for them (#2356). */
      removesOnly?: true;
      /** The reply took out whole paragraphs that the User's words, read, don't all name: it waits for them (#3178). */
      widerThanAsked?: true;
      /** What its new text left out of the passage stayed, unless it quoted it as taken out (#880, #2180): made again, it still does (#2796). */
      keepsLeftOut?: true;
    })
  | (ProposalMaker & { source: "answer"; answerId: string })
  | (ProposalMaker & {
      source: "answer-added";
      requested?: RequestedChange;
      action?: EditAction;
      instruction?: string;
      /** It revises a change the assistant said was asked only to take text out, and is held to it (#2356). */
      removesOnly?: true;
    })
  | (ProposalMaker & { source: "comparison-table"; tableId: string })
  | (ProposalMaker & { source: "research"; taskId: string })
  | OutsideAgentRequest
  | WordChangeRequest;

/**
 * Why a call of a Minds' Tool changed nothing. "waiting": changes
 * still wait in the text it was to change, which the assistant can't revise
 * (someone else's, or the User's own requests), `count` of them in the Mind;
 * "mixed": its own waiting text sits beside the User's there. "model": the
 * model failed, as `message` says. A refusal (`changeRefusals`): none of its text went in.
 */
export type MindProblem =
  | { kind: "waiting"; mindId: string; count: number; mixed: boolean }
  | { kind: "no-mind" }
  | { kind: "not-found"; name: string }
  | { kind: "several"; name: string }
  /** Minds of close titles, and the User didn't pick which one was meant (#1865). */
  | { kind: "not-picked"; name: string }
  | { kind: "no-heading"; mindId: string; heading: string }
  | { kind: "no-place"; mindId: string; place: string }
  | { kind: "several-places"; mindId: string; name: string; adding: boolean }
  /** An exact replacement (#3284): the words aren't in the Note as given, or are in it `count` times. */
  | { kind: "no-words"; mindId: string; words: string }
  | { kind: "several-words"; mindId: string; words: string; count: number }
  | {
      kind:
        | "no-text"
        | "too-long"
        | "changed"
        | "content-not-own"
        | "stopped"
        | ChangeRefusalKind
        | "uncited"
        /** New text off the length the User asked for (#1385). */
        | "length"
        /** A text argument held the call's own markup, from a malformed call (#3476). */
        | "call-markup"
        // Only in Answers written before #1559.
        | "new-mind";
      mindId: string;
    }
  | { kind: "local-mode" | "not-ready" }
  | { kind: "model"; mindId: string; message: string }
  | { kind: "copy" | "new-version"; mindId: string; text: string }
  /** A chart of a table already in the Mind (#1091): "several" tables, and the cursor in none. */
  | { kind: "no-chart"; mindId: string; problem: ChartProblem | "several" };

/**
 * What a call of a Minds' Tool did (#202): the changes it proposed in one
 * Mind, which wait there for the User to accept or reject them.
 */
export interface MindChange {
  mindId: string;
  /** The call made the Mind. */
  created: boolean;
  /** It wrote into a Mind that held nothing yet: the empty Mind in front (#1559). Absent: it held text, or the call made it. */
  filled?: true;
  /** The request its Proposals belong to (`ProposalRef.request`). */
  request: string;
  /** How many Proposals it made there. */
  proposals: number;
  /** How many paragraphs they change, add or remove, each once (`changedParagraphs`). Absent: none. */
  changed?: number;
  /** Every paragraph and table it changes it adds whole, changing none of the User's (`addsOnly`). */
  added?: true;
  /** What it does to the User's sentences, read from the text before and after it (`sentenceChanges`). Absent: it touches none. */
  sentences?: SentenceChanges;
  /** It only removes whole paragraphs, none of the User's other text changed (`onlyRemoves`). */
  removed?: RemovedParagraphs;
  /** It was an exact replacement of these words, each cut to its first and last words if long (#3284). */
  swapped?: { old: string; now: string };
  /** What it came to for each paragraph and heading of the Mind (`touchedBy`). Absent: the call wrote no edit, or revised its own text. */
  touched?: TouchedParagraphs;
  /** Where the stretch it edited sits in the Mind (`placeOf`). Absent: with `touched`. */
  stretchAt?: PlaceInNote;
  /** How many paragraphs the whole Blocks it wrote hold (a heading or a table holds none). Absent: none. */
  paragraphs?: number;
  /** How many tables it added. Absent: none. */
  tables?: number;
  /** How many charts it added (#1091). Absent: none. */
  charts?: number;
  /** Why the chart asked for wasn't drawn, the table kept (#1091). Absent: none was asked for, or it was drawn. */
  chartNotDrawn?: ChartProblem;
  /** Sources in its tables' cells written as a name in brackets that matched no Citation, kept as text. Absent: none. */
  unlinkedSources?: number;
  /** Sources the assistant wrote as a name in brackets that matched no Citation it recorded, so left out. Absent: none. */
  droppedSources?: number;
  /** Cells beyond its tables' columns, their text kept in their row's last cell. Absent: none. */
  extraCells?: number;
  /** Figure markers its text marks as missing because no figure was recorded for them (#2577). Absent: none. */
  figuresLeftOut?: FiguresLeftOut;
  /**
   * It revised the assistant's own changes still waiting there: they
   * are gone, and its request holds the new text and the rest of them.
   */
  revised?: true;
  /**
   * Of the text it revised, what earlier calls of the same Answer had written: their counts
   * already hold it, so the Answer's card counts it once. Absent: none, or the text was an
   * earlier Answer's.
   */
  replacedOwn?: { paragraphs: number; tables: number; charts: number };
  /** How many Citations the text it wrote there holds. Absent: none, or it rewrote text keeping its own. */
  cited?: number;
  /**
   * The Citations that text holds, each once, as they were when it was written: the sources its
   * Answer's steps count beside the reply's own (#2768). A record of the write, kept after the
   * User accepts, rejects or edits it; their checks since are the Note's. Absent: none.
   */
  citations?: Citation[];
  /** It wrote new text there with no Citation at all, once its Answer had searched and found Passages (#1415). */
  uncited?: true;
  /** How many of its text's markers had no Citation recorded, and were left out. Absent: none. */
  unrecorded?: number;
  /**
   * The check of the sentences it wrote that a check reads (#1909: every claim,
   * cited or not), which runs after the write lands (#2830): how many there were
   * (`checkable`), how many have a Citation (`cited`), how many it sent to be
   * checked (`sent`), how many got a verdict (`checked`), how many of those need a
   * look (`look`: unsupported or contradicted), how many couldn't be checked
   * (`failed`) and how many make no claim to check (`leftOut`: an opinion, or no claim), and what stopped
   * it, if anything did. Those it couldn't check, or didn't, are marked not
   * checked, under `request`; `blocked` says how many of them the User's own
   * choice kept from being sent (the flow turned off, or Local mode), which
   * checking again can't change, or how many wait for the User to allow what
   * checks send now ("consent-widened"). `running` as it began, its counts not
   * final yet; `undone` once an Undo took the write away and ended it. With
   * nothing sent, no check began: the sentences wait for the User's Check
   * (#3154). Absent: none was checked, or the write holds none to check.
   */
  selfCheck?: {
    request: string;
    /** The write's top-level Blocks; absent on a check recorded before #1909. */
    blocks?: string[];
    /** Absent on a check recorded before #1909: `cited` was what it checked then. */
    checkable?: number;
    cited: number;
    sent: number;
    checked: number;
    failed: number;
    /** Absent on a check recorded before #2830. */
    look?: number;
    leftOut?: number;
    running?: true;
    undone?: true;
    /** The User stopped it from the line under the reply: what it hadn't checked waits. */
    stopped?: true;
    stop?: RunStop;
    blocked?: { reason: "consent-revoked" | "local-mode" | "consent-widened"; count: number };
  };
}

/** A Tool the model called while writing an Answer, e.g. a search of the User's Documents. */
export interface AnswerToolCall {
  /** Unique within its Answer. */
  id: string;
  /**
   * "search_documents": the document-search Tool. "use_skill": loading a
   * Skill's instructions (`{ name }`). "read_skill_file": reading one of a
   * Skill's files (`{ skill, path }`). "run_skill_script": running one of a
   * Skill's scripts (`{ skill, script, args }`, see `script`). A Connector's
   * Tool: its name as the Connector gives it, e.g. "search_issues".
   */
  tool: string;
  /**
   * Where the Tool comes from: "documents" is IncarnaMind's own document
   * search; "skill", the Skill Tools; "connector", one of the User's
   * Connectors (see `connector`); "sources", Find sources (`find_sources`,
   * `{ query, from_year?, to_year?, open_access_only? }`); "web", web search
   * (`search_web`, `{ query }`, and `read_web_page`, `{ url, query }`; #128);
   * "minds", the Minds' Tools of an Answer in the assistant (#202:
   * `read_mind`, `edit_mind`, `add_to_mind`, `create_mind`, see `mindChange`); "commands",
   * the commands it runs for the User (#1110: `list_commands`, `run_command`, see `command`);
   * "asks", a question it asked the User (#1374: `ask_user`, see `asked`).
   * "analysis", `run_analysis` (#447, see `analysis`).
   */
  source:
    | "documents"
    | "skill"
    | "connector"
    | "sources"
    | "web"
    | "minds"
    | "commands"
    | "asks"
    | "analysis";
  /** A Connector's Tool: which Connector, with its name when the call was made. */
  connector?: { id: string; name: string };
  /** What the model asked, e.g. `{ query }` for a search, or the arguments sent to a Connector. */
  input: Record<string, unknown>;
  /**
   * "failed" also covers a call the User didn't allow (see `approval`): it
   * never ran. A Skill script is "done" only when it ran and exited with 0.
   */
  status: "running" | "done" | "failed";
  /**
   * A call that asked the User first (see `ApprovalRequest`): a Connector's
   * Tool, or a Skill script. "waiting" while the Answer waits for them;
   * "allowed" once they allowed it (once, or always); "denied" when they
   * denied it, or the Answer stopped (or IncarnaMind closed) before they
   * decided, so it never ran. Absent when it didn't ask: its Connector says
   * it only reads, the User always allows the Tool, or always runs the Skill's scripts.
   */
  approval?: ToolCallApproval;
  /** A search: how many Passages it gave the model. Null otherwise, and while running. */
  resultCount: number | null;
  /**
   * A search: the Passages it found, by id (`Citation.passageId`), so the
   * Citations it led to can be told. Absent on searches made before #391.
   */
  passages?: string[];
  /** A search that failed: why, sorted as an Answer's own failure is. Absent otherwise. */
  error?: ProviderError;
  /**
   * "use_skill" only: the Question forced this Skill, so the core loaded it up
   * front instead of the model calling the Tool. Absent otherwise.
   */
  forced?: boolean;
  /**
   * Not a call: the note that a remote Connector waits for the User to sign
   * in again, so its Tools weren't offered to this Answer (`tool` is
   * "sign_in", `status` "failed"). Absent otherwise.
   */
  signInRequired?: boolean;
  /**
   * "run_skill_script" only: how the run went once it ended, or why the
   * script couldn't run. Absent while it runs, and when it never did (denied).
   */
  script?: SkillScriptRun;
  /**
   * "read_web_page" only, once it ended: the page saved as a Document, or
   * why it couldn't be ("Couldn't save <url>: <reason>").
   */
  webPage?: WebPageCall;
  /**
   * "calculate" only, one call for all of an Answer's figures: `resultCount`
   * is how many it shows; this, how many of its figure markers had none, and
   * were left out of its text. Absent: none.
   */
  uncalculated?: number;
  /**
   * "calculate" only, beside `uncalculated`: each of those markers, with the
   * number the Answer wrote right before it when it wrote one, so its end can
   * say which figures they were (#2313). Absent on Answers written before it.
   */
  uncalculatedFigures?: UncalculatedFigure[];
  /** A Minds' Tool that changed a Mind or made one, once it ended (#202). Absent otherwise. */
  mindChange?: MindChange;
  /** A Minds' Tool that changed nothing: why, as its card says. Absent otherwise. */
  mindProblem?: MindProblem;
  /** "run_analysis" and "run_code" only, once it ran: which of the Answer's Analyses, and what its step says. */
  analysis?: AnalysisCall;
  /** `list_commands`, once it ended: the Documents or Minds it found (#1110). Absent otherwise. */
  found?: CommandsFound;
  /** `run_command`, once it ran: what it changed, from what the command returned (#1110). */
  command?: CommandDone;
  /** `run_command` that changed nothing: why (#1110). Absent otherwise. */
  commandProblem?: CommandProblem;
  /** `ask_user`: the question, and the User's answer once they gave it (#1374). */
  asked?: UserQuestion;
}
