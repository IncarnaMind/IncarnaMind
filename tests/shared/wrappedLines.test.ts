/** Which line breaks only wrap a line, in Markdown and Notes (#5021), and how a check reads one. */
import { describe, expect, test } from "vitest";
import { sentenceSpans, sentenceSpansByLine, wordsAt } from "../../src/shared/sentences";
import { wrapsRead } from "../../src/shared/wrappedLines";

const read = (text: string) => sentenceSpans(text).map((span) => wordsAt(text, span).trim());
const lines = (...each: string[]) => each.join("\n");

const WRAPPED = {
  en: {
    text: lines(
      "The harbour opened its second pier in May 2024 after two years of",
      "work, and the city paid for all of it. Traffic rose by 12% in the",
      "first year.",
    ),
    sentences: [
      "The harbour opened its second pier in May 2024 after two years of work, and the city paid for all of it.",
      "Traffic rose by 12% in the first year.",
    ],
  },
  "zh-CN": {
    text: lines(
      "港口的第二座码头经过两年施工于二〇二四年五月正式启用，全部费用由市",
      "政府承担。启用后的第一年里，港口的货运量比上一年增长了百分之十二，其",
      "中集装箱占一半。",
    ),
    sentences: [
      "港口的第二座码头经过两年施工于二〇二四年五月正式启用，全部费用由市政府承担。",
      "启用后的第一年里，港口的货运量比上一年增长了百分之十二，其中集装箱占一半。",
    ],
  },
};

describe.each(["en", "zh-CN"] as const)("a paragraph wrapped by hand (%s)", (language) => {
  const { text, sentences } = WRAPPED[language];

  test("is read by its sentences, on one line", () => {
    expect(read(text)).toEqual(sentences);
    expect(wrapsRead(text)).toBe(sentences.join(language === "en" ? " " : ""));
  });

  test("keeps every place and word as it was written", () => {
    const spans = sentenceSpans(text);
    const [first = ""] = spans.map(({ from, to }) => text.slice(from, to));
    expect(first).toContain("\n");
    expect(text.startsWith(first)).toBe(true);
    expect(sentenceSpansByLine(text).length).toBeGreaterThan(spans.length);
  });
});

test("a space joins a Chinese line and an English word", () => {
  const text = lines(
    "港口的第二座码头经过两年施工于二〇二四年五月正式启用，全部的费用由",
    "Harbour Holdings 承担，其余设施仍归市政府所有。",
  );
  expect(read(text)).toEqual([
    "港口的第二座码头经过两年施工于二〇二四年五月正式启用，全部的费用由 Harbour Holdings 承担，其余设施仍归市政府所有。",
  ]);
});

describe("a break that isn't a wrap stays one", () => {
  const FULL = "The harbour opened its second pier in May 2024 after two years";

  test.each([
    [
      "rows apart by spaces, though full",
      lines(
        "North pier and its warehouses        1,200 metres      May 2024",
        "South pier and its warehouses        1,350 metres      June 2024",
      ),
    ],
    [
      "rows apart by a tab or a bar",
      lines("North pier\t1,200 metres", "South pier\t1,350 metres", "East | 900", "West | 700"),
    ],
    [
      "lines of mostly figures",
      lines(
        "Harbour revenue in millions 2021 2022 2023 2024 2025 2026 2027",
        "North 12.4 13.1 13.9 14.2 15.0 15.8 16.1 16.9 17.2 18.0 18.4",
        "South 10.2 11.7 12.3 12.9 13.5 14.4 14.9 15.6 16.3 16.8 17.1",
      ),
    ],
    [
      "Chinese rows",
      lines("北码头    一千二百米    二〇二四年五月", "南码头    一千三百五十米    二〇二四年六月"),
    ],
    ["short lines", lines("Harbour report", "Third quarter", "For the board")],
    [
      "a Chinese title over a sentence",
      lines("以人为本，建设平安港口", "渡轮去年共运送乘客218,600人次。"),
    ],
    ["short Chinese lines", lines("港口报告", "第三季度", "呈董事会")],
    ["a list item after a full line", lines(FULL, "- The north pier", "- The south pier")],
    ["a numbered item after a full line", lines(FULL, "1. The north pier", "2. The south pier")],
    [
      "a Chinese item",
      lines(
        "港口在二〇二四年建成了两座码头，它们的长度和启用的日期分别列在下",
        "（1） 北码头",
        "（2） 南码头",
      ),
    ],
    ["a name and its value", lines(FULL, "Owner: the city", "Length: 1,200 metres")],
    [
      "a Chinese name and its value",
      lines(
        "港口的第二座码头经过两年施工于二〇二四年五月正式启用并向公众开放",
        "业主：市政府",
        "长度：一千二百米",
      ),
    ],
  ])("%s", (_name, text) => {
    expect(read(text)).toEqual(text.split("\n").map((line) => line.replace(/^\d\. /u, "")));
  });
});

test("a Chinese name after a sentence doesn't go on in the title under it", () => {
  expect(read(lines("谢谢您的来信。林乔", "港务局 宣传经理"))).toEqual([
    "谢谢您的来信。",
    "林乔",
    "港务局 宣传经理",
  ]);
});

test("a line that ends its sentence never goes on in the next", () => {
  const text = lines(
    "The harbour opened its second pier in May 2024 after two years.",
    "Traffic rose by 12% in the first year, and the city was pleased",
    "with it.",
  );
  expect(read(text)).toHaveLength(2);
});
