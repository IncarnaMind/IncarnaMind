/**
 * A clause added near the top of a Word file gives every clause after it another number (#5023).
 * Their words are the same, so their results stay, and so do the quotes that rest on them.
 */
import { beforeAll, expect, test } from "vitest";
import { quoteAsIn } from "../../src/core/answers/quoteAsIn";
import { quoteInUnits } from "../../src/shared/locations";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore, resultsIn } from "../helpers/checkedFiles";
import { addAndProcess, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { clause, numberedWord } from "../helpers/numberedWord";

beforeAll(buildAgentShim, 60_000);

const REPORTS = [
  {
    language: "en",
    list: 1,
    names: ["Harbour report", "Harbour report v2"],
    facts: "Berths, lamps, crews, fees, tides and bicycles of the harbour.",
    clauses: [
      ["Berths", "The harbour has 14 berths and a slipway on its north side."],
      ["Lamps", "Its lamps were changed for new ones in the spring of 2025."],
      ["Crews", "Two crews work the pilot boats by day and one crew works at night."],
      ["Tides", "The tide gauge by the lock is read each morning at six."],
    ],
    added: ["Bicycles", "Bicycles are left at the gate in summer."],
  },
  {
    language: "zh-CN",
    list: 2,
    names: ["港口报告", "港口报告 修订稿"],
    facts: "港口的泊位、灯具、班组、潮汐和自行车。",
    clauses: [
      ["泊位", "港口共有十四个泊位，北侧还有一条滑道。"],
      ["灯具", "港口的灯具在2025年春天全部更换为新灯。"],
      ["班组", "引航船白天由两个班组值守，夜间由一个班组值守。"],
      ["潮汐", "船闸旁的潮位计每天早上六点读数一次。"],
    ],
    added: ["自行车", "夏季自行车停放在大门旁。"],
  },
] as const;

const wordOf = (list: number, clauses: readonly (readonly [string, string])[]) =>
  numberedWord(
    clauses.flatMap(([heading, text]) => [
      clause(heading, list, 0, "Heading1"),
      clause(text, list, 1),
    ]),
  );

// protects=a new version of a checked Word file whose clauses only have other numbers keeps their results, and only the added clause is asked about; fails_when=a clause's number is part of what its result was judged with
test.each(REPORTS)(
  "a checked file with one clause added is asked about that clause alone ($language)",
  async ({ list, names, facts, clauses, added }) => {
    const { core, files, checked, press, asked } = await checkedFilesCore(facts, () => "supported");
    const [name, corrected] = names;
    const path = await writeSourceFile(files, `${name}.docx`, wordOf(list, clauses));
    const { document } = await checked(path);
    const later = [clauses[0], added, ...clauses.slice(1)];
    const [draft] = await addAndProcess(core, [
      await writeSourceFile(files, `${corrected}.docx`, wordOf(list, later)),
    ]);
    if (!draft) throw new Error("The draft wasn't added.");
    expect((await core.olderVersionOf(draft.id))?.id).toBe(document.id);
    await core.makeNewVersion({ documentId: document.id, addedId: draft.id });
    await waitForProcessing(core, [document.id]);
    asked.sentences.length = 0;
    await press({ kind: "file", documentId: document.id });
    expect(asked.sentences).toEqual([...added]);
    const check = await connectToFileCheck(core, document.id);
    await check.settled();
    expect(resultsIn(check).map(({ sentence }) => sentence)).toEqual(later.flat());
    core.close();
  },
  60_000,
);

// protects=what an AI is given to cite a clause by is its words, whose quote is found once the clause has another number; fails_when=a heading's "1." has a handle of its own, or a handle's quote holds the number
test.each(REPORTS)(
  "a clause is given to an AI with its number before the words it is cited by ($language)",
  async ({ list, facts, clauses, added }) => {
    const { core, files, checked, coast, asked } = await checkedFilesCore(facts, () => "supported");
    const [contract] = await addAndProcess(core, [
      await writeSourceFile(files, "Contract.docx", wordOf(list, clauses)),
    ]);
    if (!contract) throw new Error("The contract wasn't added.");
    await core.assignDocumentGroup(contract.id, coast.id);
    await checked(await writeSourceFile(files, "Report.docx", wordOf(list, [clauses[1], added])));
    const given = asked.passages.find((text) => text.includes(clauses[1][1])) ?? "";
    const [numbers, words] =
      list === 1 ? [["2.", "2.1"], clauses[1]] : [["第二条", "（一）"], clauses[1]];
    const lines = given.split("\n").filter((line) => words.some((each) => line.endsWith(each)));
    expect(
      lines.map((line) => line.replace(/\[[^\]]+\]/u, "[]").replaceAll("\u2005", " ")),
    ).toEqual(words.map((each, at) => `${numbers[at]} [] ${each}`));
    core.close();
  },
  60_000,
);

test("a quote across two clauses holds its numbers only when it gives them", () => {
  const unit = (text: string) => [{ page: 1, text, kind: "section" as const, label: null }];
  const now = unit("1.1\u2005Pay within 30 days.\n1.2\u2005Interest is 4% a year.");
  const later = unit("2.1\u2005Pay within 30 days.\n2.2\u2005Interest is 4% a year.");
  const words = quoteAsIn(now, "Pay within 30 days. Interest is 4%", {});
  expect(words).toBe("Pay within 30 days. Interest is 4%");
  expect(quoteInUnits(later, words)).not.toBeNull();
  const numbered = quoteAsIn(now, "Pay within 30 days. 1.2 Interest is 4%", {});
  expect(numbered).toBe("Pay within 30 days.\n1.2\u2005Interest is 4%");
  expect(quoteInUnits(later, numbered)).toBeNull();
});
