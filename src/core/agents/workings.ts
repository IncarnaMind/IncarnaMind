/**
 * Figures IncarnaMind works out or confirms for an outside agent: `run_analysis` over a whole sheet
 * or CSV file, or over the Library's lists (ADR-0023), over what the agent may read and nothing
 * else, which gets an id the agent names in `report_check`; and the working an agent gives
 * `report_check` for a figure it worked out itself from numbers Passages give (#3393), whose
 * numbers are confirmed in their quotes and whose expression is worked out again.
 */

import type { AnalysisLiteral } from "../../shared/analysis";
import type { AnalysisRuntime } from "../adapters";
import { type AnalysisCodeRead, type AnalysisToolOptions, analysisTool } from "../analysis/tool";
import { answerLanguage, givenList } from "../answers/calculations";
import { rowsOf } from "../answers/checks/analysisWorking";
import type { Worked } from "../answers/checks/judgedOutside";
import type { AnswerDocuments } from "../answers/citations";
import type { AnswerAnalysis, Citation } from "../api";
import type { CitationSource } from "../documents";
import type { WindowedPassage } from "../documents/search";
import { isLibraryList, type LibraryLists } from "../library/lists";
import type { AgentCitations } from "./citations";
import type { RunNumber } from "./ownWorking";
import type { RunCallRead } from "./readCoverage";
import { writtenByRun } from "./reportCheckInputs";
import { isNoData, quoted, restingOn, withBackers, workedRun } from "./runBacking";
import {
  figuresFrom,
  isFigure,
  type RunGives,
  restingOnMonths,
  runGives,
  type SaidOfSentence,
  type SentenceRun,
} from "./runSource";
import { fields, words } from "./workingFields";
import { keepStoredReport, runCallReadsFromCode, unrunAnalysisPhase } from "./workingsReads";

export { keepStoredReport };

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
  /** Numbers the run's code wrote itself, other than those of no data (`isNoData`). */
  wrote: readonly AnalysisLiteral[];
  /** What it backs where one of them stands in no quote cited with the verdict (#3661). */
  unbacked: Worked;
  gives: RunGives;
  /** The sentences it was reported for and landed on, by their lines. */
  backs: Set<string>;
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
  /** Whether Documents are one workbook of several months (./ownPeriodPassages). */
  areMonths(documentIds: readonly string[]): boolean;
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

export const pythonRuns = (runtime: AnalysisRuntime | undefined): runtime is AnalysisRuntime =>
  runtime?.languages.some((each) => each.language === "python") === true;

/** What an agent may read now. */
interface ReachedIds {
  documentIds: ReadonlySet<string>;
  folderIds: ReadonlySet<string>;
  mindIds: ReadonlySet<string>;
}

const within = (read: AgentReach, reach: ReachedIds): boolean =>
  read.documentIds.every((each) => reach.documentIds.has(each)) &&
  read.folderIds.every((each) => reach.folderIds.has(each)) &&
  read.mindIds.every((each) => reach.mindIds.has(each));

/** The check a report is of, and what it may read. */
interface Confirming {
  pairingId: string;
  mindId: string;
  reach: ReachedIds;
}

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
    onPhase?: (phase: "starting" | "running" | "still-starting" | "busy") => void,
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
      numbersWritten: "Cite the quote of each with the sentence it is used for.",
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
    const waitPhase = unrunAnalysisPhase(run.end);
    if (waitPhase !== null) {
      onPhase?.(waitPhase);
      return {
        result: { id: null, report },
        documentIds: [],
        codeReads: [],
        touchedDocuments: false,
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
      wrote: run.output.literals.filter((each) => !isNoData(each, rows.length, run.code)),
      unbacked: workedRun(run, counted, true),
      gives: runGives(run, counted !== null, deps.areMonths),
      backs: new Set(),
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
    const failed = run.end.kind !== "done" && run.end.kind !== "stopped";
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
    reach: ReachedIds,
  ): { report: string; documentIds: readonly string[] } | null {
    const stored = workings.reports.get(id.trim());
    if (!stored || stored.pairingId !== pairingId) return null;
    const { read } = stored;
    return within(read, reach) ? { report: stored.report, documentIds: read.documentIds } : null;
  }

  /** A run this pairing made in the check it reports on, whose Documents it may still read. */
  const madeFor = (id: string, to: Confirming): AgentWorking | null => {
    const working = workings.made.get(id);
    return working?.pairingId === to.pairingId &&
      working.mindId === to.mindId &&
      within(working.read, to.reach)
      ? working
      : null;
  };

  /** What it backs beside the quotes that give the numbers its code wrote. */
  function withItsNumbers(
    { worked, wrote, unbacked }: AgentWorking,
    said: Pick<SaidOfSentence, "cited" | "alongside">,
  ): { whole: Worked; backers: Citation[] } {
    const giving = (citations: readonly Citation[], values: typeof wrote) =>
      citations.filter(({ quote }) => values.some((each) => quoted(each.value, [quote])));
    const own = giving(said.cited, wrote);
    const without = (backers: readonly Citation[]) => {
      const quotes = backers.map(({ quote }) => quote);
      return wrote.filter((each) => !quoted(each.value, quotes));
    };
    const backers = [...own, ...giving(said.alongside, without(own))];
    const left = without(backers);
    const detail = [...new Set(left.map((each) => each.text))].join(", ");
    return {
      whole: left.length === 0 ? worked : unbacked.ok ? unbacked : { ...unbacked, detail },
      backers,
    };
  }

  /**
   * A run this pairing had made while it checked `mindId`, as a verdict rests on it; null when it
   * is no such thing, or read what the pairing may no longer; undefined when no run is named. A
   * number the run's code wrote must stand in a quote cited with the verdict or `alongside`: the
   * ones that give one are read as its rows are.
   */
  function confirmed(
    id: unknown,
    to: Confirming,
    line: string | undefined,
    said: SaidOfSentence,
  ): SentenceRun | null | undefined {
    if (words(id) === "") return undefined;
    const working = madeFor(words(id), to);
    if (!working) return null;
    const { backs } = working;
    // A figure of rows of one sheet may compare them with another's: only where the run is shared,
    // or the code named several, does the card show those sheets alone.
    const named = said.onRun > 1 || [...backs].some((each) => each !== line);
    const gives = named ? restingOnMonths(working.gives) : working.gives;
    const from = figuresFrom(gives, line ?? "", said);
    const { whole, backers } = withItsNumbers(working, said);
    const several = from.traced?.some((each) => (each.sheets?.length ?? 0) > 1);
    const ran =
      gives.oneKind && from.traced && (named || several) ? restingOn(whole, from.traced) : whole;
    return { worked: ran.ok ? withBackers(ran, from.sheet, backers) : ran, gives, backs, ...from };
  }

  /** A run's number for a working of the report's (#5127), with the sheets it was worked out from. */
  const numberOf =
    (to: Confirming, said: Pick<SaidOfSentence, "cited" | "alongside">): RunNumber =>
    (id, value) => {
      const working = madeFor(id, to);
      if (!working) return { ok: false, problem: `no run of yours in this check has the id ${id}` };
      const { whole, backers } = withItsNumbers(working, said);
      if (!whole.ok) {
        return {
          ok: false,
          problem:
            writtenByRun(whole) ??
            `${id} gave no figure a working can use: work it out in a run again`,
        };
      }
      const { gives } = working;
      const giving = gives.figures.filter((each) => isFigure(value, each));
      if (giving.length === 0) {
        return {
          ok: false,
          problem: `${id} doesn't give ${value}: give the figure as the run does`,
        };
      }
      if (gives.sheets.length > 1 && !gives.months && !giving.every((each) => each.sheets)) {
        return {
          ok: false,
          problem: `${id} read more than one sheet and doesn't say which ${value} comes from: run it again, and name the inputs of that result with of=`,
        };
      }
      const from = giving.every((each) => each.sheets) ? restingOn(whole, giving) : whole;
      const backed = from.ok ? withBackers(from, null, backers) : from;
      return backed.ok ? backed : { ok: false, problem: `${id} gave no figure` };
    };

  return {
    analyse,
    confirmed,
    numberOf,
    reportOf,
    /** The Note a pairing is checking now: what it works out from here on is of that check. */
    checks(pairingId: string, mindId: string) {
      workings.checking.set(pairingId, mindId);
    },
  };
}
