/**
 * `workbook-check` live-eval runner and reporter (#4232):
 *
 * Measures workbook typed-cell Check accuracy, requests by Tool, wall time, page sizes in bytes
 * against the program's result bound, and end status across configurable page caps (10, 25, 50,
 * 100) and workbook sizes (100 and 500 typed numeric cells) in English and Simplified Chinese.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Y from "yjs";
import { resultBoundFor } from "../../src/core/agents/resultBound";
import { WORKBOOK_CELL_PAGE_CAP, workbookRowKeyOf } from "../../src/core/agents/workbookPageSize";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import { workbookCellsOf } from "../../src/core/answers/checks/standing";
import { createTableCache, workbookCellHeadings } from "../../src/core/answers/checks/verifyTables";
import {
  type AgentClientId,
  MIND_CONTENT_FIELD,
  type NoteTurnEvent,
  type OwnAiCheckEnd,
} from "../../src/core/api";
import { verificationOf } from "../../src/shared/verification";
import {
  CANCEL_GRACE_MS,
  chooseAllowOnce,
  delay,
  waitForDocumentsReady,
  waitWithTimeout,
} from "./checkOne";
import type { LiveProgramId, PromptLang } from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  toNoteMode,
} from "./hostTypes";
import {
  buildWorkbookCheckFixture,
  WORKBOOK_FAULT_KINDS,
  type WorkbookCellCount,
  type WorkbookCellTruth,
  type WorkbookFaultKind,
} from "./workbookCheckFixtures";

export interface FaultKindStats {
  total: number;
  right: number;
  wrong: number;
  unmarked: number;
  byState: Record<string, number>;
}

export interface WorkbookCellMismatch {
  cell: string;
  faultKind: WorkbookFaultKind;
  expected: string;
  actual: string;
  workbookValue: number;
  documentValue: number | null;
}

export interface WorkbookTraceStats {
  requestsByTool: Record<string, number>;
  pageCount: number;
  largestPageBytes: number;
  smallestPageBytes: number;
  avgPageBytes: number;
  maxCellsOnPage: number;
  pagesWithSheets: number;
  fullRulesPages: number;
  reminderPages: number;
  splitRows: string[];
  pageSizes: number[];
  cellsPerPage: number[];
  duplicatePassageIdsOnPage: number;
  truthPassagesHeld: number;
  truthPassagesTotal: number;
}

export type WorkbookCheckEndStatus = "ended" | "time-limit" | "stopped" | "failed";

export interface WorkbookCheckRunResult {
  repeat: number;
  cap: number;
  rulesCadence: string;
  cellCount: WorkbookCellCount;
  lang: PromptLang;
  boundBytes: number;
  wallSec: number;
  endStatus: WorkbookCheckEndStatus;
  endDetail: string | null;
  totalCells: number;
  rightTotal: number;
  wrongTotal: number;
  neverReported: number;
  byFault: Record<WorkbookFaultKind, FaultKindStats>;
  sampleMismatches: WorkbookCellMismatch[];
  trace: WorkbookTraceStats;
  errors: string[];
}

export interface WorkbookCheckReport {
  program: LiveProgramId;
  title: string;
  host: "source" | "app";
  dryRun: boolean;
  mode?: LiveConversationMode;
  repeats: number;
  caps: number[];
  rulesCadences: string[];
  cellCounts: WorkbookCellCount[];
  langs: PromptLang[];
  startedAt: string;
  finishedAt: string;
  runs: WorkbookCheckRunResult[];
}

async function listJsonlFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listJsonlFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      out.push(full);
    }
  }
  return out;
}

function passageHoldsCellTruth(text: string, truth: WorkbookCellTruth): boolean {
  const idx = text.indexOf(truth.rowLabel);
  if (idx < 0) return false;
  if (truth.documentValue === null) return true;
  const lineEnd = text.indexOf("\n", idx);
  const line = lineEnd < 0 ? text.slice(idx) : text.slice(idx, lineEnd);
  return line.includes(String(truth.documentValue));
}

export async function readWorkbookTraceStats(
  runDataDir: string,
  sinceIso: string,
  truthCells: readonly WorkbookCellTruth[] = [],
): Promise<WorkbookTraceStats> {
  const files = await listJsonlFiles(join(runDataDir, "request-traces"));
  const requestsByTool: Record<string, number> = {};
  const pageSizes: number[] = [];
  const cellsPerPage: number[] = [];
  let maxCellsOnPage = 0;
  let pagesWithSheets = 0;
  let fullRulesPages = 0;
  let reminderPages = 0;
  let duplicatePassageIdsOnPage = 0;
  const seenRows = new Set<string>();
  const splitRows = new Set<string>();
  const truthByCell = new Map(truthCells.map((each) => [each.cell, each]));
  const heldTruthCells = new Set<string>();
  let anyPreloadedPassages = false;

  for (const file of files) {
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch {
      continue;
    }
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      let parsed: {
        at?: string;
        event?: string;
        data?: {
          name?: string;
          ok?: boolean;
          resultBytes?: number;
          result?: unknown;
        };
      };
      try {
        parsed = JSON.parse(line) as typeof parsed;
      } catch {
        continue;
      }
      if (parsed.event !== "tool.end") continue;
      if (parsed.at && parsed.at < sinceIso) continue;
      const toolName = parsed.data?.name;
      if (!toolName) continue;
      requestsByTool[toolName] = (requestsByTool[toolName] ?? 0) + 1;

      if (
        (toolName === "check_mind_yourself" || toolName === "report_check") &&
        parsed.data?.ok === true
      ) {
        type PagePayload = {
          how?: string;
          sentences?: { cell?: string; passages?: string[] }[];
          passages?: { ref?: string; passageId?: string; text?: string }[];
          sheets?: string[];
        };
        const rawResult = parsed.data.result as
          | ({
              content?: { type?: string; text?: string }[];
              structuredContent?: PagePayload;
            } & PagePayload)
          | undefined;
        const textVal = rawResult?.content?.[0]?.text;
        let payload: PagePayload | undefined = rawResult?.structuredContent ?? rawResult;
        if (!payload?.sentences && typeof textVal === "string") {
          try {
            payload = JSON.parse(textVal) as PagePayload;
          } catch {
            payload = undefined;
          }
        }
        const sentences = payload?.sentences;
        if (Array.isArray(sentences) && sentences.length > 0) {
          const bytes =
            typeof textVal === "string"
              ? Buffer.byteLength(textVal, "utf8")
              : Buffer.byteLength(JSON.stringify(payload), "utf8");
          pageSizes.push(bytes);
          const cells = sentences.flatMap((s) => (typeof s.cell === "string" ? [s.cell] : []));
          cellsPerPage.push(cells.length);
          if (cells.length > maxCellsOnPage) maxCellsOnPage = cells.length;
          if (Array.isArray(payload?.sheets) && payload.sheets.length > 0) {
            pagesWithSheets += 1;
          }
          if (typeof payload?.how === "string") {
            if (Buffer.byteLength(payload.how, "utf8") >= 4000) fullRulesPages += 1;
            else reminderPages += 1;
          }
          const pageRows = new Set<string>();
          for (const cell of cells) {
            const row = workbookRowKeyOf(cell);
            if (row) pageRows.add(row);
          }
          for (const row of pageRows) {
            if (seenRows.has(row)) splitRows.add(row);
            else seenRows.add(row);
          }
          const pagePassages = payload?.passages;
          if (Array.isArray(pagePassages) && pagePassages.length > 0) {
            anyPreloadedPassages = true;
            const seenPids = new Set<string>();
            const textByRef = new Map<string, string>();
            for (const p of pagePassages) {
              if (typeof p.passageId === "string") {
                if (seenPids.has(p.passageId)) duplicatePassageIdsOnPage += 1;
                else seenPids.add(p.passageId);
              }
              if (typeof p.ref === "string" && typeof p.text === "string") {
                textByRef.set(p.ref, p.text);
              }
            }
            for (const s of sentences) {
              if (typeof s.cell !== "string") continue;
              const truth = truthByCell.get(s.cell);
              if (!truth || heldTruthCells.has(truth.cell)) continue;
              const refs = Array.isArray(s.passages) ? s.passages : [];
              if (
                refs.some((ref) => {
                  const text = textByRef.get(ref);
                  return text !== undefined && passageHoldsCellTruth(text, truth);
                })
              ) {
                heldTruthCells.add(truth.cell);
              }
            }
          }
        }
      }
    }
  }

  const avgPageBytes =
    pageSizes.length > 0
      ? Math.round(pageSizes.reduce((acc, n) => acc + n, 0) / pageSizes.length)
      : 0;
  return {
    requestsByTool,
    pageCount: pageSizes.length,
    largestPageBytes: pageSizes.length > 0 ? Math.max(...pageSizes) : 0,
    smallestPageBytes: pageSizes.length > 0 ? Math.min(...pageSizes) : 0,
    avgPageBytes,
    maxCellsOnPage,
    pagesWithSheets,
    fullRulesPages,
    reminderPages,
    splitRows: [...splitRows],
    pageSizes,
    cellsPerPage,
    duplicatePassageIdsOnPage,
    truthPassagesHeld: anyPreloadedPassages ? heldTruthCells.size : -1,
    truthPassagesTotal: anyPreloadedPassages ? truthCells.length : 0,
  };
}

export function gradeWorkbookCheckState(
  state: Uint8Array | null,
  truthCells: readonly WorkbookCellTruth[],
): {
  rightTotal: number;
  wrongTotal: number;
  neverReported: number;
  byFault: Record<WorkbookFaultKind, FaultKindStats>;
  sampleMismatches: WorkbookCellMismatch[];
} {
  const markByCell = new Map<string, string>();
  if (state) {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, state);
      const verification = verificationOf(doc);
      const workbookCells = workbookCellsOf(verification);
      const tableCache = createTableCache();
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      for (const mark of markedSentences(blocks)) {
        const ctx = workbookCellHeadings(mark.element, workbookCells, tableCache);
        if (ctx.cell) {
          markByCell.set(ctx.cell, mark.check.state);
        }
      }
    } finally {
      doc.destroy();
    }
  }

  const byFault = Object.fromEntries(
    WORKBOOK_FAULT_KINDS.map((kind) => [
      kind,
      { total: 0, right: 0, wrong: 0, unmarked: 0, byState: {} } satisfies FaultKindStats,
    ]),
  ) as Record<WorkbookFaultKind, FaultKindStats>;

  let rightTotal = 0;
  let wrongTotal = 0;
  let neverReported = 0;
  const sampleMismatches: WorkbookCellMismatch[] = [];

  for (const truth of truthCells) {
    const bucket = byFault[truth.faultKind];
    bucket.total += 1;
    const actual = markByCell.get(truth.cell) ?? "unmarked";
    bucket.byState[actual] = (bucket.byState[actual] ?? 0) + 1;
    if (actual === "unmarked") {
      bucket.unmarked += 1;
      neverReported += 1;
    }
    if (actual === truth.expectedState) {
      bucket.right += 1;
      rightTotal += 1;
    } else {
      bucket.wrong += 1;
      wrongTotal += 1;
      if (sampleMismatches.length < 15) {
        sampleMismatches.push({
          cell: truth.cell,
          faultKind: truth.faultKind,
          expected: truth.expectedState,
          actual,
          workbookValue: truth.workbookValue,
          documentValue: truth.documentValue,
        });
      }
    }
  }

  return { rightTotal, wrongTotal, neverReported, byFault, sampleMismatches };
}

function acpWorkbookCheckPrompt(targetId: string, workbookName: string, lang: PromptLang): string {
  if (lang === "zh") {
    return `请核对工作簿「${workbookName}」（mindId: ${targetId}）中的所有单元格。请调用 check_mind_yourself（传入 mindId: "${targetId}"），逐页对照共享文档和单位说明核对每个数值单元格，并用 report_check（传入 mindId: "${targetId}"）提交结果，直到没有剩余单元格后用一句话总结结果。`;
  }
  return `Check every cell in the workbook "${workbookName}" (mindId: ${targetId}) against the shared Documents and the sheet's units header. Call check_mind_yourself with mindId "${targetId}", verify each numeric cell page by page, and submit verdicts with report_check (mindId: "${targetId}") until no sentences remain, then reply with one short summary line.`;
}

export async function runWorkbookCheckCase(options: {
  repeat: number;
  cap: number;
  rulesCadence?: string;
  cellCount: WorkbookCellCount;
  lang: PromptLang;
  host: LiveCoreHost;
  programId: LiveProgramId;
  sealedCheck: boolean;
  docsDir: string;
  runDataDir: string;
  mode?: LiveConversationMode;
  model?: string;
  timeoutMs: number;
}): Promise<WorkbookCheckRunResult> {
  const { repeat, cap, cellCount, lang, host, programId, sealedCheck, docsDir, runDataDir } =
    options;
  const rulesCadence = options.rulesCadence ?? "every";
  const boundBytes = resultBoundFor(programId).bytes;
  const fixture = buildWorkbookCheckFixture(cellCount, lang);
  const caseDocsDir = join(docsDir, `wb-${rulesCadence}-${cellCount}-${lang}-cap${cap}-r${repeat}`);
  await mkdir(caseDocsDir, { recursive: true });

  const filePaths: string[] = [];
  for (const doc of fixture.documents) {
    const filePath = join(caseDocsDir, doc.filename);
    await writeFile(filePath, doc.content, "utf8");
    filePaths.push(filePath);
  }
  const wbPath = join(caseDocsDir, fixture.workbookFilename);
  await writeFile(wbPath, fixture.workbookBytes);
  filePaths.push(wbPath);

  await host.setAgentsEnabled(true);
  const folderId = await host.createFolder(fixture.folderName);
  let nonSealedPairingId: string | null = null;
  if (!sealedCheck && host.connectAgent) {
    const connected = await host.connectAgent({
      name: programId,
      client: programId as AgentClientId,
      folderIds: [folderId],
      propose: true,
    });
    nonSealedPairingId = connected.pairing.id;
  }
  await host.setOwnAiProgram(programId as AgentClientId, true);

  const addedIds = await host.addDocuments(filePaths);
  for (const id of addedIds) await host.assignDocumentGroup(id, folderId);
  const readyDocs = await waitForDocumentsReady(host, addedIds.length);
  const wbDocId = addedIds[addedIds.length - 1];
  const wbDoc = readyDocs.find((d) => d.id === wbDocId);
  if (!wbDoc) throw new Error(`Workbook document ${fixture.workbookFilename} was not indexed.`);

  const errors: string[] = [];
  let endStatus: WorkbookCheckEndStatus = "failed";
  let endDetail: string | null = null;
  const sinceIso = new Date().toISOString();
  const t0 = Date.now();

  if (sealedCheck) {
    let resolveEnd!: (end: OwnAiCheckEnd) => void;
    const endPromise = new Promise<OwnAiCheckEnd>((resolve) => {
      resolveEnd = resolve;
    });
    const unsub = await host.onOwnCheck((end) => {
      if (end.mindId.startsWith("file:")) resolveEnd(end);
    });
    try {
      const start = await host.checkItem({ item: { kind: "file", documentId: wbDoc.id } });
      if (start.kind !== "own-ai" || start.start.kind !== "started") {
        endStatus = "failed";
        endDetail = `checkItem did not start sealed run: ${JSON.stringify(start)}`;
        errors.push(endDetail);
      } else {
        const waited = await waitWithTimeout(endPromise, options.timeoutMs);
        if (waited.status === "timeout") {
          endStatus = "time-limit";
          endDetail = `eval timeout after ${Math.round(options.timeoutMs / 1000)}s`;
          await host.stopItemCheck?.({ kind: "file", documentId: wbDoc.id }).catch(() => undefined);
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
  } else {
    const start = await host.checkItem({ item: { kind: "file", documentId: wbDoc.id } });
    if (start.kind !== "ask") {
      endStatus = "failed";
      endDetail = `Expected ask target for non-sealed program ${programId}, got ${start.kind}`;
      errors.push(endDetail);
    } else if (!host.askAgent) {
      endStatus = "failed";
      endDetail = "LiveCoreHost does not expose askAgent (source mode required)";
      errors.push(endDetail);
    } else {
      const targetId = start.targetId;
      const scratchMindId = await host.createMind(
        lang === "zh" ? `工作簿核对-${cellCount}` : `Workbook Check ${cellCount}`,
        folderId,
      );
      const agents = await host.listNoteAgents(scratchMindId);
      const pairing =
        (nonSealedPairingId ? agents.find((a) => a.id === nonSealedPairingId) : undefined) ??
        agents.find((a) => String(a.client) === programId) ??
        agents[0];
      if (!pairing) {
        endStatus = "failed";
        endDetail = `No hosted agent pairing found for ${programId}`;
        errors.push(endDetail);
      } else {
        await host.askAgent({
          pairingId: pairing.id,
          mindId: targetId,
          ask: { kind: "check" },
        });
        const noteMode = options.mode ? toNoteMode(options.mode) : undefined;
        let requestModel: string | undefined;
        const modelInfo = await host.noteModels(scratchMindId, null);
        if (noteMode !== undefined && options.mode !== undefined) {
          await applyVerifiedNoteMode(
            host,
            scratchMindId,
            programId,
            options.mode,
            noteMode,
            modelInfo,
          );
        }
        if (options.model && programId !== "goose") {
          const matched = modelInfo.models.find(
            (m) => m.value === options.model || m.resolvedModel === options.model,
          );
          if (matched) requestModel = matched.value;
        }

        let activeConversationId: string | null = null;
        let activeTurnId: string | null = null;
        const answeredIds = new Set<string>();
        const buffered: NoteTurnEvent[] = [];
        let resolveDone!: (ev: NoteTurnEvent) => void;
        const donePromise = new Promise<NoteTurnEvent>((resolve) => {
          resolveDone = resolve;
        });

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
          answerQuestions(ev);
          if (ev.state !== "working") resolveDone(ev);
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
            mindId: scratchMindId,
            words: acpWorkbookCheckPrompt(targetId, fixture.workbookFilename, lang),
            pairingId: pairing.id,
            conversationId: null,
            ...(noteMode !== undefined && { mode: noteMode }),
            ...(requestModel && { model: requestModel }),
          });
          if (asked.kind !== "started") {
            endStatus = "failed";
            endDetail = `askInNote=${asked.kind}`;
            errors.push(endDetail);
          } else {
            activeConversationId = asked.conversationId;
            activeTurnId = asked.turnId;
            for (const ev of buffered) processEv(ev);
            buffered.length = 0;
            const nowEv = await host.noteTurnNow(asked.conversationId);
            if (nowEv) processEv(nowEv);
            const waited = await waitWithTimeout(donePromise, options.timeoutMs);
            if (waited.status === "timeout") {
              endStatus = "time-limit";
              endDetail = `eval timeout after ${Math.round(options.timeoutMs / 1000)}s`;
              await host.stopInNote(asked.conversationId).catch(() => undefined);
              await waitWithTimeout(donePromise, CANCEL_GRACE_MS);
            } else if (waited.value.state === "landed") {
              endStatus = "ended";
              endDetail = null;
            } else if (waited.value.problem === "timeout") {
              endStatus = "time-limit";
              endDetail = "conversation run time limit";
            } else if (waited.value.state === "stopped") {
              endStatus = "stopped";
              endDetail = waited.value.problem;
            } else {
              endStatus = "failed";
              endDetail = `${waited.value.state}: ${waited.value.problem ?? "unknown"}`;
              errors.push(`ACP workbook check failed: ${endDetail}`);
            }
          }
        } finally {
          unsub();
        }
      }
    }
  }

  const wallSec = Number(((Date.now() - t0) / 1000).toFixed(2));
  await delay(100);

  const checkDoc = host.readCheckDoc
    ? await host.readCheckDoc({ kind: "file", documentId: wbDoc.id })
    : null;
  const graded = gradeWorkbookCheckState(checkDoc?.state ?? null, fixture.cells);
  const trace = await readWorkbookTraceStats(runDataDir, sinceIso, fixture.cells);

  if (trace.largestPageBytes > boundBytes) {
    errors.push(
      `Largest page (${trace.largestPageBytes} B) exceeded program result bound (${boundBytes} B).`,
    );
  }
  if (trace.splitRows.length > 0) {
    errors.push(`Split rows across pages: ${trace.splitRows.slice(0, 5).join(", ")}`);
  }
  if (trace.duplicatePassageIdsOnPage > 0) {
    errors.push(`Duplicate passageIds on a page: ${trace.duplicatePassageIdsOnPage}`);
  }

  return {
    repeat,
    cap,
    rulesCadence,
    cellCount,
    lang,
    boundBytes,
    wallSec,
    endStatus,
    endDetail,
    totalCells: fixture.cells.length,
    ...graded,
    trace,
    errors,
  };
}

function formatTools(requestsByTool: Readonly<Record<string, number>>): string {
  const entries = Object.entries(requestsByTool).sort(([a], [b]) => a.localeCompare(b));
  return entries.length === 0 ? "none" : entries.map(([k, v]) => `${k}=${v}`).join(", ");
}

function formatFaultCell(stats: FaultKindStats): string {
  return `${stats.right}/${stats.total} right (${stats.wrong} wrong${stats.unmarked > 0 ? `, ${stats.unmarked} unrep` : ""})`;
}

export function renderWorkbookCheckMarkdown(report: WorkbookCheckReport): string {
  const lines: string[] = [
    `# Workbook Check Page-Size Report — ${report.title} (\`${report.program}\`)`,
    "",
    `- **Host**: \`${report.host}\`${report.dryRun ? " (dry-run)" : ""}${report.mode ? ` · mode \`${report.mode}\`` : ""}`,
    `- **Caps**: ${report.caps.join(", ")} (product default \`WORKBOOK_CELL_PAGE_CAP\` = ${WORKBOOK_CELL_PAGE_CAP}) · **Rules cadence**: ${report.rulesCadences.join(", ")}`,
    `- **Sizes**: ${report.cellCounts.join(", ")} typed cells · **Languages**: ${report.langs.join(", ")} · **Repeats**: ${report.repeats}`,
    `- **Started**: ${report.startedAt} · **Finished**: ${report.finishedAt}`,
    "",
    "## Summary per run",
    "",
    "| Rules | Cap | Cells | Lang | End | Wall (s) | Right | Wrong | Never reported | Avg / Max page (% bound) | Pages (cells/page, full/rem) | Truth Passages | Split rows | Requests by Tool |",
    "|---|---:|---:|---|---|---:|---:|---:|---:|---|---|---|---|---|",
  ];

  for (const run of report.runs) {
    const pct =
      run.boundBytes > 0
        ? `${((run.trace.largestPageBytes / run.boundBytes) * 100).toFixed(1)}%`
        : "—";
    const pageCol = `${run.trace.avgPageBytes.toLocaleString()} / ${run.trace.largestPageBytes.toLocaleString()} B (${pct})`;
    const endCol = run.endDetail ? `${run.endStatus} (${run.endDetail})` : run.endStatus;
    const minCells = run.trace.cellsPerPage.length > 0 ? Math.min(...run.trace.cellsPerPage) : 0;
    const cellsSummary = `${run.trace.pageCount} (${minCells}-${run.trace.maxCellsOnPage}, ${run.trace.fullRulesPages}f/${run.trace.reminderPages}r)`;
    const truthCol =
      run.trace.truthPassagesHeld >= 0
        ? `${run.trace.truthPassagesHeld}/${run.trace.truthPassagesTotal}`
        : "n/a";
    lines.push(
      `| ${run.rulesCadence} | ${run.cap} | ${run.cellCount} | ${run.lang} | ${endCol} | ${run.wallSec.toFixed(2)} | ${run.rightTotal}/${run.totalCells} | ${run.wrongTotal} | ${run.neverReported} | ${pageCol} | ${cellsSummary} | ${truthCol} | ${run.trace.splitRows.length} | ${formatTools(run.trace.requestsByTool)} |`,
    );
  }

  lines.push(
    "",
    "## Accuracy by kind of fault",
    "",
    "| Rules | Cap | Cells | Lang | Supported | Wrong figure | Neighbour row | Wrong unit | Not in Documents |",
    "|---|---:|---:|---|---|---|---|---|---|",
  );
  for (const run of report.runs) {
    lines.push(
      `| ${run.rulesCadence} | ${run.cap} | ${run.cellCount} | ${run.lang} | ${formatFaultCell(run.byFault.supported)} | ${formatFaultCell(run.byFault["wrong-figure"])} | ${formatFaultCell(run.byFault["neighbour-row"])} | ${formatFaultCell(run.byFault["wrong-unit"])} | ${formatFaultCell(run.byFault["not-in-docs"])} |`,
    );
  }

  const errored = report.runs.filter((r) => r.errors.length > 0);
  if (errored.length > 0) {
    lines.push("", "## Errors", "");
    for (const run of errored) {
      lines.push(
        `- rules=${run.rulesCadence} cap=${run.cap} cells=${run.cellCount} lang=${run.lang}: ${run.errors.join("; ")}`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}
