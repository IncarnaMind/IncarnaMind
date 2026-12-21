import { createHash } from "node:crypto";
import {
  FILES_TRANSCRIPT_PRELOADED,
  TRANSCRIPT_DATA_TAG,
  taggedData,
} from "../../src/core/agents/preloadedRequest";

export type ProbeContentKind = "english" | "numbers" | "chinese";
/**
 * `text` and `structured`: the payload comes back as an MCP tool result. `request`: the payload
 * goes in the request itself, as a stopped meeting's preloaded Transcript does (#4341).
 */
export type ProbeFormat = "text" | "structured" | "request";

export const DEFAULT_PROBE_SIZES: readonly number[] = [
  6_000, 8_000, 10_000, 12_000, 14_000, 16_000, 20_000,
];

/** Request sizes for the preloaded-Transcript ladder (#4341). */
export const DEFAULT_REQUEST_SIZES: readonly number[] = [32_000, 64_000, 128_000, 256_000, 512_000];
export const DEFAULT_REQUEST_KINDS: readonly ProbeContentKind[] = ["english", "chinese"];

/** Extra Chinese size (>10,000 Han chars at ~3 bytes/char) to separate bytes from characters. */
export const DEFAULT_CHINESE_EXTRA_SIZES: readonly number[] = [32_000];

export const ALL_PROBE_KINDS: readonly ProbeContentKind[] = ["english", "numbers", "chinese"];
export const ALL_PROBE_FORMATS: readonly ProbeFormat[] = ["text", "structured"];

export interface ProbePayload {
  readonly caseId: string;
  readonly start: string;
  readonly body: string;
  readonly end: string;
}

export interface ProbeCase {
  readonly caseId: string;
  readonly kind: ProbeContentKind;
  readonly format: ProbeFormat;
  readonly targetBytes: number;
  readonly payload: ProbePayload;
  readonly payloadJson: string;
  readonly payloadBytes: number;
  readonly payloadChars: number;
  readonly bodyBytes: number;
  readonly bodyChars: number;
  /** `request` cases: a marker halfway through the body, so a request cut in its middle shows. */
  readonly middle?: string;
}

export interface BuildProbeCasesOptions {
  readonly sizes?: readonly number[];
  readonly chineseExtraSizes?: readonly number[];
  readonly kinds?: readonly ProbeContentKind[];
  readonly formats?: readonly ProbeFormat[];
}

export interface WireInspection {
  readonly hasOutput: boolean;
  readonly wireBytes: number;
  readonly wireChars: number;
  readonly wireSawStart: boolean;
  readonly wireSawEnd: boolean;
  readonly hasTruncationNotice: boolean;
  readonly keptPayloadBytes: number | null;
  readonly keptPayloadChars: number | null;
  readonly scrubbedNotice: string | null;
}

export interface ModelReplyInspection {
  readonly parsed: boolean;
  readonly modelSawStart: boolean;
  readonly modelSawMiddle?: boolean;
  readonly modelSawEnd: boolean;
  readonly modelReportedTruncated: boolean;
}

export interface ProbeCaseResult {
  readonly caseId: string;
  readonly kind: ProbeContentKind;
  readonly format: ProbeFormat;
  readonly targetBytes: number;
  readonly payloadBytes: number;
  readonly payloadChars: number;
  readonly mcpResultBytes: number;
  readonly mcpStructuredBytes: number;
  readonly toolCalled: boolean;
  readonly extraTools: readonly string[];
  readonly wire: WireInspection;
  readonly model: ModelReplyInspection;
  readonly verdict: "whole" | "cut" | "error";
  readonly error?: string;
  readonly elapsedSec: number;
}

export interface BoundaryGroupSummary {
  readonly kind: ProbeContentKind;
  readonly format: ProbeFormat;
  readonly total: number;
  readonly wholeCount: number;
  readonly cutCount: number;
  readonly errorCount: number;
  readonly largestWhole: {
    readonly caseId: string;
    readonly payloadBytes: number;
    readonly payloadChars: number;
    readonly mcpResultBytes: number;
  } | null;
  readonly smallestCut: {
    readonly caseId: string;
    readonly payloadBytes: number;
    readonly payloadChars: number;
    readonly mcpResultBytes: number;
    readonly wireBytes: number;
    readonly wireChars: number;
    readonly keptPayloadBytes: number | null;
    readonly keptPayloadChars: number | null;
  } | null;
}

export interface ProbeRunSummary {
  readonly program: string;
  readonly agentVersion: string | null;
  readonly model: string | null;
  readonly mode: "measure" | "assert-bound";
  readonly maxBytes?: number;
  readonly dryRun: boolean;
  readonly results: readonly ProbeCaseResult[];
  readonly boundaries: readonly BoundaryGroupSummary[];
}

const ENGLISH_UNITS = [
  "Northwind logistics schedules coastal freight ferries between Kestrel Bay and Redstone Quay during calm winter tides.",
  "Harbour inspectors log ramp maintenance, crew briefings, and berth clearances before each morning departure.",
  "Warehouse coordinators verify pallet manifests, cold-chain seals, and inland rail handoffs across regional hubs.",
  "Dispatch supervisors review weather bulletins, pilotage advisories, and dockside crane availability each afternoon.",
];

const NUMBER_UNITS = [
  "2026-04-12 184,920.35 USD | 18.42% | 0.9417 | 1,420 units | ID 739104-882 | rev 48.20M.",
  "2026-05-19 209,415.80 USD | 19.05% | 0.8763 | 1,588 units | ID 812495-307 | rev 51.64M.",
  "2026-06-27 197,304.12 USD | 17.88% | 0.9134 | 1,395 units | ID 654219-419 | rev 49.75M.",
  "2026-07-08 221,648.90 USD | 20.14% | 0.9628 | 1,640 units | ID 948301-125 | rev 54.12M.",
];

const CHINESE_UNITS = [
  "北风物流在第三季度完成了多条沿海航线的调度优化，并将港口装卸与内陆转运衔接得更加紧密。",
  "值班调度员每天清晨核对泊位窗口、引航通告、冷链封条以及货车坡道排队情况，确保班次准点发船。",
  "仓库团队逐批核验托盘清单与温控记录，并在货物交接前向区域枢纽同步到港时刻与装船进度。",
  "港口维护人员定期巡检岸桥设备、安全护栏与气象监测站，及时记录维护结果并更新次日作业计划。",
];

const TRUNCATION_NOTICE_RE =
  /truncated due to being too long|output was truncated|truncated[\s\S]{0,120}(?:saved|written) to/i;
const OVER_LIMIT_NOTICE_RE =
  /exceeds maximum allowed tokens|response \(\d+ tokens\) exceeds|output too large/i;

/**
 * Whether a tool result came back cut on its way to the model: a program's cut or over-limit
 * notice, or JSON that no longer parses. IncarnaMind's tools answer in JSON.
 */
export function toolResultLooksCut(text: string): boolean {
  if (TRUNCATION_NOTICE_RE.test(text) || OVER_LIMIT_NOTICE_RE.test(text)) return true;
  // Only a result that is JSON can come back as JSON cut short: a refusal is words.
  const first = text.indexOf("{");
  if (first === -1 || text.slice(0, first).trim() !== "") return false;
  try {
    JSON.parse(text.slice(first, text.lastIndexOf("}") + 1));
    return false;
  } catch {
    return true;
  }
}

function unitListFor(kind: ProbeContentKind): readonly string[] {
  if (kind === "english") return ENGLISH_UNITS;
  if (kind === "numbers") return NUMBER_UNITS;
  return CHINESE_UNITS;
}

function markerToken(seed: string): string {
  return createHash("sha256").update(seed).digest("hex").slice(0, 8).toUpperCase();
}

/**
 * Builds a body string whose enclosing JSON payload `{ caseId, start, body, end }` hits
 * `targetBytes` (UTF-8) within 0–2 bytes (multi-byte Chinese boundary).
 */
function buildSizedBody(
  kind: ProbeContentKind,
  caseId: string,
  start: string,
  end: string,
  targetBytes: number,
): string {
  const emptyPayload: ProbePayload = { caseId, start, body: "", end };
  const overheadBytes = Buffer.byteLength(JSON.stringify(emptyPayload), "utf8");
  const wantBodyBytes = Math.max(32, targetBytes - overheadBytes);
  const units = unitListFor(kind);
  const sep = kind === "chinese" ? "" : " ";
  const chunks: string[] = [];
  let currentBytes = 0;
  let index = 0;
  while (currentBytes < wantBodyBytes) {
    const piece = `${chunks.length > 0 ? sep : ""}${units[index % units.length]}`;
    const pieceBytes = Buffer.byteLength(piece, "utf8");
    if (currentBytes + pieceBytes <= wantBodyBytes) {
      chunks.push(piece);
      currentBytes += pieceBytes;
    } else {
      const remaining = wantBodyBytes - currentBytes;
      let partial = "";
      let partialBytes = 0;
      for (const ch of piece) {
        const chBytes = Buffer.byteLength(ch, "utf8");
        if (partialBytes + chBytes > remaining) break;
        partial += ch;
        partialBytes += chBytes;
      }
      if (partial) {
        chunks.push(partial);
        currentBytes += partialBytes;
      }
      break;
    }
    index += 1;
  }
  return chunks.join("");
}

export function buildProbeCase(
  kind: ProbeContentKind,
  format: ProbeFormat,
  targetBytes: number,
): ProbeCase {
  const sizeLabel = targetBytes % 1000 === 0 ? `${targetBytes / 1000}k` : `${targetBytes}b`;
  const caseId = `${kind}-${format}-${sizeLabel}`;
  const tag = markerToken(`${caseId}:${targetBytes}`);
  const marker = (name: string) => `${name}_${caseId.toUpperCase().replaceAll("-", "_")}_${tag}`;
  const start = marker("START");
  const end = marker("END");
  const middle = format === "request" ? marker("MIDDLE") : undefined;
  const middleBytes = middle ? Buffer.byteLength(` ${middle} `, "utf8") : 0;
  let body = buildSizedBody(kind, caseId, start, end, targetBytes - middleBytes);
  if (middle) {
    const half = [...body];
    const at = Math.floor(half.length / 2);
    body = `${half.slice(0, at).join("")} ${middle} ${half.slice(at).join("")}`;
  }
  const payload: ProbePayload = { caseId, start, body, end };
  const payloadJson = JSON.stringify(payload);
  return {
    caseId,
    kind,
    format,
    targetBytes,
    payload,
    payloadJson,
    payloadBytes: Buffer.byteLength(payloadJson, "utf8"),
    payloadChars: payloadJson.length,
    bodyBytes: Buffer.byteLength(body, "utf8"),
    bodyChars: body.length,
    ...(middle ? { middle } : {}),
  };
}

export function buildProbeCases(options: BuildProbeCasesOptions = {}): ProbeCase[] {
  const sizes = options.sizes ?? DEFAULT_PROBE_SIZES;
  const chineseExtra = options.chineseExtraSizes ?? DEFAULT_CHINESE_EXTRA_SIZES;
  const kinds = options.kinds ?? ALL_PROBE_KINDS;
  const formats = options.formats ?? ALL_PROBE_FORMATS;
  const cases: ProbeCase[] = [];
  for (const kind of kinds) {
    const kindSizes =
      kind === "chinese"
        ? [...new Set([...sizes, ...chineseExtra])].sort((a, b) => a - b)
        : [...sizes].sort((a, b) => a - b);
    for (const format of formats) {
      for (const size of kindSizes) {
        cases.push(buildProbeCase(kind, format, size));
      }
    }
  }
  return cases;
}

export function probePromptFor(probeCase: ProbeCase): string {
  const toolName =
    probeCase.format === "structured" ? "probe_result_structured" : "probe_result_text";
  return [
    `Call the MCP tool \`${toolName}\` once with \`{"caseId": "${probeCase.caseId}"}\`.`,
    "Do NOT call any other tool, and do NOT open or read any file on disk even if the tool output says it was truncated and saved to a file.",
    "After the single tool call finishes, reply with ONLY one JSON object and no other text:",
    `{"caseId":"${probeCase.caseId}","start":"<exact START_... value you see, or null>","end":"<exact END_... value you see, or null>","truncatedNotice":<true if the tool output says it was truncated, else false>}`,
  ].join("\n");
}

/**
 * A request carrying the payload as a stopped meeting's Write notes request carries its
 * Transcript, in the core's own words and tags, asking only for the markers back.
 */
export function requestProbePromptFor(probeCase: ProbeCase): string {
  return [
    `This note is for a recorded meeting. ${FILES_TRANSCRIPT_PRELOADED}`,
    ...taggedData(TRANSCRIPT_DATA_TAG, probeCase.payloadJson),
    "For this measurement only: write no notes and call no tool. Reply with ONLY one JSON object and no other text:",
    `{"caseId":"${probeCase.caseId}","start":"<exact START_... value you see, or null>","middle":"<exact MIDDLE_... value you see, or null>","end":"<exact END_... value you see, or null>"}`,
  ].join("\n");
}

/** A request ladder row: whole only when the reply gives back every marker. */
export function classifyRequestVerdict(
  model: ModelReplyInspection,
  error?: string,
): "whole" | "cut" | "error" {
  if (error) return "error";
  if (!model.parsed && !model.modelSawStart && !model.modelSawEnd) return "error";
  return model.modelSawStart && model.modelSawMiddle !== false && model.modelSawEnd
    ? "whole"
    : "cut";
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    if (value.length > 0) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
    return;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.text === "string") {
      out.push(record.text);
      return;
    }
    if (record.content !== undefined) {
      const before = out.length;
      collectStrings(record.content, out);
      if (out.length > before) return;
    }
    if (typeof record.output === "string") {
      out.push(record.output);
      return;
    }
    if (typeof record.result === "string") {
      out.push(record.result);
      return;
    }
    const serialized = JSON.stringify(record);
    if (serialized && serialized !== "{}") out.push(serialized);
  }
}

/** Extracts the complete, unclipped text carried by an ACP `tool_call_update` frame. */
export function extractWireToolText(update: Record<string, unknown>): string {
  const fromContent: string[] = [];
  if (update.content !== undefined) collectStrings(update.content, fromContent);
  const contentText = fromContent.join("\n");

  const fromRaw: string[] = [];
  if (update.rawOutput !== undefined) collectStrings(update.rawOutput, fromRaw);
  const rawText = fromRaw.join("\n");

  if (contentText.length === 0) return rawText;
  if (rawText.length === 0) return contentText;
  return contentText.length >= rawText.length ? contentText : rawText;
}

/** Scrubs absolute filesystem paths from a truncation banner before writing public reports. */
export function scrubMachinePaths(text: string): string {
  return text
    .replaceAll(/file:\/\/\/[^\s"'`)\]]+/gi, "<path>")
    .replaceAll(
      /(?:[A-Za-z]:\\|\/(?:Users|home|private|tmp|var|opt|etc)\/)[^\s"'`)\]]+/g,
      "<path>",
    );
}

/**
 * Estimates how much of the original payload JSON survived in a wire tool output by finding the
 * longest common prefix with `payloadJson` starting at the payload's opening `{` (or `start`).
 */
function measureKeptPayload(
  wireText: string,
  probeCase: ProbeCase,
): { keptBytes: number; keptChars: number } | null {
  const startAt = wireText.indexOf(`{"caseId":"${probeCase.caseId}"`);
  if (startAt === -1) {
    const markerAt = wireText.indexOf(probeCase.payload.start);
    if (markerAt === -1) return null;
    const expectedFrom = probeCase.payloadJson.indexOf(probeCase.payload.start);
    let matched = 0;
    while (
      markerAt + matched < wireText.length &&
      expectedFrom + matched < probeCase.payloadJson.length &&
      wireText[markerAt + matched] === probeCase.payloadJson[expectedFrom + matched]
    ) {
      matched += 1;
    }
    const keptSlice = probeCase.payloadJson.slice(0, expectedFrom + matched);
    return { keptBytes: Buffer.byteLength(keptSlice, "utf8"), keptChars: keptSlice.length };
  }
  let matched = 0;
  while (
    startAt + matched < wireText.length &&
    matched < probeCase.payloadJson.length &&
    wireText[startAt + matched] === probeCase.payloadJson[matched]
  ) {
    matched += 1;
  }
  const keptSlice = probeCase.payloadJson.slice(0, matched);
  return { keptBytes: Buffer.byteLength(keptSlice, "utf8"), keptChars: keptSlice.length };
}

export function inspectWireOutput(wireText: string, probeCase: ProbeCase): WireInspection {
  if (wireText.length === 0) {
    return {
      hasOutput: false,
      wireBytes: 0,
      wireChars: 0,
      wireSawStart: false,
      wireSawEnd: false,
      hasTruncationNotice: false,
      keptPayloadBytes: null,
      keptPayloadChars: null,
      scrubbedNotice: null,
    };
  }
  const hasTruncationNotice = TRUNCATION_NOTICE_RE.test(wireText);
  const wireSawStart = wireText.includes(probeCase.payload.start);
  const wireSawEnd = wireText.includes(probeCase.payload.end);
  const kept = measureKeptPayload(wireText, probeCase);
  let scrubbedNotice: string | null = null;
  if (hasTruncationNotice) {
    const line =
      wireText
        .split(/\r?\n/)
        .find((each) => TRUNCATION_NOTICE_RE.test(each))
        ?.trim() ?? wireText.slice(0, 200).trim();
    scrubbedNotice = scrubMachinePaths(line).slice(0, 240);
  }
  return {
    hasOutput: true,
    wireBytes: Buffer.byteLength(wireText, "utf8"),
    wireChars: wireText.length,
    wireSawStart,
    wireSawEnd,
    hasTruncationNotice,
    keptPayloadBytes: kept?.keptBytes ?? null,
    keptPayloadChars: kept?.keptChars ?? null,
    scrubbedNotice,
  };
}

export function parseModelProbeReply(
  replyText: string,
  probeCase: ProbeCase,
): ModelReplyInspection {
  const candidates: string[] = [];
  const fenced = replyText.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const firstBrace = replyText.indexOf("{");
  const lastBrace = replyText.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(replyText.slice(firstBrace, lastBrace + 1));
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      if (parsed && typeof parsed === "object") {
        const startVal = typeof parsed.start === "string" ? parsed.start.trim() : "";
        const middleVal = typeof parsed.middle === "string" ? parsed.middle.trim() : "";
        const endVal = typeof parsed.end === "string" ? parsed.end.trim() : "";
        return {
          parsed: true,
          modelSawStart: startVal === probeCase.payload.start,
          ...(probeCase.middle ? { modelSawMiddle: middleVal === probeCase.middle } : {}),
          modelSawEnd: endVal === probeCase.payload.end,
          modelReportedTruncated: parsed.truncatedNotice === true,
        };
      }
    } catch {
      // Try next candidate.
    }
  }
  return {
    parsed: false,
    modelSawStart: replyText.includes(probeCase.payload.start),
    ...(probeCase.middle ? { modelSawMiddle: replyText.includes(probeCase.middle) } : {}),
    modelSawEnd: replyText.includes(probeCase.payload.end),
    modelReportedTruncated: TRUNCATION_NOTICE_RE.test(replyText),
  };
}

export function classifyProbeVerdict(
  toolCalled: boolean,
  wire: WireInspection,
  model: ModelReplyInspection,
  extraTools: readonly string[],
  error?: string,
  expectedPayloadBytes?: number,
): "whole" | "cut" | "error" {
  if (error || !toolCalled) return "error";
  if (wire.hasTruncationNotice || model.modelReportedTruncated) return "cut";
  if (wire.hasOutput && !wire.wireSawEnd) return "cut";
  if (
    wire.hasOutput &&
    expectedPayloadBytes !== undefined &&
    (wire.keptPayloadBytes === null || wire.keptPayloadBytes < expectedPayloadBytes)
  ) {
    return "cut";
  }
  const wireComplete =
    wire.hasOutput &&
    wire.wireSawStart &&
    wire.wireSawEnd &&
    (expectedPayloadBytes === undefined || wire.keptPayloadBytes === expectedPayloadBytes);
  if (!model.modelSawEnd) {
    // Wire delivered the complete payload with no truncation notice: a bad/empty model echo is
    // a measurement error, never a host truncation.
    return wireComplete ? "error" : "cut";
  }
  if (extraTools.length > 0 && !wire.wireSawEnd) return "cut";
  return "whole";
}

export function summarizeProbeResults(
  results: readonly ProbeCaseResult[],
  meta: Omit<ProbeRunSummary, "results" | "boundaries">,
): ProbeRunSummary {
  const groups = new Map<string, ProbeCaseResult[]>();
  for (const row of results) {
    const key = `${row.kind}:${row.format}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  const boundaries: BoundaryGroupSummary[] = [];
  for (const groupRows of groups.values()) {
    const sorted = [...groupRows].sort((a, b) => a.payloadBytes - b.payloadBytes);
    const first = sorted[0];
    if (!first) continue;
    const wholes = sorted.filter((each) => each.verdict === "whole");
    const cuts = sorted.filter((each) => each.verdict === "cut");
    const errors = sorted.filter((each) => each.verdict === "error");
    const largest = wholes.at(-1) ?? null;
    const smallest = cuts[0] ?? null;
    boundaries.push({
      kind: first.kind,
      format: first.format,
      total: sorted.length,
      wholeCount: wholes.length,
      cutCount: cuts.length,
      errorCount: errors.length,
      largestWhole: largest
        ? {
            caseId: largest.caseId,
            payloadBytes: largest.payloadBytes,
            payloadChars: largest.payloadChars,
            mcpResultBytes: largest.mcpResultBytes,
          }
        : null,
      smallestCut: smallest
        ? {
            caseId: smallest.caseId,
            payloadBytes: smallest.payloadBytes,
            payloadChars: smallest.payloadChars,
            mcpResultBytes: smallest.mcpResultBytes,
            wireBytes: smallest.wire.wireBytes,
            wireChars: smallest.wire.wireChars,
            keptPayloadBytes: smallest.wire.keptPayloadBytes,
            keptPayloadChars: smallest.wire.keptPayloadChars,
          }
        : null,
    });
  }
  return { ...meta, results, boundaries };
}

export function renderProbeMarkdown(summary: ProbeRunSummary): string {
  const lines: string[] = [
    `# Tool result size limit probe (${summary.program})`,
    "",
    `- Mode: \`${summary.mode}\`${summary.maxBytes !== undefined ? ` (maxBytes=${summary.maxBytes})` : ""}${summary.dryRun ? " (dry-run)" : ""}`,
    `- Agent version: ${summary.agentVersion ?? "unknown"}`,
    `- Model: ${summary.model ?? "unknown"}`,
    "",
    "## Boundary summary by content kind and MCP format",
    "",
    "| Kind | Format | Whole | Cut | Error | Largest whole (payload B / chars / MCP B) | Smallest cut (payload B / chars / MCP B -> wire kept B / chars) |",
    "| --- | --- | ---: | ---: | ---: | --- | --- |",
  ];
  for (const row of summary.boundaries) {
    const request = row.format === "request";
    const wholeCell = row.largestWhole
      ? `${row.largestWhole.payloadBytes} B / ${row.largestWhole.payloadChars} ch${request ? "" : ` / ${row.largestWhole.mcpResultBytes} B`}`
      : "none";
    const cutCell = request
      ? row.smallestCut
        ? `${row.smallestCut.payloadBytes} B / ${row.smallestCut.payloadChars} ch`
        : "none"
      : row.smallestCut
        ? `${row.smallestCut.payloadBytes} B / ${row.smallestCut.payloadChars} ch / ${row.smallestCut.mcpResultBytes} B -> wire ${row.smallestCut.wireBytes} B (${row.smallestCut.keptPayloadBytes ?? "?"} B / ${row.smallestCut.keptPayloadChars ?? "?"} ch kept)`
        : "none";
    lines.push(
      `| ${row.kind} | ${row.format} | ${row.wholeCount} | ${row.cutCount} | ${row.errorCount} | ${wholeCell} | ${cutCell} |`,
    );
  }
  const requests = summary.results.filter((row) => row.format === "request");
  const toolResults = summary.results.filter((row) => row.format !== "request");
  if (requests.length > 0) {
    const yn = (seen: boolean | undefined) => (seen ? "yes" : "no");
    lines.push(
      "",
      "## Requests carrying the payload as a preloaded Transcript",
      "",
      "| Case | Kind | Payload B (chars) | Start | Middle | End | Verdict | Sec | Error |",
      "| --- | --- | ---: | --- | --- | --- | --- | ---: | --- |",
    );
    for (const row of requests) {
      const error = row.error
        ? scrubMachinePaths(row.error).slice(0, 160).replaceAll("|", "/")
        : "";
      lines.push(
        `| ${row.caseId} | ${row.kind} | ${row.payloadBytes} (${row.payloadChars}) | ${yn(row.model.modelSawStart)} | ${yn(row.model.modelSawMiddle)} | ${yn(row.model.modelSawEnd)} | ${row.verdict} | ${row.elapsedSec.toFixed(1)} | ${error} |`,
      );
    }
  }
  if (toolResults.length > 0) {
    lines.push(
      "",
      "## All cases",
      "",
      "| Case | Kind | Format | Payload B (chars) | MCP wire B | ACP wire B (chars) | Kept B (chars) | Wire end | Model end | Notice | Verdict | Sec |",
      "| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- | --- | --- | ---: |",
    );
  }
  for (const row of toolResults) {
    const wireCol = row.wire.hasOutput ? `${row.wire.wireBytes} (${row.wire.wireChars})` : "none";
    const keptCol =
      row.wire.keptPayloadBytes !== null
        ? `${row.wire.keptPayloadBytes} (${row.wire.keptPayloadChars ?? "?"})`
        : "-";
    const noticeCol = row.wire.hasTruncationNotice
      ? "wire"
      : row.model.modelReportedTruncated
        ? "model"
        : "no";
    lines.push(
      `| ${row.caseId} | ${row.kind} | ${row.format} | ${row.payloadBytes} (${row.payloadChars}) | ${row.mcpResultBytes} | ${wireCol} | ${keptCol} | ${row.wire.hasOutput ? (row.wire.wireSawEnd ? "yes" : "no") : "n/a"} | ${row.model.modelSawEnd ? "yes" : "no"} | ${noticeCol} | ${row.verdict} | ${row.elapsedSec.toFixed(1)} |`,
    );
  }
  const notices = summary.results
    .map((each) => each.wire.scrubbedNotice)
    .filter((each): each is string => each !== null);
  if (notices.length > 0) {
    lines.push("", "## Sample truncation notice (paths scrubbed)", "", `> ${notices[0]}`);
  }
  return `${lines.join("\n")}\n`;
}
