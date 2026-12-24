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
import { runWholeNoteCheck, wholeNoteCheckFailureMessage } from "../wholeNoteCheck";
import { type CallId, readCall } from "./call";
import { entriesAsText, noteEntries } from "./noteEntries";
import { renderScores, type ScoredNote, scoreNote } from "./score";

export interface MeetingTasksRun extends ScoredNote {
  minutes: number;
  lines: number;
  /** The whole Transcript came in the request; else the AI reads its file. */
  inRequest: boolean;
  requestBytes: number | null;
  modelRequests: number;
  model: string | null;
  toolCalls: string[];
  noteText: string;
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
  mode?: LiveConversationMode;
  timeoutMs: number;
  /** Press Check when the notes are in: without it they have no Citations. */
  checkAfter: boolean;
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
  await host.setOwnAiProgram(programId as unknown as AgentClientId, true);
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
  if (options.model && !pairing.requestModel) {
    errors.push(`${options.model} is not a model the program offers: its own default wrote these`);
  }
  const wireFrom = (await readJsonl<RawWireEntry>(wireOut)).length;
  const turn = await runMeetingNotesTurn({
    host,
    mindId: seeded.mindId,
    pairing,
    words: translate(call.lang, "meetings.foot.writeNotesRequest"),
    templateId: null,
    timeoutMs,
  });
  errors.push(...turn.errors);
  const wire = summarizeWire((await readJsonl<RawWireEntry>(wireOut)).slice(wireFrom));
  const trace = await readTraceDetails(options.runDataDir, turn.conversationId, turn.turnId);
  const prompt = trace.promptSent ?? wire.promptSent;

  const written = await host.readMindSnapshot(seeded.mindId);
  const accept = written && buildAcceptProposalsUpdate(written);
  if (accept) await host.applyMindUpdate(seeded.mindId, accept);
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
  return {
    model,
    note: {
      model,
      call: options.id,
      heldOn: new Date(turn.startedAtMs).toLocaleDateString("sv"),
      minutes: call.minutes,
      lines: call.lines.length,
      inRequest: prompt?.includes("<preloaded-transcript-data>") ?? false,
      requestBytes: prompt ? Buffer.byteLength(prompt, "utf8") : null,
      seconds: (turn.finishedAtMs - turn.startedAtMs) / 1000,
      modelRequests: wire.aiRequests,
      toolCalls: trace.toolCalls,
      checked,
      entries,
      noteText: entriesAsText(entries),
      errors,
    },
  };
}

export function renderMeetingTasksMarkdown(report: MeetingTasksReport): string {
  const out = [
    `# Tasks in meeting notes — ${report.title}`,
    "",
    `- Program: \`${report.program}\`${report.model ? ` (model: \`${report.model}\`)` : ""} · Dry run: ${report.dryRun ? "yes" : "no"}`,
    "- Each call holds 14 things the notes must have (12 as said, 2 that change later), 1 cancelled and 5 that are no task. A person must read every row that is not ok.",
    "",
    renderScores(report.notes.map(scoreNote)),
    "## Runs",
    "",
  ];
  for (const [index, run] of report.notes.entries()) {
    out.push(
      `### ${index + 1}. ${run.call}`,
      "",
      `${run.minutes} minutes, ${run.lines} lines; Transcript ${run.inRequest ? "in the request" : "read as a file"} (${((run.requestBytes ?? 0) / 1000).toFixed(1)} kB); ${run.model ?? "unknown model"}, ${run.seconds.toFixed(1)} s, ${run.modelRequests} model requests; tools: ${run.toolCalls.join(", ") || "none"}; errors: ${run.errors.join("; ") || "none"}`,
      "",
      "```text",
      run.noteText,
      "```",
      "",
    );
  }
  return out.join("\n");
}
