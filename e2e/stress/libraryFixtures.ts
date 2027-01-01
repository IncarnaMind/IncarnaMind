import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { deflateSync } from "node:zlib";
import { writeLockedPdf } from "../../tests/helpers/lockedPdf";
import { xlsxOf } from "../../tests/helpers/office";
import { buildPdf } from "../../tests/helpers/pdf";
import { pptxOf, sp, txBody, xfrm } from "../../tests/helpers/pptx";
import { buildZip } from "../../tests/helpers/zip";

const SUBJECTS = [
  ["Coastal ecology", ["tide", "estuary", "salt marsh", "seagrass", "sediment", "harbour"]],
  ["Climate policy", ["carbon", "emissions", "mitigation", "adaptation", "levy", "treaty"]],
  ["Tea trade", ["tea", "plantation", "auction", "export", "leaf", "harvest"]],
  ["Machine learning", ["model", "training", "dataset", "benchmark", "embedding", "evaluation"]],
  ["Contract law", ["clause", "liability", "indemnity", "breach", "warranty", "remedy"]],
  ["Public health", ["cohort", "vaccine", "incidence", "trial", "outcome", "screening"]],
  ["Urban planning", ["zoning", "transit", "housing", "density", "corridor", "permit"]],
  ["Finance", ["revenue", "margin", "forecast", "liquidity", "covenant", "ledger"]],
] as const;

const FILLER = [
  "the survey found",
  "in the second quarter",
  "according to the field notes",
  "compared with last year",
  "as the committee noted",
  "under the revised method",
  "the team recorded",
  "across all sites",
];

function makeRng(initial: number) {
  let seed = initial;
  const next = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  return { next, pick };
}

const escapeXml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) c = (CRC_TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function tinyPng(width: number, height: number, hue: number): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const i = y * (width * 3 + 1) + 1 + x * 3;
      const band = (x + y + hue * 37) % 64;
      raw[i] = band < 24 ? 42 + hue * 25 : 238;
      raw[i + 1] = band < 24 ? 95 + hue * 15 : 242;
      raw[i + 2] = band < 24 ? 205 - hue * 20 : 247;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export const PDF_300_NAME = "Annual survey (300 pages)";
export const PDF_PAGE_280_NEEDLE = "Pelagic beacon calibration 280-delta confirmed at north buoy.";
export const DOCX_50_NAME = "Quarterly report (50 pages)";
export const DOCX_50_NEEDLE =
  "Estuary sediment core 47 recorded salinity of 31.4 PSU at low water.";
export const PPTX_30_NAME = "Board deck (30 slides)";
export const PPTX_30_NEEDLE =
  "Slide 27 confirms northern terminal throughput reached 842,000 tonnes.";
export const XLSX_1200_NAME = "Financial model (1200 rows)";
export const XLSX_1200_NEEDLE = "Row-1180-Meridian-Audit";
export const SCALE_EN_NAME = "2026-09 Zephyr lighthouse telemetry 1947";
export const SCALE_EN_NEEDLE =
  "Zephyr lighthouse telemetry 1947 recorded peak swell of 4.8 metres.";
export const SCALE_ZH_NAME = "2026 东海灯塔遥测校准记录九四七";
export const SCALE_ZH_NEEDLE = "东海灯塔遥测校准记录九四七显示冬季风速峰值为每秒二十八米。";
export const LONG_ZH_STEM =
  "东海港区海岸带沉积物与潮汐水文长期观测综合评估报告二零二六年度春季至秋季全部观测断面原始数据汇编与复核说明终稿版附图表清单";
export const LOCKED_PDF_PASSWORD = "harbour-stress-password-2026";

/** Generates a 300-page PDF with a distinct needle sentence on page 280. */
export function build300PagePdf(): Uint8Array {
  const rng = makeRng(101);
  const words = SUBJECTS[0][1];
  return buildPdf(
    Array.from({ length: 300 }, (_, index) => {
      const page = index + 1;
      const lines = [
        `Chapter ${Math.floor(index / 20) + 1}, page ${page}`,
        ...(page === 280 ? [PDF_PAGE_280_NEEDLE] : []),
        ...Array.from({ length: 32 }, (_, line) => {
          const w1 = rng.pick(words);
          const w2 = rng.pick(words);
          return `Line ${page}.${line + 1}: ${rng.pick(FILLER)} ${w1} shifted ${rng.pick(FILLER)} ${w2}.`;
        }),
      ];
      return { lines };
    }),
  );
}

/** Generates a ~50-page Word report with headings, prose, tables, and embedded PNG figures. */
export function build50PageDocx(): Buffer {
  const rng = makeRng(202);
  const words = SUBJECTS[0][1];
  const body: string[] = [];
  const p = (text: string, style?: string) =>
    `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
  body.push(p(DOCX_50_NAME, "Title"));
  const imageCount = 6;
  let image = 0;
  for (let s = 1; s <= 50; s++) {
    body.push(p(`Section ${s}: Harbour basin review ${s}`, "Heading1"));
    if (s === 47) body.push(p(DOCX_50_NEEDLE));
    for (let k = 0; k < 5; k++) {
      const sent = Array.from(
        { length: 4 },
        () =>
          `${rng.pick(FILLER)} ${rng.pick(words)} held steady ${rng.pick(FILLER)} ${rng.pick(words)}.`,
      ).join(" ");
      body.push(p(sent));
    }
    if (s % 5 === 0) {
      const rows = [
        ["Transect", "Depth (m)", "Salinity (PSU)"],
        ...Array.from({ length: 4 }, (_, r) => [
          `T-${s}-${r + 1}`,
          (4.2 + r * 0.6).toFixed(1),
          (30.1 + r * 0.3).toFixed(1),
        ]),
      ];
      const trXml = rows
        .map(
          (cols) =>
            `<w:tr>${cols
              .map(
                (cell) =>
                  `<w:tc><w:p><w:r><w:t xml:space="preserve">${escapeXml(cell)}</w:t></w:r></w:p></w:tc>`,
              )
              .join("")}</w:tr>`,
        )
        .join("");
      body.push(`<w:tbl>${trXml}</w:tbl>`);
    }
    if (s % 8 === 0 && image < imageCount) {
      image++;
      const cx = 4572000;
      const cy = 2286000;
      body.push(
        `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${image}" name="Figure ${image}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${image}" name="image${image}.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg${image}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
      );
      body.push(p(`Figure ${image}: basin profile at section ${s}.`, "Caption"));
    }
  }
  const styles = ["Title", "Heading1", "Caption"]
    .map(
      (id) =>
        `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${id === "Heading1" ? "heading 1" : id.toLowerCase()}"/></w:style>`,
    )
    .join("");
  const rels = Array.from(
    { length: image },
    (_, i) =>
      `<Relationship Id="rIdImg${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${i + 1}.png"/>`,
  ).join("");
  return buildZip([
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    },
    {
      name: "word/_rels/document.xml.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${rels}</Relationships>`,
    },
    {
      name: "word/document.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body.join("")}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
    },
    {
      name: "word/styles.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`,
    },
    ...Array.from({ length: image }, (_, i) => ({
      name: `word/media/image${i + 1}.png`,
      data: tinyPng(320, 180, i % 4),
    })),
  ]);
}

/** Generates a 30-slide PowerPoint deck, or one of `count` slides, with a unique needle on slide 27. */
export function build30SlidePptx(count = 30): Buffer {
  const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`;
  return pptxOf({
    slides: Array.from({ length: count }, (_, index) => {
      const n = index + 1;
      const detail =
        n === 27
          ? PPTX_30_NEEDLE
          : `Quarter ${((n - 1) % 4) + 1} operations review for berth ${n}: revenue ${200 + n * 7} million with margin ${18 + (n % 9)}%.`;
      return {
        shapes:
          sp({
            id: 2,
            name: "Title",
            spPr: xfrm(457200, 300000, 8000000, 700000),
            body: txBody(
              `<a:p><a:r><a:rPr lang="en-GB" sz="2800" b="1"/><a:t>${escapeXml(`Board Slide ${n} — Harbour Operations`)}</a:t></a:r></a:p>`,
            ),
          }) +
          sp({
            id: 3,
            name: "Body",
            txBox: true,
            spPr: xfrm(457200, 1300000, 8000000, 1800000),
            body: txBody(
              `<a:p><a:r><a:rPr lang="en-GB" sz="1800"/><a:t>${escapeXml(detail)}</a:t></a:r></a:p>`,
            ),
          }),
      };
    }),
    parts: [{ name: "_rels/.rels", data: ROOT_RELS }],
  });
}

/** Generates a multi-sheet workbook with a 1,200-row Ledger sheet plus Summary and Assumptions. */
export function build1200RowXlsx(): Buffer {
  const rng = makeRng(303);
  return xlsxOf([
    {
      name: "Summary",
      rows: [
        ["Metric", "FY25", "FY26"],
        ["Total Revenue", 482000, 529400],
        ["Operating Margin", 0.24, 0.26],
        ["Net Cash", 91500, 114200],
      ],
    },
    {
      name: "Ledger",
      rows: [
        ["Entry", "Department", "Period", "Planned", "Actual", "Variance"],
        ...Array.from({ length: 1200 }, (_, i) => {
          const row = i + 1;
          const planned = Math.round(1000 + rng.next() * 9000);
          const actual = Math.round(planned * (0.9 + rng.next() * 0.2));
          return [
            row === 1180 ? XLSX_1200_NEEDLE : `Entry-${String(row).padStart(4, "0")}`,
            SUBJECTS[i % SUBJECTS.length]?.[0] ?? "Finance",
            `2026-Q${(i % 4) + 1}`,
            planned,
            actual,
            actual - planned,
          ];
        }),
      ],
    },
    {
      name: "Assumptions",
      rows: [
        ["Key", "Value", "Note"],
        ["Currency", "GBP", "All figures in thousands"],
        ["Discount rate", 0.085, "Approved by committee"],
        ["Inflation", 0.025, "Baseline"],
      ],
    },
  ]);
}

/** Generates a workbook wider than any screen: 400 rows of 150 columns, a day of readings in each. */
export function buildWideXlsx(): Buffer {
  const rng = makeRng(505);
  return xlsxOf([
    {
      name: "Readings",
      rows: [
        ["Station", ...Array.from({ length: 149 }, (_, day) => `Day ${day + 1}`)],
        ...Array.from({ length: 400 }, (_, row) => [
          `Station ${row + 1}`,
          ...Array.from({ length: 149 }, () => Math.round(rng.next() * 10_000) / 10),
        ]),
      ],
    },
  ]);
}

/** Generates a tiny valid single-page PDF, docx, pptx, or xlsx for batch/scale folders. */
function smallDocx(title: string, bodyText: string): Buffer {
  return buildZip([
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    },
    {
      name: "word/document.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${escapeXml(title)}</w:t></w:r></w:p><w:p><w:r><w:t>${escapeXml(bodyText)}</w:t></w:r></w:p></w:body></w:document>`,
    },
  ]);
}

function smallPptx(title: string, bodyText: string): Buffer {
  const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`;
  return pptxOf({
    slides: [
      {
        shapes:
          sp({
            id: 2,
            name: "Title",
            spPr: xfrm(457200, 300000, 8000000, 700000),
            body: txBody(`<a:p><a:r><a:t>${escapeXml(title)}</a:t></a:r></a:p>`),
          }) +
          sp({
            id: 3,
            name: "Body",
            txBox: true,
            spPr: xfrm(457200, 1200000, 8000000, 1200000),
            body: txBody(`<a:p><a:r><a:t>${escapeXml(bodyText)}</a:t></a:r></a:p>`),
          }),
      },
    ],
    parts: [{ name: "_rels/.rels", data: ROOT_RELS }],
  });
}

/** Writes 200 mixed files (`.pdf`, `.docx`, `.pptx`, `.xlsx`, `.md`, `.txt`, `.csv`, EN & zh-CN). */
export function writeMixedBatch(dir: string, count = 200): string[] {
  mkdirSync(dir, { recursive: true });
  const rng = makeRng(404);
  const paths: string[] = [];
  for (let i = 0; i < count; i++) {
    const entry = SUBJECTS[i % SUBJECTS.length] ?? SUBJECTS[0];
    const [subject, words] = entry;
    const isZh = i % 5 === 0;
    const tag = String(i + 1).padStart(3, "0");
    const stem = isZh
      ? `批次文档-${tag}-港口监测记录`
      : `Batch-${tag}-${subject.replace(/\s+/g, "-")}`;
    const body = isZh
      ? `第 ${i + 1} 份监测记录：东港区潮汐观测与航运调度数据均已归档。`
      : `Batch item ${i + 1}: ${rng.pick(FILLER)} ${rng.pick(words)} matched ${rng.pick(words)} review.`;
    let file = "";
    const mod = i % 7;
    if (mod === 0) {
      file = join(dir, `${stem}.pdf`);
      writeFileSync(
        file,
        buildPdf([{ lines: [`Batch PDF ${tag}`, body.replace(/[^\x20-\xff]/g, "-")] }]),
      );
    } else if (mod === 1) {
      file = join(dir, `${stem}.docx`);
      writeFileSync(file, smallDocx(stem, body));
    } else if (mod === 2) {
      file = join(dir, `${stem}.pptx`);
      writeFileSync(file, smallPptx(stem, body));
    } else if (mod === 3) {
      file = join(dir, `${stem}.xlsx`);
      writeFileSync(
        file,
        xlsxOf([
          {
            name: "Data",
            rows: [
              ["Item", "Value", "Note"],
              [stem, 100 + i, body],
            ],
          },
        ]),
      );
    } else if (mod === 4) {
      file = join(dir, `${stem}.csv`);
      writeFileSync(file, `Item,Value,Note\n${stem},${100 + i},"${body}"\n`);
    } else if (mod === 5) {
      file = join(dir, `${stem}.txt`);
      writeFileSync(file, `${stem}\n\n${body}\n`);
    } else {
      file = join(dir, `${stem}.md`);
      writeFileSync(file, `# ${stem}\n\n${body}\n`);
    }
    paths.push(file);
  }
  return paths;
}

/** Writes 2,000 nested mixed files under `dir`, including unique EN & zh-CN search needles. */
export function writeScaleFolder(
  dir: string,
  count = 2000,
): { total: number; versionTarget: string } {
  mkdirSync(dir, { recursive: true });
  const rng = makeRng(505);
  const years = ["2023", "2024", "2025", "2026"];
  let versionTarget = "";
  for (let i = 0; i < count; i++) {
    const entry = SUBJECTS[i % SUBJECTS.length] ?? SUBJECTS[0];
    const [subject, words] = entry;
    const year = years[i % years.length] ?? "2026";
    const sub = join(dir, subject, year, i % 3 === 0 ? "Drafts" : "");
    mkdirSync(sub, { recursive: true });
    if (i === 0) {
      versionTarget = join(sub, "Versioned Harbour Brief.md");
      writeFileSync(
        versionTarget,
        "# Versioned Harbour Brief\n\nRevision 1: baseline quay depth is 11.0 metres.\n",
      );
      continue;
    }
    if (i === 1) {
      writeFileSync(join(sub, `${SCALE_EN_NAME}.md`), `# ${SCALE_EN_NAME}\n\n${SCALE_EN_NEEDLE}\n`);
      continue;
    }
    if (i === 2) {
      writeFileSync(join(sub, `${SCALE_ZH_NAME}.md`), `# ${SCALE_ZH_NAME}\n\n${SCALE_ZH_NEEDLE}\n`);
      continue;
    }
    if (i === 3) {
      writeFileSync(
        join(sub, `${LONG_ZH_STEM}.md`),
        `# ${LONG_ZH_STEM}\n\n长中文文件名测试内容：东港区潮流速度保持稳定。\n`,
      );
      continue;
    }
    const kind =
      i < 26
        ? ((
            [
              "pdf",
              "docx",
              "pptx",
              "xlsx",
              "html",
              "csv",
              "rtf",
              "png",
              "vtt",
              "md",
              "txt",
            ] as const
          )[i % 11] ?? "md")
        : i % 50 === 0
          ? "pdf"
          : i % 25 === 0
            ? "html"
            : i % 15 === 0
              ? "csv"
              : i % 3 === 0
                ? "txt"
                : "md";
    const stem =
      i % 20 === 0
        ? `${year}-研究笔记-${String(i).padStart(4, "0")}`
        : `${year}-${String((i % 12) + 1).padStart(2, "0")}-${subject.replace(/\s+/g, "-")}-${String(i).padStart(4, "0")}`;
    const body =
      i % 20 === 0
        ? `第 ${i} 号中文研究摘要：海岸带沉积与港口航道定期测绘记录。`
        : `${rng.pick(FILLER)} ${rng.pick(words)} observed ${rng.pick(FILLER)} ${rng.pick(words)} (item ${i}).`;
    const file = join(sub, `${stem}.${kind}`);
    if (kind === "pdf") {
      writeFileSync(
        file,
        buildPdf([
          { lines: [stem.replace(/[^\x20-\xff]/g, "-"), body.replace(/[^\x20-\xff]/g, "-")] },
        ]),
      );
    } else if (kind === "docx") {
      writeFileSync(file, smallDocx(stem, body));
    } else if (kind === "pptx") {
      writeFileSync(file, smallPptx(stem, body));
    } else if (kind === "xlsx") {
      writeFileSync(
        file,
        xlsxOf([
          {
            name: "Data",
            rows: [
              ["Item", "Value", "Note"],
              [stem, i, body],
            ],
          },
        ]),
      );
    } else if (kind === "html") {
      writeFileSync(
        file,
        `<!doctype html><html><head><meta charset="utf-8"><title>${stem}</title></head><body><article><h1>${stem}</h1><p>${body}</p></article></body></html>`,
      );
    } else if (kind === "csv") {
      writeFileSync(file, `Item,Value,Note\n${stem},${i},"${body}"\n`);
    } else if (kind === "rtf") {
      writeFileSync(file, `{\\rtf1\\ansi ${stem}\\par ${body}}`);
    } else if (kind === "png") {
      writeFileSync(file, tinyPng(64, 48, i % 5));
    } else if (kind === "vtt") {
      writeFileSync(
        file,
        `WEBVTT\n\n00:00:01.000 --> 00:00:05.000\nSpeaker 1: ${stem} — ${body}\n`,
      );
    } else if (kind === "txt") {
      writeFileSync(file, `${stem}\n\n${body}\n`);
    } else {
      writeFileSync(file, `# ${stem}\n\n${body}\n`);
    }
  }
  return { total: count, versionTarget };
}

/** Writes hostile & edge-case files plus one healthy sibling file. */
export async function writeHostileFiles(dir: string): Promise<{
  files: string[];
  corruptPdf: string;
  corruptDocx: string;
  lockedPdf: string;
  zeroTxt: string;
  zeroPdf: string;
  longChinese: string;
  healthySibling: string;
}> {
  mkdirSync(dir, { recursive: true });
  const corruptPdf = join(dir, "Broken-report.pdf");
  writeFileSync(corruptPdf, Buffer.from("%PDF-1.4\ncorrupted-garbage-bytes-not-a-real-pdf\n"));
  const corruptDocx = join(dir, "Broken-memo.docx");
  writeFileSync(corruptDocx, Buffer.from("PK\x03\x04not-a-valid-zip-central-directory"));
  const lockedPdf = await writeLockedPdf(
    dir,
    "Locked-accounts.pdf",
    ["Confidential harbour accounts", "Opening balance is 12 million."],
    LOCKED_PDF_PASSWORD,
  );
  const zeroTxt = join(dir, "Empty-notes.txt");
  writeFileSync(zeroTxt, Buffer.alloc(0));
  const zeroPdf = join(dir, "Empty-scan.pdf");
  writeFileSync(zeroPdf, Buffer.alloc(0));
  const longChinese = join(dir, `${LONG_ZH_STEM}.md`);
  writeFileSync(
    longChinese,
    `# ${LONG_ZH_STEM}\n\n长中文文件名在资料库中应正确索引、截断显示并提供完整提示。\n`,
  );
  const healthySibling = join(dir, "Healthy-sibling.md");
  writeFileSync(
    healthySibling,
    "# Healthy sibling\n\nNorth lighthouse lens was inspected on 14 October and passed.\n",
  );
  return {
    files: [corruptPdf, corruptDocx, lockedPdf, zeroTxt, zeroPdf, longChinese, healthySibling],
    corruptPdf,
    corruptDocx,
    lockedPdf,
    zeroTxt,
    zeroPdf,
    longChinese,
    healthySibling,
  };
}

/** Lists every file relative to `root`, sorted, for exact disk-vs-Library parity checks. */
export function walkFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (current: string) => {
    for (const entry of readdirSync(current)) {
      if (entry.startsWith(".")) continue;
      const full = join(current, entry);
      if (statSync(full).isDirectory()) visit(full);
      else out.push(relative(root, full).replaceAll("\\", "/"));
    }
  };
  visit(root);
  return out.sort();
}
