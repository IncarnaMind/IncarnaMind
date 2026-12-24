import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FakeScanScript } from "../../src/core/documents/scan/fake";
import { WorkbookBuilder } from "../../tests/helpers/financeWorkbooks";
import { buildPdf } from "../../tests/helpers/pdf";
import { para, plainDeck, pptxOf, rel, sp, txBody, xfrm } from "../../tests/helpers/pptx";
import { picture as inWord, paragraph, wordFile } from "../../tests/helpers/word";

/*
 * The sources and the checked files of a person who has pressed Check for a month, in each
 * language: what the earlier release reads, then checks with its own Check. Only helpers the
 * earlier release has too are used here, since the seed runs in its checkout.
 */

export type CheckedLanguage = "en" | "zh-CN";
export const CHECKED_PROFILES = { en: "checked-en", "zh-CN": "checked-zh" } as const;

const SCANS = join(__dirname, "../../tests/fixtures/scans");
const picture = (id: string) => readFileSync(join(SCANS, `${id}.jpg`));
const READ = JSON.parse(readFileSync(join(SCANS, "read.json"), "utf8")) as FakeScanScript;
/** What the stand-in reads on the scan's pages, after its cover of plain text. */
export const scanScript = (language: CheckedLanguage): FakeScanScript => ({
  pages: Object.fromEntries(
    WORDS[language].scan.pages.map((id, at) => [String(at + 2), READ.pages[id] ?? {}]),
  ),
});

const level = (at: number, format: string, text: string) =>
  `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/></w:lvl>`;
const NUMBERING = [
  `<w:abstractNum w:abstractNumId="0">${level(0, "decimal", "%1.")}${level(1, "decimal", "%1.%2")}</w:abstractNum>`,
  `<w:abstractNum w:abstractNumId="1">${level(0, "chineseCounting", "第%1条")}${level(1, "chineseCounting", "（%2）")}</w:abstractNum>`,
  `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>`,
  `<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>`,
].join("");

interface Words {
  tides: { name: string; lines: string[] };
  scan: { name: string; pages: [string, string]; better: [string, string][]; stamped: string };
  contract: { name: string; clauses: [head: string, under: string[]][] };
  finance: { name: string; lines: string[] };
  market: { name: string; lines: string[] };
  web: { title: string; address: string; line: string }[];
  /** The claims a report makes, by what the alpha's check says of each. */
  claims: {
    supported: string;
    contradicted: string;
    absent: string;
    contract: string;
    clauseNumber: string;
    scan: string;
    scanOther: string;
    web: string;
    market: string;
    view: string;
    library: string;
  };
  files: {
    pdf: string;
    word: string;
    deck: string;
    workbook: string;
    long: string;
    handed: string;
    drawn: string;
  };
  /** What the drawn deck says: a line cited from it, and two that only a later version reads. */
  drawn: { cited: string; equation: [before: string, after: string]; diagram: string };
  /** What a picture in the contract and in the drawn deck says, which only a later version reads. */
  pictured: string;
  notes: {
    checked: string;
    corrected: string;
    stopped: string;
    cited: string;
    plain: string;
    late: string;
  };
  unsent: string;
  longLine: (at: number) => string;
}

export const WORDS: Record<CheckedLanguage, Words> = {
  en: {
    tides: {
      name: "Tides",
      lines: [
        "Spring tides happen at new moon and at full moon.",
        "Harbours publish the times of high water every 12 months.",
        "Neap tides follow about seven days after each spring tide.",
      ],
    },
    scan: {
      name: "Signed scan",
      pages: ["en-clean", "en-noisy"],
      better: [
        ["sixty (6O) days", "sixty (60) days"],
        ["The tide gange at", "The tide gauge at"],
      ],
      stamped: "Approved for release on 12 May 2025 by the harbour board.",
    },
    contract: {
      name: "Supply contract",
      clauses: [
        ["Delivery", ["The Supplier delivers the timber within 20 days of each order."]],
        [
          "Payment",
          [
            "Invoices for timber are paid within 45 days of receipt.",
            "Late invoices bear interest at 4 per cent a year.",
          ],
        ],
      ],
    },
    finance: {
      name: "Finance notes",
      lines: [
        "Rent for 2026 is 14000 and for 2027 14000.",
        "Office insurance for 2026 is 2200 and for 2027 2500.",
      ],
    },
    market: {
      name: "Market review",
      lines: [
        "The market hall sold 5400 stalls last year.",
        "Most stall holders renewed for two seasons.",
      ],
    },
    web: [
      {
        title: "Lighthouse history",
        address: "https://encyclopedia.example/lighthouse",
        line: "The northern lighthouse was first lit in 1871 by oil lamps.",
      },
      {
        title: "Ferry timetable",
        address: "https://ferries.example/timetable",
        line: "The island ferry leaves the quay every 40 minutes in summer.",
      },
    ],
    claims: {
      supported: "Spring tides happen at new moon and full moon.",
      contradicted: "Harbours publish the times of high water every 6 months.",
      absent: "Penguins nest on the harbour cliffs in winter.",
      contract: "Invoices for timber are paid within 45 days of receipt.",
      clauseNumber: "Clause 2.2 sets the interest on late invoices.",
      scan: "Salt marsh cover at station 2 fell by 6 per cent since the autumn count.",
      scanOther: "Either party may terminate this Agreement for convenience.",
      web: "The northern lighthouse was first lit in 1871 by oil lamps.",
      market: "The market hall sold 5400 stalls last year.",
      view: "We believe the harbour should grow slowly.",
      library: "The Library holds more than forty Documents.",
    },
    files: {
      pdf: "Harbour report",
      word: "Board paper",
      deck: "Harbour review",
      workbook: "Office budget",
      long: "Long survey",
      handed: "Season deck",
      drawn: "Quay drawings",
    },
    drawn: {
      cited: "The eastern quay was widened by 14 metres in 2024.",
      equation: ["The gauge stores ", " readings a year."],
      diagram: "Dredging removed 5200 tonnes of silt in March.",
    },
    pictured: "Mooring rings are tested to 90 tonnes each winter.",
    notes: {
      checked: "Harbour brief",
      corrected: "Corrected brief",
      stopped: "Stopped brief",
      cited: "Cited brief",
      plain: "Plain brief",
      late: "Late brief",
    },
    unsent: "Compare the two ferry timetables and say which one is newer",
    longLine: (at) =>
      `Survey point ${at} recorded a depth of ${20 + (at % 30)} metres beside the outer quay.`,
  },
  "zh-CN": {
    tides: {
      name: "潮汐资料",
      lines: [
        "大潮发生在新月和满月的时候。",
        "港口每 12 个月公布一次高潮时刻表。",
        "小潮大约在每次大潮之后七天出现。",
      ],
    },
    scan: {
      name: "签字扫描件",
      pages: ["zh-clean", "zh-noisy"],
      better: [
        ["一、乙应于签订本合同之向甲方", "一、乙方应于签订本合同之日向甲方"],
        ["三是新员工流失率偏高", "三是新员工的流失率偏高"],
      ],
      stamped: "二〇二五年四月八日经总经理办公会审定。",
    },
    contract: {
      name: "供货合同",
      clauses: [
        ["交货", ["供方应在每份订单后 20 日内交付木材。"]],
        ["付款", ["需方应在收到发票后 45 日内支付木材货款。", "逾期付款按年利率 4% 计收利息。"]],
      ],
    },
    finance: {
      name: "财务说明",
      lines: [
        "2026 年租金为 14000 元，2027 年租金为 14000 元。",
        "2026 年办公保险为 2200 元，2027 年办公保险为 2500 元。",
      ],
    },
    market: {
      name: "市场回顾",
      lines: ["市场大厅去年售出 5400 个摊位。", "多数摊主续签了两个季度。"],
    },
    web: [
      {
        title: "灯塔历史",
        address: "https://encyclopedia.example/dengta",
        line: "北部灯塔于 1871 年首次用油灯点亮。",
      },
      {
        title: "渡轮时刻表",
        address: "https://ferries.example/shike",
        line: "夏季岛上渡轮每 40 分钟从码头开出一班。",
      },
    ],
    claims: {
      supported: "大潮发生在新月和满月的时候。",
      contradicted: "港口每 6 个月公布一次高潮时刻表。",
      absent: "企鹅冬天在悬崖上筑巢。",
      contract: "需方应在收到发票后 45 日内支付木材货款。",
      clauseNumber: "第二条（二）规定了逾期付款的利息。",
      scan: "华东区销售额最高，达到四百六十二万元。",
      scanOther: "甲方应在十五个工作日内无息退还押金。",
      web: "北部灯塔于 1871 年首次用油灯点亮。",
      market: "市场大厅去年售出 5400 个摊位。",
      view: "我们认为港口应当缓慢扩建。",
      library: "文库里有四十多份文档。",
    },
    files: {
      pdf: "港口报告",
      word: "董事会文件",
      deck: "港口评审",
      workbook: "办公预算",
      long: "长篇测量",
      handed: "季度演示",
      drawn: "码头图示",
    },
    drawn: {
      cited: "东码头在 2024 年拓宽了 14 米。",
      equation: ["水位计每年保存 ", " 条读数。"],
      diagram: "三月疏浚清除了 5200 吨淤泥。",
    },
    pictured: "系船环每年冬天按 90 吨拉力测试。",
    notes: {
      checked: "港口简报",
      corrected: "改正简报",
      stopped: "停下的简报",
      cited: "引用简报",
      plain: "普通笔记",
      late: "最后的简报",
    },
    unsent: "比较两份渡轮时刻表，说说哪一份更新",
    longLine: (at) => `第 ${at} 号测点在外码头旁测得水深 ${20 + (at % 30)} 米。`,
  },
};

/**
 * The same pages as a better reading gives them: words put right, and a line found under a stamp;
 * and what the pictures in the contract's section and on the drawn deck's first slide say (#5038).
 */
export function betterScanScript(language: CheckedLanguage): FakeScanScript {
  const { scan } = WORDS[language];
  const pages = Object.entries(scanScript(language).pages).map(([page, read]) => {
    const lines = (read.lines ?? []).map((line) => {
      const { text, ...rest } = typeof line === "string" ? { text: line } : line;
      const put = scan.better.reduce((words, [from, to]) => words.replace(from, to), text);
      return { ...rest, text: put };
    });
    return [page, { ...read, lines: page === "3" ? [...lines, scan.stamped] : lines }];
  });
  return { pages: { ...Object.fromEntries(pages), "1": { lines: [WORDS[language].pictured] } } };
}

/** What the scripted AI says of the claims shared words alone would get wrong. */
export const truthOf = (language: CheckedLanguage) => {
  const { claims, tides, scan, contract } = WORDS[language];
  const zh = language === "zh-CN";
  return [
    {
      // A PDF Chromium printed gives some Chinese letters as radicals, so its figure is matched.
      match: zh ? "每 6 个" : claims.contradicted,
      verdict: "contradicted",
      sourceQuote: tides.lines[1],
      explanation: zh ? "文档写的是每 12 个月。" : "The Document says every 12 months.",
      change: { replace: zh ? "6 个月" : "6 months", with: zh ? "12 个月" : "12 months" },
    },
    {
      match: claims.absent,
      verdict: "not found",
      explanation: zh ? "没有文档提到这一点。" : "No Document says so.",
    },
    {
      match: claims.clauseNumber,
      verdict: "partly supported",
      sourceQuote: contract.clauses[1]?.[1][1],
      explanation: zh
        ? "条文写了利息，没有写条号。"
        : "The interest is there; no clause number is.",
    },
    { match: claims.supported, verdict: "supported", sourceQuote: tides.lines[0] },
    { match: claims.contract, verdict: "supported", sourceQuote: contract.clauses[1]?.[1][0] },
    { match: claims.scan, verdict: "supported", sourceQuote: scanLine(scan.pages[1], claims.scan) },
    {
      match: claims.scanOther,
      verdict: "supported",
      sourceQuote: scanLine(scan.pages[0], claims.scanOther),
    },
    { match: claims.view, verdict: "own view" },
    { match: claims.library, verdict: "library unsettled" },
  ];
};

const letters = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, "");
/** The line read on a scanned page that shares the claim's opening or closing words. */
function scanLine(page: string, claim: string): string {
  const lines = (READ.pages[page]?.lines ?? []).map((line) =>
    typeof line === "string" ? line : line.text,
  );
  const said = letters(claim);
  const found = lines.find((line) => {
    const read = letters(line);
    return [said.slice(0, 10), said.slice(-8)].some((part) => read.includes(part));
  });
  if (!found) throw new Error(`Nothing read on ${page} says "${claim}".`);
  return found;
}

/**
 * A picture in a Word file, `width` and `height` in EMU, with the shape its page isn't drawn without.
 * Made here: this folder also runs with the helpers of the version it updates from.
 */
const wordPicture = (part: string, width: number, height: number) =>
  inWord(part, "")
    .replace(/cx="\d+" cy="\d+"/u, `cx="${width}" cy="${height}"`)
    .replace(
      "</pic:pic>",
      `<pic:spPr><a:xfrm><a:ext cx="${width}" cy="${height}"/></a:xfrm></pic:spPr></pic:pic>`,
    );

export function sourceFiles(language: CheckedLanguage): Record<string, Uint8Array | string> {
  const w = WORDS[language];
  const list = language === "en" ? 1 : 2;
  const contract = wordFile({
    body: [
      paragraph(w.contract.name, { style: "Heading1" }),
      ...w.contract.clauses.flatMap(([head, under]) => [
        paragraph(head, { numId: list, ilvl: 0 }),
        ...under.map((text) => paragraph(text, { numId: list, ilvl: 1 })),
      ]),
      `<w:p>${wordPicture("rId9", 4_876_800, 2_743_200)}</w:p>`,
    ].join(""),
    numbering: NUMBERING,
    media: { rId9: { name: "media/image1.jpg", data: picture("en-small") } },
  });
  return {
    [`${w.tides.name}.md`]: `# ${w.tides.name}\n\n${w.tides.lines.join("\n\n")}\n`,
    [`${w.scan.name}.pdf`]: buildPdf([
      { lines: ["2026-11"] },
      ...w.scan.pages.map((id) => ({ scan: picture(id) })),
    ]),
    [`${w.contract.name}.docx`]: contract,
    [`${w.finance.name}.md`]: `# ${w.finance.name}\n\n${w.finance.lines.join("\n\n")}\n`,
    [`${w.market.name}.pptx`]: plainDeck([{ title: w.market.name, lines: w.market.lines }]),
  };
}

/** A page with text enough for the app to keep it (`MIN_READABLE`). */
export const webPage = (page: { title: string; line: string }) =>
  `<!doctype html><html><head><title>${page.title}</title></head><body><article><h1>${page.title}</h1><p>${page.line}</p>${Array.from({ length: 24 }, (_, at) => `<p>${page.title}, ${at + 1}: ${1900 + at * 3}, ${at * 11 + 7}.</p>`).join("")}</article></body></html>`;

/** The claims every checked report and Note makes, in order. */
export const claimsOf = (language: CheckedLanguage) => Object.values(WORDS[language].claims);

export function deckOf(language: CheckedLanguage, corrected = false): Buffer {
  const { claims, files, tides } = WORDS[language];
  return plainDeck([
    { title: files.handed },
    {
      title: "1",
      lines: [corrected ? (tides.lines[1] ?? "") : claims.contradicted, claims.supported],
    },
    { title: "2", lines: [claims.absent] },
  ]);
}

const DIAGRAM = "http://schemas.openxmlformats.org/drawingml/2006/diagram";
const DGM = `xmlns:dgm="${DIAGRAM}"`;

/** A deck whose slide holds a text box with an equation and a SmartArt graphic around its lines (#5099). */
function drawnDeck(language: CheckedLanguage): Buffer {
  const { claims, drawn } = WORDS[language];
  const [before, after] = drawn.equation;
  const run = (text: string) => `<a:r><a:t>${text}</a:t></a:r>`;
  const equation = sp({
    id: 11,
    name: "Equation",
    spPr: xfrm(457200, 200000, 8000000, 400000),
    body: txBody(
      `<a:p>${run(before)}<a14:m><m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:sSup><m:e><m:r><m:t>2</m:t></m:r></m:e><m:sup><m:r><m:t>22</m:t></m:r></m:sup></m:sSup></m:oMath></a14:m>${run(after)}</a:p>`,
    ),
  });
  const without = sp({
    id: 11,
    name: "Equation",
    spPr: xfrm(457200, 200000, 8000000, 400000),
    body: txBody(para(" ")),
  });
  return pptxOf({
    slides: [
      {
        shapes: `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" Requires="a14">${equation}</mc:Choice><mc:Fallback>${without}</mc:Fallback></mc:AlternateContent>${sp(
          {
            id: 3,
            name: "Lines",
            txBox: true,
            spPr: xfrm(457200, 700000, 8000000, 1500000),
            body: txBody(
              drawnLines(language)
                .map((line) => para(line))
                .join(""),
            ),
          },
        )}<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="Diagram"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="2600000"/><a:ext cx="6000000" cy="2000000"/></p:xfrm><a:graphic><a:graphicData uri="${DIAGRAM}"><dgm:relIds ${DGM} r:dm="rData"/></a:graphicData></a:graphic></p:graphicFrame><p:pic><p:nvPicPr><p:cNvPr id="7" name="Picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rPicture"/></p:blipFill><p:spPr>${xfrm(6600000, 2600000, 4800000, 2700000)}</p:spPr></p:pic>`,
        rels: `${rel("rData", "diagramData", "../diagrams/data1.xml")}${rel("rPicture", "image", "../media/image1.jpg")}`,
      },
      { shapes: sp({ id: 2, body: txBody(para(claims.absent)) }) },
    ],
    parts: [
      { name: "ppt/media/image1.jpg", data: picture("en-small") },
      {
        name: "ppt/diagrams/data1.xml",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><dgm:dataModel ${DGM} xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><dgm:ptLst><dgm:pt modelId="1"><dgm:t><a:bodyPr/><a:p>${run(drawn.diagram)}</a:p></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>`,
      },
    ],
  });
}

/** The lines of the drawn deck's text box, as the person first had them or with the wrong one put right. */
export function drawnLines(language: CheckedLanguage, corrected = false): string[] {
  const { claims, drawn, tides } = WORDS[language];
  return [drawn.cited, corrected ? (tides.lines[1] ?? "") : claims.contradicted, claims.supported];
}

function budget(language: CheckedLanguage): Buffer {
  const zh = language === "zh-CN";
  const book = new WorkbookBuilder();
  book
    .sheet(zh ? "计划" : "Plan")
    .text("A1", zh ? "项目" : "Item")
    .text("B1", "2026")
    .text("C1", "2027")
    .text("A2", zh ? "租金" : "Rent")
    .number("B2", 14000)
    .number("C2", 14000)
    .text("A3", zh ? "办公保险" : "Office insurance")
    .number("B3", 2200)
    .number("C3", 2300)
    .text("A4", zh ? "合计" : "Total")
    .formula("B4", "SUM(B2:B3)", 16200)
    .formula("C4", "SUM(C2:C3)", 16800);
  return book.xlsx();
}

/** The checked PDF's page, for Chromium to print: a PDF as a browser or Google Docs saves one. */
export function reportPage(language: CheckedLanguage): string {
  const { files } = WORDS[language];
  const claims = claimsOf(language).map((each) => `<p>${each}</p>`);
  return `<!doctype html><meta charset="utf-8"><title>${files.pdf}</title><h1>${files.pdf}</h1>${claims.slice(0, 5).join("")}<div style="break-before:page"></div>${claims.slice(5).join("")}`;
}

/** The other files the person had checked, by name; the long one's check is stopped halfway. */
export function reportFiles(language: CheckedLanguage): Record<string, Uint8Array | string> {
  const { files, longLine } = WORDS[language];
  const claims = claimsOf(language);
  return {
    [`${files.word}.docx`]: wordFile({
      body: [
        paragraph(files.word, { style: "Heading1" }),
        ...claims.map((each) => paragraph(each)),
      ].join(""),
    }),
    [`${files.deck}.pptx`]: plainDeck([
      { title: files.deck },
      { title: "1", lines: claims.slice(0, 5) },
      { title: "2", lines: claims.slice(5, 9), notes: claims.slice(9) },
    ]),
    [`${files.drawn}.pptx`]: drawnDeck(language),
    [`${files.workbook}.xlsx`]: budget(language),
    [`${files.long}.docx`]: wordFile({
      body: [
        paragraph(files.long, { style: "Heading1" }),
        ...Array.from({ length: 160 }, (_, at) => paragraph(longLine(at + 1))),
      ].join(""),
    }),
  };
}
