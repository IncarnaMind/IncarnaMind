/**
 * `check-one` shape for `npm run eval:live:profile` (#4265):
 *
 * Seeds a Library (two Folders: Note's Folder + outside Archive Folder) and a 30-sentence Note
 * containing cited sentences, uncited sentences, a wording-mismatch sentence, a sentence whose
 * support lives in the outside Archive Folder, an opinion sentence, and a 30th sentence left
 * unchecked. Runs the whole-Note check as the Check button does (`core.checkItem`), then runs all
 * four single-sentence card actions (`core.checkSentences`): Check now, Search all Documents,
 * Check anyway on the opinion, and re-check after Use the Document's wording.
 */
import { randomUUID } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getSchema, type JSONContent } from "@tiptap/core";
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import {
  type AgentClientId,
  CLAIM_CHECK_MARK,
  type ClaimCheckAttributes,
  type ClaimCheckPart,
  type Document,
  MIND_CONTENT_FIELD,
  type MindContentSnapshot,
  type NoteAnswer,
  type NoteQuestion,
  type NoteTurnEvent,
  type OwnAiCheckEnd,
} from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { writeOpinionSentences } from "../../src/shared/opinions";
import {
  formatToolCounts,
  gradeNoteTruth,
  type NoteTruthGrade,
  type NoteTruthItem,
  readCheckTraceMetrics,
  startMarkLandingTracker,
} from "./checkMarkMetrics";
import { CHECK_ONE_ARCHIVE_DOC, type FixtureDocument, type LiveProgramId } from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  pressNoteCheck,
  toNoteMode,
} from "./hostTypes";
import { inspectNoteSnapshot } from "./noteInspect";
import {
  buildRequestProfile,
  type RequestProfile,
  renderPerRequestStretchTablesMarkdown,
  renderPerStretchSummaryMarkdown,
  type TraceEvent,
  type WireEvent,
} from "./stretches";

const mindSchema = getSchema(noteExtensions());

const OPERATIONS_DOC: FixtureDocument = {
  filename: "Northwind-Operations-Log.md",
  content: [
    "# Northwind Logistics — Q3 2026 Operations Log",
    "",
    "Northwind dispatched 18,450 intermodal shipments during Q3 2026.",
    "Average customs clearance time at Rotterdam fell to 3.4 hours in Q3 2026.",
    "Seattle warehouse utilization averaged 88.5% across July, August, and September 2026.",
    "Singapore berth turnaround averaged 11.2 hours per vessel call in Q3 2026.",
    "Northwind added 140 electric delivery vans to its European fleet in August 2026.",
    "Fuel surcharges contributed $4.1 million to Q3 2026 operating revenue.",
    "Cargo claims as a share of total freight value dropped to 0.18% in Q3 2026.",
    "Cross-border rail volume grew 9.3% year over year to 4,210 containers.",
    "Temperature excursions in cold-chain shipments remained below 0.05% for the quarter.",
    "Northwind renewed 27 enterprise logistics contracts covering $31.4 million in annual volume.",
    "Overtime labor hours across all three hubs declined 6.2% compared with Q2 2026.",
    "Automated sortation lanes in Seattle processed 42,000 parcels per day in Q3 2026.",
    "Port drayage costs in Singapore averaged $215 per container during Q3 2026.",
    "Northwind maintained 99.4% EDI tracking availability across partner carriers in Q3 2026.",
    "Quarterly capital expenditure totaled $6.8 million, mainly for refrigeration retrofits.",
    "Cash and short-term investments stood at $24.5 million at September 30, 2026.",
    "Accounts receivable days sales outstanding improved to 34 days in Q3 2026.",
    "Employee safety incident rate improved to 0.9 recordable incidents per 200,000 hours.",
    "Training completion across warehouse supervisors reached 97.5% in Q3 2026.",
    "Third-party brokerage revenue reached $7.3 million during Q3 2026.",
  ].join("\n"),
};

interface SeedSentence {
  text: string;
  citeQuery?: { docFilename: string; quote: string };
}

const WORDING_ORIGINAL =
  "Cold-chain freight accounted for $19.1 million of total quarterly revenue.";
const WORDING_FIXED = "Cold-chain freight accounted for $19.6 million of total quarterly revenue.";
const OUTSIDE_SENTENCE =
  "Northwind opened its Yokohama cold-storage depot on March 12, 2025 with 640 pallet bays.";
const OPINION_SENTENCE =
  "Northwind's Seattle team deserves special credit for how smoothly the quarter ran.";
const UNCHECKED_SENTENCE =
  "Fleet on-time delivery stood at 96.7% across all three hubs during Q3 2026.";

const SEED_SENTENCES: readonly SeedSentence[] = [
  // 1-10: Cited factual sentences (backed by Folder A Documents)
  {
    text: "Northwind Logistics reported Q3 2026 revenue of $48.2 million, up 11.5% year over year.",
    citeQuery: {
      docFilename: "Northwind-Q3-2026-Results.md",
      quote:
        "Northwind Logistics reported Q3 2026 revenue of $48.2 million, up 11.5% year over year.",
    },
  },
  {
    text: "Operating margin in Q3 2026 reached 18.4%, compared with 16.0% in Q3 2025.",
    citeQuery: {
      docFilename: "Northwind-Q3-2026-Results.md",
      quote: "Operating margin in Q3 2026 reached 18.4%, compared with 16.0% in Q3 2025.",
    },
  },
  {
    text: "Northwind operates 3 regional hubs in Seattle, Rotterdam, and Singapore with 1,420 total staff.",
    citeQuery: {
      docFilename: "Northwind-Facilities-Summary.md",
      quote:
        "Northwind operates 3 regional hubs in Seattle, Rotterdam, and Singapore with 1,420 total staff.",
    },
  },
  {
    text: "The Rotterdam hub completed its solar roof upgrade on August 14, 2026, cutting electricity use by 22%.",
    citeQuery: {
      docFilename: "Northwind-Facilities-Summary.md",
      quote:
        "The Rotterdam hub completed its solar roof upgrade on August 14, 2026, cutting electricity use by 22%.",
    },
  },
  {
    text: "Northwind dispatched 18,450 intermodal shipments during Q3 2026.",
    citeQuery: {
      docFilename: "Northwind-Operations-Log.md",
      quote: "Northwind dispatched 18,450 intermodal shipments during Q3 2026.",
    },
  },
  {
    text: "Average customs clearance time at Rotterdam fell to 3.4 hours in Q3 2026.",
    citeQuery: {
      docFilename: "Northwind-Operations-Log.md",
      quote: "Average customs clearance time at Rotterdam fell to 3.4 hours in Q3 2026.",
    },
  },
  {
    text: "Seattle warehouse utilization averaged 88.5% across July, August, and September 2026.",
    citeQuery: {
      docFilename: "Northwind-Operations-Log.md",
      quote:
        "Seattle warehouse utilization averaged 88.5% across July, August, and September 2026.",
    },
  },
  {
    text: "Singapore berth turnaround averaged 11.2 hours per vessel call in Q3 2026.",
    citeQuery: {
      docFilename: "Northwind-Operations-Log.md",
      quote: "Singapore berth turnaround averaged 11.2 hours per vessel call in Q3 2026.",
    },
  },
  {
    text: "Northwind added 140 electric delivery vans to its European fleet in August 2026.",
    citeQuery: {
      docFilename: "Northwind-Operations-Log.md",
      quote: "Northwind added 140 electric delivery vans to its European fleet in August 2026.",
    },
  },
  {
    text: "Fuel surcharges contributed $4.1 million to Q3 2026 operating revenue.",
    citeQuery: {
      docFilename: "Northwind-Operations-Log.md",
      quote: "Fuel surcharges contributed $4.1 million to Q3 2026 operating revenue.",
    },
  },
  // 11-26: Uncited factual sentences (backed by Folder A Documents)
  { text: "Cargo claims as a share of total freight value dropped to 0.18% in Q3 2026." },
  { text: "Cross-border rail volume grew 9.3% year over year to 4,210 containers." },
  { text: "Temperature excursions in cold-chain shipments remained below 0.05% for the quarter." },
  {
    text: "Northwind renewed 27 enterprise logistics contracts covering $31.4 million in annual volume.",
  },
  { text: "Overtime labor hours across all three hubs declined 6.2% compared with Q2 2026." },
  { text: "Automated sortation lanes in Seattle processed 42,000 parcels per day in Q3 2026." },
  { text: "Port drayage costs in Singapore averaged $215 per container during Q3 2026." },
  {
    text: "Northwind maintained 99.4% EDI tracking availability across partner carriers in Q3 2026.",
  },
  {
    text: "Quarterly capital expenditure totaled $6.8 million, mainly for refrigeration retrofits.",
  },
  { text: "Cash and short-term investments stood at $24.5 million at September 30, 2026." },
  { text: "Accounts receivable days sales outstanding improved to 34 days in Q3 2026." },
  { text: "Employee safety incident rate improved to 0.9 recordable incidents per 200,000 hours." },
  { text: "Training completion across warehouse supervisors reached 97.5% in Q3 2026." },
  { text: "Third-party brokerage revenue reached $7.3 million during Q3 2026." },
  { text: "Q3 2026 revenue reached $48.2 million with an 11.5% annual increase." },
  { text: "The Rotterdam solar roof upgrade reduced electricity consumption by 22%." },
  // 27: Wording mismatch (fixed in Step 5 via Use the Document's wording)
  { text: WORDING_ORIGINAL },
  // 28: Support lives in Folder B (Northwind-Archive-Annex.md), outside the Note's Folder A
  { text: OUTSIDE_SENTENCE },
  // 29: Opinion sentence (checked via Check anyway in Step 4)
  { text: OPINION_SENTENCE },
  // 30: Checked via Check now after being left unchecked in Step 2
  { text: UNCHECKED_SENTENCE },
];

const WORDING_INDEX = 26;
const OUTSIDE_INDEX = 27;
const OPINION_INDEX = 28;
const UNCHECKED_INDEX = 29;

export interface CheckOneAskRecord {
  id: string;
  action: string;
  answers: readonly string[];
  chosen: string | null;
}

export interface CheckOneTurnSnapshot {
  conversationId: string;
  turnId: string;
  state: NoteTurnEvent["state"];
  problem: string | null;
  doing: string | null;
  replyExcerpt: string;
  waitingQuestions: { id: string; action: string; answers: readonly string[] }[];
}

export interface CheckOneDiagnostics {
  lastTurn: CheckOneTurnSnapshot | null;
  asks: CheckOneAskRecord[];
  wireLog: string[];
}

export interface CheckOneWholeMetrics {
  firstMarkMs: number | null;
  longestGapMs: number;
  totalMs: number;
  requestsByTool: Record<string, number>;
  firstDrawSentences: number | null;
  firstDrawBytes: number | null;
  firstDrawWireBytes: number | null;
  right: number;
  wrong: number;
  neverReported: number;
  truth: NoteTruthGrade;
}

export interface CheckOneStepReport {
  id: "whole-note" | "check-now" | "search-all" | "check-anyway" | "use-wording";
  label: string;
  sentence: string | null;
  wallSec: number;
  mark: string;
  markDetails: Record<string, unknown>;
  aiRequests: number;
  tokensIn: number | null;
  tokensOut: number | null;
  prompt: {
    systemPrompt: string | null;
    userPrompt: string | null;
    checkTaskSentences: { n: number; text: string }[] | null;
    checkTaskHowTail: string | null;
  } | null;
  profile?: RequestProfile;
  wholeMetrics?: CheckOneWholeMetrics;
  errors: string[];
  diagnostics?: CheckOneDiagnostics;
}

export interface CheckOneReport {
  program: LiveProgramId;
  title: string;
  host: "source" | "app";
  dryRun: boolean;
  mode?: LiveConversationMode;
  firstDraw?: number;
  firstDrawFirstSessionOnly?: boolean;
  repeat?: number;
  startedAt: string;
  finishedAt: string;
  noteSentenceCount: number;
  steps: CheckOneStepReport[];
}

export interface RawWireEntry {
  tsMs?: number;
  /** One program the app started, which is one session. */
  pid?: number | null;
  model?: string | null;
  kind?: string;
  method?: string;
  id?: string | number | null;
  args?: string[];
  text?: string;
  prompt?: string;
  promptText?: string;
  messageId?: string | null;
  numTurns?: number | null;
  usage?: Record<string, unknown> | null;
  modelUsage?: Record<string, unknown> | null;
  toolName?: string;
  status?: string;
  error?: unknown;
}

export const CANCEL_GRACE_MS = 15_000;

export function chooseAllowOnce(question: NoteQuestion): NoteAnswer {
  if (question.answers.includes("once")) return "once";
  return question.answers[0] ?? "once";
}

export function waitWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<{ status: "resolved"; value: T } | { status: "timeout" }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.then((value) => ({ status: "resolved" as const, value })),
    new Promise<{ status: "timeout" }>((resolve) => {
      timer = setTimeout(() => resolve({ status: "timeout" }), timeoutMs);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

export function snapshotTurn(ev: NoteTurnEvent): CheckOneTurnSnapshot {
  const doing = ev.doing
    ? `${ev.doing.kind}${ev.doing.kind === "call" ? `:${ev.doing.tool}` : ""}`
    : null;
  return {
    conversationId: ev.conversationId,
    turnId: ev.turnId,
    state: ev.state,
    problem: ev.problem ?? null,
    doing,
    replyExcerpt: ev.reply.trim().slice(0, 240),
    waitingQuestions: ev.questions.map((q) => ({
      id: q.id,
      action: `${q.action.kind}${q.action.value ? `:${q.action.value}` : ""}`,
      answers: q.answers,
    })),
  };
}

export function formatWireLog(entries: readonly RawWireEntry[], t0: number): string[] {
  return entries.slice(-60).map((entry) => {
    const dt =
      typeof entry.tsMs === "number" ? `+${((entry.tsMs - t0) / 1000).toFixed(2)}s` : "+?s";
    const parts = [dt, entry.kind ?? "event"];
    if (entry.method) parts.push(`method=${entry.method}`);
    if (entry.toolName) parts.push(`tool=${entry.toolName}`);
    if (entry.status) parts.push(`status=${entry.status}`);
    if (entry.args && entry.args.length > 0)
      parts.push(`args=${entry.args.join(" ").slice(0, 120)}`);
    if (entry.error !== undefined) parts.push(`error=${JSON.stringify(entry.error).slice(0, 160)}`);
    if (entry.text) parts.push(`text=${entry.text.replace(/\s+/g, " ").slice(0, 120)}`);
    return parts.join(" ");
  });
}

export const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function readTraceEventsForTurn(
  runDataDir: string,
  conversationId: string | null,
  turnId: string | null,
): Promise<TraceEvent[]> {
  if (!conversationId || !turnId) return [];
  const tracePath = join(runDataDir, "request-traces", conversationId, `${turnId}.jsonl`);
  let events: TraceEvent[] = [];
  for (let attempt = 0; attempt < 15; attempt += 1) {
    let raw: string;
    try {
      raw = await readFile(tracePath, "utf8");
    } catch {
      raw = "";
    }
    events = [];
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        events.push(JSON.parse(trimmed) as TraceEvent);
      } catch {
        // ignore partial lines
      }
    }
    if (events.some((ev) => ev.event === "end")) break;
    await delay(25);
  }
  return events;
}

export async function readWireLines(filePath: string): Promise<RawWireEntry[]> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch {
    return [];
  }
  const out: RawWireEntry[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed) as RawWireEntry);
    } catch {
      // ignore partial lines
    }
  }
  return out;
}

function isCheckRunSpawn(entry: RawWireEntry): boolean {
  if (entry.kind !== "proc.spawn" || !Array.isArray(entry.args)) return false;
  return !entry.args.includes("--version") && !entry.args.includes("auth");
}

export function sumTokensFromWire(entries: readonly RawWireEntry[]): {
  aiRequests: number;
  tokensIn: number | null;
  tokensOut: number | null;
  systemPrompt: string | null;
  userPrompt: string | null;
} {
  const assistantIds = new Set<string>();
  let assistantAnon = 0;
  let resultTurns = 0;
  let codexTurns = 0;
  let acpPrompts = 0;
  let checkSpawns = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let hasTokens = false;
  let systemPrompt: string | null = null;
  let userPrompt: string | null = null;

  const addUsage = (usage: Record<string, unknown> | null | undefined) => {
    if (!usage) return;
    const input =
      (typeof usage.input_tokens === "number" ? usage.input_tokens : 0) +
      (typeof usage.cache_creation_input_tokens === "number"
        ? usage.cache_creation_input_tokens
        : 0) +
      (typeof usage.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : 0);
    const output = typeof usage.output_tokens === "number" ? usage.output_tokens : 0;
    if (typeof usage.input_tokens === "number" || typeof usage.output_tokens === "number") {
      tokensIn += input;
      tokensOut += output;
      hasTokens = true;
    }
  };

  // A check's program is ended at its last report, before it says what it used in all (#4036):
  // Claude Code's messages each said their input, and only the beginning of their output; Codex
  // said nothing.
  const saysAtEnd = (entry: RawWireEntry) => entry.kind === "claude.result" && !!entry.usage;
  const saidAtEnd = new Set(entries.filter(saysAtEnd).map(({ pid }) => pid));
  const cutShort = new Map<string, RawWireEntry>();
  let codexRuns = 0;
  for (const entry of entries) {
    if (isCheckRunSpawn(entry)) {
      checkSpawns += 1;
      if (entry.args?.includes("exec")) codexRuns += 1;
    }
    if (entry.kind === "proc.systemPrompt" && typeof entry.text === "string" && !systemPrompt) {
      systemPrompt = entry.text;
    }
    if (entry.kind === "claude.user" && typeof entry.prompt === "string" && !userPrompt) {
      userPrompt = entry.prompt;
    }
    if (
      entry.kind === "request:session/prompt" &&
      typeof entry.promptText === "string" &&
      !userPrompt
    ) {
      userPrompt = entry.promptText;
    }
    if (entry.kind === "request:session/prompt") acpPrompts += 1;
    if (entry.kind === "claude.assistant") {
      if (typeof entry.messageId === "string" && entry.messageId) {
        assistantIds.add(entry.messageId);
      } else {
        assistantAnon += 1;
      }
      if (entry.usage && !saidAtEnd.has(entry.pid)) {
        cutShort.set(`${entry.pid} ${entry.messageId ?? assistantAnon}`, entry);
      }
    }
    if (entry.kind === "claude.result") {
      if (typeof entry.numTurns === "number") resultTurns += entry.numTurns;
      addUsage(entry.usage);
    }
    if (entry.kind === "codex.turn") {
      codexTurns += 1;
      addUsage(entry.usage);
    }
  }
  for (const { usage } of cutShort.values()) addUsage(usage);
  const allSaid = hasTokens && codexTurns >= codexRuns;

  const aiRequests =
    resultTurns > 0 && cutShort.size === 0
      ? resultTurns
      : assistantIds.size + assistantAnon > 0
        ? assistantIds.size + assistantAnon
        : codexTurns + codexRuns > 0
          ? Math.max(codexTurns, codexRuns)
          : acpPrompts > 0
            ? acpPrompts
            : checkSpawns;

  return {
    aiRequests,
    tokensIn: allSaid ? tokensIn : null,
    tokensOut: allSaid && cutShort.size === 0 ? tokensOut : null,
    systemPrompt,
    userPrompt,
  };
}

async function collectJsonlFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await collectJsonlFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      out.push(full);
    }
  }
  return out;
}

export async function readLatestCheckTracePrompt(
  runDataDir: string,
  sinceIso: string,
): Promise<{
  sentences: { n: number; text: string }[] | null;
  howTail: string | null;
  modelRequests: number;
  searchCalls: number;
  readPassagesCalls: number;
}> {
  const root = join(runDataDir, "request-traces");
  let sentences: { n: number; text: string }[] | null = null;
  let howTail: string | null = null;
  let modelRequests = 0;
  let searchCalls = 0;
  let readPassagesCalls = 0;
  const files = await collectJsonlFiles(root);
  for (const file of files) {
    const raw = await readFile(file, "utf8").catch(() => "");
    let matchedStart = false;
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line) as {
          at?: string;
          event?: string;
          data?: Record<string, unknown>;
        };
        if (ev.event === "start") {
          matchedStart = typeof ev.at === "string" && ev.at >= sinceIso;
        }
        if (!matchedStart) continue;
        if (ev.event === "end" && typeof ev.data?.modelRequests === "number") {
          modelRequests += ev.data.modelRequests;
        }
        if (ev.event === "tool.end" && typeof ev.data?.name === "string") {
          const toolName = ev.data.name;
          if (toolName === "search" || toolName.endsWith("__search")) searchCalls += 1;
          if (toolName === "read_passages" || toolName.endsWith("__read_passages")) {
            readPassagesCalls += 1;
          }
        }
        if (ev.event === "tool.end" && ev.data?.name === "check_mind_yourself") {
          const rawResult = ev.data.result as
            | {
                structuredContent?: Record<string, unknown>;
                content?: { type?: string; text?: string }[];
              }
            | undefined;
          let parsed: Record<string, unknown> | undefined = rawResult?.structuredContent;
          if (!parsed && Array.isArray(rawResult?.content)) {
            const firstText = rawResult.content.find((c) => typeof c.text === "string")?.text;
            if (firstText) {
              try {
                parsed = JSON.parse(firstText) as Record<string, unknown>;
              } catch {
                // ignore
              }
            }
          }
          if (Array.isArray(parsed?.sentences)) {
            sentences = parsed.sentences
              .filter(
                (s): s is { n: number; text: string } =>
                  Boolean(s) &&
                  typeof s === "object" &&
                  typeof (s as { n?: unknown }).n === "number" &&
                  typeof (s as { text?: unknown }).text === "string",
              )
              .map(({ n, text }) => ({ n, text }));
          }
          if (typeof parsed?.how === "string") {
            const lines = parsed.how.split("\n").filter((l) => l.trim().length > 0);
            howTail = lines.slice(-3).join("\n");
          }
        }
      } catch {
        // ignore malformed trace line
      }
    }
  }
  return { sentences, howTail, modelRequests, searchCalls, readPassagesCalls };
}

export interface ReportedCheckInputs {
  cites: string[];
  replaced: string[];
}

function asHandleList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
    .map((entry) => entry.trim());
}

function collectPreloadedStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    if (value.includes("<preloaded-check-data>")) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPreloadedStrings(item, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const field of Object.values(value)) collectPreloadedStrings(field, out);
  }
}

function parseToolResultJson(rawResult: unknown): Record<string, unknown> | undefined {
  if (!rawResult || typeof rawResult !== "object") return undefined;
  const typed = rawResult as {
    structuredContent?: Record<string, unknown>;
    content?: { type?: string; text?: string }[];
  };
  if (typed.structuredContent) return typed.structuredContent;
  if (!Array.isArray(typed.content)) return undefined;
  const firstText = typed.content.find((c) => typeof c.text === "string")?.text;
  if (!firstText) return undefined;
  try {
    return JSON.parse(firstText) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/**
 * Extracts the `cites` and `replaced` handle lists sent to `report_check` for one target sentence
 * from `request-traces` written since `sinceIso` (#4376). Covers both `check_mind_yourself` tool
 * draws and preloaded `<preloaded-check-data>` prompts.
 */
export async function readReportedInputsForSentence(
  runDataDir: string,
  sinceIso: string,
  sentenceText: string,
): Promise<ReportedCheckInputs[]> {
  const target = sentenceText.trim();
  const root = join(runDataDir, "request-traces");
  const files = await collectJsonlFiles(root);
  const numbersByTask = new Map<string, Set<number>>();
  const fallbackNumbers = new Set<number>();
  const calls: { task: string | null; n: number; cites: string[]; replaced: string[] }[] = [];

  const recordBatch = (parsed: Record<string, unknown> | undefined) => {
    if (!parsed || !Array.isArray(parsed.sentences)) return;
    const task = typeof parsed.task === "string" ? parsed.task : null;
    for (const entry of parsed.sentences) {
      if (
        !entry ||
        typeof entry !== "object" ||
        typeof (entry as { n?: unknown }).n !== "number" ||
        typeof (entry as { text?: unknown }).text !== "string"
      ) {
        continue;
      }
      const { n, text } = entry as { n: number; text: string };
      if (text.trim() !== target) continue;
      fallbackNumbers.add(n);
      if (task) {
        const set = numbersByTask.get(task) ?? new Set<number>();
        set.add(n);
        numbersByTask.set(task, set);
      }
    }
  };

  for (const file of files) {
    const raw = await readFile(file, "utf8").catch(() => "");
    let matchedStart = false;
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line) as {
          at?: string;
          event?: string;
          data?: Record<string, unknown>;
        };
        if (ev.event === "start") {
          matchedStart = typeof ev.at === "string" && ev.at >= sinceIso;
        }
        if (!matchedStart) continue;
        if (ev.event === "program.send") {
          const texts: string[] = [];
          collectPreloadedStrings(ev.data, texts);
          for (const text of texts) {
            for (const match of text.matchAll(
              /<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/g,
            )) {
              if (!match[1]) continue;
              try {
                recordBatch(JSON.parse(match[1]) as Record<string, unknown>);
              } catch {
                // ignore malformed preloaded block
              }
            }
          }
        }
        if (ev.event === "tool.end" && typeof ev.data?.name === "string") {
          const name = ev.data.name;
          if (
            name === "check_mind_yourself" ||
            name.endsWith("__check_mind_yourself") ||
            name === "report_check" ||
            name.endsWith("__report_check")
          ) {
            recordBatch(parseToolResultJson(ev.data.result));
          }
        }
        if (ev.event === "tool.start" && typeof ev.data?.name === "string") {
          const name = ev.data.name;
          if (name === "report_check" || name.endsWith("__report_check")) {
            const input = ev.data.input as Record<string, unknown> | undefined;
            const task = typeof input?.task === "string" ? input.task : null;
            const results = Array.isArray(input?.results) ? input.results : [];
            for (const item of results) {
              if (!item || typeof item !== "object") continue;
              const rec = item as Record<string, unknown>;
              if (typeof rec.n !== "number") continue;
              calls.push({
                task,
                n: rec.n,
                cites: asHandleList(rec.cites),
                replaced: asHandleList(rec.replaced),
              });
            }
          }
        }
      } catch {
        // ignore malformed trace line
      }
    }
  }

  return calls
    .filter((call) => {
      if (call.task && numbersByTask.has(call.task)) {
        return numbersByTask.get(call.task)?.has(call.n) ?? false;
      }
      return fallbackNumbers.has(call.n);
    })
    .map(({ cites, replaced }) => ({ cites, replaced }));
}

function readSentenceMark(
  snapshot: MindContentSnapshot,
  sentenceText: string,
  documents: readonly Document[],
  folderId: string | null,
): { summary: string; details: Record<string, unknown> } {
  const doc = new Y.Doc();
  try {
    const bytes =
      snapshot.state instanceof Uint8Array ? snapshot.state : Uint8Array.from(snapshot.state);
    Y.applyUpdate(doc, bytes);
    const root = yXmlFragmentToProseMirrorRootNode(
      doc.getXmlFragment(MIND_CONTENT_FIELD),
      mindSchema,
    );
    const versions = new Map(documents.map((d) => [d.id, d.contentHash]));
    const span = claimSpans(root, null).find((each) => each.sentence.text === sentenceText);
    if (!span) return { summary: "unmarked", details: { state: "unmarked" } };
    const shown = claimCheckShown(span.check, {
      footing: "not-yet-known",
      text: span.sentence.text,
      versions,
      folderId,
      scope: null,
    });
    const unsupportedWord = span.check.unsupported?.word ?? null;
    const label = unsupportedWord ? `${shown.state} (${unsupportedWord})` : shown.state;
    const widened = span.check.scope.widened;
    const evidenceDoc = span.check.evidence?.documentName ?? null;
    const summary = [
      label,
      widened ? "widened" : null,
      evidenceDoc ? `source: ${evidenceDoc}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      summary,
      details: {
        id: span.check.id,
        state: shown.state,
        unsupportedWord,
        widened,
        evidenceDoc,
        says: span.check.says,
        reason: span.check.reason,
      },
    };
  } finally {
    doc.destroy();
  }
}

export function buildUpdate(
  snapshot: MindContentSnapshot,
  mutate: (doc: Y.Doc) => void,
): Uint8Array {
  const doc = new Y.Doc();
  try {
    const bytes =
      snapshot.state instanceof Uint8Array ? snapshot.state : Uint8Array.from(snapshot.state);
    Y.applyUpdate(doc, bytes);
    const before = Y.encodeStateVector(doc);
    doc.transact(() => mutate(doc));
    return Y.encodeStateAsUpdate(doc, before);
  } finally {
    doc.destroy();
  }
}

function setTooManyMark(doc: Y.Doc, blockId: string, sentenceText: string): void {
  const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
  for (const child of fragment.toArray()) {
    if (!(child instanceof Y.XmlElement) || child.getAttribute("id") !== blockId) continue;
    const mark: ClaimCheckAttributes = {
      id: `past-cap-${randomUUID().slice(0, 8)}`,
      request: "seed-cap",
      action: "check-against-documents",
      state: "not-checked",
      reason: "too-many",
      detail: null,
      providerId: null,
      modelId: null,
      text: sentenceText,
      evidence: null,
      says: null,
      unsupported: null,
      calculation: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      scope: { folderId: null, widened: false },
      versions: [],
      excluded: [],
      checkedAt: new Date().toISOString(),
      outside: true,
    };
    const first = child.get(0);
    if (first instanceof Y.XmlText) {
      first.format(0, first.length, { [CLAIM_CHECK_MARK]: mark });
    }
    return;
  }
}

function replaceBlockText(doc: Y.Doc, blockId: string, nextText: string): void {
  const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
  for (const child of fragment.toArray()) {
    if (!(child instanceof Y.XmlElement) || child.getAttribute("id") !== blockId) continue;
    const first = child.get(0);
    if (first instanceof Y.XmlText) {
      const attrs = first.toDelta()[0]?.attributes as Record<string, unknown> | undefined;
      first.delete(0, first.length);
      first.insert(0, nextText, attrs);
    }
    return;
  }
}

function ensureOpinionRecorded(doc: Y.Doc, blockId: string, text: string): string {
  const opinionId = `opinion-${randomUUID().slice(0, 8)}`;
  const part: ClaimCheckPart = {
    span: { start: 0, end: text.length },
    kind: "opinion",
    verdict: null,
    evidence: [],
    says: null,
    unsupported: null,
    calculation: null,
    reason: null,
    detail: null,
    versions: [],
    excluded: [],
    citedCaseUnchecked: false,
    citedCaseFound: false,
  };
  writeOpinionSentences(doc, [
    {
      id: opinionId,
      blockId,
      text,
      occurrence: 0,
      parts: [part],
    },
  ]);
  return opinionId;
}

export async function waitForDocumentsReady(
  host: LiveCoreHost,
  expectedCount: number,
): Promise<Document[]> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const docs = await host.listDocuments();
    const failed = docs.find((d) => d.status === "failed");
    if (failed) {
      throw new Error(
        `Seeded Document "${failed.name}" failed to index: ${failed.failure?.message ?? failed.failure?.reason ?? "unknown"}`,
      );
    }
    if (docs.length >= expectedCount && docs.every((d) => d.status === "ready")) return docs;
    await delay(100);
  }
  throw new Error("Timed out waiting for seeded check-one Documents to finish indexing.");
}

export async function runCheckOne(options: {
  host: LiveCoreHost;
  programId: LiveProgramId;
  programTitle: string;
  sealedCheck: boolean;
  hostKind: "source" | "app";
  dryRun: boolean;
  docsDir: string;
  docPaths: readonly string[];
  runDataDir: string;
  wireOut: string;
  mode?: LiveConversationMode;
  model?: string;
  firstDraw?: number;
  firstDrawFirstSessionOnly?: boolean;
  repeat?: number;
  timeoutMs: number;
}): Promise<CheckOneReport> {
  const startedAt = new Date().toISOString();
  const { host, docsDir, wireOut, runDataDir, timeoutMs } = options;

  const opsPath = join(docsDir, OPERATIONS_DOC.filename);
  const archivePath = join(docsDir, CHECK_ONE_ARCHIVE_DOC.filename);
  await Promise.all([
    writeFile(opsPath, OPERATIONS_DOC.content, "utf8"),
    writeFile(archivePath, CHECK_ONE_ARCHIVE_DOC.content, "utf8"),
  ]);

  const folderA = await host.createFolder("Northwind");
  const folderB = await host.createFolder("Archive");
  const inFolderPaths = [...options.docPaths, opsPath];
  const inFolderIds = await host.addDocuments(inFolderPaths);
  const archiveIds = await host.addDocuments([archivePath]);
  for (const id of inFolderIds) await host.assignDocumentGroup(id, folderA);
  for (const id of archiveIds) await host.assignDocumentGroup(id, folderB);
  const docs = await waitForDocumentsReady(host, inFolderIds.length + archiveIds.length);

  await host.setAgentsEnabled(true);
  await host.setOwnAiProgram(options.programId as AgentClientId, true);

  const mindId = await host.createMind("Northwind Q3 Review", folderA);
  const initialSnap = await host.readMindSnapshot(mindId);

  // Resolve real Passage citations for the 10 cited sentences.
  const docByFilename = new Map<string, Document>();
  for (const d of docs) {
    for (const name of [
      "Northwind-Q3-2026-Results.md",
      "Northwind-Facilities-Summary.md",
      OPERATIONS_DOC.filename,
      CHECK_ONE_ARCHIVE_DOC.filename,
    ]) {
      const stem = name.replace(/\.md$/, "");
      if (d.name === name || d.name === stem) docByFilename.set(name, d);
    }
  }

  const blockIds: string[] = [];
  const blockNodes: JSONContent[] = [];
  for (const seed of SEED_SENTENCES) {
    const id = randomUUID();
    blockIds.push(id);
    const content: JSONContent[] = [{ type: "text", text: seed.text }];
    if (seed.citeQuery) {
      const targetDoc = docByFilename.get(seed.citeQuery.docFilename);
      if (targetDoc) {
        const hits = await host.searchPassages(seed.citeQuery.quote, {
          scope: { folderIds: [], tagIds: [], documentIds: [targetDoc.id] },
          limit: 3,
        });
        const hit = hits[0];
        if (hit) {
          content.push({
            type: "citation",
            attrs: {
              passageId: hit.passageId,
              documentId: targetDoc.id,
              documentName: targetDoc.name,
              contentHash: targetDoc.contentHash,
              quote: seed.citeQuery.quote,
              pageFrom: hit.pageFrom ?? 1,
              pageTo: hit.pageTo ?? 1,
              location: null,
              check: "found",
              checkReason: null,
            },
          });
        }
      }
    }
    blockNodes.push({ type: "paragraph", attrs: { id }, content });
  }

  const seedDoc = new Y.Doc();
  try {
    if (initialSnap) {
      const bytes =
        initialSnap.state instanceof Uint8Array
          ? initialSnap.state
          : Uint8Array.from(initialSnap.state);
      Y.applyUpdate(seedDoc, bytes);
    }
    const before = Y.encodeStateVector(seedDoc);
    const pmDoc = mindSchema.nodeFromJSON({ type: "doc", content: blockNodes });
    seedDoc.transact(() => {
      updateYFragment(seedDoc, seedDoc.getXmlFragment(MIND_CONTENT_FIELD), pmDoc, {
        mapping: new Map(),
        isOMark: new Map(),
      });
    });
    const update = initialSnap
      ? Y.encodeStateAsUpdate(seedDoc, before)
      : Y.encodeStateAsUpdate(seedDoc);
    await host.applyMindUpdate(mindId, update);
  } finally {
    seedDoc.destroy();
  }

  const steps: CheckOneStepReport[] = [];
  const noteMode = options.mode ? toNoteMode(options.mode) : undefined;
  let acpPairingId: string | null = null;
  let requestModel: string | undefined;

  if (!options.sealedCheck) {
    const agents = await host.listNoteAgents(mindId);
    const pairing = agents.find((a) => String(a.client) === options.programId) ?? agents[0];
    if (pairing) acpPairingId = pairing.id;
    const modelInfo = await host.noteModels(mindId, null);
    if (noteMode !== undefined && options.mode !== undefined) {
      await applyVerifiedNoteMode(
        host,
        mindId,
        options.programId,
        options.mode,
        noteMode,
        modelInfo,
      );
    }
    if (options.model && options.programId !== "goose") {
      const matched = modelInfo.models.find(
        (m) => m.value === options.model || m.resolvedModel === options.model,
      );
      if (matched) requestModel = matched.value;
    }
  }

  // Step 1: Whole-Note check (sealed Check button for sealedCheck programs; existing `check` shape for ACP programs)
  {
    const wireStart = (await readWireLines(wireOut)).length;
    const sinceIso = new Date().toISOString();
    const t0 = Date.now();
    const errors: string[] = [];
    const asks: CheckOneAskRecord[] = [];
    let lastTurn: CheckOneTurnSnapshot | null = null;
    let activeConversationId: string | null = null;
    let activeTurnId: string | null = null;
    let firstWordsMs: number | null = null;
    let landedResultMs: number | null = null;
    const markTracker = await startMarkLandingTracker(host, mindId, t0, 0);

    try {
      if (options.sealedCheck) {
        let endResolve!: (end: OwnAiCheckEnd) => void;
        const endPromise = new Promise<OwnAiCheckEnd>((resolve) => {
          endResolve = resolve;
        });
        const unsub = await host.onOwnCheck((end) => {
          if (end.mindId === mindId) endResolve(end);
        });
        try {
          const start = await host.checkItem({ item: { kind: "note", mindId } });
          if (start.kind !== "own-ai" || start.start.kind !== "started") {
            errors.push(`Whole-Note checkItem did not start own-AI run: ${JSON.stringify(start)}`);
          } else {
            const waited = await waitWithTimeout(endPromise, timeoutMs);
            if (waited.status === "timeout") {
              errors.push(`Whole-Note check timed out after ${Math.round(timeoutMs / 1000)}s`);
            } else if (waited.value.outcome !== "landed") {
              errors.push(
                `Whole-Note check ended with outcome=${waited.value.outcome} problem=${waited.value.problem}`,
              );
            }
          }
        } finally {
          unsub();
        }
      } else if (!acpPairingId) {
        errors.push(`No hosted Note agent found for ${options.programId}`);
      } else {
        const answeredIds = new Set<string>();
        const bufferedEvents: { ev: NoteTurnEvent; atMs: number }[] = [];
        let resolveDone!: (ev: NoteTurnEvent) => void;
        const donePromise = new Promise<NoteTurnEvent>((resolve) => {
          resolveDone = resolve;
        });

        const answerQuestions = (ev: NoteTurnEvent) => {
          for (const q of ev.questions) {
            if (answeredIds.has(q.id)) continue;
            answeredIds.add(q.id);
            const chosen = chooseAllowOnce(q);
            asks.push({
              id: q.id,
              action: `${q.action.kind}${q.action.value ? `:${q.action.value}` : ""}`,
              answers: q.answers,
              chosen,
            });
            void host.answerInNote(ev.conversationId, q.id, chosen).catch((err) => {
              errors.push(`answerInNote: ${err instanceof Error ? err.message : String(err)}`);
            });
          }
        };

        const processTurnEvent = (ev: NoteTurnEvent, atMs: number) => {
          if (ev.turnId !== activeTurnId) return;
          if (firstWordsMs === null && ev.reply.trim().length > 0) {
            firstWordsMs = Math.max(0, atMs - t0);
          }
          if (
            landedResultMs === null &&
            ev.doing?.kind === "landed" &&
            ev.doing.what === "checked"
          ) {
            landedResultMs = Math.max(0, atMs - t0);
          }
          lastTurn = snapshotTurn(ev);
          answerQuestions(ev);
          if (ev.state !== "working") resolveDone(ev);
        };

        const unsub = await host.onNoteTurn((ev) => {
          const now = Date.now();
          if (!activeTurnId) {
            if (!activeConversationId || ev.conversationId === activeConversationId) {
              answerQuestions(ev);
            }
            bufferedEvents.push({ ev, atMs: now });
            return;
          }
          processTurnEvent(ev, now);
        });
        try {
          const start = await pressNoteCheck(host, mindId, acpPairingId, {
            ...(noteMode !== undefined && { mode: noteMode }),
            ...(requestModel && { model: requestModel }),
          });
          if (start.kind !== "started") {
            errors.push(`Whole-Note ${start.error}`);
          } else {
            activeConversationId = start.conversationId;
            activeTurnId = start.turnId;
            for (const item of bufferedEvents) processTurnEvent(item.ev, item.atMs);
            bufferedEvents.length = 0;
            const nowEv = await host.noteTurnNow(start.conversationId);
            if (nowEv) processTurnEvent(nowEv, Date.now());
            const waited = await waitWithTimeout(donePromise, timeoutMs);
            if (waited.status === "timeout") {
              errors.push(
                `Whole-Note ACP conversation check timed out after ${Math.round(timeoutMs / 1000)}s`,
              );
              const latestNow = await host.noteTurnNow(start.conversationId);
              if (latestNow) lastTurn = snapshotTurn(latestNow);
              await host.stopInNote(start.conversationId).catch(() => undefined);
              const settled = await waitWithTimeout(donePromise, CANCEL_GRACE_MS);
              if (settled.status === "resolved") lastTurn = snapshotTurn(settled.value);
            } else if (waited.value.state !== "landed") {
              errors.push(
                `Whole-Note ACP conversation check ended: state=${waited.value.state}${waited.value.problem ? ` (${waited.value.problem})` : ""}`,
              );
            }
          }
        } catch (err) {
          errors.push(err instanceof Error ? err.message : String(err));
        } finally {
          unsub();
        }
      }
    } finally {
      await markTracker.stop();
    }
    const finishedAtMs = Date.now();
    const totalMs = Math.max(0, finishedAtMs - t0);
    const wallSec = Number((totalMs / 1000).toFixed(2));
    await delay(100);
    const wireSlice = (await readWireLines(wireOut)).slice(wireStart);
    const stats = sumTokensFromWire(wireSlice);
    const trace = await readLatestCheckTracePrompt(runDataDir, sinceIso);
    const traceMetrics = await readCheckTraceMetrics(runDataDir, sinceIso, t0);
    const markTiming = markTracker.summary(totalMs, traceMetrics.reportCheckEndMs);
    const snap = await host.readMindSnapshot(mindId);
    const inspected = snap ? inspectNoteSnapshot(snap, docs, folderA) : null;
    const counts = inspected?.checkCounts;
    const seedTruth: NoteTruthItem[] = SEED_SENTENCES.map((seed, index) => ({
      index,
      blockId: blockIds[index] ?? "",
      text: seed.text,
      expected:
        index === WORDING_INDEX
          ? "contradicted"
          : index === OUTSIDE_INDEX
            ? "not-found"
            : index === OPINION_INDEX
              ? "own-view"
              : "supported",
    }));
    const truth = gradeNoteTruth(snap, seedTruth, docs, folderA);
    const wholeMetrics: CheckOneWholeMetrics = {
      firstMarkMs: markTiming.firstMarkMs,
      longestGapMs: markTiming.longestGapMs,
      totalMs: markTiming.totalMs,
      requestsByTool: traceMetrics.requestsByTool,
      firstDrawSentences: traceMetrics.firstDrawSentences,
      firstDrawBytes: traceMetrics.firstDrawBytes,
      firstDrawWireBytes: traceMetrics.firstDrawWireBytes,
      right: truth.right,
      wrong: truth.wrong,
      neverReported: truth.neverReported,
      truth,
    };
    const wholeNoteLabel = "Whole-Note check (30 sentences, Check button)";
    const profile = !options.sealedCheck
      ? buildRequestProfile({
          repeat: 1,
          mode: "note",
          lang: "en",
          shape: "check-one",
          label: wholeNoteLabel,
          startedAtMs: t0,
          finishedAtMs,
          firstWordsMs,
          landedResultMs,
          wireEvents: (wireSlice as unknown as WireEvent[]).filter(
            (ev) => ev.mode === "note" && ev.tsMs <= finishedAtMs + 50,
          ),
          traceEvents: await readTraceEventsForTurn(runDataDir, activeConversationId, activeTurnId),
          noteSummary: "—",
          checkCounts: counts
            ? {
                supported: counts.supported,
                contradicted: counts.contradicted,
                unsupported: counts.unsupported,
                notFound: counts.notFound,
                needLook: counts.needLook,
                notChecked: counts.notChecked,
                unreported: counts.unreported,
                total: counts.total,
              }
            : null,
          errors,
        })
      : undefined;
    steps.push({
      id: "whole-note",
      label: wholeNoteLabel,
      sentence: null,
      wallSec,
      mark: counts
        ? `${counts.supported} supported, ${counts.contradicted} contradicted, ${counts.notFound + counts.unsupported} unsupported/not-found, ${counts.notChecked} not-checked (of ${counts.total})`
        : "unknown",
      markDetails: counts ? { ...counts } : {},
      aiRequests: trace.modelRequests > 0 ? trace.modelRequests : stats.aiRequests,
      tokensIn: stats.tokensIn,
      tokensOut: stats.tokensOut,
      prompt: null,
      ...(profile && { profile }),
      wholeMetrics,
      errors,
      ...(errors.length > 0 && {
        diagnostics: { lastTurn, asks, wireLog: formatWireLog(wireSlice, t0) },
      }),
    });
  }

  // Helper to run one single-sentence check step independently
  const runSingleStep = async (config: {
    id: Exclude<CheckOneStepReport["id"], "whole-note">;
    label: string;
    blockIndex: number;
    sentenceText: string;
    allDocuments?: boolean;
    part?: { id: string; span: { start: number; end: number } };
  }) => {
    const blockId = blockIds[config.blockIndex];
    if (!blockId) throw new Error(`Missing blockId for index ${config.blockIndex}`);
    const wireStart = (await readWireLines(wireOut)).length;
    const sinceIso = new Date().toISOString();
    const t0 = Date.now();
    const errors: string[] = [];
    const asks: CheckOneAskRecord[] = [];
    const answeredIds = new Set<string>();
    let lastTurn: CheckOneTurnSnapshot | null = null;
    let activeConversationId: string | null = null;
    let activeTurnId: string | null = null;
    let firstWordsMs: number | null = null;
    let landedResultMs: number | null = null;
    const requestId = randomUUID();

    const unsubTurn = await host.onNoteTurn((ev) => {
      if (ev.mindId !== mindId) return;
      const now = Date.now();
      activeConversationId = ev.conversationId;
      activeTurnId = ev.turnId;
      if (firstWordsMs === null && ev.reply.trim().length > 0) {
        firstWordsMs = Math.max(0, now - t0);
      }
      if (landedResultMs === null && ev.doing?.kind === "landed" && ev.doing.what === "checked") {
        landedResultMs = Math.max(0, now - t0);
      }
      lastTurn = snapshotTurn(ev);
      for (const q of ev.questions) {
        if (answeredIds.has(q.id)) continue;
        answeredIds.add(q.id);
        const chosen = chooseAllowOnce(q);
        asks.push({
          id: q.id,
          action: `${q.action.kind}${q.action.value ? `:${q.action.value}` : ""}`,
          answers: q.answers,
          chosen,
        });
        void host.answerInNote(ev.conversationId, q.id, chosen).catch((err) => {
          errors.push(`answerInNote: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
    });

    try {
      const waited = await waitWithTimeout(
        host.checkSentences({
          requestId,
          mindId,
          from: { blockId, offset: 0 },
          to: { blockId, offset: config.sentenceText.length },
          action: "check-against-documents",
          ...(config.allDocuments && { allDocuments: true }),
          ...(config.part && { part: config.part }),
        }),
        timeoutMs,
      );
      if (waited.status === "timeout") {
        errors.push(`Timed out after ${Math.round(timeoutMs / 1000)}s`);
        await host.cancelCheck(requestId).catch(() => undefined);
        if (activeConversationId) {
          const latestNow = await host.noteTurnNow(activeConversationId);
          if (latestNow) lastTurn = snapshotTurn(latestNow);
          await host.stopInNote(activeConversationId).catch(() => undefined);
        }
        await delay(500);
      } else if (waited.value.kind !== "checked" || waited.value.checked < 1) {
        errors.push(`checkSentences returned ${JSON.stringify(waited.value)}`);
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    } finally {
      unsubTurn();
    }
    const finishedAtMs = Date.now();
    const wallSec = Number(((finishedAtMs - t0) / 1000).toFixed(2));
    await delay(100);
    const wireSlice = (await readWireLines(wireOut)).slice(wireStart);
    const stats = sumTokensFromWire(wireSlice);
    const trace = await readLatestCheckTracePrompt(runDataDir, sinceIso);
    const snap = await host.readMindSnapshot(mindId);
    const landed = snap
      ? readSentenceMark(snap, config.sentenceText, docs, folderA)
      : { summary: "missing", details: {} };
    const preloadedMatch = stats.userPrompt?.match(
      /<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/,
    );
    let checkTaskSentences = trace.sentences;
    let checkTaskHowTail = trace.howTail;
    if (!checkTaskSentences && preloadedMatch?.[1]) {
      try {
        const parsed = JSON.parse(preloadedMatch[1]) as {
          sentences?: { n: number; text: string }[];
          how?: string;
        };
        if (Array.isArray(parsed.sentences)) {
          checkTaskSentences = parsed.sentences.map(({ n, text }) => ({ n, text }));
        }
        if (typeof parsed.how === "string") {
          const lines = parsed.how.split("\n").filter((l) => l.trim().length > 0);
          checkTaskHowTail = lines.slice(-3).join("\n");
        }
      } catch {
        // ignore
      }
    }
    const profile = !options.sealedCheck
      ? buildRequestProfile({
          repeat: 1,
          mode: "note",
          lang: "en",
          shape: "check-one",
          label: config.label,
          startedAtMs: t0,
          finishedAtMs,
          firstWordsMs,
          landedResultMs,
          wireEvents: (wireSlice as unknown as WireEvent[]).filter(
            (ev) => ev.mode === "note" && ev.tsMs <= finishedAtMs + 50,
          ),
          traceEvents: await readTraceEventsForTurn(runDataDir, activeConversationId, activeTurnId),
          noteSummary: "—",
          checkCounts: null,
          errors,
        })
      : undefined;
    steps.push({
      id: config.id,
      label: config.label,
      sentence: config.sentenceText,
      wallSec,
      mark: landed.summary,
      markDetails: landed.details,
      aiRequests: trace.modelRequests > 0 ? trace.modelRequests : stats.aiRequests,
      tokensIn: stats.tokensIn,
      tokensOut: stats.tokensOut,
      prompt: {
        systemPrompt: stats.systemPrompt,
        userPrompt: stats.userPrompt,
        checkTaskSentences,
        checkTaskHowTail,
      },
      ...(profile && { profile }),
      errors,
      ...(errors.length > 0 && {
        diagnostics: { lastTurn, asks, wireLog: formatWireLog(wireSlice, t0) },
      }),
    });
  };

  // Step 2: Check on a sentence left unchecked (Check now)
  {
    const snap = await host.readMindSnapshot(mindId);
    const blockId = blockIds[UNCHECKED_INDEX];
    if (snap && blockId) {
      await host.applyMindUpdate(
        mindId,
        buildUpdate(snap, (doc) => setTooManyMark(doc, blockId, UNCHECKED_SENTENCE)),
      );
    }
    await runSingleStep({
      id: "check-now",
      label: "Check on one unchecked sentence (Check now)",
      blockIndex: UNCHECKED_INDEX,
      sentenceText: UNCHECKED_SENTENCE,
    });
  }

  // Step 3: Search all Documents (widened beyond Folder A into Folder B Archive)
  await runSingleStep({
    id: "search-all",
    label: "Search all Documents (outside-Folder support)",
    blockIndex: OUTSIDE_INDEX,
    sentenceText: OUTSIDE_SENTENCE,
    allDocuments: true,
  });

  // Step 4: Check anyway on the opinion
  {
    const snap = await host.readMindSnapshot(mindId);
    const blockId = blockIds[OPINION_INDEX];
    let opinionId = `opinion-${randomUUID().slice(0, 8)}`;
    if (snap && blockId) {
      await host.applyMindUpdate(
        mindId,
        buildUpdate(snap, (doc) => {
          opinionId = ensureOpinionRecorded(doc, blockId, OPINION_SENTENCE);
        }),
      );
    }
    await runSingleStep({
      id: "check-anyway",
      label: "Check anyway on an opinion",
      blockIndex: OPINION_INDEX,
      sentenceText: OPINION_SENTENCE,
      part: { id: opinionId, span: { start: 0, end: OPINION_SENTENCE.length } },
    });
  }

  // Step 5: Re-check after Use the Document's wording
  {
    const snap = await host.readMindSnapshot(mindId);
    const blockId = blockIds[WORDING_INDEX];
    if (snap && blockId) {
      await host.applyMindUpdate(
        mindId,
        buildUpdate(snap, (doc) => replaceBlockText(doc, blockId, WORDING_FIXED)),
      );
    }
    await runSingleStep({
      id: "use-wording",
      label: "Re-check after Use the Document's wording",
      blockIndex: WORDING_INDEX,
      sentenceText: WORDING_FIXED,
    });
  }

  return {
    program: options.programId,
    title: options.programTitle,
    host: options.hostKind,
    dryRun: options.dryRun,
    ...(options.mode && { mode: options.mode }),
    ...(options.firstDraw !== undefined && { firstDraw: options.firstDraw }),
    ...(options.firstDrawFirstSessionOnly && { firstDrawFirstSessionOnly: true }),
    ...(options.repeat !== undefined && { repeat: options.repeat }),
    startedAt,
    finishedAt: new Date().toISOString(),
    noteSentenceCount: SEED_SENTENCES.length,
    steps,
  };
}

export function renderCheckOneMarkdown(report: CheckOneReport): string {
  const lines: string[] = [
    `# One-sentence Check Profile — ${report.title} (\`${report.program}\`)`,
    "",
    `- Host: \`${report.host}\`${report.dryRun ? " (dry-run stand-in)" : ""}${report.mode ? ` · mode: \`${report.mode}\`` : ""}`,
    `- Note size: ${report.noteSentenceCount} sentences (10 cited + 16 uncited + wording-mismatch + outside-Folder + opinion + unchecked)`,
    `- Started: ${report.startedAt}`,
    `- Finished: ${report.finishedAt}`,
    "",
    "## Step summary",
    "",
    "| Step | Seconds | Mark | AI requests | Tokens in | Tokens out | Errors |",
    "| --- | ---: | --- | ---: | ---: | ---: | --- |",
  ];
  for (const step of report.steps) {
    lines.push(
      `| ${step.label} | ${step.wallSec.toFixed(2)}s | ${step.mark.replaceAll("|", "\\|")} | ${step.aiRequests} | ${step.tokensIn ?? "n/a"} | ${step.tokensOut ?? "n/a"} | ${step.errors.length === 0 ? "none" : step.errors.join("; ").replaceAll("|", "\\|")} |`,
    );
  }
  const wholeStep = report.steps.find((step) => step.id === "whole-note");
  if (wholeStep?.wholeMetrics) {
    const m = wholeStep.wholeMetrics;
    const fmtMs = (ms: number | null) =>
      ms === null ? "—" : `${(ms / 1000).toFixed(2)}s (${ms}ms)`;
    lines.push(
      "",
      "## Whole-Note first-mark and truth metrics",
      "",
      "| First draw setting | First session only | firstMarkMs | longestGapMs | totalMs | Draw-0 sents | Draw-0 bytes | Right | Wrong | Never reported | Requests by Tool |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
      `| ${report.firstDraw ?? "default (3)"} | ${report.firstDrawFirstSessionOnly ? "yes" : "no (default)"} | ${fmtMs(m.firstMarkMs)} | ${fmtMs(m.longestGapMs)} | ${fmtMs(m.totalMs)} | ${m.firstDrawSentences ?? "—"} | ${m.firstDrawBytes ?? "—"} | ${m.right} | ${m.wrong} | ${m.neverReported} | ${formatToolCounts(m.requestsByTool).replaceAll("|", "\\|")} |`,
    );
  }
  const stretchProfiles = report.steps
    .map((step) => step.profile)
    .filter((p): p is RequestProfile => p !== undefined);
  if (stretchProfiles.length > 0) {
    lines.push(
      ...renderPerStretchSummaryMarkdown(stretchProfiles),
      ...renderPerRequestStretchTablesMarkdown(stretchProfiles, { showModePrefix: false }),
    );
  }
  const failedSteps = report.steps.filter((s) => s.errors.length > 0 && s.diagnostics);
  if (failedSteps.length > 0) {
    lines.push("", "## Failure and timeout diagnostics", "");
    for (const step of failedSteps) {
      const diag = step.diagnostics;
      if (!diag) continue;
      lines.push(`### ${step.label}`, "");
      lines.push(`- Errors: ${step.errors.join("; ")}`);
      if (diag.lastTurn) {
        lines.push(
          `- Last conversation state: state=\`${diag.lastTurn.state}\` problem=\`${diag.lastTurn.problem ?? "none"}\` doing=\`${diag.lastTurn.doing ?? "none"}\``,
        );
        if (diag.lastTurn.replyExcerpt) {
          lines.push(`- Last reply excerpt: \`${diag.lastTurn.replyExcerpt}\``);
        }
        if (diag.lastTurn.waitingQuestions.length > 0) {
          lines.push(
            `- Ask cards still waiting: \`${JSON.stringify(diag.lastTurn.waitingQuestions)}\``,
          );
        }
      } else {
        lines.push("- Last conversation state: none");
      }
      if (diag.asks.length > 0) {
        lines.push(`- Ask cards seen (${diag.asks.length}): \`${JSON.stringify(diag.asks)}\``);
      }
      if (diag.wireLog.length > 0) {
        lines.push("", "ACP / wire log:", "```text", ...diag.wireLog, "```");
      } else {
        lines.push("- ACP / wire log: empty");
      }
      lines.push("");
    }
  }
  lines.push("", "## One-sentence prompts sent", "");
  for (const step of report.steps) {
    if (!step.prompt) continue;
    lines.push(`### ${step.label}`, "");
    if (step.sentence) lines.push(`- Target sentence: \`${step.sentence}\``);
    if (step.prompt.userPrompt) {
      lines.push(`- User prompt sent to program: \`${step.prompt.userPrompt}\``);
    }
    if (step.prompt.systemPrompt) {
      lines.push("", "System prompt:", "```text", step.prompt.systemPrompt, "```");
    }
    if (step.prompt.checkTaskSentences) {
      lines.push(
        "",
        `\`check_mind_yourself\` returned ${step.prompt.checkTaskSentences.length} sentence(s):`,
        "```json",
        JSON.stringify(step.prompt.checkTaskSentences, null, 2),
        "```",
      );
    }
    if (step.prompt.checkTaskHowTail) {
      lines.push("", "`how` tail:", "```text", step.prompt.checkTaskHowTail, "```");
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}
