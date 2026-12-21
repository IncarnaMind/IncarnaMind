/**
 * Custom `--requests` parsing, alternating arm scheduling, and side-by-side comparison reporting
 * for the live own-AI profile harness (#4392).
 */
import { readFile } from "node:fs/promises";
import type { LiveProgramId, LiveShapeCase, PromptLang } from "./fixtures";
import type { LiveConversationMode } from "./hostTypes";
import {
  type RequestProfile,
  renderPerRequestStretchTablesMarkdown,
  type TraceEvent,
} from "./stretches";

export type CustomRequestArm = "note" | "standalone";
export type CustomRequestNoteMode = "default" | "empty";
export type CustomNoteChangeKind = "landed" | "waiting" | "both" | "none";

export interface CustomRequestCase {
  readonly id: string;
  readonly lang: PromptLang;
  readonly label: string;
  readonly notePrompt: string;
  readonly note: CustomRequestNoteMode;
  readonly noteText?: string;
  readonly selection?: string;
  readonly standalonePrompt?: string;
  readonly arms: readonly CustomRequestArm[];
}

export interface CustomRequestStep {
  readonly repeat: number;
  readonly request: CustomRequestCase;
  readonly arm: CustomRequestArm;
}

export interface CustomRequestRunResult {
  readonly repeat: number;
  readonly requestId: string;
  readonly label: string;
  readonly lang: PromptLang;
  readonly arm: CustomRequestArm;
  readonly prompt: string;
  readonly failed: boolean;
  readonly firstOnScreenMs: number | null;
  readonly doneMs: number | null;
  readonly modelTurns: number;
  readonly ourToolsCount: number;
  readonly ourToolsByName: Readonly<Record<string, number>>;
  readonly ourHandlingMs: number;
  readonly errors: readonly string[];
  readonly reply: string;
  readonly noteChanged: boolean | null;
  readonly noteChangeKind?: CustomNoteChangeKind | null;
  readonly waitingProposals?: number | null;
  readonly noteChars: number | null;
  readonly noteText: string | null;
  readonly profile: RequestProfile;
}

export interface CustomRequestsReport {
  readonly program: LiveProgramId;
  readonly title: string;
  readonly host: "source" | "app";
  readonly dryRun: boolean;
  readonly conversationFiles: boolean;
  readonly standaloneSupported: boolean;
  readonly docsFolderName: string | null;
  readonly docCount: number;
  readonly mode: LiveConversationMode | null;
  readonly model: string | null;
  readonly standaloneModel: string | null;
  readonly modelScope: "both" | "note-only" | null;
  readonly repeats: number;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly requests: readonly CustomRequestCase[];
  readonly results: readonly CustomRequestRunResult[];
}

export const DEFAULT_CUSTOM_NOTE_EN = [
  "Northwind Logistics reported Q3 2026 revenue of $48.2 million.",
  "Operating margin improved to 18.4% as route density rose across the network.",
  "The company now operates 1,420 delivery vehicles across twelve hubs.",
].join("\n");

export const DEFAULT_CUSTOM_NOTE_ZH = [
  "Northwind Logistics 2026 年第三季度营收为 4820 万美元。",
  "随着配送网络密度提升，营业利润率升至 18.4%。",
  "公司目前在 12 个枢纽运营 1420 辆配送车辆。",
].join("\n");

function parseArms(raw: unknown, index: number): readonly CustomRequestArm[] {
  if (raw === undefined) return ["note"];
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(
      `--requests entry #${index + 1} has invalid "arms": expected a non-empty array of "note" and/or "standalone"`,
    );
  }
  const out: CustomRequestArm[] = [];
  for (const item of raw) {
    if (item !== "note" && item !== "standalone") {
      throw new Error(
        `--requests entry #${index + 1} has unknown arm "${String(item)}": valid arms are "note", "standalone"`,
      );
    }
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

function parseNoteMode(raw: unknown, index: number): CustomRequestNoteMode {
  if (raw === undefined) return "default";
  if (raw === "empty" || raw === "default") return raw;
  throw new Error(
    `--requests entry #${index + 1} has invalid "note": expected "empty" or "default" (got "${String(raw)}")`,
  );
}

function parseSelection(
  raw: unknown,
  note: CustomRequestNoteMode,
  noteText: string | undefined,
  index: number,
): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || raw.length === 0) {
    throw new Error(
      `--requests entry #${index + 1} has invalid "selection": expected a non-empty string`,
    );
  }
  if (note === "empty" || noteText === undefined) {
    throw new Error(
      `--requests entry #${index + 1} has "selection" without "noteText" containing it`,
    );
  }
  const first = noteText.indexOf(raw);
  if (first === -1) {
    throw new Error(`--requests entry #${index + 1} "selection" was not found in "noteText"`);
  }
  if (noteText.indexOf(raw, first + 1) !== -1) {
    throw new Error(
      `--requests entry #${index + 1} "selection" must occur exactly once in "noteText"`,
    );
  }
  return raw;
}

/** Parses a `--requests` file (JSON array, `{ "requests": [...] }`, or newline-delimited prompts). */
export function parseCustomRequests(raw: string, sourceLabel = "--requests"): CustomRequestCase[] {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error(`--requests file is empty: ${sourceLabel}`);
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as { requests?: unknown }).requests)
        ? (parsed as { requests: unknown[] }).requests
        : null;
    if (!list) throw new Error(`--requests JSON must be an array or { "requests": [...] }`);
    return list.map((item, idx) => {
      if (typeof item === "string") {
        const lang: PromptLang = /[\u4e00-\u9fff]/.test(item) ? "zh" : "en";
        return {
          id: `req-${idx + 1}`,
          lang,
          label: `req-${idx + 1}: ${item.slice(0, 48)}`,
          notePrompt: item,
          note: "default",
          arms: ["note"],
        };
      }
      if (!item || typeof item !== "object") {
        throw new Error(`--requests entry #${idx + 1} must be a string or object`);
      }
      const obj = item as Record<string, unknown>;
      const prompt = String(obj.prompt ?? obj.notePrompt ?? "").trim();
      if (!prompt) throw new Error(`--requests entry #${idx + 1} is missing prompt`);
      const lang: PromptLang =
        obj.lang === "zh" || obj.lang === "en"
          ? obj.lang
          : /[\u4e00-\u9fff]/.test(prompt)
            ? "zh"
            : "en";
      const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `req-${idx + 1}`;
      const label =
        typeof obj.label === "string" && obj.label.trim()
          ? obj.label.trim()
          : `${id}: ${prompt.slice(0, 48)}`;
      const arms = parseArms(obj.arms, idx);
      const note = parseNoteMode(obj.note, idx);
      const noteText = typeof obj.noteText === "string" ? obj.noteText : undefined;
      if (note === "empty" && noteText !== undefined && noteText.trim().length > 0) {
        throw new Error(
          `--requests entry #${idx + 1} cannot combine "note": "empty" with non-empty "noteText"`,
        );
      }
      const selection = parseSelection(obj.selection, note, noteText, idx);
      const standalonePrompt =
        typeof obj.standalonePrompt === "string" && obj.standalonePrompt.trim()
          ? obj.standalonePrompt.trim()
          : undefined;
      return {
        id,
        lang,
        label,
        notePrompt: prompt,
        note,
        arms,
        ...(noteText !== undefined ? { noteText } : {}),
        ...(selection !== undefined ? { selection } : {}),
        ...(standalonePrompt !== undefined ? { standalonePrompt } : {}),
      };
    });
  }
  return trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .map((prompt, idx) => {
      const lang: PromptLang = /[\u4e00-\u9fff]/.test(prompt) ? "zh" : "en";
      return {
        id: `req-${idx + 1}`,
        lang,
        label: `req-${idx + 1}: ${prompt.slice(0, 48)}`,
        notePrompt: prompt,
        note: "default",
        arms: ["note"],
      };
    });
}

export async function loadCustomRequests(filePath: string): Promise<CustomRequestCase[]> {
  return parseCustomRequests(await readFile(filePath, "utf8"), filePath);
}

/** Returns the initial text seeded into the Note arm for `req` (`""` when `"note": "empty"`). */
export function resolveCustomNoteSeed(
  req: Pick<CustomRequestCase, "lang" | "note" | "noteText">,
): string {
  if (req.note === "empty") return "";
  if (typeof req.noteText === "string") return req.noteText;
  return req.lang === "en" ? DEFAULT_CUSTOM_NOTE_EN : DEFAULT_CUSTOM_NOTE_ZH;
}

/** Builds a standalone `LiveShapeCase` so custom standalone runs reuse `runStandaloneRepeat`. */
export function toCustomStandaloneCase(req: CustomRequestCase): LiveShapeCase {
  return {
    lang: req.lang,
    shape: req.id,
    label: req.label,
    notePrompt: req.notePrompt,
    standalonePrompt: req.standalonePrompt ?? req.notePrompt,
  };
}

/**
 * Schedules custom requests across repeats, alternating arms within each repeat
 * (`Note, alone, Note, alone...`) so a slow minute on the service doesn't fall on one arm.
 */
export function buildCustomRequestSchedule(
  requests: readonly CustomRequestCase[],
  repeats: number,
  options: { standaloneSupported?: boolean } = {},
): CustomRequestStep[] {
  const standaloneSupported = options.standaloneSupported ?? true;
  const steps: CustomRequestStep[] = [];
  for (let repeat = 1; repeat <= repeats; repeat += 1) {
    for (const request of requests) {
      for (const arm of request.arms) {
        if (arm === "standalone" && !standaloneSupported) continue;
        steps.push({ repeat, request, arm });
      }
    }
  }
  return steps;
}

/** Summarizes our MCP tool calls from a Note turn's request trace. */
export function summarizeCustomOurTools(traceEvents: readonly TraceEvent[]): {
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

export const isCustomRunFailed = (
  row: Pick<CustomRequestRunResult, "failed" | "errors">,
): boolean => row.failed === true || row.errors.length > 0;

/** First `maxChars` characters of a reply on a single line for Markdown tables. */
export function replyPreview(reply: string, maxChars = 300): string {
  const collapsed = reply.replace(/\s+/g, " ").trim();
  if (!collapsed) return "—";
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, maxChars)}…`;
}

const fmtSec = (ms: number | null | undefined): string =>
  ms === null || ms === undefined ? "—" : (ms / 1000).toFixed(2);

const esc = (value: string): string => value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? null;
  const lo = sorted[mid - 1];
  const hi = sorted[mid];
  return lo !== undefined && hi !== undefined ? Math.round((lo + hi) / 2) : null;
}

function formatOurToolsCell(row: CustomRequestRunResult | undefined): string {
  if (!row) return "—";
  if (row.ourToolsCount === 0) return "0";
  const names = Object.entries(row.ourToolsByName)
    .map(([name, count]) => (count > 1 ? `${name}×${count}` : name))
    .join(", ");
  return `${row.ourToolsCount} (${row.ourHandlingMs}ms: ${names})`;
}

function formatNoteChangedCell(row: CustomRequestRunResult | undefined): string {
  if (!row) return "—";
  if (isCustomRunFailed(row)) return "failed";
  const chars = row.noteChars ?? 0;
  const waiting = row.waitingProposals ?? 0;
  if (row.noteChangeKind === "waiting") {
    const label = waiting === 1 ? "1 Proposal" : `${waiting} Proposals`;
    return `waiting (${label}, ${chars} chars)`;
  }
  if (row.noteChangeKind === "both") {
    const label = waiting === 1 ? "1 Proposal" : `${waiting} Proposals`;
    return `landed + waiting (${label}, ${chars} chars)`;
  }
  if (row.noteChangeKind === "landed") return `landed (${chars} chars)`;
  if (row.noteChangeKind === "none") return `no (${chars} chars)`;
  const changed = row.noteChanged === true ? "yes" : "no";
  return `${changed} (${chars} chars)`;
}

function formatErrorsCell(row: CustomRequestRunResult | undefined): string {
  if (!row) return "—";
  if (!isCustomRunFailed(row)) return "none";
  const detail = row.errors.length > 0 ? row.errors.join("; ") : "unknown error";
  return `failed: ${detail}`;
}

function formatReplyCell(row: CustomRequestRunResult | undefined): string {
  if (!row) return "—";
  const preview = replyPreview(row.reply, 300);
  if (isCustomRunFailed(row)) {
    const err = row.errors.length > 0 ? row.errors.join("; ") : "unknown error";
    return preview !== "—" ? `failed (${err}) — ${preview}` : `failed: ${err}`;
  }
  return preview;
}

function formatMedianErrorsCell(rows: readonly CustomRequestRunResult[]): string {
  if (rows.length === 0) return "—";
  const failed = rows.filter(isCustomRunFailed);
  if (failed.length === 0) return "none";
  const uniqueErrors = [...new Set(failed.flatMap((r) => r.errors))];
  const detail = uniqueErrors.length > 0 ? `: ${uniqueErrors.join("; ")}` : "";
  return `${failed.length}/${rows.length} failed${detail}`;
}

function formatMedianNoteChangedCell(rows: readonly CustomRequestRunResult[]): string {
  if (rows.length === 0) return "—";
  const ok = rows.filter((r) => !isCustomRunFailed(r));
  if (ok.length === 0) return "failed";
  const medChars = median(ok.map((r) => r.noteChars ?? 0));
  const waitingCount = ok.filter(
    (r) => r.noteChangeKind === "waiting" || r.noteChangeKind === "both",
  ).length;
  const landedCount = ok.filter(
    (r) => r.noteChangeKind === "landed" || r.noteChangeKind === "both",
  ).length;
  if (waitingCount > 0 || landedCount > 0) {
    const parts: string[] = [];
    if (landedCount > 0) {
      parts.push(landedCount === ok.length ? "landed" : `${landedCount}/${ok.length} landed`);
    }
    if (waitingCount > 0) {
      parts.push(waitingCount === ok.length ? "waiting" : `${waitingCount}/${ok.length} waiting`);
    }
    return `${parts.join(" + ")} (${medChars ?? 0} chars)`;
  }
  const changedCount = ok.filter((r) => r.noteChanged === true).length;
  const changedLabel =
    changedCount === ok.length
      ? "yes"
      : changedCount === 0
        ? "no"
        : `${changedCount}/${ok.length} yes`;
  return `${changedLabel} (${medChars ?? 0} chars)`;
}

function formatMedianToolsCell(rows: readonly CustomRequestRunResult[]): string {
  if (rows.length === 0) return "—";
  const ok = rows.filter((r) => !isCustomRunFailed(r));
  if (ok.length === 0) return "—";
  const medTools = median(ok.map((r) => r.ourToolsCount));
  const medMs = median(ok.map((r) => r.ourHandlingMs));
  return `${medTools ?? 0} (${medMs ?? 0}ms)`;
}

/**
 * Renders the Markdown report for custom `--requests` runs, showing both arms side by side per
 * request for timings, model turns, our Tools, Note changes, errors, and the reply's first 300 chars.
 */
export function renderCustomRequestsMarkdown(report: CustomRequestsReport): string {
  const modelHeader = !report.model
    ? ""
    : report.modelScope === "note-only"
      ? `, note-model=${report.model} (Note-only), standalone-model=${report.standaloneModel ?? "default"}`
      : `, model=${report.model}`;
  const anyStandaloneRequested = report.requests.some((r) => r.arms.includes("standalone"));
  const lines: string[] = [
    `# Custom Requests Live Profile — ${report.title} (\`${report.program}\`${modelHeader})`,
    "",
    `- Host: \`${report.host}\`${report.dryRun ? " (`--dry-run`)" : ""} · Conversation files: ${report.conversationFiles ? "on (`--conversation-files`)" : "off (reading Tools)"}`,
    ...(report.docsFolderName
      ? [`- Folder: \`${report.docsFolderName}\` (${report.docCount} files)`]
      : [`- Documents: ${report.docCount} files`]),
    ...(report.mode ? [`- Mode: \`--mode ${report.mode}\` (Note arm only)`] : []),
    ...(report.model
      ? [
          report.modelScope === "note-only"
            ? `- Model override: Note=\`${report.model}\` (Note-only; standalone could not switch), Standalone=\`${report.standaloneModel ?? "default"}\``
            : `- Model: \`${report.model}\` (applied to Note and standalone)`,
        ]
      : report.standaloneModel
        ? [`- Standalone model: \`${report.standaloneModel}\``]
        : []),
    ...(anyStandaloneRequested && !report.standaloneSupported
      ? ["- Standalone arm: skipped (program has no standalone ACP)"]
      : []),
    `- Repeats: ${report.repeats} (arms alternated within each repeat)`,
    `- Started: ${report.startedAt}`,
    `- Finished: ${report.finishedAt}`,
    "",
  ];

  // 1. Summary table (side by side per request; medians across successful repeats when repeats > 1).
  if (report.repeats > 1) {
    lines.push(
      "## Summary (medians across successful repeats, side by side)",
      "",
      "| Request | Lang | Note on screen (s) | Alone on screen (s) | Note done (s) | Alone done (s) | Note turns | Alone turns | Our Tools | Note changed (chars) | Note errors | Alone errors |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- | --- |",
    );
    for (const req of report.requests) {
      const noteRows = report.results.filter((r) => r.requestId === req.id && r.arm === "note");
      const aloneRows = report.results.filter(
        (r) => r.requestId === req.id && r.arm === "standalone",
      );
      const noteOk = noteRows.filter((r) => !isCustomRunFailed(r));
      const aloneOk = aloneRows.filter((r) => !isCustomRunFailed(r));
      const noteOnScreen = median(
        noteOk.map((r) => r.firstOnScreenMs).filter((v): v is number => v !== null),
      );
      const aloneOnScreen = median(
        aloneOk.map((r) => r.firstOnScreenMs).filter((v): v is number => v !== null),
      );
      const noteDone = median(noteOk.map((r) => r.doneMs).filter((v): v is number => v !== null));
      const aloneDone = median(aloneOk.map((r) => r.doneMs).filter((v): v is number => v !== null));
      const noteTurns = median(noteOk.map((r) => r.modelTurns));
      const aloneTurns = median(aloneOk.map((r) => r.modelTurns));
      lines.push(
        `| ${esc(req.label)} | ${req.lang.toUpperCase()} | ${fmtSec(noteOnScreen)} | ${fmtSec(aloneOnScreen)} | ${fmtSec(noteDone)} | ${fmtSec(aloneDone)} | ${noteTurns ?? "—"} | ${aloneTurns ?? "—"} | ${esc(formatMedianToolsCell(noteRows))} | ${esc(formatMedianNoteChangedCell(noteRows))} | ${esc(formatMedianErrorsCell(noteRows))} | ${esc(formatMedianErrorsCell(aloneRows))} |`,
      );
    }
    lines.push("", "## Per-repeat runs (side by side)", "");
  } else {
    lines.push("## Summary (side by side)", "");
  }

  lines.push(
    "| Repeat | Request | Lang | Note on screen (s) | Alone on screen (s) | Note done (s) | Alone done (s) | Note turns | Alone turns | Our Tools | Note changed (chars) | Note errors | Alone errors |",
    "| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- | --- |",
  );
  for (let repeat = 1; repeat <= report.repeats; repeat += 1) {
    for (const req of report.requests) {
      const note = report.results.find(
        (r) => r.repeat === repeat && r.requestId === req.id && r.arm === "note",
      );
      const alone = report.results.find(
        (r) => r.repeat === repeat && r.requestId === req.id && r.arm === "standalone",
      );
      if (!note && !alone) continue;
      const noteFailed = note ? isCustomRunFailed(note) : false;
      const aloneFailed = alone ? isCustomRunFailed(alone) : false;
      lines.push(
        `| R${repeat} | ${esc(req.label)} | ${req.lang.toUpperCase()} | ${note && !noteFailed ? fmtSec(note.firstOnScreenMs) : "—"} | ${alone && !aloneFailed ? fmtSec(alone.firstOnScreenMs) : "—"} | ${note && !noteFailed ? fmtSec(note.doneMs) : "—"} | ${alone && !aloneFailed ? fmtSec(alone.doneMs) : "—"} | ${note ? note.modelTurns : "—"} | ${alone ? alone.modelTurns : "—"} | ${esc(formatOurToolsCell(note))} | ${esc(formatNoteChangedCell(note))} | ${esc(formatErrorsCell(note))} | ${esc(formatErrorsCell(alone))} |`,
      );
    }
  }

  // 2. Replies table (first 300 characters, side by side per request).
  lines.push(
    "",
    "## Replies (first 300 characters, side by side)",
    "",
    "| Repeat | Request | Note changed (chars) | Note reply (first 300 chars) | Alone reply (first 300 chars) |",
    "| ---: | --- | --- | --- | --- |",
  );
  for (let repeat = 1; repeat <= report.repeats; repeat += 1) {
    for (const req of report.requests) {
      const note = report.results.find(
        (r) => r.repeat === repeat && r.requestId === req.id && r.arm === "note",
      );
      const alone = report.results.find(
        (r) => r.repeat === repeat && r.requestId === req.id && r.arm === "standalone",
      );
      if (!note && !alone) continue;
      lines.push(
        `| R${repeat} | ${esc(req.label)} | ${esc(formatNoteChangedCell(note))} | ${esc(formatReplyCell(note))} | ${esc(formatReplyCell(alone))} |`,
      );
    }
  }

  lines.push(...renderPerRequestStretchTablesMarkdown(report.results.map((r) => r.profile)));
  return `${lines.join("\n")}\n`;
}
