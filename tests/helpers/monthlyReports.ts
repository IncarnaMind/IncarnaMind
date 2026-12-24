/**
 * What an office keeps of its monthly report: each month's workbook, with the same sheets and row
 * names, and the report written from it, in English and Chinese. Invented data.
 */
import { xlsxOf } from "./office";
import { paragraph, table, wordFile } from "./word";

export type MonthlyLanguage = "en" | "zh-CN";

type Row = readonly [name: string, ...figures: number[]];
export interface MonthlyFigures {
  regions: readonly Row[];
  products: readonly Row[];
  costs: readonly Row[];
  service: readonly Row[];
}

const NAMES = {
  en: {
    regions: ["North", "South", "East", "West", "Online"],
    products: ["Tents", "Boots", "Backpacks", "Lamps"],
    costs: ["Freight", "Rent", "Wages", "Marketing"],
    service: ["Calls answered", "Complaints", "Returns"],
  },
  "zh-CN": {
    regions: ["华北", "华南", "华东", "华西", "线上"],
    products: ["帐篷", "登山靴", "背包", "头灯"],
    costs: ["运费", "房租", "工资", "市场推广"],
    service: ["接听电话", "投诉", "退货"],
  },
} as const;

const HEADS = {
  en: {
    regions: ["Region", "Revenue (EUR)", "Orders"],
    products: ["Product", "Units sold", "Revenue (EUR)"],
    costs: ["Cost", "Amount (EUR)"],
    service: ["Service", "Count"],
  },
  "zh-CN": {
    regions: ["区域", "收入（元）", "订单数"],
    products: ["产品", "销量", "收入（元）"],
    costs: ["费用", "金额（元）"],
    service: ["客服", "数量"],
  },
} as const;

const SHEETS = {
  en: { regions: "Regions", products: "Products", costs: "Costs", service: "Service" },
  "zh-CN": { regions: "区域", products: "产品", costs: "费用", service: "客服" },
} as const;

const KINDS = ["regions", "products", "costs", "service"] as const;

/** A month's figures, none near another month's or another row's. */
export function figuresOf(language: MonthlyLanguage, month: number): MonthlyFigures {
  const names = NAMES[language];
  const at = (kind: number, row: number, column: number, base: number, spread: number) => {
    const seed = month * 7919 + row * 4201 + column * 2377 + kind * 6101;
    const mixed = Math.imul(Math.imul(seed, 2654435761) ^ (seed << 7), 1597334677);
    return base + Math.floor(((mixed >>> 0) / 2 ** 32) * spread);
  };
  return {
    regions: names.regions.map((name, row) => [
      name,
      at(0, row, 0, 310_000, 160_000),
      at(0, row, 1, 2_100, 1_700),
    ]),
    products: names.products.map((name, row) => [
      name,
      at(1, row, 0, 1_400, 1_100),
      at(1, row, 1, 126_000, 90_000),
    ]),
    costs: names.costs.map((name, row) => [name, at(2, row, 0, 41_000, 38_000)]),
    service: names.service.map((name, row) => [name, at(3, row, 0, 210, 640)]),
  };
}

/** A month's workbook. Nothing in it says the month: only its name and its Folder do. */
export const monthlyWorkbook = (language: MonthlyLanguage, month: number, title?: string) => {
  const figures = figuresOf(language, month);
  return xlsxOf(
    KINDS.map((kind) => ({
      name: SHEETS[language][kind],
      rows: [
        ...(title ? [[title]] : []),
        [...HEADS[language][kind]],
        ...figures[kind].map((row) => [...row]),
      ],
    })),
  );
};

const MONTHS_EN =
  "January February March April May June July August September October November December".split(
    " ",
  );
export const monthName = (language: MonthlyLanguage, month: number) =>
  language === "en" ? (MONTHS_EN[(month + 11) % 12] ?? "") : `${((month + 11) % 12) + 1}月`;

const grouped = (value: number | undefined) => (value ?? 0).toLocaleString("en-US");

export interface MonthlyReport {
  title: string;
  /** Under each heading its lines, and the rows of its table. */
  sections: { heading: string; lines: string[]; rows: string[][] }[];
}

const figureAt = (rows: readonly Row[], row: number, column = 1) =>
  grouped(rows[row]?.[column] as number);

/** The report of a month, each figure its own month's. */
export function monthlyReport(language: MonthlyLanguage, month: number): MonthlyReport {
  const now = figuresOf(language, month);
  const before = figuresOf(language, month - 1);
  const names = NAMES[language];
  const [here, last] = [monthName(language, month), monthName(language, month - 1)];
  const rowsOf = (kind: (typeof KINDS)[number]) => [
    [...HEADS[language][kind]],
    ...now[kind].map(([name, ...figures]) => [name, ...figures.map(grouped)]),
  ];
  const moved = (kind: (typeof KINDS)[number], row: number, column = 1) =>
    Number(now[kind][row]?.[column]) > Number(before[kind][row]?.[column]);
  if (language === "en") {
    const trend = (up: boolean) => `${up ? "up" : "down"} on ${last}`;
    return {
      title: `Monthly sales report, ${here} 2026`,
      sections: [
        {
          heading: "Sales by region",
          lines: [
            `Revenue in the North was ${figureAt(now.regions, 0)} euros.`,
            `The South took ${figureAt(now.regions, 1, 2)} orders.`,
            `Online revenue was ${figureAt(now.regions, 4)} euros in ${here}.`,
            `Revenue in the West was ${trend(moved("regions", 3))}.`,
          ],
          rows: rowsOf("regions"),
        },
        {
          heading: "Products",
          lines: [
            `We sold ${figureAt(now.products, 1)} pairs of boots.`,
            `Tents brought in ${figureAt(now.products, 0, 2)} euros.`,
            `Sales of lamps were ${trend(moved("products", 3))}.`,
          ],
          rows: rowsOf("products"),
        },
        {
          heading: "Costs",
          lines: [
            `Freight cost ${figureAt(now.costs, 0)} euros.`,
            `Marketing cost ${figureAt(now.costs, 3)} euros, ${trend(moved("costs", 3))}.`,
          ],
          rows: rowsOf("costs"),
        },
        {
          heading: "Customer service",
          lines: [
            `The team answered ${figureAt(now.service, 0)} calls.`,
            `There were ${figureAt(now.service, 1)} complaints in ${here}.`,
          ],
          rows: rowsOf("service"),
        },
      ],
    };
  }
  const trend = (up: boolean) => `比${last}${up ? "上升" : "下降"}`;
  return {
    title: `2026年${here}销售月报`,
    sections: [
      {
        heading: "各区域销售",
        lines: [
          `${names.regions[0]}区收入为${figureAt(now.regions, 0)}元。`,
          `${names.regions[1]}区订单数为${figureAt(now.regions, 1, 2)}单。`,
          `${here}线上收入为${figureAt(now.regions, 4)}元。`,
          `华西区收入${trend(moved("regions", 3))}。`,
        ],
        rows: rowsOf("regions"),
      },
      {
        heading: "产品",
        lines: [
          `登山靴售出${figureAt(now.products, 1)}双。`,
          `帐篷收入为${figureAt(now.products, 0, 2)}元。`,
          `头灯销量${trend(moved("products", 3))}。`,
        ],
        rows: rowsOf("products"),
      },
      {
        heading: "费用",
        lines: [
          `运费为${figureAt(now.costs, 0)}元。`,
          `市场推广费为${figureAt(now.costs, 3)}元，${trend(moved("costs", 3))}。`,
        ],
        rows: rowsOf("costs"),
      },
      {
        heading: "客户服务",
        lines: [
          `客服共接听电话${figureAt(now.service, 0)}个。`,
          `${here}共收到投诉${figureAt(now.service, 1)}件。`,
        ],
        rows: rowsOf("service"),
      },
    ],
  };
}

/** Words that stay from month to month, as the pages of such a report mostly are. */
const STANDING = {
  en: [
    "This report goes to the management team in the first week of each month.",
    "The stores send their lists on the first working day, and finance closes the books two days later.",
    "Figures are rounded to the nearest euro and leave out sales tax.",
    "Please send questions to the finance team before the meeting.",
    "Store managers add their own remarks at the meeting.",
    "The next steps are agreed at the meeting and sent round the day after.",
  ],
  "zh-CN": [
    "本报告在每月第一周发送给管理层。",
    "各门店在每月第一个工作日上报数据，财务部两天后结账。",
    "数字四舍五入到元，不含税。",
    "如有疑问，请在会议前联系财务部。",
    "各店长在会上补充自己的说明。",
    "后续安排在会上确定，次日发出。",
  ],
} as const;

/** The report as Word saves it, with `changed` lines and cells in place of its own. */
export function monthlyWord(
  language: MonthlyLanguage,
  report: MonthlyReport,
  changed: Readonly<Record<string, string>> = {},
): Buffer {
  const shown = (text: string) => changed[text] ?? text;
  return wordFile({
    body: [
      paragraph(shown(report.title), { style: "Title" }),
      ...STANDING[language].slice(0, 3).map((line) => paragraph(line)),
      ...report.sections.flatMap(({ heading, lines, rows }) => [
        paragraph(heading, { style: "Heading1" }),
        ...lines.map((line) => paragraph(shown(line))),
        table(rows.map((row) => row.map(shown))),
      ]),
      ...STANDING[language].slice(3).map((line) => paragraph(line)),
    ].join(""),
  });
}
