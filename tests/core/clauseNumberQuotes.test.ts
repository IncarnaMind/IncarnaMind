/**
 * A clause's number is no Citation of the clause (#5125): "13." had a tag of its own, so a card
 * showed a bare number as what a sentence rests on, and IncarnaMind took it as proof.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { onlyListNumber } from "../../src/shared/listNumbers";
import { buildAgentShim } from "../helpers/agents";
import { checkOnOwnAi } from "../helpers/ownCheckAnswers";
import { called, citeOf } from "../helpers/ownRunShared";
import { paragraph, wordFile } from "../helpers/word";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

const contract = (...lines: string[]) =>
  wordFile({ body: lines.map((line) => paragraph(line)).join("") });

const EN = contract(
  "12. The Supplier packs the Products with care.",
  "13. The Buyer orders at least 1,200 pumps in each year.",
  "a. The Buyer may order more pumps at any time.",
);
const ZH = contract(
  "12. 供应商应妥善包装产品。",
  "13. 买方每年至少订购1,200台泵。",
  "（一）. 买方可随时增加订购数量。",
);

describe.each([
  [
    "en",
    EN,
    "The Buyer orders at least 1,200 pumps",
    "13. The Buyer orders at least 1,200 pumps in each year.",
  ],
  ["zh", ZH, "买方每年至少订购1,200台泵。", "13. 买方每年至少订购1,200台泵。"],
] as const)("a contract with typed numbers (%s)", (_language, file, sentence, clause) => {
  test("each clause has one tag, before its number, and its quote is the clause", async () => {
    let shown = "";
    const { claims, states } = await checkOnOwnAi(
      sentence,
      async (_agent, given) => {
        shown = (given.passages ?? []).map(({ text }) => text).join("\n");
        return (given.sentences ?? []).map(({ n }) => ({
          n,
          verdict: "supported",
          cites: [citeOf(shown, clause)],
        }));
      },
      { "Contract.docx": file },
    );
    expect(shown.match(/\[:\d+\.\d+[a-z]{2}\]/g)).toHaveLength(3);
    expect(shown).toMatch(/\[:[^\]]+\] 13\. (?!\[)/);
    expect(states).toEqual(["supported"]);
    expect(claims[0]?.check.evidence?.quote).toBe(clause);
  });

  test("a verdict that cites only the number marks nothing until it cites the clause", async () => {
    let told: string | undefined;
    const { pages, claims } = await checkOnOwnAi(
      sentence,
      async (agent, given) => {
        const [passage] = given.passages ?? [];
        const again = told !== undefined;
        told = JSON.stringify(given);
        const cited = await called(agent, "cite", {
          citations: [{ passageId: passage?.passageId, quote: again ? clause : "13." }],
        });
        const [{ cite }] = (cited.given as { citations: { cite: string }[] }).citations as [
          { cite: string },
        ];
        return (given.sentences ?? []).map(({ n }) => ({ n, verdict: "supported", cites: [cite] }));
      },
      { "Contract.docx": file },
    );
    expect(pages).toHaveLength(2);
    expect(told).toContain("Citations aren’t known");
    expect(claims.map(({ check }) => [check.state, check.evidence?.quote])).toEqual([
      ["supported", clause],
    ]);
  });
});

test("a number beside the clause it stands before is left out of what a card shows", async () => {
  const { claims } = await checkOnOwnAi(
    "The Buyer orders at least 12,000 pumps in each year.",
    async (agent, given) => {
      const [passage] = given.passages ?? [];
      const cited = await called(agent, "cite", {
        citations: [{ passageId: passage?.passageId, quote: "13." }],
      });
      const number = (cited.given as { citations: { cite: string }[] }).citations[0]?.cite;
      const cite = citeOf(passage?.text ?? "", "The Buyer orders");
      return (given.sentences ?? []).map(({ n }) => ({
        n,
        verdict: "contradicted",
        cites: [number, cite],
        explanation: "The contract says 1,200.",
      }));
    },
    { "Contract.docx": EN },
  );
  expect(claims[0]?.check.state).toBe("contradicted");
  expect(JSON.stringify(claims[0]?.check)).not.toContain('"quote":"13."');
});

describe("what is only a number, a letter or a bullet", () => {
  test.each([
    "13.",
    "2.3.",
    "(a)",
    "a)",
    "iv.",
    "①",
    "•",
    "一、",
    "（一）",
    "第三条",
    "Clause 13.",
  ])("%s", (text) => expect(onlyListNumber(text)).toBe(true));
  test.each([
    "13",
    "1,200",
    "7%",
    "(13)",
    "$5.",
    "A",
    "Yes.",
    "是",
    "第三条 交货",
    "13. The Buyer",
  ])("not %s", (text) => expect(onlyListNumber(text)).toBe(false));
});
