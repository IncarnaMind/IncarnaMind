import type { AgentClientId } from "../../../src/core";
import { translate } from "../../../src/shared/i18n";
import type { LiveProgramId } from "../fixtures";
import type { LiveConversationMode, LiveCoreHost } from "../hostTypes";
import {
  meetingNotesPairing,
  type RawWireEntry,
  readJsonl,
  readTraceDetails,
  runMeetingNotesTurn,
  summarizeWire,
} from "../meetingNotesTurn";
import { buildAcceptProposalsUpdate } from "../noteInspect";
import { extractWireToolText } from "../resultLimitProbeCases";
import { runWholeNoteCheck, wholeNoteCheckFailureMessage } from "../wholeNoteCheck";
import { type AfterAgain, afterAgain, editAsUser, isKept, type UsersEdits } from "./again";
import { type Call, type CallId, readCall } from "./call";
import { entriesAsText, noteEntries } from "./noteEntries";
import { renderScores, type ScoredNote, scoreNote, taskShape } from "./score";

export interface MeetingTasksRun extends ScoredNote {
  minutes: number;
  lines: number;
  /** The whole Transcript came in the request; else the AI reads its file. */
  inRequest: boolean;
  requestBytes: number | null;
  /** Read as a file: how many of its lines came back from the program's own reading. */
  linesRead: number | null;
  modelRequests: number;
  model: string | null;
  toolCalls: string[];
  noteText: string;
  /** Write notes pressed twice: the first notes, what the User did to them, and what became of it. */
  again?: { firstSeconds: number; firstNoteText: string; edits: UsersEdits; after: AfterAgain[] };
  errors: string[];
}

export interface MeetingTasksReport {
  program: LiveProgramId;
  title: string;
  model: string | null;
  dryRun: boolean;
  startedAt: string;
  notes: MeetingTasksRun[];
}

export interface MeetingTasksOptions {
  openHost: (call: CallId, run: number) => Promise<{ host: LiveCoreHost; runDataDir: string }>;
  calls: readonly CallId[];
  repeats: number;
  programId: LiveProgramId;
  programTitle: string;
  sealedCheck: boolean;
  dryRun: boolean;
  wireOut: string;
  model?: string;
  customAcpCommand?: string;
  mode?: LiveConversationMode;
  timeoutMs: number;
  /** Press Check when the notes are in: without it they have no Citations. */
  checkAfter: boolean;
  /** The User ticks two tasks and rewords a third, and presses Write notes again. */
  again: boolean;
  /** The Transcript is past the program's limit: `tsLoader.mjs` lowers it on the same argument. */
  transcriptAsFile: boolean;
}

/** The call's lines that any result of a tool carried to the AI. */
function linesReadOf(call: Call, wire: readonly RawWireEntry[]): number {
  const read = wire
    .flatMap((entry) => (entry.output ? [extractWireToolText(entry.output)] : []))
    .join("\n");
  return call.lines.filter((line) => read.includes(line.text)).length;
}

export async function runMeetingTasks(options: MeetingTasksOptions): Promise<MeetingTasksReport> {
  const startedAt = new Date().toISOString();
  const notes: MeetingTasksRun[] = [];
  let model: string | null = options.model ?? null;
  for (let run = 1; run <= options.repeats; run += 1) {
    for (const id of options.calls) {
      const { host, runDataDir } = await options.openHost(id, run);
      try {
        const done = await runCall({ ...options, host, runDataDir, id });
        model = done.model ?? model;
        notes.push(done.note);
      } finally {
        await host.close().catch(() => {});
      }
    }
  }
  return {
    program: options.programId,
    title: options.programTitle,
    model,
    dryRun: options.dryRun,
    startedAt,
    notes,
  };
}

async function runCall(
  options: MeetingTasksOptions & { host: LiveCoreHost; runDataDir: string; id: CallId },
): Promise<{ note: MeetingTasksRun; model: string | null }> {
  const { host, programId, wireOut, timeoutMs } = options;
  if (!host.seedStoppedMeeting) {
    throw new Error("--shapes meeting-tasks requires source mode (omit --app).");
  }
  const call = readCall(options.id);
  await host.setLanguage(call.lang);
  const folderId = await host.createFolder("Meetings");
  await host.setAgentsEnabled(true);
  if (programId === "custom-acp") {
    if (!options.customAcpCommand) throw new Error("custom-acp requires --command (or --dry-run).");
    await host.setCustomAcpCommand(options.customAcpCommand);
  } else {
    await host.setOwnAiProgram(programId as unknown as AgentClientId, true);
  }
  const seeded = await host.seedStoppedMeeting({ folderId, lines: [], spoken: call.lines });
  const saved = await host.readDocumentText(seeded.transcriptDocumentId);
  const savedText = saved.pages.map((page) => page.text).join("\n");
  const errors: string[] = [];
  const lost = call.lines.filter((line) => !savedText.includes(line.text)).length;
  if (lost > 0) errors.push(`${lost} spoken lines missing from the Transcript`);

  const choice = {
    ...(options.mode ? { mode: options.mode } : {}),
    ...(options.model ? { model: options.model } : {}),
  };
  const pairing = await meetingNotesPairing(host, seeded.mindId, programId, choice);
  const wireFrom = (await readJsonl<RawWireEntry>(wireOut)).length;
  const writeNotes = async () => {
    const written = await runMeetingNotesTurn({
      host,
      mindId: seeded.mindId,
      pairing,
      words: translate(call.lang, "meetings.foot.writeNotesRequest"),
      templateId: null,
      timeoutMs,
    });
    errors.push(...written.errors);
    const landed = await host.readMindSnapshot(seeded.mindId);
    const accept = landed && buildAcceptProposalsUpdate(landed);
    if (accept) await host.applyMindUpdate(seeded.mindId, accept);
    return written;
  };
  const turn = await writeNotes();
  const heldOn = new Date(turn.startedAtMs).toLocaleDateString("sv");
  const sent = (await readJsonl<RawWireEntry>(wireOut)).slice(wireFrom);
  const wire = summarizeWire(sent);
  const trace = await readTraceDetails(options.runDataDir, turn.conversationId, turn.turnId);
  const prompt = trace.promptSent ?? wire.promptSent;

  const secondsOf = (each: typeof turn) => (each.finishedAtMs - each.startedAtMs) / 1000;
  let seconds = secondsOf(turn);
  let first: Omit<NonNullable<MeetingTasksRun["again"]>, "after"> | null = null;
  if (options.again) {
    const before = await host.readMindSnapshot(seeded.mindId);
    const had = before ? noteEntries(before, seeded.transcriptDocumentId) : [];
    const edited = before && editAsUser(before, { call: options.id, heldOn, entries: had });
    if (edited) {
      await host.applyMindUpdate(seeded.mindId, edited.update);
      first = { firstSeconds: seconds, firstNoteText: entriesAsText(had), edits: edited.edits };
      seconds = secondsOf(await writeNotes());
    } else {
      errors.push(
        `No list in the first notes has three tasks of their own (they stand in: ${taskShape(had)}): not pressed again`,
      );
    }
  }
  let checked: ScoredNote["checked"] = null;
  if (options.checkAfter) {
    const from = Date.now();
    const outcome = await runWholeNoteCheck({
      host,
      mindId: seeded.mindId,
      programId,
      sealedCheck: options.sealedCheck,
      ...choice,
      timeoutMs,
    });
    checked = { seconds: (Date.now() - from) / 1000, ended: outcome.endStatus === "ended" };
    const failure = wholeNoteCheckFailureMessage(outcome);
    errors.push(...outcome.errors, ...(failure ? [failure] : []));
  }
  const snapshot = await host.readMindSnapshot(seeded.mindId);
  const entries = snapshot ? noteEntries(snapshot, seeded.transcriptDocumentId) : [];
  if (entries.length === 0) errors.push("Nothing was written into the Note.");
  const model = turn.model ?? pairing.requestModel ?? pairing.defaultModel ?? null;
  if (options.model && !pairing.requestModel && !model?.includes(options.model)) {
    errors.push(
      `${options.model} is not a model the program offers: ${model ?? "its own"} wrote these`,
    );
  }
  const inRequest = prompt?.includes("<preloaded-transcript-data>") ?? false;
  if (options.transcriptAsFile && inRequest) {
    errors.push("The Transcript went in the request, not as a file");
  }
  return {
    model,
    note: {
      model,
      call: options.id,
      heldOn,
      minutes: call.minutes,
      lines: call.lines.length,
      inRequest,
      requestBytes: prompt ? Buffer.byteLength(prompt, "utf8") : null,
      linesRead: inRequest ? null : linesReadOf(call, sent),
      seconds,
      modelRequests: wire.aiRequests,
      toolCalls: trace.toolCalls,
      checked,
      entries,
      noteText: entriesAsText(entries),
      ...(first && { again: { ...first, after: afterAgain(options.id, first.edits, entries) } }),
      errors,
    },
  };
}

function renderAgain(notes: readonly MeetingTasksRun[]): string[] {
  if (!notes.some((run) => run.again)) return [];
  return [
    "## Written again, after the User ticked two tasks and reworded one",
    "",
    "| | Call | The User | Task | Listed now |",
    "| --- | --- | --- | --- | --- |",
    ...notes.flatMap((run) =>
      (run.again?.after ?? []).map(
        (each) =>
          `| ${isKept(each) ? "ok" : "**look**"} | ${run.call} | ${each.did} | ${each.what} | ${
            each.places
              .map(({ text, box }) => `${{ done: "☑ ", open: "☐ ", none: "" }[box]}${text}`)
              .join(" ⏎ ")
              .replaceAll("|", "\\|") || "nowhere"
          } |`,
      ),
    ),
    "",
  ];
}

export function renderMeetingTasksMarkdown(report: MeetingTasksReport): string {
  const out = [
    `# Tasks in meeting notes — ${report.title}`,
    "",
    `- Program: \`${report.program}\`${report.model ? ` (model: \`${report.model}\`)` : ""} · Dry run: ${report.dryRun ? "yes" : "no"}`,
    "- Each call holds 14 things the notes must have (12 as said, 2 that change later), 1 cancelled and 5 that are no task. A person must read every row that is not ok.",
    "",
    renderScores(report.notes.map(scoreNote)),
    ...renderAgain(report.notes),
    "## Runs",
    "",
  ];
  for (const [index, run] of report.notes.entries()) {
    out.push(
      `### ${index + 1}. ${run.call}`,
      "",
      `${run.minutes} minutes, ${run.lines} lines; Transcript ${run.inRequest ? "in the request" : `read as a file, ${run.linesRead ?? 0} of its lines seen`} (${((run.requestBytes ?? 0) / 1000).toFixed(1)} kB); ${run.model ?? "unknown model"}, ${run.seconds.toFixed(1)} s, ${run.modelRequests} model requests; tools: ${run.toolCalls.join(", ") || "none"}; errors: ${run.errors.join("; ") || "none"}`,
      "",
      "```text",
      run.noteText,
      "```",
      "",
    );
  }
  return out.join("\n");
}
