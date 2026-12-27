/**
 * A sentence that rests on a run opens the sheet its figure comes from, and quotes the rate, price
 * or count the figure was worked out with (#5093): six companies' sheets, read in one run, showed
 * the first company's sheet under every sentence.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  figuresFrom,
  landOnRuns,
  type RunFigure,
  type RunGives,
  restingOnMonths,
  type SentenceRun,
} from "../../src/core/agents/runSource";
import { createFakeAnalysisRuntime, type FakeAnswer } from "../../src/core/analysis/fake";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import type { AnalysisJob } from "../../src/shared/analysis";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, removeCreatedTitle } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";

interface Company {
  name: string;
  /** What the code calls its sheet. */
  input: string;
  rows: readonly [number, number];
  rate: string;
}

/** Each company's sales in dollars, and the rate its own policy converts them at. */
const COMPANIES: Record<"en" | "zh", readonly Company[]> = {
  en: [
    { name: "Larkspur", input: "s1", rows: [1_600_000, 2_000_000], rate: "7.21" },
    { name: "Bramble", input: "s2", rows: [900_000, 350_000], rate: "7.13" },
    { name: "Cobalt", input: "s3", rows: [410_000, 77_000], rate: "7.08" },
    { name: "Dunmore", input: "s4", rows: [2_300_000, 118_000], rate: "7.32" },
    { name: "Everly", input: "s5", rows: [640_000, 53_000], rate: "6.97" },
    { name: "Foxglove", input: "s6", rows: [1_010_000, 89_000], rate: "7.26" },
  ],
  zh: [
    { name: "云帆", input: "s1", rows: [1_600_000, 2_000_000], rate: "7.21" },
    { name: "青石", input: "s2", rows: [900_000, 350_000], rate: "7.13" },
    { name: "北辰", input: "s3", rows: [410_000, 77_000], rate: "7.08" },
    { name: "长河", input: "s4", rows: [2_300_000, 118_000], rate: "7.32" },
    { name: "松岭", input: "s5", rows: [640_000, 53_000], rate: "6.97" },
    { name: "海棠", input: "s6", rows: [1_010_000, 89_000], rate: "7.26" },
  ],
};
const grouped = (value: number) => String(value).replace(/\B(?=(\d{3})+$)/g, ",");
const total = ({ rows }: Company) => rows[0] + rows[1];
const inYuan = (company: Company) => Math.round(total(company) * Number(company.rate));

const WORDS = {
  en: {
    head: "Client,Sales in dollars",
    policy: ({ name, rate }: Company) => `${name} converts its dollar sales at ${rate} yuan.`,
    sentence: (each: Company) => `${each.name}'s sales come to ¥${grouped(inYuan(each))}.`,
    dollars: (each: Company) => `${each.name} sold $${grouped(total(each))} in all.`,
  },
  zh: {
    head: "客户,销售额（美元）",
    policy: ({ name, rate }: Company) => `${name}公司的美元销售额按 ${rate} 元折算。`,
    sentence: (each: Company) => `${each.name}公司的销售额折合 ¥${grouped(inYuan(each))}。`,
    dollars: (each: Company) => `${each.name}公司的销售额共 $${grouped(total(each))}。`,
  },
};

interface Gives {
  name: string;
  /** The inputs whose second column it adds up. */
  sum: string[];
  /** The input whose second column it takes away. */
  less?: string;
  times?: string;
  /** The code names the rows it came from, or the inputs. */
  named?: "rows" | "inputs";
}

/** Code as the stand-in for Python reads it: what each result adds up, and is multiplied by. */
const code = (...results: Gives[]) => JSON.stringify(results);

const added = (job: AnalysisJob, names: string[]) =>
  job.inputs
    .flatMap((each) => (each.kind === "table" && names.includes(each.name) ? each.rows : []))
    .reduce((all, row) => all + Number(row[1] ?? 0), 0);

const adds = (job: AnalysisJob): FakeAnswer => {
  const results = JSON.parse(job.code) as Gives[];
  return {
    output: {
      results: results.map(({ name, sum, less = "", times, named }) => ({
        kind: "figure" as const,
        name,
        label: name,
        unit: null,
        value: (added(job, sum) - added(job, [less])) * Number(times ?? 1),
        ...(named === "inputs" && { inputs: sum }),
        ...(named === "rows" && {
          of: { input: sum[0] ?? "", columns: ["Sales"], rows: [[2, 3]], count: 2, how: null },
        }),
      })),
      literals: results.flatMap(({ times }) =>
        times ? [{ text: times, value: Number(times), line: 1 }] : [],
      ),
    },
  };
};

interface Reported {
  marked: number;
  unconfirmed: number[];
  unreported: number[];
  how?: string;
}

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

/** The six companies' sheets and policies in one Folder, and the agent's Note of `sentences`. */
async function checking(
  language: "en" | "zh",
  write: (words: (typeof WORDS)["en"], companies: readonly Company[]) => string[],
) {
  const words = WORDS[language];
  const companies = COMPANIES[language];
  const { core } = await startAgentsCore(checkingModel({}), {
    analysisRuntime: createFakeAnalysisRuntime({ answer: adds }),
  });
  const folder = await createSourceFolder();
  const added = await addAndProcess(
    core,
    await Promise.all(
      companies.flatMap((each) => [
        writeSourceFile(
          folder,
          `${each.name} sales.csv`,
          `${words.head}\nA,${each.rows[0]}\nB,${each.rows[1]}`,
        ),
        writeSourceFile(
          folder,
          `${each.name} policy.md`,
          `# ${each.name}\n\n${words.policy(each)}`,
        ),
      ]),
    ),
  );
  const group = await core.createLibraryGroup({ name: "Clients", description: "" });
  for (const each of added) await core.assignDocumentGroup(each.id, group.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [group.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const call = async <T>(name: string, args: Record<string, unknown>) =>
    structured<T>(await agent.callTool({ name, arguments: args }));
  const sentences = write(words, companies);
  const { mindId } = await call<{ mindId: string }>("create_mind", {
    title: "Clients",
    markdown: sentences.join("\n\n"),
  });
  await removeCreatedTitle(core, mindId, "Clients");
  const given = await call<{ task: string; how: string; sentences: { n: number; text: string }[] }>(
    "check_mind_yourself",
    { mindId },
  );
  expect(given.sentences.map((each) => each.text)).toEqual(sentences);
  const documentOf = (name: string) =>
    added.find((each) => each.name.startsWith(name))?.id ?? `no ${name}`;
  const sheet = (company: Company) => ({
    name: company.input,
    documentId: documentOf(`${company.name} sales`),
  });
  let rounds = 0;
  return {
    companies,
    words,
    how: given.how,
    rounds: () => rounds,
    sheet,
    run: async (inputs: Company[], ...results: Gives[]) => {
      const { id } = await call<{ id: string | null }>("run_analysis", {
        title: "Sales",
        inputs: inputs.map(sheet),
        code: code(...results),
      });
      if (!id) throw new Error("Nothing ran.");
      return id;
    },
    /** The handle of the quote that states the company's rate. */
    rate: async (company: Company) => {
      const quote = words.policy(company);
      const { passages } = await call<{ passages: { passageId: string }[] }>("read_passages", {
        documentId: documentOf(`${company.name} policy`),
      });
      const { citations } = await call<{ citations: { cite: string | null }[] }>("cite", {
        citations: passages.slice(0, 1).map(({ passageId }) => ({ passageId, quote })),
      });
      return citations[0]?.cite ?? "no cite";
    },
    report: (results: Record<string, unknown>[]) => {
      rounds += 1;
      return call<Reported>("report_check", { mindId, task: given.task, results });
    },
    /** What each sentence's card cites, in order. */
    cards: async () => {
      const client = await connectToMind(core, mindId);
      await client.settled();
      return claimSpans(readMind(client), null).map(({ check }) => {
        const result = check as unknown as {
          verdict: string;
          evidence?: { documentName: string; quote: string } | null;
          parts?: { verdict: string; evidence: { documentName: string; quote: string }[] }[];
        };
        const [part] = result.parts ?? [];
        const cited = part?.evidence ?? (result.evidence ? [result.evidence] : []);
        return {
          verdict: part?.verdict ?? result.verdict,
          documents: cited.map((each) => each.documentName),
          quotes: cited.map((each) => each.quote),
        };
      });
    },
  };
}

const yuan = (company: Company): Gives => ({
  name: `${company.name} yuan`,
  sum: [company.input],
  times: company.rate,
});

describe("a sentence that rests on a run (#5093)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it.each(["en", "zh"] as const)(
    "opens its own sheet and quotes its own rate, in one round (%s)",
    async (language) => {
      const check = await checking(language, (words, all) => all.map(words.sentence));
      expect(check.how).toContain("a run that read more than one sheet backs one sentence");
      const results = await Promise.all(
        check.companies.map(async (each, at) => ({
          n: at + 1,
          verdict: "supported",
          run: await check.run([each], yuan(each)),
          cites: [await check.rate(each)],
        })),
      );
      expect(await check.report(results)).toMatchObject({ marked: 6, unconfirmed: [] });
      expect(await check.cards()).toEqual(
        check.companies.map((each) => ({
          verdict: "supported",
          documents: [`${each.name} sales`, `${each.name} policy`],
          quotes: [expect.any(String), check.words.policy(each)],
        })),
      );
    },
  );

  it.each(["en", "zh"] as const)(
    "is asked for once more when six share a run over six sheets (%s)",
    async (language) => {
      const check = await checking(language, (words, all) => all.map(words.dollars));
      const { companies } = check;
      const sums = companies.map((each) => ({ name: each.name, sum: [each.input] }));
      const all = await check.run([...companies], ...sums);
      const shared = companies.map((_, at) => ({ n: at + 1, verdict: "supported", run: all }));

      const first = await check.report(shared);
      expect(first).toMatchObject({ marked: 0, unreported: [1, 2, 3, 4, 5, 6] });
      expect(first.how?.match(/Give each its own run/g)).toHaveLength(1);
      expect(await check.cards()).toEqual([]);

      const own = await Promise.all(
        companies.map(async (each, at) => ({
          n: at + 1,
          verdict: "supported",
          run: await check.run([each], { name: each.name, sum: [each.input] }),
        })),
      );
      expect(await check.report(own)).toMatchObject({ marked: 6, unconfirmed: [] });
      expect((await check.cards()).map((each) => each.documents)).toEqual(
        companies.map((each) => [`${each.name} sales`]),
      );
      expect(check.rounds()).toBe(2);
    },
  );

  it("lands a second report on the same run, whose figures name no sheet", async () => {
    const check = await checking("en", (words, all) => all.slice(0, 3).map(words.dollars));
    const three = check.companies.slice(0, 3);
    const all = await check.run(
      three,
      ...three.map((each): Gives => ({ name: each.name, sum: [each.input] })),
    );
    const results = three.map((_, at) => ({ n: at + 1, verdict: "supported", run: all }));
    expect(await check.report(results)).toMatchObject({ marked: 0 });
    expect(await check.report(results)).toMatchObject({ marked: 3, unconfirmed: [] });
    const sales = three.map((each) => `${each.name} sales`);
    expect((await check.cards()).map((each) => each.documents)).toEqual([sales, sales, sales]);
  });

  it.each(["en", "zh"] as const)(
    "lets one run over sheets of one kind back each sentence whose figure names its own (%s)",
    async (language) => {
      const pair = (all: readonly Company[]) =>
        all.slice(0, 2).reduce((sum, each) => sum + total(each), 0);
      const check = await checking(language, (words, all) => [
        ...all.map(words.dollars),
        language === "en"
          ? `The first two sold $${grouped(pair(all))} together.`
          : `前两家共售出 $${grouped(pair(all))}。`,
      ]);
      const { companies } = check;
      const names = companies.map((each) => `${each.name} sales`);
      const run = await check.run(
        [...companies],
        ...companies.map((each): Gives => ({ name: each.name, sum: [each.input], named: "rows" })),
        { name: "both", sum: ["s1", "s2"], named: "inputs" },
      );
      const results = [...companies.map((each) => each.name), "both"].map((figure, at) => ({
        n: at + 1,
        verdict: "supported",
        run,
        ...(at > 0 && { figure }),
      }));
      expect(await check.report(results)).toMatchObject({ marked: 7, unconfirmed: [] });
      expect((await check.cards()).map((each) => each.documents)).toEqual([
        ...names.map((name) => [name]),
        names.slice(0, 2),
      ]);
      expect(check.rounds()).toBe(1);
    },
  );

  it.each(["en", "zh"] as const)(
    "asks once more where a sentence is given another's figure (%s)",
    async (language) => {
      const [first, second] = COMPANIES[language];
      if (!first || !second) throw new Error("No companies.");
      const swapped = { ...first, rows: second.rows };
      const check = await checking(language, (words) => [
        words.dollars(swapped),
        words.dollars(second),
      ]);
      const run = await check.run(
        [first, second],
        ...[first, second].map(
          (each): Gives => ({ name: each.name, sum: [each.input], named: "rows" }),
        ),
      );
      const results = [1, 2].map((n) => ({
        n,
        verdict: "supported",
        run,
        figure: second.name,
      }));
      const answer = await check.report(results);
      expect(answer).toMatchObject({ marked: 1, unreported: [1] });
      expect(answer.how).toContain(`the run also gives ${first.name} = `);
      const right = `$${grouped(total(first))}`;
      const change = { replace: `$${grouped(total(second))}`, with: right };
      const again = { n: 1, verdict: "contradicted", run, figure: first.name, change };
      expect(await check.report([{ ...again, explanation: right }])).toMatchObject({ marked: 1 });
      expect((await check.cards()).map((each) => [each.verdict, each.documents])).toEqual([
        ["contradicted", [`${first.name} sales`]],
        ["supported", [`${second.name} sales`]],
      ]);
    },
  );

  it("takes a run's figure as an input of a working", async () => {
    const [lark] = COMPANIES.en;
    if (!lark) throw new Error("No company.");
    const check = await checking("en", (words) => [words.sentence(lark), words.dollars(lark)]);
    const run = await check.run([lark], { name: "dollars", sum: [lark.input] });
    const rate = await check.rate(lark);
    const worked = (value: number) => ({
      n: 1,
      verdict: "supported",
      working: {
        inputs: [
          { name: "dollars", value, cite: run },
          { name: "rate", value: Number(lark.rate), cite: rate },
        ],
        expression: "dollars * rate",
        figure: `¥${grouped(inYuan(lark))}`,
      },
    });
    const wrong = await check.report([worked(3_700_000)]);
    expect(wrong).toMatchObject({ marked: 0 });
    expect(wrong.how).toContain(`${run} doesn't give 3700000`);
    // Rounded, it would go on into the working as another number.
    expect((await check.report([worked(4_000_000)])).how).toContain(`${run} doesn't give 4000000`);
    expect(await check.report([worked(total(lark))])).toMatchObject({ marked: 1, unconfirmed: [] });
    expect((await check.cards())[0]).toMatchObject({
      verdict: "supported",
      documents: ["Larkspur sales", "Larkspur policy"],
    });
  });

  // protects=a working takes a figure from a run over several clients' sheets only with the sheet it is of; fails_when=its card opens the first client's sheet, as a shared run's did (#5093)
  it("takes a working's figure from a run over several sheets only where its own is named", async () => {
    const check = await checking("en", (words, all) => all.slice(1, 2).map(words.dollars));
    const [lark, bramble] = check.companies;
    if (!lark || !bramble) throw new Error("No companies.");
    const report = async (named?: "inputs") => {
      const run = await check.run(
        [lark, bramble],
        ...[lark, bramble].map(
          (each): Gives => ({ name: each.name, sum: [each.input], ...(named && { named }) }),
        ),
      );
      return check.report([
        {
          n: 1,
          verdict: "supported",
          working: {
            inputs: [{ name: "sold", value: total(bramble), cite: run }],
            expression: "sold * 1",
            figure: `$${grouped(total(bramble))}`,
          },
        },
      ]);
    };
    const loose = await report();
    expect(loose).toMatchObject({ marked: 0 });
    expect(loose.how).toContain("read more than one sheet and doesn't say which");
    expect(await report("inputs")).toMatchObject({ marked: 1 });
    expect((await check.cards()).map((each) => each.documents)).toEqual([["Bramble sales"]]);
  });

  // protects=a rate the run's own code writes keeps its source on the card of a working that takes the run's figure; fails_when=the rate passes without a quote, or its Document isn't among the sources
  it("keeps the quote of a rate its run wrote", async () => {
    const [lark] = COMPANIES.en;
    if (!lark) throw new Error("No company.");
    const check = await checking("en", (words) => [words.sentence(lark)]);
    const result = {
      n: 1,
      verdict: "supported",
      working: {
        inputs: [{ name: "yuan", value: inYuan(lark), cite: await check.run([lark], yuan(lark)) }],
        expression: "yuan * 1",
        figure: `¥${grouped(inYuan(lark))}`,
      },
    };
    const bare = await check.report([result]);
    expect(bare).toMatchObject({ marked: 0 });
    expect(bare.how).toContain("the run's code writes 7.21 itself");
    const cites = [await check.rate(lark)];
    expect(await check.report([{ ...result, cites }])).toMatchObject({ marked: 1 });
    expect((await check.cards())[0]?.documents).toEqual(["Larkspur sales", "Larkspur policy"]);
  });

  it.each(["supported", "contradicted"])(
    "is asked for once more when its run stops at a sum the figure is worked out from (%s)",
    async (verdict) => {
      const [lark] = COMPANIES.en;
      if (!lark) throw new Error("No company.");
      const wrong = "Larkspur's sales come to ¥25,560,000.";
      const right = `¥${grouped(inYuan(lark))}`;
      const contradicted = verdict === "contradicted";
      const check = await checking("en", (words) => [contradicted ? wrong : words.sentence(lark)]);
      const said = contradicted
        ? {
            explanation: `The rows add to $3,600,000, which is ${right}.`,
            change: { replace: "¥25,560,000", with: right },
          }
        : {};
      const sum = await check.run([lark], { name: "dollars", sum: [lark.input] });
      const first = await check.report([{ n: 1, verdict, run: sum, ...said }]);
      expect(first).toMatchObject({ marked: 0, unreported: [1] });
      expect(first.how).toContain(`the run doesn’t give ${right}`);

      const run = await check.run([lark], yuan(lark));
      const cites = [await check.rate(lark)];
      expect(await check.report([{ n: 1, verdict, run, cites, ...said }])).toMatchObject({
        marked: 1,
        unconfirmed: [],
      });
      expect(await check.cards()).toMatchObject([
        { verdict, documents: ["Larkspur sales", "Larkspur policy"] },
      ]);
      expect(check.rounds()).toBe(2);
    },
  );

  it("shares a run over one sheet with another sentence, whose rate alone is cited", async () => {
    const [lark] = COMPANIES.en;
    if (!lark) throw new Error("No company.");
    const check = await checking("en", (words) => [words.dollars(lark), words.sentence(lark)]);
    const run = await check.run([lark], { name: "dollars", sum: [lark.input] }, yuan(lark));
    const cites = [await check.rate(lark)];
    expect(
      await check.report([
        { n: 1, verdict: "supported", run },
        { n: 2, verdict: "supported", run, cites },
      ]),
    ).toMatchObject({ marked: 2, unconfirmed: [] });
  });

  it("compares two sheets in one run, and ranks six by name", async () => {
    const both = "Larkspur sold $1,182,000 more than Dunmore.";
    const most = "Larkspur is the largest of the clients.";
    const check = await checking("en", () => [both, most]);
    const [lark, , , dunmore] = check.companies;
    if (!lark || !dunmore) throw new Error("No companies.");
    const sums = check.companies.map((each) => ({ name: each.name, sum: [each.input] }));
    const ranked = await check.run([...check.companies], ...sums);
    const compared = await check.run([lark, dunmore], {
      name: "more",
      sum: [lark.input],
      less: dunmore.input,
    });
    expect(
      await check.report([
        { n: 1, verdict: "supported", run: compared },
        { n: 2, verdict: "supported", run: ranked },
      ]),
    ).toMatchObject({ marked: 2, unconfirmed: [] });
    expect((await check.cards()).map((each) => each.documents)).toEqual([
      ["Larkspur sales", "Dunmore sales"],
      check.companies.map((each) => `${each.name} sales`),
    ]);
  });
});

describe("the figure a run gives, beside the sentence's (#5093)", () => {
  const figure = (label: string, value: number, sheets: string[] | null): RunFigure => ({
    name: label,
    label,
    value,
    shown: `${label} = ${value}`,
    sheets,
  });
  const gives = (values: number[], more: Partial<RunGives> = {}): RunGives => ({
    sheets: ["a"],
    oneKind: true,
    months: false,
    figures: values.map((value) => figure("Result", value, null)),
    others: [],
    printed: new Set(),
    ...more,
  });
  const supported = (sentence: string, given: RunGives) =>
    figuresFrom(given, `p\u00001\u0000${sentence}`, {
      verdict: "supported",
      otherwise: [],
      change: null,
      explanation: null,
      cited: [],
      alongside: [],
      onRun: 1,
    }).missing;

  it.each([
    ["£2.95 million in sales.", [2_950_000]],
    ["Sales were £2.95 million.", [2_950]],
    ["销售额为 295 万元。", [2_950_000]],
    ["Margin was 12.5%.", [0.12497]],
    ["The fee is £29.50.", [2_950]],
    ["More than 2,000 orders were late.", [2_950]],
    ["2.5 to 3 million visitors came.", [2_950_000]],
    ["In 2026 the largest customer was Larkspur.", [2_950]],
    ["2026年第三季度最大的客户是云帆。", [2_950]],
    ["三成订单迟到。", [0.3]],
    ["Of the 40 orders, 14 were late.", [14]],
  ])("lets %s pass", (sentence, values) => {
    expect(supported(sentence, gives(values, { others: [40] }))).toEqual([]);
  });

  it.each([
    ["Sales were ¥25,920,000.", [3_600_000], ["¥25,920,000"]],
    ["销售额折合 2,592 万元。", [3_600_000], ["2,592 万元"]],
    ["Margin was 12.5%.", [0.131], ["12.5%"]],
  ])("asks again for %s", (sentence, values, missing) => {
    expect(supported(sentence, gives(values))).toEqual(missing);
  });

  it("takes a figure of the run's table, or one it printed", () => {
    expect(supported("It came to 1,234.", gives([1], { others: [1_234] }))).toEqual([]);
    expect(supported("It came to 1,234.", gives([1], { printed: new Set(["1234"]) }))).toEqual([]);
  });

  const rested = (sentence: string, figure: string, ...figures: RunFigure[]) =>
    figuresFrom({ ...gives([]), figures }, `p\u00001\u0000${sentence}`, {
      verdict: "supported",
      otherwise: [],
      change: null,
      explanation: null,
      cited: [],
      alongside: [],
      onRun: 2,
      figure,
    });
  const north = figure("North 2026", 1_316, ["jan", "feb"]);
  const south = figure("South 2026", 980, ["jan", "feb"]);
  const before = figure("North 2025", 1_200, ["old"]);
  const best = figure("Best month", 162, ["feb"]);
  const february = figure("February sales", 162, ["feb"]);

  it.each([
    ["In 2026 North sold 980.", south, "North 2026 = 1316"],
    ["In 2026, North sold 1,200.", before, "North 2026 = 1316"],
    ["In 2026 North sold 1,316.", north, undefined],
    ["February had the highest sales, 162.", best, undefined],
    ["Our sales came to 980.", south, undefined],
  ])("tells whose figure %s is given", (sentence, given, own) => {
    expect(rested(sentence, given.name, north, south, before, best, february).mistaken?.own).toBe(
      own,
    );
  });

  it.each([
    ["In 2026 North sold 980.", north, "North 2026 = 1316"],
    ["In 2026 North sold 1,316 and South 980.", north, undefined],
    ["In 2026 North sold 1,316, after 1,200.", north, undefined],
  ])("tells a figure named beside another's number: %s", (sentence, given, own) => {
    expect(rested(sentence, given.name, north, south, before).mistaken?.own).toBe(own);
  });

  it("knows a sentence's sheets only where each of its figures names them", () => {
    const loose = figure("Growth", 0.08, null);
    const names = (sentence: string, given: string, ...figures: RunFigure[]) =>
      rested(sentence, given, ...figures).traced?.map((each) => each.name) ?? null;
    expect(names("North was ahead of South.", "North 2026", north, south)).toEqual(["North 2026"]);
    expect(names("North sold 1,316, up 8%.", "North 2026", north, loose)).toBeNull();
    expect(names("North sold 1,316 and South 980.", "North 2026", north, south)).toEqual([
      "North 2026",
      "South 2026",
    ]);
    expect(names("North led.", "", north, south)).toBeNull();
  });

  it("rests a figure of a run over months on every month, where its code names none", () => {
    const loose = figure("East 2026", 77, null);
    const sheets = ["jan", "feb"];
    const sheetsOf = (months: boolean) =>
      restingOnMonths({ ...gives([]), sheets, months, figures: [loose, best] }).figures.map(
        (each) => each.sheets,
      );
    expect(sheetsOf(true)).toEqual([sheets, ["feb"]]);
    expect(sheetsOf(false)).toEqual([null, ["feb"]]);
  });

  it("lets a run over sheets of different kinds back one sentence, whatever they name", () => {
    const land = (
      oneKind: boolean,
      more: { months?: boolean; mistaken?: SentenceRun["mistaken"] } = {},
    ) => {
      const { months = false, mistaken = null } = more;
      const backs = new Set<string>();
      const run = {
        worked: {
          ok: true as const,
          backing: { evidence: [], workedOut: "", versions: [], documentIds: [] },
        },
        gives: { ...gives([]), sheets: ["jan", "costs"], oneKind, months },
        backs,
        missing: [],
        sheet: null,
        traced: months ? null : [north],
        mistaken,
      };
      const results = [1, 2].map((n) => ({ n, verdict: "supported" as const }));
      const runs = new Map(results.map(({ n }) => [n, run]));
      return landOnRuns(
        {},
        results,
        runs,
        (n) => `line ${n}`,
        [],
        (key) => key,
      ).length;
    };
    expect([land(true), land(false), land(true, { months: true })]).toEqual([2, 0, 2]);
    const mistaken = { given: "South = 980", own: "North = 1316" };
    expect(land(true, { months: true, mistaken })).toBe(0);
  });
});
