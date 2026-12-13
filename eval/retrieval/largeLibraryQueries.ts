/**
 * Query sets and planted needle definitions for the large-Library search benchmark (#3989):
 * 45 recall + latency queries (10 English figures, 5 Chinese figures, 5 Excel workbook cells,
 * 5 PowerPoint deck slides, 5 English own-words, 5 Chinese own-words, 5 unanswerable absent,
 * 5 unanswerable split) plus 5 two-word Chinese queries for latency tracking.
 */

export type BenchCategory =
  | "figures_en"
  | "figures_zh"
  | "workbooks"
  | "decks"
  | "own_en"
  | "own_zh"
  | "unanswerable_absent"
  | "unanswerable_split"
  | "zh_two_word";

export interface BenchQuery {
  readonly id: string;
  readonly category: BenchCategory;
  readonly query: string;
  /** Expected file stem (Document name without extension) for answerable queries; null otherwise. */
  readonly expectedDoc: string | null;
  /** Substring that must appear in the returned Passages on page 1 (or null for unanswerable). */
  readonly expectedText: string | null;
  /** Words expected to trigger a factual note when unanswerable. */
  readonly expectedNoteTerms?: readonly string[];
  /** Search term for plain file search (`rg -il`) baseline on the same files. */
  readonly rgTerm: string;
}

export interface FigureNeedleEn {
  readonly id: string;
  readonly docName: string;
  readonly label: string;
  readonly value: string;
  readonly query: string;
  readonly rgTerm: string;
}

export interface FigureNeedleZh {
  readonly id: string;
  readonly docName: string;
  readonly label: string;
  readonly value: string;
  readonly query: string;
  readonly rgTerm: string;
}

export interface WorkbookNeedle {
  readonly id: string;
  readonly docName: string;
  readonly sheetName: string;
  readonly metric: string;
  readonly value: string;
  readonly query: string;
  readonly rgTerm: string;
}

export interface DeckNeedle {
  readonly id: string;
  readonly docName: string;
  readonly slideTitle: string;
  readonly metric: string;
  readonly value: string;
  readonly query: string;
  readonly rgTerm: string;
}

export interface OwnNeedle {
  readonly id: string;
  readonly category: "own_en" | "own_zh";
  readonly docName: string;
  readonly sentence: string;
  readonly query: string;
  readonly expectedText: string;
  readonly rgTerm: string;
}

export const FIGURE_NEEDLES_EN: readonly FigureNeedleEn[] = [
  {
    id: "fig-en-01",
    docName: "Wrenfield Quarterly Operating Report 2025 - Sector 01",
    label: "Bridge toll rebate credit",
    value: "$385,000",
    query: "Wrenfield Quarterly Operating Report 2025 Bridge toll rebate credit",
    rgTerm: "rebate",
  },
  {
    id: "fig-en-02",
    docName: "Wrenfield Quarterly Operating Report 2025 - Sector 02",
    label: "Dredge silt disposal surcharge",
    value: "$412,600",
    query: "Wrenfield Quarterly Operating Report 2025 Dredge silt disposal surcharge",
    rgTerm: "silt",
  },
  {
    id: "fig-en-03",
    docName: "Wrenfield Quarterly Operating Report 2025 - Sector 03",
    label: "Tugboat bunker fuel reserve",
    value: "$279,400",
    query: "Wrenfield Quarterly Operating Report 2025 Tugboat bunker fuel reserve",
    rgTerm: "tugboat",
  },
  {
    id: "fig-en-04",
    docName: "Wrenfield Quarterly Operating Report 2025 - Sector 04",
    label: "Quayside gantry crane overhaul",
    value: "$648,900",
    query: "Wrenfield Quarterly Operating Report 2025 Quayside gantry crane overhaul",
    rgTerm: "quayside",
  },
  {
    id: "fig-en-05",
    docName: "Wrenfield Quarterly Operating Report 2025 - Sector 05",
    label: "Breakwater concrete caisson repair",
    value: "$523,100",
    query: "Wrenfield Quarterly Operating Report 2025 Breakwater concrete caisson repair",
    rgTerm: "caisson",
  },
  {
    id: "fig-en-06",
    docName: "Wrenfield Quarterly Operating Report 2025 - Sector 06",
    label: "Cold storage refrigerant retrofit",
    value: "$194,750",
    query: "Wrenfield Quarterly Operating Report 2025 Cold storage refrigerant retrofit",
    rgTerm: "refrigerant",
  },
  {
    id: "fig-en-07",
    docName: "Wrenfield Quarterly Operating Report 2025 - Sector 07",
    label: "Pilot launch radar calibration",
    value: "$87,320",
    query: "Wrenfield Quarterly Operating Report 2025 Pilot launch radar calibration",
    rgTerm: "calibration",
  },
  {
    id: "fig-en-08",
    docName: "Wrenfield Quarterly Operating Report 2025 - Sector 08",
    label: "Customs bond warehouse indemnity",
    value: "$315,800",
    query: "Wrenfield Quarterly Operating Report 2025 Customs bond warehouse indemnity",
    rgTerm: "indemnity",
  },
  {
    id: "fig-en-09",
    docName: "Wrenfield Quarterly Operating Report 2025 - Sector 09",
    label: "Drydock ballast pump replacement",
    value: "$462,250",
    query: "Wrenfield Quarterly Operating Report 2025 Drydock ballast pump replacement",
    rgTerm: "drydock",
  },
  {
    id: "fig-en-10",
    docName: "Wrenfield Quarterly Operating Report 2025 - Sector 10",
    label: "Estuary tide telemetry upgrade",
    value: "$143,900",
    query: "Wrenfield Quarterly Operating Report 2025 Estuary tide telemetry upgrade",
    rgTerm: "telemetry",
  },
];

export const FIGURE_NEEDLES_ZH: readonly FigureNeedleZh[] = [
  {
    id: "fig-zh-01",
    docName: "华东港务季度运营报告 2025 - 分部01",
    label: "航道疏浚补贴额度",
    value: "3850万元",
    query: "华东港务季度运营报告 2025 航道疏浚补贴额度",
    rgTerm: "疏浚",
  },
  {
    id: "fig-zh-02",
    docName: "华东港务季度运营报告 2025 - 分部02",
    label: "岸桥防风锚定改造费",
    value: "2160万元",
    query: "华东港务季度运营报告 2025 岸桥防风锚定改造费",
    rgTerm: "锚定",
  },
  {
    id: "fig-zh-03",
    docName: "华东港务季度运营报告 2025 - 分部03",
    label: "冷链保税库制冷扩容",
    value: "4790万元",
    query: "华东港务季度运营报告 2025 冷链保税库制冷扩容",
    rgTerm: "扩容",
  },
  {
    id: "fig-zh-04",
    docName: "华东港务季度运营报告 2025 - 分部04",
    label: "引航艇雷达校准预算",
    value: "1280万元",
    query: "华东港务季度运营报告 2025 引航艇雷达校准预算",
    rgTerm: "引航艇",
  },
  {
    id: "fig-zh-05",
    docName: "华东港务季度运营报告 2025 - 分部05",
    label: "防波堤沉箱加固经费",
    value: "5640万元",
    query: "华东港务季度运营报告 2025 防波堤沉箱加固经费",
    rgTerm: "沉箱",
  },
];

export const WORKBOOK_NEEDLES: readonly WorkbookNeedle[] = [
  {
    id: "wb-01",
    docName: "Wrenfield Budget Schedule 2025 - Terminal A",
    sheetName: "Capex",
    metric: "Mooring bollard stress allowance",
    value: "124500",
    query: "Mooring bollard stress allowance",
    rgTerm: "bollard",
  },
  {
    id: "wb-02",
    docName: "Wrenfield Budget Schedule 2025 - Terminal B",
    sheetName: "Tariffs",
    metric: "Container demurrage waiver cap",
    value: "298400",
    query: "Container demurrage waiver cap",
    rgTerm: "demurrage",
  },
  {
    id: "wb-03",
    docName: "Wrenfield Budget Schedule 2025 - Terminal C",
    sheetName: "Energy",
    metric: "Shore power transformer rebate",
    value: "517200",
    query: "Shore power transformer rebate",
    rgTerm: "transformer",
  },
  {
    id: "wb-04",
    docName: "Wrenfield Budget Schedule 2025 - Terminal D",
    sheetName: "Maintenance",
    metric: "Slipway winch cable renewal",
    value: "86900",
    query: "Slipway winch cable renewal",
    rgTerm: "slipway",
  },
  {
    id: "wb-05",
    docName: "Wrenfield Budget Schedule 2025 - Terminal E",
    sheetName: "Insurance",
    metric: "Pilotage hull deductible limit",
    value: "342000",
    query: "Pilotage hull deductible limit",
    rgTerm: "pilotage",
  },
];

export const DECK_NEEDLES: readonly DeckNeedle[] = [
  {
    id: "deck-01",
    docName: "Wrenfield Board Review 2025 - Briefing 1",
    slideTitle: "Northern Pier Expansion",
    metric: "Automated straddle carrier fleet",
    value: "42 units",
    query: "Automated straddle carrier fleet",
    rgTerm: "straddle",
  },
  {
    id: "deck-02",
    docName: "Wrenfield Board Review 2025 - Briefing 2",
    slideTitle: "Estuary Emissions Plan",
    metric: "Methanol bunkering berth target",
    value: "18 percent",
    query: "Methanol bunkering berth target",
    rgTerm: "methanol",
  },
  {
    id: "deck-03",
    docName: "Wrenfield Board Review 2025 - Briefing 3",
    slideTitle: "Rail Intermodal Link",
    metric: "Double-stack siding capacity",
    value: "640 wagons",
    query: "Double-stack siding capacity",
    rgTerm: "wagons",
  },
  {
    id: "deck-04",
    docName: "Wrenfield Board Review 2025 - Briefing 4",
    slideTitle: "Storm Surge Readiness",
    metric: "Floodgate hydraulic lock height",
    value: "7.4 metres",
    query: "Floodgate hydraulic lock height",
    rgTerm: "floodgate",
  },
  {
    id: "deck-05",
    docName: "Wrenfield Board Review 2025 - Briefing 5",
    slideTitle: "Digital Customs Gate",
    metric: "Optical container scan throughput",
    value: "95 trucks per hour",
    query: "Optical container scan throughput",
    rgTerm: "throughput",
  },
];

export const OWN_NEEDLES: readonly OwnNeedle[] = [
  {
    id: "own-en-01",
    category: "own_en",
    docName: "Alderwick Signal Log 2025",
    sentence: "The lantern keeper replaced the Fresnel prism assembly on 14 March 2025.",
    query: "Fresnel prism assembly lantern keeper",
    expectedText: "14 March 2025",
    rgTerm: "Fresnel",
  },
  {
    id: "own-en-02",
    category: "own_en",
    docName: "Brampton Dredge Inspection 2025",
    sentence: "Hydrographic soundings confirmed a 13.8-metre draft along the western fairway.",
    query: "Hydrographic soundings western fairway",
    expectedText: "13.8-metre draft",
    rgTerm: "Hydrographic",
  },
  {
    id: "own-en-03",
    category: "own_en",
    docName: "Cromwell Customs Audit 2025",
    sentence: "Bonded timber consignments cleared quarantine in 4.2 hours on average.",
    query: "Bonded timber consignments quarantine",
    expectedText: "4.2 hours",
    rgTerm: "consignments",
  },
  {
    id: "own-en-04",
    category: "own_en",
    docName: "Dunwich Berth Charter 2025",
    sentence: "Grain elevator conveyors achieved a peak loading rate of 1,450 tonnes per hour.",
    query: "Grain elevator conveyors loading rate",
    expectedText: "1,450 tonnes",
    rgTerm: "conveyors",
  },
  {
    id: "own-en-05",
    category: "own_en",
    docName: "Exmouth Pilot Bulletin 2025",
    sentence: "Spring tide cross-currents peaked at 3.9 knots near the outer bar.",
    query: "Spring tide cross-currents outer bar",
    expectedText: "3.9 knots",
    rgTerm: "cross-currents",
  },
  {
    id: "own-zh-01",
    category: "own_zh",
    docName: "太仓港激光雷达标定记录 2025",
    sentence: "太仓港在2025年春季完成了六台岸基激光雷达的偏角标定，误差控制在0.08度以内。",
    query: "太仓港 激光雷达 偏角标定",
    expectedText: "0.08度",
    rgTerm: "偏角标定",
  },
  {
    id: "own-zh-02",
    category: "own_zh",
    docName: "南通船闸检修纪要 2025",
    sentence: "南通船闸闸门止水橡胶条于五月更换完毕，渗漏量下降至每分钟两升以下。",
    query: "南通船闸 止水橡胶条 渗漏量",
    expectedText: "每分钟两升",
    rgTerm: "止水橡胶条",
  },
  {
    id: "own-zh-03",
    category: "own_zh",
    docName: "洋山自动化堆场运行日志 2025",
    sentence: "洋山四期无人集卡夜间平均单箱转运耗时缩短至六分四十秒。",
    query: "洋山四期 无人集卡 转运耗时",
    expectedText: "六分四十秒",
    rgTerm: "无人集卡",
  },
  {
    id: "own-zh-04",
    category: "own_zh",
    docName: "舟山液化天然气泊位核查 2025",
    sentence: "舟山LNG接收站卸料臂紧急脱离阀年度压力测试维持在二点四兆帕。",
    query: "舟山 卸料臂 紧急脱离阀",
    expectedText: "二点四兆帕",
    rgTerm: "卸料臂",
  },
  {
    id: "own-zh-05",
    category: "own_zh",
    docName: "连云港铁海联运调度表 2025",
    sentence: "连云港班列集装箱龙门吊双箱同步吊装效率达到每小时三十四自然箱。",
    query: "连云港 龙门吊 双箱同步",
    expectedText: "三十四自然箱",
    rgTerm: "双箱同步",
  },
];

export const UNANSWERABLE_QUERIES: readonly BenchQuery[] = [
  {
    id: "unans-abs-01",
    category: "unanswerable_absent",
    query: "Wrenfield zeppelin hangar lease 2025",
    expectedDoc: null,
    expectedText: null,
    expectedNoteTerms: ["zeppelin", "hangar"],
    rgTerm: "zeppelin",
  },
  {
    id: "unans-abs-02",
    category: "unanswerable_absent",
    query: "Wrenfield lunar rover telemetry budget",
    expectedDoc: null,
    expectedText: null,
    expectedNoteTerms: ["lunar", "rover"],
    rgTerm: "lunar",
  },
  {
    id: "unans-abs-03",
    category: "unanswerable_absent",
    query: "Wrenfield volcano geothermal turbine 2025",
    expectedDoc: null,
    expectedText: null,
    expectedNoteTerms: ["volcano", "geothermal"],
    rgTerm: "geothermal",
  },
  {
    id: "unans-abs-04",
    category: "unanswerable_absent",
    query: "华东港务 量子计算机 采购方案 2025",
    expectedDoc: null,
    expectedText: null,
    expectedNoteTerms: ["量子"],
    rgTerm: "量子计算机",
  },
  {
    id: "unans-abs-05",
    category: "unanswerable_absent",
    query: "华东港务 火星探测车 运维费用 2025",
    expectedDoc: null,
    expectedText: null,
    expectedNoteTerms: ["火星"],
    rgTerm: "火星探测车",
  },
  {
    id: "unans-split-01",
    category: "unanswerable_split",
    query: "Wrenfield Fresnel Hydrographic 2025",
    expectedDoc: null,
    expectedText: null,
    expectedNoteTerms: ["fresnel", "hydrographic"],
    rgTerm: "Fresnel",
  },
  {
    id: "unans-split-02",
    category: "unanswerable_split",
    query: "Wrenfield consignments conveyors 2025",
    expectedDoc: null,
    expectedText: null,
    expectedNoteTerms: ["consignments", "conveyors"],
    rgTerm: "consignments",
  },
  {
    id: "unans-split-03",
    category: "unanswerable_split",
    query: "Wrenfield bollard straddle 2025",
    expectedDoc: null,
    expectedText: null,
    expectedNoteTerms: ["bollard", "straddle"],
    rgTerm: "bollard",
  },
  {
    id: "unans-split-04",
    category: "unanswerable_split",
    query: "华东港务 激光雷达 止水橡胶条 2025",
    expectedDoc: null,
    expectedText: null,
    expectedNoteTerms: ["激光", "止水"],
    rgTerm: "激光雷达",
  },
  {
    id: "unans-split-05",
    category: "unanswerable_split",
    query: "华东港务 激光雷达 压力测试 2025",
    expectedDoc: null,
    expectedText: null,
    expectedNoteTerms: ["激光", "压力"],
    rgTerm: "压力测试",
  },
];

export const ZH_TWO_WORD_QUERIES: readonly BenchQuery[] = [
  {
    id: "zh2-01",
    category: "zh_two_word",
    query: "运营 报告",
    expectedDoc: null,
    expectedText: null,
    rgTerm: "运营",
  },
  {
    id: "zh2-02",
    category: "zh_two_word",
    query: "泊位 调度",
    expectedDoc: null,
    expectedText: null,
    rgTerm: "泊位",
  },
  {
    id: "zh2-03",
    category: "zh_two_word",
    query: "季度 预算",
    expectedDoc: null,
    expectedText: null,
    rgTerm: "预算",
  },
  {
    id: "zh2-04",
    category: "zh_two_word",
    query: "港口 安全",
    expectedDoc: null,
    expectedText: null,
    rgTerm: "安全",
  },
  {
    id: "zh2-05",
    category: "zh_two_word",
    query: "财务 核算",
    expectedDoc: null,
    expectedText: null,
    rgTerm: "核算",
  },
];

/** The 45-query recall and latency benchmark set (#3989). */
export const BENCH_45_QUERIES: readonly BenchQuery[] = [
  ...FIGURE_NEEDLES_EN.map((n) => ({
    id: n.id,
    category: "figures_en" as const,
    query: n.query,
    expectedDoc: n.docName,
    expectedText: n.value,
    rgTerm: n.rgTerm,
  })),
  ...FIGURE_NEEDLES_ZH.map((n) => ({
    id: n.id,
    category: "figures_zh" as const,
    query: n.query,
    expectedDoc: n.docName,
    expectedText: n.value,
    rgTerm: n.rgTerm,
  })),
  ...WORKBOOK_NEEDLES.map((n) => ({
    id: n.id,
    category: "workbooks" as const,
    query: n.query,
    expectedDoc: n.docName,
    expectedText: n.value,
    rgTerm: n.rgTerm,
  })),
  ...DECK_NEEDLES.map((n) => ({
    id: n.id,
    category: "decks" as const,
    query: n.query,
    expectedDoc: n.docName,
    expectedText: n.value,
    rgTerm: n.rgTerm,
  })),
  ...OWN_NEEDLES.map((n) => ({
    id: n.id,
    category: n.category,
    query: n.query,
    expectedDoc: n.docName,
    expectedText: n.expectedText,
    rgTerm: n.rgTerm,
  })),
  ...UNANSWERABLE_QUERIES,
];

/**
 * Question-shaped multi-word queries whose words are common across hundreds or thousands of
 * Documents without appearing together in one Document (#3989): verifies the capped split-match
 * check never slows these queries down past `main`.
 */
export const QUESTION_SHAPED_QUERIES: readonly { id: string; query: string }[] = [
  {
    id: "q-shape-01",
    query: "What are the berth schedules and regional budget discipline for 港口安全 in 2025?",
  },
  {
    id: "q-shape-02",
    query: "How does the north quay archive handle quarterly operating margin and 泊位调度?",
  },
  {
    id: "q-shape-03",
    query: "What did the harbour office report on maintenance clearances and 财务核算台账?",
  },
  {
    id: "q-shape-04",
    query: "Wrenfield quarterly operating performance reconciliation policy and berth scheduling?",
  },
  {
    id: "q-shape-05",
    query: "华东港务季度运营报告和港口安全巡查与 north quay operational records 的口径是什么？",
  },
];
