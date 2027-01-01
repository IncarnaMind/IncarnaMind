import { beforeAll, describe, expect, test } from "vitest";
import { joinsQuotation, namesPaper } from "../../src/core/answers/checks/saidOfSources";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore } from "../helpers/checkedFiles";
import { writeSourceFile } from "../helpers/documents";
import { paragraph, wordFile } from "../helpers/word";

describe("what a sentence says of its sources, for the rules its page needs (#5143)", () => {
  // protects=a quotation with words left out is told from an ellipsis outside one, in the marks English and Chinese use, for the rule on joined quotations to come with it and only then; fails_when=a joined quotation goes without the rule, or every page with "…" gets it
  test.each([
    ["They wrote that “use fell … in the second winter”.", true],
    ['They wrote that "use fell ... in the second winter".', true],
    ["They wrote that ‘the display’s use fell […] in the second winter’.", true],
    ["They wrote that “use fell. . . . In the second winter it rose”.", true],
    ["他们写道：“用电量下降……第二年冬天回升”。", true],
    ["他们写道：「用電量下降……第二年冬天回升」。", true],
    ["They wrote that “use fell in the second winter”.", false],
    ["Use fell … and “the second winter” was mild.", false],
    ['Use "fell" ... and "rose" again.', false],
    ["They wrote that “use fell …”.", false],
    ["他们写道：“用电量下降……”", false],
  ])("a joined quotation: %s", (text, joined) => {
    expect(joinsQuotation(text)).toBe(joined);
  });

  // protects=a sentence that names a paper by author and year is told from one that only gives a date in brackets, for the rule on named papers to come with it; fails_when=a named paper goes without the rule, or a date alone brings it
  test.each([
    ["Sato and Whitfield (2020) found a fall of 6%.", true],
    ["Okafor et al. (2021, p. 4) found a fall of 6%.", true],
    ["Use fell by 6% (Sato & Whitfield, 2020).", true],
    ["Use fell by 6% (see Brandt 2019; Lind 2020a).", true],
    ["佐藤和惠特菲尔德（2020）发现用电量下降了6%。", true],
    ["用电量下降了6%（张伟等，2021）。", true],
    ["Sato, H., & Whitfield, D. (2020).", false],
    ["International Metering Council. (2023).", false],
    ["Use fell by 6% in 2020.", false],
    ["Use fell by 6% (March 2020).", false],
    ["Use fell in the winter (2020).", false],
    ["用电量下降了6%（2021年）。", false],
  ])("a named paper: %s", (text, named) => {
    expect(namesPaper(text)).toBe(named);
  });

  test("a long bracket that is never closed is read at once", () => {
    const text = `(${"票价上涨 Fare ".repeat(4000)}`;
    const began = performance.now();
    expect(namesPaper(text)).toBe(false);
    expect(joinsQuotation(`“${text}`)).toBe(false);
    expect(performance.now() - began).toBeLessThan(2000);
  });
});

const JOINED = "Words in quotation marks joined by `…`";
const PAPERS = "says which paper or author reported something";
const YEAR =
  "The year of a citation is only how the paper is named: that no Document gives it is nothing against the sentence.";

describe("a check on the User's own AI", () => {
  beforeAll(buildAgentShim, 60_000);

  // protects=a page is given the rule on joined quotations or on named papers when a sentence of its text needs it, whole on one line, in English and Chinese, and a text with neither is given neither (#5143); fails_when=the rule doesn't reach the model, or every check carries it
  test.each([
    {
      language: "en",
      facts: "Ferry use fell by 14% in the first winter. In the second winter it rose again.",
      plain: "Ferry use fell by 14% in the first winter.",
      joined: "The authors write that “ferry use fell by 14% … in the second winter”.",
      named: "Sato and Whitfield (2020) found that ferry use fell by 14%.",
    },
    {
      language: "zh-CN",
      facts: "第一年冬天渡轮乘客减少了14%。第二年冬天乘客又增加了。",
      plain: "第一年冬天渡轮乘客减少了14%。",
      joined: "作者写道：“渡轮乘客减少了14%……第二年冬天”。",
      named: "佐藤和惠特菲尔德（2020）发现渡轮乘客减少了14%。",
    },
  ])(
    "is told how to read them only where they stand ($language)",
    async (draft) => {
      const { core, files, checked, asked } = await checkedFilesCore(
        draft.facts,
        () => "supported",
      );
      const rulesFor = async (name: string, sentence: string) => {
        const [sentences, pages] = [asked.sentences.length, asked.how.length];
        const file = wordFile({ body: paragraph(sentence) });
        await checked(await writeSourceFile(files, `${name}.docx`, file));
        expect(asked.sentences.slice(sentences)).toEqual([sentence]);
        const how = asked.how.slice(pages).join("\n");
        return {
          joined: how.includes(JOINED),
          papers: how.includes(PAPERS),
          year: how.includes(YEAR),
        };
      };
      expect(await rulesFor("Plain", draft.plain)).toEqual({
        joined: false,
        papers: false,
        year: false,
      });
      expect(await rulesFor("Joined", draft.joined)).toEqual({
        joined: true,
        papers: false,
        year: false,
      });
      expect(await rulesFor("Named", draft.named)).toEqual({
        joined: false,
        papers: true,
        year: true,
      });
      await core.close();
    },
    60_000,
  );
});
