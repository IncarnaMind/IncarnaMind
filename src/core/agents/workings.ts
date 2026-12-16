/**
 * Figures IncarnaMind works out or confirms for an outside agent: `run_analysis` over a whole sheet
 * or CSV file, or over the Library's lists (ADR-0023), over what the agent may read and nothing
 * else, which gets an id the agent names in `report_check`; and the working an agent gives
 * `report_check` for a figure it worked out itself from numbers Passages give (#3393), whose
 * numbers are confirmed in their quotes and whose expression is worked out again.
 */

import type { AnalysisLiteral } from "../../shared/analysis";
import { figureResultText } from "../../shared/figures";
import { LIBRARY_FACTS } from "../../shared/libraryFacts";
import { locate, workPlain } from "../../shared/plainFigures";
import type { AnalysisRuntime } from "../adapters";
import {
  type AnalysisCodeRead,
  type AnalysisToolOptions,
  analysisTool,
  writtenIn,
} from "../analysis/tool";
import { answerLanguage, givenList } from "../answers/calculations";
import { libraryRead } from "../answers/checks/checkSetup";
import { endedAs, rowsOf, workingOf } from "../answers/checks/claimCheck";
import type { Worked } from "../answers/checks/judgedOutside";
import type { AnswerDocuments } from "../answers/citations";
import type { AnswerAnalysis, Citation } from "../api";
import type { CitationSource } from "../documents";
import type { WindowedPassage } from "../documents/search";
import { isLibraryList, type LibraryLists } from "../library/lists";
import type { AgentCitations } from "./citations";
import type { RunCallRead } from "./readCoverage";
import { runCallReadsFromCode } from "./workingsReads";

/** What a pairing may read now, as a run over the Library's lists reads it. */
export interface AgentReach {
  documentIds: readonly string[];
  folderIds: readonly string[];
  mindIds: readonly string[];
}

interface AgentWorking {
  pairingId: string;
  /** The Note this pairing was checking when it was made; null for none. */
  mindId: string | null;
  read: AgentReach;
  worked: Worked;
  /** Numbers the run's code wrote itself, other than `NOT_DATA`. */
  wrote: readonly AnalysisLiteral[];
  /** What it backs where one of them stands in no quote cited with the verdict (#3661). */
  unbacked: Worked;
}

interface StoredReport {
  pairingId: string;
  read: AgentReach;
  report: string;
}

/** What IncarnaMind worked out for agents, by id, and the Note each pairing is checking. */
export interface AgentWorkings {
  made: Map<string, AgentWorking>;
  checking: Map<string, string>;
  reports: Map<string, StoredReport>;
}

export const createAgentWorkings = (): AgentWorkings => ({
  made: new Map(),
  checking: new Map(),
  reports: new Map(),
});

/** The most kept, of every pairing: the oldest go first. */
const KEPT = 500;
/** Total characters kept across stored analysis reports in memory, evicting oldest first (#3941). */
const MAX_REPORT_CHARS = 5 * 1024 * 1024;

export function keepStoredReport(
  reports: Map<string, StoredReport>,
  id: string,
  entry: StoredReport,
): void {
  reports.set(id, entry);
  let keptChars = 0;
  for (const each of reports.values()) keptChars += each.report.length;
  for (const [old, each] of reports) {
    if (reports.size <= KEPT && keptChars <= MAX_REPORT_CHARS) break;
    if (old === id) continue;
    keptChars -= each.report.length;
    reports.delete(old);
  }
}

export interface WorkOutDeps {
  /** Runs `run_analysis`'s code; absent where this computer can't run Python for IncarnaMind. */
  analysisRuntime?: AnalysisRuntime;
  passage(passageId: string): WindowedPassage | null;
  passagesBetween(documentId: string, from: number, to: number): WindowedPassage[];
  citationSource(passageId: string): CitationSource | null;
  pageTexts: AnswerDocuments["pageTexts"];
  passagesCovering?: AnswerDocuments["passagesCovering"];
  wholeFile?: AnalysisToolOptions["wholeFile"];
  unreadParts?: AnalysisToolOptions["unreadParts"];
  citations: Pick<AgentCitations, "find">;
  workings: AgentWorkings;
  newId(): string;
  now(): string;
}

/** Who a figure is worked out for, and what it may read. */
export interface WorkFor {
  pairingId: string;
  documentIds: ReadonlySet<string>;
  /**
   * The Library's lists of what it may read, with what they hold, read when a run first asks;
   * `checking` is the Note the pairing was checking when the run began.
   */
  lists(checking: string | null): { lists: LibraryLists; read: AgentReach; version: string | null };
}

interface Done<T> {
  result: T;
  documentIds: string[];
  codeReads?: RunCallRead[];
  touchedDocuments?: boolean;
  failed?: true;
}

export interface AgentAnalysed {
  /** Null when nothing ran. */
  id: string | null;
  report: string;
  /** Where this part starts, when a long report is read in parts (#3941). */
  offset?: number;
  /** Where the next part starts; null at the end, omitted when the whole report fits. */
  nextOffset?: number | null;
  /** When the report doesn't fit in one result: how much is left, and the call that reads on. */
  left?: string;
}

/** What `run_analysis` says of an input that names no file the agent can read, whatever it named. */
const NO_FILE =
  "give a documentId or a passageId of a sheet or CSV file you can read, from search, read_passages or list_minds";

/**
 * The numbers a calculation may write for reasons other than data (counting, halves, percentages),
 * as a run's code may: `LEFT_OUT` in src/shared/incarnamind.py, which a test holds equal. Any other
 * number a working or a run writes itself is one no quote gives (#3661).
 */
export const NOT_DATA: readonly number[] = [0, 1, 2, -1, 100];

/** Whether a number a working or a run wrote itself stands, by its digits, in one of `quotes`. */
const quoted = (value: number, quotes: readonly string[]) =>
  quotes.some((quote) => locate(value, quote)?.inCharacters === false);

export const pythonRuns = (runtime: AnalysisRuntime | undefined): runtime is AnalysisRuntime =>
  runtime?.languages.some((each) => each.language === "python") === true;

const fields = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const words = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const versionsOf = (citations: readonly Citation[]) => [
  ...new Map(
    citations.map(({ documentId, contentHash }) => [
      `${documentId}\u0000${contentHash}`,
      { documentId, contentHash },
    ]),
  ).values(),
];

export function createWorkOut(deps: WorkOutDeps) {
  const { workings } = deps;

  const keep = (prefix: string, working: AgentWorking): string => {
    const id = `${prefix}-${deps.newId().replace(/-/g, "").slice(0, 10)}`;
    workings.made.set(id, working);
    for (const old of workings.made.keys()) {
      if (workings.made.size <= KEPT) break;
      workings.made.delete(old);
    }
    return id;
  };

  const checking = (pairingId: string) => workings.checking.get(pairingId) ?? null;

  /** A live Passage of the agent's, or null: an unknown one and one outside its reach alike. */
  const ownPassage = (to: WorkFor, passageId: string): WindowedPassage | null => {
    const passage = passageId === "" ? null : deps.passage(passageId);
    return passage && to.documentIds.has(passage.documentId) ? passage : null;
  };

  /** What the run gave the agent, and the Documents whose rows it read. */
  async function analyse(
    given: Record<string, unknown>,
    to: WorkFor,
    signal: AbortSignal,
    onPhase?: (phase: "starting" | "running" | "still-starting") => void,
  ): Promise<Done<AgentAnalysed>> {
    const { analysisRuntime } = deps;
    if (!pythonRuns(analysisRuntime)) throw new Error("No Python runtime.");
    const got: {
      run: AnswerAnalysis | null;
      lists: ReturnType<WorkFor["lists"]> | null;
      listed: string[];
      codeReads: AnalysisCodeRead[];
    } = { run: null, lists: null, listed: [], codeReads: [] };
    let figures = 0;
    // The check the run is of is the one going when it began: one begun meanwhile can't rest on it.
    const mindId = checking(to.pairingId);
    const title = words(given.title);
    const tool = analysisTool({
      runtime: analysisRuntime,
      passage(id) {
        // A file is named by its Document's id as often as by a Passage of it, in either field.
        const named = id.trim();
        const passage =
          ownPassage(to, named) ??
          (to.documentIds.has(named) ? (deps.passagesBetween(named, 0, 0)[0] ?? null) : null);
        const source = passage ? deps.citationSource(passage.passageId) : null;
        return source && !source.documentDeleted
          ? {
              source,
              units: deps.pageTexts(source.documentId, source.contentHash, null, null),
            }
          : { problem: NO_FILE };
      },
      number: () => ({
        problem:
          "run_analysis reads a file's rows and the lists only: a figure from numbers Passages give is your own working",
      }),
      figure: () => ++figures,
      language: answerLanguage(title),
      now: () => new Date(deps.now()),
      ran: (_call, run) => {
        got.run = run;
      },
      library(list) {
        got.lists ??= to.lists(mindId);
        return isLibraryList(list) ? got.lists.lists[list] : null;
      },
      readLibrary(_run, read) {
        got.listed = [...new Set(read)];
      },
      readCode(_run, reads) {
        got.codeReads = [...reads];
      },
      ...(deps.wholeFile && { wholeFile: deps.wholeFile }),
      ...(deps.unreadParts && { unreadParts: deps.unreadParts }),
      ...(onPhase && { onPhase }),
    });
    const inputs = givenList(given.inputs).map((input) => {
      const { passageId, documentId, ...rest } = fields(input);
      const file = documentId ?? passageId;
      return file === undefined ? rest : { ...rest, passage: file };
    });
    const report = await tool.call({ ...given, inputs }, { toolCallId: deps.newId(), signal });
    const { run, lists: read, listed, codeReads: rawCodeReads } = got;
    if (!run) {
      return {
        result: { id: null, report },
        documentIds: [],
        codeReads: [],
        touchedDocuments: false,
        failed: true,
      };
    }
    const rows = rowsOf(run);
    const documentIds = [
      ...new Set([
        ...rows.map((each) => each.citation.documentId),
        ...(read?.read.documentIds ?? []),
      ]),
    ];
    const codeReads = runCallReadsFromCode(rawCodeReads);
    const touchedDocuments =
      documentIds.length > 0 ||
      codeReads.length > 0 ||
      listed.includes("documents") ||
      listed.includes("folders");
    const counted = read && listed.some(isLibraryList) ? { ...read, listed } : null;
    const id = keep("run", {
      pairingId: to.pairingId,
      mindId,
      read: {
        documentIds,
        folderIds: read?.read.folderIds ?? [],
        mindIds: read?.read.mindIds ?? [],
      },
      worked: workedRun(run, counted, false),
      wrote: run.output.literals.filter((each) => !NOT_DATA.includes(each.value)),
      unbacked: workedRun(run, counted, true),
    });
    const fullReport = `Run ${id}\n${report}`;
    const stored = workings.made.get(id);
    if (stored) {
      keepStoredReport(workings.reports, id, {
        pairingId: to.pairingId,
        read: stored.read,
        report: fullReport,
      });
    }
    const stillStarting = run.end.kind === "unavailable" && run.end.reason === "starting";
    if (stillStarting) onPhase?.("still-starting");
    const failed = !stillStarting && run.end.kind !== "done" && run.end.kind !== "stopped";
    return {
      result: { id, report: fullReport },
      documentIds,
      codeReads,
      touchedDocuments,
      ...(failed && { failed: true as const }),
    };
  }

  /**
   * The full report of an earlier run of this pairing, if its read scope is still reached; null
   * otherwise, so a paged read can never reveal what the User unshared meanwhile (#3941).
   */
  function reportOf(
    id: string,
    pairingId: string,
    reach: {
      documentIds: ReadonlySet<string>;
      folderIds: ReadonlySet<string>;
      mindIds: ReadonlySet<string>;
    },
  ): { report: string; documentIds: readonly string[] } | null {
    const stored = workings.reports.get(id.trim());
    if (!stored || stored.pairingId !== pairingId) return null;
    const { read } = stored;
    const within =
      read.documentIds.every((each) => reach.documentIds.has(each)) &&
      read.folderIds.every((each) => reach.folderIds.has(each)) &&
      read.mindIds.every((each) => reach.mindIds.has(each));
    return within ? { report: stored.report, documentIds: read.documentIds } : null;
  }

  /**
   * A calculation or run this pairing had made while it checked `mindId`, as a verdict rests on it;
   * null when it is no such thing, or read what the pairing may no longer. `cited`: the quotes cited
   * with the verdict, where a number the run's code wrote must stand; those that give one are read
   * as its rows are.
   */
  function confirmed(
    id: string,
    pairingId: string,
    mindId: string,
    reach: {
      documentIds: ReadonlySet<string>;
      folderIds: ReadonlySet<string>;
      mindIds: ReadonlySet<string>;
    },
    cited: readonly Citation[] = [],
  ): Worked | null {
    const working = workings.made.get(id.trim());
    if (!working || working.pairingId !== pairingId || working.mindId !== mindId) return null;
    const { read } = working;
    const within =
      read.documentIds.every((each) => reach.documentIds.has(each)) &&
      read.folderIds.every((each) => reach.folderIds.has(each)) &&
      read.mindIds.every((each) => reach.mindIds.has(each));
    if (!within) return null;
    const quotes = cited.map((each) => each.quote);
    const unbacked = working.wrote.filter((each) => !quoted(each.value, quotes));
    if (unbacked.length === 0) {
      const backers = cited.filter((citation) =>
        working.wrote.some((each) => quoted(each.value, [citation.quote])),
      );
      const { worked } = working;
      if (!worked.ok || backers.length === 0) return worked;
      const evidence = [...worked.backing.evidence, ...backers];
      return {
        ok: true,
        backing: {
          ...worked.backing,
          evidence,
          versions: [...worked.backing.versions, ...versionsOf(backers)],
          documentIds: [...new Set(evidence.map((each) => each.documentId))],
        },
      };
    }
    const texts = [...new Set(unbacked.map((each) => each.text))].join(", ");
    return working.unbacked.ok ? working.unbacked : { ...working.unbacked, detail: texts };
  }

  return {
    analyse,
    confirmed,
    reportOf,
    /** The Note a pairing is checking now: what it works out from here on is of that check. */
    checks(pairingId: string, mindId: string) {
      workings.checking.set(pairingId, mindId);
    },
  };
}

/**
 * What a verdict resting on a run keeps, as the check's own keeps it (./claimCheck): the rows it
 * read and its code, or the Library's lists it counted, and the figures it gave; or why it backs
 * none. A run that read the lists is told only numbers, so a figure is named only as its code
 * writes the name.
 */
function workedRun(
  run: AnswerAnalysis,
  lists: { lists: LibraryLists; version: string | null; listed: string[] } | null,
  recalculatedOnly: boolean,
): Worked {
  const rows = rowsOf(run);
  const file = rows[0]?.citation.documentName ?? run.title;
  if (run.end.kind !== "done") return { ok: false, reason: endedAs(run), detail: file };
  if (rows.some((each) => each.cut)) {
    return {
      ok: false,
      reason: "rows-cut",
      detail: file,
      versions: versionsOf(rows.map((each) => each.citation)),
    };
  }
  // A figure IncarnaMind worked out again from the cells and found different has no marker: the
  // run's report says it can't be used, and no verdict rests on it.
  const usable = new Set(run.markers.figures.map((each) => each.result));
  const figures = run.output.results.flatMap((each) =>
    each.kind === "figure" && usable.has(each.name) ? [each] : [],
  );
  if (figures.length === 0) return { ok: false, reason: "no-evidence", detail: null };
  // Where the code wrote a number no cited quote gives, any figure IncarnaMind didn't work out again
  // from the cells may rest on it, and which one can't be told: the run backs nothing (#3661).
  const recalculated = new Set((run.recalculations ?? []).map((each) => each.result));
  if (recalculatedOnly && figures.some((each) => !recalculated.has(each.name))) {
    return { ok: false, reason: "number-not-worked-out", detail: null };
  }
  const library = lists ? libraryRead(lists.lists, lists.listed.filter(isLibraryList)) : null;
  // A mark is compared with the lists as the Note's own check counts them, which the window knows.
  const version = lists?.version ?? library?.citation.contentHash ?? null;
  const counted =
    library && version !== null
      ? { ...library.citation, passageId: version, contentHash: version }
      : null;
  const evidence = [...rows.map((each) => each.citation), ...(counted ? [counted] : [])];
  return {
    ok: true,
    backing: {
      evidence,
      working: { ...workingOf(run), ...(library && { library: library.read }) },
      workedOut: figures
        .map((each, at) => {
          const name = !lists
            ? each.label || each.name
            : writtenIn(run.code, each.name)
              ? each.name
              : `result ${at + 1}`;
          return `${name} = ${figureResultText("en", each.value, each.label)}${each.unit ? ` ${each.unit}` : ""}`;
        })
        .join("; "),
      versions: [
        ...versionsOf(rows.map((each) => each.citation)),
        ...(counted ? [{ documentId: LIBRARY_FACTS, contentHash: counted.contentHash }] : []),
      ],
      documentIds: [...new Set(rows.map((each) => each.citation.documentId))],
    },
  };
}

/**
 * A figure an agent worked out itself, as it gives it to `report_check` (#3393): each input's
 * number with the Citation whose quote holds it, the expression over their names and the figure
 * it gives. IncarnaMind confirms by digits that each number stands in its quote and that the
 * expression gives the figure, which reads no unit: the backing of a worked-out verdict; or what
 * doesn't hold, in words for the agent.
 */
export function workedFrom(
  given: unknown,
  citationOf: (cite: unknown) => Citation | readonly Citation[] | null,
  withVerdict: readonly Citation[] = [],
): { ok: true; worked: Worked } | { ok: false; problem: string } {
  const working = fields(given);
  const expression = words(working.expression);
  const figure = words(working.figure);
  const inputs = givenList(working.inputs).map(fields);
  if (inputs.length === 0 || expression === "" || figure === "") {
    return {
      ok: false,
      problem:
        "give working its inputs (name, value and cite of each), its expression and the figure it gives",
    };
  }
  const problems: string[] = [];
  const cited = inputs.flatMap((input) => {
    const name = words(input.name) || "input";
    const value =
      typeof input.value === "number"
        ? input.value
        : words(input.value)
          ? Number(input.value)
          : NaN;
    const raw = citationOf(typeof input.cite === "string" ? words(input.cite) : input.cite);
    const citations = raw === null ? [] : Array.isArray(raw) ? raw : [raw];
    if (!Number.isFinite(value)) {
      problems.push(`${name}: give its value as a plain number`);
      return [];
    }
    if (citations.length === 0) {
      problems.push(
        `${name}: give the [:…] or [cite:…] of a quote you can read now that holds its number`,
      );
      return [];
    }
    return [{ name, value, citations }];
  });
  if (problems.length > 0) return { ok: false, problem: problems.join("; ") };
  const inputCitations = cited.flatMap((each) => each.citations);
  const plainInputs = cited.map(({ name, value, citations }) => ({
    name,
    value,
    quote: citations.map((each) => each.quote).join("\n"),
  }));
  const worked = workPlain({ inputs: plainInputs, formula: expression, shown: figure });
  if ("problems" in worked) return { ok: false, problem: worked.problems.join("; ") };
  const quotes = [...withVerdict, ...inputCitations].map((each) => each.quote);
  const wrote = worked.literals.filter((each) => !NOT_DATA.includes(each.value));
  // A quote cited with the verdict that gives a written number is read as the inputs' are: its
  // Document's version is recorded, and must be one the check may read.
  const backers = withVerdict.filter((c) => wrote.some((each) => quoted(each.value, [c.quote])));
  const written = [
    ...new Set(
      worked.literals.flatMap((e) =>
        NOT_DATA.includes(e.value) || quoted(e.value, quotes) ? [] : [e.text],
      ),
    ),
  ];
  if (written.length > 0) {
    const one = written.length === 1;
    const problem = `${written.join(", ")} ${one ? "is" : "are"} written into the expression, and no quote gives ${one ? "it" : "them"}: give ${one ? "it" : "each"} as an input with the [:…] or [cite:…] of a quote that holds ${one ? "it" : "its number"}; for a scale or a unit, give the input's value in it instead (the quote's digits moved by a power of ten); if no Document states ${one ? "it" : "them"}, report the sentence as not found`;
    return { ok: false, problem };
  }
  const evidence = [...inputCitations, ...backers];
  const documentIds = [...new Set(evidence.map((each) => each.documentId))];
  const backing = {
    evidence,
    workedOut: worked.working,
    versions: versionsOf(evidence),
    documentIds,
  };
  return { ok: true, worked: { ok: true, backing } };
}
