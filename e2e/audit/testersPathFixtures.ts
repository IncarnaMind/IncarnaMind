import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { xlsxOf } from "../../tests/helpers/office";
import { buildPdf } from "../../tests/helpers/pdf";
import { paragraph, wordFile } from "../../tests/helpers/word";
import type { OwnAiCheckConfig } from "../ownAiStandIn";

export type AuditLanguage = "en" | "zh-CN";

export interface TestersPathFiles {
  draftPath: string;
  draftName: string;
  pdfPath: string;
  pdfName: string;
  xlsxPath: string;
  xlsxName: string;
  memoPath: string;
  memoName: string;
  allPaths: string[];
  sourcePaths: string[];
  truth: NonNullable<OwnAiCheckConfig["truth"]>;
  /** Sentence #2 (wrong date) that the tester fixes by typing directly in the editor. */
  typedSentence: {
    wrongText: string;
    wrongTail: string;
    fixedTail: string;
    fixedContains: string;
  };
  /** Text expected in the saved Word file after all four errors are corrected. */
  correctedSnippets: readonly [string, string, string, string];
  /** Source quotes expected to be clickable in the sentence check card. */
  quotes: {
    workbook: string;
    pdfDate: string;
    memoName: string;
    pdfCondition: string;
  };
}

const PAGE_BREAK = paragraph('<w:r><w:br w:type="page"/></w:r>');

export async function createTestersPathFiles(
  folder: string,
  language: AuditLanguage,
): Promise<TestersPathFiles> {
  if (language === "zh-CN") {
    return createChineseFixtures(folder);
  }
  return createEnglishFixtures(folder);
}

async function createEnglishFixtures(folder: string): Promise<TestersPathFiles> {
  const draftName = "North Channel Annual Review";
  const pdfName = "Port Concession Terms";
  const xlsxName = "Q4 Harbour Financials";
  const memoName = "Operations Handover Memo";

  const draftPath = join(folder, `${draftName}.docx`);
  const pdfPath = join(folder, `${pdfName}.pdf`);
  const xlsxPath = join(folder, `${xlsxName}.xlsx`);
  const memoPath = join(folder, `${memoName}.docx`);

  // 18 sentences across two pages (4 wrong: figure, date, name, dropped condition).
  const draftBody = [
    paragraph("North Channel Annual Review — Draft for Board", { style: "Title" }),
    paragraph("1. Traffic and Commercial Performance", { style: "Heading1" }),
    paragraph(
      "This review summarises operations at North Channel Port during the 2025 calendar year.",
    ),
    paragraph("Annual passenger volume on the North Channel ferry reached 412,000 trips in 2025."),
    paragraph("Total ferry ticket revenue reached 4.82 million EUR across all four quarters."),
    paragraph("Container throughput at East Quay grew to 18,400 TEU during 2025."),
    paragraph("Average vessel turnaround time at Berth 4 stayed at 11.5 hours."),
    paragraph("All visiting cargo vessels receive a 20% berth fee waiver during winter."),
    paragraph("Pilotage dispatch ran twenty-four hours a day with zero unplanned closures."),
    paragraph("Shore power was used by 64% of scheduled coastal ferries in the second half."),
    PAGE_BREAK,
    paragraph("2. Lease Schedule and Winter Maintenance", { style: "Heading1" }),
    paragraph("The lease renewal notice is due by 15 September 2026."),
    paragraph("Concession royalties are payable within 30 days after each quarter ends."),
    paragraph("Annual berth safety inspections are completed before 15 October each year."),
    paragraph("Harbour Master Daniel Brooks approved the winter dredging schedule."),
    paragraph("Channel dredging covers 1.8 kilometres from the outer buoy to Berth 3."),
    paragraph("Night maintenance crews operate between 23:00 and 05:00 to avoid ferry crossings."),
    paragraph("Emergency tug standby remains stationed at West Pier throughout the winter."),
    paragraph("Spare fender panels are stored in Warehouse B for rapid replacement."),
    paragraph("We expect steady regional traffic growth across the next two operating seasons."),
    paragraph(
      "Management recommends approving the capital maintenance budget at the March meeting.",
    ),
  ].join("");

  const pdfBytes = buildPdf([
    {
      printed: [{ text: "Port Concession Terms — Operating Agreement", size: 15 }],
      lines: [
        "Section 2.1 Throughput: Container throughput at East Quay reached 18,400 TEU in 2025.",
        "Section 2.2 Turnaround: Average vessel turnaround at Berth 4 was 11.5 hours.",
        "Section 2.4 Winter Rebate: Visiting cargo vessels receive a 20% berth fee waiver",
        "during winter only if they call at least six times between November and February",
        "and pay within 15 days.",
        "Section 3.1 Royalties: Concession royalties are payable within 30 days after each quarter.",
      ],
    },
    {
      printed: [{ text: "Part II — Lease Renewal and Safety Compliance", size: 14 }],
      lines: [
        "Section 4.2 Renewal Notice: Written notice of berth lease renewal must be delivered",
        "no later than 30 June 2026.",
        "Section 4.5 Inspections: Annual berth safety inspections must be completed before",
        "15 October each year.",
        "Section 4.8 Pilotage: Pilotage dispatch operated twenty-four hours a day with zero",
        "unplanned closures during 2025.",
      ],
    },
  ]);

  const xlsxBytes = xlsxOf([
    {
      name: "Operations",
      rows: [
        ["Metric", "Year", "Actual", "Notes"],
        ["North Channel ferry passenger volume", 2025, "214,000 trips", "Verified turnstile count"],
        ["Ferry ticket revenue", 2025, "4.82 million EUR", "All four quarters"],
        ["East Quay container throughput", 2025, "18,400 TEU", "Audited manifest"],
        ["Shore power share (H2)", 2025, "64%", "Scheduled coastal ferries"],
      ],
    },
  ]);

  const memoBody = [
    paragraph("Operations Handover Memo — Winter 2025/26", { style: "Title" }),
    paragraph(
      "Harbour Master Elena Lindholm approved the winter dredging schedule after consulting the pilotage board.",
    ),
    paragraph(
      "Channel dredging covers 1.8 kilometres from the outer buoy to Berth 3 ahead of spring tides.",
    ),
    paragraph(
      "Night maintenance crews operate between 23:00 and 05:00 to avoid interrupting ferry crossings.",
    ),
    paragraph("Emergency tug standby remains stationed at West Pier throughout the winter season."),
    paragraph(
      "Spare fender panels are stored in Warehouse B for rapid replacement during storm swells.",
    ),
  ].join("");

  await Promise.all([
    writeFile(draftPath, wordFile({ body: draftBody })),
    writeFile(pdfPath, pdfBytes),
    writeFile(xlsxPath, xlsxBytes),
    writeFile(memoPath, wordFile({ body: memoBody })),
  ]);

  const quotes = {
    workbook: "214,000 trips",
    pdfDate: "no later than 30 June 2026",
    memoName: "Harbour Master Elena Lindholm approved the winter dredging schedule",
    pdfCondition: "only if they call at least six times between November and February",
  };

  const truth: NonNullable<OwnAiCheckConfig["truth"]> = [
    // Corrected variants first so re-checking after fixes marks them supported.
    {
      match: "214,000",
      verdict: "supported",
      sourceQuote: quotes.workbook,
    },
    {
      match: "30 June 2026",
      verdict: "supported",
      sourceQuote: quotes.pdfDate,
    },
    {
      match: "Elena Lindholm",
      verdict: "supported",
      sourceQuote: quotes.memoName,
    },
    {
      match: "at least six times",
      verdict: "supported",
      sourceQuote: quotes.pdfCondition,
    },
    // The 4 planted errors.
    {
      match: "412,000 trips",
      verdict: "contradicted",
      sourceQuote: quotes.workbook,
      explanation:
        "Q4 Harbour Financials records 214,000 trips for the North Channel ferry in 2025, not 412,000.",
      change: { replace: "412,000", with: "214,000" },
    },
    {
      match: "15 September 2026",
      verdict: "contradicted",
      sourceQuote: quotes.pdfDate,
      explanation:
        "Section 4.2 of Port Concession Terms sets the renewal notice deadline at 30 June 2026, not 15 September 2026.",
      change: { replace: "15 September 2026", with: "30 June 2026" },
    },
    {
      match: "Daniel Brooks",
      verdict: "contradicted",
      sourceQuote: quotes.memoName,
      explanation:
        "The Operations Handover Memo states that Harbour Master Elena Lindholm approved the winter dredging schedule, not Daniel Brooks.",
      change: { replace: "Daniel Brooks", with: "Elena Lindholm" },
    },
    {
      match: "20% berth fee waiver during winter.",
      verdict: "contradicted",
      sourceQuote: quotes.pdfCondition,
      explanation:
        "Section 2.4 grants the 20% winter waiver only to cargo vessels calling at least six times between November and February and paying within 15 days.",
      change: {
        replace: "during winter.",
        with: "during winter only if they call at least six times between November and February and pay within 15 days.",
      },
    },
    // Supported sentences.
    { match: "4.82 million EUR", verdict: "supported", sourceQuote: "4.82 million EUR" },
    { match: "18,400 TEU", verdict: "supported", sourceQuote: "18,400 TEU" },
    { match: "11.5 hours", verdict: "supported", sourceQuote: "11.5 hours" },
    { match: "twenty-four hours", verdict: "supported", sourceQuote: "twenty-four hours" },
    { match: "64%", verdict: "supported", sourceQuote: "64%" },
    { match: "within 30 days", verdict: "supported", sourceQuote: "within 30 days" },
    { match: "15 October", verdict: "supported", sourceQuote: "15 October" },
    { match: "1.8 kilometres", verdict: "supported", sourceQuote: "1.8 kilometres" },
    { match: "23:00 and 05:00", verdict: "supported", sourceQuote: "23:00 and 05:00" },
    { match: "West Pier", verdict: "supported", sourceQuote: "West Pier" },
    { match: "Warehouse B", verdict: "supported", sourceQuote: "Warehouse B" },
    // Framing / opinion sentences.
    { match: "", verdict: "nothing to check" },
  ];

  return {
    draftPath,
    draftName,
    pdfPath,
    pdfName,
    xlsxPath,
    xlsxName,
    memoPath,
    memoName,
    allPaths: [draftPath, pdfPath, xlsxPath, memoPath],
    sourcePaths: [pdfPath, xlsxPath, memoPath],
    truth,
    typedSentence: {
      wrongText: "15 September 2026",
      wrongTail: "15 September 2026.",
      fixedTail: "30 June 2026.",
      fixedContains: "30 June 2026",
    },
    correctedSnippets: ["214,000 trips", "30 June 2026", "Elena Lindholm", "at least six times"],
    quotes,
  };
}

async function createChineseFixtures(folder: string): Promise<TestersPathFiles> {
  const draftName = "北航道年度运营报告";
  const pdfName = "港口特许经营条款";
  const xlsxName = "第四季度港口财务表";
  const memoName = "运营交接备忘录";

  const draftPath = join(folder, `${draftName}.docx`);
  const pdfPath = join(folder, `${pdfName}.pdf`);
  const xlsxPath = join(folder, `${xlsxName}.xlsx`);
  const memoPath = join(folder, `${memoName}.docx`);

  const draftBody = [
    paragraph("北航道年度运营报告（董事会审阅稿）", { style: "Title" }),
    paragraph("一、客货运量与营收表现", { style: "Heading1" }),
    paragraph("本报告总结2025年度北航道港区的整体运营与维护情况。"),
    paragraph("2025年北航道渡轮全年客运量达到412,000人次。"),
    paragraph("全年渡轮票务总收入达到482万欧元，覆盖全部四个季度。"),
    paragraph("东码头2025年集装箱吞吐量增至18,400标准箱。"),
    paragraph("4号泊位平均船舶周转时间维持在11.5小时。"),
    paragraph("冬季停靠的货轮均可享受20%的泊位费减免。"),
    paragraph("引航调度全年全天24小时运行，未发生计划外停航。"),
    paragraph("下半年定期沿海渡轮的岸电使用率达到64%。"),
    PAGE_BREAK,
    paragraph("二、租约节点与冬季疏浚安排", { style: "Heading1" }),
    paragraph("泊位续约通知须在2026年9月15日前送达。"),
    paragraph("特许经营权益金须在每季度结束后30日内支付。"),
    paragraph("年度泊位安全检查须于每年10月15日前完成。"),
    paragraph("港务长陈志远批准了冬季疏浚计划。"),
    paragraph("航道疏浚范围从外航标至3号泊位，全长1.8公里。"),
    paragraph("夜间维护班组在23:00至05:00作业，以避开渡轮班次。"),
    paragraph("应急拖轮在冬季全程驻守西码头待命。"),
    paragraph("备用护舷板存放于B号仓库以便快速更换。"),
    paragraph("我们预计未来两个运营季的区域客货运量将保持平稳增长。"),
    paragraph("管理层建议在三月会议上批准本次资本性维护预算。"),
  ].join("");

  const pdfBytes = buildPdf([
    {
      chineseLines: [
        "港口特许经营条款（运营协议）",
        "第2.1条吞吐量：东码头2025年集装箱吞吐量为18,400标准箱。",
        "第2.2条周转时间：4号泊位平均船舶周转时间为11.5小时。",
        "第2.4条冬季优惠：冬季停靠的货轮仅在11月至次年2月停靠满六次且15日内结清费用时，方可享受20%的泊位费减免。",
        "第3.1条权益金：特许经营权益金须在每季度结束后30日内支付。",
      ],
    },
    {
      chineseLines: [
        "第二部分 租约续期与安全合规",
        "第4.2条续约通知：泊位续约书面通知须不晚于2026年6月30日送达。",
        "第4.5条安全检查：年度泊位安全检查须于每年10月15日前完成。",
        "第4.8条引航调度：2025年引航调度全天24小时运行，未发生计划外停航。",
      ],
    },
  ]);

  const xlsxBytes = xlsxOf([
    {
      name: "运营数据",
      rows: [
        ["指标", "年份", "实际值", "备注"],
        ["北航道渡轮全年客运量", 2025, "214,000人次", "闸机核验数据"],
        ["渡轮票务总收入", 2025, "482万欧元", "四个季度合计"],
        ["东码头集装箱吞吐量", 2025, "18,400标准箱", "审计舱单"],
        ["下半年岸电使用率", 2025, "64%", "定期沿海渡轮"],
      ],
    },
  ]);

  const memoBody = [
    paragraph("运营交接备忘录（2025/26冬季）", { style: "Title" }),
    paragraph("港务长林静宜在征求引航委员会意见后批准了冬季疏浚计划。"),
    paragraph("航道疏浚范围从外航标至3号泊位，全长1.8公里，须在春潮前完成。"),
    paragraph("夜间维护班组在23:00至05:00作业，以避开渡轮班次。"),
    paragraph("应急拖轮在冬季全程驻守西码头待命。"),
    paragraph("备用护舷板存放于B号仓库，以便大风浪后快速更换。"),
  ].join("");

  await Promise.all([
    writeFile(draftPath, wordFile({ body: draftBody })),
    writeFile(pdfPath, pdfBytes),
    writeFile(xlsxPath, xlsxBytes),
    writeFile(memoPath, wordFile({ body: memoBody })),
  ]);

  const quotes = {
    workbook: "214,000人次",
    pdfDate: "不晚于2026年6月30日送达",
    memoName: "港务长林静宜在征求引航委员会意见后批准了冬季疏浚计划",
    pdfCondition: "仅在11月至次年2月停靠满六次且15日内结清费用时",
  };

  const truth: NonNullable<OwnAiCheckConfig["truth"]> = [
    { match: "214,000", verdict: "supported", sourceQuote: quotes.workbook },
    { match: "2026年6月30日", verdict: "supported", sourceQuote: quotes.pdfDate },
    { match: "林静宜", verdict: "supported", sourceQuote: quotes.memoName },
    { match: "停靠满六次", verdict: "supported", sourceQuote: quotes.pdfCondition },
    {
      match: "412,000人次",
      verdict: "contradicted",
      sourceQuote: quotes.workbook,
      explanation:
        "《第四季度港口财务表》记录2025年北航道渡轮客运量为214,000人次，而非412,000人次。",
      change: { replace: "412,000", with: "214,000" },
    },
    {
      match: "2026年9月15日",
      verdict: "contradicted",
      sourceQuote: quotes.pdfDate,
      explanation:
        "《港口特许经营条款》第4.2条规定泊位续约通知须不晚于2026年6月30日送达，而非2026年9月15日。",
      change: { replace: "2026年9月15日", with: "2026年6月30日" },
    },
    {
      match: "陈志远",
      verdict: "contradicted",
      sourceQuote: quotes.memoName,
      explanation: "《运营交接备忘录》写明批准冬季疏浚计划的是港务长林静宜，而非陈志远。",
      change: { replace: "陈志远", with: "林静宜" },
    },
    {
      match: "冬季停靠的货轮均可享受20%的泊位费减免。",
      verdict: "contradicted",
      sourceQuote: quotes.pdfCondition,
      explanation:
        "《港口特许经营条款》第2.4条附有条件：仅在11月至次年2月停靠满六次且15日内结清费用时才可享受20%减免。",
      change: {
        replace: "冬季停靠的货轮均可享受20%的泊位费减免。",
        with: "冬季停靠的货轮仅在11月至次年2月停靠满六次且15日内结清费用时，方可享受20%的泊位费减免。",
      },
    },
    { match: "482万欧元", verdict: "supported", sourceQuote: "482万欧元" },
    { match: "18,400标准箱", verdict: "supported", sourceQuote: "18,400标准箱" },
    { match: "11.5小时", verdict: "supported", sourceQuote: "11.5小时" },
    { match: "24小时", verdict: "supported", sourceQuote: "24小时" },
    { match: "64%", verdict: "supported", sourceQuote: "64%" },
    { match: "30日内", verdict: "supported", sourceQuote: "30日内" },
    { match: "10月15日", verdict: "supported", sourceQuote: "10月15日" },
    { match: "1.8公里", verdict: "supported", sourceQuote: "1.8公里" },
    { match: "23:00至05:00", verdict: "supported", sourceQuote: "23:00至05:00" },
    { match: "西码头", verdict: "supported", sourceQuote: "西码头" },
    { match: "B号仓库", verdict: "supported", sourceQuote: "B号仓库" },
    { match: "", verdict: "nothing to check" },
  ];

  return {
    draftPath,
    draftName,
    pdfPath,
    pdfName,
    xlsxPath,
    xlsxName,
    memoPath,
    memoName,
    allPaths: [draftPath, pdfPath, xlsxPath, memoPath],
    sourcePaths: [pdfPath, xlsxPath, memoPath],
    truth,
    typedSentence: {
      wrongText: "2026年9月15日",
      wrongTail: "2026年9月15日前送达。",
      fixedTail: "2026年6月30日前送达。",
      fixedContains: "2026年6月30日",
    },
    correctedSnippets: ["214,000人次", "2026年6月30日", "林静宜", "停靠满六次"],
    quotes,
  };
}
