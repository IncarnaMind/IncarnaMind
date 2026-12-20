/**
 * Deterministic scoring functions for the three `everyday` live-profile requests (#4392):
 * - question: exact planted figure in reply, named page equals planted page, opened Documents from steps
 * - summary: count of the 12 planted facts present by exact figure, count of Documents opened
 * - edit: only the third paragraph changed, it is shorter, and every number it held is still present
 */
import { basename } from "node:path";
import { getSchema } from "@tiptap/core";
import { yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { MIND_CONTENT_FIELD, type MindContentSnapshot, type NoteStep } from "../../src/core/api";
import { antigravityReplyError } from "../../src/main/antigravityAcp";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import type { EverydayPlantedFact } from "./everydayMeta";
import type { WireEvent } from "./stretches";

const mindSchema = getSchema(noteExtensions());

const fold = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[‘’ʼ′]/gu, "'")
    .replace(/[“”]/gu, '"');

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Matches a planted numeric figure verbatim at whole-number boundaries.
 * Allows optional thousands commas (`1,264` matches `1264` or `1,264`), accepts `%` / `percent` /
 * `per cent` when the planted figure ends in `%`, and rejects rounded or extended numbers
 * (`38.45` never matches `38.5`, `38.451`, or `138.45`; `1,264` never matches `1,264.5`).
 */
export function hasExactFigure(text: string, figure: string): boolean {
  const hay = fold(text);
  const raw = fold(figure).trim();
  if (!hay || !raw) return false;

  const isPercent = raw.endsWith("%");
  const core = isPercent ? raw.slice(0, -1).trim() : raw;
  const plainDigits = core.replace(/,/g, "");
  if (!/^\d+(?:\.\d+)?$/.test(plainDigits)) {
    return hay.includes(raw);
  }

  const [intPart = "", fracPart] = plainDigits.split(".");
  const groupedInt = intPart.length > 3 ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : intPart;
  const intPattern =
    groupedInt !== intPart
      ? `(?:${escapeRegex(groupedInt)}|${escapeRegex(intPart)})`
      : escapeRegex(intPart);
  const numPattern =
    fracPart !== undefined ? `${intPattern}\\.${escapeRegex(fracPart)}` : intPattern;
  const afterNum = fracPart !== undefined ? "(?!\\d)" : "(?!\\d)(?!\\.\\d)";
  const unitSuffix = isPercent ? "\\s*(?:%|per\\s*cent\\b|percent\\b)" : "";
  const pattern = new RegExp(`(?<![\\d.])${numPattern}${afterNum}${unitSuffix}`, "i");
  return pattern.test(hay);
}

/**
 * Extracts explicitly named page numbers from an English or Chinese reply while ignoring document
 * page counts like "300-page report" or "300页的报告".
 */
export function extractNamedPages(reply: string): number[] {
  const folded = fold(reply);
  const found: number[] = [];
  const patterns = [
    /\b(?:pages?|pg\.?|p\.)\s*(\d{1,5})\b/gi,
    /\[page\s+(\d{1,5})\]/gi,
    /第\s*(\d{1,5})\s*页/g,
    /页码\s*[:：]?\s*(\d{1,5})/g,
    /(?:见|位于|出自|在于|在第)\s*(\d{1,5})\s*页/g,
  ];
  for (const re of patterns) {
    for (const match of folded.matchAll(re)) {
      const value = Number(match[1]);
      if (Number.isInteger(value) && value > 0 && !found.includes(value)) {
        found.push(value);
      }
    }
  }
  return found;
}

/** Extracts deduplicated Document names opened according to a landed Note turn's `steps`. */
export function extractOpenedDocumentsFromSteps(
  steps: readonly NoteStep[],
  docNameById: ReadonlyMap<string, string>,
): string[] {
  const seen = new Set<string>();
  const opened: string[] = [];
  const add = (name: string | undefined) => {
    const trimmed = name?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    opened.push(trimmed);
  };

  for (const step of steps) {
    if (step.kind === "call" && step.tool === "read_passages" && step.done !== false) {
      let resolvedAny = false;
      if (step.documentIds && step.documentIds.length > 0) {
        for (const id of step.documentIds) {
          add(docNameById.get(id) ?? id);
          resolvedAny = true;
        }
      } else if (step.documentId) {
        add(docNameById.get(step.documentId) ?? step.summary);
        resolvedAny = true;
      }
      if (!resolvedAny && step.readBatch && step.readBatch.names.length > 0) {
        for (const name of step.readBatch.names) add(name);
        resolvedAny = true;
      }
      if (!resolvedAny && step.summary.trim()) {
        add(step.summary);
      }
    } else if (
      step.kind === "own" &&
      step.failed !== true &&
      step.action.library?.kind === "document"
    ) {
      add(step.action.library.name);
    }
  }
  return opened;
}

export interface StandaloneToolRecord {
  readonly kind?: string;
  readonly title?: string;
  readonly rawInput?: Record<string, unknown>;
  readonly locations?: readonly { path?: unknown }[];
}

function collectStrings(value: unknown, out: string[], depth = 0): void {
  if (depth > 4 || value === null || value === undefined) return;
  if (typeof value === "string") {
    if (value.trim()) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, depth + 1);
    return;
  }
  if (typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectStrings(entry, out, depth + 1);
    }
  }
}

/** Extracts deduplicated known fixture filenames opened by standalone ACP tool calls. */
export function extractOpenedDocumentsFromStandaloneTools(
  toolCalls: readonly StandaloneToolRecord[],
  knownFilenames: readonly string[],
): string[] {
  const seen = new Set<string>();
  const opened: string[] = [];
  const lowerKnown = knownFilenames.map((name) => ({
    name,
    lower: name.toLowerCase(),
    stemLower: name.replace(/\.[^.]+$/, "").toLowerCase(),
  }));

  for (const call of toolCalls) {
    const texts: string[] = [];
    if (call.title) texts.push(call.title);
    if (call.rawInput) collectStrings(call.rawInput, texts);
    if (call.locations) collectStrings(call.locations, texts);
    for (const raw of texts) {
      const normalized = raw.replace(/\\/g, "/");
      const baseLower = basename(normalized).toLowerCase();
      const rawLower = normalized.toLowerCase();
      for (const entry of lowerKnown) {
        if (seen.has(entry.name)) continue;
        if (
          baseLower === entry.lower ||
          rawLower.includes(entry.lower) ||
          (call.kind === "read" && baseLower === entry.stemLower)
        ) {
          seen.add(entry.name);
          opened.push(entry.name);
        }
      }
    }
  }
  return opened;
}

export interface EverydayQuestionScore {
  readonly figureExact: boolean;
  readonly pageMatches: boolean;
  readonly namedPages: readonly number[];
  readonly expectedFigure: string;
  readonly expectedPage: number;
  readonly openedDocuments: readonly string[];
  readonly passed: boolean;
}

export function scoreEverydayQuestion(input: {
  readonly reply: string;
  readonly expectedFigure: string;
  readonly expectedPage: number;
  readonly openedDocuments: readonly string[];
}): EverydayQuestionScore {
  const figureExact = hasExactFigure(input.reply, input.expectedFigure);
  const namedPages = extractNamedPages(input.reply);
  const pageMatches = namedPages.length === 1 && namedPages[0] === input.expectedPage;
  const openedDocuments = [...new Set(input.openedDocuments)];
  return {
    figureExact,
    pageMatches,
    namedPages,
    expectedFigure: input.expectedFigure,
    expectedPage: input.expectedPage,
    openedDocuments,
    passed: figureExact && pageMatches && openedDocuments.length > 0,
  };
}

export interface EverydaySummaryScore {
  readonly factsMatched: number;
  readonly factsTotal: number;
  readonly matchedFactIds: readonly string[];
  readonly missedFactIds: readonly string[];
  readonly openedCount: number;
  readonly openedTotal: number;
  readonly openedDocuments: readonly string[];
  readonly passed: boolean;
}

export function scoreEverydaySummary(input: {
  readonly text: string;
  readonly facts: readonly EverydayPlantedFact[];
  readonly openedDocuments: readonly string[];
  readonly knownDocuments: readonly string[];
}): EverydaySummaryScore {
  const matchedFactIds: string[] = [];
  const missedFactIds: string[] = [];
  for (const fact of input.facts) {
    if (hasExactFigure(input.text, fact.figure)) matchedFactIds.push(fact.id);
    else missedFactIds.push(fact.id);
  }
  const knownLower = new Map(input.knownDocuments.map((n) => [n.toLowerCase(), n]));
  const knownStemLower = new Map(
    input.knownDocuments.map((n) => [n.replace(/\.[^.]+$/, "").toLowerCase(), n]),
  );
  const matchedDocs = new Set<string>();
  for (const raw of input.openedDocuments) {
    const key = raw.trim().toLowerCase();
    const stemKey = key.replace(/\.[^.]+$/, "");
    const canonical = knownLower.get(key) ?? knownStemLower.get(stemKey);
    if (canonical) matchedDocs.add(canonical);
  }
  const openedDocuments = [...matchedDocs];
  return {
    factsMatched: matchedFactIds.length,
    factsTotal: input.facts.length,
    matchedFactIds,
    missedFactIds,
    openedCount: openedDocuments.length,
    openedTotal: input.knownDocuments.length,
    openedDocuments,
    passed:
      matchedFactIds.length === input.facts.length &&
      openedDocuments.length === input.knownDocuments.length,
  };
}

/** Extracts every numeric token in a paragraph (normalizing full-width digits and commas). */
export function extractParagraphNumbers(paragraph: string): string[] {
  const folded = fold(paragraph);
  const matches = folded.match(/\d+(?:,\d{3})*(?:\.\d+)?/g) ?? [];
  return matches.map((token) => token.replace(/,/g, ""));
}

/** Splits Markdown or plain Note text into non-empty paragraphs. */
export function splitMarkdownParagraphs(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const byBlank = trimmed
    .split(/\r?\n[ \t]*\r?\n+/)
    .map((p) => p.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (byBlank.length > 1) return byBlank;
  return trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Extracts top-level non-empty paragraph/block texts directly from a Note's Yjs snapshot. */
export function extractNoteParagraphs(snapshot: MindContentSnapshot): string[] {
  const doc = new Y.Doc();
  try {
    const state =
      snapshot.state instanceof Uint8Array ? snapshot.state : Uint8Array.from(snapshot.state);
    Y.applyUpdate(doc, state);
    const root = yXmlFragmentToProseMirrorRootNode(
      doc.getXmlFragment(MIND_CONTENT_FIELD),
      mindSchema,
    );
    const paragraphs: string[] = [];
    root.forEach((child) => {
      const text = child.textBetween(0, child.content.size, " ").trim();
      if (text) paragraphs.push(text);
    });
    return paragraphs;
  } finally {
    doc.destroy();
  }
}

export interface EverydayEditScore {
  readonly paragraphCountMatches: boolean;
  readonly otherParagraphsUnchanged: boolean;
  readonly targetChanged: boolean;
  readonly onlyThirdChanged: boolean;
  readonly isShorter: boolean;
  readonly beforeChars: number;
  readonly afterChars: number;
  readonly expectedNumbers: readonly string[];
  readonly missingNumbers: readonly string[];
  readonly allNumbersKept: boolean;
  readonly passed: boolean;
}

const normalizeParagraph = (text: string): string =>
  text.replace(/\r\n/g, "\n").replace(/\s+/g, " ").trim();

export function scoreEverydayEdit(input: {
  readonly beforeParagraphs: readonly string[];
  readonly afterParagraphs: readonly string[];
  readonly targetIndex?: number;
}): EverydayEditScore {
  const targetIndex = input.targetIndex ?? 2;
  const before = input.beforeParagraphs.map(normalizeParagraph);
  const after = input.afterParagraphs.map(normalizeParagraph);
  const targetBefore = before[targetIndex] ?? "";
  const targetAfter = after[targetIndex] ?? "";

  const paragraphCountMatches = after.length === before.length;
  let otherParagraphsUnchanged = paragraphCountMatches;
  if (paragraphCountMatches) {
    for (let i = 0; i < before.length; i += 1) {
      if (i === targetIndex) continue;
      if (after[i] !== before[i]) {
        otherParagraphsUnchanged = false;
        break;
      }
    }
  }
  const targetChanged = targetAfter.length > 0 && targetAfter !== targetBefore;
  const onlyThirdChanged = otherParagraphsUnchanged && targetChanged;
  const beforeChars = targetBefore.length;
  const afterChars = targetAfter.length;
  const isShorter = targetAfter.length > 0 && afterChars < beforeChars;

  const expectedNumbers = extractParagraphNumbers(targetBefore);
  const missingNumbers = expectedNumbers.filter((num) => !hasExactFigure(targetAfter, num));
  const allNumbersKept = expectedNumbers.length > 0 && missingNumbers.length === 0;

  return {
    paragraphCountMatches,
    otherParagraphsUnchanged,
    targetChanged,
    onlyThirdChanged,
    isShorter,
    beforeChars,
    afterChars,
    expectedNumbers,
    missingNumbers,
    allNumbersKept,
    passed: onlyThirdChanged && isShorter && allNumbersKept,
  };
}

export interface ProgramErrorSignal {
  readonly source: "wire-frame" | "stop-reason" | "reply-form";
  readonly message: string;
  readonly stopReason?: string;
}

const MAX_ERROR_MESSAGE_CHARS = 200;

function collapseErrorText(raw: string): string {
  const singleLine = raw.replace(/\s+/g, " ").trim();
  if (singleLine.length <= MAX_ERROR_MESSAGE_CHARS) return singleLine;
  return `${singleLine.slice(0, MAX_ERROR_MESSAGE_CHARS - 3).trimEnd()}...`;
}

/** Extracts a concise single-line message from a JSON-RPC error object, Error, or string. */
export function formatWireErrorObject(error: unknown): string {
  if (typeof error === "string") return collapseErrorText(error);
  if (error instanceof Error) return collapseErrorText(error.message);
  if (!error || typeof error !== "object") return "";
  const rec = error as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof rec.message === "string" && rec.message.trim()) {
    parts.push(rec.message.trim());
  }
  const data =
    rec.data && typeof rec.data === "object" ? (rec.data as Record<string, unknown>) : null;
  const detail =
    typeof data?.details === "string"
      ? data.details.trim()
      : typeof data?.message === "string"
        ? data.message.trim()
        : typeof rec.details === "string"
          ? rec.details.trim()
          : "";
  if (detail && !parts.some((p) => p.includes(detail))) {
    parts.push(detail);
  }
  if (parts.length === 0 && rec.error !== undefined) {
    const nested = formatWireErrorObject(rec.error);
    if (nested) parts.push(nested);
  }
  if (parts.length === 0 && typeof rec.code === "number") {
    parts.push(`code ${rec.code}`);
  }
  return collapseErrorText(parts.join(": "));
}

const REPLY_ERROR_PREFIX_RE =
  /^(?:(?:API\s+Error|Error|Fatal\s+error|Request\s+failed|Agent\s+terminated\s+due\s+to\s+error)\s*[:：]\s*\S|(?:\[ERROR\]|ERROR\s*[:：])\s*\S)/i;

/**
 * Fallback detector for programs that emit an upstream service error as plain text followed by a
 * normal `end_turn` (as Antigravity CLI does for quota/service errors). Checks structural error
 * forms only (warning banner, leading error header, or raw JSON error envelope), never a model's
 * prose wording.
 */
export function detectReplyFormError(reply: string, programId?: string): ProgramErrorSignal | null {
  const trimmed = reply.trim();
  if (!trimmed) return null;

  if (programId === "antigravity" || trimmed.startsWith("⚠")) {
    const agyErr = antigravityReplyError(trimmed);
    if (agyErr) {
      return { source: "reply-form", message: collapseErrorText(agyErr.message) };
    }
  }

  // Raw JSON error envelope as the entire reply (e.g. {"error":{"code":400,"message":"..."}}).
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object" && "error" in parsed) {
        const errField = (parsed as Record<string, unknown>).error;
        if (errField && (typeof errField === "string" || typeof errField === "object")) {
          const msg = formatWireErrorObject(errField);
          if (msg) return { source: "reply-form", message: msg };
        }
      }
    } catch {
      // Not valid JSON.
    }
  }

  // Concise standalone CLI warning/error banner (never a multi-section document).
  if (trimmed.length <= 1500 && !/^#{1,3}\s/m.test(trimmed)) {
    if (/^⚠\s+\S/.test(trimmed) || REPLY_ERROR_PREFIX_RE.test(trimmed)) {
      return { source: "reply-form", message: collapseErrorText(trimmed) };
    }
  }

  return null;
}

const firstNonEmpty = (...values: (string | null | undefined)[]): string => {
  for (const val of values) {
    if (typeof val === "string" && val.trim()) return collapseErrorText(val);
  }
  return "";
};

/**
 * Detects whether a turn ended with the program reporting an error rather than an answer.
 * Checks wire signals first (JSON-RPC error frame, error update frame, Claude/Codex error result,
 * non-`end_turn` ACP `stopReason`) and falls back to structural reply-form detection only when the
 * wire reported normal completion.
 */
export function detectWireProgramError(input: {
  readonly wireEvents: readonly WireEvent[];
  readonly reply?: string;
  readonly programId?: string;
  readonly promptResult?: Record<string, unknown> | null;
}): ProgramErrorSignal | null {
  const reply = input.reply ?? "";

  if (input.promptResult) {
    const res = input.promptResult;
    if (res.isError === true || res.is_error === true || res.error !== undefined) {
      const msg = firstNonEmpty(
        formatWireErrorObject(res.error ?? res.message),
        reply,
        "wire error result",
      );
      return { source: "wire-frame", message: msg };
    }
    const stopReason = typeof res.stopReason === "string" ? res.stopReason.trim() : "";
    if (stopReason && stopReason !== "end_turn") {
      const msg = firstNonEmpty(reply, `stopReason=${stopReason}`);
      return { source: "stop-reason", stopReason, message: msg };
    }
  }

  // Inspect wire events (covers both Note and standalone arms). Ignore recoverable probe errors
  // like `response:session/set_model` or `response:session/load`.
  const FATAL_RESPONSE_KINDS = new Set([
    "response:session/prompt",
    "response:session/new",
    "response:initialize",
  ]);
  for (const ev of input.wireEvents) {
    if (
      ev.isError === true &&
      ev.kind !== "tool_call" &&
      ev.kind !== "tool_call_update" &&
      ev.kind !== "claude.toolResult" &&
      ev.kind !== "codex.toolResult" &&
      (!ev.kind.startsWith("response:") || FATAL_RESPONSE_KINDS.has(ev.kind))
    ) {
      const msg = firstNonEmpty(ev.errorMessage, reply, ev.subtype, ev.kind);
      return { source: "wire-frame", message: msg };
    }
    if (ev.kind === "claude.result" && typeof ev.subtype === "string" && ev.subtype !== "success") {
      const msg = firstNonEmpty(ev.errorMessage, reply, ev.subtype);
      return { source: "wire-frame", message: msg };
    }
  }

  for (const ev of input.wireEvents) {
    if (ev.kind === "response:session/prompt") {
      const stopReason = typeof ev.stopReason === "string" ? ev.stopReason.trim() : "";
      if (stopReason && stopReason !== "end_turn") {
        const msg = firstNonEmpty(ev.errorMessage, reply, `stopReason=${stopReason}`);
        return { source: "stop-reason", stopReason, message: msg };
      }
    }
  }

  return detectReplyFormError(reply, input.programId);
}

/** Formats a detected program error concisely for the report's Errors column. */
export function formatProgramError(signal: ProgramErrorSignal): string {
  if (signal.source === "stop-reason" && signal.stopReason) {
    if (signal.message && signal.message !== `stopReason=${signal.stopReason}`) {
      return `program error (${signal.stopReason}): ${signal.message}`;
    }
    return `program error (${signal.stopReason})`;
  }
  return `program error: ${signal.message}`;
}
