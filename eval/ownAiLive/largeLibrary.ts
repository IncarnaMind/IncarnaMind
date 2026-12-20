/**
 * `largeLibrary` live-profile runner, prepared data-folder cache, `--check-after` driver, and
 * Markdown/JSON reporter (#4392).
 *
 * Builds (or reuses by hash + app version) a 2,000-Document bilingual Library (1,000 EN, 1,000 ZH
 * across 20 subject Folders), then runs six search requests in both the Note arm and the program
 * alone arm:
 *   1a / 1b. Single-Document answer with 5 near-wrong same-project distractors (EN; ZH).
 *   2a / 2b. Three-part answer spread across 3 Documents in 3 Folders (EN; ZH).
 *   3a / 3b. Cross-language answer (EN question -> ZH-only Doc; ZH question -> EN-only Doc).
 */
import { existsSync, readFileSync } from "node:fs";
import {
  appendFile,
  cp,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import crossSpawn from "cross-spawn";
import type {
  AgentClientId,
  NoteAnswer,
  NoteDraftEvent,
  NoteQuestion,
  NoteStep,
  NoteTurnEvent,
} from "../../src/core/api";
import { readCheckTraceMetrics, startMarkLandingTracker } from "./checkMarkMetrics";
import type { StandaloneToolRecord } from "./everydayScoring";
import type { LiveProgramId, ProgramSpec, PromptLang } from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  toNoteMode,
} from "./hostTypes";
import {
  buildLargeLibrarySet,
  DEFAULT_LARGE_LIBRARY_SEED,
  type LargeLibraryFixtureSet,
  type LargeLibraryRequestId,
  type LargeLibraryRequestKind,
  type LargeLibraryRequestSpec,
} from "./largeLibraryFixtures";
import {
  extractOpenedDocumentsFromSteps,
  extractOpenedLargeLibraryDocs,
  findReplyLeaks,
  type LargeLibraryRequestScore,
  type ReplyLeakReport,
  scoreLargeLibraryReply,
} from "./largeLibraryScoring";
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
import type { CheckCounts } from "./table";
import {
  prepareWholeNoteCheck,
  runWholeNoteCheck,
  type WholeNoteCheckEndStatus,
  type WholeNoteCheckPath,
  wholeNoteCheckPathOf,
} from "./wholeNoteCheck";

const CANCEL_GRACE_MS = 10_000;
const WRITE_CONCURRENCY = 200;
const REPLY_PREVIEW_CHARS = 300;
const PACKAGE_JSON_PATH = fileURLToPath(new URL("../../package.json", import.meta.url));
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function readCurrentAppVersion(): string {
  try {
    const parsed = JSON.parse(readFileSync(PACKAGE_JSON_PATH, "utf8")) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.trim()) return parsed.version.trim();
  } catch {
    // Fall back when package.json is unavailable.
  }
  return "0.0.0-unknown";
}

export interface PreparedLargeLibraryManifest {
  readonly schemaVersion: 1;
  readonly seed: number;
  readonly libraryHash: string;
  readonly appVersion: string;
  readonly documentCount: number;
  readonly folderCount: number;
  readonly createdAt: string;
}

export type PreparedReuseReason =
  | "matched"
  | "missing"
  | "hash-changed"
  | "version-changed"
  | "invalid";

export interface LargeLibrarySetupMetrics {
  readonly reused: boolean;
  readonly reuseReason: PreparedReuseReason;
  readonly kept: boolean;
  readonly preparedDir: string;
  readonly seed: number;
  readonly libraryHash: string;
  readonly appVersion: string;
  readonly documentCount: number;
  readonly englishCount: number;
  readonly chineseCount: number;
  readonly folderCount: number;
  readonly writeFilesMs: number | null;
  readonly addAndIndexMs: number | null;
  readonly copyToRunMs: number;
  readonly totalSetupMs: number;
  readonly preparedFolderBytes: number;
}

export interface LargeLibraryCheckAfterResult {
  readonly repeat: number;
  readonly requestId: LargeLibraryRequestId;
  readonly lang: PromptLang;
  readonly label: string;
  readonly checkPath: WholeNoteCheckPath;
  readonly endStatus: WholeNoteCheckEndStatus;
  readonly endDetail: string | null;
  readonly firstMarkMs: number | null;
  readonly totalMs: number;
  readonly sentencesTotal: number;
  readonly sentencesWithSource: number;
  readonly checkCounts: CheckCounts | null;
  readonly errors: readonly string[];
}

export interface LargeLibraryRunResult {
  readonly repeat: number;
  readonly arm: "note" | "standalone";
  readonly requestId: LargeLibraryRequestId;
  readonly kind: LargeLibraryRequestKind;
  readonly lang: PromptLang;
  readonly label: string;
  readonly prompt: string;
  readonly failed: boolean;
  readonly sendToProgramStartMs: number | null;
  readonly firstTextMs: number | null;
  readonly totalMs: number | null;
  readonly modelTurns: number;
  readonly toolCallsCount: number;
  readonly filesOpenedCount: number;
  readonly openedDocuments: readonly string[];
  readonly score: LargeLibraryRequestScore | null;
  readonly replyLeaks: ReplyLeakReport | null;
  readonly replyPreview: string;
  readonly reply: string;
  readonly profile: RequestProfile;
  readonly errors: readonly string[];
}

export interface LargeLibraryReport {
  readonly program: LiveProgramId;
  readonly title: string;
  readonly host: "source" | "app";
  readonly dryRun: boolean;
  readonly conversationFiles: boolean;
  readonly checkAfter: boolean;
  readonly standaloneSupported: boolean;
  readonly mode: LiveConversationMode | null;
  readonly model: string | null;
  readonly repeats: number;
  readonly langs: readonly PromptLang[];
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly setup: LargeLibrarySetupMetrics;
  readonly results: readonly LargeLibraryRunResult[];
  readonly checkAfterResults: readonly LargeLibraryCheckAfterResult[];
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

async function dirSizeBytes(dir: string): Promise<number> {
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await dirSizeBytes(full);
    } else if (entry.isFile()) {
      const info = await stat(full).catch(() => null);
      if (info) total += info.size;
    }
  }
  return total;
}

async function waitForAllDocumentsReady(
  host: LiveCoreHost,
  expectedIds: ReadonlySet<string>,
  timeoutMs: number,
): Promise<Awaited<ReturnType<LiveCoreHost["listDocuments"]>>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const docs = await host.listDocuments();
    let readyCount = 0;
    for (const doc of docs) {
      if (!expectedIds.has(doc.id)) continue;
      if (doc.status === "ready") {
        readyCount += 1;
      } else if (doc.status === "failed" || doc.status === "no-text") {
        throw new Error(`Document "${doc.name}" failed indexing (${doc.status}).`);
      }
    }
    if (readyCount === expectedIds.size) return docs;
    await delay(100);
  }
  throw new Error(
    `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for ${expectedIds.size} largeLibrary Documents to finish indexing.`,
  );
}

function chooseAllowOnce(question: NoteQuestion): NoteAnswer {
  if (question.answers.includes("once")) return "once";
  return question.answers[0] ?? "once";
}

function makeReplyPreview(reply: string): string {
  const singleLine = reply.replace(/\s+/g, " ").trim();
  if (singleLine.length <= REPLY_PREVIEW_CHARS) return singleLine;
  return `${singleLine.slice(0, REPLY_PREVIEW_CHARS - 3).trimEnd()}...`;
}

function countNoteToolCalls(
  wireEvents: readonly WireEvent[],
  traceEvents: readonly TraceEvent[],
  steps: readonly NoteStep[],
  profile: RequestProfile,
): number {
  const wireIds = new Set<string>();
  let wireAnon = 0;
  for (const ev of wireEvents) {
    if (
      ev.kind === "tool_call" ||
      ev.kind === "claude.toolResult" ||
      ev.kind === "codex.toolResult"
    ) {
      if (ev.toolCallId) wireIds.add(ev.toolCallId);
      else wireAnon += 1;
    }
  }
  const traceCount = traceEvents.filter((ev) => ev.event === "tool.end").length;
  const stepCount = steps.filter(
    (s) => s.kind === "call" || s.kind === "own" || s.kind === "libraryIndex",
  ).length;
  return Math.max(
    wireIds.size + wireAnon,
    traceCount,
    stepCount,
    profile.totals.tools + profile.totals.writes,
  );
}

type WireEventWithArgs = WireEvent & { args?: readonly string[] };

const isProbeSpawn = (ev: WireEventWithArgs): boolean => {
  const args = ev.args;
  if (!Array.isArray(args) || args.length === 0) return false;
  return (
    args.includes("--version") ||
    args.includes("-V") ||
    args[0] === "version" ||
    args[0] === "auth" ||
    args[0] === "purge"
  );
};

function measureSendToProgramStartMs(
  startedAtMs: number,
  finishedAtMs: number,
  wireEvents: readonly WireEventWithArgs[],
  profile: RequestProfile,
): number | null {
  const relevant = wireEvents
    .filter((ev) => ev.tsMs >= startedAtMs - 50 && ev.tsMs <= finishedAtMs + 50)
    .sort((a, b) => a.tsMs - b.tsMs);
  const promptEv = relevant.find(
    (ev) => ev.kind === "request:session/prompt" || ev.kind === "claude.user",
  );
  const cutoff = promptEv ? promptEv.tsMs : finishedAtMs;
  const sessionSpawns = relevant.filter(
    (ev) => ev.kind === "proc.spawn" && ev.tsMs <= cutoff && !isProbeSpawn(ev),
  );
  const spawnEv = sessionSpawns[sessionSpawns.length - 1];
  if (spawnEv) return Math.max(0, spawnEv.tsMs - startedAtMs);
  if (promptEv) return Math.max(0, promptEv.tsMs - startedAtMs);
  return profile.totals.startupMs > 0 ? profile.totals.startupMs : null;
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

export async function inspectPreparedCache(
  preparedDir: string,
  expected: {
    seed: number;
    libraryHash: string;
    appVersion: string;
    documentCount: number;
    folderCount: number;
  },
): Promise<{ valid: boolean; reason: PreparedReuseReason }> {
  const manifestPath = join(preparedDir, "manifest.json");
  if (!existsSync(manifestPath)) return { valid: false, reason: "missing" };
  let parsed: Partial<PreparedLargeLibraryManifest>;
  try {
    parsed = JSON.parse(
      await readFile(manifestPath, "utf8"),
    ) as Partial<PreparedLargeLibraryManifest>;
  } catch {
    return { valid: false, reason: "invalid" };
  }
  if (
    parsed.schemaVersion !== 1 ||
    parsed.seed !== expected.seed ||
    parsed.documentCount !== expected.documentCount ||
    parsed.folderCount !== expected.folderCount
  ) {
    return { valid: false, reason: "invalid" };
  }
  if (parsed.libraryHash !== expected.libraryHash) {
    return { valid: false, reason: "hash-changed" };
  }
  if (parsed.appVersion !== expected.appVersion) {
    return { valid: false, reason: "version-changed" };
  }
  const dataDir = join(preparedDir, "data");
  const filesDir = join(preparedDir, "files");
  if (!existsSync(dataDir) || !existsSync(filesDir)) {
    return { valid: false, reason: "invalid" };
  }
  return { valid: true, reason: "matched" };
}

async function writeLibraryFilesToDisk(
  filesRoot: string,
  fixture: LargeLibraryFixtureSet,
): Promise<Map<string, string[]>> {
  const pathsByFolder = new Map<string, string[]>();
  for (const folder of fixture.folders) {
    await mkdir(join(filesRoot, folder.name), { recursive: true });
    pathsByFolder.set(folder.name, []);
  }
  for (let start = 0; start < fixture.documents.length; start += WRITE_CONCURRENCY) {
    const slice = fixture.documents.slice(start, start + WRITE_CONCURRENCY);
    await Promise.all(
      slice.map(async (doc) => {
        const filePath = join(filesRoot, doc.folderName, doc.filename);
        await writeFile(filePath, doc.content, "utf8");
        pathsByFolder.get(doc.folderName)?.push(filePath);
      }),
    );
  }
  return pathsByFolder;
}

async function prepareOrReuseLibrary(options: {
  preparedDir: string;
  fixture: LargeLibraryFixtureSet;
  appVersion: string;
  keepData: boolean;
  timeoutMs: number;
  openHost: (opts: OpenHostOptions) => Promise<LiveCoreHost>;
}): Promise<{
  existedBefore: boolean;
  reused: boolean;
  reuseReason: PreparedReuseReason;
  writeFilesMs: number | null;
  addAndIndexMs: number | null;
  preparedFolderBytes: number;
}> {
  const { preparedDir, fixture, appVersion, timeoutMs, openHost } = options;
  const existedBefore = existsSync(join(preparedDir, "manifest.json"));
  const check = await inspectPreparedCache(preparedDir, {
    seed: fixture.seed,
    libraryHash: fixture.hash,
    appVersion,
    documentCount: fixture.documents.length,
    folderCount: fixture.folders.length,
  });

  if (check.valid) {
    const preparedFolderBytes = await dirSizeBytes(preparedDir);
    return {
      existedBefore,
      reused: true,
      reuseReason: "matched",
      writeFilesMs: null,
      addAndIndexMs: null,
      preparedFolderBytes,
    };
  }

  await rm(preparedDir, { recursive: true, force: true });
  const filesRoot = join(preparedDir, "files");
  const dataDir = join(preparedDir, "data");
  const appHome = join(preparedDir, "app-home");
  await Promise.all([
    mkdir(filesRoot, { recursive: true }),
    mkdir(dataDir, { recursive: true }),
    mkdir(appHome, { recursive: true }),
  ]);

  const writeStart = Date.now();
  const pathsByFolder = await writeLibraryFilesToDisk(filesRoot, fixture);
  const writeFilesMs = Date.now() - writeStart;

  const indexStart = Date.now();
  const host = await openHost({
    dataDir,
    appHome,
    conversationFiles: false,
  });
  try {
    const allDocIds = new Set<string>();
    for (const folder of fixture.folders) {
      const folderId = await host.createFolder(folder.name);
      const filePaths = pathsByFolder.get(folder.name) ?? [];
      const ids = await host.addDocuments(filePaths, { groupId: folderId });
      if (ids.length !== filePaths.length) {
        throw new Error(
          `addDocuments in Folder "${folder.name}" returned ${ids.length} of ${filePaths.length} Documents.`,
        );
      }
      for (const id of ids) allDocIds.add(id);
    }
    if (allDocIds.size !== fixture.documents.length) {
      throw new Error(
        `Expected ${fixture.documents.length} unique Documents, got ${allDocIds.size}.`,
      );
    }
    await waitForAllDocumentsReady(
      host,
      allDocIds,
      Math.max(timeoutMs, fixture.documents.length * 150),
    );
  } finally {
    await host.close().catch(() => {});
  }
  const addAndIndexMs = Date.now() - indexStart;

  // Strip ephemeral per-launch files so the prepared folder keeps only clean Library state.
  await Promise.all([
    rm(join(dataDir, "agentShim.cjs"), { force: true }),
    rm(join(dataDir, "request-traces"), { recursive: true, force: true }),
    rm(join(dataDir, "conversations"), { recursive: true, force: true }),
    rm(join(dataDir, "tmp"), { recursive: true, force: true }),
  ]);

  const manifest: PreparedLargeLibraryManifest = {
    schemaVersion: 1,
    seed: fixture.seed,
    libraryHash: fixture.hash,
    appVersion,
    documentCount: fixture.documents.length,
    folderCount: fixture.folders.length,
    createdAt: new Date().toISOString(),
  };
  const tmpManifest = join(preparedDir, `manifest.${process.pid}.tmp`);
  await writeFile(tmpManifest, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  await rename(tmpManifest, join(preparedDir, "manifest.json"));

  const preparedFolderBytes = await dirSizeBytes(preparedDir);
  return {
    existedBefore,
    reused: false,
    reuseReason: check.reason,
    writeFilesMs,
    addAndIndexMs,
    preparedFolderBytes,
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

interface NoteTurnRun {
  settled: NoteTurnEvent | null;
  startedAtMs: number;
  finishedAtMs: number;
  firstWordsMs: number | null;
  firstDraftMs: number | null;
  landedResultMs: number | null;
  wireEvents: WireEvent[];
  traceEvents: TraceEvent[];
  modelUsed: string | null;
  errors: string[];
}

async function executeNoteTurn(options: {
  host: LiveCoreHost;
  runDataDir: string;
  wireOut: string;
  programId: LiveProgramId;
  mindId: string;
  prompt: string;
  mode?: LiveConversationMode;
  model?: string;
  timeoutMs: number;
}): Promise<NoteTurnRun> {
  const { host, runDataDir, wireOut, programId, mindId, prompt, timeoutMs } = options;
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
    if (matched) {
      requestModel = matched.value;
      modelUsed = matched.value;
    } else {
      modelUsed = modelInfo.chosenModel ?? modelInfo.models[0]?.value ?? null;
    }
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
  const [allWire, traceEvents] = await Promise.all([
    readJsonl<WireEvent>(wireOut),
    readTraceForTurn(runDataDir, activeConversationId, activeTurnId),
  ]);
  const wireEvents = allWire
    .slice(wireStartIdx)
    .filter((ev) => ev.mode === "note" && ev.tsMs <= finishedAtMs + 50);

  const reply = settled?.reply ?? "";
  const wireError = detectWireProgramError({
    wireEvents,
    reply,
    programId,
  });
  if (wireError) {
    errors.push(formatProgramError(wireError));
  } else if (settled && settled.state !== "landed") {
    errors.push(`state=${settled.state}${settled.problem ? ` (${settled.problem})` : ""}`);
  } else if (errors.length === 0 && reply.trim().length === 0) {
    errors.push("Note turn produced empty reply");
  }

  return {
    settled,
    startedAtMs,
    finishedAtMs,
    firstWordsMs,
    firstDraftMs,
    landedResultMs,
    wireEvents,
    traceEvents,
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
  let resolveClose: () => void = () => {};
  const closePromise = new Promise<void>((resolve) => {
    resolveClose = resolve;
  });
  child.on("close", (code, signal) => {
    resolveClose();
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
              } else entry.resolve((parsed.result ?? {}) as Record<string, unknown>);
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
      await waitWithTimeout(closePromise, 200);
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

async function runCheckAfterRequest(options: {
  repeat: number;
  request: LargeLibraryRequestSpec;
  reply: string;
  host: LiveCoreHost;
  mindId: string;
  runDataDir: string;
  programId: LiveProgramId;
  sealedCheck: boolean;
  mode?: LiveConversationMode;
  model?: string;
  timeoutMs: number;
}): Promise<LargeLibraryCheckAfterResult> {
  const { repeat, request, reply, host, mindId, runDataDir, programId, sealedCheck, timeoutMs } =
    options;
  const checkPath = wholeNoteCheckPathOf(sealedCheck);
  if (!reply.trim()) {
    return {
      repeat,
      requestId: request.id,
      lang: request.lang,
      label: request.label,
      checkPath,
      endStatus: "failed",
      endDetail: "Skipped Check: Request 2 reply was empty or failed.",
      firstMarkMs: null,
      totalMs: 0,
      sentencesTotal: 0,
      sentencesWithSource: 0,
      checkCounts: null,
      errors: ["Skipped Check: Request 2 reply was empty or failed."],
    };
  }

  // Accept any applied proposals first, then write Request 2's reply into the Note so the Check
  // evaluates the exact answer.
  let baseSnap = await host.readMindSnapshot(mindId);
  if (baseSnap) {
    const acceptUpdate = buildAcceptProposalsUpdate(baseSnap);
    if (acceptUpdate) {
      await host.applyMindUpdate(mindId, acceptUpdate);
      baseSnap = await host.readMindSnapshot(mindId);
    }
  }
  await host.applyMindUpdate(mindId, buildSeedNoteUpdate(reply, baseSnap));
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
    return {
      repeat,
      requestId: request.id,
      lang: request.lang,
      label: request.label,
      checkPath,
      endStatus: "failed",
      endDetail: "Written Request 2 reply produced 0 checkable sentences in the Note.",
      firstMarkMs: null,
      totalMs: 0,
      sentencesTotal: 0,
      sentencesWithSource: 0,
      checkCounts: null,
      errors: ["Written Request 2 reply produced 0 checkable sentences in the Note."],
    };
  }

  const checkSetup = await prepareWholeNoteCheck({
    host,
    mindId,
    programId,
    sealedCheck,
    ...(options.mode ? { mode: options.mode } : {}),
    ...(options.model ? { model: options.model } : {}),
  });

  const sinceIso = new Date().toISOString();
  const t0 = Date.now();
  const markTracker = await startMarkLandingTracker(host, mindId, t0, 0);
  let outcome: Awaited<ReturnType<typeof runWholeNoteCheck>>;
  try {
    outcome = await runWholeNoteCheck({
      host,
      mindId,
      programId,
      sealedCheck,
      setup: checkSetup,
      ...(options.mode ? { mode: options.mode } : {}),
      ...(options.model ? { model: options.model } : {}),
      timeoutMs,
    });
  } finally {
    await markTracker.stop();
  }

  const totalMs = Math.max(0, Date.now() - t0);
  await delay(100);
  const traceMetrics = await readCheckTraceMetrics(runDataDir, sinceIso, t0);
  const markTiming = markTracker.summary(totalMs, traceMetrics.reportCheckEndMs);
  const finalSnap = await host.readMindSnapshot(mindId);
  const allDocs = await host.listDocuments();
  const inspected = finalSnap ? inspectNoteSnapshot(finalSnap, allDocs, null) : null;
  const checkCounts = inspected?.checkCounts ?? null;
  const sentencesTotal = checkCounts?.total ?? readable;
  const sentencesWithSource = checkCounts?.supported ?? 0;

  return {
    repeat,
    requestId: request.id,
    lang: request.lang,
    label: request.label,
    checkPath,
    endStatus: outcome.endStatus,
    endDetail: outcome.endDetail,
    firstMarkMs: markTiming.firstMarkMs,
    totalMs: markTiming.totalMs,
    sentencesTotal,
    sentencesWithSource,
    checkCounts,
    errors: outcome.errors,
  };
}

export async function runLargeLibrary(options: {
  spec: ProgramSpec;
  programId: LiveProgramId;
  programTitle: string;
  hostKind: "source" | "app";
  dryRun: boolean;
  conversationFiles: boolean;
  checkAfter: boolean;
  keepData: boolean;
  baseDataDir: string;
  repeats: number;
  langs: readonly PromptLang[];
  mode?: LiveConversationMode;
  model?: string;
  seed?: number;
  docsPerFolder?: number;
  appVersion?: string;
  timeoutMs: number;
  startedAt: string;
  workspaceDir: string;
  tapShim: string;
  wireOut: string;
  repliesFile?: string;
  openHost: (opts: OpenHostOptions) => Promise<LiveCoreHost>;
}): Promise<LargeLibraryReport> {
  const {
    spec,
    programId,
    programTitle,
    hostKind,
    dryRun,
    conversationFiles,
    checkAfter,
    keepData,
    baseDataDir,
    repeats,
    langs,
    timeoutMs,
    workspaceDir,
    tapShim,
    wireOut,
    repliesFile,
  } = options;
  const seed = options.seed ?? DEFAULT_LARGE_LIBRARY_SEED;
  const appVersion = options.appVersion ?? readCurrentAppVersion();
  const fixture = buildLargeLibrarySet(
    seed,
    options.docsPerFolder !== undefined ? { docsPerFolder: options.docsPerFolder } : undefined,
  );
  const selectedRequests = fixture.requests.filter((r) => langs.includes(r.lang));
  const standaloneSupported = spec.id === "custom-acp" || spec.acpArgs.length > 0;
  const standaloneArgs: readonly string[] = spec.id === "custom-acp" ? [] : spec.acpArgs;
  const knownFilenames = fixture.documents.map((d) => d.filename);

  const preparedDir = join(baseDataDir, "large-library-prepared");
  const setupStart = Date.now();
  const prep = await prepareOrReuseLibrary({
    preparedDir,
    fixture,
    appVersion,
    keepData,
    timeoutMs,
    openHost: options.openHost,
  });

  const keepPrepared = keepData || prep.existedBefore;
  const results: LargeLibraryRunResult[] = [];
  const checkAfterResults: LargeLibraryCheckAfterResult[] = [];
  let modelUsed: string | null = options.model ?? null;
  let copyToRunMs = 0;

  try {
    const preparedDataDir = join(preparedDir, "data");
    const preparedFilesDir = join(preparedDir, "files");

    for (let repeat = 1; repeat <= repeats; repeat += 1) {
      const runDataDir = join(workspaceDir, `note-data-r${repeat}`);
      const runAppHome = join(workspaceDir, `note-app-home-r${repeat}`);
      const copyStart = Date.now();
      await cp(preparedDataDir, runDataDir, { recursive: true });
      await mkdir(runAppHome, { recursive: true });
      copyToRunMs += Date.now() - copyStart;

      const host = await options.openHost({
        dataDir: runDataDir,
        appHome: runAppHome,
        conversationFiles,
      });
      try {
        const allDocs = await host.listDocuments();
        if (allDocs.length !== fixture.documents.length) {
          throw new Error(
            `Prepared data folder held ${allDocs.length} Documents, expected ${fixture.documents.length}.`,
          );
        }
        const docNameById = new Map(allDocs.map((d) => [d.id, d.name]));

        for (const req of selectedRequests) {
          await prepareHostProgram(
            host,
            req.lang,
            programId,
            programId === "custom-acp" ? tapShim : undefined,
          );
          const mindId = await host.createMind(
            req.lang === "zh" ? `大型文库检索 · ${req.id}` : `Large Library Search — ${req.id}`,
            null,
          );
          const turn = await executeNoteTurn({
            host,
            runDataDir,
            wireOut,
            programId,
            mindId,
            prompt: req.prompt,
            ...(options.mode ? { mode: options.mode } : {}),
            ...(options.model ? { model: options.model } : {}),
            timeoutMs,
          });
          if (turn.modelUsed) modelUsed = turn.modelUsed;
          const reply = turn.settled?.reply ?? "";
          const failed = turn.errors.length > 0;
          const openedDocuments = extractOpenedDocumentsFromSteps(
            turn.settled?.steps ?? [],
            docNameById,
          );
          const score = failed ? null : scoreLargeLibraryReply({ reply, request: req });
          const replyLeaks = findReplyLeaks(reply);
          const profile = buildRequestProfile({
            repeat,
            mode: "note",
            lang: req.lang,
            shape: `largeLibrary-${req.id}`,
            label: req.label,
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
          const toolCallsCount = countNoteToolCalls(
            turn.wireEvents,
            turn.traceEvents,
            turn.settled?.steps ?? [],
            profile,
          );
          const sendToProgramStartMs = measureSendToProgramStartMs(
            turn.startedAtMs,
            turn.finishedAtMs,
            turn.wireEvents,
            profile,
          );

          await appendReplyLog(repliesFile, {
            repeat,
            mode: "note",
            lang: req.lang,
            shape: `largeLibrary-${req.id}`,
            label: req.label,
            prompt: req.prompt,
            reply,
            noteText: null,
            errors: turn.errors,
          });

          results.push({
            repeat,
            arm: "note",
            requestId: req.id,
            kind: req.kind,
            lang: req.lang,
            label: req.label,
            prompt: req.prompt,
            failed,
            sendToProgramStartMs: failed ? null : sendToProgramStartMs,
            firstTextMs: failed ? null : (profile.resultOnScreenMs ?? profile.firstWordsMs),
            totalMs: failed ? null : profile.totalMs,
            modelTurns: profile.totals.modelTurns,
            toolCallsCount,
            filesOpenedCount: openedDocuments.length,
            openedDocuments,
            score,
            replyLeaks,
            replyPreview: makeReplyPreview(reply),
            reply,
            profile,
            errors: turn.errors,
          });

          if (checkAfter && req.runCheckAfter === true) {
            const checkRes = await runCheckAfterRequest({
              repeat,
              request: req,
              reply: failed ? "" : reply,
              host,
              mindId,
              runDataDir,
              programId,
              sealedCheck: Boolean(spec.sealedCheck),
              ...(options.mode ? { mode: options.mode } : {}),
              ...(options.model ? { model: options.model } : {}),
              timeoutMs,
            });
            checkAfterResults.push(checkRes);
          }
        }
      } finally {
        await host.close().catch(() => {});
      }

      if (standaloneSupported) {
        const standaloneCwd = join(workspaceDir, `standalone-files-r${repeat}`);
        await cp(preparedFilesDir, standaloneCwd, { recursive: true });
        for (const req of selectedRequests) {
          const turn = await executeStandaloneTurn({
            programId,
            ...(options.model ? { model: options.model } : {}),
            tapCommand: tapShim,
            acpArgs: standaloneArgs,
            cwd: standaloneCwd,
            wireOut,
            prompt: req.prompt,
            timeoutMs,
          });
          const failed = turn.errors.length > 0;
          const openedDocuments = extractOpenedLargeLibraryDocs(turn.toolCalls, knownFilenames);
          const score = failed ? null : scoreLargeLibraryReply({ reply: turn.reply, request: req });
          const profile = buildRequestProfile({
            repeat,
            mode: "standalone",
            lang: req.lang,
            shape: `largeLibrary-${req.id}`,
            label: req.label,
            startedAtMs: turn.startedAtMs,
            finishedAtMs: turn.finishedAtMs,
            firstWordsMs: turn.firstWordsMs,
            wireEvents: turn.wireEvents,
            traceEvents: [],
            noteSummary: "—",
            checkCounts: null,
            errors: [...turn.errors],
          });
          const toolCallsCount = Math.max(turn.toolCalls.length, profile.totals.tools);

          await appendReplyLog(repliesFile, {
            repeat,
            mode: "standalone",
            lang: req.lang,
            shape: `largeLibrary-${req.id}`,
            label: req.label,
            prompt: req.prompt,
            reply: turn.reply,
            noteText: null,
            errors: turn.errors,
          });

          results.push({
            repeat,
            arm: "standalone",
            requestId: req.id,
            kind: req.kind,
            lang: req.lang,
            label: req.label,
            prompt: req.prompt,
            failed,
            sendToProgramStartMs: null,
            firstTextMs: failed ? null : (profile.resultOnScreenMs ?? profile.firstWordsMs),
            totalMs: failed ? null : profile.totalMs,
            modelTurns: profile.totals.modelTurns,
            toolCallsCount,
            filesOpenedCount: openedDocuments.length,
            openedDocuments,
            score,
            replyLeaks: null,
            replyPreview: makeReplyPreview(turn.reply),
            reply: turn.reply,
            profile,
            errors: turn.errors,
          });
        }
      }
    }
  } finally {
    if (!keepPrepared) {
      await rm(preparedDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  const totalSetupMs =
    (prep.writeFilesMs ?? 0) + (prep.addAndIndexMs ?? 0) + copyToRunMs ||
    Math.max(0, Date.now() - setupStart);

  return {
    program: programId,
    title: programTitle,
    host: hostKind,
    dryRun,
    conversationFiles,
    checkAfter,
    standaloneSupported,
    mode: options.mode ?? null,
    model: modelUsed,
    repeats,
    langs: [...langs],
    startedAt: options.startedAt,
    finishedAt: new Date().toISOString(),
    setup: {
      reused: prep.reused,
      reuseReason: prep.reuseReason,
      kept: keepPrepared,
      preparedDir,
      seed,
      libraryHash: fixture.hash,
      appVersion,
      documentCount: fixture.documents.length,
      englishCount: fixture.documents.filter((d) => d.lang === "en").length,
      chineseCount: fixture.documents.filter((d) => d.lang === "zh").length,
      folderCount: fixture.folders.length,
      writeFilesMs: prep.writeFilesMs,
      addAndIndexMs: prep.addAndIndexMs,
      copyToRunMs,
      totalSetupMs,
      preparedFolderBytes: prep.preparedFolderBytes,
    },
    results,
    checkAfterResults,
  };
}

const fmtSec = (ms: number | null | undefined): string =>
  ms === null || ms === undefined ? "—" : (ms / 1000).toFixed(2);

const fmtBytes = (bytes: number): string => {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB (${bytes} B)`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB (${bytes} B)`;
  return `${bytes} B`;
};

const esc = (text: string): string => text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

function formatScoreCell(row: LargeLibraryRunResult | undefined): string {
  if (!row) return "—";
  if (row.failed || !row.score) return "failed";
  const s = row.score;
  const tag = s.passed ? "PASS" : "FAIL";
  const wrongPart =
    s.nearWrongFiguresFound.length > 0
      ? ` · wrong:${s.nearWrongFiguresFound.join(",")}`
      : " · wrong:0";
  return `${tag} (facts:${s.factsMatched}/${s.factsTotal} · docs:${s.documentsMatched}/${s.documentsTotal}${wrongPart})`;
}

function formatLeakCell(leaks: ReplyLeakReport | null): string {
  if (!leaks) return "—";
  if (!leaks.hasLeak) return "none";
  const parts: string[] = [];
  if (leaks.paths.length > 0) parts.push(`path:${leaks.paths.slice(0, 2).join(", ")}`);
  if (leaks.links.length > 0) parts.push(`link:${leaks.links.slice(0, 2).join(", ")}`);
  if (leaks.toolNames.length > 0) parts.push(`tool:${leaks.toolNames.slice(0, 2).join(", ")}`);
  return parts.join("; ");
}

export function renderLargeLibraryMarkdown(report: LargeLibraryReport): string {
  const s = report.setup;
  const docCountLabel = s.documentCount.toLocaleString("en-US");
  const lines: string[] = [
    `# Large-Library Live Profile (${docCountLabel} Documents) — ${report.title} (\`${report.program}\`)`,
    "",
    `- Host: \`${report.host}\`${report.dryRun ? " (`--dry-run`)" : ""} · Conversation files: ${report.conversationFiles ? "on (`--conversation-files`)" : "off (reading Tools)"} · Check after request 2: ${report.checkAfter ? "on (`--check-after`)" : "off"}`,
    ...(report.model ? [`- Model: \`${report.model}\``] : []),
    ...(report.mode ? [`- Mode: \`--mode ${report.mode}\` (Note arm only)`] : []),
    `- Arms: ${report.standaloneSupported ? "Note conversation vs program alone" : "Note conversation only (program has no standalone ACP)"} · Languages: ${report.langs.join(", ")} · Repeats: ${report.repeats}`,
    `- Started: ${report.startedAt}`,
    `- Finished: ${report.finishedAt}`,
    "",
    "## Summary: Note vs Alone",
    "",
    "| Repeat | Request | Note score | Alone score | Note Send->Start (s) | Note 1st text (s) | Alone 1st text (s) | Note total (s) | Alone total (s) | Note tools / files | Alone tools / files | Note leaks | Errors |",
    "| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- | --- |",
  ];

  // Pair Note and Alone rows by (repeat, requestId) preserving request order.
  const seenPairs = new Set<string>();
  const pairOrder: { repeat: number; requestId: LargeLibraryRequestId; label: string }[] = [];
  for (const row of report.results) {
    const key = `${row.repeat}:${row.requestId}`;
    if (!seenPairs.has(key)) {
      seenPairs.add(key);
      pairOrder.push({ repeat: row.repeat, requestId: row.requestId, label: row.label });
    }
  }
  for (const pair of pairOrder) {
    const note = report.results.find(
      (r) => r.repeat === pair.repeat && r.requestId === pair.requestId && r.arm === "note",
    );
    const alone = report.results.find(
      (r) => r.repeat === pair.repeat && r.requestId === pair.requestId && r.arm === "standalone",
    );
    const errs: string[] = [];
    if (note && note.errors.length > 0) errs.push(`Note: ${note.errors.join("; ")}`);
    if (alone && alone.errors.length > 0) errs.push(`Alone: ${alone.errors.join("; ")}`);
    lines.push(
      `| R${pair.repeat} | ${esc(pair.label)} | ${esc(formatScoreCell(note))} | ${esc(formatScoreCell(alone))} | ${fmtSec(note?.sendToProgramStartMs)} | ${fmtSec(note?.firstTextMs)} | ${fmtSec(alone?.firstTextMs)} | ${fmtSec(note?.totalMs)} | ${fmtSec(alone?.totalMs)} | ${note ? `${note.toolCallsCount} / ${note.filesOpenedCount}` : "—"} | ${alone ? `${alone.toolCallsCount} / ${alone.filesOpenedCount}` : "—"} | ${esc(formatLeakCell(note?.replyLeaks ?? null))} | ${esc(errs.length > 0 ? errs.join(" | ") : "none")} |`,
    );
  }

  lines.push(
    "",
    `## Setup (${docCountLabel} Documents)`,
    "",
    `- Reused prepared data folder: **${s.reused ? "yes" : "no"}** (${s.reuseReason})${s.kept ? " · kept on disk" : " · cleaned after run"}`,
    `- Library: ${s.documentCount} Documents (${s.englishCount} English, ${s.chineseCount} Simplified Chinese) in ${s.folderCount} Folders · seed \`${s.seed}\``,
    `- Set hash: \`${s.libraryHash}\` · App version: \`${s.appVersion}\``,
    `- Write ${docCountLabel} files: ${s.writeFilesMs === null ? "reused" : `${fmtSec(s.writeFilesMs)} s`} · Add & read ${docCountLabel} Documents: ${s.addAndIndexMs === null ? "reused" : `${fmtSec(s.addAndIndexMs)} s`} · Copy prepared data to run: ${fmtSec(s.copyToRunMs)} s · Total setup: ${fmtSec(s.totalSetupMs)} s`,
    `- Prepared folder size: ${fmtBytes(s.preparedFolderBytes)}`,
    "",
    "## Per-request and arm details",
    "",
    "| Repeat | Arm | Lang | Request | Score | Send->Start (s) | First text (s) | Total (s) | Tool calls | Files opened | Reply leaks | Reply (first 300 chars) | Errors |",
    "| ---: | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |",
  );

  for (const row of report.results) {
    lines.push(
      `| R${row.repeat} | ${row.arm === "note" ? "Note" : "Alone"} | ${row.lang.toUpperCase()} | ${esc(row.label)} | ${esc(formatScoreCell(row))} | ${row.arm === "note" ? fmtSec(row.sendToProgramStartMs) : "—"} | ${fmtSec(row.firstTextMs)} | ${fmtSec(row.totalMs)} | ${row.toolCallsCount} | ${row.filesOpenedCount} | ${esc(row.arm === "note" ? formatLeakCell(row.replyLeaks) : "—")} | ${esc(row.replyPreview || "—")} | ${esc(row.errors.length > 0 ? row.errors.join("; ") : "none")} |`,
    );
  }

  if (report.checkAfterResults.length > 0) {
    lines.push(
      "",
      "## Check after Request 2 (Note arm)",
      "",
      "| Repeat | Lang | Request | Check path | Status | First marks (s) | Total (s) | Sentences with source | Breakdown | Errors |",
      "| ---: | --- | --- | --- | --- | ---: | ---: | ---: | --- | --- |",
    );
    for (const c of report.checkAfterResults) {
      const breakdown = c.checkCounts
        ? `sup:${c.checkCounts.supported} con:${c.checkCounts.contradicted} unsup:${c.checkCounts.unsupported} notFound:${c.checkCounts.notFound} needLook:${c.checkCounts.needLook} notChecked:${c.checkCounts.notChecked}`
        : "—";
      lines.push(
        `| R${c.repeat} | ${c.lang.toUpperCase()} | ${esc(c.label)} | ${c.checkPath} | ${c.endStatus} | ${fmtSec(c.firstMarkMs)} | ${fmtSec(c.totalMs)} | ${c.sentencesWithSource} / ${c.sentencesTotal} | ${breakdown} | ${esc(c.errors.length > 0 ? c.errors.join("; ") : "none")} |`,
      );
    }
  }

  lines.push(...renderPerRequestStretchTablesMarkdown(report.results.map((r) => r.profile)));
  return `${lines.join("\n")}\n`;
}
