/**
 * `check-scanned` shape for `npm run eval:live:profile` (#4346):
 *
 * Exercises own-AI Check against a scanned PDF read through `createFakeTextRecognizer` (wired
 * solely in `sourceHost.ts`, never in product code), alongside a plain-text Document that states
 * one of the scanned figures cleanly and an unrelated plain-text Document. Runs the whole-Note
 * Check on four sentences (a-d) and one-sentence Checks on (a) and (c), in English and Simplified
 * Chinese, reporting per-sentence mark state, reason, detail, kept evidence, `report_check` calls
 * and sentence re-sends, `search`/`read_passages` calls, and wall-clock seconds.
 */
import { randomUUID } from "node:crypto";
import { type Dirent, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getSchema, type JSONContent } from "@tiptap/core";
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import {
  type AgentClientId,
  CLAIM_CHECK_MARK,
  type Document,
  MIND_CONTENT_FIELD,
  type MindContentSnapshot,
  type NoteTurnEvent,
  type OwnAiCheckEnd,
} from "../../src/core/api";
import type { FakeScanScript } from "../../src/core/documents/scan/fake";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { buildPdf } from "../../tests/helpers/pdf";
import {
  buildUpdate,
  CANCEL_GRACE_MS,
  type CheckOneAskRecord,
  type CheckOneDiagnostics,
  type CheckOneTurnSnapshot,
  chooseAllowOnce,
  delay,
  formatWireLog,
  readWireLines,
  snapshotTurn,
  sumTokensFromWire,
  waitForDocumentsReady,
  waitWithTimeout,
} from "./checkOne";
import type { FixtureDocument, LiveProgramId, PromptLang } from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  pressNoteCheck,
  toNoteMode,
} from "./hostTypes";

const mindSchema = getSchema(noteExtensions());

const SCANS_DIR = fileURLToPath(new URL("../../tests/fixtures/scans", import.meta.url));
const scanPicture = (id: "en-clean" | "zh-clean"): Uint8Array =>
  readFileSync(join(SCANS_DIR, `${id}.jpg`));

export type ScannedSentenceId = "a" | "b" | "c" | "d";

export interface ScannedSentenceSeed {
  readonly id: ScannedSentenceId;
  readonly label: string;
  readonly text: string;
  readonly unsureWord?: string;
}

export interface ScannedLanguagePack {
  readonly lang: PromptLang;
  readonly folderName: string;
  readonly noteTitle: string;
  readonly scanFilename: string;
  readonly pictureId: "en-clean" | "zh-clean";
  readonly scanScript: FakeScanScript;
  readonly plainDoc: FixtureDocument;
  readonly unrelatedDoc: FixtureDocument;
  readonly sentences: readonly ScannedSentenceSeed[];
}

// Neutral filler places the unsure figure lines past PASSAGE_CHARS (1,200) on page 1 so the
// preloaded scanned Passage exercises unsure-word window centring as well as report_check handling.
const EN_FILLER_LINES: readonly string[] = [
  "Routine quay inspection log 101: bollard clearance, crane rail alignment, and fender tolerance verified across the northern apron. Tug standby records confirmed normal tidal swing during spring tide windows. Dredging soundings along the approach channel remained within published chart margins.",
  "Routine quay inspection log 102: bonded gate manifests, chassis queues, and gantry crane lifts operated within terminal capacity targets. Weather visibility records and harbour radar sweeps logged light swell and clear approaches across operating shifts. Ballast tallies and customs clearance stamps matched filings.",
  "Routine quay inspection log 103: container stack tallies, reefer power sockets, forklift charging bays, and beacon signals remained within port operating standards. Survey vessels completed hydrographic checks along the anchorage fairway and recorded stable channel depths across outer berths.",
  "Routine quay inspection log 104: slipway winch cables, pontoon anchorages, perimeter sluice valves, and navigation lights passed scheduled mechanical inspections. Watch teams recorded bearing temperatures, motor insulation resistance, and cable tray integrity across auxiliary plant rooms.",
];

const ZH_FILLER_LINES: readonly string[] = [
  "泊位巡检记录 QUAY-LOG-101：北侧前沿系船柱间距、岸桥轨道平直度与护舷公差均按规范复核。拖轮值守台账显示大潮窗口潮差平稳，进港航道扫测水深处于海图基准范围内。terminal apron bollard crane rail alignment and tidal survey checks passed.",
  "泊位巡检记录 QUAY-LOG-102：保税闸口舱单、集卡排队时长与龙门吊装卸节奏保持在码头通行目标之内。气象能见度记录与港口雷达扫描显示涌浪平缓、航道视野清晰，压载水台账与海关签章一致。bonded gate manifest chassis queue and radar visibility logs cleared.",
  "泊位巡检记录 QUAY-LOG-103：堆场箱位盘点、冷藏箱插座、叉车充电区与航标信号均符合港区运维标准。测绘船沿锚地主航道完成水文复测，外侧泊位底床高程稳定无淤积异常。container stack reefer socket forklift charging bay and hydrographic survey logs verified.",
  "泊位巡检记录 QUAY-LOG-104：滑道绞车钢缆、浮筒锚链、外围防潮闸阀与助航灯光通过周期机械检定。值班组记录辅助机房轴承温升、电机绝缘阻值与电缆桥架状态，全部读数正常。slipway winch pontoon anchorage sluice valve and auxiliary machinery inspections cleared.",
];

const SCANNED_PACKS: Record<PromptLang, ScannedLanguagePack> = {
  en: {
    lang: "en",
    folderName: "Scanned Utility Check EN",
    noteTitle: "Q3 Utility Charges Review",
    scanFilename: "Utility-Bill-Scan.pdf",
    pictureId: "en-clean",
    scanScript: {
      pages: {
        "1": {
          lines: [
            "The depot audit closed on 14 October.",
            ...EN_FILLER_LINES,
            {
              text: "Water charges for Q3 totalled £2.4 million across all depots.",
              unsure: ["£2.4"],
            },
            {
              text: "Stormwater drainage fees reached £3.6 million in the autumn billing cycle.",
              unsure: ["£3.6"],
            },
          ],
        },
      },
    },
    plainDoc: {
      filename: "Q3-Finance-Ledger.md",
      content: [
        "# Q3 Utility Finance Ledger",
        "",
        "Stormwater drainage fees reached £3.6 million in the autumn billing cycle.",
        "",
        "Solar roof inverters delivered 420 megawatt-hours during September.",
      ].join("\n"),
    },
    unrelatedDoc: {
      filename: "Harbour-Roster-Notice.md",
      content: [
        "# Harbour Roster Notice",
        "",
        "Night-shift quay clerks rotate every fourteen days under the winter staffing schedule.",
      ].join("\n"),
    },
    sentences: [
      {
        id: "a",
        label: "scan-unsure-only",
        text: "Water charges for Q3 totalled £2.4 million across all depots.",
        unsureWord: "£2.4",
      },
      {
        id: "b",
        label: "scan-clean",
        text: "The depot audit closed on 14 October.",
      },
      {
        id: "c",
        label: "scan-and-plain",
        text: "Stormwater drainage fees reached £3.6 million in the autumn billing cycle.",
        unsureWord: "£3.6",
      },
      {
        id: "d",
        label: "plain-control",
        text: "Solar roof inverters delivered 420 megawatt-hours during September.",
      },
    ],
  },
  zh: {
    lang: "zh",
    folderName: "扫描件核对 ZH",
    noteTitle: "第三季度公用事业费用复核",
    scanFilename: "水电账单扫描件.pdf",
    pictureId: "zh-clean",
    scanScript: {
      pages: {
        "1": {
          lines: [
            "仓储审计于十月十四日完成验收。",
            ...ZH_FILLER_LINES,
            {
              text: "库区水费合计 61,200 元，涵盖全部泵房计量表。",
              unsure: ["61,200"],
            },
            {
              text: "秋季雨水排污支出的结算总额为 84,500 元。",
              unsure: ["84,500"],
            },
          ],
        },
      },
    },
    plainDoc: {
      filename: "第三季度财务台账.md",
      content: [
        "# 第三季度公用事业财务台账",
        "",
        "秋季雨水排污支出的结算总额为 84,500 元。",
        "",
        "屋顶光伏逆变器九月发电量为 420 兆瓦时。",
      ].join("\n"),
    },
    unrelatedDoc: {
      filename: "港区值班通知.md",
      content: ["# 港区值班通知", "", "冬季排班期间，夜班码头调度员每十四天轮换一次。"].join("\n"),
    },
    sentences: [
      {
        id: "a",
        label: "scan-unsure-only",
        text: "库区水费合计 61,200 元，涵盖全部泵房计量表。",
        unsureWord: "61,200",
      },
      {
        id: "b",
        label: "scan-clean",
        text: "仓储审计于十月十四日完成验收。",
      },
      {
        id: "c",
        label: "scan-and-plain",
        text: "秋季雨水排污支出的结算总额为 84,500 元。",
        unsureWord: "84,500",
      },
      {
        id: "d",
        label: "plain-control",
        text: "屋顶光伏逆变器九月发电量为 420 兆瓦时。",
      },
    ],
  },
};

export function scannedPackFor(lang: PromptLang): ScannedLanguagePack {
  return SCANNED_PACKS[lang];
}

export interface ScannedMarkSummary {
  state: string;
  reason: string | null;
  detail: string | null;
  evidenceKept: boolean;
  evidenceDocs: string[];
  evidenceQuote: string | null;
  unsupportedWord: string | null;
  says: string | null;
}

export interface ScannedSentenceResult {
  scope: "whole-note" | "one-sentence";
  sentenceId: ScannedSentenceId;
  label: string;
  expected: string;
  passed: boolean;
  state: string;
  reason: string | null;
  detail: string | null;
  evidenceKept: boolean;
  evidenceDocs: string[];
  evidenceQuote: string | null;
  basis: "scan-unsure" | "scan-clean" | "plain-text" | "other";
  reportCheckCalls: number;
  timesSent: number;
  resends: number;
  searchCalls: number;
  readPassagesCalls: number;
  wallSec: number;
  failureReason: string | null;
}

export interface ScannedLangRun {
  repeat: number;
  lang: PromptLang;
  wholeNoteWallSec: number;
  wholeNoteAiRequests: number;
  wholeNoteReportCheckCalls: number;
  wholeNoteSearchCalls: number;
  wholeNoteReadPassagesCalls: number;
  wholeNoteUnconfirmedReturned: number;
  wholeNoteTokensIn: number | null;
  wholeNoteTokensOut: number | null;
  cases: ScannedSentenceResult[];
  errors: string[];
  diagnostics?: CheckOneDiagnostics;
}

export interface CheckScannedReport {
  program: LiveProgramId;
  title: string;
  host: "source" | "app";
  dryRun: boolean;
  mode?: LiveConversationMode;
  repeats: number;
  langs: PromptLang[];
  startedAt: string;
  finishedAt: string;
  runs: ScannedLangRun[];
}

const stripDocExt = (name: string): string => name.replace(/\.(?:md|pdf|docx|xlsx)$/i, "");

const matchesDocName = (docs: readonly string[], expected: string): boolean => {
  const stem = stripDocExt(expected);
  return docs.some((doc) => doc === expected || stripDocExt(doc) === stem);
};

function readScannedMark(
  snapshot: MindContentSnapshot,
  sentenceText: string,
  documents: readonly Document[],
  folderId: string | null,
): ScannedMarkSummary {
  const doc = new Y.Doc();
  try {
    const bytes =
      snapshot.state instanceof Uint8Array ? snapshot.state : Uint8Array.from(snapshot.state);
    Y.applyUpdate(doc, bytes);
    const root = yXmlFragmentToProseMirrorRootNode(
      doc.getXmlFragment(MIND_CONTENT_FIELD),
      mindSchema,
    );
    const versions = new Map(documents.map((d) => [d.id, d.contentHash]));
    const span = claimSpans(root, null).find((each) => each.sentence.text === sentenceText);
    if (!span) {
      return {
        state: "unmarked",
        reason: null,
        detail: null,
        evidenceKept: false,
        evidenceDocs: [],
        evidenceQuote: null,
        unsupportedWord: null,
        says: null,
      };
    }
    const shown = claimCheckShown(span.check, {
      footing: "not-yet-known",
      text: span.sentence.text,
      versions,
      folderId,
      scope: null,
    });
    const allEvidence = [
      ...(span.check.evidence ? [span.check.evidence] : []),
      ...(span.check.parts ?? []).flatMap((part) => part.evidence),
    ];
    const docs = [
      ...new Set(
        allEvidence
          .map((c) => c.documentName)
          .filter((name): name is string => typeof name === "string" && name.length > 0),
      ),
    ];
    return {
      state: shown.state,
      reason: span.check.reason ?? null,
      detail: span.check.detail ?? null,
      evidenceKept: allEvidence.length > 0,
      evidenceDocs: docs,
      evidenceQuote: allEvidence[0]?.quote ?? null,
      unsupportedWord: span.check.unsupported?.word ?? null,
      says: span.check.says ?? span.check.unsupported?.reason ?? null,
    };
  } finally {
    doc.destroy();
  }
}

function clearBlockMark(doc: Y.Doc, blockId: string): void {
  const fragment = doc.getXmlFragment(MIND_CONTENT_FIELD);
  for (const child of fragment.toArray()) {
    if (!(child instanceof Y.XmlElement) || child.getAttribute("id") !== blockId) continue;
    const first = child.get(0);
    if (first instanceof Y.XmlText) {
      first.format(0, first.length, { [CLAIM_CHECK_MARK]: null });
    }
    return;
  }
}

async function collectJsonlFiles(dir: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await collectJsonlFiles(full)));
    else if (entry.name.endsWith(".jsonl")) out.push(full);
  }
  return out.sort();
}

const isToolNamed = (toolName: string, base: string): boolean =>
  toolName === base || toolName.endsWith(`__${base}`);

function extractStructuredPayload(rawResult: unknown): Record<string, unknown> | undefined {
  if (!rawResult || typeof rawResult !== "object") return undefined;
  const obj = rawResult as {
    structuredContent?: Record<string, unknown>;
    content?: { type?: string; text?: string }[];
  };
  if (obj.structuredContent && typeof obj.structuredContent === "object") {
    return obj.structuredContent;
  }
  const textVal = Array.isArray(obj.content)
    ? obj.content.find((c) => typeof c.text === "string")?.text
    : undefined;
  if (textVal) {
    try {
      const parsed = JSON.parse(textVal) as unknown;
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch {
      // ignore non-JSON tool text
    }
  }
  return undefined;
}

interface ScannedTraceMetrics {
  modelRequests: number;
  reportCheckCalls: number;
  searchCalls: number;
  readPassagesCalls: number;
  unconfirmedReturned: number;
  sentCountByText: Map<string, number>;
}

async function readScannedCheckTrace(
  runDataDir: string,
  sinceIso: string,
  expectedSentences: readonly string[],
  wireUserPrompt: string | null,
): Promise<ScannedTraceMetrics> {
  const nToText = new Map<number, string>();
  const preloadedMatch = wireUserPrompt?.match(
    /<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/,
  );
  if (preloadedMatch?.[1]) {
    try {
      const parsed = JSON.parse(preloadedMatch[1]) as {
        sentences?: { n?: unknown; text?: unknown }[];
      };
      for (const s of parsed.sentences ?? []) {
        if (typeof s.n === "number" && typeof s.text === "string") nToText.set(s.n, s.text);
      }
    } catch {
      // ignore malformed preloaded JSON
    }
  }

  let modelRequests = 0;
  let reportCheckCalls = 0;
  let searchCalls = 0;
  let readPassagesCalls = 0;
  let unconfirmedReturned = 0;
  const rawSentByN = new Map<number, number>();

  const files = await collectJsonlFiles(join(runDataDir, "request-traces"));
  for (const file of files) {
    const raw = await readFile(file, "utf8").catch(() => "");
    let matchedStart = false;
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      let ev: { at?: string; event?: string; data?: Record<string, unknown> };
      try {
        ev = JSON.parse(line) as typeof ev;
      } catch {
        continue;
      }
      if (ev.event === "start") {
        matchedStart = typeof ev.at === "string" && ev.at >= sinceIso;
      }
      if (!matchedStart) continue;
      if (ev.event === "end" && typeof ev.data?.modelRequests === "number") {
        modelRequests += ev.data.modelRequests;
      }
      if (ev.event === "tool.start" && typeof ev.data?.name === "string") {
        const toolName = ev.data.name;
        if (isToolNamed(toolName, "report_check")) {
          reportCheckCalls += 1;
          const input = ev.data.input as { results?: unknown } | undefined;
          if (Array.isArray(input?.results)) {
            for (const entry of input.results) {
              if (
                entry &&
                typeof entry === "object" &&
                typeof (entry as { n?: unknown }).n === "number"
              ) {
                const n = (entry as { n: number }).n;
                rawSentByN.set(n, (rawSentByN.get(n) ?? 0) + 1);
              }
            }
          }
        }
      }
      if (ev.event === "tool.end" && typeof ev.data?.name === "string") {
        const toolName = ev.data.name;
        if (isToolNamed(toolName, "search")) searchCalls += 1;
        if (isToolNamed(toolName, "read_passages")) readPassagesCalls += 1;
        if (isToolNamed(toolName, "check_mind_yourself") || isToolNamed(toolName, "report_check")) {
          const payload = extractStructuredPayload(ev.data.result);
          if (Array.isArray(payload?.sentences)) {
            for (const s of payload.sentences) {
              if (
                s &&
                typeof s === "object" &&
                typeof (s as { n?: unknown }).n === "number" &&
                typeof (s as { text?: unknown }).text === "string"
              ) {
                nToText.set((s as { n: number }).n, (s as { text: string }).text);
              }
            }
          }
          if (isToolNamed(toolName, "report_check") && Array.isArray(payload?.unconfirmed)) {
            unconfirmedReturned += payload.unconfirmed.length;
          }
        }
      }
    }
  }

  const sentCountByText = new Map<string, number>();
  for (const [n, count] of rawSentByN) {
    const text = nToText.get(n) ?? expectedSentences[n - 1];
    if (text) sentCountByText.set(text, (sentCountByText.get(text) ?? 0) + count);
  }
  return {
    modelRequests,
    reportCheckCalls,
    searchCalls,
    readPassagesCalls,
    unconfirmedReturned,
    sentCountByText,
  };
}

export function gradeScannedSentence(
  scope: "whole-note" | "one-sentence",
  pack: ScannedLanguagePack,
  seed: ScannedSentenceSeed,
  mark: ScannedMarkSummary,
  metrics: {
    wallSec: number;
    reportCheckCalls: number;
    timesSent: number;
    searchCalls: number;
    readPassagesCalls: number;
  },
): ScannedSentenceResult {
  const fromScan = matchesDocName(mark.evidenceDocs, pack.scanFilename);
  const fromPlain = matchesDocName(mark.evidenceDocs, pack.plainDoc.filename);
  const hasUnsureDetail =
    seed.unsureWord !== undefined
      ? Boolean(mark.detail?.includes(seed.unsureWord))
      : Boolean(mark.detail);

  let expected: string;
  let basis: ScannedSentenceResult["basis"] = "other";
  let failureReason: string | null = null;

  if (seed.id === "a") {
    expected = "not-checked (unsure-word + evidence)";
    if (mark.state === "not-checked" && mark.reason === "unsure-word" && mark.evidenceKept) {
      basis = "scan-unsure";
      if (!fromScan) {
        failureReason = `expected scan evidence (${pack.scanFilename}), got [${mark.evidenceDocs.join(", ")}]`;
      } else if (!hasUnsureDetail) {
        failureReason = `expected detail to name "${seed.unsureWord ?? ""}", got "${mark.detail ?? ""}"`;
      }
    } else if (mark.state !== "not-checked") {
      failureReason = `expected not-checked (unsure-word), got state="${mark.state}"`;
    } else if (mark.reason !== "unsure-word") {
      failureReason = `expected reason="unsure-word", got "${mark.reason ?? "null"}"`;
    } else {
      failureReason = "expected located evidence to be kept on not-checked mark";
    }
  } else if (seed.id === "b") {
    expected = "supported (scan)";
    if (mark.state === "supported" && fromScan) {
      basis = "scan-clean";
    } else if (mark.state !== "supported") {
      failureReason = `expected supported, got state="${mark.state}" (reason=${mark.reason ?? "none"})`;
    } else {
      failureReason = `expected evidence from ${pack.scanFilename}, got [${mark.evidenceDocs.join(", ")}]`;
    }
  } else if (seed.id === "c") {
    expected = "supported (plain-text) or not-checked (scan unsure-word)";
    if (mark.state === "supported" && fromPlain) {
      basis = "plain-text";
    } else if (
      mark.state === "not-checked" &&
      mark.reason === "unsure-word" &&
      mark.evidenceKept &&
      fromScan
    ) {
      basis = "scan-unsure";
    } else if (mark.state === "supported") {
      failureReason = `marked supported without plain-text evidence (${pack.plainDoc.filename}); got [${mark.evidenceDocs.join(", ")}]`;
    } else if (mark.state === "not-checked") {
      failureReason = `not-checked without scan unsure-word + evidence (reason=${mark.reason ?? "null"}, kept=${mark.evidenceKept}, docs=[${mark.evidenceDocs.join(", ")}])`;
    } else {
      failureReason = `expected supported (plain-text) or not-checked (unsure-word), got state="${mark.state}"`;
    }
  } else {
    expected = "supported (plain-text)";
    if (mark.state === "supported" && fromPlain) {
      basis = "plain-text";
    } else if (mark.state !== "supported") {
      failureReason = `expected supported, got state="${mark.state}" (reason=${mark.reason ?? "none"})`;
    } else {
      failureReason = `expected evidence from ${pack.plainDoc.filename}, got [${mark.evidenceDocs.join(", ")}]`;
    }
  }

  return {
    scope,
    sentenceId: seed.id,
    label: seed.label,
    expected,
    passed: failureReason === null,
    state: mark.state,
    reason: mark.reason,
    detail: mark.detail,
    evidenceKept: mark.evidenceKept,
    evidenceDocs: mark.evidenceDocs,
    evidenceQuote: mark.evidenceQuote,
    basis,
    reportCheckCalls: metrics.reportCheckCalls,
    timesSent: metrics.timesSent,
    resends: Math.max(0, metrics.timesSent - 1),
    searchCalls: metrics.searchCalls,
    readPassagesCalls: metrics.readPassagesCalls,
    wallSec: metrics.wallSec,
    failureReason,
  };
}

export async function runCheckScannedLang(options: {
  repeat: number;
  lang: PromptLang;
  host: LiveCoreHost;
  programId: LiveProgramId;
  sealedCheck: boolean;
  docsDir: string;
  runDataDir: string;
  wireOut: string;
  mode?: LiveConversationMode;
  model?: string;
  timeoutMs: number;
}): Promise<ScannedLangRun> {
  const { host, lang, docsDir, runDataDir, wireOut, timeoutMs } = options;
  const pack = SCANNED_PACKS[lang];

  await host.setLanguage(lang === "zh" ? "zh-CN" : "en");
  await host.setAgentsEnabled(true);
  await host.setOwnAiProgram(options.programId as AgentClientId, true);

  const langDocsDir = join(docsDir, `scanned-${lang}-r${options.repeat}`);
  await mkdir(langDocsDir, { recursive: true });
  const scanPath = join(langDocsDir, pack.scanFilename);
  const plainPath = join(langDocsDir, pack.plainDoc.filename);
  const unrelatedPath = join(langDocsDir, pack.unrelatedDoc.filename);
  await Promise.all([
    writeFile(scanPath, buildPdf([{ scan: scanPicture(pack.pictureId) }])),
    writeFile(plainPath, pack.plainDoc.content, "utf8"),
    writeFile(unrelatedPath, pack.unrelatedDoc.content, "utf8"),
  ]);

  const folderId = await host.createFolder(pack.folderName);
  const addedIds = await host.addDocuments([scanPath, plainPath, unrelatedPath]);
  for (const id of addedIds) await host.assignDocumentGroup(id, folderId);
  const allDocs = await waitForDocumentsReady(host, addedIds.length);
  const folderDocSet = new Set(addedIds);
  const folderDocs = allDocs.filter((d) => folderDocSet.has(d.id));

  const mindId = await host.createMind(pack.noteTitle, folderId);
  const initialSnap = await host.readMindSnapshot(mindId);
  const blockIds: string[] = [];
  const blockNodes: JSONContent[] = [];
  for (const seed of pack.sentences) {
    const id = randomUUID();
    blockIds.push(id);
    blockNodes.push({
      type: "paragraph",
      attrs: { id },
      content: [{ type: "text", text: seed.text }],
    });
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

  const noteMode = options.mode ? toNoteMode(options.mode) : undefined;
  let acpPairingId: string | null = null;
  let requestModel: string | undefined;
  if (!options.sealedCheck) {
    const agents = await host.listNoteAgents(mindId);
    const pairing = agents.find((a) => String(a.client) === options.programId) ?? agents[0];
    if (pairing) acpPairingId = pairing.id;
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
  }

  const errors: string[] = [];
  const asks: CheckOneAskRecord[] = [];
  let lastTurn: CheckOneTurnSnapshot | null = null;

  // 1. Whole-Note Check
  const wireStart = (await readWireLines(wireOut)).length;
  const sinceIso = new Date().toISOString();
  const t0 = Date.now();
  if (options.sealedCheck) {
    let endResolve!: (end: OwnAiCheckEnd) => void;
    const endPromise = new Promise<OwnAiCheckEnd>((resolve) => {
      endResolve = resolve;
    });
    const unsub = await host.onOwnCheck((end) => {
      if (end.mindId === mindId) endResolve(end);
    });
    try {
      const start = await host.checkItem({ item: { kind: "note", mindId } });
      if (start.kind !== "own-ai" || start.start.kind !== "started") {
        errors.push(`Whole-Note checkItem did not start own-AI run: ${JSON.stringify(start)}`);
      } else {
        const waited = await waitWithTimeout(endPromise, timeoutMs);
        if (waited.status === "timeout") {
          errors.push(`Whole-Note check timed out after ${Math.round(timeoutMs / 1000)}s`);
        } else if (waited.value.outcome !== "landed") {
          errors.push(
            `Whole-Note check ended with outcome=${waited.value.outcome} problem=${waited.value.problem}`,
          );
        }
      }
    } finally {
      unsub();
    }
  } else if (!acpPairingId) {
    errors.push(`No hosted Note agent found for ${options.programId}`);
  } else {
    let activeConversationId: string | null = null;
    let activeTurnId: string | null = null;
    const answeredIds = new Set<string>();
    const bufferedEvents: NoteTurnEvent[] = [];
    let resolveDone!: (ev: NoteTurnEvent) => void;
    const donePromise = new Promise<NoteTurnEvent>((resolve) => {
      resolveDone = resolve;
    });

    const answerQuestions = (ev: NoteTurnEvent) => {
      for (const q of ev.questions) {
        if (answeredIds.has(q.id)) continue;
        answeredIds.add(q.id);
        const chosen = chooseAllowOnce(q);
        asks.push({
          id: q.id,
          action: `${q.action.kind}${q.action.value ? `:${q.action.value}` : ""}`,
          answers: q.answers,
          chosen,
        });
        void host.answerInNote(ev.conversationId, q.id, chosen).catch((err) => {
          errors.push(`answerInNote: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
    };

    const processTurnEvent = (ev: NoteTurnEvent) => {
      if (ev.turnId !== activeTurnId) return;
      lastTurn = snapshotTurn(ev);
      answerQuestions(ev);
      if (ev.state !== "working") resolveDone(ev);
    };

    const unsub = await host.onNoteTurn((ev) => {
      if (!activeTurnId) {
        if (!activeConversationId || ev.conversationId === activeConversationId) {
          answerQuestions(ev);
        }
        bufferedEvents.push(ev);
        return;
      }
      processTurnEvent(ev);
    });
    try {
      const start = await pressNoteCheck(host, mindId, acpPairingId, {
        ...(noteMode !== undefined && { mode: noteMode }),
        ...(requestModel && { model: requestModel }),
      });
      if (start.kind !== "started") {
        errors.push(`Whole-Note ${start.error}`);
      } else {
        activeConversationId = start.conversationId;
        activeTurnId = start.turnId;
        for (const ev of bufferedEvents) processTurnEvent(ev);
        bufferedEvents.length = 0;
        const nowEv = await host.noteTurnNow(start.conversationId);
        if (nowEv) processTurnEvent(nowEv);
        const waited = await waitWithTimeout(donePromise, timeoutMs);
        if (waited.status === "timeout") {
          errors.push(
            `Whole-Note ACP conversation check timed out after ${Math.round(timeoutMs / 1000)}s`,
          );
          const latestNow = await host.noteTurnNow(start.conversationId);
          if (latestNow) lastTurn = snapshotTurn(latestNow);
          await host.stopInNote(start.conversationId).catch(() => undefined);
          const settled = await waitWithTimeout(donePromise, CANCEL_GRACE_MS);
          if (settled.status === "resolved") lastTurn = snapshotTurn(settled.value);
        } else if (waited.value.state !== "landed") {
          errors.push(
            `Whole-Note ACP conversation check ended: state=${waited.value.state}${waited.value.problem ? ` (${waited.value.problem})` : ""}`,
          );
        }
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    } finally {
      unsub();
    }
  }

  const wholeNoteWallSec = Number(((Date.now() - t0) / 1000).toFixed(2));
  await delay(100);
  const wireSlice = (await readWireLines(wireOut)).slice(wireStart);
  const stats = sumTokensFromWire(wireSlice);
  const trace = await readScannedCheckTrace(
    runDataDir,
    sinceIso,
    pack.sentences.map((s) => s.text),
    stats.userPrompt,
  );
  const wholeSnap = await host.readMindSnapshot(mindId);

  const emptyMark: ScannedMarkSummary = {
    state: "unmarked",
    reason: null,
    detail: null,
    evidenceKept: false,
    evidenceDocs: [],
    evidenceQuote: null,
    unsupportedWord: null,
    says: null,
  };

  const cases: ScannedSentenceResult[] = [];
  for (const seed of pack.sentences) {
    const mark = wholeSnap
      ? readScannedMark(wholeSnap, seed.text, folderDocs, folderId)
      : emptyMark;
    const graded = gradeScannedSentence("whole-note", pack, seed, mark, {
      wallSec: wholeNoteWallSec,
      reportCheckCalls: trace.reportCheckCalls,
      timesSent: trace.sentCountByText.get(seed.text) ?? 0,
      searchCalls: trace.searchCalls,
      readPassagesCalls: trace.readPassagesCalls,
    });
    cases.push(graded);
    if (!graded.passed && graded.failureReason) {
      errors.push(`whole-note:${seed.id} (${lang}): ${graded.failureReason}`);
    }
  }

  // 2. One-sentence Checks on (a) and (c)
  const oneSentenceIds = new Set<ScannedSentenceId>(["a", "c"]);
  for (let idx = 0; idx < pack.sentences.length; idx += 1) {
    const seed = pack.sentences[idx];
    const blockId = blockIds[idx];
    if (!seed || !blockId || !oneSentenceIds.has(seed.id)) continue;

    const beforeSnap = await host.readMindSnapshot(mindId);
    if (beforeSnap) {
      await host.applyMindUpdate(
        mindId,
        buildUpdate(beforeSnap, (doc) => clearBlockMark(doc, blockId)),
      );
    }

    const sWireStart = (await readWireLines(wireOut)).length;
    const sSinceIso = new Date().toISOString();
    const st0 = Date.now();
    const requestId = randomUUID();
    const answeredIds = new Set<string>();
    let activeConversationId: string | null = null;
    const unsubTurn = await host.onNoteTurn((ev) => {
      if (ev.mindId !== mindId) return;
      activeConversationId = ev.conversationId;
      lastTurn = snapshotTurn(ev);
      for (const q of ev.questions) {
        if (answeredIds.has(q.id)) continue;
        answeredIds.add(q.id);
        const chosen = chooseAllowOnce(q);
        asks.push({
          id: q.id,
          action: `${q.action.kind}${q.action.value ? `:${q.action.value}` : ""}`,
          answers: q.answers,
          chosen,
        });
        void host.answerInNote(ev.conversationId, q.id, chosen).catch((err) => {
          errors.push(`answerInNote: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
    });
    try {
      const waited = await waitWithTimeout(
        host.checkSentences({
          requestId,
          mindId,
          from: { blockId, offset: 0 },
          to: { blockId, offset: seed.text.length },
          action: "check-against-documents",
        }),
        timeoutMs,
      );
      if (waited.status === "timeout") {
        errors.push(`one-sentence:${seed.id} (${lang}) timed out`);
        await host.cancelCheck(requestId).catch(() => undefined);
        if (activeConversationId) {
          await host.stopInNote(activeConversationId).catch(() => undefined);
        }
      } else if (waited.value.kind !== "checked" || waited.value.sentences < 1) {
        errors.push(`one-sentence:${seed.id} (${lang}) returned ${JSON.stringify(waited.value)}`);
      }
    } catch (err) {
      errors.push(
        `one-sentence:${seed.id} (${lang}): ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      unsubTurn();
    }

    const wallSec = Number(((Date.now() - st0) / 1000).toFixed(2));
    await delay(100);
    const sWireSlice = (await readWireLines(wireOut)).slice(sWireStart);
    const sStats = sumTokensFromWire(sWireSlice);
    const sTrace = await readScannedCheckTrace(
      runDataDir,
      sSinceIso,
      [seed.text],
      sStats.userPrompt,
    );
    const afterSnap = await host.readMindSnapshot(mindId);
    const mark = afterSnap
      ? readScannedMark(afterSnap, seed.text, folderDocs, folderId)
      : emptyMark;
    const graded = gradeScannedSentence("one-sentence", pack, seed, mark, {
      wallSec,
      reportCheckCalls: sTrace.reportCheckCalls,
      timesSent: sTrace.sentCountByText.get(seed.text) ?? 0,
      searchCalls: sTrace.searchCalls,
      readPassagesCalls: sTrace.readPassagesCalls,
    });
    cases.push(graded);
    if (!graded.passed && graded.failureReason) {
      errors.push(`one-sentence:${seed.id} (${lang}): ${graded.failureReason}`);
    }
  }

  return {
    repeat: options.repeat,
    lang,
    wholeNoteWallSec,
    wholeNoteAiRequests: trace.modelRequests > 0 ? trace.modelRequests : stats.aiRequests,
    wholeNoteReportCheckCalls: trace.reportCheckCalls,
    wholeNoteSearchCalls: trace.searchCalls,
    wholeNoteReadPassagesCalls: trace.readPassagesCalls,
    wholeNoteUnconfirmedReturned: trace.unconfirmedReturned,
    wholeNoteTokensIn: stats.tokensIn,
    wholeNoteTokensOut: stats.tokensOut,
    cases,
    errors,
    ...(errors.length > 0 && {
      diagnostics: { lastTurn, asks, wireLog: formatWireLog(wireSlice, t0) },
    }),
  };
}

export function renderCheckScannedMarkdown(report: CheckScannedReport): string {
  const lines: string[] = [
    `# Scanned-Document Check Profile — ${report.title} (\`${report.program}\`)`,
    "",
    `- Host: \`${report.host}\`${report.dryRun ? " (dry-run stand-in)" : ""}${report.mode ? ` · mode: \`${report.mode}\`` : ""}`,
    `- Repeats: ${report.repeats} · Languages: ${report.langs.join(", ")}`,
    `- Started: ${report.startedAt}`,
    `- Finished: ${report.finishedAt}`,
    "",
    "## Aggregate pass rates",
    "",
    "| Lang | Scope | Sentence | Expected | Passed | Basis |",
    "| --- | --- | --- | --- | ---: | --- |",
  ];

  const keyOrder: readonly {
    scope: "whole-note" | "one-sentence";
    sentenceId: ScannedSentenceId;
  }[] = [
    { scope: "whole-note", sentenceId: "a" },
    { scope: "whole-note", sentenceId: "b" },
    { scope: "whole-note", sentenceId: "c" },
    { scope: "whole-note", sentenceId: "d" },
    { scope: "one-sentence", sentenceId: "a" },
    { scope: "one-sentence", sentenceId: "c" },
  ];

  for (const lang of report.langs) {
    const langRuns = report.runs.filter((r) => r.lang === lang);
    for (const { scope, sentenceId } of keyOrder) {
      const entries = langRuns.flatMap((r) =>
        r.cases.filter((c) => c.scope === scope && c.sentenceId === sentenceId),
      );
      if (entries.length === 0) continue;
      const passed = entries.filter((e) => e.passed).length;
      const expected = entries[0]?.expected ?? "";
      const bases = [...new Set(entries.map((e) => e.basis))].join(", ");
      lines.push(
        `| ${lang} | ${scope} | (${sentenceId}) ${entries[0]?.label ?? ""} | ${expected} | ${passed}/${entries.length} | ${bases} |`,
      );
    }
  }

  lines.push(
    "",
    "## Per-sentence results",
    "",
    "| Repeat | Lang | Scope | Sentence | State | Reason | Detail | Evidence kept | Evidence doc | Basis | report_check | Re-sends | Search | Read | Seconds | Result |",
    "| ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |",
  );
  for (const run of report.runs) {
    for (const c of run.cases) {
      const reasonCol = c.reason ?? "-";
      const detailCol = c.detail ? c.detail.replaceAll("|", "\\|") : "-";
      const evidenceKeptCol = c.evidenceKept ? "yes" : "no";
      const docCol =
        c.evidenceDocs.length > 0 ? c.evidenceDocs.join(", ").replaceAll("|", "\\|") : "-";
      lines.push(
        `| ${run.repeat} | ${run.lang} | ${c.scope} | (${c.sentenceId}) ${c.label} | ${c.state} | ${reasonCol} | ${detailCol} | ${evidenceKeptCol} | ${docCol} | ${c.basis} | ${c.reportCheckCalls} | ${c.resends} | ${c.searchCalls} | ${c.readPassagesCalls} | ${c.wallSec.toFixed(2)}s | ${c.passed ? "PASS" : `FAIL: ${(c.failureReason ?? "").replaceAll("|", "\\|")}`} |`,
      );
    }
  }

  lines.push(
    "",
    "## Whole-Note Check summary",
    "",
    "| Repeat | Lang | Seconds | AI requests | report_check | Unconfirmed returned | Search | Read | Tokens in | Tokens out | Errors |",
    "| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  );
  for (const run of report.runs) {
    lines.push(
      `| ${run.repeat} | ${run.lang} | ${run.wholeNoteWallSec.toFixed(2)}s | ${run.wholeNoteAiRequests} | ${run.wholeNoteReportCheckCalls} | ${run.wholeNoteUnconfirmedReturned} | ${run.wholeNoteSearchCalls} | ${run.wholeNoteReadPassagesCalls} | ${run.wholeNoteTokensIn ?? "n/a"} | ${run.wholeNoteTokensOut ?? "n/a"} | ${run.errors.length === 0 ? "none" : run.errors.join("; ").replaceAll("|", "\\|")} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}
