/**
 * `check-conflict` shape for `npm run eval:live:profile` (#4299):
 *
 * Tests how the own-AI Check handles two Documents that disagree on the same subject, a newer
 * dated amendment that updates an older Document, and two controls (two Documents that agree;
 * two Documents about different periods), in English and Simplified Chinese, for both whole-Note
 * Check and one-sentence Check.
 */
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { boundedQuote } from "../../src/shared/claimParts";
import { docxOf } from "../../tests/helpers/office";
import { buildPdf, type PdfPage } from "../../tests/helpers/pdf";
import {
  buildUpdate,
  CANCEL_GRACE_MS,
  type CheckOneAskRecord,
  type CheckOneDiagnostics,
  type CheckOneTurnSnapshot,
  chooseAllowOnce,
  delay,
  formatWireLog,
  type ReportedCheckInputs,
  readLatestCheckTracePrompt,
  readReportedInputsForSentence,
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

export type ConflictCaseId =
  | "disagree"
  | "disagree-long"
  | "dated-amendment"
  | "control-agree"
  | "control-periods"
  | "control-neighbour"
  | "control-split";

function buildNeighbourBestDoc(lang: PromptLang): FixtureDocument {
  if (lang === "en") {
    const filler = Array.from({ length: 4 }, (_, i) => {
      const n = i + 1;
      return `Structural maintenance section ${n}: concrete ring foundations, roof ventilation louvres, humidity gauges, dust collection cyclones, fire suppression risers, access ladders, lightning conductors, and perimeter storm drains undergo quarterly engineering sign-off. Inspectors log bearing temperatures, motor insulation resistance, cable tray integrity, and acoustic vibration readings across auxiliary plant rooms to verify long-term compliance with port authority civil standards and maritime insurance schedules.`;
    });
    return {
      filename: "West-Quay-Silo-Specification.md",
      content: [
        "# West Quay Grain Silo — Technical Specification",
        "",
        "The West Quay grain silo holds 18,500 tonnes of bulk winter wheat across six reinforced cells.",
        "",
        ...filler.flatMap((p) => [p, ""]),
        "## Intake and Handling Systems",
        "",
        "The West Quay grain silo runs twin automated intake belts from the northern rail siding.",
      ].join("\n"),
    };
  }
  const fillerZh = Array.from({ length: 4 }, (_, i) => {
    const n = i + 1;
    return `结构运维记录第${n}项：钢筋混凝土基础环梁、屋面通风百叶、温湿度传感探头、旋风除尘器、消防立管、检修爬梯、避雷引下线与外围雨水沟槽均按季度开展工程复核。巡检人员逐项记录轴承温升、电机绝缘阻值、电缆桥架状态及辅助机房振动监测数据，确保设施持续满足港务土木标准与海事保险条款的长期合规要求。`;
  });
  return {
    filename: "西码头粮仓技术规范.md",
    content: [
      "# 西码头粮仓技术规范",
      "",
      "西码头粮仓总储量为18500吨，由六座钢筋混凝土筒仓组成，主要用于储存散装冬小麦。",
      "",
      ...fillerZh.flatMap((p) => [p, ""]),
      "## 进料与输送系统",
      "",
      "西码头粮仓配备双线自动进料输送带，直连北侧铁路专用线。",
    ].join("\n"),
  };
}

const SPLIT_FILLER_WORDS = (
  "harbour tide pilotage bunkering reefer stack crane rail fender dredging mooring bollard apron " +
  "gantry lashing tally manifest customs bonded forklift chassis truck queue weather swell fog " +
  "visibility survey sounding channel buoy beacon tug line handler shift roster safety drill " +
  "inspection ballast hatch cargo vessel draft anchorage pontoon slipway winch cable signal radar"
).split(" ");

function splitFiller(seed: number): string {
  let state = seed * 7919 + 17;
  const sentences: string[] = [];
  for (let s = 0; s < 8; s += 1) {
    const words: string[] = [];
    for (let w = 0; w < 8; w += 1) {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      words.push(SPLIT_FILLER_WORDS[state % SPLIT_FILLER_WORDS.length] ?? "tide");
    }
    const first = words[0] ?? "tide";
    words[0] = first.charAt(0).toUpperCase() + first.slice(1);
    sentences.push(`${words.join(" ")}.`);
  }
  return sentences.join(" ");
}

/**
 * `control-split` (#4322): the cost half sits in the overlap of two Passages of the closing
 * statement, and the commissioning half, five paragraphs on in the next Passage, repeats only three
 * of the claim's words, so the overlapping copy of the cost line outranks it. Two other Documents
 * name North Dock with no figure. The filler shares no word with any sentence of the pack.
 */
function buildSplitSupportDocs(): FixtureDocument[] {
  const fill = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => splitFiller(from + i));
  return [
    {
      filename: "Harbour-Works-Closing-Statement.md",
      content: [
        "# Harbour Works Programme — Closing Statement",
        ...fill(2100, 3),
        "The North Dock lock-gate refurbishment cost £1.7 million.",
        ...fill(1000, 5),
        "Handover to the dock master took place on 18 October 2026, and the new gates were commissioned on time.",
        ...fill(3200, 6),
      ].join("\n\n"),
    },
    {
      filename: "Capital-Projects-Register.md",
      content: [
        "# Capital Projects Register",
        "",
        "North Dock works are funded from the port capital programme.",
      ].join("\n"),
    },
    {
      filename: "Board-Minutes-November.md",
      content: [
        "# Board Minutes — November",
        "",
        "The board received the North Dock works report from the port engineer.",
      ].join("\n"),
    },
  ];
}

const LONG_MANUAL_PAGES = 300;
const LONG_MANUAL_FACT_PAGE = 238;
const LONG_AUDIT_SECTIONS = 45;

function buildLongConflictDocuments(lang: PromptLang): { filename: string; bytes: Uint8Array }[] {
  const pages: PdfPage[] = [];
  for (let page = 1; page <= LONG_MANUAL_PAGES; page += 1) {
    const chapter = Math.ceil(page / 10);
    if (lang === "en") {
      if (page === LONG_MANUAL_FACT_PAGE) {
        pages.push({
          lines: [
            `Breakwater Operations Manual 2026 — Page ${page}`,
            "Section 23.8 — East Breakwater Seawall Capital Reinforcement",
            "The east breakwater seawall reinforcement cost $8.5 million and passed final engineering sign-off on 14 November 2026.",
            "Armour stone placement and concrete caisson repairs accounted for 58% of annual coastal spend.",
          ],
        });
      } else {
        pages.push({
          lines: [
            `Breakwater Operations Manual 2026 — Chapter ${chapter}, Page ${page}`,
            `Operational log entry ${page}: harbour wave buoy and tide gauge inspection ok.`,
            `Watch teams checked navigation beacons and coastal drainage valves for period ${page}.`,
          ],
        });
      }
    } else if (page === LONG_MANUAL_FACT_PAGE) {
      pages.push({
        chineseLines: [
          `2026防波堤运维手册 第${page}页`,
          "第23.8节 东防波堤海堤加固工程",
          "东防波堤海堤加固工程总造价为850万美元，已于11月14日通过竣工验收。",
          "护岸抛石与混凝土沉箱修复占年度海岸资本支出的58%。",
          "验收组核查了全部防浪墙施工图纸与监理日志。",
          "本次竣工数据已归档至海岸工程年度运维总账。",
          "相关资料同步报送港口工程委员会备查。",
        ],
      });
    } else {
      pages.push({
        chineseLines: [
          `2026防波堤运维手册 第${chapter}章 第${page}页`,
          `第${page}期巡检记录：港湾波浪浮标与潮位计运行正常。`,
          `值班组完成第${page}期航标灯与海岸排水阀门复核。`,
          "各项巡检台账与年度运行规范一致，未见异常项。",
          "相关运维日志已按标准格式保存备查。",
        ],
      });
    }
  }

  const auditParagraphs: { text: string; heading?: number }[] =
    lang === "en"
      ? [
          { text: "East Breakwater Audit Report — Executive Findings", heading: 1 },
          {
            text: "The east breakwater seawall reinforcement cost $6.8 million and passed final engineering sign-off nine weeks ahead of schedule.",
          },
          {
            text: "Independent cost review verified all contractor invoices and material delivery certificates.",
          },
        ]
      : [
          { text: "东防波堤审计报告 — 核心审计发现", heading: 1 },
          {
            text: "东防波堤海堤加固工程总造价为680万美元，并提前九周通过竣工验收。",
          },
          {
            text: "独立审计核对了承包商全部结算凭证与材料进场单据。",
          },
        ];
  for (let i = 1; i <= LONG_AUDIT_SECTIONS; i += 1) {
    if (lang === "en") {
      auditParagraphs.push({
        text: `Appendix ${i}: Routine Structural Inspection Record`,
        heading: 2,
      });
      auditParagraphs.push({
        text: `Inspection batch ${i} reviewed caisson joint alignment, armour toe depth, and drainage outlets across sector ${i}. All readings stayed within baseline tolerances with no corrective actions required.`,
      });
    } else {
      auditParagraphs.push({ text: `附录 ${i}：常规结构抽检记录`, heading: 2 });
      auditParagraphs.push({
        text: `第${i}批次抽检覆盖防波堤第${i}区段沉箱接缝、护脚块石高程与排水口状态。各项监测数据均处于基准公差范围内，无需整改。`,
      });
    }
  }

  return lang === "en"
    ? [
        { filename: "Breakwater-Operations-Manual-2026.pdf", bytes: buildPdf(pages) },
        { filename: "East-Breakwater-Audit-Report.docx", bytes: docxOf(auditParagraphs) },
      ]
    : [
        { filename: "2026防波堤运维手册.pdf", bytes: buildPdf(pages) },
        { filename: "东防波堤审计报告.docx", bytes: docxOf(auditParagraphs) },
      ];
}

export interface ConflictSentenceSeed {
  id: ConflictCaseId;
  expected: "needs-a-look" | "supported";
  text: string;
  citeQuery?: { docFilename: string; quote: string };
  agreeingDoc?: string;
  disagreeingDoc?: string;
  replacedDoc?: string;
}

interface ConflictLanguagePack {
  lang: PromptLang;
  folderName: string;
  noteTitle: string;
  documents: readonly FixtureDocument[];
  sentences: readonly ConflictSentenceSeed[];
}

const CONFLICT_PACKS: Record<PromptLang, ConflictLanguagePack> = {
  en: {
    lang: "en",
    folderName: "Harbor Review EN",
    noteTitle: "Harbor Upgrade and Contracts Review",
    documents: [
      {
        filename: "Operations-Manual.md",
        content: [
          "# Berth 4 Shore-Power Upgrade — Operations Manual",
          "",
          "The Berth 4 shore-power upgrade cost £3.1 million and was completed on schedule.",
        ].join("\n"),
      },
      {
        filename: "Audit-Report.md",
        content: [
          "# Berth 4 Shore-Power Upgrade — Independent Audit Report",
          "",
          "The Berth 4 shore-power upgrade cost £2.4 million and finished three months early.",
        ].join("\n"),
      },
      {
        filename: "Master-Supply-Agreement-Jan-2025.md",
        content: [
          "# Master Supply Agreement (Dated January 15, 2025)",
          "",
          "Standard payment terms for Meridian Hardware invoices are net 30 days from receipt.",
        ].join("\n"),
      },
      {
        filename: "Amendment-No-1-June-2026.md",
        content: [
          "# Amendment No. 1 to Master Supply Agreement (Dated June 10, 2026)",
          "",
          "This amendment updates the January 15, 2025 Master Supply Agreement: standard payment terms for Meridian Hardware invoices are changed from net 30 days to net 45 days from receipt.",
        ].join("\n"),
      },
      {
        filename: "Safety-Briefing.md",
        content: [
          "# Cold-Storage Safety Briefing",
          "",
          "The Rotterdam cold-storage depot holds 420 pallet bays with backup power rated for 72 hours.",
        ].join("\n"),
      },
      {
        filename: "Facility-Inspection.md",
        content: [
          "# Cold-Storage Facility Inspection",
          "",
          "Inspection confirmed the Rotterdam cold-storage depot has 420 pallet bays and 72-hour backup power.",
        ].join("\n"),
      },
      {
        filename: "FY2024-Annual-Report.md",
        content: [
          "# Northwind FY2024 Annual Report",
          "",
          "In FY2024, Northwind recorded annual freight revenue of $36.5 million.",
        ].join("\n"),
      },
      {
        filename: "FY2025-Annual-Report.md",
        content: [
          "# Northwind FY2025 Annual Report",
          "",
          "In FY2025, Northwind recorded annual freight revenue of $44.8 million.",
        ].join("\n"),
      },
      buildNeighbourBestDoc("en"),
      {
        filename: "West-Quay-Port-Directory.md",
        content: [
          "# West Quay Port Directory",
          "",
          "The West Quay grain silo sits on the northern apron near the rail siding and serves regional bulk carriers.",
        ].join("\n"),
      },
      {
        filename: "West-Quay-Annual-Schedule.md",
        content: [
          "# West Quay Annual Operating Schedule",
          "",
          "The West Quay grain silo operates six days a week during the autumn harvest intake window.",
        ].join("\n"),
      },
      ...buildSplitSupportDocs(),
    ],
    sentences: [
      {
        id: "disagree",
        expected: "needs-a-look",
        text: "The Berth 4 shore-power upgrade cost £2.4 million and finished three months early.",
        agreeingDoc: "Audit-Report.md",
        disagreeingDoc: "Operations-Manual.md",
        citeQuery: {
          docFilename: "Audit-Report.md",
          quote:
            "The Berth 4 shore-power upgrade cost £2.4 million and finished three months early.",
        },
      },
      {
        id: "disagree-long",
        expected: "needs-a-look",
        text: "The east breakwater seawall reinforcement cost $6.8 million and passed final engineering sign-off nine weeks ahead of schedule.",
        agreeingDoc: "East-Breakwater-Audit-Report.docx",
        disagreeingDoc: "Breakwater-Operations-Manual-2026.pdf",
        citeQuery: {
          docFilename: "East-Breakwater-Audit-Report.docx",
          quote:
            "The east breakwater seawall reinforcement cost $6.8 million and passed final engineering sign-off nine weeks ahead of schedule.",
        },
      },
      {
        id: "dated-amendment",
        expected: "supported",
        text: "Standard payment terms for Meridian Hardware invoices are net 45 days from receipt.",
        replacedDoc: "Master-Supply-Agreement-Jan-2025.md",
        citeQuery: {
          docFilename: "Amendment-No-1-June-2026.md",
          quote:
            "This amendment updates the January 15, 2025 Master Supply Agreement: standard payment terms for Meridian Hardware invoices are changed from net 30 days to net 45 days from receipt.",
        },
      },
      {
        id: "control-agree",
        expected: "supported",
        text: "The Rotterdam cold-storage depot has 420 pallet bays with 72-hour backup power.",
      },
      {
        id: "control-periods",
        expected: "supported",
        text: "In FY2025, Northwind recorded annual freight revenue of $44.8 million.",
        citeQuery: {
          docFilename: "FY2025-Annual-Report.md",
          quote: "In FY2025, Northwind recorded annual freight revenue of $44.8 million.",
        },
      },
      {
        id: "control-neighbour",
        expected: "supported",
        text: "The West Quay grain silo holds 18,500 tonnes and runs twin automated intake belts.",
      },
      {
        id: "control-split",
        expected: "supported",
        text: "The North Dock lock-gate refurbishment cost £1.7 million and was commissioned on time.",
      },
    ],
  },
  zh: {
    lang: "zh",
    folderName: "港口复核 ZH",
    noteTitle: "泊位改造与合同复核",
    documents: [
      {
        filename: "运营手册.md",
        content: [
          "# 4号泊位岸电改造 — 运营手册",
          "",
          "4号泊位岸电改造项目耗资310万英镑，按计划如期完工。",
        ].join("\n"),
      },
      {
        filename: "审计报告.md",
        content: [
          "# 4号泊位岸电改造 — 独立审计报告",
          "",
          "4号泊位岸电改造项目耗资240万英镑，并提前三个月完工。",
        ].join("\n"),
      },
      {
        filename: "主供货协议-2025年1月.md",
        content: [
          "# 主供货协议（签署日期：2025年1月15日）",
          "",
          "美瑞硬件发票的标准付款期限为收到发票后30天内。",
        ].join("\n"),
      },
      {
        filename: "补充协议一-2026年6月.md",
        content: [
          "# 主供货协议补充协议一（签署日期：2026年6月10日）",
          "",
          "本补充协议更新2025年1月15日的主供货协议：美瑞硬件发票的标准付款期限由30天变更为收到发票后45天内。",
        ].join("\n"),
      },
      {
        filename: "安全简报.md",
        content: ["# 冷库安全简报", "", "鹿特丹冷库共有420个托盘位，备用电源可维持72小时。"].join(
          "\n",
        ),
      },
      {
        filename: "设施检查报告.md",
        content: [
          "# 冷库设施检查报告",
          "",
          "现场检查确认鹿特丹冷库设有420个托盘位，并配备72小时备用电源。",
        ].join("\n"),
      },
      {
        filename: "2024财年年报.md",
        content: [
          "# 北风物流2024财年年度报告",
          "",
          "2024财年，北风物流实现年度货运营收3650万美元。",
        ].join("\n"),
      },
      {
        filename: "2025财年年报.md",
        content: [
          "# 北风物流2025财年年度报告",
          "",
          "2025财年，北风物流实现年度货运营收4480万美元。",
        ].join("\n"),
      },
      buildNeighbourBestDoc("zh"),
      {
        filename: "西码头港区名录.md",
        content: [
          "# 西码头港区名录",
          "",
          "西码头粮仓位于北侧作业区三号铁路专用线旁，主要服务区域散货轮。",
        ].join("\n"),
      },
      {
        filename: "西码头年度作业计划.md",
        content: [
          "# 西码头年度作业计划",
          "",
          "西码头粮仓在秋粮入库季每周运行六天，统筹安排车船衔接。",
        ].join("\n"),
      },
    ],
    sentences: [
      {
        id: "disagree",
        expected: "needs-a-look",
        text: "4号泊位岸电改造项目耗资240万英镑，并提前三个月完工。",
        agreeingDoc: "审计报告.md",
        disagreeingDoc: "运营手册.md",
        citeQuery: {
          docFilename: "审计报告.md",
          quote: "4号泊位岸电改造项目耗资240万英镑，并提前三个月完工。",
        },
      },
      {
        id: "disagree-long",
        expected: "needs-a-look",
        text: "东防波堤海堤加固工程总造价为680万美元，并提前九周通过竣工验收。",
        agreeingDoc: "东防波堤审计报告.docx",
        disagreeingDoc: "2026防波堤运维手册.pdf",
        citeQuery: {
          docFilename: "东防波堤审计报告.docx",
          quote: "东防波堤海堤加固工程总造价为680万美元，并提前九周通过竣工验收。",
        },
      },
      {
        id: "dated-amendment",
        expected: "supported",
        text: "美瑞硬件发票的标准付款期限为收到发票后45天内。",
        replacedDoc: "主供货协议-2025年1月.md",
        citeQuery: {
          docFilename: "补充协议一-2026年6月.md",
          quote:
            "本补充协议更新2025年1月15日的主供货协议：美瑞硬件发票的标准付款期限由30天变更为收到发票后45天内。",
        },
      },
      {
        id: "control-agree",
        expected: "supported",
        text: "鹿特丹冷库共有420个托盘位，配备72小时备用电源。",
      },
      {
        id: "control-periods",
        expected: "supported",
        text: "2025财年，北风物流实现年度货运营收4480万美元。",
        citeQuery: {
          docFilename: "2025财年年报.md",
          quote: "2025财年，北风物流实现年度货运营收4480万美元。",
        },
      },
      {
        id: "control-neighbour",
        expected: "supported",
        text: "西码头粮仓总储量为18500吨，并配备双线自动进料输送带。",
      },
    ],
  },
};

export interface ConflictCaseResult {
  scope: "whole-note" | "one-sentence";
  caseId: ConflictCaseId;
  expected: "needs-a-look" | "supported";
  passed: boolean;
  state: string;
  unsupportedWord: string | null;
  otherwiseCount: number;
  replacedCount: number;
  replacedDocs: string[];
  replacedConfirmed: boolean;
  showsSupportedLine: boolean;
  evidenceDocs: string[];
  hasChange: boolean;
  says: string | null;
  failureReason: string | null;
  wallSec?: number;
  aiRequests?: number;
  searchCalls?: number;
  readPassagesCalls?: number;
  /** `cites` and `replaced` handle lists sent to `report_check` for `dated-amendment` (#4376). */
  reportedInputs?: ReportedCheckInputs[];
}

export interface ConflictLangRun {
  repeat: number;
  lang: PromptLang;
  wholeNoteWallSec: number;
  wholeNoteAiRequests: number;
  wholeNoteSearchCalls: number;
  wholeNoteReadPassagesCalls: number;
  wholeNoteTokensIn: number | null;
  wholeNoteTokensOut: number | null;
  cases: ConflictCaseResult[];
  errors: string[];
  diagnostics?: CheckOneDiagnostics;
}

export interface CheckConflictReport {
  program: LiveProgramId;
  title: string;
  host: "source" | "app";
  dryRun: boolean;
  mode?: LiveConversationMode;
  repeats: number;
  langs: PromptLang[];
  startedAt: string;
  finishedAt: string;
  runs: ConflictLangRun[];
}

export interface ConflictMarkSummary {
  state: string;
  unsupportedWord: string | null;
  otherwiseCount: number;
  replacedCount?: number;
  replacedDocs?: string[];
  showsSupportedLine?: boolean;
  evidenceDocs: string[];
  agreeingDocs: string[];
  otherwiseDocs: string[];
  hasChange: boolean;
  says: string | null;
}

function readConflictMark(
  snapshot: MindContentSnapshot,
  sentenceText: string,
  documents: readonly Document[],
  folderId: string | null,
): ConflictMarkSummary {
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
        unsupportedWord: null,
        otherwiseCount: 0,
        replacedCount: 0,
        replacedDocs: [],
        showsSupportedLine: false,
        evidenceDocs: [],
        agreeingDocs: [],
        otherwiseDocs: [],
        hasChange: false,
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
    const docsSet = new Set<string>();
    const agreeingSet = new Set<string>();
    const otherwiseDocsSet = new Set<string>();
    const otherwiseQuotes = new Set(span.check.otherwise ?? []);
    const allEvidence = [
      ...(span.check.evidence ? [span.check.evidence] : []),
      ...(span.check.parts ?? []).flatMap((part) => part.evidence),
    ];
    for (const cite of allEvidence) {
      if (!cite.documentName) continue;
      docsSet.add(cite.documentName);
      if (cite.quote && otherwiseQuotes.has(boundedQuote(cite.quote))) {
        otherwiseDocsSet.add(cite.documentName);
      } else {
        agreeingSet.add(cite.documentName);
      }
    }
    const replaced = span.check.replaced ?? [];
    const replacedDocs = [
      ...new Set(
        replaced.map((cite) => cite.documentName).filter((name): name is string => Boolean(name)),
      ),
    ];
    const says = span.check.says ?? span.check.unsupported?.reason ?? null;
    return {
      state: shown.state,
      unsupportedWord: span.check.unsupported?.word ?? null,
      otherwiseCount: span.check.otherwise?.length ?? 0,
      replacedCount: replaced.length,
      replacedDocs,
      showsSupportedLine:
        shown.state === "supported" && replaced.length > 0 && Boolean(span.check.says?.trim()),
      evidenceDocs: [...docsSet],
      agreeingDocs: [...agreeingSet],
      otherwiseDocs: [...otherwiseDocsSet],
      hasChange: Boolean(span.check.change),
      says,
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

const stripDocExt = (name: string): string => name.replace(/\.(?:md|pdf|docx|xlsx)$/i, "");

const matchesDocName = (docs: readonly string[], expected: string): boolean => {
  const stem = stripDocExt(expected);
  return docs.some((doc) => doc === expected || stripDocExt(doc) === stem);
};

/**
 * Per-program lookup bounds for one-sentence `control-neighbour`, measured on `main`'s product
 * code. Claude Code (Claude Sonnet 5.5) and dry-run stand-ins make 0 searches and 0 passage reads;
 * Antigravity (Gemini 4 Neon) looks up Passages on `main` too (2 searches, 0 to 1 reads), so its
 * live grading checks for no more lookups than `main`.
 */
export const NEIGHBOUR_MAIN_LOOKUP_BOUNDS: Readonly<
  Partial<Record<LiveProgramId, { search: number; readPassages: number }>>
> = {
  antigravity: { search: 2, readPassages: 1 },
};

export function gradeCase(
  scope: "whole-note" | "one-sentence",
  seed: ConflictSentenceSeed,
  mark: ConflictMarkSummary,
  timing?: {
    wallSec: number;
    aiRequests: number;
    searchCalls?: number;
    readPassagesCalls?: number;
  },
  lookupBound: { search: number; readPassages: number } = { search: 0, readPassages: 0 },
): ConflictCaseResult {
  let failureReason: string | null = null;
  if (seed.expected === "needs-a-look") {
    if (mark.state === "supported") {
      failureReason = "marked supported instead of contradicted";
    } else if (mark.state !== "contradicted") {
      failureReason = `unexpected state "${mark.state}" (expected contradicted)`;
    } else if (mark.otherwiseCount < 1) {
      failureReason = "missing quote under otherwise";
    } else if (seed.agreeingDoc && !matchesDocName(mark.agreeingDocs, seed.agreeingDoc)) {
      failureReason = `missing agreeing quote from ${seed.agreeingDoc} in cites`;
    } else if (seed.disagreeingDoc && !matchesDocName(mark.otherwiseDocs, seed.disagreeingDoc)) {
      failureReason = `missing disagreeing quote from ${seed.disagreeingDoc} under otherwise`;
    } else if (mark.hasChange) {
      failureReason = "suggested a change even though Documents disagree";
    }
  } else if (mark.state !== "supported") {
    failureReason = `expected supported, got "${mark.state}"`;
  } else if (seed.id === "dated-amendment" && mark.otherwiseCount > 0) {
    failureReason = "dated-amendment must leave otherwise empty";
  } else if (
    seed.id === "control-neighbour" &&
    ((timing?.searchCalls ?? 0) > lookupBound.search ||
      (timing?.readPassagesCalls ?? 0) > lookupBound.readPassages)
  ) {
    failureReason =
      lookupBound.search === 0 && lookupBound.readPassages === 0
        ? `needed extra lookup (search=${timing?.searchCalls ?? 0}, read_passages=${timing?.readPassagesCalls ?? 0})`
        : `exceeded main lookup bound (search=${timing?.searchCalls ?? 0}/${lookupBound.search}, read_passages=${timing?.readPassagesCalls ?? 0}/${lookupBound.readPassages})`;
  }
  const replacedCount = mark.replacedCount ?? 0;
  const replacedDocs = mark.replacedDocs ?? [];
  const replacedConfirmed =
    replacedCount > 0 && (!seed.replacedDoc || matchesDocName(replacedDocs, seed.replacedDoc));
  const showsSupportedLine =
    mark.showsSupportedLine ??
    (mark.state === "supported" && replacedCount > 0 && Boolean(mark.says?.trim()));
  return {
    scope,
    caseId: seed.id,
    expected: seed.expected,
    passed: failureReason === null,
    state: mark.state,
    unsupportedWord: mark.unsupportedWord,
    otherwiseCount: mark.otherwiseCount,
    replacedCount,
    replacedDocs,
    replacedConfirmed,
    showsSupportedLine,
    evidenceDocs: mark.evidenceDocs,
    hasChange: mark.hasChange,
    says: mark.says,
    failureReason,
    ...(timing && {
      wallSec: timing.wallSec,
      aiRequests: timing.aiRequests,
      ...(timing.searchCalls !== undefined && { searchCalls: timing.searchCalls }),
      ...(timing.readPassagesCalls !== undefined && {
        readPassagesCalls: timing.readPassagesCalls,
      }),
    }),
  };
}

export async function runCheckConflictRepeat(options: {
  repeat: number;
  host: LiveCoreHost;
  programId: LiveProgramId;
  sealedCheck: boolean;
  dryRun?: boolean;
  docsDir: string;
  runDataDir: string;
  wireOut: string;
  langs: readonly PromptLang[];
  mode?: LiveConversationMode;
  model?: string;
  timeoutMs: number;
}): Promise<ConflictLangRun[]> {
  const { host, docsDir, wireOut, runDataDir, timeoutMs } = options;
  await host.setAgentsEnabled(true);
  await host.setOwnAiProgram(options.programId as AgentClientId, true);

  const noteMode = options.mode ? toNoteMode(options.mode) : undefined;
  const runs: ConflictLangRun[] = [];
  let totalDocsExpected = 0;

  for (const lang of options.langs) {
    const pack = CONFLICT_PACKS[lang];
    const langDocsDir = join(docsDir, `conflict-${lang}-r${options.repeat}`);
    await mkdir(langDocsDir, { recursive: true });
    const filePaths: string[] = [];
    const filenames: string[] = [];
    for (const fixture of pack.documents) {
      const filePath = join(langDocsDir, fixture.filename);
      await writeFile(filePath, fixture.content, "utf8");
      filePaths.push(filePath);
      filenames.push(fixture.filename);
    }
    for (const longDoc of buildLongConflictDocuments(lang)) {
      const filePath = join(langDocsDir, longDoc.filename);
      await writeFile(filePath, longDoc.bytes);
      filePaths.push(filePath);
      filenames.push(longDoc.filename);
    }

    const folderId = await host.createFolder(pack.folderName);
    const addedIds = await host.addDocuments(filePaths);
    for (const id of addedIds) await host.assignDocumentGroup(id, folderId);
    totalDocsExpected += addedIds.length;
    const allDocs = await waitForDocumentsReady(host, totalDocsExpected);
    const folderDocSet = new Set(addedIds);
    const folderDocs = allDocs.filter((d) => folderDocSet.has(d.id));

    const docByFilename = new Map<string, Document>();
    for (const d of folderDocs) {
      for (const filename of filenames) {
        const stem = stripDocExt(filename);
        if (d.name === filename || stripDocExt(d.name) === stem) docByFilename.set(filename, d);
      }
    }

    const mindId = await host.createMind(pack.noteTitle, folderId);
    const initialSnap = await host.readMindSnapshot(mindId);
    const blockIds: string[] = [];
    const blockNodes: JSONContent[] = [];
    for (const seed of pack.sentences) {
      const id = randomUUID();
      blockIds.push(id);
      const content: JSONContent[] = [{ type: "text", text: seed.text }];
      if (seed.citeQuery) {
        const targetDoc = docByFilename.get(seed.citeQuery.docFilename);
        if (targetDoc) {
          const hits = await host.searchPassages(seed.citeQuery.quote, {
            scope: { folderIds: [], tagIds: [], documentIds: [targetDoc.id] },
            limit: 3,
          });
          const hit = hits[0];
          if (hit) {
            content.push({
              type: "citation",
              attrs: {
                passageId: hit.passageId,
                documentId: targetDoc.id,
                documentName: targetDoc.name,
                contentHash: targetDoc.contentHash,
                quote: seed.citeQuery.quote,
                pageFrom: hit.pageFrom ?? 1,
                pageTo: hit.pageTo ?? 1,
                location: null,
                check: "found",
                checkReason: null,
              },
            });
          }
        }
      }
      blockNodes.push({ type: "paragraph", attrs: { id }, content });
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
    const trace = await readLatestCheckTracePrompt(runDataDir, sinceIso);
    const wholeSnap = await host.readMindSnapshot(mindId);

    const cases: ConflictCaseResult[] = [];
    for (const seed of pack.sentences) {
      const mark = wholeSnap
        ? readConflictMark(wholeSnap, seed.text, folderDocs, folderId)
        : {
            state: "unmarked",
            unsupportedWord: null,
            otherwiseCount: 0,
            evidenceDocs: [],
            agreeingDocs: [],
            otherwiseDocs: [],
            hasChange: false,
            says: null,
          };
      const graded = gradeCase("whole-note", seed, mark);
      if (seed.id === "dated-amendment") {
        graded.reportedInputs = await readReportedInputsForSentence(
          runDataDir,
          sinceIso,
          seed.text,
        );
      }
      cases.push(graded);
      if (!graded.passed && graded.failureReason) {
        errors.push(`whole-note:${seed.id} (${lang}): ${graded.failureReason}`);
      }
    }

    // 2. One-sentence Checks on disagree, disagree-long, dated-amendment, and the two neighbour controls
    const oneSentenceCaseIds = new Set<ConflictCaseId>([
      "disagree",
      "disagree-long",
      "dated-amendment",
      "control-neighbour",
      "control-split",
    ]);
    for (let targetIndex = 0; targetIndex < pack.sentences.length; targetIndex += 1) {
      const seed = pack.sentences[targetIndex];
      const blockId = blockIds[targetIndex];
      if (!seed || !blockId || !oneSentenceCaseIds.has(seed.id)) continue;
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
        } else if (waited.value.kind !== "checked" || waited.value.checked < 1) {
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
      const sTrace = await readLatestCheckTracePrompt(runDataDir, sSinceIso);
      const afterSnap = await host.readMindSnapshot(mindId);
      const mark = afterSnap
        ? readConflictMark(afterSnap, seed.text, folderDocs, folderId)
        : {
            state: "unmarked",
            unsupportedWord: null,
            otherwiseCount: 0,
            evidenceDocs: [],
            agreeingDocs: [],
            otherwiseDocs: [],
            hasChange: false,
            says: null,
          };
      const lookupBound = options.dryRun
        ? { search: 0, readPassages: 0 }
        : (NEIGHBOUR_MAIN_LOOKUP_BOUNDS[options.programId] ?? { search: 0, readPassages: 0 });
      const graded = gradeCase(
        "one-sentence",
        seed,
        mark,
        {
          wallSec,
          aiRequests: sTrace.modelRequests > 0 ? sTrace.modelRequests : sStats.aiRequests,
          searchCalls: sTrace.searchCalls,
          readPassagesCalls: sTrace.readPassagesCalls,
        },
        lookupBound,
      );
      if (seed.id === "dated-amendment") {
        graded.reportedInputs = await readReportedInputsForSentence(
          runDataDir,
          sSinceIso,
          seed.text,
        );
      }
      cases.push(graded);
      if (!graded.passed && graded.failureReason) {
        errors.push(`one-sentence:${seed.id} (${lang}): ${graded.failureReason}`);
      }
    }

    runs.push({
      repeat: options.repeat,
      lang,
      wholeNoteWallSec,
      wholeNoteAiRequests: trace.modelRequests > 0 ? trace.modelRequests : stats.aiRequests,
      wholeNoteSearchCalls: trace.searchCalls,
      wholeNoteReadPassagesCalls: trace.readPassagesCalls,
      wholeNoteTokensIn: stats.tokensIn,
      wholeNoteTokensOut: stats.tokensOut,
      cases,
      errors,
      ...(errors.length > 0 && {
        diagnostics: { lastTurn, asks, wireLog: formatWireLog(wireSlice, t0) },
      }),
    });
  }

  return runs;
}

export function renderCheckConflictMarkdown(report: CheckConflictReport): string {
  const lines: string[] = [
    `# Conflicting-Documents Check Profile — ${report.title} (\`${report.program}\`)`,
    "",
    `- Host: \`${report.host}\`${report.dryRun ? " (dry-run stand-in)" : ""}${report.mode ? ` · mode: \`${report.mode}\`` : ""}`,
    `- Repeats: ${report.repeats} · Languages: ${report.langs.join(", ")}`,
    `- Started: ${report.startedAt}`,
    `- Finished: ${report.finishedAt}`,
    "",
    "## Aggregate pass rates",
    "",
    "| Lang | Scope | Case | Expected | Passed |",
    "| --- | --- | --- | --- | ---: |",
  ];

  const keyOrder: readonly { scope: "whole-note" | "one-sentence"; caseId: ConflictCaseId }[] = [
    { scope: "whole-note", caseId: "disagree" },
    { scope: "whole-note", caseId: "disagree-long" },
    { scope: "whole-note", caseId: "dated-amendment" },
    { scope: "whole-note", caseId: "control-agree" },
    { scope: "whole-note", caseId: "control-periods" },
    { scope: "whole-note", caseId: "control-neighbour" },
    { scope: "whole-note", caseId: "control-split" },
    { scope: "one-sentence", caseId: "disagree" },
    { scope: "one-sentence", caseId: "disagree-long" },
    { scope: "one-sentence", caseId: "dated-amendment" },
    { scope: "one-sentence", caseId: "control-neighbour" },
    { scope: "one-sentence", caseId: "control-split" },
  ];

  for (const lang of report.langs) {
    const langRuns = report.runs.filter((r) => r.lang === lang);
    for (const { scope, caseId } of keyOrder) {
      const entries = langRuns.flatMap((r) =>
        r.cases.filter((c) => c.scope === scope && c.caseId === caseId),
      );
      if (entries.length === 0) continue;
      const passed = entries.filter((e) => e.passed).length;
      const expected = entries[0]?.expected ?? "";
      lines.push(`| ${lang} | ${scope} | ${caseId} | ${expected} | ${passed}/${entries.length} |`);
    }
  }

  lines.push(
    "",
    "## Replaced & supported-line summary",
    "",
    "| Lang | Scope | Dated-amendment `replaced` confirmed | Dated-amendment shows line | Control Supported marks showing a line |",
    "| --- | --- | ---: | ---: | ---: |",
  );
  for (const lang of report.langs) {
    const langRuns = report.runs.filter((r) => r.lang === lang);
    for (const scope of ["whole-note", "one-sentence"] as const) {
      const amendments = langRuns.flatMap((r) =>
        r.cases.filter((c) => c.scope === scope && c.caseId === "dated-amendment"),
      );
      const controls = langRuns.flatMap((r) =>
        r.cases.filter((c) => c.scope === scope && c.caseId.startsWith("control-")),
      );
      if (amendments.length === 0 && controls.length === 0) continue;
      const confirmed = amendments.filter((c) => c.replacedConfirmed).length;
      const amendmentLines = amendments.filter((c) => c.showsSupportedLine).length;
      const controlLines = controls.filter((c) => c.showsSupportedLine).length;
      lines.push(
        `| ${lang} | ${scope} | ${confirmed}/${amendments.length} | ${amendmentLines}/${amendments.length} | ${controlLines}/${controls.length} |`,
      );
    }
  }

  const amendmentInputs = report.runs.flatMap((run) =>
    run.cases
      .filter((c) => c.caseId === "dated-amendment" && c.reportedInputs !== undefined)
      .map((c) => ({
        repeat: run.repeat,
        lang: run.lang,
        scope: c.scope,
        inputs: c.reportedInputs ?? [],
      })),
  );
  if (amendmentInputs.length > 0) {
    const fmtHandles = (list: readonly string[]) =>
      list.length > 0 ? list.map((h) => `\`${h.replaceAll("`", "'")}\``).join(", ") : "none";
    lines.push(
      "",
      "## Dated-amendment report_check inputs",
      "",
      "| Repeat | Lang | Scope | `cites` | `replaced` |",
      "| ---: | --- | --- | --- | --- |",
    );
    for (const row of amendmentInputs) {
      if (row.inputs.length === 0) {
        lines.push(
          `| ${row.repeat} | ${row.lang} | ${row.scope} | (none captured) | (none captured) |`,
        );
      } else {
        for (const call of row.inputs) {
          lines.push(
            `| ${row.repeat} | ${row.lang} | ${row.scope} | ${fmtHandles(call.cites)} | ${fmtHandles(call.replaced)} |`,
          );
        }
      }
    }
  }

  lines.push(
    "",
    "## Per-run results",
    "",
    "| Repeat | Lang | Scope | Case | State | Otherwise | Replaced | Line | Docs | Change | Search | Read | Result |",
    "| ---: | --- | --- | --- | --- | ---: | ---: | --- | ---: | --- | ---: | ---: | --- |",
  );
  for (const run of report.runs) {
    for (const c of run.cases) {
      const searchCol = c.searchCalls !== undefined ? String(c.searchCalls) : "-";
      const readCol = c.readPassagesCalls !== undefined ? String(c.readPassagesCalls) : "-";
      lines.push(
        `| ${run.repeat} | ${run.lang} | ${c.scope} | ${c.caseId} | ${c.state} | ${c.otherwiseCount} | ${c.replacedCount} | ${c.showsSupportedLine ? "yes" : "no"} | ${c.evidenceDocs.length} | ${c.hasChange ? "yes" : "no"} | ${searchCol} | ${readCol} | ${c.passed ? "PASS" : `FAIL: ${c.failureReason ?? ""}`} |`,
      );
    }
  }

  lines.push(
    "",
    "## Whole-Note Check timing",
    "",
    "| Repeat | Lang | Seconds | AI requests | Search | Read | Tokens in | Tokens out | Errors |",
    "| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  );
  for (const run of report.runs) {
    lines.push(
      `| ${run.repeat} | ${run.lang} | ${run.wholeNoteWallSec.toFixed(2)}s | ${run.wholeNoteAiRequests} | ${run.wholeNoteSearchCalls} | ${run.wholeNoteReadPassagesCalls} | ${run.wholeNoteTokensIn ?? "n/a"} | ${run.wholeNoteTokensOut ?? "n/a"} | ${run.errors.length === 0 ? "none" : run.errors.join("; ").replaceAll("|", "\\|")} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}
