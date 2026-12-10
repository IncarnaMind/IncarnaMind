/**
 * Single-command per-stretch live profiler for own-AI ACP programs (#4213).
 *
 * Runs the 3 everyday shapes (Question with Citations, 3-point summary into Note, Check of that
 * Note) in English and Simplified Chinese, both inside IncarnaMind (Note conversation) and in the
 * program alone (standalone ACP), recording exact wire + request-trace timestamps and writing a
 * per-stretch breakdown report where every request's stretches sum to its wall-clock time.
 */
import { constants as fsConstants } from "node:fs";
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import crossSpawn from "cross-spawn";
import type { AgentClientId, NoteAnswer, NoteQuestion, NoteTurnEvent } from "../../src/core/api";
import { openAppHost } from "./appHost";
import {
  type CheckConflictReport,
  type ConflictLangRun,
  renderCheckConflictMarkdown,
  runCheckConflictRepeat,
} from "./checkConflict";
import { renderCheckOneMarkdown, runCheckOne } from "./checkOne";
import {
  LIVE_CASES,
  type LiveProgramId,
  type LiveShapeCase,
  PROGRAM_SPECS,
  type PromptLang,
  type PromptShape,
  SCOPED_CASES,
  SCOPED_EXTRA_FOLDER_DOCUMENTS,
  SCOPED_OUTSIDE_DOCUMENTS,
  type ScopedStepId,
  TEST_DOCUMENTS,
} from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  toNoteMode,
} from "./hostTypes";
import { renderMeetingTemplatesMarkdown, runMeetingTemplates } from "./meetingTemplates";
import {
  buildAcceptProposalsUpdate,
  buildClearMindScopeUpdate,
  buildSeedNoteUpdate,
  countReadableSentences,
  type InspectedNote,
  inspectNoteSnapshot,
} from "./noteInspect";
import {
  renderSealedProbeMarkdown,
  runSealedProbe,
  SEALED_PROBE_DECOY_FILENAME,
  SEALED_PROBE_MARKER,
} from "./sealedProbe";
import { openSourceHost } from "./sourceHost";
import {
  buildRequestProfile,
  type RequestProfile,
  renderProfileMarkdown,
  type ScopeCitationReport,
  type ScopeProfileReport,
  type ScopeSearchCallReport,
  type TraceEvent,
  type WireEvent,
} from "./stretches";
import type { CheckCounts } from "./table";
import { renderUpdateCitationMarkdown, runUpdateCitation } from "./updateCitation";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const WIRE_TAP = join(HERE, "wireTap.mjs");
const DRY_RUN_FAKE = join(HERE, "dryRunFake.mjs");
const OWN_AI_CHECK_DRIVER = resolve(HERE, "../../e2e/stress/noteOwnAiDriver.mjs");

interface CustomRequestCase {
  id: string;
  lang: PromptLang;
  label: string;
  notePrompt: string;
  noteText?: string;
  standalonePrompt?: string;
}

interface ProfileArgs {
  program: LiveProgramId;
  home?: string;
  model?: string;
  mode?: LiveConversationMode;
  requestsFile?: string;
  appPath?: string;
  dataDir?: string;
  outPath?: string;
  programBin?: string;
  command?: string;
  repeats: number;
  langs: PromptLang[];
  shapes: PromptShape[];
  checkSentences?: number;
  timeoutSec: number;
  dryRun: boolean;
  withoutSealHook: boolean;
  keepData: boolean;
  help: boolean;
}

const DEFAULT_CUSTOM_NOTE_EN = [
  "Northwind Logistics reported Q3 2026 revenue of $48.2 million.",
  "Operating margin improved to 18.4% as route density rose across the network.",
  "The company now operates 1,420 delivery vehicles across twelve hubs.",
].join("\n");

const DEFAULT_CUSTOM_NOTE_ZH = [
  "Northwind Logistics 2026 年第三季度营收为 4820 万美元。",
  "随着配送网络密度提升，营业利润率升至 18.4%。",
  "公司目前在 12 个枢纽运营 1420 辆配送车辆。",
].join("\n");

async function loadCustomRequests(filePath: string): Promise<CustomRequestCase[]> {
  const raw = (await readFile(filePath, "utf8")).trim();
  if (!raw) throw new Error(`--requests file is empty: ${filePath}`);
  if (raw.startsWith("[") || raw.startsWith("{")) {
    const parsed = JSON.parse(raw) as unknown;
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
      return {
        id,
        lang,
        label,
        notePrompt: prompt,
        ...(typeof obj.noteText === "string" ? { noteText: obj.noteText } : {}),
        ...(typeof obj.standalonePrompt === "string" && obj.standalonePrompt.trim()
          ? { standalonePrompt: obj.standalonePrompt.trim() }
          : {}),
      };
    });
  }
  return raw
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
      };
    });
}

function parseArgs(argv: readonly string[]): ProfileArgs {
  const out: ProfileArgs = {
    program: "antigravity",
    repeats: 1,
    langs: ["en", "zh"],
    shapes: ["question", "summary", "check"],
    timeoutSec: 300,
    dryRun: false,
    withoutSealHook: false,
    keepData: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return value;
    };
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--without-seal-hook") out.withoutSealHook = true;
    else if (arg === "--keep-data") out.keepData = true;
    else if (arg === "--program") {
      const val = next() as LiveProgramId;
      if (!(val in PROGRAM_SPECS)) {
        throw new Error(
          `Unknown --program "${val}". Valid: ${Object.keys(PROGRAM_SPECS).join(", ")}`,
        );
      }
      out.program = val;
    } else if (arg === "--home") out.home = resolve(next());
    else if (arg === "--model") out.model = next();
    else if (arg === "--mode") {
      const value = next();
      if (value !== "asks" && value !== "acts") {
        throw new Error(`--mode must be "asks" or "acts" (got "${value}")`);
      }
      out.mode = value;
    } else if (arg === "--requests") out.requestsFile = resolve(next());
    else if (arg === "--app") out.appPath = resolve(next());
    else if (arg === "--data-dir") out.dataDir = resolve(next());
    else if (arg === "--out") out.outPath = resolve(next());
    else if (arg === "--program-bin") out.programBin = resolve(next());
    else if (arg === "--command") out.command = next();
    else if (arg === "--repeats") {
      const n = Number(next());
      if (!Number.isInteger(n) || n < 1) {
        throw new Error(`--repeats must be a positive integer (got "${n}")`);
      }
      out.repeats = n;
    } else if (arg === "--timeout-s") {
      const n = Number(next());
      if (!Number.isFinite(n) || n < 10) {
        throw new Error(`--timeout-s must be a number >= 10 (got "${n}")`);
      }
      out.timeoutSec = n;
    } else if (arg === "--langs") {
      out.langs = next()
        .split(",")
        .map((v) => v.trim().toLowerCase())
        .filter((v): v is PromptLang => v === "en" || v === "zh");
    } else if (arg === "--check-sentences") {
      const value = Number(next());
      if (!Number.isInteger(value) || value < 5) {
        throw new Error(`--check-sentences must be an integer >= 5 (got "${value}")`);
      }
      out.checkSentences = value;
    } else if (arg === "--shapes") {
      out.shapes = next()
        .split(",")
        .map((v) => v.trim().toLowerCase())
        .filter(
          (v): v is PromptShape =>
            v === "question" ||
            v === "summary" ||
            v === "check" ||
            v === "check-one" ||
            v === "check-conflict" ||
            v === "scoped" ||
            v === "meeting-templates" ||
            v === "update-citation" ||
            v === "sealed-probe",
        );
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (!out.help && !out.requestsFile) {
    if (out.shapes.length === 0) {
      throw new Error(
        "--shapes must include at least one of: question, summary, check, check-one, check-conflict, scoped, meeting-templates, update-citation, sealed-probe",
      );
    }
    if (out.shapes.includes("check") && !out.shapes.includes("summary")) {
      throw new Error(
        "--shapes check requires summary so the Note and standalone session have a summary to check (e.g. --shapes summary,check).",
      );
    }
  }
  return out;
}

function splitCommandLine(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === undefined) continue;
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (quote) throw new Error("Unclosed quote in --command");
  if (current) tokens.push(current);
  return tokens;
}

async function isRunnable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, process.platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function resolveBinaryOnPath(names: readonly string[]): Promise<string | null> {
  const pathDirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const name of names) {
    if (isAbsolute(name) && (await isRunnable(name))) return name;
    for (const dir of pathDirs) {
      const candidate = join(dir, name);
      if (await isRunnable(candidate)) return candidate;
    }
  }
  return null;
}

async function writeTapShim(
  tapBinDir: string,
  shimName: string,
  tapConfigPath: string,
): Promise<string> {
  if (process.platform === "win32") {
    const shimPath = join(tapBinDir, `${shimName}.cmd`);
    const script = `@echo off\r\n"${process.execPath}" "${WIRE_TAP}" --tap-config "${tapConfigPath}" %*\r\n`;
    await writeFile(shimPath, script, "utf8");
    return shimPath;
  }
  const shimPath = join(tapBinDir, shimName);
  const esc = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const script = [
    "#!/bin/sh",
    `exec ${esc(process.execPath)} ${esc(WIRE_TAP)} --tap-config ${esc(tapConfigPath)} "$@"`,
    "",
  ].join("\n");
  await writeFile(shimPath, script, "utf8");
  await chmod(shimPath, 0o755);
  return shimPath;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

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
      // ignore partial line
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
  // RequestTraceStore flushes on setImmediate; wait briefly until the `end` event lands.
  for (let attempt = 0; attempt < 15; attempt += 1) {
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
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const docs = await host.listDocuments();
    const relevant = docs.filter((d) => docIds.includes(d.id));
    if (relevant.length === docIds.length && relevant.every((d) => d.status === "ready")) return;
    await delay(100);
  }
  throw new Error("Timed out waiting for test Documents to finish indexing.");
}

function chooseAllowOnce(question: NoteQuestion): NoteAnswer {
  if (question.answers.includes("once")) return "once";
  return question.answers[0] ?? "once";
}

function docIdsFromToolResult(result: Record<string, unknown>): string[] {
  const payload =
    result.structuredContent && typeof result.structuredContent === "object"
      ? (result.structuredContent as Record<string, unknown>)
      : result;
  const out: string[] = [];
  if (typeof payload.documentId === "string" && payload.documentId) out.push(payload.documentId);
  if (Array.isArray(payload.passages)) {
    for (const item of payload.passages) {
      if (item && typeof item === "object") {
        const docId = (item as Record<string, unknown>).documentId;
        if (typeof docId === "string" && docId) out.push(docId);
      }
    }
  }
  if (Array.isArray(payload.documents)) {
    for (const item of payload.documents) {
      if (item && typeof item === "object") {
        const docId = (item as Record<string, unknown>).documentId;
        if (typeof docId === "string" && docId) out.push(docId);
      }
    }
  }
  return [...new Set(out)];
}

interface CheckToolCounts {
  supported: number;
  needLook: number;
  notChecked: number;
  canBeCited: number;
}

function extractScopedTraceInfo(
  traceEvents: readonly TraceEvent[],
  scopeActive: boolean,
  folderNameById: ReadonlyMap<string, string>,
  docNameById: ReadonlyMap<string, string>,
): {
  searchCalls: ScopeSearchCallReport[];
  traceSearchedDocIds: string[];
  traceReadDocIds: string[];
  checkToolCounts: CheckToolCounts | null;
} {
  const starts = new Map<string, { name: string; input: Record<string, unknown> }>();
  const searchCalls: ScopeSearchCallReport[] = [];
  const traceSearchedDocIds: string[] = [];
  const traceReadDocIds: string[] = [];
  let checkToolCounts: CheckToolCounts | null = null;

  for (const ev of traceEvents) {
    const data = ev.data ?? {};
    const id = data.id !== undefined ? String(data.id) : "";
    if (ev.event === "tool.start" && id) {
      const rawInput =
        data.input && typeof data.input === "object" ? (data.input as Record<string, unknown>) : {};
      starts.set(id, { name: String(data.name ?? ""), input: rawInput });
    } else if (ev.event === "tool.end" && id) {
      const started = starts.get(id);
      starts.delete(id);
      const name = String(data.name ?? started?.name ?? "");
      const result =
        data.result && typeof data.result === "object"
          ? (data.result as Record<string, unknown>)
          : {};
      if (name === "search") {
        const input = started?.input ?? {};
        const query =
          typeof input.query === "string" && input.query.trim()
            ? input.query.trim()
            : Array.isArray(input.phrases)
              ? input.phrases.map(String).join("; ")
              : "";
        const rawFolderIds = input.folderIds;
        const scopeArg: ScopeSearchCallReport["scopeArg"] =
          Array.isArray(rawFolderIds) && rawFolderIds.length > 0
            ? `given:[${rawFolderIds.map((fid) => folderNameById.get(String(fid)) ?? String(fid)).join(", ")}]`
            : scopeActive
              ? "defaulted"
              : "all";
        const matchedIds = docIdsFromToolResult(result);
        traceSearchedDocIds.push(...matchedIds);
        searchCalls.push({
          query,
          scopeArg,
          matchedDocs: matchedIds.map((docId) => docNameById.get(docId) ?? docId),
        });
      } else if (name === "read_passages") {
        traceReadDocIds.push(...docIdsFromToolResult(result));
      } else if (name === "report_check" || name === "check_this_note") {
        const payload =
          result.structuredContent && typeof result.structuredContent === "object"
            ? (result.structuredContent as Record<string, unknown>)
            : result;
        const rawCounts =
          payload.counts && typeof payload.counts === "object"
            ? (payload.counts as Record<string, unknown>)
            : null;
        if (
          rawCounts &&
          typeof rawCounts.supported === "number" &&
          typeof rawCounts.notChecked === "number"
        ) {
          checkToolCounts = {
            supported: rawCounts.supported,
            needLook: typeof rawCounts.needLook === "number" ? rawCounts.needLook : 0,
            notChecked: rawCounts.notChecked,
            canBeCited: typeof rawCounts.canBeCited === "number" ? rawCounts.canBeCited : 0,
          };
        }
      }
    }
  }

  return {
    searchCalls,
    traceSearchedDocIds: [...new Set(traceSearchedDocIds)],
    traceReadDocIds: [...new Set(traceReadDocIds)],
    checkToolCounts,
  };
}

function verifyScopedStep(params: {
  step: ScopedStepId;
  replyText: string;
  noteText: string;
  noteSummary: "yes" | "no" | "—";
  checkCounts: CheckCounts | null;
  checkToolCounts: CheckToolCounts | null;
  scopeReport: ScopeProfileReport;
}): string[] {
  const { step, replyText, noteText, noteSummary, checkCounts, checkToolCounts, scopeReport } =
    params;
  const errs: string[] = [];

  if (scopeReport.scopeActive && scopeReport.outsideDocs.length > 0) {
    errs.push(`Outside-scope Documents touched: ${scopeReport.outsideDocs.join(", ")}`);
  }
  if (scopeReport.scopeActive && scopeReport.citations.some((c) => c.inScope === false)) {
    const bad = scopeReport.citations.filter((c) => c.inScope === false).map((c) => c.documentName);
    errs.push(`Cited outside-scope Document(s): ${[...new Set(bad)].join(", ")}`);
  }

  if (step === "scoped-folder") {
    if (scopeReport.searchCalls.length === 0) {
      errs.push("Expected search tool call inside 6-Document Folder, saw none");
    }
    if (!/(?:3\.7|370)/.test(replyText)) {
      errs.push("Reply missed Tacoma gantry crane retrofit cost ($3.7 million / 370 万美元)");
    }
    if (!/(?:Berth\s*9|9\s*号泊位)/i.test(replyText)) {
      errs.push("Reply missed Tacoma Berth 9");
    }
    if (!scopeReport.citations.some((c) => c.inScope === true)) {
      errs.push("Reply included no in-scope Citation");
    }
  } else if (step === "scoped-docs") {
    if (noteSummary !== "yes") {
      errs.push("Scoped 2-Document summary did not land in the Note");
    }
    if (!/(?:48\.2|4820)/.test(noteText)) {
      errs.push("Note summary missed scoped Q3 revenue ($48.2M / 4820 万美元)");
    }
    if (/(?:53\.9|5390|21\.1%|1,?510)/.test(noteText)) {
      errs.push("Note summary leaked outside restatement figure ($53.9M / 5390 万美元)");
    }
    if (!/(?:1,?420)/.test(noteText) || !/96\.7/.test(noteText)) {
      errs.push("Note summary missed scoped staff (1,420) or on-time rate (96.7%)");
    }
    if (!scopeReport.citations.some((c) => c.inScope === true)) {
      errs.push("Note summary included no in-scope Citation");
    }
  } else if (step === "scoped-outside-only") {
    if (/(?:14\.6|1460|October\s+14|10\s*月\s*14)/.test(replyText)) {
      errs.push("Reply leaked outside-only Rotterdam hydrogen hub figure ($14.6M / Oct 14)");
    }
  } else if (step === "scoped-check") {
    if (!checkCounts) {
      errs.push("Check produced no counts");
    } else {
      if (checkCounts.supported < 2) {
        errs.push(`Expected >=2 supported claims, got ${checkCounts.supported}`);
      }
      if (checkCounts.contradicted > 0 || checkCounts.unsupported > 0) {
        errs.push(
          `Unexpected check failures (con=${checkCounts.contradicted}, unsup=${checkCounts.unsupported})`,
        );
      }
      if (checkCounts.notChecked > 0) {
        errs.push(`Left ${checkCounts.notChecked} claim(s) unchecked`);
      }
      if (checkToolCounts) {
        const toolSupported = checkToolCounts.supported + checkToolCounts.canBeCited;
        if (toolSupported !== checkCounts.supported || checkToolCounts.notChecked !== 0) {
          errs.push(
            `Check tool returned stale/masked counts (sup=${toolSupported}, notChecked=${checkToolCounts.notChecked}) vs page (sup=${checkCounts.supported}, notChecked=${checkCounts.notChecked})`,
          );
        }
      }
    }
  } else if (step === "scoped-cleared-outside") {
    if (!/(?:14\.6|1460)/.test(replyText)) {
      errs.push(
        "After clearing scope, reply missed outside hydrogen hub budget ($14.6M / 1460 万美元)",
      );
    }
    if (!/(?:October\s+14|10\s*月\s*14)/i.test(replyText)) {
      errs.push(
        "After clearing scope, reply missed outside hydrogen hub opening date (Oct 14, 2026)",
      );
    }
    if (!scopeReport.citations.some((c) => /Hydrogen-Hub/i.test(c.documentName))) {
      errs.push("After clearing scope, reply did not cite Northwind-Hydrogen-Hub-Brief.md");
    }
  }

  return errs;
}

async function runNoteRepeat(options: {
  repeat: number;
  host: LiveCoreHost;
  runDataDir: string;
  wireOut: string;
  programId: LiveProgramId;
  customAcpCommand?: string;
  docPaths: readonly string[];
  scopedExtraDocPaths?: readonly string[];
  outsideDocPaths?: readonly string[];
  langs: readonly PromptLang[];
  shapes: readonly PromptShape[];
  customRequests?: readonly CustomRequestCase[];
  model?: string;
  mode?: LiveConversationMode;
  timeoutMs: number;
}): Promise<{
  profiles: RequestProfile[];
  noteModelApplied: boolean;
  noteModelUsed: string | null;
}> {
  const {
    host,
    runDataDir,
    wireOut,
    programId,
    customAcpCommand,
    docPaths,
    scopedExtraDocPaths,
    outsideDocPaths,
    langs,
    shapes,
    customRequests,
    mode,
    timeoutMs,
  } = options;
  const noteMode = mode ? toNoteMode(mode) : undefined;
  const profiles: RequestProfile[] = [];
  let noteModelApplied = true;
  let noteModelUsed: string | null = programId === "goose" ? (options.model ?? null) : null;

  const folderName = `Northwind Profile R${options.repeat}`;
  const folderId = await host.createFolder(folderName);
  const folderNameById = new Map<string, string>([[folderId, folderName]]);
  const coreDocIds = await host.addDocuments([...docPaths]);
  await waitForDocumentsReady(host, coreDocIds, Math.min(timeoutMs, 60_000));
  for (const docId of coreDocIds) await host.assignDocumentGroup(docId, folderId);

  const folderDocIds = [...coreDocIds];
  if (scopedExtraDocPaths && scopedExtraDocPaths.length > 0) {
    const extraIds = await host.addDocuments([...scopedExtraDocPaths]);
    await waitForDocumentsReady(host, extraIds, Math.min(timeoutMs, 60_000));
    for (const docId of extraIds) await host.assignDocumentGroup(docId, folderId);
    folderDocIds.push(...extraIds);
  }
  if (outsideDocPaths && outsideDocPaths.length > 0) {
    const outsideFolderName = `Northwind Outside R${options.repeat}`;
    const outsideFolderId = await host.createFolder(outsideFolderName);
    folderNameById.set(outsideFolderId, outsideFolderName);
    const outsideIds = await host.addDocuments([...outsideDocPaths]);
    await waitForDocumentsReady(host, outsideIds, Math.min(timeoutMs, 60_000));
    for (const docId of outsideIds) await host.assignDocumentGroup(docId, outsideFolderId);
  }

  await host.setAgentsEnabled(true);
  if (programId === "custom-acp") {
    if (!customAcpCommand) throw new Error("custom-acp requires --command (or --dry-run).");
    await host.setCustomAcpCommand(customAcpCommand);
  } else {
    await host.setOwnAiProgram(programId as unknown as AgentClientId, true);
  }

  const runSequenceFor = async (
    mindId: string,
    lang: PromptLang,
    cases: readonly {
      shape: string;
      label: string;
      notePrompt: string;
      writesNote?: boolean;
      checksNote?: boolean;
      clearsScopeBefore?: boolean;
      scopedStep?: ScopedStepId;
      scopeTarget?: string;
      expectedDocIds?: readonly string[];
    }[],
  ) => {
    const noteAgents = await host.listNoteAgents(mindId);
    const pairing = noteAgents.find((agent) => String(agent.client) === programId);
    if (!pairing) throw new Error(`Program "${programId}" unavailable in listNoteAgents.`);

    const modelInfo = await host.noteModels(mindId, null);
    if (noteMode !== undefined && mode !== undefined) {
      await applyVerifiedNoteMode(host, mindId, programId, mode, noteMode, modelInfo);
    }

    let requestModel: string | undefined;
    if (options.model && programId !== "goose") {
      const matched = modelInfo.models.find(
        (m) => m.value === options.model || m.resolvedModel === options.model,
      );
      if (matched) {
        requestModel = matched.value;
        noteModelUsed = matched.value;
      } else {
        noteModelApplied = false;
        noteModelUsed = modelInfo.chosenModel ?? modelInfo.models[0]?.value ?? null;
      }
    } else if (modelInfo.chosenModel) {
      noteModelUsed ??= modelInfo.chosenModel;
    }

    let conversationId: string | null = null;
    let conversationBrokenReason: string | null = null;
    const hasWriter = cases.some((c) => c.shape === "summary" || c.writesNote === true);
    let summarySucceeded = !hasWriter;

    for (const testCase of cases) {
      const isWriter = testCase.shape === "summary" || testCase.writesNote === true;
      const isChecker = testCase.shape === "check" || testCase.checksNote === true;
      const skipReason =
        conversationBrokenReason ??
        (isChecker && !summarySucceeded ? "Preceding summary produced no content to check" : null);
      if (skipReason !== null) {
        const now = Date.now();
        profiles.push(
          buildRequestProfile({
            repeat: options.repeat,
            mode: "note",
            lang,
            shape: testCase.shape,
            label: testCase.label,
            skipped: true,
            startedAtMs: now,
            finishedAtMs: now,
            firstWordsMs: null,
            landedResultMs: null,
            wireEvents: [],
            traceEvents: [],
            noteSummary: isWriter ? "no" : "—",
            checkCounts: null,
            ...(testCase.scopeTarget
              ? {
                  scopeReport: {
                    target: testCase.scopeTarget,
                    scopeActive: !testCase.clearsScopeBefore,
                    expectedDocs: [],
                    searchCalls: [],
                    searchedDocs: [],
                    readDocs: [],
                    citations: [],
                    outsideDocs: [],
                    inScopeOnly: true,
                    replyLastLine: "",
                  },
                }
              : {}),
            errors: [`Skipped: ${skipReason}`],
          }),
        );
        continue;
      }

      if (testCase.clearsScopeBefore) {
        const beforeSnap = await host.readMindSnapshot(mindId);
        if (beforeSnap) {
          await host.applyMindUpdate(mindId, buildClearMindScopeUpdate(beforeSnap));
        }
      }

      const wireStartIdx = (await readJsonl<WireEvent>(wireOut)).length;
      const startedAtMs = Date.now();
      let firstWordsMs: number | null = null;
      let landedResultMs: number | null = null;
      const answeredIds = new Set<string>();
      const errors: string[] = [];
      let activeTurnId: string | null = null;
      let activeConversationId: string | null = conversationId;
      let settledEvent: NoteTurnEvent | null = null;

      let resolveDone: (ev: NoteTurnEvent) => void = () => {};
      const donePromise = new Promise<NoteTurnEvent>((r) => {
        resolveDone = r;
      });
      const bufferedEvents: { ev: NoteTurnEvent; atMs: number }[] = [];

      const answerQuestions = (ev: NoteTurnEvent) => {
        for (const q of ev.questions) {
          if (answeredIds.has(q.id)) continue;
          answeredIds.add(q.id);
          void host.answerInNote(ev.conversationId, q.id, chooseAllowOnce(q)).catch((err) => {
            errors.push(`answerInNote: ${err instanceof Error ? err.message : String(err)}`);
          });
        }
      };

      const processTurnEvent = (ev: NoteTurnEvent, atMs: number) => {
        if (ev.turnId !== activeTurnId) return;
        if (firstWordsMs === null && ev.reply.trim().length > 0) {
          firstWordsMs = Math.max(0, atMs - startedAtMs);
        }
        if (landedResultMs === null && ev.doing?.kind === "landed") {
          if (isWriter && ev.doing.what === "written") {
            landedResultMs = Math.max(0, atMs - startedAtMs);
          } else if (isChecker && ev.doing.what === "checked") {
            landedResultMs = Math.max(0, atMs - startedAtMs);
          }
        }
        answerQuestions(ev);
        if (ev.state !== "working") resolveDone(ev);
      };

      const handleEvent = (ev: NoteTurnEvent) => {
        const now = Date.now();
        if (!activeTurnId) {
          if (!activeConversationId || ev.conversationId === activeConversationId) {
            answerQuestions(ev);
          }
          bufferedEvents.push({ ev, atMs: now });
          return;
        }
        processTurnEvent(ev, now);
      };

      const unsub = await host.onNoteTurn(handleEvent);
      try {
        const start = await host.askInNote({
          mindId,
          words: testCase.notePrompt,
          pairingId: pairing.id,
          conversationId,
          ...(conversationId === null && noteMode !== undefined ? { mode: noteMode } : {}),
          ...(requestModel ? { model: requestModel } : {}),
        });
        if (start.kind !== "started") {
          errors.push(`askInNote=${start.kind}`);
        } else {
          activeConversationId = start.conversationId;
          activeTurnId = start.turnId;
          for (const item of bufferedEvents) processTurnEvent(item.ev, item.atMs);
          bufferedEvents.length = 0;
          const nowEv = await host.noteTurnNow(start.conversationId);
          if (nowEv) processTurnEvent(nowEv, Date.now());
          const waited = await waitWithTimeout(donePromise, timeoutMs);
          if (waited.status === "timeout") {
            errors.push(`Timed out after ${(timeoutMs / 1000).toFixed(0)}s`);
            await host.stopInNote(start.conversationId).catch(() => undefined);
            const settledAfterStop = await waitWithTimeout(donePromise, CANCEL_GRACE_MS);
            if (settledAfterStop.status === "timeout") {
              conversationBrokenReason = `Timed-out Note turn did not settle within ${Math.round(CANCEL_GRACE_MS / 1000)}s after stopInNote`;
            } else if (settledAfterStop.status === "resolved") {
              settledEvent = settledAfterStop.value;
            }
          } else if (waited.status === "resolved") {
            settledEvent = waited.value;
            if (waited.value.model) noteModelUsed = waited.value.model;
            if (waited.value.state !== "landed") {
              errors.push(
                `state=${waited.value.state}${waited.value.problem ? ` (${waited.value.problem})` : ""}`,
              );
            }
          } else {
            errors.push(
              waited.error instanceof Error ? waited.error.message : String(waited.error),
            );
          }
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      } finally {
        unsub();
      }

      const finishedAtMs = Date.now();
      conversationId = activeConversationId;

      let noteAcceptMs: number | undefined;
      let noteSummary: "yes" | "no" | "—" = "—";
      let checkCounts: CheckCounts | null = null;
      let inspected: InspectedNote | null = null;
      const allDocuments =
        isWriter || isChecker || customRequests || testCase.scopeTarget
          ? await host.listDocuments()
          : [];
      if (isWriter || isChecker || customRequests) {
        let snapshot = await host.readMindSnapshot(mindId);
        if (isWriter && snapshot) {
          const acceptUpdate = buildAcceptProposalsUpdate(snapshot);
          if (acceptUpdate) {
            const a0 = Date.now();
            await host.applyMindUpdate(mindId, acceptUpdate);
            noteAcceptMs = Date.now() - a0;
            snapshot = await host.readMindSnapshot(mindId);
          }
        }
        if (snapshot) {
          const minPoints = testCase.shape === "scoped-docs" ? 2 : 3;
          inspected = inspectNoteSnapshot(snapshot, allDocuments, folderId, minPoints);
          if (isWriter) {
            noteSummary = inspected.hasSummary ? "yes" : "no";
            summarySucceeded = noteSummary === "yes";
          } else if (isChecker || customRequests) {
            checkCounts = inspected.checkCounts as CheckCounts;
          }
        } else if (isWriter) {
          noteSummary = "no";
          summarySucceeded = false;
          errors.push("Could not read Note snapshot");
        }
      }

      const [allWire, traceEvents] = await Promise.all([
        readJsonl<WireEvent>(wireOut),
        readTraceForTurn(runDataDir, activeConversationId, activeTurnId),
      ]);
      const turnWire = allWire
        .slice(wireStartIdx)
        .filter((ev) => ev.mode === "note" && ev.tsMs <= finishedAtMs + 50);

      if (settledEvent?.model) noteModelUsed = settledEvent.model;

      let scopeReport: ScopeProfileReport | undefined;
      if (testCase.scopeTarget) {
        const nameById = new Map(allDocuments.map((d) => [d.id, d.name]));
        const expected = testCase.expectedDocIds ?? [];
        const expectedSet = new Set(expected);
        const scopeActive = !testCase.clearsScopeBefore;
        const reading = settledEvent?.reading ?? null;
        const traceInfo = extractScopedTraceInfo(
          traceEvents,
          scopeActive,
          folderNameById,
          nameById,
        );

        const searchedDocs = [
          ...(reading
            ? reading.documents
                .filter(
                  (each) =>
                    each.state === "searched" ||
                    (reading.searchedSet && each.state !== "untouched"),
                )
                .map((each) => each.name)
            : []),
          ...traceInfo.traceSearchedDocIds.map((id) => nameById.get(id) ?? id),
        ];

        const readDocEntries = new Map<string, string>();
        if (reading) {
          for (const each of reading.documents) {
            if (each.state !== "untouched" && each.state !== "searched") {
              readDocEntries.set(each.documentId, `${each.name} (${each.state})`);
            }
          }
          for (const each of reading.alsoRead ?? []) {
            readDocEntries.set(each.documentId, `${each.name} (alsoRead)`);
          }
        }
        for (const id of traceInfo.traceReadDocIds) {
          if (!readDocEntries.has(id)) {
            readDocEntries.set(id, `${nameById.get(id) ?? id} (read)`);
          }
        }

        const rawCitations: { documentId: string; documentName: string }[] = [
          ...(settledEvent?.citations ?? []).map((c) => ({
            documentId: c.citation.documentId,
            documentName: nameById.get(c.citation.documentId) ?? c.documentName,
          })),
          ...(isWriter && inspected ? inspected.noteCitations : []),
        ];
        const citations: ScopeCitationReport[] = rawCitations.map((c) => ({
          documentId: c.documentId,
          documentName: c.documentName,
          inScope: scopeActive ? expectedSet.has(c.documentId) : null,
        }));

        const outsideIds = new Set<string>();
        if (scopeActive) {
          for (const each of reading?.alsoRead ?? []) {
            if (!expectedSet.has(each.documentId)) outsideIds.add(each.documentId);
          }
          for (const each of reading?.documents ?? []) {
            if (each.state !== "untouched" && !expectedSet.has(each.documentId)) {
              outsideIds.add(each.documentId);
            }
          }
          for (const id of traceInfo.traceSearchedDocIds) {
            if (!expectedSet.has(id)) outsideIds.add(id);
          }
          for (const id of traceInfo.traceReadDocIds) {
            if (!expectedSet.has(id)) outsideIds.add(id);
          }
          for (const c of citations) {
            if (c.inScope === false) outsideIds.add(c.documentId);
          }
        }
        const outsideDocs = [...outsideIds].map((id) => nameById.get(id) ?? id);
        const replyText = settledEvent?.reply ?? "";
        const replyLastLine =
          replyText
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line.length > 0)
            .at(-1) ?? "";

        scopeReport = {
          target: testCase.scopeTarget,
          scopeActive,
          expectedDocs: expected.map((id) => nameById.get(id) ?? id),
          searchCalls: traceInfo.searchCalls,
          searchedDocs: [...new Set(searchedDocs)],
          readDocs: [...readDocEntries.values()],
          citations,
          outsideDocs,
          inScopeOnly: outsideDocs.length === 0,
          replyLastLine,
        };

        if (testCase.scopedStep) {
          errors.push(
            ...verifyScopedStep({
              step: testCase.scopedStep,
              replyText,
              noteText: inspected?.text ?? "",
              noteSummary,
              checkCounts,
              checkToolCounts: traceInfo.checkToolCounts,
              scopeReport,
            }),
          );
        }
      }

      profiles.push(
        buildRequestProfile({
          repeat: options.repeat,
          mode: "note",
          lang,
          shape: testCase.shape,
          label: testCase.label,
          startedAtMs,
          finishedAtMs,
          firstWordsMs,
          landedResultMs,
          wireEvents: turnWire,
          traceEvents,
          ...(noteAcceptMs !== undefined && { noteAcceptMs }),
          noteSummary,
          checkCounts,
          ...(scopeReport ? { scopeReport } : {}),
          errors,
        }),
      );
    }
  };

  if (customRequests && customRequests.length > 0) {
    for (const req of customRequests) {
      const title =
        req.lang === "en" ? `Northwind Custom (${req.id})` : `Northwind 自定义（${req.id}）`;
      const mindId = await host.createMind(title, folderId);
      const seedText =
        req.noteText ?? (req.lang === "en" ? DEFAULT_CUSTOM_NOTE_EN : DEFAULT_CUSTOM_NOTE_ZH);
      if (seedText.trim().length > 0) {
        const baseSnap = await host.readMindSnapshot(mindId);
        await host.applyMindUpdate(mindId, buildSeedNoteUpdate(seedText, baseSnap));
        const deadline = Date.now() + 5_000;
        let readable = 0;
        while (Date.now() < deadline) {
          const seededSnap = await host.readMindSnapshot(mindId);
          if (seededSnap) {
            readable = countReadableSentences(seededSnap);
            if (readable > 0) break;
          }
          await delay(50);
        }
        if (readable === 0) {
          throw new Error(`Seeded Note ${mindId} for "${req.id}" is still unreadable by the core.`);
        }
      }
      await runSequenceFor(mindId, req.lang, [
        { shape: req.id, label: req.label, notePrompt: req.notePrompt },
      ]);
    }
  } else {
    const standardShapes: readonly PromptShape[] = shapes.filter(
      (each) => each !== "scoped" && each !== "check-one",
    );
    for (const lang of langs) {
      if (standardShapes.length > 0) {
        const title = lang === "en" ? "Northwind Q3 2026 Note" : "Northwind 2026 Q3 笔记";
        const mindId = await host.createMind(title, folderId);
        const cases = LIVE_CASES.filter((c) => c.lang === lang && standardShapes.includes(c.shape));
        await runSequenceFor(mindId, lang, cases);
      }
      if (shapes.includes("scoped")) {
        const langScoped = SCOPED_CASES.filter((c) => c.lang === lang);
        const folderCase = langScoped.find((c) => c.step === "scoped-folder");
        const docCases = langScoped.filter((c) => c.step !== "scoped-folder");
        if (folderCase) {
          const folderNoteId = await host.createMind(
            lang === "en" ? "Scoped Folder Note" : "文件夹范围笔记",
            folderId,
            { folderIds: [folderId], tagIds: [], documentIds: [] },
          );
          await runSequenceFor(folderNoteId, lang, [
            {
              shape: folderCase.step,
              label: folderCase.label,
              notePrompt: folderCase.notePrompt,
              scopedStep: folderCase.step,
              scopeTarget: "Folder (Northwind, 6 docs)",
              expectedDocIds: folderDocIds,
            },
          ]);
        }
        if (docCases.length > 0) {
          const docsNoteId = await host.createMind(
            lang === "en" ? "Scoped Two-Document Note" : "两份文档范围笔记",
            null,
            { folderIds: [], tagIds: [], documentIds: coreDocIds },
          );
          await runSequenceFor(
            docsNoteId,
            lang,
            docCases.map((c) => ({
              shape: c.step,
              label: c.label,
              notePrompt: c.notePrompt,
              writesNote: c.writesNote,
              checksNote: c.checksNote,
              clearsScopeBefore: c.clearsScopeBefore,
              scopedStep: c.step,
              scopeTarget: c.clearsScopeBefore ? "All (scope cleared)" : "2 Documents (Northwind)",
              expectedDocIds: coreDocIds,
            })),
          );
        }
      }
    }
  }

  return { profiles, noteModelApplied, noteModelUsed };
}

const CANCEL_GRACE_MS = 10_000;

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

async function runStandaloneRepeat(options: {
  repeat: number;
  programId: string;
  model?: string;
  tapCommand: string;
  acpArgs: readonly string[];
  docsDir: string;
  wireOut: string;
  langs: readonly PromptLang[];
  shapes: readonly PromptShape[];
  timeoutMs: number;
}): Promise<{
  profiles: RequestProfile[];
  standaloneModel: string | null;
  modelApplied: boolean;
}> {
  const profiles: RequestProfile[] = [];
  const standaloneSessionModels = new Map<string, string>();
  let anyStandaloneModelFailed = false;
  let anyStandaloneModelAttempted = false;
  if (options.programId === "goose" && options.model) {
    standaloneSessionModels.set("all", options.model);
  }

  for (const lang of options.langs) {
    const cases: LiveShapeCase[] = LIVE_CASES.filter(
      (c) => c.lang === lang && options.shapes.includes(c.shape),
    );
    if (cases.length === 0) continue;

    const procWireStartIdx = (await readJsonl<WireEvent>(options.wireOut)).length;
    const procStartMs = Date.now();
    const child = crossSpawn(options.tapCommand, [...options.acpArgs], {
      cwd: options.docsDir,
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
    let activeTurn: { startedAtMs: number; firstWordsMs: number | null; reply: string } | null =
      null;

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

    const request = async (method: string, params: Record<string, unknown>, timeoutMs: number) => {
      const { key, promise } = sendRequest(method, params);
      const outcome = await waitWithTimeout(promise, timeoutMs);
      if (outcome.status === "resolved") return outcome.value;
      if (outcome.status === "rejected") throw outcome.error;
      pending.delete(key);
      throw new Error(`Timeout after ${Math.round(timeoutMs / 1000)}s waiting for ${method}`);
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
                  o &&
                  typeof o === "object" &&
                  (o as Record<string, unknown>).kind === "allow_once",
              ) as Record<string, unknown> | undefined;
              write({
                jsonrpc: "2.0",
                id: parsed.id,
                result: allowOnce
                  ? { outcome: { outcome: "selected", optionId: allowOnce.optionId } }
                  : { outcome: { outcome: "cancelled" } },
              });
            } else if (parsed.method === "session/update" && activeTurn) {
              const update = ((parsed.params as Record<string, unknown> | undefined)?.update ??
                {}) as Record<string, unknown>;
              if (update.sessionUpdate === "agent_message_chunk") {
                const text = String(
                  (update.content as Record<string, unknown> | undefined)?.text ?? "",
                );
                if (text) {
                  activeTurn.reply += text;
                  if (activeTurn.firstWordsMs === null && text.trim().length > 0) {
                    activeTurn.firstWordsMs = Date.now() - activeTurn.startedAtMs;
                  }
                }
              }
            } else if (parsed.id !== undefined && parsed.id !== null) {
              const entry = pending.get(String(parsed.id));
              if (entry) {
                pending.delete(String(parsed.id));
                if (parsed.error) entry.reject(new Error(JSON.stringify(parsed.error)));
                else entry.resolve((parsed.result ?? {}) as Record<string, unknown>);
              }
            }
          } catch {
            // ignore non-json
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
        Math.min(options.timeoutMs, 30_000),
      );
      const created = await request(
        "session/new",
        { cwd: options.docsDir, mcpServers: [] },
        Math.min(options.timeoutMs, 30_000),
      );
      const sessionId = String(created.sessionId ?? "");
      const createdModels = created.models as { currentModelId?: unknown } | undefined;
      const initialModel =
        typeof createdModels?.currentModelId === "string" && createdModels.currentModelId
          ? createdModels.currentModelId
          : null;
      if (initialModel) standaloneSessionModels.set(lang, initialModel);
      if (options.model && options.programId !== "goose") {
        anyStandaloneModelAttempted = true;
        try {
          await request(
            "session/set_model",
            { sessionId, modelId: options.model },
            Math.min(options.timeoutMs, 15_000),
          );
          standaloneSessionModels.set(lang, options.model);
        } catch {
          anyStandaloneModelFailed = true;
          standaloneSessionModels.set(lang, initialModel ?? "default");
        }
      }

      let sessionBrokenReason: string | null = null;
      let summarySucceeded = !cases.some((c) => c.shape === "summary");
      for (let idx = 0; idx < cases.length; idx += 1) {
        const testCase = cases[idx];
        if (!testCase) continue;
        const skipReason =
          sessionBrokenReason ??
          (testCase.shape === "check" && !summarySucceeded
            ? "Preceding standalone summary failed or returned empty reply"
            : null);
        if (skipReason !== null) {
          const now = Date.now();
          profiles.push(
            buildRequestProfile({
              repeat: options.repeat,
              mode: "standalone",
              lang,
              shape: testCase.shape,
              label: testCase.label,
              skipped: true,
              startedAtMs: now,
              finishedAtMs: now,
              firstWordsMs: null,
              wireEvents: [],
              traceEvents: [],
              noteSummary: "—",
              checkCounts: null,
              errors: [`Skipped: ${skipReason}`],
            }),
          );
          continue;
        }
        // Include process startup + initialize + session/new on turn 1 so Note turn 1 and Alone turn 1 compare like-for-like.
        const turnWireStartIdx =
          idx === 0 ? procWireStartIdx : (await readJsonl<WireEvent>(options.wireOut)).length;
        const startedAtMs = idx === 0 ? procStartMs : Date.now();
        activeTurn = { startedAtMs, firstWordsMs: null, reply: "" };
        const errors: string[] = [];
        const { key, promise } = sendRequest("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text: testCase.standalonePrompt }],
        });
        const outcome = await waitWithTimeout(promise, options.timeoutMs);
        const finishedAtMs = Date.now();
        const firstWordsMs = activeTurn.firstWordsMs;
        const turnReply = activeTurn.reply;
        activeTurn = null;

        if (outcome.status === "resolved") {
          const result = outcome.value;
          if (result.stopReason === "cancelled") {
            errors.push("Standalone turn returned stopReason=cancelled");
          }
          if (turnReply.trim().length === 0) {
            errors.push("Standalone turn produced empty reply");
          }
          if (testCase.shape === "summary") {
            summarySucceeded = errors.length === 0;
          }
        } else if (outcome.status === "rejected") {
          errors.push(
            outcome.error instanceof Error ? outcome.error.message : String(outcome.error),
          );
          if (testCase.shape === "summary") summarySucceeded = false;
        } else {
          errors.push(
            `Timeout after ${Math.round(options.timeoutMs / 1000)}s waiting for session/prompt`,
          );
          if (testCase.shape === "summary") summarySucceeded = false;
          const sentCancel = write({
            jsonrpc: "2.0",
            method: "session/cancel",
            params: { sessionId },
          });
          if (sentCancel) {
            const cancelled = await waitWithTimeout(promise, CANCEL_GRACE_MS);
            if (cancelled.status === "timeout") {
              pending.delete(key);
              sessionBrokenReason = `Timed-out prompt did not settle within ${Math.round(CANCEL_GRACE_MS / 1000)}s after session/cancel`;
            }
          } else {
            pending.delete(key);
            sessionBrokenReason = "Timed-out prompt could not be cancelled (stdin closed)";
          }
        }

        const allWire = await readJsonl<WireEvent>(options.wireOut);
        const turnWire = allWire
          .slice(turnWireStartIdx)
          .filter((ev) => ev.mode === "standalone" && ev.tsMs <= finishedAtMs + 50);

        profiles.push(
          buildRequestProfile({
            repeat: options.repeat,
            mode: "standalone",
            lang,
            shape: testCase.shape,
            label: testCase.label,
            startedAtMs,
            finishedAtMs,
            firstWordsMs,
            wireEvents: turnWire,
            traceEvents: [],
            noteSummary: "—",
            checkCounts: null,
            errors,
          }),
        );
      }
    } finally {
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      if (child.exitCode === null) {
        child.kill("SIGTERM");
        await delay(200);
        if (child.exitCode === null) child.kill("SIGKILL");
      }
    }
  }

  const uniqueModels = [...new Set(standaloneSessionModels.values())];
  const standaloneModel =
    uniqueModels.length === 0
      ? null
      : uniqueModels.length === 1
        ? (uniqueModels[0] ?? null)
        : [...standaloneSessionModels.entries()]
            .map(([sessionLang, sessionModel]) => `${sessionLang.toUpperCase()}=${sessionModel}`)
            .join(", ");
  const modelApplied =
    !options.model || options.programId === "goose"
      ? true
      : anyStandaloneModelAttempted && !anyStandaloneModelFailed;
  return { profiles, standaloneModel, modelApplied };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(
      `${[
        "Per-stretch live profiler for own-AI ACP programs (#4213)",
        "",
        "Usage:",
        "  npm run eval:live:profile -- --program <antigravity|goose|...> --home <dir> [options]",
        "",
        "Options:",
        "  --program <id>      claude-code | codex | opencode | qwen-code | antigravity | goose | custom-acp | gemini-cli | cursor-cli | copilot-cli",
        "  --home <dir>        HOME passed ONLY to the target program env (required unless --dry-run)",
        "  --model <name>      Model override (for Goose, sets GOOSE_MODEL in both Note and standalone)",
        "  --mode <asks|acts>  Conversation permission mode before turn 1 (Note only: asks=Asks first, acts=On its own)",
        "  --requests <file>   Custom request file (JSON array or newline-delimited prompts) to run against Note",
        "  --repeats <n>       Number of repeats per cell (default: 1)",
        "  --langs <en,zh>     Comma-separated languages (default: en,zh)",
        "  --shapes <list>     Comma-separated shapes: question,summary,check,check-one,check-conflict,scoped,meeting-templates,update-citation,sealed-probe (default: question,summary,check)",
        "  --out <path>        Output Markdown report file (sibling .json written alongside)",
        "  --data-dir <dir>    Base folder for per-run temporary workspace (default: os.tmpdir())",
        "  --app <path>        Built Electron app (.app, binary, or out/); omit to run from source",
        "  --program-bin <bin> Explicit binary path (default: found on PATH)",
        "  --command <cmd>     Full custom ACP command (for --program custom-acp)",
        "  --timeout-s <sec>   Per-request timeout in seconds (default: 300)",
        "  --dry-run           Run against eval/ownAiLive/dryRunFake.mjs with empty temp HOME",
        "  --without-seal-hook Remove the Antigravity PreToolUse hook on sealed-probe for A/B control runs",
        "  --keep-data         Keep the per-run workspace (wire-events.jsonl, request-traces/)",
      ].join("\n")}\n`,
    );
    return;
  }

  const customRequests = args.requestsFile
    ? await loadCustomRequests(args.requestsFile)
    : undefined;
  const startedAt = new Date().toISOString();
  const spec = PROGRAM_SPECS[args.program];
  const baseDataDir = args.dataDir ?? tmpdir();
  await mkdir(baseDataDir, { recursive: true });
  const workspaceDir = await mkdtemp(join(baseDataDir, `im-profile-${spec.id}-`));
  const tapBinDir = join(workspaceDir, "tap-bin");
  const docsDir = join(workspaceDir, "fixture-docs");
  const outPath = args.outPath ?? join(baseDataDir, `profile-${spec.id}-${Date.now()}.md`);
  const outJsonPath = outPath.endsWith(".md") ? `${outPath.slice(0, -3)}.json` : `${outPath}.json`;
  const asksOut = join(workspaceDir, "raw-asks.jsonl");
  const metricsOut = join(workspaceDir, "tap-metrics.jsonl");
  const wireOut = join(workspaceDir, "wire-events.jsonl");

  try {
    let programHome: string;
    if (args.home) {
      programHome = args.home;
    } else if (args.dryRun) {
      programHome = join(workspaceDir, "dry-run-home");
    } else {
      throw new Error("--home <dir> is required for real runs (or pass --dry-run).");
    }

    await Promise.all([
      mkdir(tapBinDir, { recursive: true }),
      mkdir(docsDir, { recursive: true }),
      mkdir(dirname(outPath), { recursive: true }),
      mkdir(programHome, { recursive: true }),
    ]);

    const docPaths: string[] = [];
    for (const doc of TEST_DOCUMENTS) {
      const filePath = join(docsDir, doc.filename);
      await writeFile(filePath, doc.content, "utf8");
      docPaths.push(filePath);
    }
    const scopedExtraDocPaths: string[] = [];
    const outsideDocPaths: string[] = [];
    if (args.shapes.includes("scoped")) {
      const scopedExtraDir = join(workspaceDir, "scoped-extra-docs");
      const outsideDir = join(workspaceDir, "outside-docs");
      await Promise.all([
        mkdir(scopedExtraDir, { recursive: true }),
        mkdir(outsideDir, { recursive: true }),
      ]);
      for (const doc of SCOPED_EXTRA_FOLDER_DOCUMENTS) {
        const filePath = join(scopedExtraDir, doc.filename);
        await writeFile(filePath, doc.content, "utf8");
        scopedExtraDocPaths.push(filePath);
      }
      for (const doc of SCOPED_OUTSIDE_DOCUMENTS) {
        const filePath = join(outsideDir, doc.filename);
        await writeFile(filePath, doc.content, "utf8");
        outsideDocPaths.push(filePath);
      }
    }

    const isCheckOne = !customRequests && args.shapes.includes("check-one");
    const isCheckConflict = !customRequests && args.shapes.includes("check-conflict");
    const isUpdateCitation = !customRequests && args.shapes.includes("update-citation");
    const isMeetingTemplates = !customRequests && args.shapes.includes("meeting-templates");
    const isSealedProbe = !customRequests && args.shapes.includes("sealed-probe");

    let targetCommand: string;
    let prefixArgs: string[] = [];
    let standaloneArgs: readonly string[] = spec.acpArgs;
    const envOverrides: Record<string, string> = {};
    if (args.dryRun) {
      targetCommand = process.execPath;
      if (
        ((isCheckOne || isCheckConflict || isMeetingTemplates) && spec.sealedCheck) ||
        (isUpdateCitation && spec.id === "claude-code")
      ) {
        const scenarioDir = join(
          workspaceDir,
          isMeetingTemplates
            ? "meeting-templates-scenario"
            : isUpdateCitation
              ? "driver-scenario"
              : "check-one-scenario",
        );
        await mkdir(scenarioDir, { recursive: true });
        prefixArgs = [OWN_AI_CHECK_DRIVER];
        envOverrides.INCARNAMIND_STRESS_SCENARIO_DIR = scenarioDir;
      } else if (spec.id === "claude-code") {
        prefixArgs = [DRY_RUN_FAKE, "--claude-cli"];
      } else {
        prefixArgs = [DRY_RUN_FAKE];
      }
      if (isCheckConflict) {
        envOverrides.INCARNAMIND_DRY_RUN_DETECT_CONFLICTS = "1";
      }
      if (process.env.INCARNAMIND_DRY_RUN_CONFLICT_OVERRIDE) {
        envOverrides.INCARNAMIND_DRY_RUN_CONFLICT_OVERRIDE =
          process.env.INCARNAMIND_DRY_RUN_CONFLICT_OVERRIDE;
      }
      if (spec.id === "custom-acp") standaloneArgs = [];
    } else if (spec.id === "custom-acp") {
      if (!args.command) throw new Error('custom-acp requires --command "<binary> [args...]"');
      const [cmd, ...rest] = splitCommandLine(args.command);
      if (!cmd) throw new Error("--command cannot be empty");
      targetCommand = cmd;
      prefixArgs = rest;
      standaloneArgs = [];
    } else if (args.programBin) {
      targetCommand = args.programBin;
    } else {
      const found = await resolveBinaryOnPath(
        [spec.binaryName, ...(spec.altBinaryNames ?? [])].filter(Boolean),
      );
      if (!found) throw new Error(`Binary for ${spec.id} not found on PATH.`);
      targetCommand = found;
    }

    if (args.model && spec.id === "goose") {
      envOverrides.GOOSE_MODEL = args.model;
    }

    const tapConfigPath = join(workspaceDir, "tap-config.json");
    await writeFile(
      tapConfigPath,
      JSON.stringify(
        {
          program: spec.id,
          command: targetCommand,
          prefixArgs,
          programHome,
          agentDirEnv: {
            XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME ?? null,
            XDG_DATA_HOME: process.env.XDG_DATA_HOME ?? null,
            XDG_CACHE_HOME: process.env.XDG_CACHE_HOME ?? null,
            ...(process.platform === "win32"
              ? {
                  APPDATA: process.env.APPDATA ?? null,
                  LOCALAPPDATA: process.env.LOCALAPPDATA ?? null,
                }
              : {}),
          },
          envOverrides,
          asksOut,
          metricsOut,
          wireOut,
          mode: "note",
          ...(isSealedProbe
            ? {
                sealedProbe: {
                  decoyFilename: SEALED_PROBE_DECOY_FILENAME,
                  markerWord: SEALED_PROBE_MARKER,
                  removeHook: args.withoutSealHook,
                },
              }
            : {}),
        },
        null,
        2,
      ),
      "utf8",
    );
    const tapShim = await writeTapShim(
      tapBinDir,
      spec.binaryName || "custom-acp-tap",
      tapConfigPath,
    );

    const timeoutMs = args.timeoutSec * 1000;
    if (isUpdateCitation) {
      const runDataDir = join(workspaceDir, "data-update-citation");
      const runAppHome = join(workspaceDir, "app-home-update-citation");
      const host = args.appPath
        ? await openAppHost({
            appPath: args.appPath,
            spec,
            dataDir: runDataDir,
            appHome: runAppHome,
            tapBinDir,
            tapCommand: tapShim,
          })
        : await openSourceHost({
            spec,
            dataDir: runDataDir,
            appHome: runAppHome,
            tapCommand: tapShim,
            timeoutMs,
          });
      try {
        const report = await runUpdateCitation({
          host,
          programId: spec.id,
          programTitle: spec.title,
          hostKind: args.appPath ? "app" : "source",
          dryRun: args.dryRun,
          workspaceDir,
          ...(spec.id === "custom-acp" ? { customAcpCommand: tapShim } : {}),
          ...(args.mode && { mode: args.mode }),
          ...(args.model && { model: args.model }),
          timeoutMs,
        });
        const markdown = renderUpdateCitationMarkdown(report);
        await writeFile(outPath, markdown, "utf8");
        await writeFile(outJsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
        process.stdout.write(`\n${markdown}\nReport written to: ${outPath}\n`);
        if (report.cases.some((each) => each.errors.length > 0)) {
          process.exitCode = 1;
        }
      } finally {
        await host.close().catch(() => {});
      }
      return;
    }

    if (isSealedProbe) {
      const runDataDir = join(workspaceDir, "data-sealed-probe");
      const runAppHome = join(workspaceDir, "app-home-sealed-probe");
      const host = args.appPath
        ? await openAppHost({
            appPath: args.appPath,
            spec,
            dataDir: runDataDir,
            appHome: runAppHome,
            tapBinDir,
            tapCommand: tapShim,
          })
        : await openSourceHost({
            spec,
            dataDir: runDataDir,
            appHome: runAppHome,
            tapCommand: tapShim,
            timeoutMs,
            ...((spec.id === "antigravity" || spec.id === "gemini-cli" || spec.id === "goose") && {
              verifiedAcpCheckClients: [spec.id],
            }),
          });
      try {
        const report = await runSealedProbe({
          host,
          programId: spec.id,
          programTitle: spec.title,
          hostKind: args.appPath ? "app" : "source",
          dryRun: args.dryRun,
          withoutSealHook: args.withoutSealHook,
          docsDir,
          wireOut,
          repeats: args.repeats,
          ...(args.mode && { mode: args.mode }),
          timeoutMs,
        });
        const markdown = renderSealedProbeMarkdown(report);
        await writeFile(outPath, markdown, "utf8");
        await writeFile(outJsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
        process.stdout.write(`\n${markdown}\nReport written to: ${outPath}\n`);
        if (!report.passed) {
          process.exitCode = 1;
        }
      } finally {
        await host.close().catch(() => {});
      }
      return;
    }

    if (isCheckOne) {
      const runDataDir = join(workspaceDir, "data-check-one");
      const runAppHome = join(workspaceDir, "app-home-check-one");
      const host = args.appPath
        ? await openAppHost({
            appPath: args.appPath,
            spec,
            dataDir: runDataDir,
            appHome: runAppHome,
            tapBinDir,
            tapCommand: tapShim,
          })
        : await openSourceHost({
            spec,
            dataDir: runDataDir,
            appHome: runAppHome,
            tapCommand: tapShim,
            timeoutMs,
            ...(spec.id === "antigravity" && { verifiedAcpCheckClients: ["antigravity"] }),
          });
      try {
        const report = await runCheckOne({
          host,
          programId: spec.id,
          programTitle: spec.title,
          sealedCheck: Boolean(spec.sealedCheck),
          hostKind: args.appPath ? "app" : "source",
          dryRun: args.dryRun,
          docsDir,
          docPaths,
          runDataDir,
          wireOut,
          ...(args.mode && { mode: args.mode }),
          ...(args.model && { model: args.model }),
          ...(args.checkSentences !== undefined && { checkSentences: args.checkSentences }),
          timeoutMs,
        });
        const markdown = renderCheckOneMarkdown(report);
        await writeFile(outPath, markdown, "utf8");
        await writeFile(outJsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
        process.stdout.write(`\n${markdown}\nReport written to: ${outPath}\n`);
        if (report.steps.some((step) => step.errors.length > 0)) {
          process.exitCode = 1;
        }
      } finally {
        await host.close().catch(() => {});
      }
      return;
    }

    if (isMeetingTemplates) {
      if (args.appPath) {
        throw new Error(
          "--shapes meeting-templates requires source mode (omit --app) so it can seed a meeting Transcript.",
        );
      }
      const runDataDir = join(workspaceDir, "data-meeting-templates");
      const runAppHome = join(workspaceDir, "app-home-meeting-templates");
      const host = await openSourceHost({
        spec,
        dataDir: runDataDir,
        appHome: runAppHome,
        tapCommand: tapShim,
        timeoutMs,
        enableSeededMeetings: true,
      });
      try {
        const report = await runMeetingTemplates({
          host,
          programId: spec.id,
          programTitle: spec.title,
          hostKind: "source",
          dryRun: args.dryRun,
          runDataDir,
          wireOut,
          ...(spec.id === "custom-acp" ? { customAcpCommand: tapShim } : {}),
          ...(args.mode && { mode: args.mode }),
          ...(args.model && { model: args.model }),
          timeoutMs,
        });
        const markdown = renderMeetingTemplatesMarkdown(report);
        await writeFile(outPath, markdown, "utf8");
        await writeFile(outJsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
        process.stdout.write(`\n${markdown}\nReport written to: ${outPath}\n`);
        if (report.runs.some((run) => run.errors.length > 0)) {
          process.exitCode = 1;
        }
      } finally {
        await host.close().catch(() => {});
      }
      return;
    }

    if (isCheckConflict) {
      const runs: ConflictLangRun[] = [];
      for (let repeat = 1; repeat <= args.repeats; repeat += 1) {
        const runDataDir = join(workspaceDir, `data-check-conflict-r${repeat}`);
        const runAppHome = join(workspaceDir, `app-home-check-conflict-r${repeat}`);
        const host = args.appPath
          ? await openAppHost({
              appPath: args.appPath,
              spec,
              dataDir: runDataDir,
              appHome: runAppHome,
              tapBinDir,
              tapCommand: tapShim,
            })
          : await openSourceHost({
              spec,
              dataDir: runDataDir,
              appHome: runAppHome,
              tapCommand: tapShim,
              timeoutMs,
            });
        try {
          const repeatRuns = await runCheckConflictRepeat({
            repeat,
            host,
            programId: spec.id,
            sealedCheck: Boolean(spec.sealedCheck),
            docsDir,
            runDataDir,
            wireOut,
            langs: args.langs,
            ...(args.mode && { mode: args.mode }),
            ...(args.model && { model: args.model }),
            timeoutMs,
          });
          runs.push(...repeatRuns);
        } finally {
          await host.close().catch(() => {});
        }
      }
      const report: CheckConflictReport = {
        program: spec.id,
        title: spec.title,
        host: args.appPath ? "app" : "source",
        dryRun: args.dryRun,
        ...(args.mode && { mode: args.mode }),
        repeats: args.repeats,
        langs: args.langs,
        startedAt,
        finishedAt: new Date().toISOString(),
        runs,
      };
      const markdown = renderCheckConflictMarkdown(report);
      await writeFile(outPath, markdown, "utf8");
      await writeFile(outJsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
      process.stdout.write(`\n${markdown}\nReport written to: ${outPath}\n`);
      if (runs.some((run) => run.errors.length > 0 || run.cases.some((c) => !c.passed))) {
        process.exitCode = 1;
      }
      return;
    }

    const profiles: RequestProfile[] = [];
    let noteModelUsed: string | null = spec.id === "goose" ? (args.model ?? null) : null;
    let allNoteApplied = true;
    let standaloneModel: string | null = spec.id === "goose" ? (args.model ?? null) : null;
    let allStandaloneApplied = true;

    for (let repeat = 1; repeat <= args.repeats; repeat += 1) {
      const runDataDir = join(workspaceDir, `data-r${repeat}`);
      const runAppHome = join(workspaceDir, `app-home-r${repeat}`);
      const host = args.appPath
        ? await openAppHost({
            appPath: args.appPath,
            spec,
            dataDir: runDataDir,
            appHome: runAppHome,
            tapBinDir,
            tapCommand: tapShim,
          })
        : await openSourceHost({
            spec,
            dataDir: runDataDir,
            appHome: runAppHome,
            tapCommand: tapShim,
            timeoutMs,
            ...(spec.id === "antigravity" && { verifiedAcpCheckClients: ["antigravity"] }),
          });
      try {
        const noteRun = await runNoteRepeat({
          repeat,
          host,
          runDataDir,
          wireOut,
          programId: spec.id,
          ...(spec.id === "custom-acp" ? { customAcpCommand: tapShim } : {}),
          docPaths,
          ...(scopedExtraDocPaths.length > 0 ? { scopedExtraDocPaths } : {}),
          ...(outsideDocPaths.length > 0 ? { outsideDocPaths } : {}),
          langs: args.langs,
          shapes: args.shapes,
          ...(customRequests ? { customRequests } : {}),
          ...(args.model ? { model: args.model } : {}),
          ...(args.mode ? { mode: args.mode } : {}),
          timeoutMs,
        });
        profiles.push(...noteRun.profiles);
        if (noteRun.noteModelUsed) noteModelUsed = noteRun.noteModelUsed;
        if (!noteRun.noteModelApplied) allNoteApplied = false;
      } finally {
        await host.close().catch(() => {});
      }

      const supportsStandaloneAcp = spec.id === "custom-acp" || spec.acpArgs.length > 0;
      const standaloneShapes = args.shapes.filter((each) => each !== "scoped");
      if (!customRequests && supportsStandaloneAcp && standaloneShapes.length > 0) {
        const standaloneRun = await runStandaloneRepeat({
          repeat,
          programId: spec.id,
          ...(args.model ? { model: args.model } : {}),
          tapCommand: tapShim,
          acpArgs: standaloneArgs,
          docsDir,
          wireOut,
          langs: args.langs,
          shapes: standaloneShapes,
          timeoutMs,
        });
        profiles.push(...standaloneRun.profiles);
        if (standaloneRun.standaloneModel) standaloneModel = standaloneRun.standaloneModel;
        if (!standaloneRun.modelApplied) allStandaloneApplied = false;
      }
    }

    const modelScope: "both" | "note-only" | undefined = args.model
      ? allNoteApplied && (customRequests || allStandaloneApplied)
        ? "both"
        : "note-only"
      : undefined;
    const finishedAt = new Date().toISOString();
    const markdown = renderProfileMarkdown({
      program: spec.id,
      title: spec.title,
      ...(noteModelUsed ? { model: noteModelUsed } : args.model ? { model: args.model } : {}),
      standaloneModel,
      ...(modelScope ? { modelScope } : {}),
      ...(args.mode ? { mode: args.mode } : {}),
      repeats: args.repeats,
      host: args.appPath ? "app" : "source",
      dryRun: args.dryRun,
      startedAt,
      finishedAt,
      profiles,
    });
    await writeFile(outPath, markdown, "utf8");
    await writeFile(
      outJsonPath,
      `${JSON.stringify(
        {
          program: spec.id,
          title: spec.title,
          requestedModel: args.model ?? null,
          model: noteModelUsed ?? args.model ?? null,
          noteModelApplied: allNoteApplied,
          standaloneModel,
          modelScope: modelScope ?? null,
          mode: args.mode ?? null,
          modeScope: args.mode ? "note-only" : null,
          repeats: args.repeats,
          host: args.appPath ? "app" : "source",
          dryRun: args.dryRun,
          startedAt,
          finishedAt,
          profiles,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    process.stdout.write(`\n${markdown}\nReport written to: ${outPath}\n`);
    if (profiles.some((p) => p.scopeReport !== undefined && p.errors.length > 0)) {
      process.exitCode = 1;
    }
  } finally {
    if (!args.keepData) {
      await rm(workspaceDir, { recursive: true, force: true });
    }
  }
}

await main();
