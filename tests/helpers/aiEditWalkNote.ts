import type { JSONContent } from "@tiptap/core";
import {
  CITATION_NODE,
  COMMENT_MARK,
  FOOTNOTE_NODE,
  GENERATED_MARK,
  IMAGE_NODE,
  type MindComment,
  PAGE_BREAK_NODE,
  PICTURE_NODE,
  TEXT_COLOR_MARK,
} from "../../src/core/api";
import { random } from "./random";

export type WalkLang = "en" | "zh" | "mixed";

export const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

export const EN_NAMES = ["Dana Lin", "Marcus Chen", "Elena Park", "Owen Patel", "Nora Grant"];
export const ZH_NAMES = ["林明", "陈雪", "周远", "沈安", "许宁"];

const EN_AMOUNTS = ["$48.2", "$1,250.50", "11.5%", "$9.4 million", "$320"];
const ZH_AMOUNTS = ["4,820 万元", "11.5%", "$48.2", "¥3,600", "2.6 亿元"];
const EN_DATES = ["2026-03-14", "March 14, 2026", "October 2025", "April 2, 2026"];
const ZH_DATES = ["2026年3月14日", "2026-03-14", "2025年10月", "2026年4月2日"];
const EN_QUOTES = ['"early delivery"', "'net thirty'", '"phase two"'];
const ZH_QUOTES = ["“优先交付”", "“净三十天”", "“二期方案”"];
const COLORS = ["#b84a39", "#1f5c8b", "#2d6a4f"];
const LINKS = [
  "https://example.org/budget",
  "https://example.org/memo",
  "https://example.org/terms",
];
const CODE_TOKENS = ["calc_rate()", "sync_v2", "row_cap", "margin_pct"];
const FORMULAS = ["E = mc^2", "\\frac{a}{b}", "r = 0.115", "\\sum_{i=1}^{n} x_i"];

type Mark = { type: string; attrs?: Record<string, unknown> };

export interface GeneratedNote {
  readonly seed: number;
  readonly lang: WalkLang;
  readonly title: string;
  readonly blocks: JSONContent[];
  readonly comments: MindComment[];
  readonly preExistingWaiting: boolean;
  readonly namesUsed: readonly string[];
}

function makeText(text: string, marks: Mark[] = []): JSONContent {
  return marks.length > 0 ? { type: "text", text, marks } : { type: "text", text };
}

export function buildSeedNote(seed: number): GeneratedNote {
  const rng = random(seed * 7919 + 17);
  const lang: WalkLang = rng.pick(["en", "zh", "mixed"]);
  const sizeRoll = rng.next();
  const shortWaiting = sizeRoll < 0.22;
  const compact = !shortWaiting && sizeRoll < 0.42;
  let idSeq = 0;
  const nextId = (prefix: string) => `s${seed}-${prefix}${++idSeq}`;
  const comments: MindComment[] = [];
  const namesUsed = new Set<string>();

  const makeComment = (noteText: string): Mark => {
    const id = nextId("cm");
    comments.push({
      id,
      author: null,
      createdAt: `2026-03-${String(10 + (comments.length % 18)).padStart(2, "0")}T09:00:00.000Z`,
      text: noteText,
      resolvedAt: null,
      replies: [],
    });
    return { type: COMMENT_MARK, attrs: { id } };
  };

  const pickLang = (): "en" | "zh" => (lang === "mixed" ? (rng.next() < 0.5 ? "en" : "zh") : lang);

  const pickName = (l: "en" | "zh") => {
    const name = l === "en" ? rng.pick(EN_NAMES) : rng.pick(ZH_NAMES);
    namesUsed.add(name);
    return name;
  };

  const maybeStyleMark = (allowComment: boolean): Mark[] => {
    const r = rng.next();
    if (r < 0.18) return [{ type: "link", attrs: { href: rng.pick(LINKS) } }];
    if (r < 0.34) return [{ type: "highlight" }];
    if (r < 0.48) return [{ type: "underline" }];
    if (r < 0.62) return [{ type: TEXT_COLOR_MARK, attrs: { color: rng.pick(COLORS) } }];
    if (r < 0.76) return [{ type: "bold" }];
    if (allowComment && r < 0.9) {
      return [makeComment(lang === "zh" ? "核对这个数字" : "Verify this detail")];
    }
    return [];
  };

  const buildSentence = (
    l: "en" | "zh",
    opts: { ai?: boolean; allowSpecial?: boolean; index: number },
  ): JSONContent[] => {
    const out: JSONContent[] = [];
    const baseMarks: Mark[] = opts.ai ? [{ type: GENERATED_MARK }] : [];
    const name = pickName(l);
    const amount = l === "en" ? rng.pick(EN_AMOUNTS) : rng.pick(ZH_AMOUNTS);
    const date = l === "en" ? rng.pick(EN_DATES) : rng.pick(ZH_DATES);
    const quote = l === "en" ? rng.pick(EN_QUOTES) : rng.pick(ZH_QUOTES);
    const bracket = `[${1 + (Math.floor(rng.next() * 14) % 14)}]`;
    const styleA = opts.ai ? [] : maybeStyleMark(true);
    const styleB = opts.ai ? [] : maybeStyleMark(false);

    const variant = Math.floor(rng.next() * 6);
    if (l === "en") {
      if (variant === 0) {
        out.push(makeText(`${name} confirmed `, baseMarks));
        out.push(makeText(amount, [...baseMarks, ...styleA]));
        out.push(makeText(` on ${date} under ${quote} ${bracket}.`, baseMarks));
      } else if (variant === 1) {
        out.push(makeText("The ", baseMarks));
        // Half-word bold: re**view**
        out.push(makeText("re", baseMarks));
        out.push(makeText("view", [...baseMarks, { type: "bold" }]));
        out.push(makeText(` by ${name} keeps `, baseMarks));
        out.push(makeText("baseline", [...baseMarks, ...styleA]));
        out.push(makeText(` targets at ${amount} for `, baseMarks));
        out.push(makeText(rng.pick(CODE_TOKENS), [...baseMarks, { type: "code" }]));
        out.push(makeText(".", baseMarks));
      } else if (variant === 2) {
        out.push(makeText(`Schedule ${date} with `, baseMarks));
        out.push(makeText(name, [...baseMarks, ...styleA]));
        out.push(makeText(` and log `, baseMarks));
        out.push(makeText("reserve", [...baseMarks, ...styleB]));
        out.push(makeText(` near ${amount} ${bracket}.`, baseMarks));
      } else if (variant === 3) {
        out.push(makeText(`${name} flagged ${quote} before `, baseMarks));
        out.push(makeText("closing", [...baseMarks, ...styleA]));
        out.push(makeText(` the quarter at `, baseMarks));
        out.push(makeText(amount, baseMarks));
        out.push(makeText(".", baseMarks));
      } else if (variant === 4) {
        out.push(makeText("Keep ", baseMarks));
        // Mid-word non-bold formatting run boundary (e.g. underlined "ven" + plain "dor")
        out.push(makeText("ven", [...baseMarks, ...styleA]));
        out.push(makeText(`dor notes with ${name} for `, baseMarks));
        out.push(makeText("audit", [...baseMarks, { type: "bold" }]));
        out.push(makeText(` check on ${date}.`, baseMarks));
      } else {
        out.push(makeText("Draft ", baseMarks));
        out.push(makeText("summary", [...baseMarks, ...styleA]));
        out.push(makeText(` shows ${amount} growth and cites ${quote} by ${name}.`, baseMarks));
      }
    } else {
      if (variant === 0) {
        out.push(makeText(`${name}在${date}确认了`, baseMarks));
        out.push(makeText(amount, [...baseMarks, ...styleA]));
        out.push(makeText(`并注明${quote}${bracket}。`, baseMarks));
      } else if (variant === 1) {
        out.push(makeText(`${name}核对`, baseMarks));
        // Half-word bold in Chinese
        out.push(makeText("预", [...baseMarks, { type: "bold" }]));
        out.push(makeText("算方案后维持", baseMarks));
        out.push(makeText("基准", [...baseMarks, ...styleA]));
        out.push(makeText(`指标${amount}及`, baseMarks));
        out.push(makeText(rng.pick(CODE_TOKENS), [...baseMarks, { type: "code" }]));
        out.push(makeText("。", baseMarks));
      } else if (variant === 2) {
        out.push(makeText(`请在${date}前联系`, baseMarks));
        out.push(makeText(name, [...baseMarks, ...styleA]));
        out.push(makeText("并保留", baseMarks));
        out.push(makeText("关键", [...baseMarks, ...styleB]));
        out.push(makeText(`条款${amount}${bracket}。`, baseMarks));
      } else if (variant === 3) {
        out.push(makeText(`${name}提出${quote}以控制`, baseMarks));
        out.push(makeText("成本", [...baseMarks, ...styleA]));
        out.push(makeText(`在${amount}以内。`, baseMarks));
      } else if (variant === 4) {
        out.push(makeText("保留", baseMarks));
        // Mid-word non-bold formatting run boundary in Chinese
        out.push(makeText("采", [...baseMarks, ...styleA]));
        out.push(makeText(`购记录供${name}在`, baseMarks));
        out.push(makeText("复核", [...baseMarks, { type: "bold" }]));
        out.push(makeText(`时核对${date}数据。`, baseMarks));
      } else {
        out.push(makeText("当前", baseMarks));
        out.push(makeText("进度", [...baseMarks, ...styleA]));
        out.push(makeText(`为${amount}并由${name}跟进${quote}。`, baseMarks));
      }
    }
    return out;
  };

  let citationCount = 0;
  let footnoteCount = 0;
  let inlineMathCount = 0;
  let pageBreakCount = 0;
  let inlineImageCount = 0;

  const makeParagraph = (
    sentenceCount: number,
    extras: {
      citation?: boolean;
      footnote?: boolean;
      inlineMath?: boolean;
      pageBreak?: boolean;
      inlineImage?: boolean;
    } = {},
  ): JSONContent => {
    const content: JSONContent[] = [];
    for (let i = 0; i < sentenceCount; i++) {
      const l = pickLang();
      if (i > 0 && l === "en") content.push(makeText(" "));
      const isAi = i > 0 && rng.next() < 0.22;
      content.push(...buildSentence(l, { ai: isAi, index: i }));
      if (i === 0 && extras.citation) {
        citationCount += 1;
        content.push({
          type: CITATION_NODE,
          attrs: {
            id: nextId("cit"),
            documentId: `doc-${seed}-${citationCount}`,
            documentName: l === "zh" ? "年度报告.pdf" : "AnnualReport.pdf",
            quote: l === "zh" ? "核心预算数据核对无误。" : "Core budget figures verified.",
            check: "supported",
          },
        });
      }
      if (i === 0 && extras.footnote) {
        footnoteCount += 1;
        content.push({
          type: FOOTNOTE_NODE,
          attrs: { id: nextId("fn") },
          content: [
            makeText(
              l === "zh"
                ? `补充说明第${footnoteCount}条`
                : `Supporting note item ${footnoteCount}.`,
            ),
          ],
        });
      }
      if (i === 0 && extras.inlineMath) {
        inlineMathCount += 1;
        content.push(makeText(" "));
        content.push({
          type: "inlineMath",
          attrs: { latex: rng.pick(FORMULAS) },
        });
      }
      if (i === 0 && extras.inlineImage) {
        inlineImageCount += 1;
        content.push(makeText(" "));
        content.push({
          type: IMAGE_NODE,
          attrs: { src: TINY_PNG, alt: `InlineFigure${inlineImageCount}` },
        });
      }
    }
    if (extras.pageBreak) {
      pageBreakCount += 1;
      content.push({ type: PAGE_BREAK_NODE });
    }
    return {
      type: "paragraph",
      attrs: { id: nextId("p") },
      content,
    };
  };

  const titleLang = pickLang();
  const title = titleLang === "zh" ? `季度复盘笔记 ${seed}` : `Quarterly Operations Note ${seed}`;
  const blocks: JSONContent[] = [
    {
      type: "heading",
      attrs: { id: nextId("h"), level: 1 },
      content: [makeText(title)],
    },
  ];

  // Lead paragraph (often 2-5 sentences, rich formatting + optional inline citation/footnote/math)
  const leadCount = shortWaiting
    ? 3 + Math.floor(rng.next() * 3)
    : compact
      ? 1 + Math.floor(rng.next() * 3)
      : 2 + Math.floor(rng.next() * 5);
  blocks.push(
    makeParagraph(leadCount, {
      citation: rng.next() < 0.65,
      footnote: rng.next() < 0.55,
      inlineMath: rng.next() < 0.5,
      inlineImage: rng.next() < 0.35,
    }),
  );

  if (shortWaiting) {
    // Short Note where rewriting ¶1 exceeds 50% of User text and triggers status: "waiting"
    if (rng.next() < 0.5) {
      blocks.push(makeParagraph(1));
    }
    return {
      seed,
      lang,
      title,
      blocks,
      comments,
      preExistingWaiting: rng.next() < 0.2,
      namesUsed: [...namesUsed],
    };
  }

  // Section heading + 1-2 paragraphs
  const sec1Lang = pickLang();
  blocks.push({
    type: "heading",
    attrs: { id: nextId("h"), level: 2 },
    content: [makeText(sec1Lang === "zh" ? "预算与时间线" : "Budget and Timeline")],
  });
  blocks.push(
    makeParagraph(1 + Math.floor(rng.next() * 4), {
      citation: citationCount === 0 && rng.next() < 0.7,
      footnote: footnoteCount === 0 && rng.next() < 0.7,
      inlineMath: inlineMathCount === 0 && rng.next() < 0.6,
    }),
  );
  if (!compact && rng.next() < 0.7) {
    blocks.push(makeParagraph(1 + Math.floor(rng.next() * 3)));
  }

  // Rich structural blocks (ensure broad mix across seeds)
  if (rng.next() < (compact ? 0.45 : 0.75)) {
    const l = pickLang();
    const listType = rng.next() < 0.7 ? "bulletList" : "orderedList";
    const nested: JSONContent = {
      type: listType,
      attrs: { id: nextId("lst") },
      content: [
        {
          type: "listItem",
          content: [
            makeParagraph(1),
            ...(rng.next() < 0.65
              ? [
                  {
                    type: "bulletList",
                    attrs: { id: nextId("nlst") },
                    content: [
                      { type: "listItem", content: [makeParagraph(1)] },
                      {
                        type: "listItem",
                        content: [
                          {
                            type: "paragraph",
                            attrs: { id: nextId("p") },
                            content: [
                              makeText(
                                l === "zh"
                                  ? `${pickName("zh")}补充细项${rng.pick(ZH_AMOUNTS)}。`
                                  : `${pickName("en")} sub-item at ${rng.pick(EN_AMOUNTS)}.`,
                              ),
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ]
              : []),
          ],
        },
        { type: "listItem", content: [makeParagraph(1 + Math.floor(rng.next() * 2))] },
      ],
    };
    blocks.push(nested);
  }

  if (rng.next() < (compact ? 0.3 : 0.55)) {
    const l = pickLang();
    blocks.push({
      type: "taskList",
      attrs: { id: nextId("tl") },
      content: [
        {
          type: "taskItem",
          attrs: { checked: false },
          content: [
            {
              type: "paragraph",
              attrs: { id: nextId("p") },
              content: [
                makeText(
                  l === "zh"
                    ? `由${pickName("zh")}确认${rng.pick(ZH_AMOUNTS)}报价`
                    : `Confirm ${rng.pick(EN_AMOUNTS)} quote with ${pickName("en")}`,
                ),
              ],
            },
          ],
        },
        {
          type: "taskItem",
          attrs: { checked: true },
          content: [
            {
              type: "paragraph",
              attrs: { id: nextId("p") },
              content: [
                makeText(
                  l === "zh"
                    ? `归档${rng.pick(ZH_DATES)}会议纪要`
                    : `Archive ${rng.pick(EN_DATES)} review notes`,
                ),
              ],
            },
          ],
        },
      ],
    });
  }

  if (rng.next() < (compact ? 0.45 : 0.78)) {
    const l = pickLang();
    const cols = rng.next() < 0.6 ? 3 : 2;
    const headerCells = (l === "zh" ? ["项目", "金额", "负责人"] : ["Item", "Amount", "Owner"])
      .slice(0, cols)
      .map((label) => ({
        type: "tableHeader",
        attrs: { colspan: 1, rowspan: 1 },
        content: [{ type: "paragraph", attrs: { id: nextId("p") }, content: [makeText(label)] }],
      }));
    const rowCount = 2 + Math.floor(rng.next() * 2);
    const dataRows: JSONContent[] = [];
    for (let r = 0; r < rowCount; r++) {
      const cells: JSONContent[] = [
        {
          type: "tableCell",
          attrs: { colspan: 1, rowspan: 1 },
          content: [
            {
              type: "paragraph",
              attrs: { id: nextId("p") },
              content: [
                makeText(
                  l === "zh"
                    ? `分项${String.fromCharCode(65 + r)}`
                    : `Track ${String.fromCharCode(65 + r)}`,
                  r === 0 ? [{ type: "highlight" }] : [],
                ),
              ],
            },
          ],
        },
        {
          type: "tableCell",
          attrs: { colspan: 1, rowspan: 1 },
          content: [
            {
              type: "paragraph",
              attrs: { id: nextId("p") },
              content: [makeText(l === "zh" ? rng.pick(ZH_AMOUNTS) : rng.pick(EN_AMOUNTS))],
            },
          ],
        },
      ];
      if (cols === 3) {
        cells.push({
          type: "tableCell",
          attrs: { colspan: 1, rowspan: 1 },
          content: [
            {
              type: "paragraph",
              attrs: { id: nextId("p") },
              content: [
                makeText(
                  pickName(l),
                  r === 0 ? [{ type: "link", attrs: { href: rng.pick(LINKS) } }] : [],
                ),
              ],
            },
          ],
        });
      }
      dataRows.push({ type: "tableRow", content: cells });
    }
    blocks.push({
      type: "table",
      attrs: { id: nextId("tbl") },
      content: [{ type: "tableRow", content: headerCells }, ...dataRows],
    });
  }

  if (rng.next() < (compact ? 0.3 : 0.55)) {
    blocks.push({
      type: "blockquote",
      attrs: { id: nextId("bq") },
      content: [makeParagraph(1 + Math.floor(rng.next() * 2))],
    });
  }

  if (!compact && rng.next() < 0.45) {
    blocks.push({
      type: "blockMath",
      attrs: { id: nextId("bm"), latex: rng.pick(FORMULAS) },
    });
  }

  if (!compact && rng.next() < 0.45) {
    blocks.push({
      type: PICTURE_NODE,
      attrs: { id: nextId("pic"), src: TINY_PNG, alt: `Diagram ${seed}` },
    });
  }

  if (!compact && rng.next() < 0.45) {
    if (rng.next() < 0.5) {
      // Standalone page break paragraph
      blocks.push({
        type: "paragraph",
        attrs: { id: nextId("pb") },
        content: [{ type: PAGE_BREAK_NODE }],
      });
      pageBreakCount += 1;
    } else {
      blocks.push(makeParagraph(2, { pageBreak: true }));
    }
  }

  // Second section (makes section-move and untouched-block checks meaningful)
  if (!compact) {
    const sec2Lang = pickLang();
    blocks.push({
      type: "heading",
      attrs: { id: nextId("h"), level: 2 },
      content: [makeText(sec2Lang === "zh" ? "风险与后续安排" : "Risks and Follow-up")],
    });
    blocks.push(makeParagraph(2 + Math.floor(rng.next() * 3)));
    blocks.push(makeParagraph(1 + Math.floor(rng.next() * 3)));
  } else {
    // Even compact notes get a closing paragraph so untouched checks still fire
    blocks.push(makeParagraph(1 + Math.floor(rng.next() * 2)));
  }

  // Ensure at least one pageBreak/citation/footnote/math across notes by biasing untouched cases
  void pageBreakCount;
  void inlineImageCount;

  return {
    seed,
    lang,
    title,
    blocks,
    comments,
    preExistingWaiting: rng.next() < 0.25,
    namesUsed: [...namesUsed],
  };
}
