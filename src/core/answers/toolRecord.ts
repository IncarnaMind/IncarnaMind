/**
 * IncarnaMind's own record of what an Answer's Tool calls did: what
 * each one changed, and in which Mind, or why it changed nothing. It is
 * written from the calls' cards, never from the model's words, so a later
 * Question in the conversation knows what really happened before (./context),
 * and a reply that claims a change no call made is asked again with it
 * (./claimedChanges). In English, as the rest of the instructions are.
 */
import { REFUSAL_WORDS } from "../../shared/changeRefusals";
import { isUnrunAnalysisReason } from "../analysis/recorder";
import type { AnswerToolCall, CommandDone, MindChange, MindProblem } from "../api";
import { asData } from "../promptData";
import { COMMAND_TOOLS } from "../tools";
import { sentencesDone } from "../tools/minds/sentencesSaid";

/** A Mind's name now, by its id; null for one deleted or unknown. */
export type MindNames = (mindId: string) => string | null;

/**
 * What became of a change's Proposals since the Answer: how many still wait in
 * its Mind, and how many the User accepted and rejected. `gone`: its Mind is no longer there.
 */
export interface ChangeState {
  waiting: number;
  accepted: number;
  rejected: number;
  gone?: boolean;
  /** Read in its own turn: it applies in the Mind at once, as the window takes it in (#1559). */
  applied?: boolean;
}

/** What became of a call's change, if known: read from its Mind as it is now. */
export type ChangeStates = (change: MindChange) => ChangeState | null;

const field = (call: AnswerToolCall, name: string): string => {
  const value = call.input[name];
  return typeof value === "string" ? value.trim() : "";
};

const quoted = (text: string) => `“${text.replace(/\s+/g, " ").slice(0, 120)}”`;

const counted = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

const NO_CHART = {
  several: "it has more than one table, and the User's cursor was in none",
  noTable: "it has no table",
  noNumbers: "its table has no column of numbers",
  needsTwo: "a scatter chart needs two columns of numbers",
  uncited: "some of its table's figures have no Citation",
} as const satisfies Record<Extract<MindProblem, { kind: "no-chart" }>["problem"], string>;

function whyNot(problem: MindProblem | undefined): string {
  switch (problem?.kind) {
    case "waiting":
      return problem.mixed
        ? "your own waiting changes sit beside the User's text there"
        : `${counted(problem.count, "change")} the assistant can't revise waited there for the User`;
    case "no-mind":
      return "no Note was open and none was named";
    case "not-found":
      return `no Note is called ${quoted(problem.name)}`;
    case "several":
      return `several Notes are called ${quoted(problem.name)}`;
    case "not-picked":
      return `other Notes have titles close to ${quoted(problem.name)}, and the User didn't pick which one was meant`;
    case "no-heading":
      return `it has no heading ${quoted(problem.heading)}`;
    case "no-place":
      return `it has no heading or paragraph ${quoted(problem.place)}`;
    case "several-places":
      return `more than one place is called ${quoted(problem.name)}, and the User didn't say which`;
    case "no-words":
      return `no paragraph holds ${quoted(problem.words)} as written`;
    case "several-words":
      return `${quoted(problem.words)} is in it ${problem.count} times`;
    case "no-text":
      return "there was no text there to change";
    case "too-long":
      return "it was too much text to change at once";
    case "changed":
      return "its text changed while it was being read";
    case "content-not-own":
      return "new text can only replace your own text, still waiting or as you wrote it";
    case "copy":
      return `“${problem.text}” is there already, as your own waiting text: revise it with edit_mind`;
    case "new-version":
      return `it is a new version of your own text “${problem.text}” there: change that text in place with edit_mind`;
    case "stopped":
      return "it was stopped";
    case "not-placed":
    case "misnamed":
    case "typed-tag":
    case "missing-number":
    case "no-table":
    case "unplaced":
      return REFUSAL_WORDS[problem.kind].model;
    case "new-mind":
      return "the User asked for a new Note: make it with create_mind";
    case "uncited":
      return "its sources were written as text, as markers with no Citation recorded, or not cited at all";
    case "length":
      return "the new text wasn't the length the User asked for";
    case "call-markup":
      return "its text held the markup of the call itself";
    case "local-mode":
      return "“Keep everything on this computer” is on";
    case "not-ready":
      return "the model couldn't be used";
    case "model":
      return `the model failed: ${problem.message}`;
    case "no-chart":
      return NO_CHART[problem.problem];
    case undefined:
      return "it failed";
  }
}

/** Why a chart the model asked for wasn't drawn, as the record says it (#2378). */
const CHART_NOT_DRAWN = {
  several: "it has more than one table, and the User's cursor was in none",
  noTable: "nothing was written as a table",
  noNumbers: "the table has no column of numbers",
  needsTwo: "a scatter chart needs two columns of numbers",
  uncited: "some of its figures have no Citation",
} as const;

function detailsOf(change: MindChange): string {
  const tables = change.tables ? `, ${counted(change.tables, "table")} among them` : "";
  const charts = change.charts ? `, ${counted(change.charts, "chart")} among them` : "";
  const cited = change.cited ? `, with ${counted(change.cited, "Citation")}` : "";
  const left = change.unrecorded
    ? `; ${counted(change.unrecorded, "marker")} had no Citation recorded with cite, so ${change.unrecorded === 1 ? "it was" : "they were"} left out`
    : "";
  const noChart = change.chartNotDrawn
    ? `; the chart asked for was not drawn: ${CHART_NOT_DRAWN[change.chartNotDrawn]}`
    : "";
  const sentences = change.sentences ? sentencesDone(change.sentences) : null;
  return `${tables}${charts}${cited}${left}${noChart}${sentences ? `. ${sentences}` : ""}`;
}

function mindOf(call: AnswerToolCall, names: MindNames): string {
  const problem = call.mindProblem;
  const id = call.mindChange?.mindId ?? (problem && "mindId" in problem ? problem.mindId : null);
  const name = (id && names(id)) || field(call, "mind") || field(call, "title");
  return name ? quoted(name) : "the Note the User was in";
}

/** What the User did with `total` Proposals, in words; "" when nothing says they did anything. */
function decisions(total: number, accepted: number, rejected: number): string {
  const part = (verb: string, count: number) =>
    count < total
      ? `${verb} ${count} of ${total}`
      : total === 1
        ? `${verb} it`
        : `${verb} all ${total}`;
  if (accepted > 0 && rejected > 0) return `accepted ${accepted} and rejected ${rejected}`;
  if (accepted > 0) return part("accepted", accepted);
  if (rejected > 0) return part("rejected", rejected);
  return "";
}

/**
 * What became of a change's Proposals, as the next Question reads it. The
 * User's decisions count only while they and the waiting ones fit the change
 * (an Undo can leave them not fitting).
 */
function fateOf(proposals: number, state: ChangeState | null): string {
  if (!state) return "waiting for the User";
  if (state.gone) return GONE;
  if (state.applied) return "applied in the Note at once, with Undo";
  const { waiting, accepted, rejected } = state;
  if (waiting >= proposals) return "waiting for the User";
  const did =
    accepted + rejected + waiting <= proposals ? decisions(proposals, accepted, rejected) : "";
  if (!did)
    return waiting > 0
      ? `${waiting} of ${proposals} still waiting for the User`
      : "none waiting any more";
  return `then the User ${did}${waiting > 0 ? `, ${waiting} still waiting` : ""}`;
}

function mindLine(call: AnswerToolCall, names: MindNames, states?: ChangeStates): string {
  const mind = mindOf(call, names);
  const change = call.mindChange;
  const section = field(call, "part") ? ` (section ${quoted(field(call, "part"))})` : "";
  const cut =
    call.status !== "done" &&
    change !== undefined &&
    (change.proposals > 0 || change.revised === true || change.created);
  if (call.status !== "done" && !cut) {
    const verb = call.tool === "read_mind" ? "couldn't read it" : "nothing changed";
    return `${call.tool} ${mind}${section}: ${verb}: ${whyNot(call.mindProblem)}`;
  }
  // A write the Answer's stop cut short keeps what it wrote: the next turn is told its changes
  // and their fate, as of a write that finished, and that it didn't finish (#2834).
  const fate = change ? fateOf(change.proposals, states?.(change) ?? null) : "";
  const proposed = change
    ? `proposed ${counted(change.proposals, "change")}, ${fate}${detailsOf(change)}`
    : "";
  const unfinished = cut ? ", and it didn't finish" : "";
  switch (call.tool) {
    case "read_mind":
      return `read_mind ${mind}: read it`;
    case "create_mind":
      return change && change.proposals > 0
        ? `create_mind: made the Note ${mind} and ${proposed}${unfinished}`
        : `create_mind: made the Note ${mind}, empty${unfinished}`;
    case "add_to_mind":
      return `add_to_mind ${mind}: proposed ${counted(change?.proposals ?? 0, "new Block")}, ${fate}${change ? detailsOf(change) : ""}${unfinished}`;
    default:
      if (!change) return `${call.tool} ${mind}${section}: no change was needed`;
      return change.revised
        ? `${call.tool} ${mind}${section}: revised your own waiting text in place, and ${proposed}${unfinished}`
        : `${call.tool} ${mind}${section}: ${proposed}${unfinished}`;
  }
}

/** A call's line in the record; null for one with nothing to say (a note that a Connector needs signing in). */
function lineOf(call: AnswerToolCall, names: MindNames, states?: ChangeStates): string | null {
  const done = call.status === "done";
  switch (call.source) {
    case "minds":
      return mindLine(call, names, states);
    case "documents":
      if (call.tool === "calculate") {
        return `calculate: ${counted(call.resultCount ?? 0, "figure")} worked out`;
      }
      if (call.tool === "read_document") {
        const place = field(call, "pages")
          ? `pages ${field(call, "pages")}`
          : field(call, "passage")
            ? `around ${field(call, "passage")}`
            : "opening";
        return done
          ? `read_document ${quoted(field(call, "document"))} ${place}: ${counted(call.resultCount ?? 0, "Passage")}`
          : `read_document ${quoted(field(call, "document"))} ${place}: failed`;
      }
      return done
        ? `${call.tool} ${quoted(field(call, "query"))}: ${counted(call.resultCount ?? 0, "Passage")}`
        : `${call.tool} ${quoted(field(call, "query"))}: failed`;
    case "web":
      if (call.tool === "read_web_page") {
        const page = call.webPage;
        return page && "documentId" in page
          ? `read_web_page ${field(call, "url")}: saved as the Document ${quoted(page.name)}`
          : `read_web_page ${field(call, "url")}: couldn't be read`;
      }
      return `${call.tool} ${quoted(field(call, "query"))}: ${done ? "done" : "failed"}`;
    case "sources":
      return `${call.tool} ${quoted(field(call, "query"))}: ${done ? counted(call.resultCount ?? 0, "work") : "failed"}`;
    case "skill":
      if (call.tool === "run_skill_script") {
        return `run_skill_script ${field(call, "script")}: ${done ? "ran" : call.approval === "denied" ? "the User denied it" : "didn't run"}`;
      }
      return `${call.tool} ${quoted(field(call, "name") || field(call, "skill"))}: ${done ? "done" : "failed"}`;
    case "analysis":
      if (!call.analysis) return `${call.tool} ${quoted(field(call, "title"))}: didn't run`;
      if (!call.analysis.number || isUnrunAnalysisReason(call.analysis.reason)) return null;
      return `${call.tool} ${quoted(call.analysis.title)} (Analysis ${call.analysis.number}, over ${call.analysis.documents.map(quoted).join(", ") || "quoted numbers"}): ${call.analysis.end === "done" ? "done" : call.analysis.end}`;
    case "connector":
      if (call.signInRequired) return null;
      return `${call.tool} (the Connector ${quoted(call.connector?.name ?? "")}): ${
        done
          ? "done"
          : call.approval === "denied"
            ? "the User denied it, so it wasn't made"
            : "failed"
      }`;
    case "commands":
      return commandLine(call);
    case "asks":
      return askLine(call);
  }
}

function askLine(call: AnswerToolCall): string {
  const asked = call.asked;
  const question = quoted(asked?.question ?? field(call, "question"));
  const answer = asked?.answer;
  if (!answer) return `ask_user ${question}: not answered`;
  if (answer.skipped) return `ask_user ${question}: the User skipped it`;
  const chose = [
    ...answer.chosen.map(quoted),
    ...(answer.wrote === null ? [] : [`in their own words ${quoted(answer.wrote)}`]),
  ];
  return `ask_user ${question}: the User answered ${chose.join(" and ")}`;
}

function commandLine(call: AnswerToolCall): string {
  if (call.tool === COMMAND_TOOLS.list) {
    if (!call.found) return "list_commands: failed";
    const { kind, count, by } = call.found;
    const words = Object.entries(by).map(([what, value]) => `${what} ${quoted(value)}`);
    return `list_commands ${kind}s${words.length > 0 ? ` by ${words.join(", ")}` : ""}: found ${count}`;
  }
  const done = call.command;
  if (!done) {
    return `run_command ${field(call, "command")}: ${call.approval === "denied" ? "the User didn't allow it, so nothing changed" : "failed, so nothing changed"}`;
  }
  if (done.yours) {
    return `run_command ${done.command}: refused, since only the User changes it, so nothing changed`;
  }
  const items = done.items
    .map((item) =>
      item.renamed ? `${quoted(item.name)} to ${quoted(item.renamed)}` : quoted(item.name),
    )
    .join(", ");
  // Organize only proposes (#1569): its Folders are what it proposed, never where it filed.
  const organized = done.command === "documents.organize";
  const into =
    done.into && !organized ? ` into the ${done.into.kind} ${quoted(done.into.name)}` : "";
  // A Tag merge's pairs and Organize's Folders, when a call does more than one (#2252).
  const merges = done.merges?.length
    ? `; merged ${done.merges
        .map((pair) => `${quoted(pair.from)} into ${quoted(pair.into)}`)
        .join(", ")}; the merged Tags are in Recently deleted, where the User can restore them`
    : "";
  const folders = done.folders?.length
    ? `; proposed Folders for them: ${done.folders
        .map((folder) => `${quoted(folder.name)} for ${counted(folder.count, "item")}`)
        .join(
          ", ",
        )}; they wait in Suggested Folders for the User's Review, and nothing was filed or moved`
    : "";
  // Tag with AI only proposes too (#2339): its Tags wait, and none is on a Document.
  const tags =
    done.command !== "documents.tagWithAi"
      ? ""
      : done.tags?.length
        ? `; proposed Tags for them: ${done.tags
            .map((tag) => `${quoted(tag.name)} for ${counted(tag.count, "item")}`)
            .join(
              ", ",
            )}; they wait in Suggested Tags for the User's Review, and no Tag was added to any Document`
        : "; no Tag was proposed, and no Tag was added to any Document";
  const unsorted = done.unsorted ? `; ${counted(done.unsorted, "item")} not sorted` : "";
  const considered =
    done.considered !== undefined ? `; read ${counted(done.considered, "item")}` : "";
  const where = done.inOutputLocation === false ? "" : "the Output location, ";
  const file = done.file
    ? `, saved as ${quoted(done.file.name)} in ${where}${done.file.folder}${markingOf(done)}`
    : "";
  const setting = done.setting
    ? `${done.setting.name} changed from ${quoted(done.setting.from)} to ${quoted(done.setting.to)}`
    : "";
  const what =
    setting && done.items.length === 0
      ? setting
      : `${counted(done.items.length, "item")}${items ? ` (${items})` : ""}${into}${merges}${folders}${tags}${unsorted}${considered}${file}${setting && `, ${setting}`}`;
  const window = done.window
    ? done.window.running
      ? ", started in the window and still going on"
      : ", run in the window"
    : "";
  return `run_command ${done.command}: ${what}${window}`;
}

/** What a Word export did about marking the text IncarnaMind wrote, and why, as its result said. */
function markingOf(done: CommandDone): string {
  const { marking } = done;
  if (!marking) return "";
  const leaves =
    marking.choice === "mark"
      ? "the text IncarnaMind wrote is marked with comments"
      : "the text IncarnaMind wrote is left unmarked";
  switch (marking.how) {
    case "this-file":
      return `; ${leaves}, as the User's request named it for this file, their saved choice unchanged`;
    case "earlier":
      return `; ${leaves}, following the choice saved for Word exports`;
    case "default":
      return `; ${leaves}, using the default for Word exports; that choice is now saved`;
  }
}

export function toolRecordLines(
  calls: readonly AnswerToolCall[],
  names: MindNames,
  states?: ChangeStates,
): string[] {
  return calls.flatMap((call) => {
    const line = lineOf(call, names, states);
    // A name or a command's input can hold "</tool-record>": the record stays one block (#2423).
    return line ? [`- ${asData(line, ["tool-record"])}`] : [];
  });
}

const GONE = "but the Note is no longer there";
const WITH_ITS_ANSWER =
  "What the Tools of your Answer above really did, as IncarnaMind recorded it:";
const WITHOUT_ITS_ANSWER =
  "What the Tools of an earlier Answer of yours really did, as IncarnaMind recorded it:";

/**
 * The record of an earlier Answer's calls, as the message after it starts with; "" with none.
 * `cited`: how many Citations its reply holds, which the model reads as plain references.
 */
export function toolRecord(
  calls: readonly AnswerToolCall[],
  names: MindNames,
  cited = 0,
  states?: ChangeStates,
): string {
  const lines = [
    ...toolRecordLines(calls, names, states),
    ...(cited > 0
      ? [
          `- cite: ${counted(cited, "Citation")} in your reply; each reads as its source in brackets, like [Tides, p. 3]`,
        ]
      : []),
  ];
  if (lines.length === 0) return "";
  return ["<tool-record>", WITH_ITS_ANSWER, ...lines, "</tool-record>"].join("\n");
}

export const withoutItsAnswer = (record: string): string =>
  record.replace(WITH_ITS_ANSWER, WITHOUT_ITS_ANSWER);

export const RECORD_BLOCK = /<tool-record>[\s\S]*?<\/tool-record>/g;

/** A record's block, as a message holds it: what reads it for anything but the model leaves it out. */
export const TOOL_RECORD = /<tool-record>[\s\S]*?<\/tool-record>\s*/g;

/** Whether a record tells of changes to a Mind that is still there: the one thing worth keeping after its Answer's text. */
export const tellsOfChanges = (record: string): boolean =>
  record
    .split("\n")
    .some((line) => / proposed \d+ (?:changes?|new Blocks?)/.test(line) && !line.includes(GONE));
