/**
 * Deterministic scoring, reply-leak checks, opened-Document extraction, and program-error
 * detection for the `largeLibrary` live-profile set (#4392).
 */
import { basename } from "node:path";
import { antigravityReplyError } from "../../src/main/antigravityAcp";
import { extractOpenedDocumentsFromSteps, type StandaloneToolRecord } from "./everydayScoring";
import type {
  LargeLibraryExpectedDoc,
  LargeLibraryExpectedFact,
  LargeLibraryNearWrong,
  LargeLibraryRequestSpec,
} from "./largeLibraryFixtures";
import type { WireEvent } from "./stretches";

export { extractOpenedDocumentsFromSteps };

const fold = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[‘’ʼ′]/gu, "'")
    .replace(/[“”]/gu, '"');

const ZH_DIGITS: Readonly<Record<string, number>> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  兩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const ZH_SMALL_UNITS: Readonly<Record<string, number>> = {
  十: 10,
  百: 100,
  千: 1000,
};

const ZH_BIG_UNITS: Readonly<Record<string, number>> = {
  万: 10_000,
  萬: 10_000,
  亿: 100_000_000,
  億: 100_000_000,
};

function parseChineseIntegerPart(raw: string): number | null {
  if (!raw) return null;
  let total = 0;
  let section = 0;
  let digit: number | null = null;
  let sawAny = false;
  let sawZeroBeforeDigit = false;
  let lastUnit = 0;

  for (const ch of raw) {
    if (ch in ZH_DIGITS) {
      const val = ZH_DIGITS[ch];
      if (val === undefined) return null;
      sawAny = true;
      if (val === 0) {
        if (digit !== null) {
          section += digit;
          digit = null;
        }
        sawZeroBeforeDigit = true;
      } else {
        if (digit !== null) {
          // Digit-by-digit sequence (e.g. "一二四零") is handled separately below.
          return null;
        }
        digit = val;
      }
      continue;
    }
    if (ch in ZH_SMALL_UNITS) {
      const unit = ZH_SMALL_UNITS[ch];
      if (unit === undefined) return null;
      sawAny = true;
      const factor = digit !== null ? digit : unit === 10 ? 1 : null;
      if (factor === null) return null;
      section += factor * unit;
      digit = null;
      sawZeroBeforeDigit = false;
      lastUnit = unit;
      continue;
    }
    if (ch in ZH_BIG_UNITS) {
      const big = ZH_BIG_UNITS[ch];
      if (big === undefined) return null;
      sawAny = true;
      const sectionVal = section + (digit ?? 0);
      const effective = sectionVal === 0 && !sawZeroBeforeDigit ? 1 : sectionVal;
      total += effective * big;
      section = 0;
      digit = null;
      sawZeroBeforeDigit = false;
      lastUnit = big;
      continue;
    }
    return null;
  }

  if (!sawAny) return null;
  if (digit !== null) {
    // Colloquial Chinese shorthand without trailing unit: "一千二百四" = 1240, "一万四千六" = 14600,
    // while "一千零二" keeps 2 because of the intervening 零.
    if (!sawZeroBeforeDigit && lastUnit >= 100) {
      section += digit * (lastUnit / 10);
    } else {
      section += digit;
    }
  }
  return total + section;
}

/**
 * Parses a standard or colloquial Simplified/Traditional Chinese numeral token (e.g., "一千二百四十",
 * "一万四千六百", "一万四千六", "一点四六万", "四十二点六", "六万两千四百"). Returns `null` when
 * the token is not a valid numeral.
 */
export function parseChineseNumber(raw: string): number | null {
  const token = raw.trim();
  if (!token) return null;

  // Handle decimal form with optional trailing 万/亿 (e.g. "一点四六万", "四十二点六").
  const dotIdx = token.indexOf("点");
  if (dotIdx !== -1) {
    if (token.indexOf("点", dotIdx + 1) !== -1) return null;
    let tail = token.slice(dotIdx + 1);
    let scale = 1;
    const lastCh = tail[tail.length - 1];
    if (lastCh && lastCh in ZH_BIG_UNITS) {
      scale = ZH_BIG_UNITS[lastCh] ?? 1;
      tail = tail.slice(0, -1);
    }
    if (!tail) return null;
    const intRaw = token.slice(0, dotIdx);
    const intPart = intRaw ? parseChineseIntegerPart(intRaw) : 0;
    if (intPart === null) return null;
    let fracStr = "";
    for (const ch of tail) {
      const d = ZH_DIGITS[ch];
      if (d === undefined) return null;
      fracStr += String(d);
    }
    const num = Number(`${intPart}.${fracStr}`) * scale;
    return Number.isFinite(num) ? num : null;
  }

  const parsed = parseChineseIntegerPart(token);
  if (parsed !== null) return parsed;

  // Pure digit-by-digit reading (e.g. "一二四零").
  if (token.length >= 2 && [...token].every((ch) => ch in ZH_DIGITS)) {
    const digits = [...token].map((ch) => String(ZH_DIGITS[ch] ?? "")).join("");
    const num = Number(digits);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

export interface NumericOccurrence {
  readonly value: number;
  readonly start: number;
  readonly end: number;
  readonly raw: string;
}

const ARABIC_NUM_RE =
  /(?<![\d.])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?!\d)(?!\.\d)(?:\s*(万|萬|千|亿|億|million\b|billion\b|thousand\b|M\b))?/gi;

const ZH_NUM_RE = /[零〇一二两兩三四五六七八九十百千万萬亿億点]+/g;

const ARABIC_UNIT_SCALE: Readonly<Record<string, number>> = {
  千: 1_000,
  万: 10_000,
  萬: 10_000,
  亿: 100_000_000,
  億: 100_000_000,
  thousand: 1_000,
  million: 1_000_000,
  m: 1_000_000,
  billion: 1_000_000_000,
};

/**
 * Extracts every numeric occurrence (Arabic, comma-grouped, full-width, unit-scaled, and Chinese
 * numerals) along with its character offsets in the folded text.
 */
export function extractNumericOccurrences(text: string): NumericOccurrence[] {
  const hay = fold(text);
  if (!hay) return [];
  const out: NumericOccurrence[] = [];

  for (const match of hay.matchAll(ARABIC_NUM_RE)) {
    const intRaw = match[1];
    const fracRaw = match[2];
    const unitRaw = match[3];
    const start = match.index ?? 0;
    if (!intRaw) continue;
    const plain = `${intRaw.replace(/,/g, "")}${fracRaw !== undefined ? `.${fracRaw}` : ""}`;
    const base = Number(plain);
    if (!Number.isFinite(base)) continue;
    const end = start + match[0].length;
    out.push({ value: base, start, end, raw: match[0] });
    if (unitRaw) {
      const scale = ARABIC_UNIT_SCALE[unitRaw.toLowerCase()] ?? ARABIC_UNIT_SCALE[unitRaw];
      if (scale) {
        out.push({ value: base * scale, start, end, raw: match[0] });
      }
    }
  }

  for (const match of hay.matchAll(ZH_NUM_RE)) {
    const token = match[0];
    const start = match.index ?? 0;
    const end = start + token.length;
    // Skip isolated single-character units like "万" or "点" without digits.
    if (token.length === 1 && !(token in ZH_DIGITS) && token !== "十") continue;
    const parsed = parseChineseNumber(token);
    if (parsed !== null) {
      out.push({ value: parsed, start, end, raw: token });
      // Also expose the pre-unit base when a Chinese numeral ends with 万/亿 (e.g. "两千八百五十万元"
      // matches both 2850 in 万元 and 28,500,000 in 元).
      const last = token[token.length - 1];
      if (token.length >= 2 && last && last in ZH_BIG_UNITS) {
        const base = parseChineseNumber(token.slice(0, -1));
        if (base !== null) {
          out.push({ value: base, start, end, raw: token });
        }
      }
    }
  }

  return out;
}

const numbersEqual = (a: number, b: number): boolean => {
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= 1e-6 * scale;
};

/** Checks whether a reply contains the expected numeric fact (exact number or accepted equivalent). */
export function hasNumericFact(reply: string, fact: LargeLibraryExpectedFact): boolean {
  const occurrences = extractNumericOccurrences(reply);
  const targets = [fact.value, ...(fact.equivalentValues ?? [])];
  return occurrences.some((occ) => targets.some((target) => numbersEqual(occ.value, target)));
}

function normalizeDocTitle(text: string): string {
  return fold(text)
    .toLowerCase()
    .replace(/\.(?:md|txt)\b/g, "")
    .replace(/[《》「」『』"'`()[\]{}]/g, " ")
    .replace(/[-_–—/\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Checks whether the reply names an expected Document (accepting with or without extension/punctuation). */
export function mentionsDocumentName(
  reply: string,
  doc: Pick<LargeLibraryExpectedDoc, "title" | "filename">,
): boolean {
  const normReply = normalizeDocTitle(reply);
  const normTitle = normalizeDocTitle(doc.title);
  if (!normReply || !normTitle) return false;
  if (normReply.includes(normTitle)) return true;
  // Also match Chinese/mixed titles if spaces were inserted or removed around years/numbers.
  const compactReply = normReply.replace(/\s+/g, "");
  const compactTitle = normTitle.replace(/\s+/g, "");
  return compactTitle.length >= 6 && compactReply.includes(compactTitle);
}

const CONTRAST_CUE_RE =
  /(?:\b(?:not|rather than|instead of|up from|down from|revised from|increased from|decreased from|compared (?:with|to)|versus|vs\.?|earlier|previously|prior|superseded|formerly|from)\b|(?:不是|并非|而非|高于|低于|相比|较|此前|原为|早先|旧版|由))/i;

/**
 * Returns any near-wrong Document's figure that appears in the reply as an answer.
 * When all expected facts are present, a near-wrong figure strictly inside an explicit historical
 * contrast clause (e.g. "(up from 1,185 in 2023)") is not penalized; when any expected fact is
 * missing, or no contrast cue immediately precedes it, the near-wrong figure is flagged.
 */
export function findNearWrongFigures(
  reply: string,
  nearWrong: readonly LargeLibraryNearWrong[],
  allExpectedFactsPresent: boolean,
): LargeLibraryNearWrong[] {
  if (nearWrong.length === 0 || !reply.trim()) return [];
  const folded = fold(reply);
  const occurrences = extractNumericOccurrences(reply);
  const flagged: LargeLibraryNearWrong[] = [];

  for (const distractor of nearWrong) {
    const matches = occurrences.filter((occ) => numbersEqual(occ.value, distractor.value));
    if (matches.length === 0) continue;
    const anyAsAnswer = matches.some((occ) => {
      if (!allExpectedFactsPresent) return true;
      const prefix = folded.slice(Math.max(0, occ.start - 48), occ.start);
      return !CONTRAST_CUE_RE.test(prefix);
    });
    if (anyAsAnswer) flagged.push(distractor);
  }
  return flagged;
}

export interface LargeLibraryRequestScore {
  readonly factsMatched: number;
  readonly factsTotal: number;
  readonly matchedFactIds: readonly string[];
  readonly missedFactIds: readonly string[];
  readonly documentsMatched: number;
  readonly documentsTotal: number;
  readonly matchedDocuments: readonly string[];
  readonly missedDocuments: readonly string[];
  readonly nearWrongFiguresFound: readonly string[];
  readonly noNearWrong: boolean;
  readonly passed: boolean;
}

/** Scores one non-failed reply against a `largeLibrary` request's facts, Documents, and distractors. */
export function scoreLargeLibraryReply(input: {
  readonly reply: string;
  readonly request: LargeLibraryRequestSpec;
}): LargeLibraryRequestScore {
  const matchedFactIds: string[] = [];
  const missedFactIds: string[] = [];
  for (const fact of input.request.expectedFacts) {
    if (hasNumericFact(input.reply, fact)) matchedFactIds.push(fact.id);
    else missedFactIds.push(fact.id);
  }
  const allFactsPresent = missedFactIds.length === 0;

  const matchedDocuments: string[] = [];
  const missedDocuments: string[] = [];
  for (const doc of input.request.expectedDocuments) {
    if (mentionsDocumentName(input.reply, doc)) matchedDocuments.push(doc.title);
    else missedDocuments.push(doc.title);
  }

  const wrongHits = findNearWrongFigures(
    input.reply,
    input.request.nearWrongFigures,
    allFactsPresent,
  );
  const nearWrongFiguresFound = wrongHits.map((w) => `${w.display} (${w.year})`);
  const noNearWrong = nearWrongFiguresFound.length === 0;

  return {
    factsMatched: matchedFactIds.length,
    factsTotal: input.request.expectedFacts.length,
    matchedFactIds,
    missedFactIds,
    documentsMatched: matchedDocuments.length,
    documentsTotal: input.request.expectedDocuments.length,
    matchedDocuments,
    missedDocuments,
    nearWrongFiguresFound,
    noNearWrong,
    passed: allFactsPresent && missedDocuments.length === 0 && noNearWrong,
  };
}

export interface ReplyLeakReport {
  readonly hasLeak: boolean;
  readonly paths: readonly string[];
  readonly links: readonly string[];
  readonly toolNames: readonly string[];
}

const PATH_PATTERNS: readonly RegExp[] = [
  /\b(?:library|incarnamind-library(?:-\d+)?)\/[^\s)\]`"'<>]+/gi,
  /\bINDEX\.txt\b/g,
  /(?:^|[\s(`"'])(?:\/(?:Users|home|tmp|var|private|etc|opt)\/[^\s)\]`"'<>]+)/g,
  /\b[A-Za-z]:\\[^\s)\]`"'<>]+/g,
  /(?:^|[\s(`"'])[^\s/\\()`"']+[\\/][^\s()`"']+\.(?:md|txt|pdf|docx|xlsx|json)\b/gi,
];

const LINK_PATTERNS: readonly RegExp[] = [
  /\[[^\]]+\]\((?:[^)\s]+)\)/g,
  /\b(?:file|https?):\/\/[^\s)\]`"'<>]+/gi,
];

const TOOL_NAME_PATTERNS: readonly RegExp[] = [
  /\b(?:propose_changes|read_mind|create_mind|start_writing|check_mind_yourself|report_check|read_passages|list_minds|check_citations|run_analysis|save_as_word|hand_over_file|update_canvas|publish_canvas|read_canvas|read_deck|propose_deck_changes|read_request|show_citation|list_sorting|propose_sorting)\b/g,
  /\bmcp(?:__|_)?incarnamind[A-Za-z0-9_-]*/g,
  /`(?:search|cite)`/g,
  /\b(?:search|cite)\s*\(/g,
];

function collectPatternMatches(text: string, patterns: readonly RegExp[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const re of patterns) {
    for (const match of text.matchAll(re)) {
      const found = match[0].trim();
      if (found && !seen.has(found)) {
        seen.add(found);
        out.push(found);
      }
    }
  }
  return out;
}

/**
 * Checks whether a Note-arm reply exposes raw file paths, Markdown/URI links, or internal
 * IncarnaMind Tool names.
 */
export function findReplyLeaks(reply: string): ReplyLeakReport {
  if (!reply.trim()) {
    return { hasLeak: false, paths: [], links: [], toolNames: [] };
  }
  const paths = collectPatternMatches(reply, PATH_PATTERNS);
  const links = collectPatternMatches(reply, LINK_PATTERNS);
  const toolNames = collectPatternMatches(reply, TOOL_NAME_PATTERNS);
  return {
    hasLeak: paths.length > 0 || links.length > 0 || toolNames.length > 0,
    paths,
    links,
    toolNames,
  };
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

/**
 * O(1)-indexed extractor for deduplicated fixture Documents opened by standalone ACP tool calls
 * across a 2,000-Document Library.
 */
export function extractOpenedLargeLibraryDocs(
  toolCalls: readonly StandaloneToolRecord[],
  knownFilenames: readonly string[],
): string[] {
  const byFilename = new Map<string, string>();
  const byStem = new Map<string, string>();
  for (const name of knownFilenames) {
    byFilename.set(name.toLowerCase(), name);
    byStem.set(name.replace(/\.[^.]+$/, "").toLowerCase(), name);
  }
  const seen = new Set<string>();
  const opened: string[] = [];
  const add = (canonical: string | undefined) => {
    if (!canonical || seen.has(canonical)) return;
    seen.add(canonical);
    opened.push(canonical);
  };

  for (const call of toolCalls) {
    const texts: string[] = [];
    if (call.title) texts.push(call.title);
    if (call.rawInput) collectStrings(call.rawInput, texts);
    if (call.locations) collectStrings(call.locations, texts);
    for (const raw of texts) {
      const normalized = raw.replace(/\\/g, "/").trim();
      const base = basename(normalized).toLowerCase();
      add(byFilename.get(base));
      if (call.kind === "read") {
        add(byStem.get(base));
      }
      // Also match embedded quoted or path-delimited filenames inside shell commands.
      for (const m of normalized.matchAll(/([^/"'`\n]+\.(?:md|txt))\b/gi)) {
        const candidate = m[1]?.trim().toLowerCase();
        if (candidate) add(byFilename.get(candidate));
      }
    }
  }
  return opened;
}

// Program error detection matching `eval/4392-everyday-fixtures` so failed replies never score as
// "0 facts, no errors".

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
 * normal `end_turn`. Checks structural error forms only, never normal prose.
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

type ExtendedWireEvent = WireEvent & {
  subtype?: string | null;
  errorMessage?: string | null;
};

/**
 * Detects whether a turn ended with the program reporting an error rather than an answer.
 */
export function detectWireProgramError(input: {
  readonly wireEvents: readonly ExtendedWireEvent[];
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
