import { describe, expect, it } from "vitest";
import { clausesNamedIn, lineNumberOf, linesAt } from "../../src/shared/clauseNumbers";
import { withListNumber } from "../../src/shared/listNumbers";

const named = (sentence: string) =>
  clausesNamedIn(sentence).map(({ word, number }) => `${word} ${number}`);

describe("the clauses a sentence names", () => {
  it.each([
    ["Clauses 4 and 5 continue after this agreement ends.", ["clause 4", "clause 5"]],
    ["_Clause 4_ applies.", ["clause 4"]],
    ["Ｃｌａｕｓｅ　４ applies.", ["clause 4"]],
    ["Either party may end this agreement for a breach of clause 5.", ["clause 5"]],
    ["The fee in Section 2.3 is payable.", ["section 2.3"]],
    ["As § 7 says, clause 4(a) and Annex B apply.", ["section 7", "clause 4", "annex B"]],
    ["ARTICLE IV applies.", ["article 4"]],
    ["Clauses 4 to 6 continue.", ["clause 4", "clause 5", "clause 6"]],
    ["Clauses 4-6 and 9 continue.", ["clause 4", "clause 5", "clause 6", "clause 9"]],
    ["Clause 4, clause 7 and Section 2 apply.", ["clause 4", "clause 7", "section 2"]],
    ["Table 3 shows the piers.", ["table 3"]],
    ["Clause 5 of this Agreement applies.", ["clause 5"]],
    ["Under clause 5 and 30 days after notice, it ends.", ["clause 5"]],
    ["Under clause 5, 10% is due.", ["clause 5"]],
    ["第四条和第五条在本协议终止后继续有效。", ["条 4", "条 5"]],
    ["第四、五条继续有效。", ["条 4", "条 5"]],
    ["第四条至第六条继续有效。", ["条 4", "条 5", "条 6"]],
    ["违反第 4 条的,另一方可以解除。", ["条 4"]],
    ["违反本合同第十二条的一方承担责任。", ["条 12"]],
    ["按照本服务协议第4-6条执行。", ["条 4", "条 5", "条 6"]],
    ["价格见附件一和附件二。", ["附件 1", "附件 2"]],
    ["如表3-1所示,收入增长。", ["表 3-1"]],
    ["依照第四条第二款执行。", ["条 4"]],
  ])("are read from %j", (sentence, expected) => {
    expect(named(sentence)).toEqual(expected);
  });

  it.each([
    "Clause 4 of the framework contract applies.",
    "Clauses 4 and 5 of the Data Act apply.",
    "Clause 4 in the framework agreement applies.",
    "The framework contract's clause 4 applies.",
    "Under the Companies Act 2006, section 172 applies.",
    "Under GDPR Article 6 it is lawful.",
    "The old clause 4 is gone.",
    "《民法典》第四条适用。",
    "依照民法典第四条执行。",
    "框架合同第四条适用。",
    "本公司与港务局的框架合同第四条适用。",
    "原第四条已删除。",
    "We signed the clause I wrote.",
    "The clause has 4 parts and 5 tables.",
    "代表三家公司出席。",
    "第三季度收入增长。",
  ])("are none in %j", (sentence) => {
    expect(named(sentence)).toEqual([]);
  });
});

describe("a line's own number", () => {
  it.each([
    ["4. Subcontractors. The Supplier may use them.", null, "4", "Subcontractors."],
    ["4 Subcontractors", null, "4", "Subcontractors"],
    ["4.2 Fees", null, "4.2", "Fees"],
    ["Section 2.3 Fees", "section", "2.3", "Fees"],
    ["ARTICLE IV", "article", "4", ""],
    ["Table 3: Boats", "table", "3", "Boats"],
    ["Annex A – Prices", "annex", "A", "Prices"],
    ["第四条 保密", "条", "4", "保密"],
    ["第4条(保密)", "条", "4", "保密"],
    ["四、保密", null, "4", "保密"],
    ["4.2 保密", null, "4.2", "保密"],
    ["附件一:价格", "附件", "1", "价格"],
    [withListNumber("5.2", "Fees are due."), null, "5.2", "Fees"],
    [withListNumber("第五条", "乙方应当保密。"), "条", "5", "乙方"],
  ])("is read from %j", (line, word, number, starts) => {
    const read = lineNumberOf(line);
    expect(read).toMatchObject({ word, number });
    expect(
      line
        .slice(read?.end)
        .replace(/^[\s:(–]+/u, "")
        .startsWith(starts),
    ).toBe(true);
  });

  it.each([
    "Section 5 applies to both.",
    "Table 3 shows the piers.",
    "Clauses 4 and 5 continue.",
    "第四条、第五条继续有效。",
    "第四条规定的义务继续有效。",
    "2.3 million boats came.",
    "2.3亿元的收入",
    "5 月收入增长",
    "2025. A good year.",
    "12 boats came.",
    "(4) Notice",
  ])("isn't in %j", (line) => {
    expect(lineNumberOf(line)).toBeNull();
  });
});

describe("the lines a named clause may be", () => {
  const at = (sentence: string, texts: string[]) => {
    const lines = texts.flatMap((text) => {
      const read = lineNumberOf(text);
      return read ? [{ text, at: read }] : [];
    });
    return clausesNamedIn(sentence).map((each) => linesAt(each, lines).map(({ text }) => text));
  };

  it("are those of its own word first, then a bare number", () => {
    expect(at("See Section 4.", ["Article 4 Fees", "Section 4 Term", "4. Item"])).toEqual([
      ["Section 4 Term"],
    ]);
    expect(at("See clause 4.", ["4. Term"])).toEqual([["4. Term"]]);
    expect(at("See Annex 4.", ["4. Term"])).toEqual([[]]);
  });

  it("aren't a list's items where clauses are written with their word", () => {
    expect(at("见第四条。", ["第一条 价格", "第三条 期限", "4. 税费"])).toEqual([[]]);
    expect(at("See Section 4.2.", ["Article 4 Fees", "4.2 Late fees"])).toEqual([
      ["4.2 Late fees"],
    ]);
  });

  it("are the ones numbered as it is where both ways are used", () => {
    expect(at("见第四条。", ["四、保密", "4. 税费"])).toEqual([["四、保密"]]);
  });
});
