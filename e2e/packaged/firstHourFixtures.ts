import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { encodeWav, monoSamples, toPcm16 } from "../../eval/lib/wav";
import { MEETING_SAMPLE_RATE } from "../../src/core/adapters";
import { WorkbookBuilder } from "../../tests/helpers/financeWorkbooks";
import { docxOf } from "../../tests/helpers/office";
import { buildPdf, type PdfPage } from "../../tests/helpers/pdf";

export type JourneyLanguage = "en" | "zh-CN";

export interface JourneyCorpus {
  language: JourneyLanguage;
  pdfPath: string;
  pdfName: string;
  docxPath: string;
  docxName: string;
  xlsxPath: string;
  xlsxName: string;
  meetingWavPath: string;
  pdfPageFact: number;
  pdfPageCapital: number;
  pdfFactQuote: string;
  pdfCapitalQuote: string;
  wrongFigure: string;
  rightFigure: string;
  unsupportedSentence: string;
  wordContradictedLine: string;
}

const ROOT = resolve(__dirname, "../..");

const TEXT = {
  en: {
    pdfFile: "Harbour-Operations-Manual-2026.pdf",
    pdfName: "Harbour-Operations-Manual-2026",
    docxFile: "North-Pier-Audit-Report.docx",
    docxName: "North-Pier-Audit-Report",
    xlsxFile: "Kestrel-Bay-Budget-2026.xlsx",
    xlsxName: "Kestrel-Bay-Budget-2026",
    pdfFactQuote:
      "The 07:40 crossing from Kestrel Bay carried 412 passengers on average in Q3 2026.",
    pdfCapitalQuote:
      "The south berth upgrade cost £3.1 million and received final board sign-off on 18 October 2026.",
    wrongFigure: "£2.4 million",
    rightFigure: "£3.1 million",
    unsupportedSentence:
      "A third passenger terminal at Ardmore Point has already received full planning permission.",
    wordContradictedLine:
      "The south berth upgrade cost £2.4 million and closed three months ahead of schedule.",
    speechFixture: join(ROOT, "tests/fixtures/speech/two-voices.wav"),
  },
  "zh-CN": {
    pdfFile: "2026海港运营手册.pdf",
    pdfName: "2026海港运营手册",
    docxFile: "北码头审计报告.docx",
    docxName: "北码头审计报告",
    xlsxFile: "隼湾2026预算表.xlsx",
    xlsxName: "隼湾2026预算表",
    pdfFactQuote: "隼湾07:40早班渡轮在2026年第三季度日均载客412人。",
    pdfCapitalQuote: "南泊位改造工程总造价为310万英镑，已于10月18日验收。",
    wrongFigure: "240万英镑",
    rightFigure: "310万英镑",
    unsupportedSentence: "阿德莫尔角第三座客运航站楼已获得全部规划许可。",
    wordContradictedLine: "南泊位改造工程总造价为240万英镑，并提前三个月完工。",
    speechFixture: join(ROOT, "tests/fixtures/speech/short-first-words-zh.wav"),
  },
} as const;

const PDF_PAGE_FACT = 147;
const PDF_PAGE_CAPITAL = 238;
const PDF_PAGES = 300;
const WORD_SECTIONS = 45;

function buildOperationsPdf(language: JourneyLanguage): Uint8Array {
  const copy = TEXT[language];
  const pages: PdfPage[] = [];
  for (let page = 1; page <= PDF_PAGES; page += 1) {
    if (language === "en") {
      if (page === PDF_PAGE_FACT) {
        pages.push({
          lines: [
            `Harbour Operations Manual 2026 — Page ${page}`,
            "Section 14.7 — Kestrel Bay Morning Crossings",
            copy.pdfFactQuote,
            "It departed late on 68% of weekday mornings due to single-ramp van loading.",
            "Weekday freight vans arrive between 07:05 and 07:25 and share the sole ramp.",
          ],
        });
      } else if (page === PDF_PAGE_CAPITAL) {
        pages.push({
          lines: [
            `Harbour Operations Manual 2026 — Page ${page}`,
            "Section 23.8 — South Berth Capital Upgrade",
            copy.pdfCapitalQuote,
            "Dredging and fender reinforcement accounted for 42% of annual capital spend.",
          ],
        });
      } else {
        const chapter = Math.ceil(page / 10);
        pages.push({
          lines: [
            `Harbour Operations Manual 2026 — Chapter ${chapter}, Page ${page}`,
            `Operational log entry ${page}: berth clearance and tide gauge inspection ok.`,
            `Watch teams verified navigation lights and quay gangways for period ${page}.`,
          ],
        });
      }
    } else if (page === PDF_PAGE_FACT) {
      pages.push({
        chineseLines: [
          `2026海港运营手册 第${page}页`,
          "第14.7节 隼湾早班渡轮运行评估",
          copy.pdfFactQuote,
          "因单坡道货车排队，68%的工作日早班延误发船。",
          "货运厢车在07:05至07:25集中进港并共用唯一坡道。",
          "早高峰延误会连续波及后续港内接驳班次。",
          "本节核对结果已纳入海港年度运行评估台账。",
          "供港口管理委员会审查早班客货分流优化方案。",
        ],
      });
    } else if (page === PDF_PAGE_CAPITAL) {
      pages.push({
        chineseLines: [
          `2026海港运营手册 第${page}页`,
          "第23.8节 南泊位改造工程决算",
          copy.pdfCapitalQuote,
          "航道疏浚与护舷加固占全年资本支出的42%。",
          "其余资金用于岸电控制柜更新与防潮闸门维护。",
          "工程审计组已核对施工合同与分期付款凭证。",
          "全部款项均在董事会批准的预算额度内执行。",
          "相关支出口径已同步至港口年度财务预算表。",
        ],
      });
    } else {
      const chapter = Math.ceil(page / 10);
      pages.push({
        chineseLines: [
          `2026海港运营手册 第${chapter}章 第${page}页`,
          `运行记录第${page}条：完成泊位净空与潮位计巡检。`,
          `值班团队对第${page}周期航标灯和坡道进行维护。`,
          `调度室复核第${page}时段船舶靠泊顺序与岸电状态。`,
          `维护组同步更新系船柱防腐涂层与闸门保养计划。`,
          `低潮窗口安全检测记录及应急器材台账核对无误。`,
        ],
      });
    }
  }
  return buildPdf(pages, {
    info: {
      Title: language === "en" ? "Harbour Operations Manual 2026" : "2026海港运营手册",
    },
  });
}

function buildAuditWordReport(language: JourneyLanguage): Buffer {
  const copy = TEXT[language];
  const paragraphs: { text: string; heading?: number }[] = [];
  if (language === "en") {
    paragraphs.push(
      { text: "North Pier Independent Audit Report", heading: 1 },
      { text: "Executive Findings", heading: 2 },
      { text: copy.pdfFactQuote },
      { text: copy.wordContradictedLine },
      {
        text: "Winter sailings operate on the reduced November-to-March timetable with standard pilotage cover.",
      },
    );
    for (let section = 1; section <= WORD_SECTIONS; section += 1) {
      paragraphs.push({ text: `Appendix ${section} — Berth Inspection Record`, heading: 2 });
      for (let para = 1; para <= 4; para += 1) {
        paragraphs.push({
          text:
            `Inspection record ${section}.${para}: quay masonry, mooring bollards, electrical shore power cabinets, ` +
            "and gangway safety rails were examined during low water. Maintenance logs confirm scheduled coatings, " +
            "hydraulic pressure checks, and tide-gate lubrication were completed in line with harbour standing orders " +
            "across the north and south operating basins throughout the 2026 audit cycle.",
        });
      }
    }
  } else {
    paragraphs.push(
      { text: "北码头独立审计报告", heading: 1 },
      { text: "核心审计发现", heading: 2 },
      { text: copy.pdfFactQuote },
      { text: copy.wordContradictedLine },
      { text: "冬季航线按11月至次年3月的精简时刻表运行，并配备常规引航值守。" },
    );
    for (let section = 1; section <= WORD_SECTIONS; section += 1) {
      paragraphs.push({ text: `附录 ${section} — 泊位巡检记录`, heading: 2 });
      for (let para = 1; para <= 4; para += 1) {
        paragraphs.push({
          text:
            `巡检记录 ${section}.${para}：在低潮窗口期间对码头砌体、系船柱、岸电控制柜及登船安全护栏进行了逐项检查。` +
            "维护台账显示，2026年审计周期内南北港池的防腐涂层、坡道液压压力测试及防潮闸门润滑均按港口规程按期完成。",
        });
      }
    }
  }
  return docxOf(paragraphs);
}

function buildBudgetWorkbook(language: JourneyLanguage): Buffer {
  const book = new WorkbookBuilder();
  if (language === "en") {
    book
      .sheet("Summary")
      .text("A1", "Category")
      .text("B1", "2025 Actual")
      .text("C1", "2026 Budget")
      .text("A2", "South Berth Upgrade")
      .number("B2", 1200000)
      .number("C2", 3100000)
      .text("A3", "Ramp Maintenance")
      .number("B3", 280000)
      .number("C3", 340000)
      .text("A4", "Pilotage Operations")
      .number("B4", 620000)
      .number("C4", 660000)
      .text("A5", "Total Harbour Spend")
      .formula("B5", "SUM(B2:B4)", 2100000)
      .formula("C5", "SUM(C2:C4)", 4100000);
    book
      .sheet("Crossings")
      .text("A1", "Crossing")
      .text("B1", "Q3 Avg Passengers")
      .text("C1", "Weekday Late Share")
      .text("A2", "07:40 Kestrel Bay")
      .number("B2", 412)
      .number("C2", 0.68)
      .text("A3", "09:15 Kestrel Bay")
      .number("B3", 295)
      .number("C3", 0.14);
  } else {
    book
      .sheet("汇总")
      .text("A1", "项目")
      .text("B1", "2025实际")
      .text("C1", "2026预算")
      .text("A2", "南泊位改造")
      .number("B2", 1200000)
      .number("C2", 3100000)
      .text("A3", "坡道维护")
      .number("B3", 280000)
      .number("C3", 340000)
      .text("A4", "引航运行")
      .number("B4", 620000)
      .number("C4", 660000)
      .text("A5", "港口支出合计")
      .formula("B5", "SUM(B2:B4)", 2100000)
      .formula("C5", "SUM(C2:C4)", 4100000);
    book
      .sheet("渡轮班次")
      .text("A1", "班次")
      .text("B1", "三季度日均客流")
      .text("C1", "工作日延误比例")
      .text("A2", "07:40 隼湾早班")
      .number("B2", 412)
      .number("C2", 0.68)
      .text("A3", "09:15 隼湾班次")
      .number("B3", 295)
      .number("C3", 0.14);
  }
  return book.xlsx();
}

/**
 * Repeats a real speech fixture with 1.2s breaths to create a 125-second meeting recording so
 * Chromium's fake microphone plays natural speech across the full two-minute recording.
 */
async function buildTwoMinuteMeetingWav(sourceWav: string, destination: string): Promise<void> {
  const clip = monoSamples(await readFile(sourceWav), sourceWav);
  const pauseSamples = Math.round(MEETING_SAMPLE_RATE * 1.2);
  const targetSamples = MEETING_SAMPLE_RATE * 125;
  const out = new Float32Array(targetSamples);
  let cursor = 0;
  while (cursor < targetSamples) {
    const take = Math.min(clip.length, targetSamples - cursor);
    out.set(clip.subarray(0, take), cursor);
    cursor += take + pauseSamples;
  }
  await writeFile(destination, encodeWav(toPcm16(out)));
}

export async function createJourneyCorpus(
  dir: string,
  language: JourneyLanguage,
): Promise<JourneyCorpus> {
  const copy = TEXT[language];
  const pdfPath = join(dir, copy.pdfFile);
  const docxPath = join(dir, copy.docxFile);
  const xlsxPath = join(dir, copy.xlsxFile);
  const meetingWavPath = join(dir, `meeting-2min-${language}.wav`);
  await Promise.all([
    writeFile(pdfPath, buildOperationsPdf(language)),
    writeFile(docxPath, buildAuditWordReport(language)),
    writeFile(xlsxPath, buildBudgetWorkbook(language)),
    buildTwoMinuteMeetingWav(copy.speechFixture, meetingWavPath),
  ]);
  return {
    language,
    pdfPath,
    pdfName: copy.pdfName,
    docxPath,
    docxName: copy.docxName,
    xlsxPath,
    xlsxName: copy.xlsxName,
    meetingWavPath,
    pdfPageFact: PDF_PAGE_FACT,
    pdfPageCapital: PDF_PAGE_CAPITAL,
    pdfFactQuote: copy.pdfFactQuote,
    pdfCapitalQuote: copy.pdfCapitalQuote,
    wrongFigure: copy.wrongFigure,
    rightFigure: copy.rightFigure,
    unsupportedSentence: copy.unsupportedSentence,
    wordContradictedLine: copy.wordContradictedLine,
  };
}
