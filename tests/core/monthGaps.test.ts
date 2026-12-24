/**
 * A year's folder with a month missing: the others add to less than the year, so a true figure of
 * it looks wrong beside them. The page names the month, and no result rests on the sum (#5122).
 */
import type { JSONContent } from "@tiptap/core";
import { beforeAll, describe, expect, it } from "vitest";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import type { AnalysisJob } from "../../src/shared/analysis";
import { buildAgentShim } from "../helpers/agents";
import { grouped, monthFile, sumOf, wordOf, yearFiles, yearNames } from "../helpers/annualReports";
import { givenFor } from "../helpers/givenPassages";
import { note } from "../helpers/minds";
import { figuresOf, type MonthlyLanguage, monthlyWorkbook } from "../helpers/monthlyReports";
import { checkOnOwnAi } from "../helpers/ownCheckAnswers";
import { type Agent, called, type Given } from "../helpers/ownRunShared";

type Files = Record<string, Buffer>;
const without = (files: Files, language: MonthlyLanguage, ...months: number[]): Files => {
  const gone = new Set(months.map((month) => monthFile(language, month)));
  return Object.fromEntries(Object.entries(files).filter(([name]) => !gone.has(name)));
};
const GAP = /^(?:No workbook like these|\d{4}-\d\d: ".+" is there but).+$/gmu;
const north = (months?: [number, number]) => grouped(sumOf("en", "regions", 0, 1, months));

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

/** What the pages of a report of `lines` say of months that are missing. */
async function gapsTold(files: Files, name: string, lines: readonly string[]) {
  const told = new Set<string>();
  await givenFor({ ...files, [name]: wordOf(lines) }, name, ({ how }) => {
    for (const [line] of how.matchAll(GAP)) told.add(line);
  });
  return [...told];
}

describe("what a page says of a missing month", () => {
  // protects=a year's figure is told apart from what eleven workbooks add to; fails_when=a month missing inside the year or at its end isn't named, or one that is there is
  it.each(["en", "zh-CN"] as const)(
    "names each month of the year without a workbook (%s)",
    async (language) => {
      const line =
        language === "en"
          ? `Revenue in the North was ${north()} euros in 2026.`
          : "2026年华北区全年收入为4,934,190元。";
      const files = without(yearFiles(language), language, 8, 11, 12);
      const title = yearNames[language].now.replace(".docx", "");
      expect(await gapsTold(files, yearNames[language].now, [title, line])).toEqual([
        "No workbook like these is there for 2026-08, 2026-11, 2026-12.",
      ]);
    },
    120_000,
  );

  // protects=a half that has its months, and a year up to now, are judged as before; fails_when=a month outside the half is named, or those still to come are missing from a year so far
  it("names none for a half that is whole or for the months still to come", async () => {
    const report = (line: string, ...gone: number[]) =>
      gapsTold(without(yearFiles("en"), "en", ...gone), "Report.docx", [
        "Annual report 2026",
        line,
      ]);
    const half = `In H1 the North brought in ${north([1, 6])} euros.`;
    const soFar = `Year to date the North has brought in ${north([1, 10])} euros.`;
    expect(await report(half, 8)).toEqual([]);
    expect(await report(soFar, 11, 12)).toEqual([]);
    expect(await report(soFar, 8, 11, 12)).toEqual([
      "No workbook like these is there for 2026-08.",
    ]);
  }, 120_000);

  // protects=a report for November isn't held to December's workbook, and is to its own; fails_when=the year it speaks of needs a month after it, or its own month's file can be missing unsaid
  it("counts a month's report up to its own month", async () => {
    const report = (...gone: number[]) =>
      gapsTold(without(yearFiles("en"), "en", ...gone), "Report November 2026.docx", [
        "Monthly report November 2026",
        `Year to date the North has brought in ${north([1, 11])} euros.`,
      ]);
    expect(await report(12)).toEqual([]);
    expect(await report(11, 12)).toEqual(["No workbook like these is there for 2026-11."]);
  }, 120_000);

  // protects=the User learns their file is there and broken, not that it is missing; fails_when=a workbook that can't be read is said not to be there
  it("says a month's workbook is there but could not be read", async () => {
    const files = { ...yearFiles("en"), [monthFile("en", 8)]: Buffer.from("not a workbook") };
    expect(
      await gapsTold(files, "Report.docx", [
        "Annual report 2026",
        `Revenue in the North was ${north()} euros in 2026.`,
      ]),
    ).toEqual(['2026-08: "Sales August 2026" is there but could not be read.']);
  }, 120_000);
});

/** The North's row of `month`, with the handle of its sentence. */
async function rowOf(agent: Agent, given: Given, month: number) {
  const name = monthFile("en", month).replace(".xlsx", "");
  const id = new RegExp(`"${name}" \\(documentId ([\\w-]+)\\)`).exec(given.how ?? "")?.[1];
  const { text } = await called(agent, "read_passages", { documentId: id, cited: true });
  const value = Number(figuresOf("en", month).regions[0]?.[1]);
  const row = new RegExp(`(\\[:[^\\]]+\\]) North\\\\t${value}\\\\t`).exec(text)?.[1];
  if (!row) throw new Error(`no handle for ${name}`);
  return { name: `m${month}`, value, cite: row };
}

/** The sum of the North's `months`, as an AI's own working gives it. */
async function sumOver(agent: Agent, given: Given, months: readonly number[]) {
  const inputs = [];
  for (const month of months) inputs.push(await rowOf(agent, given, month));
  const figure = grouped(inputs.reduce((sum, { value }) => sum + value, 0));
  return { inputs, expression: inputs.map(({ name }) => name).join(" + "), figure };
}

describe("a result that rests on some of a period's months", () => {
  const months = [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12];
  const files = {
    ...Object.fromEntries(months.map((m) => [monthFile("en", m), monthlyWorkbook("en", m)])),
    "Board pack.md": `The board was told that the East brought in ${grouped(sumOf("en", "regions", 2))} euros in 2026.`,
  };
  const TOTAL = `Revenue in the North was ${north()} euros in 2026.`;
  const HALF = `In H1 of 2026 the North brought in ${north([1, 6])} euros.`;
  const BEST = "In 2026 the best month for the North was November.";
  const STATED = `Revenue in the East was ${grouped(sumOf("en", "regions", 2))} euros in 2026.`;
  const list: JSONContent = {
    type: "bulletList",
    content: ["The year 2026.", TOTAL, HALF, BEST, STATED].map((text) => ({
      type: "listItem",
      content: [note(text)],
    })),
  };

  // protects=a true figure of the year is never marked wrong, or right, by eleven workbooks, while a Document that states it and a half that is whole still decide; fails_when=the sum over the others lands, the AI isn't told which month is missing, or the half or the stated figure is refused
  it("isn't taken, and the missing month is named", async () => {
    const said: string[] = [];
    const judged = new Set<string>();
    const { claims } = await checkOnOwnAi(
      list,
      async (agent, given) => {
        said.push(given.next ?? "");
        const results = [];
        for (const { n, text } of given.sentences ?? []) {
          const again = judged.has(text);
          judged.add(text);
          const missing = { n, verdict: "not found", explanation: "August 2026 has no workbook." };
          const [board] = (given.passages ?? []).filter(
            ({ document }) => document === "Board pack",
          );
          if (text === TOTAL) {
            const working = await sumOver(agent, given, months);
            const explanation = `The months add to ${working.figure} euros.`;
            results.push(again ? missing : { n, verdict: "contradicted", explanation, working });
          } else if (text === HALF) {
            const working = await sumOver(agent, given, [1, 2, 3, 4, 5, 6]);
            results.push({ n, verdict: "supported", working });
          } else if (text === BEST) {
            const { cite } = await rowOf(agent, given, 11);
            results.push(again ? missing : { n, verdict: "supported", cites: [cite] });
          } else if (text === STATED) {
            const cite = /\[:[^\]]+\]/.exec(board?.text ?? "")?.[0];
            results.push({ n, verdict: "supported", cites: [cite] });
          } else results.push({ n, verdict: "nothing to check" });
        }
        return results;
      },
      files,
      6,
    );
    const stateOf = (text: string) =>
      claims.find((claim) => claim.sentence.text === text)?.check.state ?? null;
    expect(said.join("\n").match(/There is no workbook to read for 2026-08,/gi)).toHaveLength(2);
    expect([TOTAL, HALF, BEST, STATED].map(stateOf)).toEqual([
      "unsupported",
      "supported",
      "unsupported",
      "supported",
    ]);
  }, 120_000);

  // protects=one run over the months there are backs the half that has all of its, on those six sheets alone, and not the year; fails_when=a shared run holds the half to the month missing, or its card shows sheets it didn't use
  it("tells the half from the year in one run over eleven months", async () => {
    const northOf = (names: readonly string[], job: AnalysisJob) =>
      job.inputs.reduce(
        (sum, each) =>
          each.kind === "table" && names.includes(each.name)
            ? sum + Number(each.rows.find(([region]) => region === "North")?.[1] ?? 0)
            : sum,
        0,
      );
    const analysisRuntime = createFakeAnalysisRuntime({
      answer: (job) => ({
        output: {
          results: (JSON.parse(job.code) as { name: string; of: string[] }[]).map(
            ({ name, of }) => ({
              kind: "figure" as const,
              name,
              label: name,
              unit: null,
              value: northOf(of, job),
              inputs: of,
            }),
          ),
        },
      }),
    });
    const all = months.map((month) => `m${month}`);
    let run: string | undefined;
    const { claims } = await checkOnOwnAi(
      list,
      async (agent, given) => {
        if (!run) {
          const inputs = months.map((month) => ({
            name: `m${month}`,
            documentId: new RegExp(
              `"${monthFile("en", month).replace(".xlsx", "")}" \\(documentId ([\\w-]+)\\)`,
            ).exec(given.how ?? "")?.[1],
          }));
          const code = JSON.stringify([
            { name: "year", of: all },
            { name: "half", of: all.slice(0, 6) },
          ]);
          const made = await called(agent, "run_analysis", { title: "North", inputs, code });
          run = (made.given as { id?: string }).id;
        }
        return (given.sentences ?? []).map(({ n, text }) =>
          text === TOTAL
            ? { n, verdict: "contradicted", explanation: "The sum is lower.", run, figure: "year" }
            : text === HALF
              ? { n, verdict: "supported", run, figure: "half" }
              : { n, verdict: "nothing to check" },
        );
      },
      files,
      3,
      analysisRuntime,
    );
    const checkOf = (text: string) => claims.find((claim) => claim.sentence.text === text)?.check;
    expect(checkOf(TOTAL)?.state ?? null).not.toBe("contradicted");
    const half = checkOf(HALF);
    expect(half?.state).toBe("supported");
    const { parts } = half as unknown as { parts: { evidence: { documentName: string }[] }[] };
    expect(parts[0]?.evidence.map((each) => each.documentName)).toEqual(
      months.slice(0, 6).map((month) => monthFile("en", month).replace(".xlsx", "")),
    );
  }, 120_000);
});
