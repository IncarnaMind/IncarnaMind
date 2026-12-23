/**
 * A long file as people send one: a report of about 80 pages on fifteen waterworks, with 12 tables
 * and 60 footnotes, its sources, and the same words as a PDF, a workbook of 15 sheets and a Note.
 * Forty of its statements need a look: figures copied wrong, one wrong total in five places, more
 * said than the source says, and statements no source holds. Invented data, in both languages.
 */
import { WorkbookBuilder } from "./financeWorkbooks";
import { buildPdf, type PdfPage, widthOf } from "./pdf";
import { note, noteMark, paragraph, run, table, wordFile } from "./word";

export type LongLanguage = "en" | "zh-CN";
export type LongVerdict = "supported" | "contradicted" | "partly supported" | "not found";

export interface LongStatement {
  /** Its words in the report. */
  text: string;
  /** The line its source holds, for all but those not found. */
  source: string | null;
  verdict: LongVerdict;
  change?: { replace: string; with: string };
}

interface Chapter {
  title: string;
  statements: LongStatement[];
  rows: { name: string; figure: string; source: string }[];
}

const WORKS = {
  en: [
    "Harrowgate",
    "Fenby",
    "Millcross",
    "Kettleby",
    "Northmoor",
    "Ashdale",
    "Brookend",
    "Carrow",
    "Dunmere",
    "Eastry",
    "Foxholt",
    "Greyford",
    "Hallow",
    "Inverley",
    "Jarrowby",
  ],
  "zh-CN": [
    "青浦",
    "松林",
    "白石",
    "河东",
    "云台",
    "金沙",
    "南桥",
    "长汀",
    "双塔",
    "柳溪",
    "临江",
    "凤鸣",
    "石门",
    "永安",
    "西山",
  ],
} as const;

const MEASURES = {
  en: [
    "treated water",
    "raw water drawn from the river",
    "electricity bought from the grid",
    "sludge taken to the farm sites",
    "chlorine used in the contact tank",
    "water lost before the first meter",
    "hours the main pump ran",
    "samples sent to the laboratory",
    "households on the supply",
    "metres of main renewed",
    "leaks repaired in the street",
    "calls answered by the control room",
    "tonnes of sand replaced",
    "visits by school groups",
    "hours of staff training",
    "tanker deliveries to farms",
    "valves tested on site",
    "trees planted on the bank",
    "kilometres driven by the vans",
    "meters read by hand",
    "parts held in the store",
    "litres of diesel burned",
    "letters sent to customers",
    "square metres of roof repaired",
    "alarms raised at night",
    "bags of carbon loaded",
    "pipes inspected by camera",
    "permits issued to builders",
  ],
  "zh-CN": [
    "出厂水量",
    "取自江中的原水量",
    "外购电量",
    "运往农场的污泥量",
    "接触池的用氯量",
    "首级水表前的漏损量",
    "主泵运行小时数",
    "送检水样数",
    "供水户数",
    "更换管道米数",
    "修复漏点数",
    "调度室接听电话数",
    "更换滤砂吨数",
    "学生参观人次",
    "员工培训小时数",
    "农用送水车次",
    "现场检测阀门数",
    "护岸植树棵数",
    "车辆行驶公里数",
    "人工抄表数",
    "库存备件数",
    "柴油消耗升数",
    "寄出信函数",
    "屋面维修平方米数",
    "夜间报警次数",
    "装填活性炭袋数",
    "管道内窥检查段数",
    "施工许可发放数",
  ],
} as const;

const TAILS = {
  en: [
    "which the shift leads put down to the new timetable and to the steady weather that most of the region had while the work went on",
    "a level that the team expects to hold while the older plant beside the river stays in use and the new building waits for its roof",
    "and the site manager described the result as one the crew had planned for since the pumps were first moved to the lower hall",
    "after a long spell in which the site ran with one line closed so that the crew could reach the pipes under the main floor",
    "though the crew still sees room to do better once the control room has moved and the last of the old panels has been taken down",
  ],
  "zh-CN": [
    "值班负责人认为这与新的排班办法以及施工期间全区平稳的天气有关，下一阶段仍会按同样的办法安排",
    "在江边老厂房继续使用、新厂房屋面尚未完工之前，班组预计这一水平还会保持下去，不需要另行调配人手",
    "厂长表示，自从水泵移到下层大厅以来，班组就是按这个结果来安排的，各工段的配合也比以往更顺畅",
    "此前很长一段时间里，厂里关停了一条生产线，好让班组能够检修主楼地面下的管道和阀门",
    "不过班组认为，等调度室搬迁完毕、最后一批旧面板拆除之后，还有进一步改进的余地",
  ],
} as const;

const grouped = (value: number) => value.toLocaleString("en-US");
/** Unlike every other: 7,919 has no factor in common with the count of figures. */
const figureOf = (work: number, measure: number) =>
  11_000 + (((work * 28 + measure) * 7_919) % 86_000);
const digitsSwapped = (value: number) => {
  const digits = [...String(value)];
  const at = digits.findIndex((digit, index) => index > 0 && digit !== digits[index + 1]);
  const [first = "", second = ""] = [digits[at], digits[at + 1]];
  digits.splice(at, 2, second, first);
  return Number(digits.join(""));
};

const line = (language: LongLanguage, work: number, measure: number, figure: string) => {
  const [place, what] = [WORKS[language][work], MEASURES[language][measure]];
  return language === "en"
    ? `At ${place} the figure for ${what} was ${figure} in 2025`
    : `2025年${place}水厂的${what}为${figure}`;
};

const TOTAL = {
  en: {
    source: "The programme cost 46.8 million euros in all.",
    change: { replace: "48.6 million", with: "46.8 million" },
    places: [
      "The programme cost 48.6 million euros in all, which the board approved in the spring.",
      "Of all the works this one used the most of the programme's 48.6 million euros.",
      "Set against the 48.6 million euros the programme cost, the works here were small.",
      "The crew here had the smallest share of the 48.6 million euros spent on the programme.",
      "In the end the programme cost 48.6 million euros, and every work was finished.",
    ],
  },
  "zh-CN": {
    source: "整个项目共花费4680万欧元。",
    change: { replace: "4860万", with: "4680万" },
    places: [
      "整个项目共花费4860万欧元，春季由董事会批准。",
      "在项目的4860万欧元花费中，本厂用得最多。",
      "与项目4860万欧元的总花费相比，本厂的工程不大。",
      "项目共花费4860万欧元，本厂所占份额最小。",
      "最终整个项目花费4860万欧元，各厂工程均已完工。",
    ],
  },
} as const;
/** The chapters the total comes back in, between the summary and the conclusions. */
const TOTAL_CHAPTERS = [2, 7, 11];

const PER_CHAPTER = 28;
export const longReport = (language: LongLanguage) => {
  const zh = language === "zh-CN";
  const total = (place: number): LongStatement => ({
    text: TOTAL[language].places[place] ?? "",
    source: TOTAL[language].source,
    verdict: "contradicted",
    change: TOTAL[language].change,
  });
  const chapters: Chapter[] = WORKS[language].map((work, at) => {
    const statements = MEASURES[language].map((_, measure): LongStatement => {
      const nth = at * PER_CHAPTER + measure;
      const figure = figureOf(at, measure);
      const right = line(language, at, measure, grouped(figure));
      const tail = TAILS[language][nth % TAILS[language].length];
      const say = (words: string) => (zh ? `${words}，${tail}。` : `${words}, ${tail}.`);
      const source = zh ? `${right}。` : `${right}.`;
      // Every twelfth needs a look, in turn: a wrong figure, too much said, or no source.
      const kind = nth % 12 === 7 ? Math.floor(nth / 12) % 3 : -1;
      if (kind === 0) {
        const wrong = grouped(digitsSwapped(figure));
        return {
          text: say(line(language, at, measure, wrong)),
          source,
          verdict: "contradicted",
          change: { replace: wrong, with: grouped(figure) },
        };
      }
      if (kind === 1) return { text: say(right), source, verdict: "partly supported" };
      if (kind === 2) return { text: say(right), source: null, verdict: "not found" };
      return { text: say(right), source, verdict: "supported" };
    });
    const sure = statements.flatMap(({ verdict }, measure) =>
      verdict === "supported" ? [measure] : [],
    );
    const place = TOTAL_CHAPTERS.indexOf(at);
    if (place >= 0) statements.splice(3, 0, total(place + 1));
    return {
      title: zh ? `${at + 1}. ${work}水厂` : `${at + 1}. ${work} works`,
      statements,
      rows: (at < 12 ? sure.slice(0, 7) : []).map((measure) => ({
        name: MEASURES[language][measure] ?? "",
        figure: grouped(figureOf(at, measure)),
        source: `${line(language, at, measure, grouped(figureOf(at, measure)))}${zh ? "。" : "."}`,
      })),
    };
  });
  return {
    title: zh ? "十五座水厂年度评估报告" : "Review of fifteen waterworks",
    summary: { title: zh ? "摘要" : "Summary", statements: [total(0)], rows: [] },
    chapters,
    conclusions: { title: zh ? "结论" : "Conclusions", statements: [total(4)], rows: [] },
  };
};

type LongReport = ReturnType<typeof longReport>;
const partsOf = (report: LongReport): Chapter[] => [
  report.summary,
  ...report.chapters,
  report.conclusions,
];
export const statementsOf = (report: LongReport): LongStatement[] =>
  partsOf(report).flatMap(({ statements }) => statements);

/** The fifteen sources, each a Markdown file of one work's lines. */
export function longSources(language: LongLanguage): { name: string; text: string }[] {
  const report = longReport(language);
  return report.chapters.map((chapter, at) => {
    const name = WORKS[language][at] ?? "";
    const lines = chapter.statements.flatMap(({ source }) =>
      source && source !== TOTAL[language].source ? [source] : [],
    );
    return {
      name: language === "en" ? `${name} annual return.md` : `${name}水厂年报.md`,
      text: [`# ${name}`, ...(at === 0 ? [TOTAL[language].source] : []), ...lines].join("\n\n"),
    };
  });
}

const footnoteOf = (language: LongLanguage, work: string) =>
  language === "zh-CN" ? `见${work}水厂年报。` : `See the ${work} annual return.`;
const heads = (language: LongLanguage) =>
  language === "zh-CN" ? ["指标", "数量", "说明"] : ["Measure", "Figure", "Remark"];

/** What the scripted check answers (`writeOwnAiCheckConfig`); a table's row is found by its figure. */
export function longTruth(language: LongLanguage, report = longReport(language)) {
  const zh = language === "zh-CN";
  const explanation = {
    contradicted: zh ? "来源中的数字不同。" : "The source gives another figure.",
    "partly supported": zh
      ? "来源给出了这个数字，但没有说明原因。"
      : "The source gives the figure, not the reason.",
    "not found": zh ? "没有文档提到这一点。" : "No Document says so.",
  } as const;
  const said = statementsOf(report).map(({ text, source, verdict, change }) => ({
    match: text,
    verdict,
    ...(source && { sourceQuote: source }),
    ...(verdict !== "supported" && { explanation: explanation[verdict] }),
    ...(change && { change }),
  }));
  const rows = report.chapters.flatMap(({ rows }) =>
    rows.map(({ figure, source }) => ({
      match: figure,
      verdict: "supported",
      sourceQuote: source,
    })),
  );
  const nothing = [
    report.title,
    ...heads(language),
    heads(language).slice(0, 2).join(" · "),
    ...MEASURES[language],
    ...MEASURES[language].map((name) => `${name} · ${heads(language)[2]}`),
    ...partsOf(report).map(({ title }) => title),
    ...WORKS[language].flatMap((work) => [work, `${work}水厂`]),
    ...WORKS[language].map((work) => footnoteOf(language, work)),
  ].map((match) => ({ match, verdict: "nothing to check" }));
  // The same figures alone in a workbook's cells; a source holds all but those not found.
  const sources = new Set(statementsOf(report).map(({ source }) => source));
  const cells = WORKS[language].flatMap((_, at) =>
    MEASURES[language].map((_, measure) => {
      const figure = figureOf(at, measure);
      const source = `${line(language, at, measure, grouped(figure))}${zh ? "。" : "."}`;
      const match = String(figure);
      return sources.has(source)
        ? { match, verdict: "supported", sourceQuote: source }
        : { match, verdict: "nothing to check" };
    }),
  );
  return [...said, ...rows, ...cells, ...nothing];
}

/** A paragraph holds four statements. */
const paragraphsOf = (statements: readonly LongStatement[]): LongStatement[][] =>
  Array.from({ length: Math.ceil(statements.length / 4) }, (_, at) =>
    statements.slice(at * 4, at * 4 + 4),
  );

export function longWord(language: LongLanguage, report = longReport(language)): Buffer {
  const zh = language === "zh-CN";
  const footnotes: string[] = [];
  const body = [paragraph(report.title, { style: "Title" })];
  for (const [at, part] of partsOf(report).entries()) {
    body.push(
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:pageBreakBefore/></w:pPr>${run(part.title)}</w:p>`,
    );
    for (const [nth, statements] of paragraphsOf(part.statements).entries()) {
      const words = run(statements.map(({ text }) => text).join(zh ? "" : " "));
      if (nth >= 4 || part.statements.length < 4) {
        body.push(paragraph(words));
        continue;
      }
      const id = footnotes.length + 1;
      const work = WORKS[language][at - 1];
      footnotes.push(note("footnote", id, [footnoteOf(language, work ?? "")]));
      body.push(paragraph(words + noteMark("footnote", id)));
    }
    if (part.rows.length > 0) {
      const rows = part.rows.map(({ name, figure }) => [name, figure]);
      body.push(table([heads(language).slice(0, 2), ...rows]), paragraph(""));
    }
  }
  const font = zh ? '<w:rFonts w:eastAsia="SimSun"/>' : "";
  return wordFile({
    body: body.join(""),
    footnotes: footnotes.join(""),
    styles: `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="240" w:line="480" w:lineRule="auto"/></w:pPr><w:rPr>${font}<w:sz w:val="24"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="48"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>`,
    sectPr:
      '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>',
  });
}

const PDF_WIDTH = 450;
function wrapped(words: string, zh: boolean): string[] {
  const lines: string[] = [];
  if (zh) {
    // A line never ends inside a figure, nor begins with a comma or a full stop.
    for (const part of words.match(/\d[\d,]*[，。]?|.[，。]?/gu) ?? []) {
      const last = lines.at(-1);
      if (last !== undefined && last.length + part.length <= 41)
        lines[lines.length - 1] = last + part;
      else lines.push(part);
    }
    return lines;
  }
  let held = "";
  for (const word of words.split(" ")) {
    const next = held ? `${held} ${word}` : word;
    if (held && widthOf(next, 11) > PDF_WIDTH) {
      lines.push(held);
      held = word;
    } else held = next;
  }
  return held ? [...lines, held] : lines;
}

/** The report as a PDF, two paragraphs to a page, double-spaced, each table on a page of its own. */
export function longPdf(language: LongLanguage, report = longReport(language)): Uint8Array {
  const zh = language === "zh-CN";
  const pages: PdfPage[] = [];
  const page = (heading: string | null, lines: readonly string[]) => {
    let y = 750;
    const placed = heading ? [{ text: heading, x: 72, y, size: 16 }] : [];
    if (heading) y -= 40;
    for (const text of lines) {
      if (text) placed.push({ text, x: 72, y, size: 11 });
      y -= text ? 24 : 12;
    }
    pages.push({ placed });
  };
  for (const part of partsOf(report)) {
    const blocks = paragraphsOf(part.statements).map((statements) =>
      wrapped(statements.map(({ text }) => text).join(zh ? "" : " "), zh),
    );
    for (let at = 0; at < blocks.length; at += 2) {
      page(at === 0 ? part.title : null, [...(blocks[at] ?? []), "", ...(blocks[at + 1] ?? [])]);
    }
    if (part.rows.length === 0) continue;
    const rows = [
      heads(language).slice(0, 2),
      ...part.rows.map(({ name, figure }) => [name, figure]),
    ];
    pages.push({
      placed: rows.flatMap(([name = "", figure = ""], at) => [
        { text: name, x: 72, y: 740 - at * 24 },
        { text: figure, x: 380, y: 740 - at * 24 },
      ]),
      drawn: [
        ...Array.from({ length: rows.length + 1 }, (_, at) => ({
          rule: [66, 755 - at * 24, 480, 755 - at * 24] as const,
        })),
        ...[66, 370, 480].map((x) => ({ rule: [x, 755, x, 755 - rows.length * 24] as const })),
      ],
    });
  }
  return buildPdf(pages);
}

/** A sheet a work, each row a measure, its 2025 figure and the report's sentence on it. */
export function longWorkbook(language: LongLanguage, report = longReport(language)): Buffer {
  const zh = language === "zh-CN";
  const book = new WorkbookBuilder();
  for (const [at, chapter] of report.chapters.entries()) {
    const sheet = book.sheet(zh ? `${WORKS[language][at]}水厂` : `${WORKS[language][at]}`);
    sheet.text("A1", heads(language)[0] ?? "");
    sheet.text("B1", heads(language)[1] ?? "");
    sheet.text("C1", heads(language)[2] ?? "");
    const own = chapter.statements.filter(({ source }) => source !== TOTAL[language].source);
    const total = chapter.statements.filter((each) => !own.includes(each));
    for (const [nth, statement] of [...own, ...total].entries()) {
      const row = nth + 2;
      sheet.text(`A${row}`, MEASURES[language][nth % PER_CHAPTER] ?? "");
      sheet.number(`B${row}`, figureOf(at, nth % PER_CHAPTER));
      sheet.text(`C${row}`, statement.text);
    }
  }
  return book.xlsx();
}

/** The first `count` statements, as the Markdown of a Note under its chapters' headings. */
export function longNote(language: LongLanguage, count: number, report = longReport(language)) {
  const out = [`# ${report.title}`];
  let left = count;
  for (const part of partsOf(report)) {
    if (left <= 0) break;
    const statements = part.statements.slice(0, left);
    left -= statements.length;
    out.push(`## ${part.title}`);
    for (const some of paragraphsOf(statements))
      out.push(some.map(({ text }) => text).join(language === "zh-CN" ? "" : " "));
  }
  return out.join("\n\n");
}
