/**
 * `everyday` live-profile runner and reporter (#4392):
 *
 * Measures three everyday requests in both English and Simplified Chinese, across both arms —
 * inside a Note's conversation (with or without `--conversation-files`) and with the program alone
 * (standalone ACP in a folder holding the same files):
 *   1. A question on one ~300-page varied PDF with 8 planted facts at known pages.
 *   2. "Summarise this folder." over a Folder of 12 mixed-format Documents (MD, DOCX, PDF, XLSX).
 *   3. "Make the third paragraph shorter. Keep its numbers." on a 6-paragraph Note (no selection).
 *
 * Computes exact code-checked scores for every request beside the standard per-stretch timing and
 * Tool columns (`first words`, `on screen`, `total`, `model turns`, `our Tools`, `errors`).
 */
import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import crossSpawn from "cross-spawn";
import type {
  AgentClientId,
  NoteAnswer,
  NoteDraftEvent,
  NoteQuestion,
  NoteTurnEvent,
} from "../../src/core/api";
import {
  buildEverydayEditNote,
  buildEverydayFolderDocs,
  buildEverydayLargePdf,
  type EverydayEditFixture,
  type EverydayFolderFixture,
  type EverydayLargePdfFixture,
} from "./everydayFixtures";
import type { EverydayRequestKind } from "./everydayMeta";
import {
  type EverydayEditScore,
  type EverydayQuestionScore,
  type EverydaySummaryScore,
  extractNoteParagraphs,
  extractOpenedDocumentsFromStandaloneTools,
  extractOpenedDocumentsFromSteps,
  type StandaloneToolRecord,
  scoreEverydayEdit,
  scoreEverydayQuestion,
  scoreEverydaySummary,
  splitMarkdownParagraphs,
} from "./everydayScoring";
import type { LiveProgramId, ProgramSpec, PromptLang } from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  toNoteMode,
} from "./hostTypes";
import { type NativePermissionAsk, runNativeStandalone } from "./nativeStandalone";
import {
  buildAcceptProposalsUpdate,
  buildSeedNoteUpdate,
  countReadableSentences,
  inspectNoteSnapshot,
} from "./noteInspect";
import { detectWireProgramError, formatProgramError, formatWireErrorObject } from "./programError";
import type { OpenHostOptions } from "./shapeRegistry";
import {
  buildRequestProfile,
  type RequestProfile,
  renderPerRequestStretchTablesMarkdown,
  type TraceEvent,
  type WireEvent,
} from "./stretches";

const CANCEL_GRACE_MS = 10_000;
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface EverydayRunResult {
  readonly repeat: number;
  readonly arm: "note" | "standalone";
  readonly lang: PromptLang;
  readonly kind: EverydayRequestKind;
  readonly label: string;
  readonly prompt: string;
  readonly failed: boolean;
  readonly firstWordsMs: number | null;
  readonly onScreenMs: number | null;
  readonly totalMs: number | null;
  readonly modelTurns: number;
  readonly ourToolsCount: number;
  readonly ourToolsByName: Readonly<Record<string, number>>;
  readonly ourHandlingMs: number;
  readonly questionScore?: EverydayQuestionScore;
  readonly summaryScore?: EverydaySummaryScore;
  readonly editScore?: EverydayEditScore;
  readonly permissionAsks?: readonly NativePermissionAsk[];
  readonly reply: string;
  readonly noteText: string | null;
  readonly profile: RequestProfile;
  readonly errors: readonly string[];
}

export interface EverydayReport {
  readonly program: LiveProgramId;
  readonly title: string;
  readonly host: "source" | "app";
  readonly dryRun: boolean;
  readonly conversationFiles: boolean;
  readonly standaloneSupported: boolean;
  readonly mode: LiveConversationMode | null;
  readonly model: string | null;
  readonly repeats: number;
  readonly langs: readonly PromptLang[];
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly results: readonly EverydayRunResult[];
}

async function waitWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<
  { status: "resolved"; value: T } | { status: "rejected"; error: unknown } | { status: "timeout" }
> {
  let timerId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then(
        (value) => ({ status: "resolved" as const, value }),
        (error: unknown) => ({ status: "rejected" as const, error }),
      ),
      new Promise<{ status: "timeout" }>((resolve) => {
        timerId = setTimeout(() => resolve({ status: "timeout" }), timeoutMs);
      }),
    ]);
  } finally {
    if (timerId !== undefined) clearTimeout(timerId);
  }
}

async function readJsonl<T>(filePath: string): Promise<T[]> {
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
      // Ignore partial line.
    }
  }
  return out;
}

async function readTraceForTurn(
  dataDir: string,
  conversationId: string | null,
  turnId: string | null,
): Promise<TraceEvent[]> {
  if (!conversationId || !turnId) return [];
  const filePath = join(dataDir, "request-traces", conversationId, `${turnId}.jsonl`);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const events = await readJsonl<TraceEvent>(filePath);
    if (events.some((ev) => ev.event === "end")) return events;
    await delay(25);
  }
  return readJsonl<TraceEvent>(filePath);
}

async function waitForDocumentsReady(
  host: LiveCoreHost,
  docIds: readonly string[],
  timeoutMs: number,
): Promise<Awaited<ReturnType<LiveCoreHost["listDocuments"]>>> {
  const expected = new Set(docIds);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const docs = await host.listDocuments();
    const relevant = docs.filter((d) => expected.has(d.id));
    if (relevant.length === expected.size) {
      const broken = relevant.find((d) => d.status === "failed" || d.status === "no-text");
      if (broken) {
        throw new Error(`Document "${broken.name}" failed indexing (${broken.status}).`);
      }
      if (relevant.every((d) => d.status === "ready")) return relevant;
    }
    await delay(100);
  }
  throw new Error(
    `Timed out waiting for ${docIds.length} everyday Document(s) to finish indexing.`,
  );
}

function chooseAllowOnce(question: NoteQuestion): NoteAnswer {
  if (question.answers.includes("once")) return "once";
  return question.answers[0] ?? "once";
}

function summarizeOurTools(traceEvents: readonly TraceEvent[]): {
  count: number;
  byName: Record<string, number>;
  handlingMs: number;
} {
  const byName: Record<string, number> = {};
  let count = 0;
  let handlingMs = 0;
  for (const ev of traceEvents) {
    if (ev.event !== "tool.end") continue;
    const data = ev.data ?? {};
    const name = typeof data.name === "string" && data.name ? data.name : "tool";
    byName[name] = (byName[name] ?? 0) + 1;
    count += 1;
    if (typeof data.durationMs === "number" && Number.isFinite(data.durationMs)) {
      handlingMs += Math.max(0, data.durationMs);
    }
  }
  return { count, byName, handlingMs };
}

async function appendReplyLog(
  repliesFile: string | undefined,
  entry: {
    repeat: number;
    mode: "note" | "standalone";
    lang: PromptLang;
    shape: string;
    label: string;
    prompt: string;
    reply: string;
    noteText: string | null;
    errors: readonly string[];
  },
): Promise<void> {
  if (!repliesFile) return;
  await mkdir(dirname(repliesFile), { recursive: true });
  await appendFile(
    repliesFile,
    `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`,
    "utf8",
  );
}

interface NoteTurnRun {
  settled: NoteTurnEvent | null;
  startedAtMs: number;
  finishedAtMs: number;
  firstWordsMs: number | null;
  firstDraftMs: number | null;
  landedResultMs: number | null;
  noteAcceptMs?: number;
  wireEvents: WireEvent[];
  traceEvents: TraceEvent[];
  noteText: string;
  noteParagraphs: string[];
  modelUsed: string | null;
  errors: string[];
}

async function executeNoteTurn(options: {
  host: LiveCoreHost;
  runDataDir: string;
  wireOut: string;
  programId: LiveProgramId;
  customAcpCommand?: string;
  mindId: string;
  folderId: string;
  prompt: string;
  writesNote: boolean;
  mode?: LiveConversationMode;
  model?: string;
  timeoutMs: number;
}): Promise<NoteTurnRun> {
  const { host, runDataDir, wireOut, programId, mindId, folderId, prompt, writesNote, timeoutMs } =
    options;
  const noteMode = options.mode ? toNoteMode(options.mode) : undefined;
  const noteAgents = await host.listNoteAgents(mindId);
  const pairing = noteAgents.find((agent) => String(agent.client) === programId);
  if (!pairing) throw new Error(`Program "${programId}" unavailable in listNoteAgents.`);

  const modelInfo = await host.noteModels(mindId, null);
  if (noteMode !== undefined && options.mode !== undefined) {
    await applyVerifiedNoteMode(host, mindId, programId, options.mode, noteMode, modelInfo);
  }
  let requestModel: string | undefined;
  let modelUsed: string | null = programId === "goose" ? (options.model ?? null) : null;
  if (options.model && programId !== "goose") {
    const matched = modelInfo.models.find(
      (m) => m.value === options.model || m.resolvedModel === options.model,
    );
    if (!matched) throw new Error(`Model "${options.model}" is not available in the app.`);
    requestModel = matched.value;
    modelUsed = matched.value;
  } else if (modelInfo.chosenModel) {
    modelUsed ??= modelInfo.chosenModel;
  }

  const wireStartIdx = (await readJsonl<WireEvent>(wireOut)).length;
  const startedAtMs = Date.now();
  let firstWordsMs: number | null = null;
  let firstDraftMs: number | null = null;
  let landedResultMs: number | null = null;
  const answeredIds = new Set<string>();
  const errors: string[] = [];
  let activeConversationId: string | null = null;
  let activeTurnId: string | null = null;
  let settled: NoteTurnEvent | null = null;

  let resolveDone: (ev: NoteTurnEvent) => void = () => {};
  const donePromise = new Promise<NoteTurnEvent>((resolve) => {
    resolveDone = resolve;
  });
  const bufferedEvents: { ev: NoteTurnEvent; atMs: number }[] = [];
  const bufferedDrafts: { ev: NoteDraftEvent; atMs: number }[] = [];

  const answerQuestions = (ev: NoteTurnEvent) => {
    for (const q of ev.questions) {
      if (answeredIds.has(q.id)) continue;
      answeredIds.add(q.id);
      void host.answerInNote(ev.conversationId, q.id, chooseAllowOnce(q)).catch((err) => {
        errors.push(`answerInNote: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
  };

  const processDraftEvent = (ev: NoteDraftEvent, atMs: number) => {
    if (firstDraftMs !== null || ev.kind !== "delta" || ev.mindId !== mindId) return;
    if (activeConversationId && !ev.draftId.startsWith(`${activeConversationId}:`)) return;
    firstDraftMs = Math.max(0, atMs - startedAtMs);
  };

  const processTurnEvent = (ev: NoteTurnEvent, atMs: number) => {
    if (ev.turnId !== activeTurnId) return;
    if (firstWordsMs === null && ev.reply.trim().length > 0) {
      firstWordsMs = Math.max(0, atMs - startedAtMs);
    }
    if (landedResultMs === null && ev.doing?.kind === "landed" && ev.doing.what === "written") {
      landedResultMs = Math.max(0, atMs - startedAtMs);
    }
    if (
      landedResultMs === null &&
      ev.state === "landed" &&
      ev.applied.some((c) => c.mindId === mindId)
    ) {
      landedResultMs = Math.max(0, atMs - startedAtMs);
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
      bufferedEvents.push({ ev, atMs: now });
      return;
    }
    processTurnEvent(ev, now);
  });
  const unsubDraft = host.onNoteDraft
    ? await host.onNoteDraft((ev) => {
        const now = Date.now();
        if (!activeConversationId) {
          bufferedDrafts.push({ ev, atMs: now });
          return;
        }
        processDraftEvent(ev, now);
      })
    : null;

  try {
    const start = await host.askInNote({
      mindId,
      words: prompt,
      pairingId: pairing.id,
      conversationId: null,
      ...(noteMode !== undefined ? { mode: noteMode } : {}),
      ...(requestModel ? { model: requestModel } : {}),
    });
    if (start.kind !== "started") {
      errors.push(`askInNote=${start.kind}`);
    } else {
      activeConversationId = start.conversationId;
      activeTurnId = start.turnId;
      for (const item of bufferedDrafts) processDraftEvent(item.ev, item.atMs);
      bufferedDrafts.length = 0;
      for (const item of bufferedEvents) processTurnEvent(item.ev, item.atMs);
      bufferedEvents.length = 0;
      const nowEv = await host.noteTurnNow(start.conversationId);
      if (nowEv) processTurnEvent(nowEv, Date.now());
      const waited = await waitWithTimeout(donePromise, timeoutMs);
      if (waited.status === "timeout") {
        errors.push(`Timed out after ${(timeoutMs / 1000).toFixed(0)}s`);
        await host.stopInNote(start.conversationId).catch(() => undefined);
        const afterStop = await waitWithTimeout(donePromise, CANCEL_GRACE_MS);
        if (afterStop.status === "resolved") settled = afterStop.value;
      } else if (waited.status === "resolved") {
        settled = waited.value;
        if (waited.value.model) modelUsed = waited.value.model;
      } else {
        errors.push(waited.error instanceof Error ? waited.error.message : String(waited.error));
      }
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  } finally {
    unsub();
    unsubDraft?.();
  }

  const finishedAtMs = Date.now();
  let noteAcceptMs: number | undefined;
  let snapshot = await host.readMindSnapshot(mindId);
  const wroteApplied = (settled?.applied ?? []).some((c) => c.mindId === mindId);
  if ((writesNote || wroteApplied) && snapshot) {
    const acceptUpdate = buildAcceptProposalsUpdate(snapshot);
    if (acceptUpdate) {
      const a0 = Date.now();
      await host.applyMindUpdate(mindId, acceptUpdate);
      noteAcceptMs = Date.now() - a0;
      snapshot = await host.readMindSnapshot(mindId);
    }
  }
  const allDocuments = await host.listDocuments();
  const noteText = snapshot ? inspectNoteSnapshot(snapshot, allDocuments, folderId).text : "";
  const noteParagraphs = snapshot ? extractNoteParagraphs(snapshot) : [];

  const [allWire, traceEvents] = await Promise.all([
    readJsonl<WireEvent>(wireOut),
    readTraceForTurn(runDataDir, activeConversationId, activeTurnId),
  ]);
  const wireEvents = allWire
    .slice(wireStartIdx)
    .filter((ev) => ev.mode === "note" && ev.tsMs <= finishedAtMs + 50);

  const wireError = detectWireProgramError({
    wireEvents,
    reply: settled?.reply ?? "",
    programId,
  });
  if (wireError) {
    errors.push(formatProgramError(wireError));
  } else if (settled && settled.state !== "landed") {
    errors.push(`state=${settled.state}${settled.problem ? ` (${settled.problem})` : ""}`);
  }

  return {
    settled,
    startedAtMs,
    finishedAtMs,
    firstWordsMs,
    firstDraftMs,
    landedResultMs,
    ...(noteAcceptMs !== undefined ? { noteAcceptMs } : {}),
    wireEvents,
    traceEvents,
    noteText,
    noteParagraphs,
    modelUsed,
    errors,
  };
}

interface StandaloneTurnRun {
  startedAtMs: number;
  finishedAtMs: number;
  firstWordsMs: number | null;
  reply: string;
  toolCalls: StandaloneToolRecord[];
  wireEvents: WireEvent[];
  permissionAsks?: NativePermissionAsk[];
  errors: string[];
}

async function executeStandaloneTurn(options: {
  programId: LiveProgramId;
  model?: string;
  tapCommand: string;
  acpArgs: readonly string[];
  cwd: string;
  wireOut: string;
  prompt: string;
  timeoutMs: number;
}): Promise<StandaloneTurnRun> {
  const { programId, model, tapCommand, acpArgs, cwd, wireOut, prompt, timeoutMs } = options;
  const procWireStartIdx = (await readJsonl<WireEvent>(wireOut)).length;
  const startedAtMs = Date.now();
  const child = crossSpawn(tapCommand, [...acpArgs], {
    cwd,
    env: { ...process.env, INCARNAMIND_LIVE_TAP_MODE: "standalone" },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let nextId = 1;
  let closedReason: string | null = null;
  const pending = new Map<
    string,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >();
  const stderrChunks: string[] = [];
  let firstWordsMs: number | null = null;
  let reply = "";
  let updateError: string | null = null;
  let promptResult: Record<string, unknown> | null = null;
  let promptRejectError: string | null = null;
  let promptTimedOut = false;
  const toolCallsById = new Map<string, StandaloneToolRecord>();
  const toolCallsOrder: StandaloneToolRecord[] = [];
  const errors: string[] = [];

  const failAll = (reason: string) => {
    closedReason ??= reason;
    for (const entry of pending.values()) entry.reject(new Error(closedReason));
    pending.clear();
  };
  child.on("error", (err) => failAll(`Standalone spawn failed: ${err.message}`));
  child.stdin.on("error", (err) => failAll(`Standalone stdin error: ${err.message}`));
  child.stderr.on("data", (chunk: Buffer) => {
    if (stderrChunks.length < 20) stderrChunks.push(chunk.toString("utf8"));
  });
  child.on("close", (code, signal) => {
    const detail = stderrChunks.join("").trim().slice(0, 300);
    failAll(
      `Standalone exited (code=${code ?? "null"}, signal=${signal ?? "none"})${detail ? `: ${detail}` : ""}`,
    );
  });

  const write = (msg: unknown): boolean => {
    if (closedReason || child.stdin.destroyed || child.stdin.writableEnded) {
      failAll(closedReason ?? "Standalone stdin closed");
      return false;
    }
    child.stdin.write(`${JSON.stringify(msg)}\n`, (err) => {
      if (err) failAll(`Standalone stdin write failed: ${err.message}`);
    });
    return true;
  };

  const sendRequest = (method: string, params: Record<string, unknown>) => {
    const id = nextId++;
    const key = String(id);
    const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
      if (closedReason) {
        reject(new Error(closedReason));
        return;
      }
      pending.set(key, { resolve, reject });
      if (!write({ jsonrpc: "2.0", id, method, params })) {
        pending.delete(key);
        reject(new Error(closedReason ?? "Standalone stdin closed"));
      }
    });
    return { key, promise };
  };

  const request = async (method: string, params: Record<string, unknown>, reqTimeoutMs: number) => {
    const { key, promise } = sendRequest(method, params);
    const outcome = await waitWithTimeout(promise, reqTimeoutMs);
    if (outcome.status === "resolved") return outcome.value;
    if (outcome.status === "rejected") throw outcome.error;
    pending.delete(key);
    throw new Error(`Timeout after ${Math.round(reqTimeoutMs / 1000)}s waiting for ${method}`);
  };

  let buf = "";
  child.stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let nl = buf.indexOf("\n");
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.startsWith("{")) {
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          if (parsed.method === "session/request_permission" && parsed.id !== undefined) {
            const params = (parsed.params ?? {}) as Record<string, unknown>;
            const opts = Array.isArray(params.options) ? params.options : [];
            const allowOnce = opts.find(
              (o) =>
                o && typeof o === "object" && (o as Record<string, unknown>).kind === "allow_once",
            ) as Record<string, unknown> | undefined;
            write({
              jsonrpc: "2.0",
              id: parsed.id,
              result: allowOnce
                ? { outcome: { outcome: "selected", optionId: allowOnce.optionId } }
                : { outcome: { outcome: "cancelled" } },
            });
          } else if (parsed.method === "session/update") {
            const update = ((parsed.params as Record<string, unknown> | undefined)?.update ??
              {}) as Record<string, unknown>;
            const updateKind = String(update.sessionUpdate ?? "");
            if (
              updateKind === "agent_message_chunk" &&
              (update.content as Record<string, unknown> | undefined)?.type !== "error"
            ) {
              const text = String(
                (update.content as Record<string, unknown> | undefined)?.text ?? "",
              );
              if (text) {
                reply += text;
                if (firstWordsMs === null && text.trim().length > 0) {
                  firstWordsMs = Date.now() - startedAtMs;
                }
              }
            } else if (updateKind === "tool_call" || updateKind === "tool_call_update") {
              const callId =
                typeof update.toolCallId === "string" && update.toolCallId
                  ? update.toolCallId
                  : `anon-${toolCallsOrder.length}`;
              const prev = toolCallsById.get(callId);
              const rawInput =
                update.rawInput && typeof update.rawInput === "object"
                  ? (update.rawInput as Record<string, unknown>)
                  : undefined;
              const locations = Array.isArray(update.locations)
                ? (update.locations as { path?: unknown }[])
                : undefined;
              const merged: StandaloneToolRecord = {
                kind: typeof update.kind === "string" ? update.kind : prev?.kind,
                title: typeof update.title === "string" ? update.title : prev?.title,
                rawInput:
                  rawInput && Object.keys(rawInput).length > 0
                    ? { ...(prev?.rawInput ?? {}), ...rawInput }
                    : prev?.rawInput,
                locations: locations && locations.length > 0 ? locations : prev?.locations,
              };
              if (!prev) {
                toolCallsOrder.push(merged);
              } else {
                const idx = toolCallsOrder.indexOf(prev);
                if (idx >= 0) toolCallsOrder[idx] = merged;
              }
              toolCallsById.set(callId, merged);
            } else if (
              updateKind === "error" ||
              updateKind.endsWith("_error") ||
              update.error !== undefined ||
              (update.content as Record<string, unknown> | undefined)?.type === "error"
            ) {
              const msg = formatWireErrorObject(
                update.error ??
                  (update.content as Record<string, unknown> | undefined)?.text ??
                  update.content ??
                  update.message ??
                  update,
              );
              if (msg) updateError ??= msg;
            }
          } else if (parsed.id !== undefined && parsed.id !== null) {
            const entry = pending.get(String(parsed.id));
            if (entry) {
              pending.delete(String(parsed.id));
              if (parsed.error) {
                const msg = formatWireErrorObject(parsed.error) || JSON.stringify(parsed.error);
                entry.reject(new Error(msg));
              } else {
                entry.resolve((parsed.result ?? {}) as Record<string, unknown>);
              }
            }
          }
        } catch {
          // Ignore non-JSON lines.
        }
      }
      nl = buf.indexOf("\n");
    }
  });

  try {
    await request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "incarnamind-live-profile", version: "1.0.0" },
      },
      Math.min(timeoutMs, 30_000),
    );
    const created = await request(
      "session/new",
      { cwd, mcpServers: [] },
      Math.min(timeoutMs, 30_000),
    );
    const sessionId = String(created.sessionId ?? "");
    if (!sessionId) throw new Error("Standalone session/new returned no sessionId.");

    if (model && programId !== "goose") {
      await request(
        "session/set_model",
        { sessionId, modelId: model },
        Math.min(timeoutMs, 15_000),
      ).catch(() => undefined);
    }

    const { key, promise } = sendRequest("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: prompt }],
    });
    const outcome = await waitWithTimeout(promise, timeoutMs);
    if (outcome.status === "resolved") {
      promptResult = outcome.value;
    } else if (outcome.status === "rejected") {
      promptRejectError =
        outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
    } else {
      promptTimedOut = true;
      errors.push(`Timeout after ${Math.round(timeoutMs / 1000)}s waiting for session/prompt`);
      if (write({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } })) {
        await waitWithTimeout(promise, CANCEL_GRACE_MS);
      }
      pending.delete(key);
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  } finally {
    try {
      child.stdin.end();
    } catch {
      // Ignore stdin close error.
    }
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await delay(200);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  }

  const finishedAtMs = Date.now();
  const allWire = await readJsonl<WireEvent>(wireOut);
  const wireEvents = allWire
    .slice(procWireStartIdx)
    .filter((ev) => ev.mode === "standalone" && ev.tsMs <= finishedAtMs + 50);

  const wireError = detectWireProgramError({
    wireEvents,
    reply,
    programId,
    promptResult,
  });
  if (wireError) {
    errors.push(formatProgramError(wireError));
  } else if (updateError) {
    errors.push(formatProgramError({ source: "wire-frame", message: updateError }));
  } else if (promptRejectError) {
    errors.push(`program error: ${promptRejectError}`);
  } else if (!promptTimedOut && errors.length === 0 && reply.trim().length === 0) {
    errors.push("Standalone turn produced empty reply");
  }

  return {
    startedAtMs,
    finishedAtMs,
    firstWordsMs,
    reply,
    toolCalls: toolCallsOrder,
    wireEvents,
    errors,
  };
}

async function prepareHostProgram(
  host: LiveCoreHost,
  lang: PromptLang,
  programId: LiveProgramId,
  customAcpCommand?: string,
): Promise<void> {
  await host.setLanguage(lang === "zh" ? "zh-CN" : "en");
  await host.setAgentsEnabled(true);
  if (programId === "custom-acp") {
    if (!customAcpCommand) throw new Error("custom-acp requires --command (or --dry-run).");
    await host.setCustomAcpCommand(customAcpCommand);
  } else {
    await host.setOwnAiProgram(programId as unknown as AgentClientId, true);
  }
}

async function runNoteEverydayRequest(options: {
  repeat: number;
  lang: PromptLang;
  kind: EverydayRequestKind;
  openHost: (opts: OpenHostOptions) => Promise<LiveCoreHost>;
  workspaceDir: string;
  wireOut: string;
  programId: LiveProgramId;
  customAcpCommand?: string;
  conversationFiles: boolean;
  mode?: LiveConversationMode;
  model?: string;
  timeoutMs: number;
  repliesFile?: string;
  largePdf: EverydayLargePdfFixture;
  folder: EverydayFolderFixture;
  edit: EverydayEditFixture;
}): Promise<{ result: EverydayRunResult; modelUsed: string | null }> {
  const { repeat, lang, kind, workspaceDir, wireOut, programId, timeoutMs, repliesFile } = options;
  const tag = `everyday-note-${kind}-${lang}-r${repeat}`;
  const runDataDir = join(workspaceDir, `data-${tag}`);
  const runAppHome = join(workspaceDir, `app-home-${tag}`);
  const fixtureDir = join(workspaceDir, `files-${tag}`);
  await mkdir(fixtureDir, { recursive: true });

  const host = await options.openHost({
    dataDir: runDataDir,
    appHome: runAppHome,
  });

  try {
    await prepareHostProgram(host, lang, programId, options.customAcpCommand);

    if (kind === "question") {
      const pdfPath = join(fixtureDir, options.largePdf.filename);
      await writeFile(pdfPath, options.largePdf.pdfBytes);
      const folderId = await host.createFolder(options.largePdf.folderName);
      const docIds = await host.addDocuments([pdfPath]);
      const docs = await waitForDocumentsReady(host, docIds, Math.min(timeoutMs, 120_000));
      for (const id of docIds) await host.assignDocumentGroup(id, folderId);
      const docNameById = new Map(docs.map((d) => [d.id, d.name]));

      const mindId = await host.createMind(
        lang === "zh" ? "大型报告问答" : "Large PDF Question",
        folderId,
      );
      const turn = await executeNoteTurn({
        host,
        runDataDir,
        wireOut,
        programId,
        ...(options.customAcpCommand ? { customAcpCommand: options.customAcpCommand } : {}),
        mindId,
        folderId,
        prompt: options.largePdf.prompt,
        writesNote: false,
        ...(options.mode ? { mode: options.mode } : {}),
        ...(options.model ? { model: options.model } : {}),
        timeoutMs,
      });
      const reply = turn.settled?.reply ?? "";
      const failed = turn.errors.length > 0;
      const openedDocuments = extractOpenedDocumentsFromSteps(
        turn.settled?.steps ?? [],
        docNameById,
      );
      const questionScore = failed
        ? undefined
        : scoreEverydayQuestion({
            reply,
            expectedFigure: options.largePdf.targetFact.figure,
            expectedPage: options.largePdf.targetFact.page ?? 1,
            openedDocuments,
          });
      const ourTools = summarizeOurTools(turn.traceEvents);
      const label = "1: Question (300p PDF)";
      const profile = buildRequestProfile({
        repeat,
        mode: "note",
        lang,
        shape: "everyday-question",
        label,
        startedAtMs: turn.startedAtMs,
        finishedAtMs: turn.finishedAtMs,
        firstWordsMs: turn.firstWordsMs,
        firstDraftMs: turn.firstDraftMs,
        landedResultMs: turn.landedResultMs,
        wireEvents: turn.wireEvents,
        traceEvents: turn.traceEvents,
        noteSummary: "—",
        checkCounts: null,
        errors: [...turn.errors],
      });
      await appendReplyLog(repliesFile, {
        repeat,
        mode: "note",
        lang,
        shape: "everyday-question",
        label,
        prompt: options.largePdf.prompt,
        reply,
        noteText: turn.noteText,
        errors: turn.errors,
      });
      return {
        modelUsed: turn.modelUsed,
        result: {
          repeat,
          arm: "note",
          lang,
          kind,
          label,
          prompt: options.largePdf.prompt,
          failed,
          firstWordsMs: failed ? null : profile.firstWordsMs,
          onScreenMs: failed ? null : profile.resultOnScreenMs,
          totalMs: failed ? null : profile.totalMs,
          modelTurns: profile.totals.modelTurns,
          ourToolsCount: ourTools.count,
          ourToolsByName: ourTools.byName,
          ourHandlingMs: ourTools.handlingMs,
          ...(questionScore ? { questionScore } : {}),
          reply,
          noteText: turn.noteText,
          profile,
          errors: turn.errors,
        },
      };
    }

    if (kind === "summary") {
      const filePaths: string[] = [];
      for (const doc of options.folder.documents) {
        const dst = join(fixtureDir, doc.filename);
        await writeFile(dst, doc.content);
        filePaths.push(dst);
      }
      const folderId = await host.createFolder(options.folder.folderName);
      const docIds = await host.addDocuments(filePaths);
      const docs = await waitForDocumentsReady(host, docIds, Math.min(timeoutMs, 120_000));
      for (const id of docIds) await host.assignDocumentGroup(id, folderId);
      const docNameById = new Map(docs.map((d) => [d.id, d.name]));

      const mindId = await host.createMind(
        lang === "zh" ? "文件夹摘要笔记" : "Folder Summary Note",
        folderId,
      );
      const turn = await executeNoteTurn({
        host,
        runDataDir,
        wireOut,
        programId,
        ...(options.customAcpCommand ? { customAcpCommand: options.customAcpCommand } : {}),
        mindId,
        folderId,
        prompt: options.folder.prompt,
        writesNote: true,
        ...(options.mode ? { mode: options.mode } : {}),
        ...(options.model ? { model: options.model } : {}),
        timeoutMs,
      });
      const reply = turn.settled?.reply ?? "";
      const failed = turn.errors.length > 0;
      const openedDocuments = extractOpenedDocumentsFromSteps(
        turn.settled?.steps ?? [],
        docNameById,
      );
      const knownDocuments = options.folder.documents.map((d) => d.filename);
      const summaryScore = failed
        ? undefined
        : scoreEverydaySummary({
            text: turn.noteText,
            facts: options.folder.facts,
            openedDocuments,
            knownDocuments,
          });
      const ourTools = summarizeOurTools(turn.traceEvents);
      const label = "2: Summary (12-doc Folder)";
      const profile = buildRequestProfile({
        repeat,
        mode: "note",
        lang,
        shape: "everyday-summary",
        label,
        startedAtMs: turn.startedAtMs,
        finishedAtMs: turn.finishedAtMs,
        firstWordsMs: turn.firstWordsMs,
        firstDraftMs: turn.firstDraftMs,
        landedResultMs: turn.landedResultMs,
        wireEvents: turn.wireEvents,
        traceEvents: turn.traceEvents,
        ...(turn.noteAcceptMs !== undefined ? { noteAcceptMs: turn.noteAcceptMs } : {}),
        noteSummary: turn.noteText.trim().length > 0 ? "yes" : "no",
        checkCounts: null,
        errors: [...turn.errors],
      });
      await appendReplyLog(repliesFile, {
        repeat,
        mode: "note",
        lang,
        shape: "everyday-summary",
        label,
        prompt: options.folder.prompt,
        reply,
        noteText: turn.noteText,
        errors: turn.errors,
      });
      return {
        modelUsed: turn.modelUsed,
        result: {
          repeat,
          arm: "note",
          lang,
          kind,
          label,
          prompt: options.folder.prompt,
          failed,
          firstWordsMs: failed ? null : profile.firstWordsMs,
          onScreenMs: failed ? null : profile.resultOnScreenMs,
          totalMs: failed ? null : profile.totalMs,
          modelTurns: profile.totals.modelTurns,
          ourToolsCount: ourTools.count,
          ourToolsByName: ourTools.byName,
          ourHandlingMs: ourTools.handlingMs,
          ...(summaryScore ? { summaryScore } : {}),
          reply,
          noteText: turn.noteText,
          profile,
          errors: turn.errors,
        },
      };
    }

    // kind === "edit"
    const folderId = await host.createFolder(options.edit.folderName);
    const mindId = await host.createMind(options.edit.noteTitle, folderId);
    const baseSnap = await host.readMindSnapshot(mindId);
    await host.applyMindUpdate(
      mindId,
      buildSeedNoteUpdate(options.edit.paragraphs.join("\n"), baseSnap),
    );
    const seedDeadline = Date.now() + 5_000;
    let readable = 0;
    while (Date.now() < seedDeadline) {
      const snap = await host.readMindSnapshot(mindId);
      if (snap) {
        readable = countReadableSentences(snap);
        if (readable > 0) break;
      }
      await delay(50);
    }
    if (readable === 0) {
      throw new Error(`Seeded Note ${mindId} for everyday edit is unreadable by core.`);
    }

    const turn = await executeNoteTurn({
      host,
      runDataDir,
      wireOut,
      programId,
      ...(options.customAcpCommand ? { customAcpCommand: options.customAcpCommand } : {}),
      mindId,
      folderId,
      prompt: options.edit.prompt,
      writesNote: true,
      ...(options.mode ? { mode: options.mode } : {}),
      ...(options.model ? { model: options.model } : {}),
      timeoutMs,
    });
    const reply = turn.settled?.reply ?? "";
    const failed = turn.errors.length > 0;
    const editScore = failed
      ? undefined
      : scoreEverydayEdit({
          beforeParagraphs: options.edit.paragraphs,
          afterParagraphs: turn.noteParagraphs,
          targetIndex: options.edit.targetIndex,
        });
    const ourTools = summarizeOurTools(turn.traceEvents);
    const label = "3: Edit (3rd paragraph)";
    const profile = buildRequestProfile({
      repeat,
      mode: "note",
      lang,
      shape: "everyday-edit",
      label,
      startedAtMs: turn.startedAtMs,
      finishedAtMs: turn.finishedAtMs,
      firstWordsMs: turn.firstWordsMs,
      firstDraftMs: turn.firstDraftMs,
      landedResultMs: turn.landedResultMs,
      wireEvents: turn.wireEvents,
      traceEvents: turn.traceEvents,
      ...(turn.noteAcceptMs !== undefined ? { noteAcceptMs: turn.noteAcceptMs } : {}),
      noteSummary: turn.noteParagraphs.length > 0 ? "yes" : "no",
      checkCounts: null,
      errors: [...turn.errors],
    });
    const finalNoteText = turn.noteParagraphs.join("\n\n");
    await appendReplyLog(repliesFile, {
      repeat,
      mode: "note",
      lang,
      shape: "everyday-edit",
      label,
      prompt: options.edit.prompt,
      reply,
      noteText: finalNoteText,
      errors: turn.errors,
    });
    return {
      modelUsed: turn.modelUsed,
      result: {
        repeat,
        arm: "note",
        lang,
        kind,
        label,
        prompt: options.edit.prompt,
        failed,
        firstWordsMs: failed ? null : profile.firstWordsMs,
        onScreenMs: failed ? null : profile.resultOnScreenMs,
        totalMs: failed ? null : profile.totalMs,
        modelTurns: profile.totals.modelTurns,
        ourToolsCount: ourTools.count,
        ourToolsByName: ourTools.byName,
        ourHandlingMs: ourTools.handlingMs,
        ...(editScore ? { editScore } : {}),
        reply,
        noteText: finalNoteText,
        profile,
        errors: turn.errors,
      },
    };
  } finally {
    await host.close().catch(() => {});
  }
}

async function otherFilesIn(dir: string, allowedFile: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await otherFilesIn(path, allowedFile)));
    else if (path !== allowedFile || !entry.isFile()) found.push(path);
  }
  return found;
}

async function runStandaloneEverydayRequest(options: {
  repeat: number;
  lang: PromptLang;
  kind: EverydayRequestKind;
  workspaceDir: string;
  tapShim: string;
  acpArgs: readonly string[];
  wireOut: string;
  programId: LiveProgramId;
  model?: string;
  timeoutMs: number;
  repliesFile?: string;
  largePdf: EverydayLargePdfFixture;
  folder: EverydayFolderFixture;
  edit: EverydayEditFixture;
}): Promise<EverydayRunResult> {
  const { repeat, lang, kind, workspaceDir, tapShim, acpArgs, wireOut, programId, timeoutMs } =
    options;
  const cwd = join(workspaceDir, `standalone-everyday-${kind}-${lang}-r${repeat}`);
  await mkdir(cwd, { recursive: true });
  const execute = (prompt: string) =>
    programId === "claude-code" || programId === "codex"
      ? runNativeStandalone({
          program: programId,
          command: tapShim,
          cwd,
          prompt,
          timeoutMs,
          ...(options.model ? { model: options.model } : {}),
        })
      : executeStandaloneTurn({
          programId,
          ...(options.model ? { model: options.model } : {}),
          tapCommand: tapShim,
          acpArgs,
          cwd,
          wireOut,
          prompt,
          timeoutMs,
        });

  if (kind === "question") {
    await writeFile(join(cwd, options.largePdf.filename), options.largePdf.pdfBytes);
    const turn = await execute(options.largePdf.prompt);
    const failed = turn.errors.length > 0;
    const openedDocuments = extractOpenedDocumentsFromStandaloneTools(turn.toolCalls, [
      options.largePdf.filename,
    ]);
    const questionScore = failed
      ? undefined
      : scoreEverydayQuestion({
          reply: turn.reply,
          expectedFigure: options.largePdf.targetFact.figure,
          expectedPage: options.largePdf.targetFact.page ?? 1,
          openedDocuments,
        });
    const label = "1: Question (300p PDF)";
    const profile = buildRequestProfile({
      repeat,
      mode: "standalone",
      lang,
      shape: "everyday-question",
      label,
      startedAtMs: turn.startedAtMs,
      finishedAtMs: turn.finishedAtMs,
      firstWordsMs: turn.firstWordsMs,
      wireEvents: turn.wireEvents,
      traceEvents: [],
      noteSummary: "—",
      checkCounts: null,
      errors: [...turn.errors],
    });
    await appendReplyLog(options.repliesFile, {
      repeat,
      mode: "standalone",
      lang,
      shape: "everyday-question",
      label,
      prompt: options.largePdf.prompt,
      reply: turn.reply,
      noteText: null,
      errors: turn.errors,
    });
    return {
      repeat,
      arm: "standalone",
      lang,
      kind,
      label,
      prompt: options.largePdf.prompt,
      failed,
      firstWordsMs: failed ? null : profile.firstWordsMs,
      onScreenMs: failed ? null : profile.resultOnScreenMs,
      totalMs: failed ? null : profile.totalMs,
      modelTurns: profile.totals.modelTurns,
      ourToolsCount: 0,
      ourToolsByName: {},
      ourHandlingMs: 0,
      ...(questionScore ? { questionScore } : {}),
      ...(turn.permissionAsks ? { permissionAsks: turn.permissionAsks } : {}),
      reply: turn.reply,
      noteText: null,
      profile,
      errors: turn.errors,
    };
  }

  if (kind === "summary") {
    for (const doc of options.folder.documents) {
      await writeFile(join(cwd, doc.filename), doc.content);
    }
    const turn = await execute(options.folder.prompt);
    const failed = turn.errors.length > 0;
    const knownDocuments = options.folder.documents.map((d) => d.filename);
    const openedDocuments = extractOpenedDocumentsFromStandaloneTools(
      turn.toolCalls,
      knownDocuments,
    );
    const summaryScore = failed
      ? undefined
      : scoreEverydaySummary({
          text: turn.reply,
          facts: options.folder.facts,
          openedDocuments,
          knownDocuments,
        });
    const label = "2: Summary (12-doc Folder)";
    const profile = buildRequestProfile({
      repeat,
      mode: "standalone",
      lang,
      shape: "everyday-summary",
      label,
      startedAtMs: turn.startedAtMs,
      finishedAtMs: turn.finishedAtMs,
      firstWordsMs: turn.firstWordsMs,
      wireEvents: turn.wireEvents,
      traceEvents: [],
      noteSummary: "—",
      checkCounts: null,
      errors: [...turn.errors],
    });
    await appendReplyLog(options.repliesFile, {
      repeat,
      mode: "standalone",
      lang,
      shape: "everyday-summary",
      label,
      prompt: options.folder.prompt,
      reply: turn.reply,
      noteText: null,
      errors: turn.errors,
    });
    return {
      repeat,
      arm: "standalone",
      lang,
      kind,
      label,
      prompt: options.folder.prompt,
      failed,
      firstWordsMs: failed ? null : profile.firstWordsMs,
      onScreenMs: failed ? null : profile.resultOnScreenMs,
      totalMs: failed ? null : profile.totalMs,
      modelTurns: profile.totals.modelTurns,
      ourToolsCount: 0,
      ourToolsByName: {},
      ourHandlingMs: 0,
      ...(summaryScore ? { summaryScore } : {}),
      ...(turn.permissionAsks ? { permissionAsks: turn.permissionAsks } : {}),
      reply: turn.reply,
      noteText: null,
      profile,
      errors: turn.errors,
    };
  }

  // kind === "edit"
  const noteFilePath = join(cwd, options.edit.standaloneFilename);
  await writeFile(noteFilePath, `${options.edit.paragraphs.join("\n\n")}\n`, "utf8");
  const turn = await execute(options.edit.prompt);
  let afterText = "";
  let otherFilesUnchanged = false;
  try {
    afterText = await readFile(noteFilePath, "utf8");
    otherFilesUnchanged = (await otherFilesIn(cwd, noteFilePath)).length === 0;
  } catch (err) {
    turn.errors.push(
      `Read edited file failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const failed = turn.errors.length > 0;
  const editScore = failed
    ? undefined
    : scoreEverydayEdit({
        beforeParagraphs: options.edit.paragraphs,
        afterParagraphs: splitMarkdownParagraphs(afterText),
        targetIndex: options.edit.targetIndex,
        otherFilesUnchanged,
      });
  const label = "3: Edit (3rd paragraph)";
  const profile = buildRequestProfile({
    repeat,
    mode: "standalone",
    lang,
    shape: "everyday-edit",
    label,
    startedAtMs: turn.startedAtMs,
    finishedAtMs: turn.finishedAtMs,
    firstWordsMs: turn.firstWordsMs,
    wireEvents: turn.wireEvents,
    traceEvents: [],
    noteSummary: "—",
    checkCounts: null,
    errors: [...turn.errors],
  });
  await appendReplyLog(options.repliesFile, {
    repeat,
    mode: "standalone",
    lang,
    shape: "everyday-edit",
    label,
    prompt: options.edit.prompt,
    reply: turn.reply,
    noteText: afterText,
    errors: turn.errors,
  });
  return {
    repeat,
    arm: "standalone",
    lang,
    kind,
    label,
    prompt: options.edit.prompt,
    failed,
    firstWordsMs: failed ? null : profile.firstWordsMs,
    onScreenMs: failed ? null : profile.resultOnScreenMs,
    totalMs: failed ? null : profile.totalMs,
    modelTurns: profile.totals.modelTurns,
    ourToolsCount: 0,
    ourToolsByName: {},
    ourHandlingMs: 0,
    ...(editScore ? { editScore } : {}),
    ...(turn.permissionAsks ? { permissionAsks: turn.permissionAsks } : {}),
    reply: turn.reply,
    noteText: afterText,
    profile,
    errors: turn.errors,
  };
}

export function everydayArmOrder(
  repeat: number,
  standaloneSupported: boolean,
): ("note" | "standalone")[] {
  if (!standaloneSupported) return ["note"];
  return repeat % 2 === 1 ? ["note", "standalone"] : ["standalone", "note"];
}

export async function runEveryday(options: {
  spec: ProgramSpec;
  programId: LiveProgramId;
  programTitle: string;
  hostKind: "source" | "app";
  dryRun: boolean;
  conversationFiles: boolean;
  repeats: number;
  langs: readonly PromptLang[];
  mode?: LiveConversationMode;
  model?: string;
  timeoutMs: number;
  startedAt: string;
  workspaceDir: string;
  tapShim: string;
  wireOut: string;
  repliesFile?: string;
  openHost: (opts: OpenHostOptions) => Promise<LiveCoreHost>;
}): Promise<EverydayReport> {
  const { spec, programId, programTitle, hostKind, dryRun, conversationFiles, repeats, langs } =
    options;
  const standaloneSupported =
    spec.id === "custom-acp" ||
    spec.id === "claude-code" ||
    spec.id === "codex" ||
    spec.acpArgs.length > 0;
  const standaloneArgs: readonly string[] = spec.id === "custom-acp" ? [] : spec.acpArgs;
  const results: EverydayRunResult[] = [];
  let modelUsed: string | null = options.model ?? null;
  const modelByRequest = new Map<string, string>();

  const fixturesByLang = new Map<
    PromptLang,
    {
      largePdf: EverydayLargePdfFixture;
      folder: EverydayFolderFixture;
      edit: EverydayEditFixture;
    }
  >();
  for (const lang of langs) {
    fixturesByLang.set(lang, {
      largePdf: buildEverydayLargePdf(lang),
      folder: buildEverydayFolderDocs(lang),
      edit: buildEverydayEditNote(lang),
    });
  }

  const kinds: readonly EverydayRequestKind[] = ["question", "summary", "edit"];

  for (let repeat = 1; repeat <= repeats; repeat += 1) {
    for (const lang of langs) {
      const fx = fixturesByLang.get(lang);
      if (!fx) continue;
      for (const arm of everydayArmOrder(repeat, standaloneSupported)) {
        for (const kind of kinds) {
          if (arm === "note") {
            const noteRun = await runNoteEverydayRequest({
              repeat,
              lang,
              kind,
              openHost: options.openHost,
              workspaceDir: options.workspaceDir,
              wireOut: options.wireOut,
              programId,
              ...(programId === "custom-acp" ? { customAcpCommand: options.tapShim } : {}),
              conversationFiles,
              ...(options.mode ? { mode: options.mode } : {}),
              ...(options.model ? { model: options.model } : {}),
              timeoutMs: options.timeoutMs,
              ...(options.repliesFile ? { repliesFile: options.repliesFile } : {}),
              ...fx,
            });
            results.push(noteRun.result);
            if (noteRun.modelUsed) {
              modelUsed = noteRun.modelUsed;
              modelByRequest.set(`${lang}:${kind}`, noteRun.modelUsed);
            }
          } else {
            const standaloneModel =
              options.model ??
              (programId === "claude-code" || programId === "codex"
                ? (modelByRequest.get(`${lang}:${kind}`) ?? null)
                : null);
            const standaloneResult = await runStandaloneEverydayRequest({
              repeat,
              lang,
              kind,
              workspaceDir: options.workspaceDir,
              tapShim: options.tapShim,
              acpArgs: standaloneArgs,
              wireOut: options.wireOut,
              programId,
              ...(standaloneModel ? { model: standaloneModel } : {}),
              timeoutMs: options.timeoutMs,
              ...(options.repliesFile ? { repliesFile: options.repliesFile } : {}),
              ...fx,
            });
            results.push(standaloneResult);
          }
        }
      }
    }
  }

  return {
    program: programId,
    title: programTitle,
    host: hostKind,
    dryRun,
    conversationFiles,
    standaloneSupported,
    mode: options.mode ?? null,
    model: modelUsed,
    repeats,
    langs: [...langs],
    startedAt: options.startedAt,
    finishedAt: new Date().toISOString(),
    results,
  };
}

const fmtSec = (ms: number | null | undefined): string =>
  ms === null || ms === undefined ? "—" : (ms / 1000).toFixed(2);

const esc = (text: string): string => text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const lo = sorted[mid - 1];
  const hi = sorted[mid];
  return lo !== undefined && hi !== undefined ? Math.round((lo + hi) / 2) : null;
};

export const isEverydayRowFailed = (row: Pick<EverydayRunResult, "failed" | "errors">): boolean =>
  row.failed === true || row.errors.length > 0;

export interface EverydayMedianRow {
  readonly arm: "note" | "standalone";
  readonly lang: PromptLang;
  readonly kind: EverydayRequestKind;
  readonly label: string;
  readonly totalCount: number;
  readonly succeededCount: number;
  readonly failedCount: number;
  readonly passedCount: number;
  readonly firstWordsMs: number | null;
  readonly onScreenMs: number | null;
  readonly totalMs: number | null;
  readonly modelTurns: number | null;
  readonly ourToolsCount: number | null;
}

/**
 * Computes per-(arm, lang, request) medians over successful runs only, leaving failed rows out of
 * every median while tracking how many failed.
 */
export function summarizeEverydayMedians(
  results: readonly EverydayRunResult[],
): EverydayMedianRow[] {
  const groups = new Map<string, EverydayRunResult[]>();
  for (const row of results) {
    const key = `${row.arm}:${row.lang}:${row.kind}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  const out: EverydayMedianRow[] = [];
  for (const group of groups.values()) {
    const first = group[0];
    if (!first) continue;
    const succeeded = group.filter((r) => !isEverydayRowFailed(r));
    const failedCount = group.length - succeeded.length;
    const passedCount = succeeded.filter(
      (r) =>
        r.questionScore?.passed === true ||
        r.summaryScore?.passed === true ||
        r.editScore?.passed === true,
    ).length;
    out.push({
      arm: first.arm,
      lang: first.lang,
      kind: first.kind,
      label: first.label,
      totalCount: group.length,
      succeededCount: succeeded.length,
      failedCount,
      passedCount,
      firstWordsMs: median(
        succeeded.map((r) => r.firstWordsMs).filter((v): v is number => v !== null),
      ),
      onScreenMs: median(succeeded.map((r) => r.onScreenMs).filter((v): v is number => v !== null)),
      totalMs: median(succeeded.map((r) => r.totalMs).filter((v): v is number => v !== null)),
      modelTurns: median(succeeded.map((r) => r.modelTurns)),
      ourToolsCount: median(succeeded.map((r) => r.ourToolsCount)),
    });
  }
  return out;
}

function formatScoreCell(row: EverydayRunResult): string {
  if (isEverydayRowFailed(row)) return "failed";
  if (row.questionScore) {
    const q = row.questionScore;
    const pages = q.namedPages.length > 0 ? q.namedPages.join(",") : "none";
    const opened = q.openedDocuments.length > 0 ? q.openedDocuments.join(", ") : "none";
    return `fig:${q.figureExact ? "yes" : "no"} · page:${pages} (${q.pageMatches ? "yes" : "no"}) · opened:${opened}`;
  }
  if (row.summaryScore) {
    const s = row.summaryScore;
    return `facts:${s.factsMatched}/${s.factsTotal} · opened:${s.openedCount}/${s.openedTotal}`;
  }
  if (row.editScore) {
    const e = row.editScore;
    const kept = e.expectedNumbers.length - e.missingNumbers.length;
    return `only3rd:${e.onlyThirdChanged ? "yes" : "no"}${e.otherFilesUnchanged === undefined ? "" : ` · other-files:${e.otherFilesUnchanged ? "unchanged" : "changed"}`} · shorter:${e.beforeChars}->${e.afterChars} (${e.isShorter ? "yes" : "no"}) · nums:${kept}/${e.expectedNumbers.length} (${e.allNumbersKept ? "yes" : "no"})`;
  }
  return "—";
}

function formatOurToolsCell(row: EverydayRunResult): string {
  if (row.ourToolsCount === 0) return "0";
  const names = Object.entries(row.ourToolsByName)
    .map(([name, count]) => (count > 1 ? `${name}×${count}` : name))
    .join(", ");
  return `${row.ourToolsCount} (${row.ourHandlingMs}ms: ${names})`;
}

export function renderEverydayMarkdown(report: EverydayReport): string {
  const lines: string[] = [
    `# Everyday Requests Live Profile — ${report.title} (\`${report.program}\`)`,
    "",
    `- Host: \`${report.host}\`${report.dryRun ? " (`--dry-run`)" : ""} · Conversation files: ${report.conversationFiles ? "on (`--conversation-files`)" : "off (reading Tools)"}`,
    ...(report.model ? [`- Model: \`${report.model}\``] : []),
    ...(report.mode ? [`- Mode: \`--mode ${report.mode}\` (Note arm only)`] : []),
    `- Arms: ${report.standaloneSupported ? "Note conversation + program alone" : "Note conversation only (program has no standalone ACP)"} · Languages: ${report.langs.join(", ")} · Repeats: ${report.repeats}`,
    `- Started: ${report.startedAt}`,
    `- Finished: ${report.finishedAt}`,
    "",
    "## Summary",
    "",
    "| Repeat | Arm | Lang | Request | Score | First words (s) | On screen (s) | Total (s) | Model turns | Our Tools | Errors |",
    "| ---: | --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |",
  ];

  for (const row of report.results) {
    const armLabel = row.arm === "note" ? "Note" : "Alone";
    const failed = isEverydayRowFailed(row);
    lines.push(
      `| R${row.repeat} | ${armLabel} | ${row.lang.toUpperCase()} | ${esc(row.label)} | ${esc(formatScoreCell(row))} | ${failed ? "—" : fmtSec(row.firstWordsMs)} | ${failed ? "—" : fmtSec(row.onScreenMs)} | ${failed ? "—" : fmtSec(row.totalMs)} | ${row.modelTurns} | ${esc(formatOurToolsCell(row))} | ${esc(row.errors.length > 0 ? row.errors.join("; ") : "none")} |`,
    );
  }

  const medians = summarizeEverydayMedians(report.results);
  if (report.repeats > 1 || medians.some((m) => m.totalCount > 1)) {
    lines.push(
      "",
      "## Summary medians (successful runs)",
      "",
      "| Arm | Lang | Request | Runs | Score | First words (s) | On screen (s) | Total (s) | Model turns | Our Tools |",
      "| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: |",
    );
    for (const m of medians) {
      const armLabel = m.arm === "note" ? "Note" : "Alone";
      const runsCell =
        m.failedCount > 0
          ? `${m.succeededCount}/${m.totalCount} ok (${m.failedCount} failed)`
          : `${m.succeededCount}/${m.totalCount} ok`;
      const scoreCell =
        m.succeededCount === 0 ? "failed" : `${m.passedCount}/${m.succeededCount} passed`;
      lines.push(
        `| ${armLabel} | ${m.lang.toUpperCase()} | ${esc(m.label)} | ${runsCell} | ${scoreCell} | ${fmtSec(m.firstWordsMs)} | ${fmtSec(m.onScreenMs)} | ${fmtSec(m.totalMs)} | ${m.modelTurns ?? "—"} | ${m.ourToolsCount ?? "—"} |`,
      );
    }
  }

  const questionRows = report.results.filter(
    (r) => r.kind === "question" || r.questionScore !== undefined,
  );
  if (questionRows.length > 0) {
    lines.push(
      "",
      "## Question scores (300-page PDF)",
      "",
      "| Repeat | Arm | Lang | Exact figure | Named page(s) | Page match | Opened Documents |",
      "| ---: | --- | --- | --- | --- | --- | --- |",
    );
    for (const r of questionRows) {
      const armLabel = r.arm === "note" ? "Note" : "Alone";
      if (isEverydayRowFailed(r) || !r.questionScore) {
        lines.push(`| R${r.repeat} | ${armLabel} | ${r.lang.toUpperCase()} | failed | — | — | — |`);
        continue;
      }
      const q = r.questionScore;
      lines.push(
        `| R${r.repeat} | ${armLabel} | ${r.lang.toUpperCase()} | ${q.figureExact ? "yes" : "no"} (${q.expectedFigure}) | ${q.namedPages.join(", ") || "none"} | ${q.pageMatches ? "yes" : "no"} (exp ${q.expectedPage}) | ${esc(q.openedDocuments.join(", ") || "none")} |`,
      );
    }
  }

  const summaryRows = report.results.filter(
    (r) => r.kind === "summary" || r.summaryScore !== undefined,
  );
  if (summaryRows.length > 0) {
    lines.push(
      "",
      "## Summary scores (12-Document Folder)",
      "",
      "| Repeat | Arm | Lang | Facts matched | Missed facts | Documents opened |",
      "| ---: | --- | --- | ---: | --- | ---: |",
    );
    for (const r of summaryRows) {
      const armLabel = r.arm === "note" ? "Note" : "Alone";
      if (isEverydayRowFailed(r) || !r.summaryScore) {
        lines.push(`| R${r.repeat} | ${armLabel} | ${r.lang.toUpperCase()} | failed | — | — |`);
        continue;
      }
      const s = r.summaryScore;
      lines.push(
        `| R${r.repeat} | ${armLabel} | ${r.lang.toUpperCase()} | ${s.factsMatched} / ${s.factsTotal} | ${esc(s.missedFactIds.join(", ") || "none")} | ${s.openedCount} / ${s.openedTotal} |`,
      );
    }
  }

  const editRows = report.results.filter((r) => r.kind === "edit" || r.editScore !== undefined);
  if (editRows.length > 0) {
    lines.push(
      "",
      "## Edit scores (third paragraph)",
      "",
      "| Repeat | Arm | Lang | Only 3rd changed | Other files unchanged | Shorter (chars) | Numbers kept | Missing numbers |",
      "| ---: | --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const r of editRows) {
      const armLabel = r.arm === "note" ? "Note" : "Alone";
      if (isEverydayRowFailed(r) || !r.editScore) {
        lines.push(
          `| R${r.repeat} | ${armLabel} | ${r.lang.toUpperCase()} | failed | — | — | — | — |`,
        );
        continue;
      }
      const e = r.editScore;
      const kept = e.expectedNumbers.length - e.missingNumbers.length;
      lines.push(
        `| R${r.repeat} | ${armLabel} | ${r.lang.toUpperCase()} | ${e.onlyThirdChanged ? "yes" : "no"} | ${e.otherFilesUnchanged === undefined ? "—" : e.otherFilesUnchanged ? "yes" : "no"} | ${e.isShorter ? "yes" : "no"} (${e.beforeChars} -> ${e.afterChars}) | ${e.allNumbersKept ? "yes" : "no"} (${kept}/${e.expectedNumbers.length}) | ${esc(e.missingNumbers.join(", ") || "none")} |`,
      );
    }
  }

  lines.push(...renderPerRequestStretchTablesMarkdown(report.results.map((r) => r.profile)));
  return `${lines.join("\n")}\n`;
}
