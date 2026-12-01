import { describe, expect, onTestFinished, test, vi } from "vitest";
import { findQuote, findQuoteInPieces, lostLigatures } from "../../src/shared/quoteMatch";

/** The original text a match covers: one string, or one for each part of a quote with an ellipsis. */
const covered = (text: string, quote: string) => {
  const ranges = findQuote(text, quote);
  if (!ranges) return null;
  const parts = ranges.map((range) => text.slice(range.start, range.end));
  return parts.length === 1 ? parts[0] : parts;
};

describe("finding a quote", () => {
  test("finds it across line breaks and returns the span of the original text", () => {
    const text = "Results\nRevenue grew by ten percent\nin the third quarter, led by exports.";
    expect(covered(text, "Revenue grew by ten percent in the third quarter")).toBe(
      "Revenue grew by ten percent\nin the third quarter",
    );
  });

  test("finds Chinese quotes broken across lines", () => {
    const text = "第一章\n卷积神经网络擅长处理图像。\n循环神经网络擅长处理序列数据。";
    expect(covered(text, "擅长处理图像。循环神经网络")).toBe("擅长处理图像。\n循环神经网络");
  });

  test("maps back through characters NFKC changes", () => {
    const text = "The ﬁrst “quoted” word";
    expect(covered(text, 'first "quoted"')).toBe("ﬁrst “quoted”");
  });

  test("is an exact match: a near miss, or an empty quote, isn't found", () => {
    expect(findQuote("Revenue grew by ten percent.", "Revenue grew by 10 percent")).toBeNull();
    expect(findQuote("Revenue grew.", "Revenue grow")).toBeNull();
    expect(findQuote("Revenue grew.", "Revenue, grew")).toBeNull();
    expect(findQuote("Revenue grew.", "  \n ")).toBeNull();
    expect(findQuote("Revenue grew.", " … ")).toBeNull();
  });

  test("ignores letter case, and maps back to the letters as the text has them", () => {
    const text =
      "In practice we find that if the initial hyper-step sizes are too large,\nthe computation diverges";
    expect(covered(text, "If the initial hyper-step sizes are too large, the computation")).toBe(
      "if the initial hyper-step sizes are too large,\nthe computation",
    );
    expect(covered("ΟΔΟΣ", "οδος")).toBe("ΟΔΟΣ");
  });

  test("reads a reference mark written [^36] as [36], on either side", () => {
    const text = "of value ϵls = 0.1 [36]. This\nhurts perplexity";
    expect(covered(text, "value εls = 0.1 [^36]. This hurts")).toBe(
      "value ϵls = 0.1 [36]. This\nhurts",
    );
    expect(covered("as noted.[^1] Then", "noted.[1] Then")).toBe("noted.[^1] Then");
    expect(findQuote(text, "value εls = 0.1 [^3]. This")).toBeNull();
    expect(findQuote(text, "value εls = 0.1 ^36. This")).toBeNull();
  });

  test("reads a superscript digit as a footnote's mark, never as another digit of a figure (#2474)", () => {
    const text = "Hollin Pumps was paid 1,240.50¹ on 2 April";
    expect(covered(text, "Hollin Pumps was paid 1,240.50")).toBe("Hollin Pumps was paid 1,240.50");
    expect(covered(text, "1,240.50¹ on 2 April")).toBe("1,240.50¹ on 2 April");
    expect(findQuote(text, "Hollin Pumps was paid 1,240.501 on 2 April")).toBeNull();
    // A drawn page, as a Word viewer draws it, keeps the mark a digit: the quote is still found.
    expect(covered("Hollin Pumps was paid 1,240.501 on 2 April", "1,240.50¹ on 2 April")).toBe(
      "1,240.501 on 2 April",
    );
    // A length's "²" is a power, not a mark: it still matches the digit a model writes.
    expect(covered("The room is 12 m² in all", "12 m2 in all")).toBe("12 m² in all");
  });

  test("a superscript that isn't a mark after a figure is no mark (#2474)", () => {
    expect(covered("see the note¹ here", "see the note1 here")).toBe("see the note¹ here");
    expect(covered("the area is x² wide", "the area is x2 wide")).toBe("the area is x² wide");
    expect(covered("Ca²⁺ ions", "Ca2+ ions")).toBe("Ca²⁺ ions");
    expect(covered("the 2ⁿᵈ row", "the 2nd row")).toBe("the 2ⁿᵈ row");
  });

  test("reads a circled mark after a figure as a footnote's mark, never another digit (#2646)", () => {
    const text = "Hollin Pumps was paid 1,240.50① on 2 April";
    expect(covered(text, "Hollin Pumps was paid 1,240.50")).toBe("Hollin Pumps was paid 1,240.50");
    expect(covered(text, "1,240.50① on 2 April")).toBe("1,240.50① on 2 April");
    expect(findQuote(text, "Hollin Pumps was paid 1,240.501 on 2 April")).toBeNull();
    // A drawn page, as a Word viewer draws it, keeps the mark a digit: the quote is still found.
    expect(covered("Hollin Pumps was paid 1,240.501 on 2 April", "1,240.50① on 2 April")).toBe(
      "1,240.501 on 2 April",
    );
    expect(findQuote("The fee (1,240.50)① was paid", "The fee (1,240.50)1 was paid")).toBeNull();
    expect(findQuote("the share was 45%① of revenue", "the share was 45%1 of revenue")).toBeNull();
  });

  test("reads a circled mark after a Chinese figure as a footnote's mark (#2646)", () => {
    const text = "公司支付了 1,240.50① 元，毛利率为 45%②。";
    expect(covered(text, "公司支付了 1,240.50① 元")).toBe("公司支付了 1,240.50① 元");
    expect(findQuote(text, "公司支付了 1,240.501 元")).toBeNull();
    expect(findQuote(text, "毛利率为 45%2。")).toBeNull();
    expect(findQuote("销售（1,240.50）③ 元", "销售（1,240.50）3 元")).toBeNull();
    const percent = "毛利率为 45％②。";
    expect(findQuote(percent, "毛利率为 45%2。")).toBeNull();
    expect(covered(percent, "毛利率为 45％②。")).toBe("毛利率为 45％②。");
  });

  test("a circled mark that isn't after a figure is no mark (#2646)", () => {
    expect(covered("see the note① here", "see the note1 here")).toBe("see the note① here");
    expect(covered("第①章 引言", "第1章 引言")).toBe("第①章 引言");
  });

  test("matches a line-end hyphen the quote keeps with a space after it", () => {
    const text = "if the initial hyper-\nstep sizes are too large";
    expect(covered(text, "initial hyper- step sizes")).toBe("initial hyper-\nstep sizes");
    expect(findQuote("the hyper-step sizes", "the hyper- step sizes")).toBeNull();
  });

  test("joins a word split by a soft hyphen at a line end", () => {
    const text = "growth in inter\u00ad\nnational trade";
    expect(covered(text, "international trade")).toBe("inter\u00ad\nnational trade");
    expect(covered("inter\u00adnational", "international")).toBe("inter\u00adnational");
  });

  test("unifies the quote marks and dashes the shared normaliser leaves alone", () => {
    expect(covered("the teamʼs ‹fixed› ones ⸺ here", "the team's 'fixed' ones - here")).toBe(
      "the teamʼs ‹fixed› ones ⸺ here",
    );
  });

  // The cases the retrieval prototype (#21) found in real PDFs.
  test("matches CJK radical look-alikes with the ideographs they stand for", () => {
    // A browser-made PDF encodes 大 and 言 as Kangxi radicals, and 长 as a CJK Radicals Supplement character.
    const text = "⼤型语⾔模型的上下⽂⻓度";
    expect(covered(text, "大型语言模型的上下文长度")).toBe(text);
    expect(covered("大型语言模型", "⼤型语⾔模型")).toBe("大型语言模型");
  });

  test("ignores the spaces pdf.js puts around Latin words and numbers in Chinese", () => {
    const text = "例如 GPT-3 含 1750 亿参数，是一个 大型语言模型。";
    expect(covered(text, "GPT-3含1750亿参数")).toBe("GPT-3 含 1750 亿参数");
    expect(covered(text, "例如GPT-3含1750亿参数,是一个大型语言模型")).toBe(
      "例如 GPT-3 含 1750 亿参数，是一个 大型语言模型",
    );
    expect(covered("统 计 语 言 模 型", "统计语言模型")).toBe("统 计 语 言 模 型");
  });

  test("matches a hyphenated compound broken at a line end, with or without its hyphen", () => {
    const text = "On the WMT 2014 English-\nto-German translation task";
    expect(covered(text, "English-to-German translation")).toBe("English-\nto-German translation");
    expect(covered(text, "Englishto-German")).toBe("English-\nto-German");
  });

  test("matches a word split at a line end, with or without the hyphen", () => {
    const text = "growth in inter-\nnational trade";
    expect(covered(text, "international trade")).toBe("inter-\nnational trade");
    expect(covered(text, "inter-national")).toBe("inter-\nnational");
    expect(findQuote(text, "inter national")).toBeNull();
  });

  test("a quotation mark matches its own kind only, as in code the kind carries the meaning (#2504)", () => {
    const sql = "ALTER TABLE “users” DROP COLUMN “email”;";
    expect(covered(sql, 'alter table "users" drop column "email"')).toBe(sql.slice(0, -1));
    expect(findQuote(sql, "alter table ‘users’ drop column ‘email’")).toBeNull();
    expect(covered("他的「软权重」特性", "他的“软权重”特性")).toBe("他的「软权重」特性");
    expect(findQuote("他的“软权重”特性", "他的‘软权重’特性")).toBeNull();
    expect(covered("The ‘Drop table’ item", "the 'drop table' item")).toBe("The ‘Drop table’ item");
    expect(findQuote("The “Drop table” item", "the ‘drop table’ item")).toBeNull();
  });
});

describe("a backtick matches only a backtick (#2504)", () => {
  const SHELL = 'Run echo "Today is `date`" to print the day.';
  const SHELL_ZH = '运行 echo "今天是 `date`" 打印日期。';

  // protects=a quote that writes a command substitution in single quotation marks isn't the page's backticks, which run a command where the quote's words are a string; fails_when=the matching-only stage reads a backtick as an apostrophe (#2504); no_claim=indexing, which keeps the shared normaliser's text
  test.each([
    [
      "en",
      SHELL,
      'echo "today is ‘date’" to print the day',
      "echo \"today is 'date'\" to print the day",
    ],
    ["zh", SHELL_ZH, 'echo "今天是 ‘date’" 打印日期', "echo \"今天是 'date'\" 打印日期"],
  ])(
    "a page's backticks are not found with single quotation marks, %s",
    (_language, page, curly, straight) => {
      expect(findQuote(page, curly)).toBeNull();
      expect(findQuote(page, straight)).toBeNull();
    },
  );

  test.each([
    ["en", SHELL, 'echo "today is `date`" to print the day'],
    ["zh", SHELL_ZH, 'echo "今天是 `date`" 打印日期'],
  ])("the page's own backticks are found, %s", (_language, page, quote) => {
    expect(findQuote(page, quote)).not.toBeNull();
  });

  test("a page's apostrophes are not found with backticks, nor its backticks with apostrophes", () => {
    const page = "The ‘date’ command prints the day of the week.";
    expect(findQuote(page, "the `date` command prints the day")).toBeNull();
    expect(
      findQuote("The `date` command prints the day.", "the ‘date’ command prints the day"),
    ).toBeNull();
  });

  test("an apostrophe or a quotation mark in prose is unchanged", () => {
    expect(findQuote("It’s the firm’s ‘date’ rule.", "it's the firm's 'date' rule")).not.toBeNull();
  });
});

describe("a table's row, with or without the pipes between its cells (#76)", () => {
  const MARKDOWN = [
    "| Item | Weight | Bag | Note |",
    "|------|--------|-----|------|",
    "| Water filter | 0.4 kg | Bag B | Replace the cartridge after 1,000 litres |",
  ].join("\n");
  /** A slide's or a Word file's table row, as stored: its cells separated by tabs. */
  const STORED =
    "Plans by tier\nTier\tBags per month\tPrice\nRegular\t2\t£22.00\nOffice\t6\t£58.00";

  test("a Markdown table's row is found without its pipes, and as written", () => {
    expect(covered(MARKDOWN, "Water filter 0.4 kg Bag B")).toBe("Water filter | 0.4 kg | Bag B");
    expect(covered(MARKDOWN, "| Water filter | 0.4 kg | Bag B |")).toBe(
      "Water filter | 0.4 kg | Bag B",
    );
    expect(covered(MARKDOWN, "Bag B Replace the cartridge")).toBe("Bag B | Replace the cartridge");
  });

  test("a stored row is found with pipes between its cells, as models write rows", () => {
    expect(covered(STORED, "Regular | 2 | £22.00")).toBe("Regular\t2\t£22.00");
    expect(covered(STORED, "| Regular | 2 | £22.00 |")).toBe("Regular\t2\t£22.00");
    expect(covered(STORED, "Regular|2|£22.00")).toBeNull();
  });

  test("a row whose words aren't on the page isn't found, with pipes or without", () => {
    expect(findQuote(MARKDOWN, "Water filter 0.5 kg Bag B")).toBeNull();
    expect(findQuote(MARKDOWN, "Water filter Bag B")).toBeNull();
    expect(findQuote(MARKDOWN, "Water filter | Bag A")).toBeNull();
    expect(findQuote(STORED, "Regular | 3 | £22.00")).toBeNull();
    expect(findQuote(STORED, "Regular | £22.00")).toBeNull();
    expect(findQuote(STORED, "Regular | 2 | £58.00")).toBeNull();
  });

  test("Chinese rows too, whose cells have no spaces around them once read", () => {
    const markdown =
      "| 数据类型 | 存放位置 | 保存期限 | 负责人 |\n|---|---|---|---|\n| 显微图像 | 影像服务器 | 5年 | 王丽华 |";
    expect(covered(markdown, "显微图像 影像服务器 5年 王丽华")).toBe(
      "显微图像 | 影像服务器 | 5年 | 王丽华",
    );
    expect(covered(markdown, "显微图像影像服务器5年")).toBe("显微图像 | 影像服务器 | 5年");
    expect(findQuote(markdown, "显微图像 影像服务器 6年")).toBeNull();
    expect(findQuote(markdown, "显微图像 5年 王丽华")).toBeNull();
    const slide = "线路运营情况\n线路\t车辆数\t日均客流\n9路\t28\t11,300\n26路\t19\t7,450";
    expect(covered(slide, "9路 | 28 | 11,300")).toBe("9路\t28\t11,300");
    expect(findQuote(slide, "9路 | 19 | 11,300")).toBeNull();
  });

  test("a pipe inside a word, or doubled, stays a pipe", () => {
    expect(findQuote("if a|b holds", "if a b holds")).toBeNull();
    expect(covered("if a|b holds", "if a|b holds")).toBe("if a|b holds");
    expect(findQuote("x || y", "x y")).toBeNull();
    expect(covered("x || y", "x || y")).toBe("x || y");
  });
});

describe("a quote with an ellipsis", () => {
  const text = [
    "Where the use of a medicine requires specific testing prior to",
    "prescription, companies can arrange to provide such testing",
    "as a package deal even when the outcome of the testing does",
    "not support the use of the medicine in some of those tested.",
    "Clause 19.1 (18.1) Outcome or Risk Sharing Agreements",
  ].join("\n");

  test("is found part by part, in order, and each part is returned for highlighting", () => {
    expect(
      covered(
        text,
        "companies can arrange to provide such testing... Clause 19.1 (18.1) Outcome or Risk Sharing Agreements",
      ),
    ).toEqual([
      "companies can arrange to provide such testing",
      "Clause 19.1 (18.1) Outcome or Risk Sharing Agreements",
    ]);
    // "…", and a Chinese ellipsis "……", work the same way.
    expect(
      covered(text, "Where the use of a medicine … even when the outcome of the testing"),
    ).toEqual(["Where the use of a medicine", "even when the outcome of the testing"]);
    expect(
      covered(
        "到 2030 年，為所有地⽅的所有⼈消除極端貧窮，⽬前標準按照每天⽣活費不⾜ 1.25 美元計算。",
        "到2030年,為所有地方的所有人消除極端貧窮……目前標準按照每天生活費不足1.25美元計算",
      ),
    ).toEqual([
      "到 2030 年，為所有地⽅的所有⼈消除極端貧窮",
      "⽬前標準按照每天⽣活費不⾜ 1.25 美元計算",
    ]);
  });

  test("needs every part to have at least 3 words and 15 letters or digits", () => {
    expect(findQuote(text, "Where the use of a medicine ... those tested")).toBeNull();
    expect(findQuote(text, "Where the use of a medicine ... the use of")).toBeNull();
    expect(findQuote(text, "Where the use of a medicine ... of those tested.")).toBeNull();
    const last = text.indexOf("in some of those tested.");
    expect(findQuote(text, "Where the use of a medicine ... in some of those tested.")).toEqual([
      { start: 0, end: 27 },
      { start: last, end: last + 24 },
    ]);
  });

  test("isn't found when the parts are out of order, or one isn't there", () => {
    expect(
      findQuote(text, "Clause 19.1 (18.1) Outcome or Risk ... companies can arrange to provide"),
    ).toBeNull();
    expect(
      findQuote(text, "companies can arrange to provide ... the result of the testing does"),
    ).toBeNull();
  });

  test("a quote with an ellipsis that is in the text as it is matches as a whole", () => {
    expect(covered("for x1, x2, ..., xn in turn", "x1, x2, ..., xn")).toBe("x1, x2, ..., xn");
    expect(covered("Wait… what?", "Wait… what")).toBe("Wait… what");
  });

  test("an ellipsis at the start or end only leaves the rest of the quote to match", () => {
    expect(covered(text, "… some of those tested.")).toBe("some of those tested.");
    expect(covered(text, "Clause 19.1...")).toBe("Clause 19.1");
  });
});

describe("finding a quote across pieces of text", () => {
  test("returns the part of each piece the quote covers", () => {
    const pieces = [
      { text: "Results", breakAfter: true },
      { text: "Revenue grew by ten percent", breakAfter: true },
      { text: "in the third quarter, led by exports.", breakAfter: true },
      { text: "Next page", breakAfter: false },
    ];
    expect(findQuoteInPieces(pieces, "ten percent in the third quarter")).toEqual([
      { piece: 1, start: 16, end: 27 },
      { piece: 2, start: 0, end: 20 },
    ]);
    expect(findQuoteInPieces(pieces, "Results Revenue")).toEqual([
      { piece: 0, start: 0, end: 7 },
      { piece: 1, start: 0, end: 7 },
    ]);
  });

  test("joins pieces without a break directly, as a PDF's text runs on one line", () => {
    const pieces = [{ text: "Reve" }, { text: "nue grew" }];
    expect(findQuoteInPieces(pieces, "Revenue")).toEqual([
      { piece: 0, start: 0, end: 4 },
      { piece: 1, start: 0, end: 3 },
    ]);
    expect(findQuoteInPieces(pieces, "Profit")).toBeNull();
  });

  test("matches across a line-end hyphen between pieces", () => {
    const pieces = [
      { text: "the English-", breakAfter: true },
      { text: "to-German task", breakAfter: true },
    ];
    expect(findQuoteInPieces(pieces, "English-to-German")).toEqual([
      { piece: 0, start: 4, end: 12 },
      { piece: 1, start: 0, end: 9 },
    ]);
  });

  test("returns the parts of a quote with an ellipsis, two in one piece if need be", () => {
    const pieces = [
      { text: "Revenue grew by ten percent in the third quarter,", breakAfter: true },
      { text: "led by exports to Europe and Asia.", breakAfter: true },
    ];
    expect(
      findQuoteInPieces(pieces, "Revenue grew by ten percent … the third quarter, led by exports"),
    ).toEqual([
      { piece: 0, start: 0, end: 27 },
      { piece: 0, start: 31, end: 49 },
      { piece: 1, start: 0, end: 14 },
    ]);
  });
});

describe("a Document whose text lost its f-ligatures", () => {
  /** As JP Morgan's ESG report reads: every "fi", "ff" and "ffi" kept only its "f". */
  const LOST = "The frm's fnancial eforts beneft its ofce and fve nonproft partners. ".repeat(40);
  /** English that keeps them: about a fifth of its "f"s come before "f", "i" or "l". */
  const KEPT =
    "The first financial effort of the office was flawed, so staff found a different flow for the fund. ".repeat(
      40,
    );

  test("shows it in its text: many f's before a letter, hardly any before f, i or l", () => {
    expect(lostLigatures(LOST)).toBe(true);
    expect(lostLigatures(KEPT)).toBe(false);
    // Too few f's to tell, whatever their share.
    expect(lostLigatures("The frm's fnancial eforts.")).toBe(false);
  });

  test("its text matches a quote's ligature letters with the lone f it kept, only when told", () => {
    const text = "the goal to fnance and facilitate more than $2.5 trillion over 10 years";
    const quote = "to finance and facilitate";
    expect(findQuote(text, quote)).toBeNull();
    expect(findQuote(text, quote, { lostLigatures: true })).toEqual([
      {
        start: text.indexOf("to fnance"),
        end: text.indexOf("to fnance") + "to fnance and facilitate".length,
      },
    ]);
    // "office" with its ffi kept as one f, and the same in a sheet's row of numbers.
    expect(
      findQuote("Reduce ofce paper use by 90%", "office paper", { lostLigatures: true }),
    ).not.toBeNull();
    expect(
      findQuote("Ofce\t1,250", "Office 1250", { lostLigatures: true, numbers: true }),
    ).not.toBeNull();
    // A quote as the text reads it is found as it is, either way.
    expect(findQuote(text, "to fnance and", { lostLigatures: true })).not.toBeNull();
  });
});

describe("a text quotes were looked for in before (#3948)", () => {
  // protects=a text is read the same for every quote looked for in it: one looked for with each f-ligature's letters read as one f leaves the text as it was for the next; fails_when=a quote found as it is isn't found, or is found elsewhere, after another quote was looked for in the same text without its ligature letters
  test("reads as it is for the next quote after one read without ligature letters", () => {
    const text = "The office filed its financial report. The ofce staff fnished early.";
    const report = "The office filed its financial report.";
    expect(
      findQuote(text, "the office staff finished early", { lostLigatures: true }),
    ).not.toBeNull();
    expect(findQuote(text, report)).toEqual([{ start: 0, end: report.length }]);
    expect(findQuote(text, report, { lostLigatures: true })).toEqual([
      { start: 0, end: report.length },
    ]);
  });
});

describe("the texts kept read for the next quote (#3948)", () => {
  /** A quote matcher with nothing kept, and how many times it has read each text. */
  async function freshMatcher() {
    vi.resetModules();
    const text = await import("../../src/shared/text");
    const matcher = await import("../../src/shared/quoteMatch");
    const reads = vi.spyOn(text, "normaliseWithOffsets");
    onTestFinished(() => reads.mockRestore());
    const readsOf = (read: string) => reads.mock.calls.filter(([each]) => each === read).length;
    return { ...matcher, readsOf };
  }

  // protects=what is kept is bounded by the units the texts are read into, plus what each reading takes besides; fails_when=a text that takes more than the bound is kept, or one that takes all of it is not
  test("keeps a text that takes the whole bound, and none that takes a unit more", async () => {
    const { findQuote, KEPT_UNITS, UNITS_A_READING, readsOf } = await freshMatcher();
    // A letter is read as one unit.
    const whole = "a".repeat(KEPT_UNITS - UNITS_A_READING);
    const over = "b".repeat(KEPT_UNITS - UNITS_A_READING + 1);
    for (const text of [whole, over, whole, over]) findQuote(text, "aab");
    expect(readsOf(whole)).toBe(1);
    expect(readsOf(over)).toBe(2);
  });

  // protects=texts that take the bound between them are all kept, and the one used longest ago goes first when another is kept; fails_when=a text is let go while there is room, or the newer kept over the older
  test("lets the text used longest ago go when another would take it past the bound", async () => {
    const { findQuote, KEPT_UNITS, UNITS_A_READING, readsOf } = await freshMatcher();
    const first = "c".repeat(KEPT_UNITS / 2 - UNITS_A_READING);
    const second = "d".repeat(KEPT_UNITS / 2 - UNITS_A_READING);
    const third = "e".repeat(1);
    for (const text of [first, second, first, second]) findQuote(text, "ccd");
    expect([readsOf(first), readsOf(second)]).toEqual([1, 1]);
    findQuote(third, "ccd");
    findQuote(second, "ccd");
    findQuote(first, "ccd");
    expect([readsOf(first), readsOf(second), readsOf(third)]).toEqual([2, 1, 1]);
  });

  // protects=a text kept is counted by its characters where it is read into fewer units, as the text itself is kept with them; fails_when=a text longer than the bound is kept because its runs of spaces are read as one unit each
  test("counts a text of long runs of spaces by its characters", async () => {
    const { findQuote, KEPT_UNITS, readsOf } = await freshMatcher();
    const spaced = `a${" ".repeat(KEPT_UNITS)}b`;
    findQuote(spaced, "a b");
    findQuote(spaced, "a b");
    expect(readsOf(spaced)).toBe(2);
  });

  // protects=a text is counted by the units it is read into, not its characters: one NFKC writes as many characters takes as many units; fails_when=a short text read into more units than the bound is kept
  test("counts a text by the units it is read into, not its characters", async () => {
    const { findQuote, KEPT_UNITS, readsOf } = await freshMatcher();
    // NFKC writes U+FDFA as 18 characters.
    const expanding = "ﷺ".repeat(Math.ceil(KEPT_UNITS / 18) + 1);
    expect(expanding.normalize("NFKC").length).toBeGreaterThan(KEPT_UNITS);
    expect(expanding.length).toBeLessThan(KEPT_UNITS / 10);
    findQuote(expanding, "salla");
    findQuote(expanding, "salla");
    expect(readsOf(expanding)).toBe(2);
  });
});
