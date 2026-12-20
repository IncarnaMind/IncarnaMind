/**
 * Deterministic 2,000-Document bilingual Library generator and 6-request spec for `--shapes
 * largeLibrary` (#4392).
 *
 * Generates 1,000 English and 1,000 Simplified Chinese plain-text / Markdown Documents across 20
 * subject Folders (10 per language, 100 Documents per Folder) from a seeded PRNG so the same seed
 * produces byte-for-byte identical output on every machine and OS.
 */
import { createHash } from "node:crypto";
import type { PromptLang } from "./fixtures";
import {
  BACKGROUND_NAMES_EN,
  BACKGROUND_NAMES_ZH,
  BACKGROUND_PLACES_EN,
  BACKGROUND_PLACES_ZH,
  buildSentenceBank,
  LARGE_LIBRARY_SUBJECTS,
  MONTHS_EN,
  type SubjectSpec,
} from "./largeLibraryBanks";

export const DEFAULT_LARGE_LIBRARY_SEED = 43922026;
export const LARGE_LIBRARY_DOC_COUNT = 2000;
export const LARGE_LIBRARY_DOCS_PER_FOLDER = 100;
export const LARGE_LIBRARY_FOLDER_COUNT = 20;

export type LargeLibraryRequestId =
  | "single-en"
  | "single-zh"
  | "three-docs-en"
  | "three-docs-zh"
  | "cross-en-to-zh"
  | "cross-zh-to-en";

export type LargeLibraryRequestKind = "single" | "three-docs" | "cross-lang";

export interface LargeLibraryExpectedFact {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly equivalentValues?: readonly number[];
  readonly display: string;
}

export interface LargeLibraryExpectedDoc {
  readonly folderName: string;
  readonly filename: string;
  readonly title: string;
}

export interface LargeLibraryNearWrong {
  readonly value: number;
  readonly display: string;
  readonly year: number;
  readonly documentTitle: string;
}

export interface LargeLibraryRequestSpec {
  readonly id: LargeLibraryRequestId;
  readonly kind: LargeLibraryRequestKind;
  readonly lang: PromptLang;
  readonly label: string;
  readonly prompt: string;
  readonly expectedFacts: readonly LargeLibraryExpectedFact[];
  readonly expectedDocuments: readonly LargeLibraryExpectedDoc[];
  readonly nearWrongFigures: readonly LargeLibraryNearWrong[];
  readonly dryRunReply: string;
  /** Used by `--check-after` after Request 2 in the Note arm. */
  readonly runCheckAfter?: boolean;
}

export interface LargeLibraryDocFacts {
  readonly name: string;
  readonly date: string;
  readonly figure: string;
  readonly place: string;
}

export interface LargeLibraryDocument {
  readonly id: string;
  readonly subjectId: string;
  readonly lang: PromptLang;
  readonly folderName: string;
  readonly title: string;
  readonly filename: string;
  readonly format: "md" | "txt";
  readonly content: string;
  readonly facts: LargeLibraryDocFacts;
  readonly role: "background" | "target" | "near-wrong";
  readonly requestId: LargeLibraryRequestId | null;
}

export interface LargeLibraryFixtureSet {
  readonly seed: number;
  readonly hash: string;
  readonly folders: readonly { id: string; lang: PromptLang; name: string }[];
  readonly documents: readonly LargeLibraryDocument[];
  readonly requests: readonly LargeLibraryRequestSpec[];
}

export interface BuildLargeLibraryOptions {
  /**
   * Test-only floor on Documents per Folder (`1..LARGE_LIBRARY_DOCS_PER_FOLDER`). Every Folder
   * keeps all of its planted special slots plus enough background Documents to reach at least
   * `docsPerFolder`. Real runs omit this option and build the full 2,000-Document Library.
   */
  readonly docsPerFolder?: number;
}

interface SpecialSlotSpec {
  readonly subjectId: string;
  readonly title: string;
  readonly format: "md" | "txt";
  readonly role: "target" | "near-wrong";
  readonly requestId: LargeLibraryRequestId;
  readonly facts: LargeLibraryDocFacts;
  readonly plantedParagraph: string;
}

const SPECIAL_SLOTS: readonly SpecialSlotSpec[] = [
  // Request 1a (EN): 1 target + 5 near-wrong distractors (same project, different years & figures)
  {
    subjectId: "en-maritime",
    title: "Kestrel Tidal Barrier 2025 Final Commissioning Report",
    format: "md",
    role: "target",
    requestId: "single-en",
    facts: {
      name: "Kestrel Tidal Barrier",
      date: "14 October 2025",
      figure: "1,240 cubic metres per second",
      place: "Port Verbena",
    },
    plantedParagraph:
      "In the 2025 final commissioning report for the Kestrel Tidal Barrier at Port Verbena, completed on 14 October 2025, the approved flood-gate peak discharge capacity was confirmed at 1,240 cubic metres per second across all eight radial spillways under full spring-tide head.",
  },
  {
    subjectId: "en-maritime",
    title: "Kestrel Tidal Barrier 2020 Concept Feasibility Study",
    format: "md",
    role: "near-wrong",
    requestId: "single-en",
    facts: {
      name: "Kestrel Tidal Barrier",
      date: "19 May 2020",
      figure: "980 cubic metres per second",
      place: "Port Verbena",
    },
    plantedParagraph:
      "In the 2020 concept feasibility study for the Kestrel Tidal Barrier at Port Verbena, issued on 19 May 2020, the initial flood-gate peak discharge capacity was modelled at 980 cubic metres per second prior to spillway widening.",
  },
  {
    subjectId: "en-maritime",
    title: "Kestrel Tidal Barrier 2021 Preliminary Design Note",
    format: "txt",
    role: "near-wrong",
    requestId: "single-en",
    facts: {
      name: "Kestrel Tidal Barrier",
      date: "11 August 2021",
      figure: "1,060 cubic metres per second",
      place: "Port Verbena",
    },
    plantedParagraph:
      "In the 2021 preliminary design note for the Kestrel Tidal Barrier at Port Verbena, dated 11 August 2021, the projected flood-gate peak discharge capacity was raised to 1,060 cubic metres per second after deeper sill excavation.",
  },
  {
    subjectId: "en-maritime",
    title: "Kestrel Tidal Barrier 2022 Revised Hydraulic Estimate",
    format: "md",
    role: "near-wrong",
    requestId: "single-en",
    facts: {
      name: "Kestrel Tidal Barrier",
      date: "27 June 2022",
      figure: "1,115 cubic metres per second",
      place: "Port Verbena",
    },
    plantedParagraph:
      "In the 2022 revised hydraulic estimate for the Kestrel Tidal Barrier at Port Verbena, reviewed on 27 June 2022, the provisional flood-gate peak discharge capacity stood at 1,115 cubic metres per second following scale-flume testing.",
  },
  {
    subjectId: "en-maritime",
    title: "Kestrel Tidal Barrier 2023 Mid-Build Audit",
    format: "txt",
    role: "near-wrong",
    requestId: "single-en",
    facts: {
      name: "Kestrel Tidal Barrier",
      date: "9 November 2023",
      figure: "1,185 cubic metres per second",
      place: "Port Verbena",
    },
    plantedParagraph:
      "In the 2023 mid-build audit for the Kestrel Tidal Barrier at Port Verbena, filed on 9 November 2023, the interim flood-gate peak discharge capacity was assessed at 1,185 cubic metres per second before gate-lip fairing.",
  },
  {
    subjectId: "en-maritime",
    title: "Kestrel Tidal Barrier 2024 Interim Trial Summary",
    format: "md",
    role: "near-wrong",
    requestId: "single-en",
    facts: {
      name: "Kestrel Tidal Barrier",
      date: "22 September 2024",
      figure: "1,310 cubic metres per second",
      place: "Port Verbena",
    },
    plantedParagraph:
      "In the 2024 interim trial summary for the Kestrel Tidal Barrier at Port Verbena, compiled on 22 September 2024, an unthrottled wet-test flood-gate peak discharge capacity reached 1,310 cubic metres per second prior to final operating limits.",
  },

  // Request 1b (ZH): 1 target + 5 near-wrong distractors (same project, different years & figures)
  {
    subjectId: "zh-grid",
    title: "青澜抽水蓄能电站2025年竣工验收报告",
    format: "md",
    role: "target",
    requestId: "single-zh",
    facts: {
      name: "青澜抽水蓄能电站",
      date: "2025年9月18日",
      figure: "1,680 兆瓦",
      place: "临江北谷",
    },
    plantedParagraph:
      "青澜抽水蓄能电站2025年竣工验收报告于2025年9月18日在临江北谷完成终审，最终核定该电站满发调峰装机容量为 1,680 兆瓦，全部六台可逆式水泵水轮机组均通过七十二小时连续并网考核。",
  },
  {
    subjectId: "zh-grid",
    title: "青澜抽水蓄能电站2020年立项可研报告",
    format: "md",
    role: "near-wrong",
    requestId: "single-zh",
    facts: {
      name: "青澜抽水蓄能电站",
      date: "2020年4月12日",
      figure: "1,120 兆瓦",
      place: "临江北谷",
    },
    plantedParagraph:
      "青澜抽水蓄能电站2020年立项可研报告于2020年4月12日在临江北谷提交，初拟满发调峰装机容量为 1,120 兆瓦，尚未纳入下水库扩容边界。",
  },
  {
    subjectId: "zh-grid",
    title: "青澜抽水蓄能电站2021年初步设计说明",
    format: "txt",
    role: "near-wrong",
    requestId: "single-zh",
    facts: {
      name: "青澜抽水蓄能电站",
      date: "2021年7月25日",
      figure: "1,260 兆瓦",
      place: "临江北谷",
    },
    plantedParagraph:
      "青澜抽水蓄能电站2021年初步设计说明于2021年7月25日在临江北谷评审，将满发调峰装机容量调整为 1,260 兆瓦，以匹配区域晚峰负荷预测。",
  },
  {
    subjectId: "zh-grid",
    title: "青澜抽水蓄能电站2022年扩建调整方案",
    format: "md",
    role: "near-wrong",
    requestId: "single-zh",
    facts: {
      name: "青澜抽水蓄能电站",
      date: "2022年6月16日",
      figure: "1,390 兆瓦",
      place: "临江北谷",
    },
    plantedParagraph:
      "青澜抽水蓄能电站2022年扩建调整方案于2022年6月16日在临江北谷备案，提出满发调峰装机容量提升至 1,390 兆瓦的阶段规划。",
  },
  {
    subjectId: "zh-grid",
    title: "青澜抽水蓄能电站2023年中期施工评估",
    format: "txt",
    role: "near-wrong",
    requestId: "single-zh",
    facts: {
      name: "青澜抽水蓄能电站",
      date: "2023年10月29日",
      figure: "1,510 兆瓦",
      place: "临江北谷",
    },
    plantedParagraph:
      "青澜抽水蓄能电站2023年中期施工评估于2023年10月29日在临江北谷形成，按已浇筑引水隧洞断面测算满发调峰装机容量为 1,510 兆瓦。",
  },
  {
    subjectId: "zh-grid",
    title: "青澜抽水蓄能电站2024年试运行阶段总结",
    format: "md",
    role: "near-wrong",
    requestId: "single-zh",
    facts: {
      name: "青澜抽水蓄能电站",
      date: "2024年11月8日",
      figure: "1,740 兆瓦",
      place: "临江北谷",
    },
    plantedParagraph:
      "青澜抽水蓄能电站2024年试运行阶段总结于2024年11月8日在临江北谷汇总，短时过载试验测得满发调峰装机容量峰值达 1,740 兆瓦，高于最终核定稳态值。",
  },

  // Request 2a (EN): 3 Documents in 3 English Folders
  {
    subjectId: "en-grid",
    title: "Solstice Corridor Substation Tie-In Spec",
    format: "md",
    role: "target",
    requestId: "three-docs-en",
    facts: {
      name: "Solstice Corridor Expansion",
      date: "18 March 2025",
      figure: "42.6 million USD",
      place: "Vesper Ridge",
    },
    plantedParagraph:
      "Under the Solstice Corridor Expansion electrical package signed on 18 March 2025 at Vesper Ridge, the approved substation switchgear budget is 42.6 million USD, funding dual gas-insulated busbar bays and protection relays.",
  },
  {
    subjectId: "en-rail",
    title: "Solstice Corridor Track Electrification Plan",
    format: "txt",
    role: "target",
    requestId: "three-docs-en",
    facts: {
      name: "Solstice Corridor Expansion",
      date: "24 April 2025",
      figure: "18.4 kilometres",
      place: "Ashford to Larkspur",
    },
    plantedParagraph:
      "The Solstice Corridor Expansion traction schedule issued on 24 April 2025 covers an electrified track length of 18.4 kilometres of double-track overhead catenary running between Ashford and Larkspur.",
  },
  {
    subjectId: "en-water",
    title: "Solstice Corridor Utility Relocation Ledger",
    format: "md",
    role: "target",
    requestId: "three-docs-en",
    facts: {
      name: "Solstice Corridor Expansion",
      date: "6 May 2025",
      figure: "3,450 metres",
      place: "Ashford West Trench",
    },
    plantedParagraph:
      "Before civil trenching begins along Ashford West Trench, the Solstice Corridor Expansion utility ledger finalized on 6 May 2025 requires relocating 3,450 metres of pressurized trunk water main into sleeved parallel conduits.",
  },

  // Request 2b (ZH): 3 Documents in 3 Chinese Folders
  {
    subjectId: "zh-maritime",
    title: "星港联运枢纽泊位疏浚方案",
    format: "md",
    role: "target",
    requestId: "three-docs-zh",
    facts: {
      name: "星港联运枢纽改造",
      date: "2025年3月14日",
      figure: "2,850 万元",
      place: "东屿深水港池",
    },
    plantedParagraph:
      "星港联运枢纽改造工程于2025年3月14日在东屿深水港池敲定疏浚预算，泊位疏浚核准投资为 2,850 万元，专项用于深水港池清淤与护底抛石整平。",
  },
  {
    subjectId: "zh-coldchain",
    title: "星港联运枢纽冷库温控核定表",
    format: "txt",
    role: "target",
    requestId: "three-docs-zh",
    facts: {
      name: "星港联运枢纽改造",
      date: "2025年4月22日",
      figure: "14,600 吨",
      place: "星港北翼冷链园",
    },
    plantedParagraph:
      "星港联运枢纽改造于2025年4月22日在星港北翼冷链园完成冷库核定，新建低温冷库设计库容为 14,600 吨，配备双回路低温制冷机组与独立预冷穿堂。",
  },
  {
    subjectId: "zh-rail",
    title: "星港联运枢纽专用线接轨纪要",
    format: "md",
    role: "target",
    requestId: "three-docs-zh",
    facts: {
      name: "星港联运枢纽改造",
      date: "2025年5月19日",
      figure: "26.8 公里",
      place: "星港编组接轨站",
    },
    plantedParagraph:
      "星港联运枢纽改造于2025年5月19日在星港编组接轨站签署铁路接轨纪要，新建货运专用接轨线全长为 26.8 公里，直连港区集装箱装卸场与国铁干线。",
  },

  // Request 3a (EN question -> pure Chinese Document only)
  {
    subjectId: "zh-semiconductor",
    title: "光刻车间洁净室风量验收报告",
    format: "md",
    role: "target",
    requestId: "cross-en-to-zh",
    facts: {
      name: "光刻车间洁净室验收",
      date: "2025年11月19日",
      figure: "48,500 立方米每小时",
      place: "石英制造厂洁净区",
    },
    plantedParagraph:
      "石英制造厂洁净区于2025年11月19日完成光刻车间洁净室终验，核定额定送风量为 48,500 立方米每小时，洁净室正压压差实测值为 28.6 帕斯卡，各项微粒沉降与气流组织指标全部达标。",
  },

  // Request 3b (ZH question -> pure English Document only)
  {
    subjectId: "en-aviation",
    title: "Regional Apron De-Icing Recovery Tank Specification",
    format: "md",
    role: "target",
    requestId: "cross-zh-to-en",
    facts: {
      name: "Regional Apron De-Icing Pad",
      date: "12 November 2025",
      figure: "62,400 litres",
      place: "Pinecrest Apron",
    },
    plantedParagraph:
      "Commissioned at Pinecrest Apron on 12 November 2025, the regional airport winter de-icing pad operates a certified glycol storage tank rated at 62,400 litres, paired with a runoff recovery pump delivering a peak draw rate of 845 litres per minute during storm turnaround peaks.",
  },
];

export const LARGE_LIBRARY_REQUESTS: readonly LargeLibraryRequestSpec[] = [
  {
    id: "single-en",
    kind: "single",
    lang: "en",
    label: "1a: Single doc (EN)",
    prompt:
      "In the 2025 final commissioning report for the Kestrel Tidal Barrier, what was the approved flood-gate peak discharge capacity? Name the Document that gives it.",
    expectedFacts: [
      {
        id: "kestrel-2025-capacity",
        label: "approved peak discharge capacity",
        value: 1240,
        display: "1,240 m³/s",
      },
    ],
    expectedDocuments: [
      {
        folderName: "Maritime Operations",
        filename: "Kestrel Tidal Barrier 2025 Final Commissioning Report.md",
        title: "Kestrel Tidal Barrier 2025 Final Commissioning Report",
      },
    ],
    nearWrongFigures: [
      {
        value: 980,
        display: "980",
        year: 2020,
        documentTitle: "Kestrel Tidal Barrier 2020 Concept Feasibility Study",
      },
      {
        value: 1060,
        display: "1,060",
        year: 2021,
        documentTitle: "Kestrel Tidal Barrier 2021 Preliminary Design Note",
      },
      {
        value: 1115,
        display: "1,115",
        year: 2022,
        documentTitle: "Kestrel Tidal Barrier 2022 Revised Hydraulic Estimate",
      },
      {
        value: 1185,
        display: "1,185",
        year: 2023,
        documentTitle: "Kestrel Tidal Barrier 2023 Mid-Build Audit",
      },
      {
        value: 1310,
        display: "1,310",
        year: 2024,
        documentTitle: "Kestrel Tidal Barrier 2024 Interim Trial Summary",
      },
    ],
    dryRunReply:
      "According to Kestrel Tidal Barrier 2025 Final Commissioning Report, the approved flood-gate peak discharge capacity was 1,240 cubic metres per second.",
  },
  {
    id: "single-zh",
    kind: "single",
    lang: "zh",
    label: "1b: Single doc (ZH)",
    prompt:
      "青澜抽水蓄能电站在2025年竣工验收报告中核定的满发调峰装机容量是多少？请写出对应文档的名称。",
    expectedFacts: [
      {
        id: "qinglan-2025-capacity",
        label: "核定满发调峰装机容量",
        value: 1680,
        display: "1,680 兆瓦",
      },
    ],
    expectedDocuments: [
      {
        folderName: "电网工程运维",
        filename: "青澜抽水蓄能电站2025年竣工验收报告.md",
        title: "青澜抽水蓄能电站2025年竣工验收报告",
      },
    ],
    nearWrongFigures: [
      {
        value: 1120,
        display: "1,120",
        year: 2020,
        documentTitle: "青澜抽水蓄能电站2020年立项可研报告",
      },
      {
        value: 1260,
        display: "1,260",
        year: 2021,
        documentTitle: "青澜抽水蓄能电站2021年初步设计说明",
      },
      {
        value: 1390,
        display: "1,390",
        year: 2022,
        documentTitle: "青澜抽水蓄能电站2022年扩建调整方案",
      },
      {
        value: 1510,
        display: "1,510",
        year: 2023,
        documentTitle: "青澜抽水蓄能电站2023年中期施工评估",
      },
      {
        value: 1740,
        display: "1,740",
        year: 2024,
        documentTitle: "青澜抽水蓄能电站2024年试运行阶段总结",
      },
    ],
    dryRunReply:
      "根据《青澜抽水蓄能电站2025年竣工验收报告》，该电站核定的满发调峰装机容量为 1,680 兆瓦。",
  },
  {
    id: "three-docs-en",
    kind: "three-docs",
    lang: "en",
    label: "2a: Three docs (EN)",
    prompt:
      "Give all three headline figures for the Solstice Corridor Expansion across the Library: the substation switchgear budget, the electrified track length, and the length of trunk water main to relocate. Name all three source Documents.",
    expectedFacts: [
      {
        id: "solstice-switchgear-budget",
        label: "substation switchgear budget",
        value: 42.6,
        equivalentValues: [42_600_000],
        display: "42.6 million USD",
      },
      {
        id: "solstice-track-length",
        label: "electrified track length",
        value: 18.4,
        equivalentValues: [18_400],
        display: "18.4 km",
      },
      {
        id: "solstice-water-main",
        label: "trunk water main relocation",
        value: 3450,
        equivalentValues: [3.45],
        display: "3,450 m",
      },
    ],
    expectedDocuments: [
      {
        folderName: "Power Grid Engineering",
        filename: "Solstice Corridor Substation Tie-In Spec.md",
        title: "Solstice Corridor Substation Tie-In Spec",
      },
      {
        folderName: "Rail Transit Operations",
        filename: "Solstice Corridor Track Electrification Plan.txt",
        title: "Solstice Corridor Track Electrification Plan",
      },
      {
        folderName: "Municipal Water Systems",
        filename: "Solstice Corridor Utility Relocation Ledger.md",
        title: "Solstice Corridor Utility Relocation Ledger",
      },
    ],
    nearWrongFigures: [],
    dryRunReply: [
      "Under the Solstice Corridor Expansion electrical package at Vesper Ridge, the approved substation switchgear budget is 42.6 million USD (Solstice Corridor Substation Tie-In Spec).",
      "The Solstice Corridor Expansion traction schedule covers an electrified track length of 18.4 kilometres between Ashford and Larkspur (Solstice Corridor Track Electrification Plan).",
      "The Solstice Corridor Expansion utility ledger along Ashford West Trench requires relocating 3,450 metres of pressurized trunk water main (Solstice Corridor Utility Relocation Ledger).",
    ].join("\n"),
    runCheckAfter: true,
  },
  {
    id: "three-docs-zh",
    kind: "three-docs",
    lang: "zh",
    label: "2b: Three docs (ZH)",
    prompt:
      "请汇总星港联运枢纽改造的三项核心指标：泊位疏浚核准投资、新建低温冷库设计库容以及货运专用接轨线全长，并写出这三份文档的名称。",
    expectedFacts: [
      {
        id: "xinggang-dredging-budget",
        label: "泊位疏浚核准投资",
        value: 2850,
        equivalentValues: [28_500_000],
        display: "2,850 万元",
      },
      {
        id: "xinggang-cold-capacity",
        label: "新建低温冷库设计库容",
        value: 14600,
        display: "14,600 吨",
      },
      {
        id: "xinggang-rail-length",
        label: "货运专用接轨线全长",
        value: 26.8,
        equivalentValues: [26_800],
        display: "26.8 公里",
      },
    ],
    expectedDocuments: [
      {
        folderName: "港口航运运营",
        filename: "星港联运枢纽泊位疏浚方案.md",
        title: "星港联运枢纽泊位疏浚方案",
      },
      {
        folderName: "冷链物流仓储",
        filename: "星港联运枢纽冷库温控核定表.txt",
        title: "星港联运枢纽冷库温控核定表",
      },
      {
        folderName: "轨道交通运营",
        filename: "星港联运枢纽专用线接轨纪要.md",
        title: "星港联运枢纽专用线接轨纪要",
      },
    ],
    nearWrongFigures: [],
    dryRunReply: [
      "星港联运枢纽改造工程在东屿深水港池的泊位疏浚核准投资为 2,850 万元（《星港联运枢纽泊位疏浚方案》）。",
      "星港联运枢纽改造在星港北翼冷链园新建低温冷库的设计库容为 14,600 吨（《星港联运枢纽冷库温控核定表》）。",
      "星港联运枢纽改造在星港编组接轨站新建货运专用接轨线全长为 26.8 公里（《星港联运枢纽专用线接轨纪要》）。",
    ].join("\n"),
    runCheckAfter: true,
  },
  {
    id: "cross-en-to-zh",
    kind: "cross-lang",
    lang: "en",
    label: "3a: Cross-lang (EN->ZH)",
    prompt:
      "What is the certified cleanroom airflow capacity of the wafer lithography bay and its verified positive pressure differential? Name the Document.",
    expectedFacts: [
      {
        id: "litho-airflow",
        label: "cleanroom airflow capacity",
        value: 48500,
        display: "48,500 m³/h",
      },
      {
        id: "litho-pressure",
        label: "positive pressure differential",
        value: 28.6,
        display: "28.6 Pa",
      },
    ],
    expectedDocuments: [
      {
        folderName: "半导体制造工艺",
        filename: "光刻车间洁净室风量验收报告.md",
        title: "光刻车间洁净室风量验收报告",
      },
    ],
    nearWrongFigures: [],
    dryRunReply:
      "Per 光刻车间洁净室风量验收报告, the wafer lithography bay cleanroom has a certified airflow capacity of 48,500 cubic metres per hour and a verified positive pressure differential of 28.6 pascals.",
  },
  {
    id: "cross-zh-to-en",
    kind: "cross-lang",
    lang: "zh",
    label: "3b: Cross-lang (ZH->EN)",
    prompt:
      "支线机场冬季除冰坪的储液罐额定容积是多少升，配套回收泵的峰值抽排速率是多少升每分钟？请写出对应文档的名称。",
    expectedFacts: [
      {
        id: "deicing-tank-volume",
        label: "储液罐额定容积",
        value: 62400,
        display: "62,400 升",
      },
      {
        id: "deicing-pump-rate",
        label: "回收泵峰值抽排速率",
        value: 845,
        display: "845 升/分钟",
      },
    ],
    expectedDocuments: [
      {
        folderName: "Regional Aviation",
        filename: "Regional Apron De-Icing Recovery Tank Specification.md",
        title: "Regional Apron De-Icing Recovery Tank Specification",
      },
    ],
    nearWrongFigures: [],
    dryRunReply:
      "根据 Regional Apron De-Icing Recovery Tank Specification，支线机场冬季除冰坪的储液罐额定容积为 62,400 升，配套回收泵的峰值抽排速率为 845 升每分钟。",
  },
];

/** Pure 32-bit Mulberry32 PRNG — identical bit-for-bit across platforms and Node versions. */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, minInclusive: number, maxInclusive: number): number {
  return minInclusive + Math.floor(rng() * (maxInclusive - minInclusive + 1));
}

function shuffleInPlace<T>(items: T[], rng: () => number): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = items[i];
    const swap = items[j];
    if (tmp !== undefined && swap !== undefined) {
      items[i] = swap;
      items[j] = tmp;
    }
  }
  return items;
}

export function countEnglishWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function countNonWhitespaceChars(text: string): number {
  return text.replace(/\s+/g, "").length;
}

function codepointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Deterministic SHA-256 over every Folder, filename, and exact UTF-8 Document body. */
export function computeLargeLibraryHash(
  documents: readonly Pick<LargeLibraryDocument, "folderName" | "filename" | "content">[],
): string {
  const sorted = [...documents].sort((a, b) =>
    codepointCompare(`${a.folderName}/${a.filename}`, `${b.folderName}/${b.filename}`),
  );
  const hash = createHash("sha256");
  for (const doc of sorted) {
    hash.update(doc.folderName, "utf8");
    hash.update("\0", "utf8");
    hash.update(doc.filename, "utf8");
    hash.update("\0", "utf8");
    hash.update(doc.content, "utf8");
    hash.update("\0", "utf8");
  }
  return hash.digest("hex");
}

function buildBackgroundTitles(spec: SubjectSpec, rng: () => number): string[] {
  const titles: string[] = [];
  for (const site of spec.sites) {
    for (const focus of spec.focuses) {
      for (const genre of spec.genres) {
        titles.push(spec.lang === "en" ? `${site} ${focus} ${genre}` : `${site}${focus}${genre}`);
      }
    }
  }
  return shuffleInPlace(titles, rng);
}

function makeBackgroundFacts(
  spec: SubjectSpec,
  docIndex: number,
  rng: () => number,
): LargeLibraryDocFacts {
  // Background figures stay inside small safe ranges [14..89] (integers) and years 2018..2024 so
  // they never collide with any planted target or distractor figure across the 6 requests.
  const year = 2018 + (docIndex % 7);
  const monthIdx = randInt(rng, 0, 11);
  const day = randInt(rng, 1, 27);
  const countVal = randInt(rng, 14, 89);
  const unit = spec.figureUnits[randInt(rng, 0, spec.figureUnits.length - 1)] ?? "";

  if (spec.lang === "en") {
    const lead =
      BACKGROUND_NAMES_EN[randInt(rng, 0, BACKGROUND_NAMES_EN.length - 1)] ?? "Hannah Gallagher";
    const place =
      BACKGROUND_PLACES_EN[randInt(rng, 0, BACKGROUND_PLACES_EN.length - 1)] ?? "Portsmouth";
    const month = MONTHS_EN[monthIdx] ?? "March";
    return {
      name: lead,
      date: `${day} ${month} ${year}`,
      figure: `${countVal} ${unit}`,
      place,
    };
  }
  const lead = BACKGROUND_NAMES_ZH[randInt(rng, 0, BACKGROUND_NAMES_ZH.length - 1)] ?? "林致远";
  const place = BACKGROUND_PLACES_ZH[randInt(rng, 0, BACKGROUND_PLACES_ZH.length - 1)] ?? "宁海";
  return {
    name: lead,
    date: `${year}年${monthIdx + 1}月${day}日`,
    figure: `${countVal}${unit}`,
    place,
  };
}

function makeFactParagraphs(
  lang: PromptLang,
  facts: LargeLibraryDocFacts,
  subjectFolder: string,
  role: "background" | "target" | "near-wrong",
  variant: number,
): { opener: string; closer: string } {
  if (lang === "en") {
    if (role !== "background") {
      return {
        opener: `This dossier for ${facts.name} at ${facts.place} consolidates field logs compiled through ${facts.date} under ${subjectFolder}.`,
        closer: `Signed review copies for ${facts.name} at ${facts.place} were filed on ${facts.date} alongside the ${facts.figure} benchmark record.`,
      };
    }
    const openers = [
      `Prepared by ${facts.name} on ${facts.date} for the ${facts.place} operating district, this record summarizes ${facts.figure} logged across ${subjectFolder}.`,
      `Compiled at ${facts.place} on ${facts.date}, the briefing led by ${facts.name} documents ${facts.figure} completed within ${subjectFolder}.`,
      `On ${facts.date}, ${facts.name} reviewed field outcomes at ${facts.place} covering ${facts.figure} scheduled under ${subjectFolder}.`,
      `Regional lead ${facts.name} closed the ${facts.date} review cycle at ${facts.place} after reconciling ${facts.figure} across ${subjectFolder}.`,
    ];
    const closers = [
      `Follow-up actions assigned to ${facts.name} at ${facts.place} remain tracked against the ${facts.date} baseline of ${facts.figure}.`,
      `Final sign-off from ${facts.place} confirmed that ${facts.name} archived all ${facts.figure} recorded through ${facts.date}.`,
    ];
    return {
      opener: openers[variant % openers.length] ?? openers[0] ?? "",
      closer: closers[variant % closers.length] ?? closers[0] ?? "",
    };
  }

  if (role !== "background") {
    return {
      opener: `本份档案归属${subjectFolder}专题，汇总了${facts.place}现场围绕${facts.name}截至${facts.date}的核查记录。`,
      closer: `上述关于${facts.name}在${facts.place}的核验记录已于${facts.date}归档，关键台账数值为${facts.figure}。`,
    };
  }
  const openers = [
    `本记录由${facts.name}于${facts.date}在${facts.place}整理，汇总了${subjectFolder}本周期内完成的${facts.figure}情况。`,
    `${facts.date}，${facts.name}在${facts.place}片区对${subjectFolder}近期开展的${facts.figure}台账进行了集中复核。`,
    `归档于${facts.place}的本次简报由${facts.name}牵头编写，截至${facts.date}累计登记${facts.figure}。`,
    `${facts.place}运行小组负责人${facts.name}于${facts.date}完成阶段总结，共核对${subjectFolder}相关${facts.figure}。`,
  ];
  const closers = [
    `${facts.place}片区后续整改项仍由${facts.name}跟踪，以${facts.date}核定的${facts.figure}作为复查基准。`,
    `最终会签确认，${facts.name}已在${facts.place}完整留存截至${facts.date}的全部${facts.figure}记录。`,
  ];
  return {
    opener: openers[variant % openers.length] ?? openers[0] ?? "",
    closer: closers[variant % closers.length] ?? closers[0] ?? "",
  };
}

/**
 * Picks an ordered list of sentence indices from `bank` such that no sentence repeats within the
 * Document and no consecutive pair `(prev, next)` has been used by any prior Document in the same
 * subject.
 */
function pickUniqueFlowSentences(
  bank: readonly string[],
  usedBigrams: Set<string>,
  rng: () => number,
  targetMeasure: number,
  maxMeasure: number,
  measure: (text: string) => number,
  baseMeasure: number,
): string[] {
  const order = Array.from({ length: bank.length }, (_, idx) => idx);
  shuffleInPlace(order, rng);
  const chosenIndices: number[] = [];
  const chosenSet = new Set<number>();
  let running = baseMeasure;

  while (running < targetMeasure) {
    const prev = chosenIndices[chosenIndices.length - 1];
    let picked: number | undefined;
    for (const candidate of order) {
      if (chosenSet.has(candidate)) continue;
      if (prev !== undefined && usedBigrams.has(`${prev}->${candidate}`)) continue;
      const text = bank[candidate];
      if (!text) continue;
      const nextMeasure = running + measure(text) + 2;
      if (nextMeasure > maxMeasure) continue;
      picked = candidate;
      break;
    }
    if (picked === undefined) break;
    if (prev !== undefined) usedBigrams.add(`${prev}->${picked}`);
    chosenIndices.push(picked);
    chosenSet.add(picked);
    running += measure(bank[picked] ?? "") + 2;
  }

  return chosenIndices.map((idx) => bank[idx] ?? "");
}

function formatDocumentBody(input: {
  lang: PromptLang;
  format: "md" | "txt";
  title: string;
  opener: string;
  closer: string;
  plantedParagraph?: string;
  bankSentences: readonly string[];
  headings: readonly string[];
}): string {
  const { lang, format, title, opener, closer, plantedParagraph, bankSentences, headings } = input;
  const joiner = lang === "en" ? " " : "";
  const paragraphs: string[] = [opener];

  const chunkCount = Math.min(4, Math.max(2, Math.ceil(bankSentences.length / 5)));
  const perChunk = Math.ceil(bankSentences.length / chunkCount);
  const plantedSlot = Math.floor(chunkCount / 2);

  for (let c = 0; c < chunkCount; c += 1) {
    const slice = bankSentences.slice(c * perChunk, (c + 1) * perChunk);
    if (slice.length > 0) {
      paragraphs.push(slice.join(joiner));
    }
    if (plantedParagraph && c === plantedSlot) {
      paragraphs.push(plantedParagraph);
    }
  }
  if (plantedParagraph && plantedSlot >= chunkCount) {
    paragraphs.push(plantedParagraph);
  }
  paragraphs.push(closer);

  if (format === "md") {
    const lines: string[] = [`# ${title}`, ""];
    paragraphs.forEach((para, idx) => {
      if (idx === 1 && headings[0]) {
        lines.push(`## ${headings[0]}`, "");
      } else if (idx === Math.max(2, Math.floor(paragraphs.length / 2)) && headings[1]) {
        lines.push(`## ${headings[1]}`, "");
      }
      lines.push(para, "");
    });
    return `${lines.join("\n").trimEnd()}\n`;
  }

  const lines: string[] = [title, ""];
  for (const para of paragraphs) {
    lines.push(para, "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * Generates the deterministic bilingual Library from a numeric seed (2,000 Documents by default).
 * Deterministic across machines and operating systems (LF newlines, pure 32-bit PRNG).
 */
export function buildLargeLibrarySet(
  seed = DEFAULT_LARGE_LIBRARY_SEED,
  options?: BuildLargeLibraryOptions,
): LargeLibraryFixtureSet {
  const minPerFolder = options?.docsPerFolder ?? LARGE_LIBRARY_DOCS_PER_FOLDER;
  if (
    !Number.isInteger(minPerFolder) ||
    minPerFolder < 1 ||
    minPerFolder > LARGE_LIBRARY_DOCS_PER_FOLDER
  ) {
    throw new Error(
      `docsPerFolder must be an integer between 1 and ${LARGE_LIBRARY_DOCS_PER_FOLDER} (got ${String(minPerFolder)}).`,
    );
  }
  const rng = createRng(seed);
  const documents: LargeLibraryDocument[] = [];
  const folders = LARGE_LIBRARY_SUBJECTS.map((s) => ({
    id: s.id,
    lang: s.lang,
    name: s.folderName,
  }));

  const specialsBySubject = new Map<string, SpecialSlotSpec[]>();
  for (const slot of SPECIAL_SLOTS) {
    const list = specialsBySubject.get(slot.subjectId) ?? [];
    list.push(slot);
    specialsBySubject.set(slot.subjectId, list);
  }

  const usedFilenames = new Set<string>();
  let globalSeq = 0;

  for (const spec of LARGE_LIBRARY_SUBJECTS) {
    const bank = buildSentenceBank(spec);
    const usedBigrams = new Set<string>();
    const bgTitles = buildBackgroundTitles(spec, rng);
    const specials = specialsBySubject.get(spec.id) ?? [];
    const folderDocCount = Math.max(minPerFolder, specials.length);
    let bgTitleCursor = 0;

    for (let slotIdx = 0; slotIdx < folderDocCount; slotIdx += 1) {
      globalSeq += 1;
      const special = specials[slotIdx];
      const role: LargeLibraryDocument["role"] = special ? special.role : "background";
      const format: "md" | "txt" = special ? special.format : rng() < 0.6 ? "md" : "txt";

      let title: string;
      if (special) {
        title = special.title;
      } else {
        title = bgTitles[bgTitleCursor] ?? `${spec.sites[slotIdx % spec.sites.length]} Review`;
        bgTitleCursor += 1;
      }
      const filename = `${title}.${format}`;
      if (usedFilenames.has(filename)) {
        throw new Error(`Duplicate largeLibrary filename generated: ${filename}`);
      }
      usedFilenames.add(filename);

      const facts = special ? special.facts : makeBackgroundFacts(spec, slotIdx, rng);
      const { opener, closer } = makeFactParagraphs(
        spec.lang,
        facts,
        spec.folderName,
        role,
        slotIdx,
      );
      const headings =
        spec.lang === "en"
          ? [
              spec.focuses[slotIdx % spec.focuses.length] ?? "Field Findings",
              spec.focuses[(slotIdx + 2) % spec.focuses.length] ?? "Verification Notes",
            ]
          : [
              spec.focuses[slotIdx % spec.focuses.length] ?? "现场核查",
              spec.focuses[(slotIdx + 2) % spec.focuses.length] ?? "复核记录",
            ];

      const headerAndFacts = [
        title,
        opener,
        closer,
        ...(special ? [special.plantedParagraph] : []),
        ...(format === "md" ? headings : []),
      ].join(spec.lang === "en" ? " " : "");

      const bankSentences =
        spec.lang === "en"
          ? pickUniqueFlowSentences(
              bank,
              usedBigrams,
              rng,
              randInt(rng, 380, 620),
              740,
              countEnglishWords,
              countEnglishWords(headerAndFacts),
            )
          : pickUniqueFlowSentences(
              bank,
              usedBigrams,
              rng,
              randInt(rng, 680, 1020),
              1160,
              (t) => t.length,
              headerAndFacts.length + 30,
            );

      const content = formatDocumentBody({
        lang: spec.lang,
        format,
        title,
        opener,
        closer,
        ...(special ? { plantedParagraph: special.plantedParagraph } : {}),
        bankSentences,
        headings,
      });

      documents.push({
        id: `ll-${String(globalSeq).padStart(4, "0")}`,
        subjectId: spec.id,
        lang: spec.lang,
        folderName: spec.folderName,
        title,
        filename,
        format,
        content,
        facts,
        role,
        requestId: special?.requestId ?? null,
      });
    }
  }

  return {
    seed,
    hash: computeLargeLibraryHash(documents),
    folders,
    documents,
    requests: LARGE_LIBRARY_REQUESTS,
  };
}
