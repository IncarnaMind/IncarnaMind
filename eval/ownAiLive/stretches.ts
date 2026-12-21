/**
 * Per-stretch latency breakdown for Note and Standalone ACP runs (#4213).
 *
 * Partitions every request `[startedAtMs, finishedAtMs]` into contiguous, non-overlapping
 * stretches using only real timestamps from `wireTap.mjs` (`wire-events.jsonl`) and IncarnaMind's
 * own request trace (`request-traces/<conversationId>/<turnId>.jsonl`), so stretch totals add up
 * to the request's wall-clock time within ~1%.
 */

export interface WireEvent {
  tsMs: number;
  program?: string;
  mode?: string;
  pid?: number | null;
  direction?: "client->agent" | "agent->client";
  kind: string;
  id?: string | number | null;
  sessionId?: string | null;
  toolCallId?: string | null;
  name?: string | null;
  title?: string | null;
  metaToolName?: string | null;
  extensionName?: string | null;
  status?: string | null;
  hasInput?: boolean;
  inputBytes?: number;
  inputText?: string | null;
  promptBytes?: number;
  chars?: number;
  bytes?: number;
  nonEmpty?: boolean;
  stopReason?: string | null;
  subtype?: string | null;
  isError?: boolean;
  errorCode?: number | null;
  errorMessage?: string | null;
  outcome?: string | null;
  optionId?: string | null;
}

export interface TraceEvent {
  at: string;
  elapsedMs: number;
  event: string;
  data?: Record<string, unknown>;
}

export type StretchKind = "startup" | "model" | "ask" | "tool" | "write" | "text" | "end";

export interface StretchRow {
  kind: StretchKind;
  label: string;
  startOffsetMs: number;
  endOffsetMs: number;
  durationMs: number;
  detail: string;
  meta?: {
    firstTokenMs?: number | null;
    thoughtChunks?: number;
    toolName?: string;
    ok?: boolean;
    callToServerMs?: number;
    ourHandlingMs?: number;
    resultBackMs?: number;
    resultBytes?: number;
    wireUpdates?: number;
    inputBytesSeries?: number[];
    inputText?: string;
    textChunks?: number;
    textChars?: number;
    streamingStyle?: "streamed" | "single-burst";
  };
}

export interface ScopeSearchCallReport {
  query: string;
  scopeArg: "defaulted" | "all" | `given:[${string}]`;
  matchedDocs: string[];
}

export interface ScopeCitationReport {
  documentId: string;
  documentName: string;
  inScope: boolean | null;
}

export interface ScopeProfileReport {
  target: string;
  scopeActive: boolean;
  expectedDocs: string[];
  searchCalls: ScopeSearchCallReport[];
  searchedDocs: string[];
  readDocs: string[];
  citations: ScopeCitationReport[];
  outsideDocs: string[];
  inScopeOnly: boolean;
  replyLastLine: string;
}

export interface RequestProfile {
  repeat: number;
  mode: "note" | "standalone";
  lang: "en" | "zh";
  shape: string;
  label: string;
  skipped?: boolean;
  startedAtMs: number;
  finishedAtMs: number;
  totalMs: number;
  /** Time until the requested result is visible on screen (first drawn words, write/check landed, or first words). */
  resultOnScreenMs: number | null;
  firstWordsMs: number | null;
  /** Time until the first live-drawn Note draft delta arrived (null when the write was not streamed). */
  firstDraftMs: number | null;
  stretches: StretchRow[];
  sumMs: number;
  accountedPct: number;
  totals: {
    startupMs: number;
    modelMs: number;
    modelTurns: number;
    askMs: number;
    asks: number;
    toolMs: number;
    tools: number;
    ourHandlingMs: number;
    writeMs: number;
    writes: number;
    textMs: number;
    textChunks: number;
    textChars: number;
    textStyle: "streamed" | "single-burst" | "none";
    endMs: number;
  };
  noteAcceptMs?: number;
  noteSummary: "yes" | "no" | "—";
  checkCounts: {
    supported: number;
    contradicted: number;
    unsupported: number;
    notFound: number;
    needLook: number;
    notChecked: number;
    unreported: number;
    total: number;
  } | null;
  scopeReport?: ScopeProfileReport;
  errors: string[];
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

function normalizeToolName(raw: string): string {
  return raw
    .trim()
    .replace(/^Run\s+/i, "")
    .replace(/^mcp_incarnamind_note_/, "")
    .replace(/^mcp__incarnamind__/, "")
    .replace(/^incarnamind_note__/, "")
    .replace(/^incarnamind_note_/, "")
    .replace(/^incarnamind__/, "")
    .replace(/^incarnamind_/, "")
    .replace(/^mcp__/, "")
    .replace(/^mcp_/, "");
}

function toolLabelOf(ev: Pick<WireEvent, "name" | "metaToolName" | "title">): string {
  const raw = ev.metaToolName || ev.name || ev.title || "tool";
  return normalizeToolName(raw);
}

function isAskApproved(ev: Pick<WireEvent, "outcome" | "optionId">): boolean {
  if (ev.outcome === "cancelled") return false;
  if (ev.optionId && /(?:reject|deny|cancel)/i.test(ev.optionId)) return false;
  if (ev.outcome === "selected") return true;
  if (ev.optionId) return true;
  return false;
}

function isWriteTool(toolName: string): boolean {
  return toolName === "propose_changes" || toolName === "create_mind";
}

function parseTraceMs(ev: TraceEvent): number {
  const parsed = Date.parse(ev.at);
  return Number.isFinite(parsed) ? parsed : 0;
}

interface TraceToolSpan {
  name: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  resultBytes: number;
  ok: boolean;
  used: boolean;
}

function extractTraceTools(traceEvents: readonly TraceEvent[]): TraceToolSpan[] {
  const starts = new Map<string, { name: string; startMs: number }>();
  const spans: TraceToolSpan[] = [];
  for (const ev of traceEvents) {
    const data = ev.data ?? {};
    const id = data.id !== undefined ? String(data.id) : "";
    if (ev.event === "tool.start" && id) {
      starts.set(id, { name: String(data.name ?? "tool"), startMs: parseTraceMs(ev) });
    } else if (ev.event === "tool.end" && id) {
      const started = starts.get(id);
      starts.delete(id);
      const endMs = parseTraceMs(ev);
      const durationMs =
        typeof data.durationMs === "number"
          ? data.durationMs
          : started
            ? Math.max(0, endMs - started.startMs)
            : 0;
      const startMs = started ? started.startMs : Math.max(0, endMs - durationMs);
      spans.push({
        name: String(data.name ?? started?.name ?? "tool"),
        startMs,
        endMs,
        durationMs,
        resultBytes: typeof data.resultBytes === "number" ? data.resultBytes : 0,
        ok: data.ok !== false,
        used: false,
      });
    }
  }
  return spans.sort((a, b) => a.startMs - b.startMs);
}

interface RawSpan {
  kind: "ask" | "tool" | "write" | "text";
  startMs: number;
  endMs: number;
  label: string;
  detail: string;
  toolCallId?: string;
  askApproved?: boolean;
  meta?: StretchRow["meta"];
}

export function buildRequestProfile(input: {
  repeat: number;
  mode: "note" | "standalone";
  lang: "en" | "zh";
  shape: string;
  label: string;
  skipped?: boolean;
  startedAtMs: number;
  finishedAtMs: number;
  firstWordsMs: number | null;
  firstDraftMs?: number | null;
  landedResultMs?: number | null;
  wireEvents: readonly WireEvent[];
  traceEvents: readonly TraceEvent[];
  noteAcceptMs?: number;
  noteSummary: "yes" | "no" | "—";
  checkCounts: RequestProfile["checkCounts"];
  scopeReport?: ScopeProfileReport;
  errors: string[];
}): RequestProfile {
  const { startedAtMs, finishedAtMs } = input;
  const totalMs = Math.max(0, finishedAtMs - startedAtMs);
  const wire = [...input.wireEvents]
    .filter((ev) => ev.tsMs >= startedAtMs - 50 && ev.tsMs <= finishedAtMs + 50)
    .sort((a, b) => a.tsMs - b.tsMs);

  const traceTools = extractTraceTools(input.traceEvents);
  const stretches: StretchRow[] = [];

  // 1. Program start -> session/prompt sent on the wire.
  const promptReq = wire.find((ev) => ev.kind === "request:session/prompt");
  const promptResp = wire.find((ev) => ev.kind === "response:session/prompt");
  const promptSentMs = promptReq ? clamp(promptReq.tsMs, startedAtMs, finishedAtMs) : startedAtMs;
  const promptDoneMs = promptResp
    ? clamp(promptResp.tsMs, promptSentMs, finishedAtMs)
    : finishedAtMs;

  if (promptReq) {
    const spawnEv = wire.find((ev) => ev.kind === "proc.spawn" && ev.tsMs <= promptSentMs);
    const initReq = wire.find((ev) => ev.kind === "request:initialize" && ev.tsMs <= promptSentMs);
    const initResp = wire.find(
      (ev) => ev.kind === "response:initialize" && ev.tsMs <= promptSentMs,
    );
    const sessReq = wire.find(
      (ev) =>
        (ev.kind === "request:session/new" ||
          ev.kind === "request:session/resume" ||
          ev.kind === "request:session/load") &&
        ev.tsMs <= promptSentMs,
    );
    const sessResp = wire.find(
      (ev) =>
        (ev.kind === "response:session/new" ||
          ev.kind === "response:session/resume" ||
          ev.kind === "response:session/load") &&
        ev.tsMs <= promptSentMs,
    );
    const parts: string[] = [];
    if (spawnEv) {
      parts.push(`pre-spawn=${Math.max(0, spawnEv.tsMs - startedAtMs)}ms`);
    } else {
      parts.push("warm-session");
    }
    if (initReq && initResp) {
      parts.push(`init=${Math.max(0, initResp.tsMs - initReq.tsMs)}ms`);
    }
    if (sessReq && sessResp) {
      const kindName = sessReq.kind.replace("request:", "");
      parts.push(`${kindName}=${Math.max(0, sessResp.tsMs - sessReq.tsMs)}ms`);
    }
    if (sessResp && promptSentMs > sessResp.tsMs) {
      parts.push(`ready/config=${Math.max(0, promptSentMs - sessResp.tsMs)}ms`);
    }
    if (typeof promptReq.promptBytes === "number") {
      parts.push(`prompt=${promptReq.promptBytes}B`);
    }
    stretches.push({
      kind: "startup",
      label: "program start -> prompt",
      startOffsetMs: 0,
      endOffsetMs: promptSentMs - startedAtMs,
      durationMs: promptSentMs - startedAtMs,
      detail: parts.join(", "),
    });
  }

  // 2. Collect ask intervals, tool intervals, and text-streaming intervals inside [promptSentMs, promptDoneMs].
  const turnWire = wire.filter((ev) => ev.tsMs >= promptSentMs && ev.tsMs <= promptDoneMs);
  const rawSpans: RawSpan[] = [];

  // 2a. Permission asks (matched by JSON-RPC request id).
  const askStarts = new Map<string, WireEvent>();
  const askEndByToolCallId = new Map<string, number>();
  const askInputByToolCallId = new Map<string, string>();
  let askSeq = 0;
  for (const ev of turnWire) {
    if (ev.kind === "request_permission" && ev.id !== undefined && ev.id !== null) {
      askStarts.set(String(ev.id), ev);
      if (ev.toolCallId && typeof ev.inputText === "string" && ev.inputText.trim()) {
        askInputByToolCallId.set(ev.toolCallId, ev.inputText);
      }
    } else if (ev.kind === "request_permission:response" && ev.id !== undefined && ev.id !== null) {
      const startEv = askStarts.get(String(ev.id));
      if (!startEv) continue;
      askStarts.delete(String(ev.id));
      askSeq += 1;
      const toolName = toolLabelOf(startEv);
      const sMs = clamp(startEv.tsMs, promptSentMs, promptDoneMs);
      const eMs = clamp(ev.tsMs, sMs, promptDoneMs);
      const approved = isAskApproved(ev);
      if (startEv.toolCallId && approved) {
        askEndByToolCallId.set(startEv.toolCallId, eMs);
      }
      rawSpans.push({
        kind: "ask",
        startMs: sMs,
        endMs: eMs,
        label: `ask #${askSeq} (${toolName})`,
        detail: `wait=${eMs - sMs}ms (${ev.optionId ?? ev.outcome ?? "answered"})`,
        ...(startEv.toolCallId ? { toolCallId: startEv.toolCallId } : {}),
        askApproved: approved,
        meta: { toolName },
      });
    }
  }

  // 2b. Tool calls (wire tool_call -> terminal tool_call_update, correlated with trace tool.start/end).
  interface WireToolGroup {
    toolCallId: string;
    toolName: string;
    startMs: number;
    endMs: number;
    status: string;
    inputBytes: number;
    inputBytesSeries: number[];
    inputText: string | null;
    updates: number;
  }
  const wireToolsById = new Map<string, WireToolGroup>();
  const wireToolsOrder: WireToolGroup[] = [];
  for (const ev of turnWire) {
    if (ev.kind !== "tool_call" && ev.kind !== "tool_call_update") continue;
    const id = ev.toolCallId || `anon-${wireToolsOrder.length}`;
    const evInputText =
      typeof ev.inputText === "string" && ev.inputText.trim() ? ev.inputText : null;
    let group = wireToolsById.get(id);
    if (!group) {
      group = {
        toolCallId: id,
        toolName: toolLabelOf(ev),
        startMs: clamp(ev.tsMs, promptSentMs, promptDoneMs),
        endMs: clamp(ev.tsMs, promptSentMs, promptDoneMs),
        status: ev.status ?? "in_progress",
        inputBytes: ev.inputBytes ?? 0,
        inputBytesSeries: ev.hasInput && ev.inputBytes ? [ev.inputBytes] : [],
        inputText: evInputText,
        updates: 1,
      };
      wireToolsById.set(id, group);
      wireToolsOrder.push(group);
    } else {
      group.updates += 1;
      if (group.toolName === "tool") {
        const nextName = toolLabelOf(ev);
        if (nextName !== "tool") group.toolName = nextName;
      }
      if (ev.hasInput && ev.inputBytes) {
        group.inputBytesSeries.push(ev.inputBytes);
        if (ev.inputBytes > group.inputBytes) group.inputBytes = ev.inputBytes;
      }
      if (evInputText && (!group.inputText || evInputText.length >= group.inputText.length)) {
        group.inputText = evInputText;
      }
      group.endMs = clamp(ev.tsMs, group.startMs, promptDoneMs);
      if (ev.status) group.status = ev.status;
    }
  }

  // Match each wire tool with its corresponding trace tool span (if it was one of our MCP tools).
  let toolSeq = 0;
  for (const wt of wireToolsOrder) {
    toolSeq += 1;
    const askEnd = askEndByToolCallId.get(wt.toolCallId);
    const normalizedWireName = normalizeToolName(wt.toolName);
    const matchedTrace = traceTools.find(
      (t) =>
        !t.used &&
        normalizeToolName(t.name) === normalizedWireName &&
        t.startMs >= wt.startMs - 500 &&
        t.endMs <= Math.max(wt.endMs, promptDoneMs) + 500,
    );
    if (matchedTrace) matchedTrace.used = true;

    const effectiveStart = clamp(
      askEnd !== undefined ? Math.max(wt.startMs, askEnd) : wt.startMs,
      promptSentMs,
      promptDoneMs,
    );
    const effectiveEnd = clamp(
      matchedTrace ? Math.max(wt.endMs, matchedTrace.endMs) : wt.endMs,
      effectiveStart,
      promptDoneMs,
    );

    const isWrite = isWriteTool(matchedTrace?.name ?? wt.toolName);
    const displayTool = matchedTrace?.name ?? wt.toolName;
    const toolInputText = wt.inputText ?? askInputByToolCallId.get(wt.toolCallId) ?? null;
    const inputDetail = toolInputText ? ` — ${toolInputText}` : "";
    if (matchedTrace) {
      const callToServerMs = Math.max(0, matchedTrace.startMs - effectiveStart);
      const ourHandlingMs = Math.max(0, matchedTrace.durationMs);
      const resultBackMs = Math.max(0, effectiveEnd - matchedTrace.endMs);
      const wireIn =
        wt.inputBytesSeries.length > 0 ? `, wireIn=${wt.inputBytesSeries.join("->")}B` : "";
      const refusedNote = matchedTrace.ok ? "" : ", refused";
      rawSpans.push({
        kind: isWrite ? "write" : "tool",
        startMs: effectiveStart,
        endMs: effectiveEnd,
        label: isWrite ? `write into Note (${displayTool})` : `tool #${toolSeq}: ${displayTool}`,
        detail: `call->srv=${callToServerMs}ms, ours=${ourHandlingMs}ms (${matchedTrace.resultBytes}B), srv->wire=${resultBackMs}ms${wireIn}${refusedNote}${inputDetail}`,
        toolCallId: wt.toolCallId,
        meta: {
          toolName: displayTool,
          ok: matchedTrace.ok,
          callToServerMs,
          ourHandlingMs,
          resultBackMs,
          resultBytes: matchedTrace.resultBytes,
          wireUpdates: wt.updates,
          inputBytesSeries: wt.inputBytesSeries,
          ...(toolInputText ? { inputText: toolInputText } : {}),
        },
      });
    } else {
      rawSpans.push({
        kind: isWrite ? "write" : "tool",
        startMs: effectiveStart,
        endMs: effectiveEnd,
        label: isWrite ? `write into Note (${displayTool})` : `tool #${toolSeq}: ${displayTool}`,
        detail: `wire=${effectiveEnd - effectiveStart}ms, updates=${wt.updates}, input=${wt.inputBytes}B (${wt.status})${inputDetail}`,
        toolCallId: wt.toolCallId,
        meta: {
          toolName: displayTool,
          ok: wt.status === "completed",
          wireUpdates: wt.updates,
          ...(wt.inputBytesSeries.length > 0 ? { inputBytesSeries: wt.inputBytesSeries } : {}),
          ...(toolInputText ? { inputText: toolInputText } : {}),
        },
      });
    }
  }

  // Also include any trace tool spans that did not emit a separate ACP tool_call frame (e.g. only permission + MCP call).
  for (const t of traceTools) {
    if (t.used) continue;
    toolSeq += 1;
    const sMs = clamp(t.startMs, promptSentMs, promptDoneMs);
    const eMs = clamp(t.endMs, sMs, promptDoneMs);
    const isWrite = isWriteTool(t.name);
    rawSpans.push({
      kind: isWrite ? "write" : "tool",
      startMs: sMs,
      endMs: eMs,
      label: isWrite ? `write into Note (${t.name})` : `tool #${toolSeq}: ${t.name}`,
      detail: `ours=${t.durationMs}ms (${t.resultBytes}B, trace-only${t.ok ? "" : ", refused"})`,
      meta: {
        toolName: t.name,
        ok: t.ok,
        callToServerMs: 0,
        ourHandlingMs: t.durationMs,
        resultBackMs: 0,
        resultBytes: t.resultBytes,
      },
    });
  }

  // 2c. Text streaming bursts: group contiguous agent_message_chunk events that are not interrupted by asks/tools.
  // A burst that covers `firstDraftMs` without a `propose_changes` span there is a live marker Note write (#4392).
  const nonTextSpans = [...rawSpans].sort((a, b) => a.startMs - b.startMs);
  const toolAndWriteSpans = nonTextSpans.filter((sp) => sp.kind === "tool" || sp.kind === "write");
  const firstDraftAbsMs =
    input.mode === "note" && input.firstDraftMs != null ? startedAtMs + input.firstDraftMs : null;
  const draftFromPropose =
    firstDraftAbsMs !== null &&
    toolAndWriteSpans.some(
      (sp) =>
        sp.meta?.toolName === "propose_changes" &&
        sp.startMs <= firstDraftAbsMs + 100 &&
        sp.endMs >= firstDraftAbsMs - 100,
    );
  const isReplyWriteBurst = (sMs: number, eMs: number): boolean =>
    firstDraftAbsMs !== null &&
    !draftFromPropose &&
    sMs <= firstDraftAbsMs + 100 &&
    eMs >= firstDraftAbsMs - 100;
  const textChunks = turnWire.filter(
    (ev) => ev.kind === "agent_message_chunk" && (ev.chars ?? 0) > 0,
  );
  const firstTextChunk = textChunks[0];
  if (firstTextChunk) {
    let burstStart = firstTextChunk.tsMs;
    let burstEnd = firstTextChunk.tsMs;
    let burstCount = 0;
    let burstChars = 0;
    let burstIdx = 0;
    let writeBurstIdx = 0;

    const flushBurst = () => {
      if (burstCount === 0) return;
      const sMs = clamp(burstStart, promptSentMs, promptDoneMs);
      const eMs = clamp(burstEnd, sMs, promptDoneMs);
      const spanMs = eMs - sMs;
      const style: "streamed" | "single-burst" =
        burstCount > 1 && spanMs >= 50 ? "streamed" : "single-burst";
      if (isReplyWriteBurst(sMs, eMs)) {
        writeBurstIdx += 1;
        const firstDrawnOffsetMs =
          writeBurstIdx === 1 ? (input.firstDraftMs ?? sMs - startedAtMs) : sMs - startedAtMs;
        rawSpans.push({
          kind: "write",
          startMs: sMs,
          endMs: eMs,
          label:
            writeBurstIdx === 1
              ? "write into Note (reply)"
              : `write into Note (reply #${writeBurstIdx})`,
          detail: `first-drawn=+${(firstDrawnOffsetMs / 1000).toFixed(2)}s, chunks=${burstCount}, chars=${burstChars}, span=${spanMs}ms (${style})`,
          meta: {
            toolName: "reply_marker",
            ok: true,
            textChunks: burstCount,
            textChars: burstChars,
            streamingStyle: style,
          },
        });
      } else {
        burstIdx += 1;
        rawSpans.push({
          kind: "text",
          startMs: sMs,
          endMs: eMs,
          label: burstIdx === 1 ? "text streaming" : `text streaming #${burstIdx}`,
          detail: `chunks=${burstCount}, chars=${burstChars}, span=${spanMs}ms (${style})`,
          meta: {
            textChunks: burstCount,
            textChars: burstChars,
            streamingStyle: style,
          },
        });
      }
      burstCount = 0;
      burstChars = 0;
    };

    for (const chunk of textChunks) {
      const interrupted =
        burstCount > 0 &&
        nonTextSpans.some((sp) => sp.startMs >= burstEnd && sp.startMs <= chunk.tsMs);
      if (interrupted) flushBurst();
      if (burstCount === 0) burstStart = chunk.tsMs;
      burstEnd = chunk.tsMs;
      burstCount += 1;
      burstChars += chunk.chars ?? 0;
    }
    flushBurst();
  }

  // 3. Walk sorted rawSpans across [promptSentMs, promptDoneMs], emitting contiguous model turns in every gap.
  rawSpans.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const thoughtChunks = turnWire.filter((ev) => ev.kind === "agent_thought_chunk");

  let cursor = promptSentMs;
  let modelTurn = 0;
  let lastActionKind: StretchKind = "startup";
  let lastWasStreamedWrite = false;
  let lastAskApproved = false;
  let lastAskToolCallId: string | undefined;

  const emitModelTurn = (fromMs: number, toMs: number, endedBy: string, allowZero = false) => {
    if (allowZero ? toMs < fromMs : toMs <= fromMs) return;
    modelTurn += 1;
    const thoughts = thoughtChunks.filter((ev) => ev.tsMs >= fromMs && ev.tsMs <= toMs);
    const firstThought = thoughts[0];
    const firstTokenMs = firstThought ? Math.max(0, firstThought.tsMs - fromMs) : toMs - fromMs;
    const parts: string[] = [];
    if (firstThought) {
      const thoughtChars = thoughts.reduce((sum, ev) => sum + (ev.chars ?? 0), 0);
      parts.push(
        `first-thought=+${(firstTokenMs / 1000).toFixed(2)}s (${thoughts.length} chunks, ${thoughtChars}c)`,
      );
    } else {
      parts.push(`first-out=+${(firstTokenMs / 1000).toFixed(2)}s`);
    }
    parts.push(`-> ${endedBy}`);
    stretches.push({
      kind: "model",
      label: `model turn ${modelTurn}`,
      startOffsetMs: fromMs - startedAtMs,
      endOffsetMs: toMs - startedAtMs,
      durationMs: toMs - fromMs,
      detail: parts.join(" "),
      meta: {
        firstTokenMs,
        thoughtChunks: thoughts.length,
      },
    });
  };

  for (const span of rawSpans) {
    const clampedStart = Math.max(cursor, span.startMs);
    const clampedEnd = Math.max(clampedStart, span.endMs);
    // A gap before an ask/tool/text is a model turn UNLESS we just approved this exact tool call.
    if (clampedStart > cursor) {
      const isAskToToolGap =
        lastActionKind === "ask" &&
        lastAskApproved &&
        lastAskToolCallId !== undefined &&
        span.toolCallId === lastAskToolCallId &&
        (span.kind === "tool" || span.kind === "write");
      if (isAskToToolGap) {
        // Fold the post-ask dispatch gap into the tool's start so total stays contiguous without inventing a model turn.
        const adjustedDuration = clampedEnd - cursor;
        stretches.push({
          kind: span.kind,
          label: span.label,
          startOffsetMs: cursor - startedAtMs,
          endOffsetMs: clampedEnd - startedAtMs,
          durationMs: adjustedDuration,
          detail: span.detail,
          meta: span.meta,
        });
        cursor = clampedEnd;
        lastActionKind = span.kind;
        lastWasStreamedWrite = span.kind === "write" && span.meta?.textChunks !== undefined;
        lastAskApproved = false;
        lastAskToolCallId = undefined;
        continue;
      }
      emitModelTurn(cursor, clampedStart, span.label);
    } else if (modelTurn === 0 && lastActionKind === "startup") {
      emitModelTurn(cursor, clampedStart, span.label, true);
    }
    stretches.push({
      kind: span.kind,
      label: span.label,
      startOffsetMs: clampedStart - startedAtMs,
      endOffsetMs: clampedEnd - startedAtMs,
      durationMs: clampedEnd - clampedStart,
      detail: span.detail,
      meta: span.meta,
    });
    cursor = clampedEnd;
    lastActionKind = span.kind;
    lastWasStreamedWrite = span.kind === "write" && span.meta?.textChunks !== undefined;
    if (span.kind === "ask") {
      lastAskApproved = span.askApproved === true;
      lastAskToolCallId = span.toolCallId;
    } else {
      lastAskApproved = false;
      lastAskToolCallId = undefined;
    }
  }

  // Remaining time before response:session/prompt (if the model ended without emitting text/tools, or thought after last tool).
  if (
    (promptDoneMs > cursor || (modelTurn === 0 && promptResp !== undefined)) &&
    lastActionKind !== "text" &&
    !lastWasStreamedWrite
  ) {
    emitModelTurn(
      cursor,
      Math.max(cursor, promptDoneMs),
      `end_turn (${promptResp?.stopReason ?? "done"})`,
      modelTurn === 0,
    );
    cursor = Math.max(cursor, promptDoneMs);
  }

  // 4. End stretch: from cursor through response:session/prompt to finishedAtMs.
  const endDuration = Math.max(0, finishedAtMs - cursor);
  const endParts: string[] = [];
  if (promptResp) {
    endParts.push(`stopReason=${promptResp.stopReason ?? "ok"}`);
    const postWireMs = Math.max(0, finishedAtMs - promptDoneMs);
    endParts.push(`post-wire=${postWireMs}ms`);
  }
  if (typeof input.noteAcceptMs === "number" && input.noteAcceptMs >= 0) {
    endParts.push(`accept-proposal=+${input.noteAcceptMs}ms (post-turn)`);
  }
  stretches.push({
    kind: "end",
    label: "end",
    startOffsetMs: cursor - startedAtMs,
    endOffsetMs: finishedAtMs - startedAtMs,
    durationMs: endDuration,
    detail: endParts.join(", ") || "turn landed",
  });

  const sumMs = stretches.reduce((acc, s) => acc + s.durationMs, 0);
  const accountedPct = totalMs > 0 ? Math.round((sumMs / totalMs) * 1000) / 10 : 100;

  let startupMs = 0;
  let modelMs = 0;
  let modelTurns = 0;
  let askMs = 0;
  let asks = 0;
  let toolMs = 0;
  let tools = 0;
  let ourHandlingMs = 0;
  let writeMs = 0;
  let writes = 0;
  let textMs = 0;
  let totalTextChunks = 0;
  let totalTextChars = 0;
  let anyStreamed = false;
  let endMs = 0;

  for (const s of stretches) {
    switch (s.kind) {
      case "startup":
        startupMs += s.durationMs;
        break;
      case "model":
        modelMs += s.durationMs;
        modelTurns += 1;
        break;
      case "ask":
        askMs += s.durationMs;
        asks += 1;
        break;
      case "tool":
        toolMs += s.durationMs;
        tools += 1;
        ourHandlingMs += s.meta?.ourHandlingMs ?? 0;
        break;
      case "write":
        writeMs += s.durationMs;
        writes += 1;
        ourHandlingMs += s.meta?.ourHandlingMs ?? 0;
        break;
      case "text":
        textMs += s.durationMs;
        totalTextChunks += s.meta?.textChunks ?? 0;
        totalTextChars += s.meta?.textChars ?? 0;
        if (s.meta?.streamingStyle === "streamed") anyStreamed = true;
        break;
      case "end":
        endMs += s.durationMs;
        break;
    }
  }

  const isCheckResultShape = input.shape === "check" || input.shape === "check-one";
  const hasSuccessfulWrite = stretches.some((s) => s.kind === "write" && s.meta?.ok === true);
  const isWriteResultShape =
    input.shape === "summary" ||
    input.shape === "meeting-templates" ||
    input.shape === "long-meeting-notes" ||
    (input.mode === "note" && !isCheckResultShape && hasSuccessfulWrite);
  const firstStreamedWrite = stretches.find(
    (s) => s.kind === "write" && s.meta?.toolName === "reply_marker" && s.meta?.ok === true,
  );
  const derivedFirstDraftMs: number | null =
    input.firstDraftMs ??
    (input.mode === "note" ? (firstStreamedWrite?.startOffsetMs ?? null) : null);

  let fallbackLandedMs: number | null = null;
  if (input.mode === "note" && input.landedResultMs == null) {
    if (isWriteResultShape) {
      for (const s of stretches) {
        if (s.kind === "write" && s.meta?.ok === true) {
          fallbackLandedMs = s.endOffsetMs;
        }
      }
    } else if (isCheckResultShape) {
      for (const s of stretches) {
        if (s.kind === "tool" && s.meta?.toolName === "report_check" && s.meta?.ok === true) {
          fallbackLandedMs = s.endOffsetMs;
        }
      }
    }
  }
  const resultOnScreenMs: number | null =
    input.mode === "note" && isWriteResultShape
      ? (derivedFirstDraftMs ?? input.landedResultMs ?? fallbackLandedMs)
      : input.mode === "note" && isCheckResultShape
        ? (input.landedResultMs ?? fallbackLandedMs)
        : input.firstWordsMs;

  return {
    repeat: input.repeat,
    mode: input.mode,
    lang: input.lang,
    shape: input.shape,
    label: input.label,
    ...(input.skipped ? { skipped: true } : {}),
    startedAtMs,
    finishedAtMs,
    totalMs,
    resultOnScreenMs,
    firstWordsMs: input.firstWordsMs,
    firstDraftMs: derivedFirstDraftMs,
    stretches,
    sumMs,
    accountedPct,
    totals: {
      startupMs,
      modelMs,
      modelTurns,
      askMs,
      asks,
      toolMs,
      tools,
      ourHandlingMs,
      writeMs,
      writes,
      textMs,
      textChunks: totalTextChunks,
      textChars: totalTextChars,
      textStyle: totalTextChunks === 0 ? "none" : anyStreamed ? "streamed" : "single-burst",
      endMs,
    },
    ...(input.noteAcceptMs !== undefined && { noteAcceptMs: input.noteAcceptMs }),
    noteSummary: input.noteSummary,
    checkCounts: input.checkCounts,
    ...(input.scopeReport ? { scopeReport: input.scopeReport } : {}),
    errors: input.errors,
  };
}

const fmtSec = (ms: number | null | undefined): string =>
  ms === null || ms === undefined ? "—" : (ms / 1000).toFixed(2);

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const lo = sorted[mid - 1];
  const hi = sorted[mid];
  return lo !== undefined && hi !== undefined ? (lo + hi) / 2 : null;
}

/** One-row-per-request summary of stretch totals (used by meeting-templates and check-one). */
export function renderPerStretchSummaryMarkdown(
  profiles: readonly RequestProfile[],
  heading = "## Per-stretch summary",
): string[] {
  if (profiles.length === 0) return [];
  const esc = (value: string) => value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const lines: string[] = [
    "",
    heading,
    "",
    "| Run | On screen (s) | Total (s) | 1st words (s) | 1st drawn (s) | Start (s) | Model turns (s) | Tools (ours ms) | Asks (s) | Write (s) | Text stream | End (s) | Accounted |",
    "| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | --- | ---: | ---: |",
  ];
  for (const p of profiles) {
    const t = p.totals;
    lines.push(
      `| ${esc(p.label)} | ${fmtSec(p.resultOnScreenMs)} | ${fmtSec(p.totalMs)} | ${fmtSec(p.firstWordsMs)} | ${fmtSec(p.firstDraftMs)} | ${fmtSec(t.startupMs)} | ${t.modelTurns}t / ${fmtSec(t.modelMs)} | ${t.tools} (${fmtSec(t.toolMs)}s, ${t.ourHandlingMs}ms) | ${t.asks} (${fmtSec(t.askMs)}) | ${t.writes} (${fmtSec(t.writeMs)}) | ${t.textChunks}ch / ${fmtSec(t.textMs)}s (${t.textStyle}) | ${fmtSec(t.endMs)} | ${p.accountedPct.toFixed(1)}% |`,
    );
  }
  return lines;
}

/** Detailed per-request stretch breakdown tables where each request's rows sum to wall-clock time. */
export function renderPerRequestStretchTablesMarkdown(
  profiles: readonly RequestProfile[],
  options: { showModePrefix?: boolean } = {},
): string[] {
  if (profiles.length === 0) return [];
  const showModePrefix = options.showModePrefix ?? true;
  const lines: string[] = ["", "## Per-request stretch tables", ""];
  for (const p of profiles) {
    const titlePrefix = showModePrefix
      ? `[R${p.repeat}] ${p.mode === "note" ? "Note" : "Alone"} — ${p.lang.toUpperCase()} ${p.label}`
      : p.label;
    const firstDrawnPart =
      p.firstDraftMs !== null ? `, first drawn ${fmtSec(p.firstDraftMs)}s` : "";
    lines.push(
      `### ${titlePrefix} (on screen ${fmtSec(p.resultOnScreenMs)}s, total ${fmtSec(p.totalMs)}s, first words ${fmtSec(p.firstWordsMs)}s${firstDrawnPart}, accounted ${p.accountedPct}%)`,
      "",
      "| # | Stretch | Start (s) | End (s) | Duration (s) | % | Detail |",
      "|---:|---|---:|---:|---:|---:|---|",
    );
    p.stretches.forEach((s, idx) => {
      const pct = p.totalMs > 0 ? ((s.durationMs / p.totalMs) * 100).toFixed(1) : "0.0";
      lines.push(
        `| ${idx + 1} | ${s.label} | ${fmtSec(s.startOffsetMs)} | ${fmtSec(s.endOffsetMs)} | ${fmtSec(s.durationMs)} | ${pct}% | ${s.detail.replace(/\|/g, "\\|").replace(/\r?\n/g, " ")} |`,
      );
    });
    lines.push(
      `| | **TOTAL** | **0.00** | **${fmtSec(p.totalMs)}** | **${fmtSec(p.sumMs)}** | **${p.accountedPct.toFixed(1)}%** | errors: ${p.errors.length > 0 ? p.errors.join("; ") : "none"} |`,
      "",
    );
  }
  return lines;
}

export function renderProfileMarkdown(meta: {
  program: string;
  title: string;
  model?: string;
  standaloneModel?: string | null;
  modelScope?: "both" | "note-only";
  mode?: "asks" | "acts";
  repeats: number;
  host: string;
  dryRun: boolean;
  startedAt: string;
  finishedAt: string;
  profiles: readonly RequestProfile[];
}): string {
  const modelHeader = !meta.model
    ? ""
    : meta.modelScope === "note-only"
      ? `, note-model=${meta.model} (Note-only), standalone-model=${meta.standaloneModel ?? "default"}`
      : `, model=${meta.model}`;
  const lines: string[] = [
    `# Per-stretch live profile: ${meta.title} (${meta.program}${modelHeader})`,
    "",
    `- Host: \`${meta.host}\`${meta.dryRun ? " (`--dry-run`)" : ""}`,
    ...(meta.mode
      ? [
          `- Mode: \`--mode ${meta.mode}\` (applies to Note only; standalone uses its own default mode and answers permission asks with \`allow_once\`)`,
        ]
      : []),
    ...(meta.model
      ? [
          meta.modelScope === "note-only"
            ? `- Model override: Note=\`${meta.model}\` (Note-only; standalone could not switch), Standalone=\`${meta.standaloneModel ?? "default"}\``
            : `- Model: \`${meta.model}\` (applied to Note and standalone)`,
        ]
      : meta.standaloneModel
        ? [`- Standalone model: \`${meta.standaloneModel}\``]
        : []),
    `- Repeats: ${meta.repeats}`,
    `- Started: ${meta.startedAt}`,
    `- Finished: ${meta.finishedAt}`,
    "",
    "## Summary (medians across successful repeats)",
    "",
    "| Mode | Lang | Shape | On screen (s) | Total (s) | 1st words (s) | 1st drawn (s) | Start (s) | Model turns (s) | Tools (ours ms) | Asks (s) | Write (s) | Text stream | End (s) | Note / Check | Errors |",
    "|---|---|---|---:|---:|---:|---:|---:|---|---:|---:|---:|---|---:|---|---|",
  ];

  const seenShapes: string[] = [];
  for (const s of ["question", "summary", "check"]) {
    if (meta.profiles.some((p) => p.shape === s)) seenShapes.push(s);
  }
  for (const p of meta.profiles) {
    if (!seenShapes.includes(p.shape)) seenShapes.push(p.shape);
  }
  const langs: readonly ("en" | "zh")[] = ["en", "zh"];
  const modes: readonly ("note" | "standalone")[] = ["note", "standalone"];

  for (const lang of langs) {
    for (const shape of seenShapes) {
      for (const mode of modes) {
        const group = meta.profiles.filter(
          (p) => p.mode === mode && p.lang === lang && p.shape === shape,
        );
        const first = group[0];
        if (!first) continue;
        const executed = group.filter((p) => !p.skipped && p.errors.length === 0);
        const excludedCount = group.length - executed.length;
        const totMed = median(executed.map((p) => p.totalMs));
        const screenMed = median(
          executed.map((p) => p.resultOnScreenMs).filter((v): v is number => v !== null),
        );
        const fwMed = median(
          executed.map((p) => p.firstWordsMs).filter((v): v is number => v !== null),
        );
        const fdMed = median(
          executed.map((p) => p.firstDraftMs).filter((v): v is number => v !== null),
        );
        const startMed = median(executed.map((p) => p.totals.startupMs));
        const modelMed = median(executed.map((p) => p.totals.modelMs));
        const turnsMed = median(executed.map((p) => p.totals.modelTurns));
        const toolMed = median(executed.map((p) => p.totals.toolMs));
        const toolCountMed = median(executed.map((p) => p.totals.tools));
        const oursMed = median(executed.map((p) => p.totals.ourHandlingMs));
        const askMed = median(executed.map((p) => p.totals.askMs));
        const askCountMed = median(executed.map((p) => p.totals.asks));
        const writeMed = median(executed.map((p) => p.totals.writeMs));
        const textMed = median(executed.map((p) => p.totals.textMs));
        const chunksMed = median(executed.map((p) => p.totals.textChunks));
        const style = executed[0]?.totals.textStyle ?? "none";
        const endMed = median(executed.map((p) => p.totals.endMs));
        const outcomeCol =
          (shape === "summary" ||
            shape === "scoped-docs" ||
            group.some((p) => p.noteSummary !== "—")) &&
          mode === "note"
            ? group.map((p) => (p.skipped ? "skip" : p.noteSummary)).join("/")
            : (shape === "check" || shape === "scoped-check") && mode === "note"
              ? group
                  .map((p) =>
                    p.skipped
                      ? "skip"
                      : p.checkCounts
                        ? `sup:${p.checkCounts.supported} con:${p.checkCounts.contradicted} unsup:${p.checkCounts.unsupported} needLook:${p.checkCounts.needLook} notChecked:${p.checkCounts.notChecked} unreported:${p.checkCounts.unreported}`
                        : "—",
                  )
                  .join("; ")
              : "—";
        const errCount = group.reduce((acc, p) => acc + p.errors.length, 0);
        const sampleNote = excludedCount > 0 ? ` (n=${executed.length}/${group.length})` : "";
        const errText =
          errCount === 0
            ? excludedCount > 0
              ? `skip${sampleNote}`
              : "none"
            : `${errCount} err${sampleNote}`;
        lines.push(
          `| ${mode === "note" ? "Note" : "Alone"} | ${lang.toUpperCase()} | ${first.label} | ${fmtSec(screenMed)} | ${fmtSec(totMed)} | ${fmtSec(fwMed)} | ${fmtSec(fdMed)} | ${fmtSec(startMed)} | ${turnsMed ?? 0}t / ${fmtSec(modelMed)} | ${toolCountMed ?? 0} (${fmtSec(toolMed)}s, ${oursMed ?? 0}ms) | ${askCountMed ?? 0} (${fmtSec(askMed)}) | ${fmtSec(writeMed)} | ${chunksMed ?? 0}ch / ${fmtSec(textMed)}s (${style}) | ${fmtSec(endMed)} | ${outcomeCol} | ${errText} |`,
        );
      }
    }
  }

  const scopedProfiles = meta.profiles.filter((p) => p.scopeReport !== undefined);
  if (scopedProfiles.length > 0) {
    const esc = (value: string) => value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
    lines.push(
      "",
      "## Scoped requests (searched & read against Note Search scope)",
      "",
      "| Repeat | Lang | Step | Scope | Seconds | Requests (tools / turns) | Searched (scope arg) | Read | Citations | Outside scope | Reply last line | Verdict / Check |",
      "|---:|---|---|---|---:|---|---|---|---|---|---|---|",
    );
    for (const p of scopedProfiles) {
      const report = p.scopeReport;
      if (!report) continue;
      const searchedCol =
        report.searchCalls.length > 0
          ? report.searchCalls
              .map(
                (call) =>
                  `${call.scopeArg}: "${call.query.slice(0, 48)}" -> [${call.matchedDocs.join(", ") || "0"}]`,
              )
              .join("; ")
          : report.searchedDocs.join(", ") || "none";
      const readCol = report.readDocs.join(", ") || "none";
      const citationsCol =
        report.citations.length > 0
          ? report.citations
              .map(
                (c) =>
                  `${c.documentName} (${c.inScope === null ? "cleared" : c.inScope ? "in" : "OUT"})`,
              )
              .join(", ")
          : "none";
      const outsideCol = !report.scopeActive
        ? "n/a (cleared)"
        : report.outsideDocs.length === 0
          ? "none"
          : report.outsideDocs.join(", ");
      const checkCol = p.checkCounts
        ? `sup:${p.checkCounts.supported} con:${p.checkCounts.contradicted} unsup:${p.checkCounts.unsupported} notChecked:${p.checkCounts.notChecked}`
        : "";
      const verdictCol =
        p.errors.length === 0
          ? checkCol
            ? `PASS (${checkCol})`
            : "PASS"
          : checkCol
            ? `FAIL: ${p.errors.join("; ")} (${checkCol})`
            : `FAIL: ${p.errors.join("; ")}`;
      lines.push(
        `| R${p.repeat} | ${p.lang.toUpperCase()} | ${esc(p.label)} | ${esc(report.target)} | ${fmtSec(p.totalMs)} | ${p.totals.tools} tools / ${p.totals.modelTurns} turns | ${esc(searchedCol)} | ${esc(readCol)} | ${esc(citationsCol)} | ${esc(outsideCol)} | ${esc(report.replyLastLine || "—")} | ${esc(verdictCol)} |`,
      );
    }
  }

  lines.push(...renderPerRequestStretchTablesMarkdown(meta.profiles));
  return `${lines.join("\n")}\n`;
}
