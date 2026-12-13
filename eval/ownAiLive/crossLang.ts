/**
 * `cross-lang` live-eval runner and reporter (#4199):
 *
 * Builds a bilingual Library of N Documents once per size (half English, half Chinese, with 10
 * Chinese needles for English questions and 10 English needles for Chinese questions), asks each
 * question as its own Note conversation request, and records per-question latency, model turns,
 * search calls, `languages`/`note` hints (absent on `main`), citations, fact accuracy, and reply
 * language.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentClientId, NoteTurnEvent } from "../../src/core/api";
import { detectLanguage } from "../../src/core/documents/textLanguage";
import { CANCEL_GRACE_MS, chooseAllowOnce, delay, waitWithTimeout } from "./checkOne";
import {
  buildBilingualLibraryDocs,
  type CrossLangDirection,
  type CrossLangQuestion,
  questionsForDirection,
  sharedFiguresBetween,
} from "./crossLangFixtures";
import type { LiveProgramId, PromptLang } from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  toNoteMode,
} from "./hostTypes";
import { buildRequestProfile, type TraceEvent, type WireEvent } from "./stretches";

const WRITE_CONCURRENCY = 200;
const ADD_BATCH_SIZE = 500;
const CJK_HAN_RE = /\p{Script=Han}/gu;
const LATIN_WORD_RE = /\p{Script=Latin}+/gu;

export interface CrossLangSearchCall {
  readonly query: string;
  readonly queryLanguage: "Chinese" | "English" | "other";
  readonly matchedDocuments: number;
  readonly languages: string | null;
  readonly note: string | null;
}

export type CrossLangOutcome = "found-and-cited" | "found-no-cite" | "not-found";

export interface CrossLangQuestionResult {
  readonly docCount: number;
  readonly id: string;
  readonly index: number;
  readonly direction: CrossLangDirection;
  readonly lang: PromptLang;
  readonly needleLang: "Chinese" | "English";
  readonly needleFilename: string;
  readonly sharesFigureWithNeedle: boolean;
  readonly sharedFigures: readonly string[];
  readonly wallSec: number;
  readonly modelTurns: number;
  readonly searchCalls: readonly CrossLangSearchCall[];
  readonly searchedOtherLanguage: boolean;
  readonly laterSearchInOtherLanguage: boolean;
  readonly citedNeedle: boolean;
  readonly citedDocuments: readonly string[];
  readonly statedFact: boolean;
  readonly replyLanguage: string;
  readonly outcome: CrossLangOutcome;
  readonly replyPreview: string;
  readonly errors: readonly string[];
}

export interface CrossLangLibraryBuildResult {
  readonly docCount: number;
  readonly englishDocs: number;
  readonly chineseDocs: number;
  readonly needleDocs: number;
  readonly writeFilesSec: number;
  readonly addAndIndexSec: number;
  readonly totalBuildSec: number;
}

export interface CrossLangDirectionTotals {
  readonly docCount: number;
  readonly direction: CrossLangDirection;
  readonly questions: number;
  readonly foundAndCited: number;
  readonly foundWithoutCitation: number;
  readonly notFound: number;
  readonly laterOtherLangSearch: number;
  readonly medianSec: number;
  readonly meanTurns: number;
}

export interface CrossLangReport {
  readonly program: LiveProgramId;
  readonly title: string;
  readonly host: "source" | "app";
  readonly dryRun: boolean;
  readonly mode?: LiveConversationMode;
  readonly model?: string;
  readonly docCounts: readonly number[];
  readonly questionsPerDirection: number;
  readonly langs: readonly PromptLang[];
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly builds: readonly CrossLangLibraryBuildResult[];
  readonly totals: readonly CrossLangDirectionTotals[];
  readonly results: readonly CrossLangQuestionResult[];
}

export function classifyQueryLanguage(query: string): "Chinese" | "English" | "other" {
  const han = query.match(CJK_HAN_RE)?.length ?? 0;
  const latin = query.match(LATIN_WORD_RE)?.length ?? 0;
  if (han > 0 && han >= latin) return "Chinese";
  if (latin > 0) return "English";
  const detected = detectLanguage(query, 1);
  if (detected === "Chinese" || detected === "English") return detected;
  return "other";
}

export function classifyReplyLanguage(reply: string): string {
  const trimmed = reply.trim();
  if (!trimmed) return "empty";
  const detected = detectLanguage(trimmed, 1);
  if (detected) return detected;
  const han = trimmed.match(CJK_HAN_RE)?.length ?? 0;
  const latin = trimmed.match(LATIN_WORD_RE)?.length ?? 0;
  if (han > 0 && han >= latin) return "Chinese";
  if (latin > 0) return "English";
  return "other";
}

function unwrapSearchPayload(result: Record<string, unknown>): Record<string, unknown> {
  if (result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent as Record<string, unknown>;
  }
  const content = result.content;
  if (Array.isArray(content)) {
    const first = content[0] as { text?: unknown } | undefined;
    if (typeof first?.text === "string") {
      try {
        const parsed = JSON.parse(first.text) as unknown;
        if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
      } catch {
        // Fall through to raw result object.
      }
    }
  }
  return result;
}

/**
 * Extracts every `search` tool call from a turn's `request-traces` events, reading `languages`
 * and `note` when present (`#4199`) and returning `null` for both when absent (`main`).
 */
export function extractCrossLangSearchCalls(
  traceEvents: readonly TraceEvent[],
): CrossLangSearchCall[] {
  const starts = new Map<string, { name: string; input: Record<string, unknown> }>();
  const calls: CrossLangSearchCall[] = [];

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
      if (name !== "search") continue;
      const input = started?.input ?? {};
      const query =
        typeof input.query === "string" && input.query.trim()
          ? input.query.trim()
          : Array.isArray(input.phrases)
            ? input.phrases.map(String).join("; ")
            : "";
      const rawResult =
        data.result && typeof data.result === "object"
          ? (data.result as Record<string, unknown>)
          : {};
      const payload = unwrapSearchPayload(rawResult);
      const matchedObj =
        payload.matched && typeof payload.matched === "object"
          ? (payload.matched as Record<string, unknown>)
          : null;
      const passages = Array.isArray(payload.passages) ? payload.passages : [];
      const matchedDocuments =
        typeof matchedObj?.documents === "number"
          ? matchedObj.documents
          : new Set(
              passages
                .map((p) =>
                  p && typeof p === "object" ? (p as { documentId?: unknown }).documentId : null,
                )
                .filter((v): v is string => typeof v === "string"),
            ).size;
      const languages =
        typeof payload.languages === "string" && payload.languages.trim()
          ? payload.languages.trim()
          : null;
      const note =
        typeof payload.note === "string" && payload.note.trim() ? payload.note.trim() : null;
      calls.push({
        query,
        queryLanguage: classifyQueryLanguage(query),
        matchedDocuments,
        languages,
        note,
      });
    }
  }

  return calls;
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

async function writeFilesBatched(
  dir: string,
  docs: readonly { filename: string; content: string }[],
): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  const paths = new Array<string>(docs.length);
  for (let start = 0; start < docs.length; start += WRITE_CONCURRENCY) {
    const slice = docs.slice(start, start + WRITE_CONCURRENCY);
    await Promise.all(
      slice.map(async (doc, offset) => {
        const filePath = join(dir, doc.filename);
        await writeFile(filePath, doc.content, "utf8");
        paths[start + offset] = filePath;
      }),
    );
  }
  return paths;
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
        throw new Error(`Document "${doc.name}" failed indexing (${doc.status})`);
      }
    }
    if (readyCount === expectedIds.size) return docs;
    await delay(100);
  }
  throw new Error(
    `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for ${expectedIds.size} Documents to finish indexing.`,
  );
}

async function runSingleQuestion(options: {
  host: LiveCoreHost;
  runDataDir: string;
  wireOut: string;
  docCount: number;
  mindId: string;
  pairingId: string;
  question: CrossLangQuestion;
  needleDocumentId: string;
  noteMode?: ReturnType<typeof toNoteMode>;
  requestModel?: string;
  timeoutMs: number;
}): Promise<CrossLangQuestionResult> {
  const {
    host,
    runDataDir,
    wireOut,
    docCount,
    mindId,
    pairingId,
    question,
    needleDocumentId,
    noteMode,
    requestModel,
    timeoutMs,
  } = options;

  const errors: string[] = [];
  const answeredIds = new Set<string>();
  const buffered: NoteTurnEvent[] = [];
  let activeConversationId: string | null = null;
  let activeTurnId: string | null = null;
  let firstWordsMs: number | null = null;
  let finalEvent: NoteTurnEvent | null = null;
  let resolveDone!: (ev: NoteTurnEvent) => void;
  const donePromise = new Promise<NoteTurnEvent>((resolve) => {
    resolveDone = resolve;
  });

  const startedAtMs = Date.now();
  const answerQuestions = (ev: NoteTurnEvent) => {
    for (const q of ev.questions) {
      if (answeredIds.has(q.id)) continue;
      answeredIds.add(q.id);
      const chosen = chooseAllowOnce(q);
      void host.answerInNote(ev.conversationId, q.id, chosen).catch((err) => {
        errors.push(`answerInNote: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
  };
  const processEv = (ev: NoteTurnEvent) => {
    if (ev.turnId !== activeTurnId) return;
    if (firstWordsMs === null && ev.reply.trim().length > 0) {
      firstWordsMs = Date.now() - startedAtMs;
    }
    answerQuestions(ev);
    if (ev.state !== "working") {
      finalEvent = ev;
      resolveDone(ev);
    }
  };

  const unsub = await host.onNoteTurn((ev) => {
    if (!activeTurnId) {
      if (!activeConversationId || ev.conversationId === activeConversationId) {
        answerQuestions(ev);
      }
      buffered.push(ev);
      return;
    }
    processEv(ev);
  });

  try {
    const asked = await host.askInNote({
      mindId,
      words: question.prompt,
      pairingId,
      conversationId: null,
      ...(noteMode !== undefined && { mode: noteMode }),
      ...(requestModel && { model: requestModel }),
    });
    if (asked.kind !== "started") {
      errors.push(`askInNote=${asked.kind}`);
    } else {
      activeConversationId = asked.conversationId;
      activeTurnId = asked.turnId;
      for (const ev of buffered) processEv(ev);
      buffered.length = 0;
      const nowEv = await host.noteTurnNow(asked.conversationId);
      if (nowEv) processEv(nowEv);
      const waited = await waitWithTimeout(donePromise, timeoutMs);
      if (waited.status === "timeout") {
        errors.push(`Timed out after ${Math.round(timeoutMs / 1000)}s`);
        await host.stopInNote(asked.conversationId).catch(() => undefined);
        await waitWithTimeout(donePromise, CANCEL_GRACE_MS);
      } else {
        finalEvent = waited.value;
        if (waited.value.state !== "landed") {
          errors.push(
            `state=${waited.value.state}${waited.value.problem ? ` (${waited.value.problem})` : ""}`,
          );
        } else if (waited.value.problem) {
          errors.push(`problem=${waited.value.problem}`);
        }
      }
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  } finally {
    unsub();
  }

  const finishedAtMs = Date.now();
  await delay(60);

  const traceEvents =
    activeConversationId && activeTurnId
      ? await readJsonl<TraceEvent>(
          join(runDataDir, "request-traces", activeConversationId, `${activeTurnId}.jsonl`),
        )
      : [];
  const wireEvents = await readJsonl<WireEvent>(wireOut);
  const profile = buildRequestProfile({
    repeat: 1,
    mode: "note",
    lang: question.lang,
    shape: "cross-lang",
    label: question.id,
    startedAtMs,
    finishedAtMs,
    firstWordsMs,
    wireEvents,
    traceEvents,
    noteSummary: "—",
    checkCounts: null,
    errors: [...errors],
  });

  const searchCalls = extractCrossLangSearchCalls(traceEvents);
  const searchedOtherLanguage = searchCalls.some(
    (call) => call.queryLanguage === question.needleLang,
  );
  const laterSearchInOtherLanguage = searchCalls
    .slice(1)
    .some((call) => call.queryLanguage === question.needleLang);

  const settled = finalEvent as NoteTurnEvent | null;
  const replyText = (settled?.reply ?? "").trim();
  const citations = settled?.citations ?? [];
  const citedNeedle = citations.some((c) => c.citation.documentId === needleDocumentId);
  const citedDocuments = [...new Set(citations.map((c) => c.documentName))];
  const statedFact = question.factMatchers.every((re) => re.test(replyText));
  const outcome: CrossLangOutcome = statedFact
    ? citedNeedle
      ? "found-and-cited"
      : "found-no-cite"
    : "not-found";
  const sharedFigures = sharedFiguresBetween(question.prompt, question.needleContent);

  return {
    docCount,
    id: question.id,
    index: question.index,
    direction: question.direction,
    lang: question.lang,
    needleLang: question.needleLang,
    needleFilename: question.needleFilename,
    sharesFigureWithNeedle: sharedFigures.length > 0,
    sharedFigures,
    wallSec: Number(((finishedAtMs - startedAtMs) / 1000).toFixed(2)),
    modelTurns:
      profile.totals.modelTurns > 0
        ? profile.totals.modelTurns
        : Math.max(1, searchCalls.length + 1),
    searchCalls,
    searchedOtherLanguage,
    laterSearchInOtherLanguage,
    citedNeedle,
    citedDocuments,
    statedFact,
    replyLanguage: classifyReplyLanguage(replyText),
    outcome,
    replyPreview: replyText.replace(/\s+/g, " ").slice(0, 160),
    errors,
  };
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const a = sorted[mid] ?? 0;
  const b = sorted[mid - 1] ?? a;
  return sorted.length % 2 === 1 ? a : Number(((a + b) / 2).toFixed(2));
}

function computeTotals(
  docCounts: readonly number[],
  langs: readonly PromptLang[],
  results: readonly CrossLangQuestionResult[],
): CrossLangDirectionTotals[] {
  const totals: CrossLangDirectionTotals[] = [];
  for (const docCount of docCounts) {
    for (const lang of langs) {
      const direction: CrossLangDirection = lang === "en" ? "en-to-zh" : "zh-to-en";
      const rows = results.filter((r) => r.docCount === docCount && r.direction === direction);
      const turnsSum = rows.reduce((acc, r) => acc + r.modelTurns, 0);
      totals.push({
        docCount,
        direction,
        questions: rows.length,
        foundAndCited: rows.filter((r) => r.outcome === "found-and-cited").length,
        foundWithoutCitation: rows.filter((r) => r.outcome === "found-no-cite").length,
        notFound: rows.filter((r) => r.outcome === "not-found").length,
        laterOtherLangSearch: rows.filter((r) => r.laterSearchInOtherLanguage).length,
        medianSec: median(rows.map((r) => r.wallSec)),
        meanTurns: rows.length > 0 ? Number((turnsSum / rows.length).toFixed(2)) : 0,
      });
    }
  }
  return totals;
}

export async function runCrossLang(options: {
  openHost: (docCount: number) => Promise<{ host: LiveCoreHost; runDataDir: string }>;
  workspaceDir: string;
  programId: LiveProgramId;
  programTitle: string;
  hostKind: "source" | "app";
  dryRun: boolean;
  wireOut: string;
  docCounts: readonly number[];
  questionsPerDirection: number;
  langs: readonly PromptLang[];
  customAcpCommand?: string;
  mode?: LiveConversationMode;
  model?: string;
  timeoutMs: number;
}): Promise<CrossLangReport> {
  const startedAt = new Date().toISOString();
  const builds: CrossLangLibraryBuildResult[] = [];
  const results: CrossLangQuestionResult[] = [];

  for (const docCount of options.docCounts) {
    const { host, runDataDir } = await options.openHost(docCount);
    try {
      const folderId = await host.createFolder(`Cross-Language Eval (${docCount})`);
      const generated = buildBilingualLibraryDocs(docCount);
      const docsDir = join(options.workspaceDir, `cross-lang-docs-${docCount}`);

      const buildStart = Date.now();
      const paths = await writeFilesBatched(docsDir, generated);
      const afterWrite = Date.now();

      const allDocIds: string[] = [];
      for (let start = 0; start < paths.length; start += ADD_BATCH_SIZE) {
        const batch = paths.slice(start, start + ADD_BATCH_SIZE);
        const ids = await host.addDocuments(batch, { groupId: folderId });
        allDocIds.push(...ids);
      }
      const readyDocs = await waitForAllDocumentsReady(
        host,
        new Set(allDocIds),
        Math.max(options.timeoutMs, docCount * 100),
      );
      const afterIndex = Date.now();

      const docIdByName = new Map<string, string>();
      for (const doc of readyDocs) {
        docIdByName.set(doc.name, doc.id);
        docIdByName.set(doc.name.replace(/\.md$/i, ""), doc.id);
      }
      const needleDocIdByQuestionId = new Map<string, string>();
      for (const item of generated) {
        if (!item.needleQuestionId) continue;
        const base = item.filename.replace(/\.md$/i, "");
        const docId = docIdByName.get(item.filename) ?? docIdByName.get(base);
        if (docId) needleDocIdByQuestionId.set(item.needleQuestionId, docId);
      }

      builds.push({
        docCount,
        englishDocs: generated.filter((d) => d.language === "English").length,
        chineseDocs: generated.filter((d) => d.language === "Chinese").length,
        needleDocs: generated.filter((d) => d.needleQuestionId !== null).length,
        writeFilesSec: Number(((afterWrite - buildStart) / 1000).toFixed(2)),
        addAndIndexSec: Number(((afterIndex - afterWrite) / 1000).toFixed(2)),
        totalBuildSec: Number(((afterIndex - buildStart) / 1000).toFixed(2)),
      });

      await host.setAgentsEnabled(true);
      if (options.programId === "custom-acp") {
        if (!options.customAcpCommand) {
          throw new Error("custom-acp requires --command (or --dry-run).");
        }
        await host.setCustomAcpCommand(options.customAcpCommand);
      } else {
        await host.setOwnAiProgram(options.programId as unknown as AgentClientId, true);
      }

      const noteMode = options.mode ? toNoteMode(options.mode) : undefined;
      for (const lang of options.langs) {
        const title =
          lang === "en"
            ? `Cross-Language Questions (${docCount})`
            : `跨语言检索测试（${docCount}）`;
        const mindId = await host.createMind(title, folderId);
        const agents = await host.listNoteAgents(mindId);
        const pairing = agents.find((a) => String(a.client) === options.programId);
        if (!pairing) {
          const available =
            agents.map((a) => `${a.name} (${String(a.client)})`).join(", ") || "none";
          throw new Error(
            `Program "${options.programId}" not available in listNoteAgents(mindId). Available: ${available}.`,
          );
        }

        let requestModel: string | undefined;
        const modelInfo = await host.noteModels(mindId, null);
        if (noteMode !== undefined && options.mode !== undefined) {
          await applyVerifiedNoteMode(
            host,
            mindId,
            options.programId,
            options.mode,
            noteMode,
            modelInfo,
          );
        }
        if (options.model && options.programId !== "goose") {
          const matched = modelInfo.models.find(
            (m) => m.value === options.model || m.resolvedModel === options.model,
          );
          if (matched) requestModel = matched.value;
        }

        const qs = questionsForDirection(lang, options.questionsPerDirection);
        for (const question of qs) {
          const needleDocumentId = needleDocIdByQuestionId.get(question.id);
          if (!needleDocumentId) {
            throw new Error(`Missing needle document ID for question ${question.id}`);
          }
          const row = await runSingleQuestion({
            host,
            runDataDir,
            wireOut: options.wireOut,
            docCount,
            mindId,
            pairingId: pairing.id,
            question,
            needleDocumentId,
            noteMode,
            requestModel,
            timeoutMs: options.timeoutMs,
          });
          results.push(row);
        }
      }
    } finally {
      await host.close().catch(() => {});
    }
  }

  const finishedAt = new Date().toISOString();
  return {
    program: options.programId,
    title: options.programTitle,
    host: options.hostKind,
    dryRun: options.dryRun,
    ...(options.mode ? { mode: options.mode } : {}),
    ...(options.model ? { model: options.model } : {}),
    docCounts: [...options.docCounts],
    questionsPerDirection: options.questionsPerDirection,
    langs: [...options.langs],
    startedAt,
    finishedAt,
    builds,
    totals: computeTotals(options.docCounts, options.langs, results),
    results,
  };
}

function esc(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\r?\n/g, " ");
}

function formatSearchCalls(calls: readonly CrossLangSearchCall[]): string {
  if (calls.length === 0) return "none";
  return calls
    .map((c, idx) => `${idx + 1}. "${c.query}" [${c.queryLanguage}] (${c.matchedDocuments})`)
    .join("; ");
}

function formatHints(calls: readonly CrossLangSearchCall[]): string {
  const parts: string[] = [];
  for (let i = 0; i < calls.length; i += 1) {
    const c = calls[i];
    if (!c) continue;
    if (!c.languages && !c.note) continue;
    const detail = [c.languages ? `lang=${c.languages}` : null, c.note ? `note=${c.note}` : null]
      .filter(Boolean)
      .join(" / ");
    parts.push(`${i + 1}: ${detail}`);
  }
  return parts.length > 0 ? parts.join("; ") : "—";
}

export function renderCrossLangMarkdown(report: CrossLangReport): string {
  const shared = report.results.filter((r) => r.sharesFigureWithNeedle);
  const sharedSummary =
    shared.length === 0
      ? `none (0/${report.results.length})`
      : [...new Set(shared.map((r) => `${r.id} (${r.sharedFigures.join(", ")})`))].join("; ");

  const lines: string[] = [
    `# Cross-Language Search Report — ${report.title} (\`${report.program}\`)`,
    "",
    `- **Host**: \`${report.host}\`${report.dryRun ? " (dry-run)" : ""}${report.mode ? ` · mode \`${report.mode}\`` : ""}${report.model ? ` · model \`${report.model}\`` : ""}`,
    `- **Library sizes**: ${report.docCounts.join(", ")} Documents · **Questions/direction**: ${report.questionsPerDirection} · **Directions**: ${report.langs.map((l) => (l === "en" ? "en-to-zh" : "zh-to-en")).join(", ")}`,
    `- **Shared figures between question and needle**: ${sharedSummary}`,
    `- **Started**: ${report.startedAt} · **Finished**: ${report.finishedAt}`,
    "",
    "## Library build timing",
    "",
    "| Size | English Docs | Chinese Docs | Needles | Write files (s) | Add & index (s) | Total build (s) |",
    "|---:|---:|---:|---:|---:|---:|---:|",
  ];

  for (const b of report.builds) {
    lines.push(
      `| ${b.docCount.toLocaleString()} | ${b.englishDocs.toLocaleString()} | ${b.chineseDocs.toLocaleString()} | ${b.needleDocs} | ${b.writeFilesSec.toFixed(2)} | ${b.addAndIndexSec.toFixed(2)} | ${b.totalBuildSec.toFixed(2)} |`,
    );
  }

  lines.push(
    "",
    "## Totals by size and direction",
    "",
    "| Size | Direction | Questions | Found & cited | Found without a Citation | Not found | Later other-lang search | Median (s) | Mean turns |",
    "|---:|---|---:|---:|---:|---:|---:|---:|---:|",
  );
  for (const t of report.totals) {
    lines.push(
      `| ${t.docCount.toLocaleString()} | ${t.direction} | ${t.questions} | ${t.foundAndCited} | ${t.foundWithoutCitation} | ${t.notFound} | ${t.laterOtherLangSearch}/${t.questions} | ${t.medianSec.toFixed(2)} | ${t.meanTurns.toFixed(2)} |`,
    );
  }

  lines.push(
    "",
    "## Per-question results",
    "",
    "| Size | Dir | Q# | Sec | Turns | Search calls | Later other-lang | Search `languages` / `note` | Cited needle | Stated fact | Reply lang | Outcome |",
    "|---:|---|---|---:|---:|---|---|---|---|---|---|---|",
  );
  for (const r of report.results) {
    lines.push(
      `| ${r.docCount.toLocaleString()} | ${r.direction} | ${r.id} | ${r.wallSec.toFixed(2)} | ${r.modelTurns} | ${esc(formatSearchCalls(r.searchCalls))} | ${r.laterSearchInOtherLanguage ? "yes" : "no"} | ${esc(formatHints(r.searchCalls))} | ${r.citedNeedle ? "yes" : "no"} | ${r.statedFact ? "yes" : "no"} | ${esc(r.replyLanguage)} | ${r.outcome} |`,
    );
  }

  const errored = report.results.filter((r) => r.errors.length > 0);
  if (errored.length > 0) {
    lines.push("", "## Errors", "");
    for (const r of errored) {
      lines.push(`- ${r.docCount} / ${r.id}: ${r.errors.join("; ")}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
