/**
 * One Write notes request on a stopped meeting, as the meeting's button sends it, and what the
 * wire and the request trace say about it afterwards. Shared by the `meeting-templates` and
 * `long-meeting-notes` shapes of `npm run eval:live:profile`.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { NoteAnswer, NoteMode, NoteQuestion, NoteTurnEvent } from "../../src/core/api";
import type { LiveProgramId } from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  toNoteMode,
} from "./hostTypes";
import { extractWireToolText, toolResultLooksCut } from "./resultLimitProbeCases";
import type { TraceEvent } from "./stretches";

export interface RawWireEntry {
  kind?: string;
  method?: string;
  args?: string[];
  numTurns?: number;
  messageId?: string;
  msg?: { id?: string; type?: string };
  params?: Record<string, unknown>;
  payload?: Record<string, unknown>;
  text?: string;
  prompt?: string;
  promptText?: string;
  toolCallId?: string | null;
  output?: Record<string, unknown>;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function readJsonl<T>(filePath: string): Promise<T[]> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch {
    return [];
  }
  const out: T[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed) as T);
    } catch {
      // ignore partial line
    }
  }
  return out;
}

export function chooseAllowOnce(question: NoteQuestion): NoteAnswer {
  if (question.answers.includes("once")) return "once";
  return question.answers[0] ?? "once";
}

export function summarizeWire(entries: readonly RawWireEntry[]): {
  aiRequests: number;
  promptSent: string | null;
} {
  const assistantIds = new Set<string>();
  let assistantAnon = 0;
  let resultTurns = 0;
  let codexTurns = 0;
  let acpPrompts = 0;
  let spawns = 0;
  let promptSent: string | null = null;

  for (const entry of entries) {
    if (entry.kind === "proc.spawn" && Array.isArray(entry.args)) {
      if (!entry.args.includes("--version") && !entry.args.includes("auth")) spawns += 1;
    } else if (entry.kind === "claude.assistant") {
      const id = entry.messageId ?? entry.msg?.id;
      if (typeof id === "string" && id) assistantIds.add(id);
      else assistantAnon += 1;
    } else if (entry.kind === "claude.result" && typeof entry.numTurns === "number") {
      resultTurns += Math.max(1, entry.numTurns);
    } else if (
      entry.kind === "claude.user" &&
      typeof entry.prompt === "string" &&
      entry.prompt.trim()
    ) {
      promptSent = entry.prompt;
    } else if (entry.kind === "codex.turn") {
      codexTurns += 1;
    } else if (entry.kind === "request:session/prompt") {
      acpPrompts += 1;
      if (typeof entry.promptText === "string" && entry.promptText.trim()) {
        promptSent = entry.promptText;
      }
    } else if (typeof entry.prompt === "string" && entry.prompt.trim()) {
      promptSent = entry.prompt;
    } else if (typeof entry.text === "string" && entry.kind?.includes("stdin")) {
      promptSent = entry.text;
    }
  }

  const aiRequests =
    resultTurns > 0
      ? resultTurns
      : assistantIds.size + assistantAnon > 0
        ? assistantIds.size + assistantAnon
        : codexTurns > 0
          ? codexTurns
          : acpPrompts > 0
            ? acpPrompts
            : spawns;
  return { aiRequests, promptSent };
}

export interface WireToolResults {
  /** Tool results the program's own wire carried back to the model. */
  seen: number;
  /** Of those, the ones that came back cut (a cut notice, or JSON that no longer parses). */
  cut: number;
  cutToolCallIds: string[];
}

const TOOL_RESULT_KINDS = new Set(["tool_call_update", "claude.toolResult", "codex.toolResult"]);

/**
 * Tool results as the program passed them on: ACP `tool_call_update` output, Claude Code's
 * `tool_result` blocks and Codex's finished `mcpToolCall` items, all logged by `wireTap.mjs`. The
 * dry-run stand-ins call tools out of band, so their runs see none.
 */
export function summarizeWireToolResults(entries: readonly RawWireEntry[]): WireToolResults {
  const texts = new Map<string, string>();
  let anonymous = 0;
  for (const entry of entries) {
    if (!TOOL_RESULT_KINDS.has(entry.kind ?? "") || !entry.output) continue;
    const text = extractWireToolText(entry.output);
    if (!text) continue;
    const id = entry.toolCallId ?? `anonymous-${anonymous++}`;
    texts.set(id, `${texts.get(id) ?? ""}${text}`);
  }
  const cutToolCallIds = [...texts]
    .filter(([, text]) => toolResultLooksCut(text))
    .map(([id]) => id);
  return { seen: texts.size, cut: cutToolCallIds.length, cutToolCallIds };
}

function extractTextBlocks(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value;
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const text = (item as Record<string, unknown>).text;
          if (typeof text === "string") return text;
        }
        return "";
      })
      .filter((part) => part.trim().length > 0);
    if (parts.length > 0) return parts.join("\n");
  }
  return null;
}

function extractTraceSendPrompt(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  const direct = extractTextBlocks(obj.prompt);
  if (direct) return direct;
  const message = obj.message as Record<string, unknown> | undefined;
  const fromMessage = message ? extractTextBlocks(message.content) : null;
  if (fromMessage) return fromMessage;
  const params = obj.params as Record<string, unknown> | undefined;
  if (params) {
    return extractTextBlocks(params.prompt) ?? extractTextBlocks(params.input);
  }
  return null;
}

export interface TraceDetails {
  promptSent: string | null;
  proposeCalls: number;
  refusedProposeCalls: number;
  /** Every IncarnaMind tool the request called, by name, in order. */
  toolCalls: string[];
  traceEvents: TraceEvent[];
}

export async function readTraceDetails(
  runDataDir: string,
  conversationId: string | null,
  turnId: string | null,
): Promise<TraceDetails> {
  if (!conversationId || !turnId) {
    return {
      promptSent: null,
      proposeCalls: 0,
      refusedProposeCalls: 0,
      toolCalls: [],
      traceEvents: [],
    };
  }
  const tracePath = join(runDataDir, "request-traces", conversationId, `${turnId}.jsonl`);
  let events: Record<string, unknown>[] = [];
  for (let attempt = 0; attempt < 15; attempt += 1) {
    events = await readJsonl<Record<string, unknown>>(tracePath);
    if (events.some((ev) => ev.event === "end")) break;
    await delay(25);
  }
  let promptSent: string | null = null;
  let proposeEnds = 0;
  let refusedProposeCalls = 0;
  let proposeStarts = 0;
  const toolCalls: string[] = [];
  for (const ev of events) {
    if (!promptSent) {
      if (ev.event === "program.send") {
        promptSent = extractTraceSendPrompt(ev.data);
      } else if (typeof ev.prompt === "string" && ev.prompt.trim()) {
        promptSent = ev.prompt;
      } else if (typeof ev.userPrompt === "string" && ev.userPrompt.trim()) {
        promptSent = ev.userPrompt;
      }
    }
    const data = ev.data as Record<string, unknown> | undefined;
    if (ev.event === "tool.start" && typeof data?.name === "string") toolCalls.push(data.name);
    if (ev.event === "tool.end" && data?.name === "propose_changes") {
      if (data.ok === false) refusedProposeCalls += 1;
      else proposeEnds += 1;
    } else if (ev.event === "tool.start" && data?.name === "propose_changes") {
      proposeStarts += 1;
    }
  }
  const succeeded = proposeEnds > 0 ? proposeEnds : refusedProposeCalls > 0 ? 0 : proposeStarts;
  return {
    promptSent,
    proposeCalls: succeeded,
    refusedProposeCalls,
    toolCalls,
    traceEvents: events as unknown as TraceEvent[],
  };
}

export interface MeetingNotesPairing {
  pairingId: string;
  noteMode?: NoteMode;
  requestModel?: string;
  /** The model the Note would use with none asked for, when none was. */
  defaultModel: string | null;
}

/** Finds the program's pairing on the meeting's Note and applies the asked-for mode and model. */
export async function meetingNotesPairing(
  host: LiveCoreHost,
  mindId: string,
  programId: LiveProgramId,
  options: { mode?: LiveConversationMode; model?: string },
): Promise<MeetingNotesPairing> {
  const noteAgents = await host.listNoteAgents(mindId);
  const pairing = noteAgents.find((agent) => String(agent.client) === programId);
  if (!pairing) throw new Error(`Program "${programId}" unavailable in listNoteAgents.`);
  const noteMode = options.mode ? toNoteMode(options.mode) : undefined;
  const modelInfo = await host.noteModels(mindId, null);
  if (noteMode !== undefined && options.mode !== undefined) {
    await applyVerifiedNoteMode(host, mindId, programId, options.mode, noteMode, modelInfo);
  }
  let requestModel: string | undefined;
  let defaultModel: string | null = null;
  if (options.model && programId !== "goose") {
    const matched = modelInfo.models.find(
      (m) => m.value === options.model || m.resolvedModel === options.model,
    );
    if (matched) requestModel = matched.value;
  } else if (modelInfo.chosenModel) {
    defaultModel = modelInfo.chosenModel;
  }
  return {
    pairingId: pairing.id,
    ...(noteMode !== undefined ? { noteMode } : {}),
    ...(requestModel ? { requestModel } : {}),
    defaultModel,
  };
}

export interface MeetingNotesTurn {
  startedAtMs: number;
  finishedAtMs: number;
  firstWordsMs: number | null;
  firstDraftMs: number | null;
  landedResultMs: number | null;
  conversationId: string | null;
  turnId: string | null;
  /** The model the finished turn reported, if it did. */
  model: string | null;
  errors: string[];
}

/** Presses Write notes (or a template's) on the meeting's Note and waits for the turn to end, answering asks once. */
export async function runMeetingNotesTurn(options: {
  host: LiveCoreHost;
  mindId: string;
  pairing: MeetingNotesPairing;
  words: string;
  templateId: string | null;
  timeoutMs: number;
}): Promise<MeetingNotesTurn> {
  const { host, pairing, timeoutMs } = options;
  const t0 = Date.now();
  let firstWordsMs: number | null = null;
  let firstDraftMs: number | null = null;
  let landedResultMs: number | null = null;
  let model: string | null = null;
  const errors: string[] = [];
  const answeredIds = new Set<string>();
  let activeTurnId: string | null = null;
  let activeConversationId: string | null = null;
  let resolveDone: (ev: NoteTurnEvent) => void = () => {};
  const donePromise = new Promise<NoteTurnEvent>((resolve) => {
    resolveDone = resolve;
  });
  const buffered: { ev: NoteTurnEvent; atMs: number }[] = [];
  const bufferedDrafts: { ev: import("../../src/core/api").NoteDraftEvent; atMs: number }[] = [];

  const answerQuestions = (ev: NoteTurnEvent) => {
    for (const q of ev.questions) {
      if (answeredIds.has(q.id)) continue;
      answeredIds.add(q.id);
      void host.answerInNote(ev.conversationId, q.id, chooseAllowOnce(q)).catch((err) => {
        errors.push(`answerInNote: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
  };
  const processDraft = (ev: import("../../src/core/api").NoteDraftEvent, atMs: number) => {
    if (firstDraftMs !== null || ev.kind !== "delta" || ev.mindId !== options.mindId) return;
    if (activeConversationId && !ev.draftId.startsWith(`${activeConversationId}:`)) return;
    firstDraftMs = Math.max(0, atMs - t0);
  };
  const processEvent = (ev: NoteTurnEvent, atMs: number) => {
    if (ev.turnId !== activeTurnId) return;
    if (firstWordsMs === null && ev.reply.trim().length > 0) {
      firstWordsMs = Math.max(0, atMs - t0);
    }
    if (
      landedResultMs === null &&
      ((ev.doing?.kind === "landed" && ev.doing.what === "written") ||
        (ev.state === "landed" && ev.applied.some((c) => c.mindId === options.mindId)))
    ) {
      landedResultMs = Math.max(0, atMs - t0);
    }
    answerQuestions(ev);
    if (ev.state !== "working") resolveDone(ev);
  };
  const unsub = await host.onNoteTurn((ev) => {
    const now = Date.now();
    if (!activeTurnId) {
      if (!activeConversationId || ev.conversationId === activeConversationId) {
        answerQuestions(ev);
      }
      buffered.push({ ev, atMs: now });
      return;
    }
    processEvent(ev, now);
  });
  const unsubDraft = host.onNoteDraft
    ? await host.onNoteDraft((ev) => {
        const now = Date.now();
        if (!activeConversationId) {
          bufferedDrafts.push({ ev, atMs: now });
          return;
        }
        processDraft(ev, now);
      })
    : null;

  try {
    const start = await host.askInNote({
      mindId: options.mindId,
      words: options.words,
      pairingId: pairing.pairingId,
      purpose: { kind: "meeting-notes", templateId: options.templateId },
      ...(pairing.noteMode !== undefined ? { mode: pairing.noteMode } : {}),
      ...(pairing.requestModel ? { model: pairing.requestModel } : {}),
    });
    if (start.kind !== "started") {
      errors.push(`askInNote=${start.kind}`);
    } else {
      activeConversationId = start.conversationId;
      activeTurnId = start.turnId;
      for (const item of bufferedDrafts) processDraft(item.ev, item.atMs);
      bufferedDrafts.length = 0;
      for (const item of buffered) processEvent(item.ev, item.atMs);
      buffered.length = 0;
      const nowEv = await host.noteTurnNow(start.conversationId);
      if (nowEv) processEvent(nowEv, Date.now());
      let timerId: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        donePromise.then((value) => ({ status: "resolved" as const, value })),
        new Promise<{ status: "timeout" }>((resolve) => {
          timerId = setTimeout(() => resolve({ status: "timeout" }), timeoutMs);
        }),
      ]).finally(() => {
        if (timerId !== undefined) clearTimeout(timerId);
      });
      if (result.status === "timeout") {
        errors.push(`Timed out after ${(timeoutMs / 1000).toFixed(0)}s`);
        await host.stopInNote(start.conversationId).catch(() => undefined);
      } else {
        if (result.value.model) model = result.value.model;
        if (result.value.state !== "landed") {
          errors.push(
            `state=${result.value.state}${result.value.problem ? ` (${result.value.problem})` : ""}`,
          );
        }
      }
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  } finally {
    unsub();
    unsubDraft?.();
  }
  return {
    startedAtMs: t0,
    finishedAtMs: Date.now(),
    firstWordsMs,
    firstDraftMs,
    landedResultMs,
    conversationId: activeConversationId,
    turnId: activeTurnId,
    model,
    errors,
  };
}
