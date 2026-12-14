/**
 * `check-large` shape for `npm run eval:live:profile` (#4036):
 *
 * Seeds a 200-sentence Note with planted truth (100 supported, 40 contradicted, 40 not-found,
 * 20 own-view) over the stress corpus (300-page PDF, 50-page Word file, 1,200-row workbook, and
 * 220-fact reference register) in English and Simplified Chinese, runs the whole-Note Check the
 * way the Check button starts it (`core.checkItem`), and reports `firstMarkMs` (first settled
 * mark only, never a checking spinner), `longestGapMs`, `totalMs`, requests by Tool, the first
 * draw's sentence count and bytes, and `right` / `wrong` / `neverReported` against planted truth.
 */
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getSchema, type JSONContent } from "@tiptap/core";
import { updateYFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { type AgentClientId, MIND_CONTENT_FIELD, type OwnAiCheckEnd } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import {
  build50PageWordReport,
  build300PageReferencePdf,
  build1200RowWorkbook,
  buildReferenceCorpus,
  buildTruthNote,
  type TruthSentence,
} from "../stress-check/fixtures";
import {
  formatToolCounts,
  gradeNoteTruth,
  type NoteTruthExpected,
  type NoteTruthGrade,
  type NoteTruthItem,
  readCheckTraceMetrics,
  startMarkLandingTracker,
} from "./checkMarkMetrics";
import { CANCEL_GRACE_MS, waitForDocumentsReady, waitWithTimeout } from "./checkOne";
import type { LiveProgramId, PromptLang } from "./fixtures";
import type { LiveCoreHost } from "./hostTypes";

const mindSchema = getSchema(noteExtensions());
export const CHECK_LARGE_SENTENCES = 200;

export type CheckLargeEndStatus = "ended" | "stopped" | "time-limit" | "failed";

export interface CheckLargeRunResult {
  repeat: number;
  firstDraw: number;
  firstDrawFirstSessionOnly: boolean;
  lang: PromptLang;
  sentenceCount: number;
  endStatus: CheckLargeEndStatus;
  endDetail: string | null;
  firstMarkMs: number | null;
  longestGapMs: number;
  totalMs: number;
  markLandingsMs: number[];
  requestsByTool: Record<string, number>;
  firstDrawSentences: number | null;
  firstDrawBytes: number | null;
  firstDrawWireBytes: number | null;
  right: number;
  wrong: number;
  neverReported: number;
  truth: NoteTruthGrade;
  errors: string[];
}

export interface CheckLargeReport {
  program: LiveProgramId;
  title: string;
  host: "source" | "app";
  dryRun: boolean;
  repeats: number;
  firstDraws: number[];
  firstDrawFirstSessionOnly: boolean;
  langs: PromptLang[];
  sentenceCount: number;
  startedAt: string;
  finishedAt: string;
  runs: CheckLargeRunResult[];
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface CheckLargeCorpusDoc {
  kind: "pdf" | "docx" | "xlsx" | "markdown";
  filename: string;
  content: Buffer | string;
}

export interface CheckLargeCorpus {
  documents: CheckLargeCorpusDoc[];
  truth: TruthSentence[];
}

/** Builds the four reference-only `check-large` evidence Documents and the 200-sentence Note truth (#4036). */
export function buildCheckLargeCorpus(lang: PromptLang): CheckLargeCorpus {
  const locale = lang === "zh" ? "zh-CN" : "en";
  return {
    documents: [
      {
        kind: "pdf",
        filename: lang === "zh" ? "海事运营汇编-300页.pdf" : "Maritime-Compendium-300p.pdf",
        content: build300PageReferencePdf(),
      },
      {
        kind: "docx",
        filename: lang === "zh" ? "港口深度审查报告-50页.docx" : "Maritime-Review-50p.docx",
        content: build50PageWordReport(locale, { referenceOnly: true }).buffer,
      },
      {
        kind: "xlsx",
        filename: "Maritime-Financial-Workbook.xlsx",
        content: build1200RowWorkbook({ referenceOnly: true }).buffer,
      },
      {
        kind: "markdown",
        filename: lang === "zh" ? "全国港口运营总账-2025.md" : "Maritime-Register-2025.md",
        content: buildReferenceCorpus(locale, 220),
      },
    ],
    truth: buildTruthNote(CHECK_LARGE_SENTENCES, locale),
  };
}

export async function runCheckLargeCase(options: {
  repeat: number;
  firstDraw: number;
  firstDrawFirstSessionOnly?: boolean;
  lang: PromptLang;
  host: LiveCoreHost;
  programId: LiveProgramId;
  sealedCheck: boolean;
  corpusDir: string;
  runDataDir: string;
  timeoutMs: number;
}): Promise<CheckLargeRunResult> {
  const {
    repeat,
    firstDraw,
    firstDrawFirstSessionOnly = false,
    lang,
    host,
    programId,
    sealedCheck,
    corpusDir,
    runDataDir,
    timeoutMs,
  } = options;
  await mkdir(corpusDir, { recursive: true });

  const corpus = buildCheckLargeCorpus(lang);
  const files = corpus.documents.map((doc) => ({
    path: join(corpusDir, doc.filename),
    content: doc.content,
  }));
  await Promise.all(
    files.map(({ path, content }) =>
      typeof content === "string" ? writeFile(path, content, "utf8") : writeFile(path, content),
    ),
  );
  const filePaths = files.map((file) => file.path);

  const folderId = await host.createFolder(
    lang === "zh"
      ? `大型核查语料-${firstDraw}-${repeat}`
      : `Large Check Corpus fd${firstDraw}-r${repeat}`,
  );
  await host.setAgentsEnabled(true);
  await host.setOwnAiProgram(programId as AgentClientId, true);

  const addedIds = await host.addDocuments(filePaths);
  for (const id of addedIds) await host.assignDocumentGroup(id, folderId);
  const readyDocs = await waitForDocumentsReady(host, addedIds.length);
  const registerDoc = readyDocs.find((d) => d.name.includes("Register") || d.name.includes("总账"));

  const mindId = await host.createMind(
    lang === "zh"
      ? `2025 港口核查笔记（${CHECK_LARGE_SENTENCES} 句）`
      : `Maritime Audit Note (${CHECK_LARGE_SENTENCES} sentences)`,
    folderId,
  );
  const initialSnap = await host.readMindSnapshot(mindId);

  const rawTruth = corpus.truth;
  const truthItems: NoteTruthItem[] = [];
  const blockNodes: JSONContent[] = [];

  for (let i = 0; i < rawTruth.length; i += 1) {
    if (i % 10 === 0) {
      blockNodes.push({
        type: "heading",
        attrs: { level: 2, id: randomUUID() },
        content: [
          {
            type: "text",
            text:
              lang === "zh"
                ? `第 ${Math.floor(i / 10) + 1} 部分：区域泊位运营与收入核查（单位：万元）`
                : `Section ${Math.floor(i / 10) + 1}: Regional Berth Operations and Revenue Review ($ millions)`,
          },
        ],
      });
    }
    const item = rawTruth[i];
    if (!item) continue;
    const blockId = randomUUID();
    const content: JSONContent[] = [{ type: "text", text: item.text }];
    // Add real inline Citations on the first 2 supported sentences of every 10-sentence section.
    if (registerDoc && item.expected === "supported" && item.sourceQuote && i % 10 < 2) {
      const hits = await host.searchPassages(item.sourceQuote, {
        scope: { folderIds: [], tagIds: [], documentIds: [registerDoc.id] },
        limit: 2,
      });
      const hit = hits[0];
      if (hit) {
        content.push({
          type: "citation",
          attrs: {
            passageId: hit.passageId,
            documentId: registerDoc.id,
            documentName: registerDoc.name,
            contentHash: registerDoc.contentHash,
            quote: item.sourceQuote,
            pageFrom: hit.pageFrom ?? 1,
            pageTo: hit.pageTo ?? 1,
            location: null,
            check: "found",
            checkReason: null,
          },
        });
      }
    }
    blockNodes.push({ type: "paragraph", attrs: { id: blockId }, content });
    const expected: NoteTruthExpected =
      item.expected === "contradicted"
        ? "contradicted"
        : item.expected === "own-view"
          ? "own-view"
          : item.expected === "supported"
            ? "supported"
            : "not-found";
    truthItems.push({ index: i, blockId, text: item.text, expected });
  }

  const seedDoc = new Y.Doc();
  try {
    if (initialSnap) {
      const bytes =
        initialSnap.state instanceof Uint8Array
          ? initialSnap.state
          : Uint8Array.from(initialSnap.state);
      Y.applyUpdate(seedDoc, bytes);
    }
    const before = Y.encodeStateVector(seedDoc);
    const pmDoc = mindSchema.nodeFromJSON({ type: "doc", content: blockNodes });
    seedDoc.transact(() => {
      updateYFragment(seedDoc, seedDoc.getXmlFragment(MIND_CONTENT_FIELD), pmDoc, {
        mapping: new Map(),
        isOMark: new Map(),
      });
    });
    const update = initialSnap
      ? Y.encodeStateAsUpdate(seedDoc, before)
      : Y.encodeStateAsUpdate(seedDoc);
    await host.applyMindUpdate(mindId, update);
  } finally {
    seedDoc.destroy();
  }

  const errors: string[] = [];
  let endStatus: CheckLargeEndStatus = "failed";
  let endDetail: string | null = null;
  const sinceIso = new Date().toISOString();
  const t0 = Date.now();
  const markTracker = await startMarkLandingTracker(host, mindId, t0, 0);

  try {
    if (!sealedCheck) {
      endStatus = "failed";
      endDetail = `check-large requires a sealed background-Check program (got ${programId}).`;
      errors.push(endDetail);
    } else {
      let resolveEnd!: (end: OwnAiCheckEnd) => void;
      const endPromise = new Promise<OwnAiCheckEnd>((resolve) => {
        resolveEnd = resolve;
      });
      const unsub = await host.onOwnCheck((end) => {
        if (end.mindId === mindId) resolveEnd(end);
      });
      try {
        const start = await host.checkItem({ item: { kind: "note", mindId } });
        if (start.kind !== "own-ai" || start.start.kind !== "started") {
          endStatus = "failed";
          endDetail = `checkItem did not start sealed run: ${JSON.stringify(start)}`;
          errors.push(endDetail);
        } else {
          const waited = await waitWithTimeout(endPromise, timeoutMs);
          if (waited.status === "timeout") {
            endStatus = "time-limit";
            endDetail = `eval timeout after ${Math.round(timeoutMs / 1000)}s`;
            await host.stopItemCheck?.({ kind: "note", mindId }).catch(() => undefined);
            await waitWithTimeout(endPromise, CANCEL_GRACE_MS);
          } else if (waited.value.outcome === "landed") {
            endStatus = "ended";
            endDetail = null;
          } else if (waited.value.outcome === "stopped") {
            endStatus = "stopped";
            endDetail = waited.value.problem;
          } else if (waited.value.problem === "timeout") {
            endStatus = "time-limit";
            endDetail = "core 15-minute check time limit";
          } else {
            endStatus = "failed";
            endDetail = `${waited.value.outcome}: ${waited.value.problem ?? "unknown"}`;
            errors.push(`Sealed check failed: ${endDetail}`);
          }
        }
      } finally {
        unsub();
      }
    }
  } finally {
    await markTracker.stop();
  }

  const totalMs = Math.max(0, Date.now() - t0);
  await delay(100);
  const traceMetrics = await readCheckTraceMetrics(runDataDir, sinceIso, t0);
  const markTiming = markTracker.summary(totalMs, traceMetrics.reportCheckEndMs);
  const finalSnap = await host.readMindSnapshot(mindId);
  const truth = gradeNoteTruth(finalSnap, truthItems, readyDocs, folderId);

  return {
    repeat,
    firstDraw,
    firstDrawFirstSessionOnly,
    lang,
    sentenceCount: CHECK_LARGE_SENTENCES,
    endStatus,
    endDetail,
    firstMarkMs: markTiming.firstMarkMs,
    longestGapMs: markTiming.longestGapMs,
    totalMs: markTiming.totalMs,
    markLandingsMs: markTiming.markLandingsMs,
    requestsByTool: traceMetrics.requestsByTool,
    firstDrawSentences: traceMetrics.firstDrawSentences,
    firstDrawBytes: traceMetrics.firstDrawBytes,
    firstDrawWireBytes: traceMetrics.firstDrawWireBytes,
    right: truth.right,
    wrong: truth.wrong,
    neverReported: truth.neverReported,
    truth,
    errors,
  };
}

export function renderCheckLargeMarkdown(report: CheckLargeReport): string {
  const fmtMs = (ms: number | null) => (ms === null ? "—" : `${(ms / 1000).toFixed(2)}s (${ms}ms)`);
  const lines: string[] = [
    `# Large-Note Check First-Mark Profile — ${report.title} (\`${report.program}\`)`,
    "",
    `- Host: \`${report.host}\`${report.dryRun ? " (dry-run stand-in)" : ""}`,
    `- Note size: ${report.sentenceCount} sentences (100 supported, 40 contradicted, 40 not-found, 20 own-view) over 300-page PDF + 50-page DOCX + 1,200-row XLSX + 220-fact register`,
    `- First-draw sweep: ${report.firstDraws.join(", ")} · First session only: ${report.firstDrawFirstSessionOnly ? "yes" : "no (default)"} · Languages: ${report.langs.join(", ")} · Repeats: ${report.repeats}`,
    `- Started: ${report.startedAt}`,
    `- Finished: ${report.finishedAt}`,
    "",
    "## Summary",
    "",
    "| Repeat | Lang | First draw | Status | firstMarkMs | longestGapMs | totalMs | Draw-0 sents | Draw-0 bytes | Right | Wrong | Never reported | Requests by Tool |",
    "| ---: | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const run of report.runs) {
    lines.push(
      `| ${run.repeat} | ${run.lang} | ${run.firstDraw} | ${run.endStatus} | ${fmtMs(run.firstMarkMs)} | ${fmtMs(run.longestGapMs)} | ${fmtMs(run.totalMs)} | ${run.firstDrawSentences ?? "—"} | ${run.firstDrawBytes ?? "—"} | ${run.right} | ${run.wrong} | ${run.neverReported} | ${formatToolCounts(run.requestsByTool).replaceAll("|", "\\|")} |`,
    );
  }
  const withIssues = report.runs.filter(
    (run) => run.errors.length > 0 || run.truth.sampleMismatches.length > 0,
  );
  if (withIssues.length > 0) {
    lines.push("", "## Mismatches and errors", "");
    for (const run of withIssues) {
      lines.push(`### r${run.repeat} · ${run.lang} · first-draw=${run.firstDraw}`, "");
      if (run.errors.length > 0) lines.push(`- Errors: ${run.errors.join("; ")}`);
      if (run.truth.sampleMismatches.length > 0) {
        lines.push("- Sample mismatches:");
        for (const m of run.truth.sampleMismatches.slice(0, 10)) {
          lines.push(`  - #${m.index + 1} expected=${m.expected} actual=${m.actual}: ${m.text}`);
        }
      }
      lines.push("");
    }
  }
  return `${lines.join("\n")}\n`;
}
