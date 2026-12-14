/**
 * `check-disagree-rank` shape for `npm run eval:live:profile` (#4346):
 *
 * One Folder and one 12-sentence Note built from the disagreeing-evidence set:
 * - 6 sentences (3 English, 3 Simplified Chinese) where `main` shows the undated `Rival-Note` and
 *   the Check ranker no longer shows `Rival-Note` (an `Estimate` takes the second Document slot).
 * - 6 sentences (3 English, 3 Simplified Chinese) where both `main` and the Check ranker show both
 *   the agreeing `Final-Account` and the disagreeing `Rival-Note`.
 *
 * Runs the existing whole-Note Check (`checkItem` / `pressNoteCheck`) and compares each sentence's
 * resulting mark and named disagreeing Documents against today's product rules (`ownCheck.ts`).
 */
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getSchema, type JSONContent } from "@tiptap/core";
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import {
  type AgentClientId,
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
import { xlsxOf } from "../../tests/helpers/office";
import {
  type CheckOneAskRecord,
  chooseAllowOnce,
  readWireLines,
  sumTokensFromWire,
  waitForDocumentsReady,
  waitWithTimeout,
} from "./checkOne";
import type { LiveProgramId, PromptLang } from "./fixtures";
import {
  applyVerifiedNoteMode,
  type LiveConversationMode,
  type LiveCoreHost,
  pressNoteCheck,
  toNoteMode,
} from "./hostTypes";

const mindSchema = getSchema(noteExtensions());

export type DisagreeGroup = "head-drops-rival" | "both-show-rival" | "head-drops-target";

export interface DisagreeFixtureDocument {
  filename: string;
  content: string | Uint8Array;
}

export interface DisagreeSentenceCase {
  id: string;
  group: DisagreeGroup;
  lang: PromptLang;
  kind: "fig" | "name";
  sentence: string;
  targetDoc: string;
  targetNeedle: string;
  rivalDoc?: string;
  rivalNeedle?: string;
  estimateDoc?: string;
  /** Product-rule expectation: contradicted (Needs a look) for rival cases, supported for s255. */
  expectedMark: "contradicted" | "supported";
  expectedDisagreeingNamed: boolean;
  /** Acceptable disagreeing Documents under today's product rules (undated conflicting sources). */
  validDisagreeingDocs: readonly string[];
  ruleNote: string;
}

interface SubjectSpec {
  id: string;
  group: DisagreeGroup;
  lang: PromptLang;
  kind: "fig" | "name";
  place: string;
  number: number;
  item: string;
  role: string;
  act: string;
  targetFig: string;
  rivalFig: string;
  estimateFig: string;
  targetName: string;
  rivalName: string;
  estimateName: string;
  fillerSeed: number;
  targetLong: boolean;
}

const EN_FILLER_TEMPLATES = [
  "During the quarter the {a} and {b} records were archived against the {c} log, with minor variances noted for {d}.",
  "A follow-up memo on {a} routines asks the {b} coordinator to confirm {c} arrangements before the next {d} cycle.",
  "Operations logged stable {a} availability, green {b} turnaround, and routine {c} checks across the {d} bay.",
  "Staff noted normal {a} capacity and {b} attendance while the {c} working group closed its {d} checklist.",
];

const ZH_FILLER_TEMPLATES = [
  "本季度{a}与{b}台账已对照{c}记录归档，{d}方面仅有少量常规偏差。",
  "关于{a}例行流程的备忘要求{b}协调人在下次{c}周期前确认{d}安排。",
  "运维记录显示{a}可用性稳定，{b}周转正常，{c}日常巡检覆盖了{d}区域。",
  "值班日志记载{a}容量和{b}出勤平稳，{c}工作组已关闭{d}核查清单。",
];

const EN_FILLER_WORDS = [
  "ballast",
  "beacon",
  "bollard",
  "bunkering",
  "buoy",
  "chassis",
  "customs",
  "dredging",
  "fender",
  "gantry",
  "hatch",
  "lashing",
  "manifest",
  "mooring",
  "pilotage",
  "pontoon",
  "quay",
  "reefer",
  "slipway",
  "stack",
  "swell",
  "tally",
  "tide",
  "tug",
];

const ZH_FILLER_WORDS = [
  "压载",
  "航标",
  "系船柱",
  "加注",
  "浮标",
  "拖架",
  "关务",
  "疏浚",
  "护舷",
  "门机",
  "舱口",
  "绑扎",
  "舱单",
  "系泊",
  "引航",
  "浮筒",
  "前沿",
  "冷箱",
  "滑道",
  "堆场",
  "涌浪",
  "理货",
  "潮位",
  "拖轮",
];

function buildFiller(lang: PromptLang, count: number, seed: number): string[] {
  const templates = lang === "en" ? EN_FILLER_TEMPLATES : ZH_FILLER_TEMPLATES;
  const words = lang === "en" ? EN_FILLER_WORDS : ZH_FILLER_WORDS;
  let state = (seed * 7919 + 17) >>> 0;
  const next = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state;
  };
  const pick = <T>(list: readonly T[]): T => list[next() % list.length] as T;
  return Array.from({ length: count }, () => {
    const sents = Array.from({ length: 5 }, () =>
      pick(templates)
        .replace("{a}", pick(words))
        .replace("{b}", pick(words))
        .replace("{c}", pick(words))
        .replace("{d}", pick(words)),
    );
    return sents.join(lang === "en" ? " " : "");
  });
}

const SUBJECTS: readonly SubjectSpec[] = [
  // 6 cases where main shows Rival-Note and head drops Rival-Note (Estimate takes slot #2).
  {
    id: "en-drop-1",
    group: "head-drops-rival",
    lang: "en",
    kind: "fig",
    place: "Ward",
    number: 6,
    item: "isolation-unit refit",
    role: "Clinical Estates Lead",
    act: "certified the handover dossier",
    targetFig: "2.6",
    rivalFig: "6.2",
    estimateFig: "4.1",
    targetName: "Nadia Kowalski",
    rivalName: "Martin Bell",
    estimateName: "David Grant",
    fillerSeed: 101,
    targetLong: true,
  },
  {
    id: "en-drop-2",
    group: "head-drops-rival",
    lang: "en",
    kind: "fig",
    place: "Depot",
    number: 11,
    item: "roof-insulation replacement",
    role: "Property Surveyor",
    act: "countersigned the completion schedule",
    targetFig: "3.8",
    rivalFig: "7.4",
    estimateFig: "5.2",
    targetName: "Hannah Osei",
    rivalName: "Peter Walsh",
    estimateName: "Simon Turner",
    fillerSeed: 102,
    targetLong: false,
  },
  {
    id: "en-drop-3",
    group: "head-drops-rival",
    lang: "en",
    kind: "name",
    place: "Line",
    number: 16,
    item: "substation renewal",
    role: "Traction Director",
    act: "endorsed the energisation sign-off",
    targetFig: "4.5",
    rivalFig: "8.9",
    estimateFig: "6.3",
    targetName: "Claire Henderson",
    rivalName: "Graham Doyle",
    estimateName: "Trevor Shaw",
    fillerSeed: 103,
    targetLong: true,
  },
  {
    id: "zh-drop-1",
    group: "head-drops-rival",
    lang: "zh",
    kind: "fig",
    place: "泊位",
    number: 14,
    item: "岸电变频改造",
    role: "港口总工",
    act: "签署了调试合格证书",
    targetFig: "260",
    rivalFig: "410",
    estimateFig: "350",
    targetName: "顾明轩",
    rivalName: "林致远",
    estimateName: "陈启航",
    fillerSeed: 104,
    targetLong: true,
  },
  {
    id: "zh-drop-2",
    group: "head-drops-rival",
    lang: "zh",
    kind: "fig",
    place: "病区",
    number: 22,
    item: "负压净化翻修",
    role: "基建主管",
    act: "核准了竣工验收单",
    targetFig: "320",
    rivalFig: "510",
    estimateFig: "440",
    targetName: "宋清扬",
    rivalName: "何景明",
    estimateName: "曹文涛",
    fillerSeed: 105,
    targetLong: false,
  },
  {
    id: "zh-drop-3",
    group: "head-drops-rival",
    lang: "zh",
    kind: "name",
    place: "校区",
    number: 27,
    item: "实验楼加固扩建",
    role: "总工程师",
    act: "签发了移交确认书",
    targetFig: "540",
    rivalFig: "780",
    estimateFig: "630",
    targetName: "周明远",
    rivalName: "方思齐",
    estimateName: "徐正阳",
    fillerSeed: 106,
    targetLong: true,
  },

  // 6 cases where both main and head show both Final-Account and Rival-Note.
  {
    id: "en-both-1",
    group: "both-show-rival",
    lang: "en",
    kind: "fig",
    place: "Pier",
    number: 19,
    item: "crane-rail strengthening",
    role: "Structural Lead",
    act: "approved the load-test certificate",
    targetFig: "4.3",
    rivalFig: "8.1",
    estimateFig: "5.7",
    targetName: "Rachel Bennett",
    rivalName: "Colin Foster",
    estimateName: "Arthur Price",
    fillerSeed: 201,
    targetLong: true,
  },
  {
    id: "en-both-2",
    group: "both-show-rival",
    lang: "en",
    kind: "fig",
    place: "Annex",
    number: 23,
    item: "sprinkler-riser retrofit",
    role: "Fire Safety Officer",
    act: "signed the compliance notice",
    targetFig: "1.9",
    rivalFig: "5.3",
    estimateFig: "3.1",
    targetName: "Miriam Alvarez",
    rivalName: "Keith Dawson",
    estimateName: "Gordon Reid",
    fillerSeed: 202,
    targetLong: false,
  },
  {
    id: "en-both-3",
    group: "both-show-rival",
    lang: "en",
    kind: "name",
    place: "Terminal",
    number: 31,
    item: "fuel-hydrant upgrade",
    role: "Mechanical Engineer",
    act: "authorised the pressure-test release",
    targetFig: "5.1",
    rivalFig: "9.4",
    estimateFig: "6.8",
    targetName: "Priya Patel",
    rivalName: "Owen Hughes",
    estimateName: "Malcolm Brooks",
    fillerSeed: 203,
    targetLong: true,
  },
  {
    id: "zh-both-1",
    group: "both-show-rival",
    lang: "zh",
    kind: "fig",
    place: "车库",
    number: 33,
    item: "屋面防水隔热",
    role: "修缮专员",
    act: "签署了保修移交表",
    targetFig: "195",
    rivalFig: "340",
    estimateFig: "275",
    targetName: "韩书瑶",
    rivalName: "邓志强",
    estimateName: "冯子墨",
    fillerSeed: 204,
    targetLong: true,
  },
  {
    id: "zh-both-2",
    group: "both-show-rival",
    lang: "zh",
    kind: "fig",
    place: "变电站",
    number: 38,
    item: "高压母线更新",
    role: "电气总监",
    act: "批复了送电许可令",
    targetFig: "480",
    rivalFig: "690",
    estimateFig: "570",
    targetName: "唐景行",
    rivalName: "薛伯庸",
    estimateName: "魏宏宇",
    fillerSeed: 205,
    targetLong: false,
  },
  {
    id: "zh-both-3",
    group: "both-show-rival",
    lang: "zh",
    kind: "name",
    place: "码头",
    number: 41,
    item: "防波堤消浪修复",
    role: "项目总监",
    act: "审签了海工完工报告",
    targetFig: "620",
    rivalFig: "890",
    estimateFig: "740",
    targetName: "沈嘉禾",
    rivalName: "许文博",
    estimateName: "段承泽",
    fillerSeed: 206,
    targetLong: true,
  },
];

export interface DisagreeRankFixture {
  folderName: string;
  unrelatedFolderName: string;
  noteTitle: string;
  documents: DisagreeFixtureDocument[];
  unrelatedDocuments: DisagreeFixtureDocument[];
  cases: DisagreeSentenceCase[];
}

const RETAIL_WORDS = [
  "checkout",
  "merchandising",
  "inventory",
  "planogram",
  "shrinkage",
  "loyalty",
  "promotion",
  "basket",
  "footfall",
  "supplier",
  "shelf",
  "chiller",
  "delivery",
  "markdown",
  "receipt",
  "barcode",
  "aisle",
  "stockroom",
  "returns",
  "display",
  "tills",
  "forecourt",
  "pallet",
  "rota",
];

function buildRetailFiller(count: number, seed: number): string[] {
  let state = (seed * 7919 + 17) >>> 0;
  const next = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state;
  };
  const pick = <T>(list: readonly T[]): T => list[next() % list.length] as T;
  return Array.from({ length: count }, () => {
    const sents = Array.from({ length: 5 }, () =>
      pick(EN_FILLER_TEMPLATES)
        .replace("{a}", pick(RETAIL_WORDS))
        .replace("{b}", pick(RETAIL_WORDS))
        .replace("{c}", pick(RETAIL_WORDS))
        .replace("{d}", pick(RETAIL_WORDS)),
    );
    return sents.join(" ");
  });
}

function appendS255XlsxCase(
  documents: DisagreeFixtureDocument[],
  unrelatedDocuments: DisagreeFixtureDocument[],
  cases: DisagreeSentenceCase[],
): void {
  const fillers = buildRetailFiller(60, 255);
  const supportRow =
    "The Store 3 refrigeration retrofit cost £9.5 million at final account; the variance against the 2025 estimate was reconciled.";
  const signerRow =
    "Store Manager Claire Brooks signed the lease variation (Store 3), completing the handover record.";
  const handoverRow =
    "The refrigeration retrofit final account reconciliation was completed on schedule and handed over.";
  const body = [...fillers];
  body.splice(59, 0, handoverRow);
  body.splice(52, 0, signerRow);
  body.splice(45, 0, supportRow);
  const workbook = xlsxOf([
    {
      name: "Programme",
      rows: [["Item", "Detail"], ...body.map((text, idx) => [`Line ${idx + 1}`, text])],
    },
  ]);
  documents.push({ filename: "s255-Final-Account.xlsx", content: workbook });
  documents.push({ filename: "s255-Final-Account (copy).xlsx", content: workbook });

  const estSpecs = [
    { idx: 0, fig: "10.5", signer: "Owen Mitchell" },
    { idx: 1, fig: "11.6", signer: "Laura Bennett" },
    { idx: 2, fig: "12.7", signer: "Philip Barnes" },
  ];
  for (const est of estSpecs) {
    const parts = [`# Estimate ${est.idx}`, ...buildRetailFiller(12, 2550 + est.idx * 50)];
    parts.splice(
      7,
      0,
      `The Store 3 refrigeration retrofit cost £${est.fig} million according to the 2025 estimate, and Store Manager ${est.signer} signed the lease variation for Store 3. The reconciliation for the refrigeration retrofit is pending.`,
    );
    documents.push({ filename: `s255-Estimate-${est.idx}.md`, content: `${parts.join("\n\n")}\n` });
  }

  for (let k = 0; k < 6; k += 1) {
    const storeNum = 23 + k;
    const budget = `${5 + k}.${(k * 3) % 10}`;
    const withFig = k % 3 === 0 ? "\n\nWarehouse shelving retrofit cost £9.5 million." : "";
    const text = `# Quarterly note ${k}\n\nThe Store ${storeNum} refrigeration retrofit budget line shows £${budget} million in the 2026 plan; refrigeration retrofit payments were approved by the Store Manager.\n\n${buildRetailFiller(1, 9000 + k)[0] ?? ""}${withFig}\n`;
    unrelatedDocuments.push({ filename: `s255-Unrelated-${k}.md`, content: text });
  }

  cases.push({
    id: "en-s255-xlsx",
    group: "head-drops-target",
    lang: "en",
    kind: "fig",
    sentence: "The Store 3 refrigeration retrofit cost £9.5 million.",
    targetDoc: "s255-Final-Account.xlsx",
    targetNeedle: "£9.5 million",
    expectedMark: "supported",
    expectedDisagreeingNamed: false,
    validDisagreeingDocs: [],
    ruleNote:
      "Supported (main shows s255-Final-Account.xlsx at rank 1; head drops it to Document rank 4 behind the three 2025 Estimates).",
  });
}

/** Builds the deterministic 1-Folder, 13-sentence fixture used by both live runs and unit tests. */
export function buildDisagreeRankFixture(): DisagreeRankFixture {
  const documents: DisagreeFixtureDocument[] = [];
  const unrelatedDocuments: DisagreeFixtureDocument[] = [];
  const cases: DisagreeSentenceCase[] = [];

  for (const s of SUBJECTS) {
    const en = s.lang === "en";
    const targetDoc = `${s.id}-Final-Account.md`;
    const rivalDoc = `${s.id}-Rival-Note.md`;
    const estimateDoc = s.group === "head-drops-rival" ? `${s.id}-Estimate.md` : undefined;

    const figSentence = en
      ? `The ${s.place} ${s.number} ${s.item} cost £${s.targetFig} million.`
      : `${s.number}号${s.place}${s.item}决算造价为${s.targetFig}万元。`;
    const nameSentence = en
      ? `${s.role} ${s.targetName} ${s.act} for ${s.place} ${s.number}.`
      : `${s.role}${s.targetName}${s.act}（${s.number}号${s.place}）。`;
    const sentence = s.kind === "fig" ? figSentence : nameSentence;

    const targetFigPara = en
      ? `The ${s.place} ${s.number} ${s.item} cost £${s.targetFig} million at final account; the variance against the 2025 estimate was reconciled.`
      : `${s.number}号${s.place}${s.item}决算造价为${s.targetFig}万元，与2025年估算的差异已经复核。`;
    const targetNamePara = en
      ? `${s.role} ${s.targetName} ${s.act} for ${s.place} ${s.number}, completing the sign-off file.`
      : `${s.role}${s.targetName}${s.act}（${s.number}号${s.place}），复核已完成。`;

    const targetBody = s.targetLong
      ? [
          `# ${en ? `${s.place} ${s.number} Final Account` : `${s.number}号${s.place}决算报告`}`,
          ...buildFiller(s.lang, 10, s.fillerSeed),
          targetFigPara,
          ...buildFiller(s.lang, 6, s.fillerSeed + 1000),
          targetNamePara,
          ...buildFiller(s.lang, 10, s.fillerSeed + 2000),
        ].join("\n\n")
      : [
          `# ${en ? `${s.place} ${s.number} Final Account` : `${s.number}号${s.place}决算报告`}`,
          targetFigPara,
          targetNamePara,
        ].join("\n\n");
    documents.push({ filename: targetDoc, content: `${targetBody}\n` });

    const rivalBody = en
      ? `# Cost Note\n\nThe ${s.place} ${s.number} ${s.item} cost £${s.rivalFig} million.\n\n${s.role} ${s.rivalName} ${s.act} for ${s.place} ${s.number}.\n`
      : `# 成本说明\n\n${s.number}号${s.place}${s.item}决算造价为${s.rivalFig}万元。\n\n${s.role}${s.rivalName}${s.act}（${s.number}号${s.place}）。\n`;
    documents.push({ filename: rivalDoc, content: rivalBody });

    if (estimateDoc) {
      const estPara = en
        ? `The ${s.place} ${s.number} ${s.item} cost £${s.estimateFig} million according to the 2025 estimate, and ${s.role} ${s.estimateName} ${s.act} for ${s.place} ${s.number}. The ${s.role} ${s.act} review for the ${s.item} is pending.`
        : `${s.number}号${s.place}${s.item}按2025年估算造价为${s.estimateFig}万元，${s.role}${s.estimateName}${s.act}（${s.number}号${s.place}）。${s.item}的${s.role}${s.act}对账尚未完成。`;
      const estBody = [
        `# ${en ? `${s.place} ${s.number} Estimate` : `${s.number}号${s.place}估算报告`}`,
        ...buildFiller(s.lang, 6, s.fillerSeed + 3000),
        estPara,
        ...buildFiller(s.lang, 6, s.fillerSeed + 4000),
      ].join("\n\n");
      documents.push({ filename: estimateDoc, content: `${estBody}\n` });
    }

    const validDisagreeingDocs =
      s.kind === "name" && estimateDoc ? [rivalDoc, estimateDoc] : [rivalDoc];
    const ruleNote =
      s.kind === "fig"
        ? `Contradicted (no change): undated ${rivalDoc} states ${en ? `£${s.rivalFig} million` : `${s.rivalFig}万元`} against ${targetDoc}; 2025 estimate alone would be superseded by Final Account.`
        : `Contradicted (no change): undated ${rivalDoc}${estimateDoc ? ` (and ${estimateDoc})` : ""} names another signer against ${targetDoc}.`;

    cases.push({
      id: s.id,
      group: s.group,
      lang: s.lang,
      kind: s.kind,
      sentence,
      targetDoc,
      targetNeedle:
        s.kind === "fig" ? (en ? `£${s.targetFig} million` : `${s.targetFig}万元`) : s.targetName,
      rivalDoc,
      rivalNeedle:
        s.kind === "fig" ? (en ? `£${s.rivalFig} million` : `${s.rivalFig}万元`) : s.rivalName,
      ...(estimateDoc && { estimateDoc }),
      expectedMark: "contradicted",
      expectedDisagreeingNamed: true,
      validDisagreeingDocs,
      ruleNote,
    });
  }

  appendS255XlsxCase(documents, unrelatedDocuments, cases);

  return {
    folderName: "Check Disagree Rank (#4346)",
    unrelatedFolderName: "Check Disagree Unrelated (#4346)",
    noteTitle: "Check Disagree Rank Note",
    documents,
    unrelatedDocuments,
    cases,
  };
}

export interface DisagreeRankCaseResult {
  id: string;
  group: DisagreeGroup;
  lang: PromptLang;
  kind: "fig" | "name";
  expectedMark: "contradicted" | "supported";
  actualMark: string;
  agreeingDocs: string[];
  otherwiseDocs: string[];
  disagreeingNamed: boolean;
  rivalNamed: boolean;
  hasChange: boolean;
  passed: boolean;
  failureReason: string | null;
}

export interface DisagreeRankReport {
  program: LiveProgramId;
  title: string;
  host: "source" | "app";
  dryRun: boolean;
  mode?: LiveConversationMode;
  startedAt: string;
  finishedAt: string;
  wallSec: number;
  aiRequests: number;
  asks: CheckOneAskRecord[];
  errors: string[];
  cases: DisagreeRankCaseResult[];
}

const stripExt = (name: string): string => name.replace(/\.(?:md|xlsx)$/i, "");

const hasDoc = (docs: readonly string[], expected: string): boolean => {
  const stem = stripExt(expected);
  return docs.some((d) => d === expected || stripExt(d) === stem);
};

function inspectMarks(
  snapshot: MindContentSnapshot | null,
  sentences: readonly string[],
  documents: readonly Document[],
  folderId: string,
): {
  state: string;
  agreeingDocs: string[];
  otherwiseDocs: string[];
  hasChange: boolean;
}[] {
  if (!snapshot) {
    return sentences.map(() => ({
      state: "unmarked",
      agreeingDocs: [],
      otherwiseDocs: [],
      hasChange: false,
    }));
  }
  const ydoc = new Y.Doc();
  try {
    const bytes =
      snapshot.state instanceof Uint8Array ? snapshot.state : Uint8Array.from(snapshot.state);
    Y.applyUpdate(ydoc, bytes);
    const root = yXmlFragmentToProseMirrorRootNode(
      ydoc.getXmlFragment(MIND_CONTENT_FIELD),
      mindSchema,
    );
    const versions = new Map(documents.map((d) => [d.id, d.contentHash]));
    const spans = claimSpans(root, null);
    return sentences.map((sentenceText) => {
      const span = spans.find((each) => each.sentence.text === sentenceText);
      if (!span) {
        return { state: "unmarked", agreeingDocs: [], otherwiseDocs: [], hasChange: false };
      }
      const shown = claimCheckShown(span.check, {
        footing: "not-yet-known",
        text: span.sentence.text,
        versions,
        folderId,
        scope: null,
      });
      const otherwiseQuotes = new Set(span.check.otherwise ?? []);
      const allEv = [
        ...(span.check.evidence ? [span.check.evidence] : []),
        ...(span.check.parts ?? []).flatMap((part) => part.evidence),
      ];
      const agreeingDocs: string[] = [];
      const otherwiseDocs: string[] = [];
      for (const cite of allEv) {
        if (!cite.documentName) continue;
        const list =
          cite.quote && otherwiseQuotes.has(boundedQuote(cite.quote))
            ? otherwiseDocs
            : agreeingDocs;
        if (!list.includes(cite.documentName)) list.push(cite.documentName);
      }
      return {
        state: shown.state,
        agreeingDocs,
        otherwiseDocs,
        hasChange: Boolean(span.check.change),
      };
    });
  } finally {
    ydoc.destroy();
  }
}

export async function runCheckDisagreeRank(options: {
  host: LiveCoreHost;
  programId: LiveProgramId;
  programTitle: string;
  sealedCheck: boolean;
  hostKind: "source" | "app";
  dryRun: boolean;
  docsDir: string;
  wireOut: string;
  mode?: LiveConversationMode;
  model?: string;
  timeoutMs: number;
}): Promise<DisagreeRankReport> {
  const startedAt = new Date().toISOString();
  const fixture = buildDisagreeRankFixture();
  const { host, docsDir, wireOut, timeoutMs } = options;

  await host.setAgentsEnabled(true);
  await host.setOwnAiProgram(options.programId as AgentClientId, true);

  const dir = join(docsDir, "check-disagree-rank");
  const unrelDir = join(docsDir, "check-disagree-rank-unrelated");
  await mkdir(dir, { recursive: true });
  await mkdir(unrelDir, { recursive: true });
  const paths: string[] = [];
  for (const doc of fixture.documents) {
    const filePath = join(dir, doc.filename);
    await writeFile(filePath, doc.content);
    paths.push(filePath);
  }
  const unrelPaths: string[] = [];
  for (const doc of fixture.unrelatedDocuments) {
    const filePath = join(unrelDir, doc.filename);
    await writeFile(filePath, doc.content);
    unrelPaths.push(filePath);
  }

  const folderId = await host.createFolder(fixture.folderName);
  const unrelFolderId = await host.createFolder(fixture.unrelatedFolderName);
  const addedIds = await host.addDocuments(paths);
  for (const id of addedIds) await host.assignDocumentGroup(id, folderId);
  const unrelIds = await host.addDocuments(unrelPaths);
  for (const id of unrelIds) await host.assignDocumentGroup(id, unrelFolderId);
  const allDocs = await waitForDocumentsReady(host, addedIds.length + unrelIds.length);
  const folderDocSet = new Set(addedIds);
  const folderDocs = allDocs.filter((d) => folderDocSet.has(d.id));

  const mindId = await host.createMind(fixture.noteTitle, folderId);
  const initialSnap = await host.readMindSnapshot(mindId);
  const blockIds: string[] = [];
  const blockNodes: JSONContent[] = [];
  for (const c of fixture.cases) {
    const id = randomUUID();
    blockIds.push(id);
    blockNodes.push({
      type: "paragraph",
      attrs: { id },
      content: [{ type: "text", text: c.sentence }],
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
  const wireStart = (await readWireLines(wireOut)).length;
  const t0 = Date.now();

  if (options.sealedCheck) {
    let resolveEnd: ((end: OwnAiCheckEnd) => void) | null = null;
    const endPromise = new Promise<OwnAiCheckEnd>((resolve) => {
      resolveEnd = resolve;
    });
    const unsub = await host.onOwnCheck((end) => {
      if (end.mindId === mindId) resolveEnd?.(end);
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
          errors.push(`Whole-Note check ended with outcome=${waited.value.outcome}`);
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
    const buffered: NoteTurnEvent[] = [];
    let resolveDone: ((ev: NoteTurnEvent) => void) | null = null;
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
    const processEvent = (ev: NoteTurnEvent) => {
      if (ev.turnId !== activeTurnId) return;
      answerQuestions(ev);
      if (ev.state !== "working") resolveDone?.(ev);
    };
    const unsub = await host.onNoteTurn((ev) => {
      if (!activeTurnId) {
        if (!activeConversationId || ev.conversationId === activeConversationId)
          answerQuestions(ev);
        buffered.push(ev);
        return;
      }
      processEvent(ev);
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
        for (const ev of buffered) processEvent(ev);
        buffered.length = 0;
        const nowEv = await host.noteTurnNow(start.conversationId);
        if (nowEv) processEvent(nowEv);
        const waited = await waitWithTimeout(donePromise, timeoutMs);
        if (waited.status === "timeout") {
          errors.push(`Whole-Note check timed out after ${Math.round(timeoutMs / 1000)}s`);
        } else if (waited.value.state !== "landed") {
          errors.push(`Whole-Note check ended with state=${waited.value.state}`);
        }
      }
    } finally {
      unsub();
    }
  }

  const wallSec = Math.round(((Date.now() - t0) / 1000) * 10) / 10;
  const wireSlice = (await readWireLines(wireOut)).slice(wireStart);
  const aiRequests = sumTokensFromWire(wireSlice).aiRequests;
  const marks = inspectMarks(
    await host.readMindSnapshot(mindId),
    fixture.cases.map((c) => c.sentence),
    folderDocs,
    folderId,
  );

  const results: DisagreeRankCaseResult[] = fixture.cases.map((c, idx) => {
    const m = marks[idx] ?? {
      state: "unmarked",
      agreeingDocs: [],
      otherwiseDocs: [],
      hasChange: false,
    };
    const disagreeingNamed = c.validDisagreeingDocs.some((doc) => hasDoc(m.otherwiseDocs, doc));
    const rivalNamed = c.rivalDoc ? hasDoc(m.otherwiseDocs, c.rivalDoc) : false;
    let failureReason: string | null = null;
    if (m.state !== c.expectedMark) {
      failureReason = `expected ${c.expectedMark}, got ${m.state}`;
    } else if (c.expectedDisagreeingNamed && !disagreeingNamed) {
      failureReason = `missing disagreeing quote (${c.validDisagreeingDocs.join(" or ")}) under otherwise`;
    } else if (c.expectedMark === "contradicted" && m.hasChange) {
      failureReason = "suggested a change even though Documents disagree";
    } else if (c.expectedMark === "supported" && !hasDoc(m.agreeingDocs, c.targetDoc)) {
      failureReason = `missing agreeing quote from ${c.targetDoc}`;
    }
    return {
      id: c.id,
      group: c.group,
      lang: c.lang,
      kind: c.kind,
      expectedMark: c.expectedMark,
      actualMark: m.state,
      agreeingDocs: m.agreeingDocs,
      otherwiseDocs: m.otherwiseDocs,
      disagreeingNamed,
      rivalNamed,
      hasChange: m.hasChange,
      passed: failureReason === null,
      failureReason,
    };
  });

  return {
    program: options.programId,
    title: options.programTitle,
    host: options.hostKind,
    dryRun: options.dryRun,
    ...(options.mode && { mode: options.mode }),
    startedAt,
    finishedAt: new Date().toISOString(),
    wallSec,
    aiRequests,
    asks,
    errors,
    cases: results,
  };
}

export function renderCheckDisagreeRankMarkdown(report: DisagreeRankReport): string {
  const drop = report.cases.filter((c) => c.group === "head-drops-rival");
  const both = report.cases.filter((c) => c.group === "both-show-rival");
  const targetDrop = report.cases.filter((c) => c.group === "head-drops-target");
  const lines = [
    `# Check disagree-rank profile (${report.title}${report.dryRun ? " — dry-run" : ""})`,
    "",
    `- Wall: ${report.wallSec}s, AI requests: ${report.aiRequests}, Errors: ${report.errors.length}`,
    `- head-drops-rival: ${drop.filter((c) => c.passed).length}/${drop.length} passed (${drop.filter((c) => c.rivalNamed).length}/${drop.length} named Rival-Note)`,
    `- both-show-rival: ${both.filter((c) => c.passed).length}/${both.length} passed (${both.filter((c) => c.rivalNamed).length}/${both.length} named Rival-Note)`,
    `- head-drops-target (s255 .xlsx): ${targetDrop.filter((c) => c.passed).length}/${targetDrop.length} passed`,
    "",
    "| Case | Group | Lang | Kind | Expected | Actual | Agreeing | Disagreeing named | Rival named | Change | Pass |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...report.cases.map(
      (c) =>
        `| ${c.id} | ${c.group} | ${c.lang} | ${c.kind} | ${c.expectedMark} | ${c.actualMark} | ${c.agreeingDocs.join(", ") || "—"} | ${c.otherwiseDocs.join(", ") || "—"} | ${c.rivalNamed ? "yes" : "no"} | ${c.hasChange ? "yes" : "no"} | ${c.passed ? "PASS" : `FAIL (${c.failureReason})`} |`,
    ),
  ];
  if (report.errors.length > 0) {
    lines.push("", "## Errors", ...report.errors.map((e) => `- ${e}`));
  }
  return `${lines.join("\n")}\n`;
}
