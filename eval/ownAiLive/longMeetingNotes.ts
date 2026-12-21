/**
 * `long-meeting-notes` shape for `npm run eval:live:profile` (#4341): Write notes on a stopped
 * meeting of 10, 30 and 60 minutes of speech, pressed as the meeting's button presses it.
 *
 * Reports per length: seconds, requests to the model, reads of the Transcript, whether the
 * Transcript came in the request, whether any tool result came back cut, and which thirds of the
 * Transcript the notes cite, with the fact planted in each third. Dry-runs offline against the
 * stand-in in CI.
 */
import * as Y from "yjs";
import { TRANSCRIPT_DATA_TAG } from "../../src/core/agents/preloadedRequest";
import { eachCitation } from "../../src/core/answers/citedVersions";
import {
  type AgentClientId,
  MIND_CONTENT_FIELD,
  type MindContentSnapshot,
} from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import { type LiveProgramId, PROGRAM_SPECS } from "./fixtures";
import type { LiveConversationMode, LiveCoreHost } from "./hostTypes";
import { type LongMeetingTranscript, longMeetingTranscript } from "./longMeetingTranscript";
import {
  meetingNotesPairing,
  type RawWireEntry,
  readJsonl,
  readTraceDetails,
  runMeetingNotesTurn,
  summarizeWire,
  summarizeWireToolResults,
} from "./meetingNotesTurn";
import { inspectTemplateNote } from "./meetingTemplates";
import { buildAcceptProposalsUpdate } from "./noteInspect";
import { groundedFacts } from "./plantedFacts";
import {
  buildRequestProfile,
  type RequestProfile,
  renderPerRequestStretchTablesMarkdown,
  renderPerStretchSummaryMarkdown,
  type WireEvent,
} from "./stretches";

export const LONG_MEETING_MINUTES: readonly number[] = [10, 30, 60];

/** Tools that read the Transcript, as against the Note or the request. */
const READ_TOOLS = new Set(["read_passages", "search"]);

export interface LongMeetingFact {
  id: string;
  third: number;
  /** The notes say it, in its own words. */
  mentioned: boolean;
  /** A Citation in the notes quotes its line; on the conversation-files path, the notes do. */
  cited: boolean;
}

export interface LongMeetingRun {
  minutes: number;
  transcriptLines: number;
  transcriptWords: number;
  /** The saved Transcript's text, in UTF-8 bytes. */
  transcriptBytes: number;
  /** Lines spoken that the saved Transcript doesn't hold: a seeding fault when above 0. */
  missingLines: number;
  preloaded: boolean;
  requestBytes: number | null;
  preloadedBytes: number | null;
  seconds: number;
  modelRequests: number;
  readCalls: number;
  toolCalls: Record<string, number>;
  toolResultsSeen: number;
  toolResultsCut: number;
  citations: number;
  /** Citations of the Transcript (planted facts stated, on the conversation-files path) by third. */
  citationsByThird: [number, number, number];
  /** Citations whose quote matches no single third. */
  unplacedCitations: number;
  citesLastThird: boolean;
  facts: LongMeetingFact[];
  profile?: RequestProfile;
  errors: string[];
}

export interface LongMeetingNotesReport {
  program: LiveProgramId;
  title: string;
  model: string | null;
  mode: LiveConversationMode | null;
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  runs: LongMeetingRun[];
}

/** On the conversation-files path, the planted facts the Note states, each as its line (#4392). */
function statedFacts(blocks: readonly string[], transcript: LongMeetingTranscript): number[][] {
  const stated = groundedFacts(blocks, transcript.facts);
  return transcript.facts.filter((_, index) => stated.includes(index)).map((f) => [f.lineIndex]);
}

const normalized = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .replace(/^["“”'‘’\s]+|["“”'‘’.!?。！？\s]+$/gu, "")
    .toLowerCase();

/** Where each Citation of the Transcript in the Note quotes from, by line. */
function citedLines(
  snapshot: MindContentSnapshot,
  transcriptDocumentId: string,
  transcript: LongMeetingTranscript,
): number[][] {
  const lines = transcript.lines.map(normalized);
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, snapshot.state);
    const placed: number[][] = [];
    eachCitation(doc.getXmlFragment(MIND_CONTENT_FIELD), (citation) => {
      if (citation.documentId !== transcriptDocumentId) return;
      const quote = typeof citation.quote === "string" ? normalized(citation.quote) : "";
      placed.push(
        quote
          ? lines.flatMap((line, index) =>
              line.includes(quote) || quote.includes(line) ? [index] : [],
            )
          : [],
      );
    });
    return placed;
  } finally {
    doc.destroy();
  }
}

function preloadedPart(prompt: string | null): string | null {
  const match = prompt?.match(
    new RegExp(`<${TRANSCRIPT_DATA_TAG}>\\n([\\s\\S]*?)\\n</${TRANSCRIPT_DATA_TAG}>`),
  );
  return match?.[1] ?? null;
}

/**
 * `openHost`: a fresh core for each run, as the stand-in speech engine says its lines in turn for
 * as long as it lives; `run` counts the runs from 1, so a length asked twice gets folders of its own.
 */
export async function runLongMeetingNotes(options: {
  openHost: (minutes: number, run: number) => Promise<{ host: LiveCoreHost; runDataDir: string }>;
  programId: LiveProgramId;
  programTitle: string;
  dryRun: boolean;
  wireOut: string;
  minutes?: readonly number[];
  customAcpCommand?: string;
  model?: string;
  mode?: LiveConversationMode;
  timeoutMs: number;
  conversationFiles?: boolean;
}): Promise<LongMeetingNotesReport> {
  const { programId } = options;
  const startedAt = new Date().toISOString();
  let model: string | null = options.model ?? null;
  const runs: LongMeetingRun[] = [];
  for (const [index, minutes] of (options.minutes ?? LONG_MEETING_MINUTES).entries()) {
    const { host, runDataDir } = await options.openHost(minutes, index + 1);
    try {
      const run = await runOneLength({ ...options, host, runDataDir, minutes });
      model = run.model ?? model;
      runs.push(run.run);
    } finally {
      await host.close().catch(() => {});
    }
  }
  return {
    program: programId,
    title: options.programTitle,
    model,
    mode: options.mode ?? null,
    dryRun: options.dryRun,
    startedAt,
    finishedAt: new Date().toISOString(),
    runs,
  };
}

async function runOneLength(options: {
  host: LiveCoreHost;
  runDataDir: string;
  minutes: number;
  programId: LiveProgramId;
  wireOut: string;
  customAcpCommand?: string;
  model?: string;
  mode?: LiveConversationMode;
  timeoutMs: number;
  conversationFiles?: boolean;
}): Promise<{ run: LongMeetingRun; model: string | null }> {
  const { host, runDataDir, minutes, programId, wireOut, timeoutMs } = options;
  if (!host.seedStoppedMeeting) {
    throw new Error("--shapes long-meeting-notes requires source mode (omit --app).");
  }
  const folderId = await host.createFolder("Long Meeting Notes Eval");
  await host.setAgentsEnabled(true);
  if (programId === "custom-acp") {
    if (!options.customAcpCommand) throw new Error("custom-acp requires --command (or --dry-run).");
    await host.setCustomAcpCommand(options.customAcpCommand);
  } else {
    await host.setOwnAiProgram(programId as unknown as AgentClientId, true);
  }
  const words = translate("en", "meetings.foot.writeNotesRequest");
  const isAcp = programId === "custom-acp" || PROGRAM_SPECS[programId].acpArgs.length > 0;
  let modelUsed: string | null = null;
  const transcript = longMeetingTranscript(minutes);
  const seeded = await host.seedStoppedMeeting({
    folderId,
    lines: transcript.me,
    theirLines: transcript.them,
    inTurn: true,
  });
  const saved = await host.readDocumentText(seeded.transcriptDocumentId);
  const savedText = saved.pages.map((page) => page.text).join("\n");
  const errors: string[] = [];
  const missingLines = transcript.lines.filter((line) => !savedText.includes(line)).length;
  if (missingLines > 0) errors.push(`${missingLines} spoken lines missing from the Transcript`);

  const pairing = await meetingNotesPairing(host, seeded.mindId, programId, {
    ...(options.mode ? { mode: options.mode } : {}),
    ...(options.model ? { model: options.model } : {}),
  });
  if (pairing.requestModel) modelUsed = pairing.requestModel;
  else if (pairing.defaultModel) modelUsed ??= pairing.defaultModel;

  const wireStartIdx = (await readJsonl<RawWireEntry>(wireOut)).length;
  const turn = await runMeetingNotesTurn({
    host,
    mindId: seeded.mindId,
    pairing,
    words,
    templateId: null,
    timeoutMs,
  });
  if (turn.model) modelUsed = turn.model;
  errors.push(...turn.errors);

  let snapshot = await host.readMindSnapshot(seeded.mindId);
  const accept = snapshot ? buildAcceptProposalsUpdate(snapshot) : null;
  if (accept) {
    await host.applyMindUpdate(seeded.mindId, accept);
    snapshot = await host.readMindSnapshot(seeded.mindId);
  }
  const inspected = snapshot ? inspectTemplateNote(snapshot) : null;
  const noteText = inspected ? inspected.allText.toLowerCase() : "";
  const placed = !snapshot
    ? []
    : options.conversationFiles
      ? statedFacts(inspected?.nonHeadingBlocks ?? [], transcript)
      : citedLines(snapshot, seeded.transcriptDocumentId, transcript);
  const thirdOf = (index: number) => Math.min(2, Math.floor((index * 3) / transcript.lines.length));
  const citationsByThird: [number, number, number] = [0, 0, 0];
  let unplacedCitations = 0;
  for (const matches of placed) {
    const thirds = new Set(matches.map(thirdOf));
    const [only] = thirds;
    if (thirds.size === 1 && only !== undefined) citationsByThird[only as 0 | 1 | 2] += 1;
    else unplacedCitations += 1;
  }
  if (placed.length === 0) {
    errors.push(
      options.conversationFiles
        ? "No fact of the Transcript written into the Note."
        : "No Citations of the Transcript written into the Note.",
    );
  }

  const allWire = await readJsonl<RawWireEntry>(wireOut);
  const turnWire = allWire.slice(wireStartIdx);
  const trace = await readTraceDetails(runDataDir, turn.conversationId, turn.turnId);
  const prompt = trace.promptSent ?? summarizeWire(turnWire).promptSent;
  const preloaded = preloadedPart(prompt);
  const toolCalls: Record<string, number> = {};
  for (const name of trace.toolCalls) toolCalls[name] = (toolCalls[name] ?? 0) + 1;
  const toolResults = summarizeWireToolResults(turnWire);
  if (toolResults.cut > 0) errors.push(`${toolResults.cut} tool results came back cut`);
  const profile = isAcp
    ? buildRequestProfile({
        repeat: 1,
        mode: "note",
        lang: "en",
        shape: "long-meeting-notes",
        label: `${minutes}-minute meeting`,
        startedAtMs: turn.startedAtMs,
        finishedAtMs: turn.finishedAtMs,
        firstWordsMs: turn.firstWordsMs,
        firstDraftMs: turn.firstDraftMs,
        landedResultMs: turn.landedResultMs,
        wireEvents: (turnWire as unknown as WireEvent[]).filter(
          (ev) => ev.mode === "note" && ev.tsMs <= turn.finishedAtMs + 50,
        ),
        traceEvents: trace.traceEvents,
        noteSummary: placed.length > 0 ? "yes" : "no",
        checkCounts: null,
        errors,
      })
    : undefined;

  const run: LongMeetingRun = {
    minutes,
    transcriptLines: transcript.lines.length,
    transcriptWords: transcript.words,
    transcriptBytes: Buffer.byteLength(savedText, "utf8"),
    missingLines,
    preloaded: preloaded !== null,
    requestBytes: prompt ? Buffer.byteLength(prompt, "utf8") : null,
    preloadedBytes: preloaded ? Buffer.byteLength(preloaded, "utf8") : null,
    seconds: Math.round((turn.finishedAtMs - turn.startedAtMs) / 10) / 100,
    modelRequests: profile?.totals.modelTurns ?? summarizeWire(turnWire).aiRequests,
    readCalls: trace.toolCalls.filter((name) => READ_TOOLS.has(name)).length,
    toolCalls,
    toolResultsSeen: toolResults.seen,
    toolResultsCut: toolResults.cut,
    citations: placed.length,
    citationsByThird,
    unplacedCitations,
    citesLastThird: citationsByThird[2] > 0,
    facts: transcript.facts.map((fact) => ({
      id: fact.id,
      third: fact.third,
      mentioned: fact.keyPhrases.some((phrase) => noteText.includes(phrase.toLowerCase())),
      cited: placed.some((matches) => matches.length === 1 && matches[0] === fact.lineIndex),
    })),
    ...(profile && { profile }),
    errors,
  };
  return { run, model: modelUsed };
}

export function renderLongMeetingNotesMarkdown(report: LongMeetingNotesReport): string {
  const yn = (value: boolean) => (value ? "yes" : "no");
  const kb = (bytes: number | null) => (bytes === null ? "—" : `${(bytes / 1000).toFixed(1)} kB`);
  const lines: string[] = [
    `# Long meeting notes — ${report.title}`,
    "",
    `- Program: \`${report.program}\`${report.model ? ` (model: \`${report.model}\`)` : ""}`,
    `- Mode: ${report.mode ?? "default"} · Dry-run: ${report.dryRun ? "yes" : "no"}`,
    "- Speech: the User and three people on the call, about 145 words a minute; one fact planted mid-way through each third. Time stamps run at a second a line.",
    "",
    "| Meeting | Lines / words | Transcript | In the request | Request | Seconds | Model requests | Reads | Tool results cut | Citations by third | Cites last third | Facts mentioned (cited) | Errors |",
    "| --- | ---: | ---: | --- | ---: | ---: | ---: | ---: | --- | --- | --- | --- | --- |",
  ];
  for (const run of report.runs) {
    const thirds = `${run.citationsByThird.join(" / ")}${run.unplacedCitations > 0 ? ` (+${run.unplacedCitations} unplaced)` : ""}`;
    const facts = run.facts
      .map((fact) => `${fact.third + 1}: ${yn(fact.mentioned)} (${yn(fact.cited)})`)
      .join(", ");
    lines.push(
      `| ${run.minutes} min | ${run.transcriptLines} / ${run.transcriptWords} | ${kb(run.transcriptBytes)} | ${run.preloaded ? `yes, ${kb(run.preloadedBytes)}` : "no"} | ${kb(run.requestBytes)} | ${run.seconds.toFixed(2)} | ${run.modelRequests} | ${run.readCalls} | ${run.toolResultsCut} of ${run.toolResultsSeen} | ${thirds} | ${yn(run.citesLastThird)} | ${facts} | ${run.errors.join("; ") || "none"} |`,
    );
  }
  lines.push("", "## Tool calls", "");
  for (const run of report.runs) {
    const calls = Object.entries(run.toolCalls)
      .map(([name, count]) => `${name} ×${count}`)
      .join(", ");
    lines.push(`- ${run.minutes} min: ${calls || "none"}`);
  }
  const profiles = report.runs
    .map((run) => run.profile)
    .filter((profile): profile is RequestProfile => profile !== undefined);
  if (profiles.length > 0) {
    lines.push(
      ...renderPerStretchSummaryMarkdown(profiles),
      ...renderPerRequestStretchTablesMarkdown(profiles, { showModePrefix: false }),
    );
  }
  return `${lines.join("\n")}\n`;
}
