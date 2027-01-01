/**
 * Single-command per-stretch live profiler for own-AI ACP programs (#4213).
 *
 * Runs the 3 everyday shapes (Question with Citations, 3-point summary into Note, Check of that
 * Note) in English and Simplified Chinese, both inside IncarnaMind (Note conversation) and in the
 * program alone (standalone ACP), recording exact wire + request-trace timestamps and writing a
 * per-stretch breakdown report where every request's stretches sum to its wall-clock time.
 */
import { constants as fsConstants } from "node:fs";
import {
  access,
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import crossSpawn from "cross-spawn";
import type {
  AgentClientId,
  NoteAnswer,
  NoteDraftEvent,
  NoteQuestion,
  NoteTurnEvent,
} from "../../src/core/api";
import { openAppHost } from "./appHost";
import {
  buildCustomRequestSchedule,
  type CustomNoteChangeKind,
  type CustomRequestCase,
  type CustomRequestRunResult,
  type CustomRequestsReport,
  isCustomRunFailed,
  loadCustomRequests,
  renderCustomRequestsMarkdown,
  resolveCustomNoteSeed,
  summarizeCustomOurTools,
  toCustomStandaloneCase,
} from "./customRequests";
import {
  type LiveProgramId,
  type LiveShapeCase,
  PROGRAM_SPECS,
  type PromptLang,
  type PromptShape,
  TEST_DOCUMENTS,
} from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  toNoteMode,
} from "./hostTypes";
import {
  buildAcceptProposalsUpdate,
  buildClearMindScopeUpdate,
  buildSeedNoteUpdate,
  buildSelectionFromSnapshot,
  countPendingProposals,
  countReadableSentences,
  type InspectedNote,
  inspectNoteSnapshot,
} from "./noteInspect";
import { detectWireProgramError, formatProgramError } from "./programError";
import {
  type CheckTargetKind,
  type CheckToolCounts,
  type LiveShape,
  loadRegisteredShapes,
  type NoteSequenceCase,
  type OpenHostOptions,
} from "./shapeRegistry";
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

const HERE = fileURLToPath(new URL(".", import.meta.url));
const WIRE_TAP = join(HERE, "wireTap.mjs");
const DRY_RUN_FAKE = join(HERE, "dryRunFake.mjs");
const OWN_AI_CHECK_DRIVER = resolve(HERE, "../../e2e/stress/noteOwnAiDriver.mjs");

interface ProfileArgs {
  program: LiveProgramId;
  home?: string;
  model?: string;
  mode?: LiveConversationMode;
  requestsFile?: string;
  docsDir?: string;
  docsFolderName?: string;
  repliesFile?: string;
  appPath?: string;
  dataDir?: string;
  outPath?: string;
  programBin?: string;
  command?: string;
  repeats: number;
  langs: PromptLang[];
  shapes: PromptShape[];
  workbookCaps?: number[];
  workbookCells?: (100 | 500)[];
  firstDraws?: number[];
  firstDrawFirstSessionOnly?: boolean;
  conversationFiles?: boolean;
  checkAfter?: boolean;
  calls?: string[];
  again?: boolean;
  transcriptAsFile?: boolean;
  workbookCols?: number;
  docCounts?: number[];
  sentenceCounts?: number[];
  checkTargets?: CheckTargetKind[];
  questions?: number;
  timeoutSec: number;
  dryRun: boolean;
  keepData: boolean;
  help: boolean;
}

function parseArgs(argv: readonly string[], registeredShapes: readonly LiveShape[]): ProfileArgs {
  const shapeByName = new Map(registeredShapes.map((each) => [each.name, each]));
  const defaultShapes = registeredShapes
    .filter((each) => each.defaultIncluded)
    .map((each) => each.name);
  const out: ProfileArgs = {
    program: "antigravity",
    repeats: 1,
    langs: ["en", "zh"],
    shapes: [...defaultShapes],
    conversationFiles: true,
    timeoutSec: 300,
    dryRun: false,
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
    else if (arg === "--docs-dir") out.docsDir = resolve(next());
    else if (arg === "--docs-folder-name") out.docsFolderName = next();
    else if (arg === "--replies") out.repliesFile = resolve(next());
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
    } else if (arg === "--shapes") {
      out.shapes = next()
        .split(",")
        .map((v) => v.trim().toLowerCase())
        .filter((v): v is PromptShape => shapeByName.has(v));
    } else if (arg === "--cap" || arg === "--workbook-cap") {
      const parsed = next()
        .split(",")
        .map((v) => Number(v.trim()));
      if (parsed.length === 0 || parsed.some((n) => !Number.isInteger(n) || n < 1)) {
        throw new Error(`${arg} must be a positive integer (or comma-separated list)`);
      }
      out.workbookCaps = parsed;
    } else if (arg === "--cells") {
      const parsed = next()
        .split(",")
        .map((v) => Number(v.trim()));
      if (parsed.length === 0 || parsed.some((n): n is never => n !== 100 && n !== 500)) {
        throw new Error("--cells must be 100, 500, or 100,500");
      }
      out.workbookCells = parsed as (100 | 500)[];
    } else if (arg === "--first-draw") {
      const parsed = next()
        .split(",")
        .map((v) => Number(v.trim()));
      if (parsed.length === 0 || parsed.some((n) => !Number.isInteger(n) || n < 1)) {
        throw new Error("--first-draw must be a positive integer (or comma-separated list)");
      }
      out.firstDraws = parsed;
    } else if (arg === "--first-draw-first-session-only") {
      out.firstDrawFirstSessionOnly = true;
    } else if (arg === "--conversation-files") {
      out.conversationFiles = true;
    } else if (arg === "--check-after") {
      out.checkAfter = true;
    } else if (arg === "--calls") {
      out.calls = next()
        .split(",")
        .map((each) => each.trim());
    } else if (arg === "--again") {
      out.again = true;
    } else if (arg === "--transcript-as-file") {
      out.transcriptAsFile = true;
    } else if (arg === "--cols") {
      const n = Number(next().trim());
      if (!Number.isInteger(n) || n < 1) {
        throw new Error("--cols must be a positive integer");
      }
      out.workbookCols = n;
    } else if (arg === "--docs") {
      const parsed = next()
        .split(",")
        .map((v) => Number(v.trim()));
      if (parsed.length === 0 || parsed.some((n) => !Number.isInteger(n) || n < 1)) {
        throw new Error("--docs must be a positive integer (or comma-separated list)");
      }
      out.docCounts = parsed;
    } else if (arg === "--sentences") {
      const parsed = next()
        .split(",")
        .map((v) => Number(v.trim()));
      if (parsed.some((n) => !Number.isInteger(n) || n < 1)) {
        throw new Error("--sentences must be a positive integer (or comma-separated list)");
      }
      out.sentenceCounts = parsed;
    } else if (arg === "--of") {
      const parsed = next()
        .split(",")
        .map((v) => v.trim().toLowerCase());
      if (parsed.some((v) => v !== "note" && v !== "file")) {
        throw new Error("--of must be note, file, or note,file");
      }
      out.checkTargets = parsed as CheckTargetKind[];
    } else if (arg === "--questions") {
      const n = Number(next());
      if (!Number.isInteger(n) || n < 1) {
        throw new Error(`--questions must be a positive integer (got "${n}")`);
      }
      out.questions = n;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (!out.help && !out.requestsFile) {
    if (out.shapes.length === 0) {
      throw new Error(
        `--shapes must include at least one of: ${registeredShapes.map((each) => each.name).join(", ")}`,
      );
    }
    for (const selectedName of out.shapes) {
      const selected = shapeByName.get(selectedName);
      for (const req of selected?.requires ?? []) {
        if (!out.shapes.includes(req.shape)) {
          throw new Error(req.message);
        }
      }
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

export function extractScopedTraceInfo(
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
          payload.counts && typeof payload.counts === "object" && !Array.isArray(payload.counts)
            ? (payload.counts as Record<string, unknown>)
            : null;
        if (rawCounts) {
          checkToolCounts = {
            supported: typeof rawCounts.supported === "number" ? rawCounts.supported : 0,
            needLook: typeof rawCounts.needLook === "number" ? rawCounts.needLook : 0,
            notChecked: typeof rawCounts.notChecked === "number" ? rawCounts.notChecked : 0,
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

async function appendReplyJsonl(
  filePath: string,
  entry: {
    at: string;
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
  await mkdir(dirname(filePath), { recursive: true });
  await appendFile(filePath, `${JSON.stringify(entry)}\n`, "utf8");
}

async function copyDocsDirAsBytes(sourceDir: string, targetDir: string): Promise<string[]> {
  const entries = (await readdir(sourceDir))
    .filter((name) => !name.startsWith("."))
    .sort((a, b) => a.localeCompare(b));
  const outPaths: string[] = [];
  for (const name of entries) {
    const srcPath = join(sourceDir, name);
    const info = await stat(srcPath);
    if (!info.isFile()) continue;
    const bytes = await readFile(srcPath);
    const dstPath = join(targetDir, name);
    await writeFile(dstPath, bytes);
    outPaths.push(dstPath);
  }
  if (outPaths.length === 0) {
    throw new Error(`--docs-dir contains no files: ${sourceDir}`);
  }
  return outPaths;
}

interface NoteTurnOutcome {
  profile: RequestProfile;
  reply: string;
  noteText: string;
  appliedCount: number;
  waitingProposals: number;
  traceEvents: TraceEvent[];
}

async function openNoteRepeatSession(options: {
  repeat: number;
  host: LiveCoreHost;
  runDataDir: string;
  wireOut: string;
  programId: LiveProgramId;
  customAcpCommand?: string;
  docPaths: readonly string[];
  docsFolderName?: string;
  repliesFile?: string;
  extraInFolderDocPaths?: readonly string[];
  extraOutsideDocPaths?: readonly string[];
  isCustom?: boolean;
  model?: string;
  mode?: LiveConversationMode;
  timeoutMs: number;
}) {
  const {
    host,
    runDataDir,
    wireOut,
    programId,
    customAcpCommand,
    docPaths,
    docsFolderName,
    repliesFile,
    extraInFolderDocPaths,
    extraOutsideDocPaths,
    isCustom,
    mode,
    timeoutMs,
  } = options;
  const noteMode = mode ? toNoteMode(mode) : undefined;
  const profiles: RequestProfile[] = [];
  let noteModelApplied = true;
  let noteModelUsed: string | null = programId === "goose" ? (options.model ?? null) : null;

  const folderName = docsFolderName ?? `Northwind Profile R${options.repeat}`;
  const folderId = await host.createFolder(folderName);
  const folderNameById = new Map<string, string>([[folderId, folderName]]);
  const coreDocIds = await host.addDocuments([...docPaths]);
  await waitForDocumentsReady(host, coreDocIds, Math.min(timeoutMs, 60_000));
  for (const docId of coreDocIds) await host.assignDocumentGroup(docId, folderId);

  const folderDocIds = [...coreDocIds];
  if (extraInFolderDocPaths && extraInFolderDocPaths.length > 0) {
    const extraIds = await host.addDocuments([...extraInFolderDocPaths]);
    await waitForDocumentsReady(host, extraIds, Math.min(timeoutMs, 60_000));
    for (const docId of extraIds) await host.assignDocumentGroup(docId, folderId);
    folderDocIds.push(...extraIds);
  }
  if (extraOutsideDocPaths && extraOutsideDocPaths.length > 0) {
    const outsideFolderName = `Northwind Outside R${options.repeat}`;
    const outsideFolderId = await host.createFolder(outsideFolderName);
    folderNameById.set(outsideFolderId, outsideFolderName);
    const outsideIds = await host.addDocuments([...extraOutsideDocPaths]);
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
    cases: readonly NoteSequenceCase[],
  ): Promise<NoteTurnOutcome[]> => {
    const outcomes: NoteTurnOutcome[] = [];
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
    const hasWriter = cases.some((c) => c.writesNote === true);
    let summarySucceeded = !hasWriter;

    for (const testCase of cases) {
      const isWriter = testCase.writesNote === true;
      const isChecker = testCase.checksNote === true;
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
      let firstDraftMs: number | null = null;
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
        if (landedResultMs === null && ev.doing?.kind === "landed") {
          if (isChecker && ev.doing.what === "checked") {
            landedResultMs = Math.max(0, atMs - startedAtMs);
          } else if (!isChecker && ev.doing.what === "written") {
            landedResultMs = Math.max(0, atMs - startedAtMs);
          }
        }
        if (
          landedResultMs === null &&
          !isChecker &&
          ev.state === "landed" &&
          ev.applied.some((c) => c.mindId === mindId)
        ) {
          landedResultMs = Math.max(0, atMs - startedAtMs);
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

      const handleDraftEvent = (ev: NoteDraftEvent) => {
        const now = Date.now();
        if (!activeConversationId) {
          bufferedDrafts.push({ ev, atMs: now });
          return;
        }
        processDraftEvent(ev, now);
      };

      const unsub = await host.onNoteTurn(handleEvent);
      const unsubDraft = host.onNoteDraft ? await host.onNoteDraft(handleDraftEvent) : null;
      try {
        const start = await host.askInNote({
          mindId,
          words: testCase.notePrompt,
          pairingId: pairing.id,
          conversationId,
          ...(conversationId === null && noteMode !== undefined ? { mode: noteMode } : {}),
          ...(requestModel ? { model: requestModel } : {}),
          ...(testCase.quote !== undefined && testCase.quote !== ""
            ? { quote: testCase.quote }
            : {}),
          ...(testCase.selection && testCase.selection.length > 0
            ? { selection: [...testCase.selection] }
            : {}),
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
            const settledAfterStop = await waitWithTimeout(donePromise, CANCEL_GRACE_MS);
            if (settledAfterStop.status === "timeout") {
              conversationBrokenReason = `Timed-out Note turn did not settle within ${Math.round(CANCEL_GRACE_MS / 1000)}s after stopInNote`;
            } else if (settledAfterStop.status === "resolved") {
              settledEvent = settledAfterStop.value;
            }
          } else if (waited.status === "resolved") {
            settledEvent = waited.value;
            if (waited.value.model) noteModelUsed = waited.value.model;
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
        unsubDraft?.();
      }

      const finishedAtMs = Date.now();
      conversationId = activeConversationId;

      let noteAcceptMs: number | undefined;
      let noteSummary: "yes" | "no" | "—" = "—";
      let checkCounts: CheckCounts | null = null;
      let inspected: InspectedNote | null = null;
      const appliedRequests = new Set(
        (settledEvent?.applied ?? []).filter((c) => c.mindId === mindId).map((c) => c.request),
      );
      const waitingFromEvent = (settledEvent?.waiting ?? [])
        .filter((c) => c.mindId === mindId)
        .reduce((sum, c) => sum + c.count, 0);
      const wroteNoteApplied = appliedRequests.size > 0;
      let waitingProposals = waitingFromEvent;
      const allDocuments =
        isWriter || isChecker || isCustom || wroteNoteApplied || testCase.scopeTarget || repliesFile
          ? await host.listDocuments()
          : [];
      if (isWriter || isChecker || isCustom || wroteNoteApplied || repliesFile) {
        let snapshot = await host.readMindSnapshot(mindId);
        let acceptedProposals = false;
        if (snapshot) {
          // For custom requests, accept only changes core marked `applied`, leaving any waiting
          // Proposal untouched so the report reflects whether a selection edit waited or landed.
          const acceptUpdate = isCustom
            ? appliedRequests.size > 0
              ? buildAcceptProposalsUpdate(snapshot, (ref) => appliedRequests.has(ref.request))
              : null
            : isWriter || wroteNoteApplied
              ? buildAcceptProposalsUpdate(snapshot)
              : null;
          if (acceptUpdate) {
            const a0 = Date.now();
            await host.applyMindUpdate(mindId, acceptUpdate);
            noteAcceptMs = Date.now() - a0;
            acceptedProposals = true;
            snapshot = await host.readMindSnapshot(mindId);
          }
        }
        if (snapshot) {
          waitingProposals = Math.max(waitingFromEvent, countPendingProposals(snapshot));
          const minPoints = testCase.shape === "scoped-docs" ? 2 : 3;
          inspected = inspectNoteSnapshot(snapshot, allDocuments, folderId, minPoints);
          if (isWriter) {
            noteSummary = inspected.hasSummary ? "yes" : "no";
            summarySucceeded = noteSummary === "yes";
          } else if (wroteNoteApplied || acceptedProposals) {
            noteSummary = inspected.text.trim().length > 0 ? "yes" : "no";
          } else if (isChecker || isCustom) {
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

      const wireError = detectWireProgramError({
        wireEvents: turnWire,
        reply: settledEvent?.reply ?? "",
        programId,
      });
      if (wireError) {
        errors.push(formatProgramError(wireError));
      } else if (settledEvent && settledEvent.state !== "landed") {
        errors.push(
          `state=${settledEvent.state}${settledEvent.problem ? ` (${settledEvent.problem})` : ""}`,
        );
      }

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

        if (testCase.verifyStep) {
          errors.push(
            ...testCase.verifyStep({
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

      const profile = buildRequestProfile({
        repeat: options.repeat,
        mode: "note",
        lang,
        shape: testCase.shape,
        label: testCase.label,
        startedAtMs,
        finishedAtMs,
        firstWordsMs,
        firstDraftMs,
        landedResultMs,
        wireEvents: turnWire,
        traceEvents,
        ...(noteAcceptMs !== undefined && { noteAcceptMs }),
        noteSummary,
        checkCounts,
        ...(scopeReport ? { scopeReport } : {}),
        errors,
      });
      profiles.push(profile);
      const reply = settledEvent?.reply ?? "";
      const noteText = inspected?.text ?? "";
      outcomes.push({
        profile,
        reply,
        noteText,
        appliedCount: appliedRequests.size,
        waitingProposals,
        traceEvents,
      });
      if (repliesFile) {
        await appendReplyJsonl(repliesFile, {
          at: new Date().toISOString(),
          repeat: options.repeat,
          mode: "note",
          lang,
          shape: testCase.shape,
          label: testCase.label,
          prompt: testCase.notePrompt,
          reply,
          noteText,
          errors,
        });
      }
    }
    return outcomes;
  };

  const runCustomRequest = async (req: CustomRequestCase): Promise<CustomRequestRunResult> => {
    const title = req.lang === "en" ? `${folderName} (${req.id})` : `${folderName}（${req.id}）`;
    const mindId = await host.createMind(title, folderId, {
      folderIds: [folderId],
      tagIds: [],
      documentIds: [],
    });
    const seedText = resolveCustomNoteSeed(req);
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
    const beforeSnap = await host.readMindSnapshot(mindId);
    const docs = await host.listDocuments();
    const beforeText = beforeSnap ? inspectNoteSnapshot(beforeSnap, docs, folderId).text : "";
    const selectionPayload =
      req.selection !== undefined
        ? (() => {
            if (!beforeSnap) {
              throw new Error(`Cannot build selection for "${req.id}": Note snapshot missing.`);
            }
            return buildSelectionFromSnapshot(beforeSnap, req.selection);
          })()
        : null;
    const [outcome] = await runSequenceFor(mindId, req.lang, [
      {
        shape: req.id,
        label: req.label,
        notePrompt: req.notePrompt,
        ...(selectionPayload
          ? { quote: selectionPayload.quote, selection: selectionPayload.selection }
          : {}),
      },
    ]);
    if (!outcome) {
      throw new Error(`Custom Note request "${req.id}" returned no outcome.`);
    }
    const ourTools = summarizeCustomOurTools(outcome.traceEvents);
    const failed = outcome.profile.errors.length > 0 || outcome.profile.skipped === true;
    const afterText = outcome.noteText;
    const hasLanded =
      outcome.appliedCount > 0 || (afterText !== beforeText && outcome.waitingProposals === 0);
    const hasWaiting = outcome.waitingProposals > 0;
    const noteChangeKind: CustomNoteChangeKind =
      hasLanded && hasWaiting ? "both" : hasWaiting ? "waiting" : hasLanded ? "landed" : "none";
    return {
      repeat: options.repeat,
      requestId: req.id,
      label: req.label,
      lang: req.lang,
      arm: "note",
      prompt: req.notePrompt,
      failed,
      firstOnScreenMs: failed ? null : outcome.profile.resultOnScreenMs,
      doneMs: failed ? null : outcome.profile.totalMs,
      modelTurns: outcome.profile.totals.modelTurns,
      ourToolsCount: ourTools.count,
      ourToolsByName: ourTools.byName,
      ourHandlingMs: ourTools.handlingMs,
      errors: [...outcome.profile.errors],
      reply: outcome.reply,
      noteChanged: noteChangeKind !== "none",
      noteChangeKind,
      waitingProposals: outcome.waitingProposals,
      noteChars: afterText.length,
      noteText: afterText,
      profile: outcome.profile,
    };
  };

  return {
    folderId,
    coreDocIds,
    folderDocIds,
    profiles,
    runSequenceFor,
    runCustomRequest,
    getModelState: () => ({ noteModelApplied, noteModelUsed }),
  };
}

async function runNoteRepeat(options: {
  repeat: number;
  host: LiveCoreHost;
  runDataDir: string;
  wireOut: string;
  programId: LiveProgramId;
  customAcpCommand?: string;
  docPaths: readonly string[];
  docsFolderName?: string;
  repliesFile?: string;
  extraInFolderDocPaths?: readonly string[];
  extraOutsideDocPaths?: readonly string[];
  langs: readonly PromptLang[];
  selectedShapes: readonly LiveShape[];
  model?: string;
  mode?: LiveConversationMode;
  timeoutMs: number;
}): Promise<{
  profiles: RequestProfile[];
  noteModelApplied: boolean;
  noteModelUsed: string | null;
}> {
  const session = await openNoteRepeatSession(options);
  const { langs, selectedShapes, host } = options;
  const standardShapes = selectedShapes.filter((each) => (each.cases?.length ?? 0) > 0);
  const sequenceShapes = selectedShapes.filter((each) => each.runInNoteRepeat !== undefined);
  for (const lang of langs) {
    if (standardShapes.length > 0) {
      const title = lang === "en" ? "Northwind Q3 2026 Note" : "Northwind 2026 Q3 笔记";
      const mindId = await host.createMind(title, session.folderId);
      const cases = standardShapes.flatMap((each) =>
        (each.cases ?? []).filter((c) => c.lang === lang),
      );
      await session.runSequenceFor(mindId, lang, cases);
    }
    for (const seqShape of sequenceShapes) {
      await seqShape.runInNoteRepeat?.({
        lang,
        host,
        folderId: session.folderId,
        coreDocIds: session.coreDocIds,
        folderDocIds: session.folderDocIds,
        runSequenceFor: async (mindId, seqLang, cases) => {
          await session.runSequenceFor(mindId, seqLang, cases);
        },
      });
    }
  }
  return { profiles: session.profiles, ...session.getModelState() };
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
  repliesFile?: string;
  langs: readonly PromptLang[];
  selectedShapes: readonly LiveShape[];
  cases?: readonly LiveShapeCase[];
  timeoutMs: number;
}): Promise<{
  profiles: RequestProfile[];
  replies: string[];
  standaloneModel: string | null;
  modelApplied: boolean;
}> {
  const profiles: RequestProfile[] = [];
  const replies: string[] = [];
  const standaloneSessionModels = new Map<string, string>();
  let anyStandaloneModelFailed = false;
  let anyStandaloneModelAttempted = false;
  if (options.programId === "goose" && options.model) {
    standaloneSessionModels.set("all", options.model);
  }

  for (const lang of options.langs) {
    const cases: LiveShapeCase[] = options.cases
      ? options.cases.filter((c) => c.lang === lang)
      : options.selectedShapes.flatMap((each) =>
          each.supportsStandalone ? (each.cases ?? []).filter((c) => c.lang === lang) : [],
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
      let summarySucceeded = !cases.some((c) => c.writesNote === true);
      for (let idx = 0; idx < cases.length; idx += 1) {
        const testCase = cases[idx];
        if (!testCase) continue;
        const skipReason =
          sessionBrokenReason ??
          (testCase.checksNote === true && !summarySucceeded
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
          replies.push("");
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

        let promptResult: Record<string, unknown> | null = null;
        let promptRejectError: string | null = null;
        let promptTimedOut = false;
        if (outcome.status === "resolved") {
          promptResult = outcome.value;
        } else if (outcome.status === "rejected") {
          promptRejectError =
            outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
          if (testCase.writesNote === true) summarySucceeded = false;
        } else {
          promptTimedOut = true;
          errors.push(
            `Timeout after ${Math.round(options.timeoutMs / 1000)}s waiting for session/prompt`,
          );
          if (testCase.writesNote === true) summarySucceeded = false;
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

        const wireError = detectWireProgramError({
          wireEvents: turnWire,
          reply: turnReply,
          programId: options.programId,
          promptResult,
        });
        if (wireError) {
          errors.push(formatProgramError(wireError));
        } else if (promptRejectError) {
          errors.push(`program error: ${promptRejectError}`);
        } else if (!promptTimedOut && errors.length === 0 && turnReply.trim().length === 0) {
          errors.push("Standalone turn produced empty reply");
        }
        if (testCase.writesNote === true) {
          summarySucceeded = errors.length === 0;
        }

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
        replies.push(turnReply);
        if (options.repliesFile) {
          await appendReplyJsonl(options.repliesFile, {
            at: new Date().toISOString(),
            repeat: options.repeat,
            mode: "standalone",
            lang,
            shape: testCase.shape,
            label: testCase.label,
            prompt: testCase.standalonePrompt,
            reply: turnReply,
            noteText: null,
            errors,
          });
        }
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
  return { profiles, replies, standaloneModel, modelApplied };
}

export interface RunProfileCliOptions {
  readonly env?: Readonly<Record<string, string>>;
  readonly quiet?: boolean;
}

export async function runProfileCli(
  argv: readonly string[] = process.argv.slice(2),
  options?: RunProfileCliOptions,
): Promise<number> {
  const registeredShapes = await loadRegisteredShapes();
  const shapeByName = new Map(registeredShapes.map((each) => [each.name, each]));
  const args = parseArgs(argv, registeredShapes);
  if (args.help) {
    const allShapeNames = registeredShapes.map((each) => each.name).join(",");
    const defaultShapeNames = registeredShapes
      .filter((each) => each.defaultIncluded)
      .map((each) => each.name)
      .join(",");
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
        "  --model <name>      Model override (for Goose and Claude Code, also sets GOOSE_MODEL or ANTHROPIC_MODEL, which a background Check follows)",
        "  --mode <asks|acts>  Conversation permission mode before turn 1 (Note only: asks=Asks first, acts=On its own)",
        '  --requests <file>   Custom request file (JSON array or newline prompts; entries may set "arms": ["note","standalone"] and "note": "empty")',
        "  --docs-dir <dir>    Use files from this folder (read as raw bytes) instead of the built-in two",
        "  --docs-folder-name <name>  Folder name in the Library for the Documents (default: folder basename or Northwind Profile)",
        "  --replies <file>    Append one JSON line per request with its reply and the Note text after it",
        "  --repeats <n>       Number of repeats per cell (default: 1)",
        "  --langs <en,zh>     Comma-separated languages (default: en,zh)",
        `  --shapes <list>     Comma-separated shapes: ${allShapeNames} (default: ${defaultShapeNames})`,
        "  --first-draw <list> Comma-separated first-draw sentence cap(s) for check-one / check-large (e.g. 3,2,1)",
        "  --first-draw-first-session-only  Limit the small first draw to the first arriving session only (default: off)",
        "  --conversation-files  No-op (Note conversations always mirror reachable Documents and Notes into library/)",
        "  --check-after       Write request 2's reply into the Note and run the conversation's Check on it",
        "  --calls <list>      Of meeting-tasks: these calls, e.g. en-customer,zh-weekly (default: every call of --langs)",
        "  --again             Of meeting-tasks: tick two tasks, reword one and press Write notes again",
        "  --transcript-as-file  Of meeting-tasks: no Transcript fits the request, so the AI reads its file",
        "  --docs <n[,n...]>   Document counts for scalable Library shapes (e.g. 200 or 2000,10000)",
        "  --sentences <n[,n]> Lengths of the report check-long checks (default: 100,400)",
        "  --of <note,file>    What check-long checks: the report as a Note, as a Word file (default: both)",
        "  --questions <n>     Questions per direction for multi-question shapes (e.g. 5 or 10)",
        "  --out <path>        Output Markdown report file (sibling .json written alongside)",
        "  --data-dir <dir>    Base folder for per-run temporary workspace (default: os.tmpdir())",
        "  --app <path>        Built Electron app (.app, binary, or out/); omit to run from source",
        "  --program-bin <bin> Explicit binary path (default: found on PATH)",
        "                      For real native standalone runs, use a wrapper that confines access to the run folder.",
        "  --command <cmd>     Full custom ACP command (for --program custom-acp)",
        "  --timeout-s <sec>   Per-request timeout in seconds (default: 300)",
        "  --dry-run           Run against eval/ownAiLive/dryRunFake.mjs with empty temp HOME",
        "  --keep-data         Keep the per-run workspace (wire-events.jsonl, request-traces/)",
        "  --cols <n>          Numeric columns per row for workbook tables (default: 4)",
      ].join("\n")}\n`,
    );
    return 0;
  }

  const customRequests = args.requestsFile
    ? await loadCustomRequests(args.requestsFile)
    : undefined;
  const selectedShapes = customRequests
    ? []
    : args.shapes
        .map((name) => shapeByName.get(name))
        .filter((each): each is LiveShape => each !== undefined);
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
    if (args.docsDir) {
      docPaths.push(...(await copyDocsDirAsBytes(args.docsDir, docsDir)));
    } else {
      for (const doc of TEST_DOCUMENTS) {
        const filePath = join(docsDir, doc.filename);
        await writeFile(filePath, doc.content, "utf8");
        docPaths.push(filePath);
      }
    }
    const effectiveDocsFolderName =
      args.docsFolderName ?? (args.docsDir ? basename(args.docsDir) : undefined);
    const extraInFolderDocPaths: string[] = [];
    const extraOutsideDocPaths: string[] = [];
    const extraInFolderDocs = selectedShapes.flatMap(
      (each) => each.extraFixtureDocs?.inFolder ?? [],
    );
    const extraOutsideDocs = selectedShapes.flatMap(
      (each) => each.extraFixtureDocs?.outsideFolder ?? [],
    );
    if (extraInFolderDocs.length > 0) {
      const extraDir = join(workspaceDir, "extra-folder-docs");
      await mkdir(extraDir, { recursive: true });
      for (const doc of extraInFolderDocs) {
        const filePath = join(extraDir, doc.filename);
        await writeFile(filePath, doc.content, "utf8");
        extraInFolderDocPaths.push(filePath);
      }
    }
    if (extraOutsideDocs.length > 0) {
      const outsideDir = join(workspaceDir, "outside-docs");
      await mkdir(outsideDir, { recursive: true });
      for (const doc of extraOutsideDocs) {
        const filePath = join(outsideDir, doc.filename);
        await writeFile(filePath, doc.content, "utf8");
        extraOutsideDocPaths.push(filePath);
      }
    }

    let targetCommand: string;
    let prefixArgs: string[] = [];
    let standaloneArgs: readonly string[] = spec.acpArgs;
    const envOverrides: Record<string, string> = {};
    if (args.dryRun) {
      targetCommand = process.execPath;
      let useCheckDriver = false;
      let scenarioDirName = "driver-scenario";
      for (const shape of selectedShapes) {
        const setup = await shape.dryRunSetup?.({ spec, workspaceDir, again: args.again });
        if (!setup) continue;
        if (setup.env) Object.assign(envOverrides, setup.env);
        if (setup.driver === "own-ai-check-driver") {
          useCheckDriver = true;
          if (setup.scenarioDirName) scenarioDirName = setup.scenarioDirName;
        }
      }
      if (useCheckDriver) {
        const scenarioDir = join(workspaceDir, scenarioDirName);
        await mkdir(scenarioDir, { recursive: true });
        prefixArgs = [OWN_AI_CHECK_DRIVER];
        envOverrides.INCARNAMIND_STRESS_SCENARIO_DIR = scenarioDir;
      } else if (spec.id === "claude-code") {
        prefixArgs = [DRY_RUN_FAKE, "--claude-cli"];
      } else if (spec.id === "codex") {
        prefixArgs = [DRY_RUN_FAKE, "--codex-cli"];
      } else {
        prefixArgs = [DRY_RUN_FAKE];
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
    if (args.model && spec.id === "claude-code") {
      envOverrides.ANTHROPIC_MODEL = args.model;
    }
    if (options?.env) {
      Object.assign(envOverrides, options.env);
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
          partialMessages:
            spec.id === "claude-code" && selectedShapes.some((each) => each.recordsReplyTokens),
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
    const openHost = async (hostOpts: OpenHostOptions): Promise<LiveCoreHost> => {
      if (hostOpts.sourceOnly && args.appPath) {
        throw new Error(
          hostOpts.sourceOnlyReason ?? "This shape requires source mode (omit --app).",
        );
      }
      if (args.appPath && !hostOpts.sourceOnly) {
        return openAppHost({
          appPath: args.appPath,
          spec,
          dataDir: hostOpts.dataDir,
          appHome: hostOpts.appHome,
          tapBinDir,
          tapCommand: tapShim,
        });
      }
      return openSourceHost({
        spec,
        dataDir: hostOpts.dataDir,
        appHome: hostOpts.appHome,
        tapCommand: tapShim,
        timeoutMs,
        ...(hostOpts.enableSeededMeetings ? { enableSeededMeetings: true } : {}),
        ...(hostOpts.tellSpeakersApart ? { tellSpeakersApart: true } : {}),
        ...(hostOpts.workbookCellPageCap !== undefined
          ? { workbookCellPageCap: hostOpts.workbookCellPageCap }
          : {}),
        ...(hostOpts.checkFirstDraw !== undefined
          ? { checkFirstDraw: hostOpts.checkFirstDraw }
          : {}),
        ...(hostOpts.checkFirstDrawFirstSessionOnly !== undefined
          ? { checkFirstDrawFirstSessionOnly: hostOpts.checkFirstDrawFirstSessionOnly }
          : {}),
        ...(hostOpts.scanScript ? { scanScript: hostOpts.scanScript } : {}),
      });
    };

    const dedicatedShape = selectedShapes.find((each) => each.runDedicated !== undefined);
    if (dedicatedShape?.runDedicated) {
      const result = await dedicatedShape.runDedicated({
        spec,
        programId: spec.id,
        programTitle: spec.title,
        hostKind: args.appPath ? "app" : "source",
        ...(args.appPath ? { appPath: args.appPath } : {}),
        dryRun: args.dryRun,
        repeats: args.repeats,
        langs: args.langs,
        ...(args.docCounts ? { docCounts: args.docCounts } : {}),
        ...(args.sentenceCounts ? { sentenceCounts: args.sentenceCounts } : {}),
        ...(args.checkTargets ? { checkTargets: args.checkTargets } : {}),
        ...(args.questions !== undefined ? { questions: args.questions } : {}),
        ...(args.mode ? { mode: args.mode } : {}),
        ...(args.model ? { model: args.model } : {}),
        ...(args.workbookCaps ? { workbookCaps: args.workbookCaps } : {}),
        ...(args.workbookCells ? { workbookCells: args.workbookCells } : {}),
        ...(args.firstDraws ? { firstDraws: args.firstDraws } : {}),
        ...(args.firstDrawFirstSessionOnly ? { firstDrawFirstSessionOnly: true } : {}),
        conversationFiles: true,
        ...(args.checkAfter ? { checkAfter: true } : {}),
        ...(args.calls ? { calls: args.calls } : {}),
        ...(args.again ? { again: true } : {}),
        ...(args.transcriptAsFile ? { transcriptAsFile: true } : {}),
        keepData: args.keepData,
        baseDataDir,
        ...(args.workbookCols !== undefined ? { workbookCols: args.workbookCols } : {}),
        timeoutMs,
        startedAt,
        workspaceDir,
        docsDir,
        ...(effectiveDocsFolderName ? { docsFolderName: effectiveDocsFolderName } : {}),
        ...(args.repliesFile ? { repliesFile: args.repliesFile } : {}),
        docPaths,
        tapShim,
        wireOut,
        ...(options?.env ? { env: options.env } : {}),
        openHost,
      });
      await writeFile(outPath, result.markdown, "utf8");
      await writeFile(outJsonPath, `${JSON.stringify(result.json, null, 2)}\n`, "utf8");
      if (!options?.quiet) {
        process.stdout.write(`\n${result.markdown}\nReport written to: ${outPath}\n`);
      }
      return result.failed ? 1 : 0;
    }

    const supportsStandaloneAcp = spec.id === "custom-acp" || spec.acpArgs.length > 0;

    if (customRequests && customRequests.length > 0) {
      const schedule = buildCustomRequestSchedule(customRequests, args.repeats, {
        standaloneSupported: supportsStandaloneAcp,
      });
      const results: CustomRequestRunResult[] = [];
      let customNoteModelUsed: string | null = spec.id === "goose" ? (args.model ?? null) : null;
      let customAllNoteApplied = true;
      let customStandaloneModel: string | null = spec.id === "goose" ? (args.model ?? null) : null;
      let customAllStandaloneApplied = true;
      let ranAnyStandalone = false;

      for (let repeat = 1; repeat <= args.repeats; repeat += 1) {
        const repeatSteps = schedule.filter((step) => step.repeat === repeat);
        if (repeatSteps.length === 0) continue;
        const needsNoteHost = repeatSteps.some((step) => step.arm === "note");
        let host: LiveCoreHost | null = null;
        let noteSession: Awaited<ReturnType<typeof openNoteRepeatSession>> | null = null;
        try {
          if (needsNoteHost) {
            const runDataDir = join(workspaceDir, `data-r${repeat}`);
            const runAppHome = join(workspaceDir, `app-home-r${repeat}`);
            host = await openHost({ dataDir: runDataDir, appHome: runAppHome });
            noteSession = await openNoteRepeatSession({
              repeat,
              host,
              runDataDir,
              wireOut,
              programId: spec.id,
              ...(spec.id === "custom-acp" ? { customAcpCommand: tapShim } : {}),
              docPaths,
              ...(effectiveDocsFolderName ? { docsFolderName: effectiveDocsFolderName } : {}),
              ...(args.repliesFile ? { repliesFile: args.repliesFile } : {}),
              isCustom: true,
              ...(args.model ? { model: args.model } : {}),
              ...(args.mode ? { mode: args.mode } : {}),
              timeoutMs,
            });
          }

          for (const step of repeatSteps) {
            if (step.arm === "note") {
              if (!noteSession) throw new Error("Note session was not initialized.");
              results.push(await noteSession.runCustomRequest(step.request));
            } else {
              ranAnyStandalone = true;
              const standaloneCase = toCustomStandaloneCase(step.request);
              const standaloneRun = await runStandaloneRepeat({
                repeat,
                programId: spec.id,
                ...(args.model ? { model: args.model } : {}),
                tapCommand: tapShim,
                acpArgs: standaloneArgs,
                docsDir,
                wireOut,
                ...(args.repliesFile ? { repliesFile: args.repliesFile } : {}),
                langs: [step.request.lang],
                selectedShapes: [],
                cases: [standaloneCase],
                timeoutMs,
              });
              if (standaloneRun.standaloneModel) {
                customStandaloneModel = standaloneRun.standaloneModel;
              }
              if (!standaloneRun.modelApplied) customAllStandaloneApplied = false;
              const profile = standaloneRun.profiles[0];
              if (!profile) {
                throw new Error(
                  `Standalone custom request "${step.request.id}" produced no profile.`,
                );
              }
              const reply = standaloneRun.replies[0] ?? "";
              const failed = profile.errors.length > 0 || profile.skipped === true;
              results.push({
                repeat,
                requestId: step.request.id,
                label: step.request.label,
                lang: step.request.lang,
                arm: "standalone",
                prompt: standaloneCase.standalonePrompt,
                failed,
                firstOnScreenMs: failed ? null : profile.resultOnScreenMs,
                doneMs: failed ? null : profile.totalMs,
                modelTurns: profile.totals.modelTurns,
                ourToolsCount: 0,
                ourToolsByName: {},
                ourHandlingMs: 0,
                errors: [...profile.errors],
                reply,
                noteChanged: null,
                noteChangeKind: null,
                waitingProposals: null,
                noteChars: null,
                noteText: null,
                profile,
              });
            }
          }

          if (noteSession) {
            const state = noteSession.getModelState();
            if (state.noteModelUsed) customNoteModelUsed = state.noteModelUsed;
            if (!state.noteModelApplied) customAllNoteApplied = false;
          }
        } finally {
          if (host) await host.close().catch(() => {});
        }
      }

      const customModelScope: "both" | "note-only" | null = args.model
        ? customAllNoteApplied && (!ranAnyStandalone || customAllStandaloneApplied)
          ? "both"
          : "note-only"
        : null;
      const customReport: CustomRequestsReport = {
        program: spec.id,
        title: spec.title,
        host: args.appPath ? "app" : "source",
        dryRun: args.dryRun,
        conversationFiles: true,
        standaloneSupported: supportsStandaloneAcp,
        docsFolderName: effectiveDocsFolderName ?? null,
        docCount: docPaths.length,
        mode: args.mode ?? null,
        model: customNoteModelUsed ?? args.model ?? null,
        standaloneModel: customStandaloneModel,
        modelScope: customModelScope,
        repeats: args.repeats,
        startedAt,
        finishedAt: new Date().toISOString(),
        requests: customRequests,
        results,
      };
      const markdown = renderCustomRequestsMarkdown(customReport);
      await writeFile(outPath, markdown, "utf8");
      await writeFile(outJsonPath, `${JSON.stringify(customReport, null, 2)}\n`, "utf8");
      if (!options?.quiet) {
        process.stdout.write(`\n${markdown}\nReport written to: ${outPath}\n`);
      }
      return results.some((r) => isCustomRunFailed(r)) ? 1 : 0;
    }

    const profiles: RequestProfile[] = [];
    let noteModelUsed: string | null = spec.id === "goose" ? (args.model ?? null) : null;
    let allNoteApplied = true;
    let standaloneModel: string | null = spec.id === "goose" ? (args.model ?? null) : null;
    let allStandaloneApplied = true;

    for (let repeat = 1; repeat <= args.repeats; repeat += 1) {
      const runDataDir = join(workspaceDir, `data-r${repeat}`);
      const runAppHome = join(workspaceDir, `app-home-r${repeat}`);
      const host = await openHost({ dataDir: runDataDir, appHome: runAppHome });
      try {
        const noteRun = await runNoteRepeat({
          repeat,
          host,
          runDataDir,
          wireOut,
          programId: spec.id,
          ...(spec.id === "custom-acp" ? { customAcpCommand: tapShim } : {}),
          docPaths,
          ...(effectiveDocsFolderName ? { docsFolderName: effectiveDocsFolderName } : {}),
          ...(args.repliesFile ? { repliesFile: args.repliesFile } : {}),
          ...(extraInFolderDocPaths.length > 0 ? { extraInFolderDocPaths } : {}),
          ...(extraOutsideDocPaths.length > 0 ? { extraOutsideDocPaths } : {}),
          langs: args.langs,
          selectedShapes,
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

      const standaloneShapes = selectedShapes.filter((each) => each.supportsStandalone);
      if (supportsStandaloneAcp && standaloneShapes.length > 0) {
        const standaloneRun = await runStandaloneRepeat({
          repeat,
          programId: spec.id,
          ...(args.model ? { model: args.model } : {}),
          tapCommand: tapShim,
          acpArgs: standaloneArgs,
          docsDir,
          wireOut,
          ...(args.repliesFile ? { repliesFile: args.repliesFile } : {}),
          langs: args.langs,
          selectedShapes: standaloneShapes,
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
    if (!options?.quiet) {
      process.stdout.write(`\n${markdown}\nReport written to: ${outPath}\n`);
    }
    return profiles.some((p) => p.scopeReport !== undefined && p.errors.length > 0) ? 1 : 0;
  } finally {
    if (!args.keepData) {
      await rm(workspaceDir, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = await runProfileCli(process.argv.slice(2));
  if (code !== 0) process.exitCode = code;
}
