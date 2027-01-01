/** The words of the files made for the walks: every sentence holds a figure no other has. */
import type { random } from "./random";

export type Random = ReturnType<typeof random>;
export type SentLanguage = "en" | "zh-CN";

const WORDS = {
  en: {
    people: ["Dana Kim", "Luis Ortega"],
    subjects: ["The north quay", "Freight income", "The winter fund", "Harbour staff costs"],
    verbs: ["came to", "rose to", "was agreed at", "was paid down to"],
    ends: ["in March.", "after the audit.", "for the second year.", "under clause four."],
    headings: ["Income", "Costs and staff", "Outlook", "Terms of payment"],
    total: "Total",
    see: "See section ",
    comments: ["Please confirm this with finance.", "Is this the final number?"],
  },
  "zh-CN": {
    people: ["王丽", "陈伟"],
    subjects: ["北码头收入", "货运收入", "冬季基金", "港口人工成本"],
    verbs: ["达到", "增至", "核定为", "降至"],
    ends: ["万元。", "万元，已经审计。", "万元（第二年）。", "万元，按第四条执行。"],
    headings: ["收入", "成本与人员", "展望", "付款条款"],
    total: "合计",
    see: "见第",
    comments: ["请与财务确认。", "这是最终数字吗？"],
  },
} as const;

/** How a table writes its figures: "12,345", "12,345 元", "12,345万" or, as in Germany, "12.345,00". */
export const MANNERS = ["#", "#", "# 元", "#万", "#,00"] as const;
export const inManner = (manner: string, figure: string): string =>
  manner.replace("#", manner === "#,00" ? figure.replace(",", ".") : figure);
export const mannerOf = (text: string): string =>
  text.replace(/\d[\d.,]*\d/, (digits) => (/\.\d{3},00$/.test(digits) ? "#,00" : "#"));
export const amountOf = (text: string): number =>
  Number(
    mannerOf(text) === "#,00"
      ? text.slice(0, -3).replaceAll(".", "")
      : text.replace(/[^\d.]/g, "") || Number.NaN,
  );

export const FIGURE = /\d{2},\d{3}/g;
export const figuresIn = (text: string): string[] => text.match(FIGURE) ?? [];

/** The words of one file, in English or Chinese. */
export function sentWords({ next, pick }: Random) {
  const language: SentLanguage = next() < 0.5 ? "en" : "zh-CN";
  const words = WORDS[language];
  const used = new Set<string>();
  const figure = () => {
    for (;;) {
      const value = (10_000 + Math.floor(next() * 89_999)).toLocaleString("en-US");
      if (!used.has(value)) {
        used.add(value);
        return value;
      }
    }
  };
  const sentence = () => {
    const parts = [pick(words.subjects), pick(words.verbs), figure(), pick(words.ends)];
    return parts.join(language === "en" ? " " : "");
  };
  return { language, words, figure, sentence };
}
