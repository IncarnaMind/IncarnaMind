/**
 * IncarnaMind's own record of what an Answer's Tool calls did: what
 * each one changed, and in which Mind, or why it changed nothing. It is
 * written from the calls' cards, never from the model's words, so a later
 * Question in the conversation knows what really happened before (./context),
 * and a reply that claims a change no call made is asked again with it
 * (./claimedChanges). In English, as the rest of the instructions are.
 */
import { isUnrunAnalysisReason } from "../analysis/recorder";
import type { AnswerToolCall, MindChange } from "../api";
import { asData } from "../promptData";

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

/** A call's line in the record; null for one with nothing to say (a note that a Connector needs signing in). */
function lineOf(call: AnswerToolCall, _names: MindNames, _states?: ChangeStates): string | null {
  const done = call.status === "done";
  switch (call.source) {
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
    case "minds":
    case "commands":
    case "asks":
      return null;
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
