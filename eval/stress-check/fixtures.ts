import { execFileSync } from "node:child_process";
import { deflateSync } from "node:zlib";
import { DOMParser } from "@xmldom/xmldom";
import { unzip } from "../../tests/helpers/docx";
import { WorkbookBuilder } from "../../tests/helpers/financeWorkbooks";
import { buildPdf } from "../../tests/helpers/pdf";
import { para, pptxOf, sp, txBody, xfrm } from "../../tests/helpers/pptx";
import {
  commented,
  NUMBERING,
  note,
  noteMark,
  paragraph,
  picture,
  run,
  table,
  tracked,
  wordFile,
} from "../../tests/helpers/word";

export type ExpectedMark =
  | "supported"
  | "contradicted"
  | "not-found"
  | "quote-not-found"
  | "own-view";

export interface TruthSentence {
  index: number;
  text: string;
  expected: ExpectedMark;
  /** The key phrase in the reference Document that decides this sentence (if any). */
  sourceQuote?: string;
  /** The exact page in the reference PDF (1-based) where the evidence lives. */
  sourcePage?: number;
  /** The right wording when contradicted. */
  rightFragment?: string;
  /** The wrong wording in the sentence when contradicted. */
  wrongFragment?: string;
}

export interface ProcessMemorySnapshot {
  totalRssMb: number;
  processCount: number;
  byPid: { pid: number; rssMb: number; name: string }[];
}

/**
 * Samples RSS memory of an Electron app's main process and all its direct/descendant child
 * processes using exact PIDs (never `ps aux` or `ps -ef`).
 */
export function sampleProcessTreeMemory(rootPid: number): ProcessMemorySnapshot {
  const pids = new Set<number>([rootPid]);
  try {
    const out = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,comm="], {
      encoding: "utf8",
      timeout: 5_000,
    });
    const rows = out
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const match = line.match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/);
        if (!match) return null;
        return {
          pid: Number(match[1]),
          ppid: Number(match[2]),
          rssKb: Number(match[3]),
          comm: match[4] ?? "",
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);

    let added = true;
    while (added) {
      added = false;
      for (const row of rows) {
        if (pids.has(row.ppid) && !pids.has(row.pid)) {
          pids.add(row.pid);
          added = true;
        }
      }
    }
    const byPid = rows
      .filter((row) => pids.has(row.pid))
      .map((row) => ({
        pid: row.pid,
        rssMb: Math.round((row.rssKb / 1024) * 10) / 10,
        name: row.comm.split("/").at(-1) ?? row.comm,
      }));
    const totalRssMb = Math.round(byPid.reduce((sum, p) => sum + p.rssMb, 0) * 10) / 10;
    return { totalRssMb, processCount: byPid.length, byPid };
  } catch {
    return { totalRssMb: 0, processCount: 0, byPid: [] };
  }
}

export const PORTS_EN = [
  "Alderwick",
  "Bramley",
  "Corhaven",
  "Dunmore",
  "Easton",
  "Falkirk",
  "Gresham",
  "Harrow",
  "Ilford",
  "Jarrow",
  "Kestrel",
  "Lymington",
  "Marlow",
  "Norwich",
  "Oakham",
  "Penryn",
  "Quinton",
  "Redcar",
  "Selby",
  "Tiverton",
] as const;

export const PORTS_ZH = [
  "青港",
  "白湾",
  "松洲",
  "南浦",
  "东屿",
  "北渡",
  "西汀",
  "石门",
  "兰溪",
  "海宁",
  "明沙",
  "云津",
  "玉峡",
  "金礁",
  "竹湾",
  "翠洲",
  "龙口",
  "凤尾",
  "鹿鸣",
  "鹤渡",
] as const;

/** A 5-page reference PDF used for everyday checks and bad-page Citation tests (page 99 does not exist). */
export function buildSmallReferencePdf(lang: "en" | "zh-CN"): Buffer {
  const pages = Array.from({ length: 5 }, (_, p) => {
    const port = lang === "zh-CN" ? PORTS_ZH[p] : PORTS_EN[p];
    const ships = 1100 + p * 120;
    const rev = 24 + p * 6;
    const staff = 320 + p * 45;
    if (lang === "zh-CN") {
      return {
        chineseLines: [
          `港务年报 第 ${p + 1} 页：${port}港区运营记录`,
          `2025 年${port}港区共接靠货轮 ${ships} 艘次，全年港务营收达到 ${rev}00 万元。`,
          `截至 2025 年底，${port}港区在册正式员工人数为 ${staff} 人，准点率保持在 96.${p}%。`,
        ],
      };
    }
    return {
      lines: [
        `Harbour Authority Annual Ledger — Page ${p + 1}: ${port} Terminal`,
        `In 2025 the ${port} terminal handled ${ships} cargo vessels and recorded revenue of $${rev}.0 million.`,
        `By December 2025 the ${port} terminal employed ${staff} full-time staff with on-time dispatch at 96.${p}%.`,
      ],
    };
  });
  return Buffer.from(buildPdf(pages));
}

/**
 * Generates a real 300-page reference PDF with distinct, deterministic facts on every page
 * so large-Library checks and Passage jumps can verify exact pages across the entire document.
 */
export function build300PageReferencePdf(): Buffer {
  const pages = Array.from({ length: 300 }, (_, i) => {
    const pageNum = i + 1;
    const port = PORTS_EN[i % PORTS_EN.length];
    const vessels = 400 + pageNum * 7;
    const tonnage = 120 + pageNum * 3;
    const berth = (i % 12) + 1;
    return {
      lines: [
        `Maritime Operations Compendium 2025 — Section ${pageNum} (${port} Berth ${berth})`,
        `Record M-${String(pageNum).padStart(3, "0")}: ${port} Berth ${berth} logged ${vessels} vessel arrivals and ${tonnage} thousand metric tons in 2025.`,
        `Inspection cycle ${pageNum} confirmed quay depth of ${(10 + (i % 6) * 0.5).toFixed(1)} metres and crane availability of ${(91 + (i % 8)).toFixed(1)}%.`,
        `Maintenance ledger reference COMP-${pageNum} archived under northern district operations.`,
      ],
    };
  });
  return Buffer.from(buildPdf(pages));
}

function referenceFactLine(index: number, lang: "en" | "zh-CN"): string {
  const id = index + 1;
  const port =
    lang === "zh-CN" ? PORTS_ZH[index % PORTS_ZH.length] : PORTS_EN[index % PORTS_EN.length];
  const berth = Math.floor(index / 20) + 1;
  const vessels = 500 + id * 11;
  const rev = 15 + id * 2;
  if (lang === "zh-CN") {
    return `编号 F${String(id).padStart(3, "0")}：2025 年${port}第 ${berth} 泊位接靠船只 ${vessels} 艘次，实现营收 ${rev}0 万元。`;
  }
  return `Entry F${String(id).padStart(3, "0")}: In 2025 ${port} Berth ${berth} handled ${vessels} vessels and generated $${rev} million in revenue.`;
}

/** Generates a dense Markdown reference corpus covering up to 220 distinct facts (EN or zh-CN). */
export function buildReferenceCorpus(lang: "en" | "zh-CN", factCount = 220): string {
  const lines: string[] = [
    lang === "zh-CN"
      ? "# 2025 年全国港口运营与财务总账"
      : "# National Maritime Operations & Financial Register 2025",
    "",
  ];
  for (let i = 0; i < factCount; i++) {
    lines.push(referenceFactLine(i, lang));
  }
  return `${lines.join("\n\n")}\n`;
}

/**
 * Generates a Note of `count` sentences with deterministic ground truth:
 * - ~60% supported (exact figures from the corpus)
 * - ~20% contradicted (altered vessel count directly contradicting the corpus)
 * - ~15% not-found (topic completely absent from the corpus)
 * - ~5% own-view (writer's own recommendation)
 */
export function buildTruthNote(count: number, lang: "en" | "zh-CN"): TruthSentence[] {
  const items: TruthSentence[] = [];
  for (let i = 0; i < count; i++) {
    const id = i + 1;
    const port = lang === "zh-CN" ? PORTS_ZH[i % PORTS_ZH.length] : PORTS_EN[i % PORTS_EN.length];
    const berth = Math.floor(i / 20) + 1;
    const vessels = 500 + id * 11;
    const wrongVessels = vessels + 350;
    const rev = 15 + id * 2;
    const mod = i % 10;

    if (mod === 2 || mod === 7) {
      // Contradicted
      if (lang === "zh-CN") {
        items.push({
          index: i,
          text: `编号 F${String(id).padStart(3, "0")} 显示，2025 年${port}第 ${berth} 泊位接靠船只 ${wrongVessels} 艘次，实现营收 ${rev}0 万元。`,
          expected: "contradicted",
          sourceQuote: `编号 F${String(id).padStart(3, "0")}：2025 年${port}第 ${berth} 泊位接靠船只 ${vessels} 艘次，实现营收 ${rev}0 万元。`,
          wrongFragment: `${wrongVessels} 艘次`,
          rightFragment: `${vessels} 艘次`,
        });
      } else {
        items.push({
          index: i,
          text: `Entry F${String(id).padStart(3, "0")} reports that ${port} Berth ${berth} handled ${wrongVessels} vessels and generated $${rev} million in 2025.`,
          expected: "contradicted",
          sourceQuote: `Entry F${String(id).padStart(3, "0")}: In 2025 ${port} Berth ${berth} handled ${vessels} vessels and generated $${rev} million in revenue.`,
          wrongFragment: `${wrongVessels} vessels`,
          rightFragment: `${vessels} vessels`,
        });
      }
    } else if (mod === 4 || mod === 9) {
      // Not found (absent from all Documents)
      if (lang === "zh-CN") {
        items.push({
          index: i,
          text: `编号 U${String(id).padStart(3, "0")}：2025 年冬季${port}第 ${berth} 泊位曾因极地浮冰停航 ${12 + (i % 7)} 天。`,
          expected: "not-found",
        });
      } else {
        items.push({
          index: i,
          text: `Unverified U${String(id).padStart(3, "0")}: During winter 2025 ${port} Berth ${berth} closed for ${12 + (i % 7)} days due to Arctic pack ice.`,
          expected: "not-found",
        });
      }
    } else if (mod === 8) {
      // Writer's own view
      if (lang === "zh-CN") {
        items.push({
          index: i,
          text: `我们认为${port}第 ${berth} 泊位明年应当优先考虑升级岸电设备以提升长期竞争力。`,
          expected: "own-view",
        });
      } else {
        items.push({
          index: i,
          text: `We believe ${port} Berth ${berth} should prioritize shore-power upgrades next year to stay competitive.`,
          expected: "own-view",
        });
      }
    } else {
      // Supported
      if (lang === "zh-CN") {
        items.push({
          index: i,
          text: `编号 F${String(id).padStart(3, "0")} 记录 2025 年${port}第 ${berth} 泊位接靠船只 ${vessels} 艘次，营收 ${rev}0 万元。`,
          expected: "supported",
          sourceQuote: `编号 F${String(id).padStart(3, "0")}：2025 年${port}第 ${berth} 泊位接靠船只 ${vessels} 艘次，实现营收 ${rev}0 万元。`,
        });
      } else {
        items.push({
          index: i,
          text: `Entry F${String(id).padStart(3, "0")} shows ${port} Berth ${berth} handled ${vessels} vessels and generated $${rev} million in 2025.`,
          expected: "supported",
          sourceQuote: `Entry F${String(id).padStart(3, "0")}: In 2025 ${port} Berth ${berth} handled ${vessels} vessels and generated $${rev} million in revenue.`,
        });
      }
    }
  }
  return items;
}

/** Tiny deterministic RGB PNG generator for inline Word pictures. */
function makePng(width: number, height: number, seedHue: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (data: Buffer) => {
    let c = 0xffffffff;
    for (const byte of data) c = (crcTable[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const i = y * (width * 3 + 1) + 1 + x * 3;
      raw[i] = (40 + seedHue * 30 + (x % 40)) & 0xff;
      raw[i + 1] = (100 + (y % 60)) & 0xff;
      raw[i + 2] = (180 - seedHue * 20) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function validPicture(id: string, alt: string): string {
  return `<w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="476250"/><wp:docPr id="1" name="Picture 1" descr="${alt}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="Picture 1"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="476250"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}

/**
 * Generates a realistic 50-page Word report (.docx) with headings, tables, pictures,
 * page breaks, and either planted claims (default, for stress-check) or reference-only facts
 * (`options.referenceOnly`, when used as an evidence Document).
 */
export function build50PageWordReport(
  lang: "en" | "zh-CN",
  options?: { referenceOnly?: boolean },
): {
  buffer: Buffer;
  truth: TruthSentence[];
} {
  const referenceOnly = options?.referenceOnly ?? false;
  const truth = referenceOnly ? [] : buildTruthNote(50, lang);
  const bodyParts: string[] = [];
  const img1 = makePng(96, 48, 1);
  const img2 = makePng(96, 48, 2);

  bodyParts.push(
    paragraph(
      lang === "zh-CN"
        ? "2025 年全国港口运营深度审查报告（50 页）"
        : "National Maritime Operations Review 2025 (50-Page Report)",
      { style: "Title" },
    ),
  );

  for (let page = 0; page < 50; page++) {
    const lineText = referenceOnly ? referenceFactLine(page, lang) : (truth[page]?.text ?? "");
    const sectionTitle =
      lang === "zh-CN"
        ? `${page + 1}. 第 ${page + 1} 节：泊位与财务核查`
        : `${page + 1}. Section ${page + 1}: Terminal Audit`;
    if (page > 0) {
      bodyParts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    }
    bodyParts.push(
      paragraph(sectionTitle, {
        style: "Heading1",
      }),
    );
    bodyParts.push(paragraph(lineText));
    // Add realistic body volume so the report is genuinely 50 pages when rendered.
    for (let p = 0; p < 3; p++) {
      bodyParts.push(
        paragraph(
          lang === "zh-CN"
            ? `本节记录了第 ${page + 1} 页的日常巡检背景说明（段落 ${p + 1}），用于整理调度日志、装卸班次以及月度复核安排。`
            : `Background operational context for page ${page + 1} (paragraph ${p + 1}), summarizing dispatch logs, shift handovers, and quarterly review procedures across regional terminals.`,
        ),
      );
    }
    if (page % 5 === 0) {
      bodyParts.push(
        table([
          lang === "zh-CN" ? ["指标", "数值", "状态"] : ["Metric", "Value", "Status"],
          [
            lang === "zh-CN" ? `巡检序号 ${page + 1}` : `Audit Row ${page + 1}`,
            `${100 + page}`,
            lang === "zh-CN" ? "已归档" : "Logged",
          ],
        ]),
      );
    }
    if (page === 0) bodyParts.push(paragraph(validPicture("rIdImg1", "Terminal volume chart")));
    if (page === 25) bodyParts.push(paragraph(validPicture("rIdImg2", "Mid-year dispatch chart")));
  }

  const buffer = wordFile({
    body: bodyParts.join(""),
    numbering: NUMBERING,
    media: {
      rIdImg1: { name: "media/image1.png", data: img1 },
      rIdImg2: { name: "media/image2.png", data: img2 },
    },
  });
  return { buffer, truth };
}

/**
 * Generates a 30-slide PowerPoint deck (.pptx) with planted true/contradicted/uncovered claims.
 */
export function build30SlideDeck(): { buffer: Buffer; truth: TruthSentence[] } {
  const truth = buildTruthNote(30, "en");
  const slides = truth.map((item, idx) => {
    const title = sp({
      id: 2,
      name: "Title",
      ph: '<p:ph type="title"/>',
      spPr: xfrm(457200, 274638, 8229600, 900000),
      body: txBody(para(`Slide ${idx + 1}: Terminal Operations`)),
    });
    const body = sp({
      id: 3,
      name: "Content",
      ph: '<p:ph idx="1"/>',
      spPr: xfrm(457200, 1400000, 8229600, 3200000),
      body: txBody(para(item.text) + para(`Regional review slide ${idx + 1} of 30.`)),
    });
    return { shapes: title + body };
  });
  return { buffer: pptxOf({ slides }), truth };
}

/**
 * Generates a multi-sheet workbook (.xlsx) with:
 * - Sheet 1 ("Cover_Units"): unit notice ("Revenue in USD millions; Vessels in counts.")
 * - Sheet 2 ("Operations_1200"): 1,200 data rows
 * - Sheet 3 ("Audit_Summary"): either 10 planted summary rows + wrong cached total (default, for
 *   stress-check) or 10 reference-only rows + exact total (`options.referenceOnly`, for evidence).
 */
export function build1200RowWorkbook(options?: { referenceOnly?: boolean }): {
  buffer: Buffer;
  truth: TruthSentence[];
} {
  const referenceOnly = options?.referenceOnly ?? false;
  const book = new WorkbookBuilder();
  book
    .sheet("Cover_Units")
    .text("A1", "National Maritime Financial Workbook 2025")
    .text("A2", "Units: Revenue in USD millions; Vessels in counts.");

  const ops = book
    .sheet("Operations_1200")
    .text("A1", "RowId")
    .text("B1", "Derived_Vessels")
    .text("C1", "Derived_Revenue");
  for (let i = 0; i < 1200; i++) {
    const row = i + 2;
    const v = 500 + (i % 50) * 11;
    const rev = 15 + (i % 50) * 2;
    ops
      .text(`A${row}`, `R${String(i + 1).padStart(4, "0")}`)
      .formula(`B${row}`, `${v}+0`, v)
      .formula(`C${row}`, `${rev}+0`, rev);
  }

  const truth: TruthSentence[] = [];
  const summary = book
    .sheet("Audit_Summary")
    .text("A1", "Entry")
    .text("B1", "Vessels")
    .text("C1", "Revenue_USD_M");
  let totalVessels = 0;
  let totalRev = 0;
  if (referenceOnly) {
    for (let id = 1; id <= 10; id++) {
      const row = id + 1;
      const label = `Entry F${String(id).padStart(3, "0")}`;
      const realVessels = 500 + id * 11;
      const rev = 15 + id * 2;
      totalVessels += realVessels;
      totalRev += rev;
      summary.text(`A${row}`, label).number(`B${row}`, realVessels).number(`C${row}`, rev);
    }
    summary
      .text("A12", "Total")
      .formula("B12", "SUM(B2:B11)", totalVessels)
      .formula("C12", "SUM(C2:C11)", totalRev);
    return { buffer: book.xlsx(), truth };
  }

  const baseTruth = buildTruthNote(10, "en");
  for (const item of baseTruth) {
    const id = item.index + 1;
    const row = id + 1;
    const label =
      item.expected === "not-found"
        ? `Unverified U${String(id).padStart(3, "0")}`
        : `Entry F${String(id).padStart(3, "0")}`;
    const realVessels = 500 + id * 11;
    const shownVessels = item.expected === "contradicted" ? realVessels + 350 : realVessels;
    const rev = 15 + id * 2;
    totalVessels += shownVessels;
    totalRev += rev;
    summary.text(`A${row}`, label).number(`B${row}`, shownVessels).number(`C${row}`, rev);

    const vesselExpected: TruthSentence["expected"] =
      item.expected === "own-view" ? "supported" : item.expected;
    truth.push({
      index: truth.length,
      text: `${label} — Vessels: ${shownVessels}`,
      expected: vesselExpected,
      sourceQuote: item.sourceQuote,
      wrongFragment: item.expected === "contradicted" ? String(shownVessels) : undefined,
      rightFragment: item.expected === "contradicted" ? String(realVessels) : undefined,
    });
    truth.push({
      index: truth.length,
      text: `${label} — Revenue_USD_M: ${rev}`,
      expected: item.expected === "not-found" ? "not-found" : "supported",
      sourceQuote: item.sourceQuote,
    });
  }
  // Total row: B12 is exact; C12 has an intentionally wrong cached total (+500) caught by HyperFormula
  summary
    .text("A12", "Total")
    .formula("B12", "SUM(B2:B11)", totalVessels)
    .formula("C12", "SUM(C2:C11)", totalRev + 500);

  return { buffer: book.xlsx(), truth };
}

/**
 * Generates a multi-page PDF report with planted claims referencing the 300-page compendium.
 */
export function buildReportPdfFor300PageLib(): { buffer: Buffer; truth: TruthSentence[] } {
  const truth: TruthSentence[] = [];
  const pages: { lines: string[] }[] = [];
  const pickedPages = [1, 15, 42, 88, 125, 173, 210, 245, 279, 300];
  pickedPages.forEach((p, idx) => {
    const port = PORTS_EN[(p - 1) % PORTS_EN.length]!;
    const berth = ((p - 1) % 12) + 1;
    const vessels = 400 + p * 7;
    const tonnage = 120 + p * 3;
    const quote = `Record M-${String(p).padStart(3, "0")}: ${port} Berth ${berth} logged ${vessels} vessel arrivals and ${tonnage} thousand metric tons in 2025.`;
    if (idx % 3 === 1) {
      const wrong = vessels + 190;
      const text = `Record M-${String(p).padStart(3, "0")} states ${port} Berth ${berth} logged ${wrong} vessel arrivals and ${tonnage} thousand metric tons in 2025.`;
      truth.push({
        index: idx,
        text,
        expected: "contradicted",
        sourceQuote: quote,
        sourcePage: p,
        wrongFragment: `${wrong} vessel arrivals`,
        rightFragment: `${vessels} vessel arrivals`,
      });
      pages.push({ lines: [`Audit Extract ${idx + 1}`, text] });
    } else if (idx % 3 === 2) {
      const text = `Unverified M-${String(p).padStart(3, "0")}: ${port} Berth ${berth} installed automated drone cranes in November 2025.`;
      truth.push({ index: idx, text, expected: "not-found" });
      pages.push({ lines: [`Audit Extract ${idx + 1}`, text] });
    } else {
      const text = `Record M-${String(p).padStart(3, "0")} confirms ${port} Berth ${berth} logged ${vessels} vessel arrivals and ${tonnage} thousand metric tons in 2025.`;
      truth.push({
        index: idx,
        text,
        expected: "supported",
        sourceQuote: quote,
        sourcePage: p,
      });
      pages.push({ lines: [`Audit Extract ${idx + 1}`, text] });
    }
  });
  return { buffer: Buffer.from(buildPdf(pages)), truth };
}

/**
 * Generates an academic PDF containing 80 references with exact ground truth for local
 * Crossref / OpenAlex / arXiv services.
 */
export function build80ReferencePaper(): {
  pdf: Buffer;
  referenceLines: string[];
  crossrefWorks: {
    DOI: string;
    title: string[];
    author: { family: string; given: string }[];
    issued: { "date-parts": number[][] };
  }[];
  openAlexWorks: {
    id: string;
    doi: string;
    display_name: string;
    publication_date: string;
    authorships: { author: { display_name: string } }[];
  }[];
  expectedCounts: {
    total: number;
    foundCrossref: number;
    foundOpenAlex: number;
    mismatch: number;
    invented: number;
  };
  expectedEntries: {
    index: number;
    needle: string;
    expectedMark: "found" | "mismatch" | "not-listed";
  }[];
} {
  const crossrefWorks: {
    DOI: string;
    title: string[];
    author: { family: string; given: string }[];
    issued: { "date-parts": number[][] };
  }[] = [];
  const openAlexWorks: {
    id: string;
    doi: string;
    display_name: string;
    publication_date: string;
    authorships: { author: { display_name: string } }[];
  }[] = [];

  const refLines: string[] = [];
  const expectedEntries: {
    index: number;
    needle: string;
    expectedMark: "found" | "mismatch" | "not-listed";
  }[] = [];
  const surnames = [
    "Aldridge",
    "Bhatia",
    "Caldwell",
    "Delgado",
    "Eriksson",
    "Fujimoto",
    "Galloway",
    "Haddad",
    "Ibrahim",
    "Jansen",
    "Kowalski",
    "Lindholm",
    "Mendes",
    "Nakamura",
    "Okafor",
    "Petrov",
    "Quintero",
    "Rasmussen",
    "Sorensen",
    "Takahashi",
  ];

  const topics = [
    "Estuarine",
    "Barotropic",
    "Deltaic",
    "Littoral",
    "Subtidal",
    "Nearshore",
    "Shelf",
    "Intertidal",
    "Fjord",
    "Lagoon",
    "Shoaling",
    "Bathymetric",
    "Fluvial",
    "Benthic",
    "Pelagic",
    "Tidal",
    "Wave-driven",
    "Harbour",
    "Channel",
    "Breakwater",
    "Dredged",
    "Alluvial",
    "Turbidity",
    "Salinity",
    "Ekman",
    "Geostrophic",
    "Morphodynamic",
    "Swash",
    "Surf-zone",
    "Rip-current",
    "Upwelling",
    "Stratified",
    "Plume",
    "Outfall",
    "Jetty",
    "Spit",
    "Barrier",
    "Marsh",
    "Mangrove",
    "Reef",
    "Canyon",
    "Slope",
    "Abyssal",
    "Basin",
    "Strait",
  ];
  const nouns = [
    "Transport",
    "Flux",
    "Advection",
    "Dispersion",
    "Deposition",
    "Erosion",
    "Circulation",
    "Mixing",
    "Resuspension",
    "Settling",
    "Scour",
    "Accretion",
    "Attenuation",
    "Resonance",
    "Dynamics",
  ];

  // 1..45: Found in Crossref (with DOI)
  for (let i = 1; i <= 45; i++) {
    const family = surnames[(i - 1) % surnames.length]!;
    const year = 2000 + (i % 24);
    const doi = `10.5555/stress.cr.${String(i).padStart(3, "0")}`;
    const title = `${topics[(i - 1) % topics.length]} Sediment ${nouns[(i - 1) % nouns.length]} ${i}`;
    crossrefWorks.push({
      DOI: doi,
      title: [title],
      author: [{ family, given: "Alex" }],
      issued: { "date-parts": [[year, 6, 15]] },
    });
    refLines.push(`[${i}] ${family}, A. (${year}). ${title}. Coast. Sci. doi:${doi}.`);
    expectedEntries.push({ index: i, needle: title, expectedMark: "found" });
  }

  // 46..60: Found in OpenAlex (no Crossref entry, metadata search)
  for (let i = 46; i <= 60; i++) {
    const family = surnames[(i - 1) % surnames.length]!;
    const year = 2010 + (i % 14);
    const title = `${topics[(i - 1) % topics.length]} Basin ${nouns[(i - 1) % nouns.length]} Series ${i}`;
    openAlexWorks.push({
      id: `https://openalex.org/W900000${i}`,
      doi: `https://doi.org/10.5555/stress.oa.${i}`,
      display_name: title,
      publication_date: `${year}-05-10`,
      authorships: [{ author: { display_name: `Alex ${family}` } }],
    });
    refLines.push(`[${i}] ${family}, A. (${year}). ${title}. Proc. Ocean Syst.`);
    expectedEntries.push({ index: i, needle: title, expectedMark: "found" });
  }

  // 61..65: Mismatched year (exists in Crossref with year+7)
  for (let i = 61; i <= 65; i++) {
    const family = surnames[(i - 1) % surnames.length]!;
    const realYear = 2021;
    const citedYear = 2014;
    const doi = `10.5555/stress.mm.${String(i).padStart(3, "0")}`;
    const title = `${topics[(i - 1) % topics.length]} Wave ${nouns[(i - 1) % nouns.length]} Trial ${i}`;
    crossrefWorks.push({
      DOI: doi,
      title: [title],
      author: [{ family, given: "Jordan" }],
      issued: { "date-parts": [[realYear, 3, 1]] },
    });
    refLines.push(`[${i}] ${family}, J. (${citedYear}). ${title}. Marine Rev. doi:${doi}.`);
    expectedEntries.push({ index: i, needle: title, expectedMark: "mismatch" });
  }

  // 66..80: Invented references (15 works absent from all services)
  for (let i = 66; i <= 80; i++) {
    const family = surnames[(i - 1) % surnames.length]!;
    const year = 2018 + (i % 6);
    const topic = topics[(i - 1) % topics.length];
    const title = `Phantasmic ${topic} Resonance Lattices ${i}`;
    refLines.push(`[${i}] ${family}, Z. (${year}). ${title}. J. Fabr. Stud.`);
    expectedEntries.push({ index: i, needle: title, expectedMark: "not-listed" });
  }

  // Split 80 references across 8 PDF pages (10 per page with blank separators so each is its own block)
  const pages: { lines: string[] }[] = [
    {
      lines: [
        "Comprehensive Synthesis of Coastal Sediment Transport",
        "",
        "In 2025 Alderwick Berth 1 handled 511 vessels and generated $17 million in revenue.",
      ],
    },
  ];
  for (let p = 0; p < 8; p++) {
    const slice = refLines.slice(p * 10, (p + 1) * 10).flatMap((line) => [line, ""]);
    pages.push({ lines: p === 0 ? ["References", "", ...slice] : slice });
  }
  return {
    pdf: Buffer.from(buildPdf(pages)),
    referenceLines: refLines,
    crossrefWorks,
    openAlexWorks,
    expectedCounts: {
      total: 80,
      foundCrossref: 45,
      foundOpenAlex: 15,
      mismatch: 5,
      invented: 15,
    },
    expectedEntries,
  };
}

/**
 * Generates a rich .docx fixture for Word round-trip testing (EN or zh-CN):
 * numbered headings, bold/italic paragraphs, tables, multiple inline PNG pictures,
 * numbered & bulleted lists, Word footnotes, Word endnotes, comments, and tracked changes.
 */
export function buildRoundTripDocx(lang: "en" | "zh-CN"): {
  buffer: Buffer;
  expectedHeadings: string[];
  expectedParagraphs: string[];
  expectedTableCells: string[];
  expectedFootnotes: string[];
  expectedEndnotes: string[];
  expectedImages: Buffer[];
} {
  const img1 = makePng(64, 32, 0);
  const img2 = makePng(64, 32, 3);
  const fn1Inline = noteMark("footnote", 1);
  const fn1Note = note("footnote", 1, [
    lang === "zh-CN"
      ? "脚注一：所有营收数字均经年度审计确认。"
      : "Footnote one: all revenue figures were confirmed by the annual audit.",
  ]);
  const fn2Inline = noteMark("footnote", 2);
  const fn2Note = note("footnote", 2, [
    lang === "zh-CN"
      ? "脚注二：鹿特丹泊位于八月完成改造。"
      : "Footnote two: the Rotterdam berth upgrade finished in August.",
  ]);
  const en1Inline = noteMark("endnote", 1);
  const en1Note = note("endnote", 1, [
    lang === "zh-CN"
      ? "尾注一：附表口径与国际海事标准一致。"
      : "Endnote one: appendix definitions align with maritime reporting standards.",
  ]);
  const cmt = commented(
    0,
    "Linnea Sato",
    lang === "zh-CN" ? "请确认第三季度口径。" : "Please confirm Q3 basis.",
    run(lang === "zh-CN" ? "第三季度" : "third quarter"),
  );

  const h1 = lang === "zh-CN" ? "1. 执行摘要" : "1. Executive Summary";
  const h2 = lang === "zh-CN" ? "1.1 运营数据表" : "1.1 Operational Metrics";
  const h3 = lang === "zh-CN" ? "2. 图表与建议" : "2. Figures and Recommendations";
  const cells =
    lang === "zh-CN"
      ? ["港区", "船次", "营收（百万元）", "青港", "1240", "48.2", "白湾", "980", "36.5"]
      : [
          "Terminal",
          "Vessels",
          "Revenue ($m)",
          "Alderwick",
          "1240",
          "48.2",
          "Bramley",
          "980",
          "36.5",
        ];

  const body = [
    paragraph(h1, { style: "Heading1" }),
    paragraph(
      `${run(lang === "zh-CN" ? "本报告汇总了" : "This report summarizes the ")}${cmt.inline}${run(
        lang === "zh-CN" ? "的港口运营表现" : " maritime performance",
        { b: true },
      )}${fn1Inline}${run(lang === "zh-CN" ? "。" : ".")}`,
    ),
    paragraph(
      `${run(lang === "zh-CN" ? "主要结论经过" : "Key findings were reviewed ")}${tracked(
        "ins",
        10,
        "Linnea Sato",
        lang === "zh-CN" ? "独立复核" : "independently",
      )}${run(lang === "zh-CN" ? "确认" : " prior to release")}${en1Inline}${run(".")}`,
    ),
    paragraph(h2, { style: "Heading2" }),
    table([cells.slice(0, 3), cells.slice(3, 6), cells.slice(6, 9)]),
    paragraph(lang === "zh-CN" ? "优先扩建深水泊位" : "Expand deep-water berths", { numId: 2 }),
    paragraph(lang === "zh-CN" ? "完善冷链调度系统" : "Upgrade cold-chain dispatch", { numId: 2 }),
    paragraph(h3, { style: "Heading1" }),
    paragraph(
      `${run(lang === "zh-CN" ? "下图展示了年度吞吐趋势" : "The charts below illustrate annual throughput", { i: true })}${fn2Inline}${run(".")}`,
    ),
    paragraph(picture("rIdPic1", "Throughput chart")),
    paragraph(picture("rIdPic2", "Efficiency chart")),
  ].join("");

  const buffer = wordFile({
    body,
    numbering: NUMBERING,
    footnotes: fn1Note + fn2Note,
    endnotes: en1Note,
    comments: cmt.comment,
    media: {
      rIdPic1: { name: "media/image1.png", data: img1 },
      rIdPic2: { name: "media/image2.png", data: img2 },
    },
  });

  return {
    buffer,
    expectedHeadings: [h1, h2, h3],
    expectedParagraphs:
      lang === "zh-CN"
        ? [
            "本报告汇总了第三季度的港口运营表现。",
            "主要结论经过独立复核确认.",
            "优先扩建深水泊位",
            "完善冷链调度系统",
            "下图展示了年度吞吐趋势.",
          ]
        : [
            "This report summarizes the third quarter maritime performance.",
            "Key findings were reviewed independently prior to release.",
            "Expand deep-water berths",
            "Upgrade cold-chain dispatch",
            "The charts below illustrate annual throughput.",
          ],
    expectedTableCells: cells,
    expectedFootnotes: [
      lang === "zh-CN" ? "所有营收数字均经年度审计确认" : "all revenue figures were confirmed",
      lang === "zh-CN" ? "鹿特丹泊位于八月完成改造" : "Rotterdam berth upgrade finished in August",
    ],
    expectedEndnotes: [
      lang === "zh-CN" ? "附表口径与国际海事标准一致" : "appendix definitions align with maritime",
    ],
    expectedImages: [img1, img2],
  };
}

export interface DocxValidationResult {
  valid: boolean;
  errors: string[];
  stats: {
    partCount: number;
    imageParts: string[];
    footnoteIds: string[];
    endnoteIds: string[];
    commentIds: string[];
    headingTexts: string[];
    tableCount: number;
    tableCells: string[];
    bodyText: string;
  };
}

/**
 * Programmatically validates a .docx OOXML package:
 * - Valid ZIP container with required parts ([Content_Types].xml, _rels/.rels, word/document.xml, word/_rels/document.xml.rels)
 * - Well-formed XML in every .xml and .rels part (zero parser errors)
 * - Every Relationship Target resolves to an existing non-empty ZIP entry (excluding External)
 * - Every footnoteReference / endnoteReference / commentRangeStart has a matching definition
 * - Extracts headings, tables, images, footnotes, endnotes, comments, and body text for structural comparison.
 */
export function validateDocxPackage(buffer: Buffer): DocxValidationResult {
  const errors: string[] = [];
  let parts: Map<string, Buffer>;
  try {
    parts = unzip(buffer);
  } catch (error) {
    return {
      valid: false,
      errors: [`ZIP unpack failed: ${error instanceof Error ? error.message : String(error)}`],
      stats: {
        partCount: 0,
        imageParts: [],
        footnoteIds: [],
        endnoteIds: [],
        commentIds: [],
        headingTexts: [],
        tableCount: 0,
        tableCells: [],
        bodyText: "",
      },
    };
  }

  for (const required of [
    "[Content_Types].xml",
    "_rels/.rels",
    "word/document.xml",
    "word/_rels/document.xml.rels",
  ]) {
    if (!parts.has(required)) errors.push(`Missing required OOXML part: ${required}`);
  }

  type XmlDoc = ReturnType<DOMParser["parseFromString"]>;
  const parseXml = (name: string, bytes: Buffer): XmlDoc | null => {
    const xmlErrors: string[] = [];
    const parser = new DOMParser({
      onError: (level, message) => {
        if (level === "error" || level === "fatalError") xmlErrors.push(`${level}: ${message}`);
      },
    });
    const doc = parser.parseFromString(bytes.toString("utf8"), "application/xml");
    if (xmlErrors.length > 0) {
      errors.push(`XML errors in ${name}: ${xmlErrors.slice(0, 3).join("; ")}`);
      return null;
    }
    return doc;
  };

  const parsedParts = new Map<string, XmlDoc>();
  for (const [name, bytes] of parts.entries()) {
    if (name.endsWith(".xml") || name.endsWith(".rels")) {
      const doc = parseXml(name, bytes);
      if (doc) parsedParts.set(name, doc);
    }
  }

  // Validate all internal relationships resolve to existing entries
  for (const [name, doc] of parsedParts.entries()) {
    if (!name.endsWith(".rels")) continue;
    const baseDir = name === "_rels/.rels" ? "" : name.replace(/_rels\/[^/]+\.rels$/, "");
    const rels = doc.getElementsByTagName("Relationship");
    for (let i = 0; i < rels.length; i++) {
      const rel = rels.item(i);
      if (!rel) continue;
      if (rel.getAttribute("TargetMode") === "External") continue;
      const target = rel.getAttribute("Target") ?? "";
      if (!target) {
        errors.push(`Empty relationship Target in ${name}`);
        continue;
      }
      const normalized = target.startsWith("/") ? target.slice(1) : resolveZipPath(baseDir, target);
      if (!parts.has(normalized)) {
        errors.push(`Broken relationship in ${name}: ${target} -> ${normalized}`);
      } else if ((parts.get(normalized)?.byteLength ?? 0) === 0) {
        errors.push(`Empty target part referenced by ${name}: ${normalized}`);
      }
    }
  }

  const docXml = parsedParts.get("word/document.xml");
  const footnoteDefs = new Set<string>();
  const endnoteDefs = new Set<string>();
  const commentDefs = new Set<string>();

  const fnDoc = parsedParts.get("word/footnotes.xml");
  if (fnDoc) {
    const nodes = fnDoc.getElementsByTagName("w:footnote");
    for (let i = 0; i < nodes.length; i++) {
      const id = nodes.item(i)?.getAttribute("w:id");
      if (id && Number(id) > 0) footnoteDefs.add(id);
    }
  }
  const enDoc = parsedParts.get("word/endnotes.xml");
  if (enDoc) {
    const nodes = enDoc.getElementsByTagName("w:endnote");
    for (let i = 0; i < nodes.length; i++) {
      const id = nodes.item(i)?.getAttribute("w:id");
      if (id && Number(id) > 0) endnoteDefs.add(id);
    }
  }
  const cmtDoc = parsedParts.get("word/comments.xml");
  if (cmtDoc) {
    const nodes = cmtDoc.getElementsByTagName("w:comment");
    for (let i = 0; i < nodes.length; i++) {
      const id = nodes.item(i)?.getAttribute("w:id");
      if (id) commentDefs.add(id);
    }
  }

  const headingTexts: string[] = [];
  const tableCells: string[] = [];
  let tableCount = 0;
  let bodyText = "";

  if (docXml) {
    // Check footnote references
    const fnRefs = docXml.getElementsByTagName("w:footnoteReference");
    for (let i = 0; i < fnRefs.length; i++) {
      const id = fnRefs.item(i)?.getAttribute("w:id");
      if (id && !footnoteDefs.has(id)) {
        errors.push(`Dangling footnoteReference w:id="${id}" not in word/footnotes.xml`);
      }
    }
    const enRefs = docXml.getElementsByTagName("w:endnoteReference");
    for (let i = 0; i < enRefs.length; i++) {
      const id = enRefs.item(i)?.getAttribute("w:id");
      if (id && !endnoteDefs.has(id)) {
        errors.push(`Dangling endnoteReference w:id="${id}" not in word/endnotes.xml`);
      }
    }
    const cmtStarts = docXml.getElementsByTagName("w:commentRangeStart");
    for (let i = 0; i < cmtStarts.length; i++) {
      const id = cmtStarts.item(i)?.getAttribute("w:id");
      if (id && !commentDefs.has(id)) {
        errors.push(`Dangling commentRangeStart w:id="${id}" not in word/comments.xml`);
      }
    }

    // Collect headings
    const paras = docXml.getElementsByTagName("w:p");
    const allTexts: string[] = [];
    for (let i = 0; i < paras.length; i++) {
      const p = paras.item(i);
      if (!p) continue;
      const pText = p.textContent?.trim() ?? "";
      if (pText) allTexts.push(pText);
      const styles = p.getElementsByTagName("w:pStyle");
      const val = styles.item(0)?.getAttribute("w:val") ?? "";
      if (/^Heading\d/i.test(val) && pText) headingTexts.push(pText);
    }
    bodyText = allTexts.join("\n");

    const tbls = docXml.getElementsByTagName("w:tbl");
    tableCount = tbls.length;
    const tcs = docXml.getElementsByTagName("w:tc");
    for (let i = 0; i < tcs.length; i++) {
      const txt = tcs.item(i)?.textContent?.trim() ?? "";
      if (txt) tableCells.push(txt);
    }
  }

  const imageParts = [...parts.keys()].filter((k) => k.startsWith("word/media/"));
  return {
    valid: errors.length === 0,
    errors,
    stats: {
      partCount: parts.size,
      imageParts,
      footnoteIds: [...footnoteDefs],
      endnoteIds: [...endnoteDefs],
      commentIds: [...commentDefs],
      headingTexts,
      tableCount,
      tableCells,
      bodyText,
    },
  };
}

function resolveZipPath(baseDir: string, target: string): string {
  const stack = baseDir.split("/").filter(Boolean);
  for (const seg of target.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") stack.pop();
    else stack.push(seg);
  }
  return stack.join("/");
}
