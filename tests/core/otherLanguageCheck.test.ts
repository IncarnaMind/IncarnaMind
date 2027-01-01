/**
 * A call that changes language halfway (#5036): a search finds only the language it is in, so an
 * English note on something said in the Chinese half came back "not found". A check says which
 * languages its Documents are in, and a "not found" waits once for a search in each of them.
 */
import { beforeAll, describe, expect, test } from "vitest";
import {
  createOtherLanguageSearch,
  otherFiguresIn,
  searchesIn,
} from "../../src/core/agents/otherLanguageSearch";
import { figuresAreIn } from "../../src/core/answers/checks/foreignQuoteSays";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { checkOnOwnAi, type Judge } from "../helpers/ownCheckAnswers";
import {
  type Agent,
  called,
  citeOf,
  type Given,
  mindIdOf,
  pagedRulesRunner,
  reportPage,
} from "../helpers/ownRunShared";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

const DEPOTS = ["Aldermoor", "Birkfield", "Castlewick", "Dunmere", "Eastbrook", "Farrowdale"];
const DEPOTS_ZH = ["格伦海斯", "霍姆伯里", "因弗利特", "金斯马什", "兰索恩", "米尔黑文"];
const MANAGER_ZH = "兰索恩站的站长希望培训不要放在装货时间。";
const CALL = [
  ...DEPOTS.map(
    (depot, at) =>
      `The next one is ${depot}. How many vehicles are there? There are ${at + 9} vehicles at ${depot} and the loading starts at five in the morning. We can sort the gates before the vehicles arrive, so the queue at ${depot} should be shorter than it is now.`,
  ),
  ...DEPOTS_ZH.map(
    (depot, at) =>
      `下一个是${depot}站，那边有多少辆车？${depot}站有 ${at + 9} 辆车，早上五点开始装货。RouteDesk 可以在车到之前就分好装卸口，${depot}站的排队时间应该会缩短。${depot}站的站长希望培训不要放在装货时间。`,
  ),
].join("\n\n");

const SAID_IN_CHINESE = "The Langthorne manager asked for no training during loading.";
const NEVER_SAID = "The Langthorne manager asked for a second loading dock.";

const check = (
  sentence: string,
  judge: Judge,
  files: Record<string, string> = { "Call.md": CALL },
  pagesARun?: number,
) => checkOnOwnAi(sentence, judge, files, pagesARun);

const notFound = async (_agent: Agent, given: Given) =>
  (given.sentences ?? []).map(({ n }) => ({ n, verdict: "not found", explanation: "None says." }));

test("an English note on what was said in Chinese is found once it is searched for in Chinese", async () => {
  let told = "";
  let pagesSeen = 0;
  const { pages, how, states } = await check(SAID_IN_CHINESE, async (agent, given) => {
    const [sentence] = given.sentences ?? [];
    if (!sentence) return [];
    if (pagesSeen++ === 0) return notFound(agent, given);
    told = JSON.stringify(given);
    const found = await called(agent, "search", {
      query: "兰索恩站 站长 培训 装货时间",
      cited: true,
    });
    const cite = (found.given.passages ?? [])
      .map(({ text }) => citeOf(text, MANAGER_ZH))
      .find(Boolean);
    return [{ n: sentence.n, verdict: "supported", cites: [cite] }];
  });
  expect(pages).toHaveLength(2);
  expect(how[0]).toContain("The Documents are in Chinese and English");
  expect(told).toContain("Documents here are also in Chinese");
  expect(states).toEqual(["supported"]);
});

test("a second “not found” stands, and one searched for in both is never asked again", async () => {
  const twice = await check(NEVER_SAID, notFound);
  expect(twice.pages).toHaveLength(2);
  expect(twice.states).toEqual(["unsupported"]);
  const searched = await check(NEVER_SAID, async (agent, given) => {
    await called(agent, "search", { query: "兰索恩站 第二个装卸口" });
    return notFound(agent, given);
  });
  expect(searched.pages).toHaveLength(1);
  expect(searched.states).toEqual(["unsupported"]);
});

test("a search by its own translated phrases isn't a search in that language", async () => {
  let told = "";
  const { pages, how } = await check(NEVER_SAID, async (agent, given) => {
    told = JSON.stringify(given);
    await called(agent, "search", { phrases: ["第二个装卸口"] });
    return notFound(agent, given);
  });
  expect(pages).toHaveLength(2);
  expect(how[0]).toContain("with `query` and several words for the same thing, not with `phrases`");
  expect(told).toContain("search with query, giving several words in Chinese");
});

test("a run that takes over from one that gave up isn't asked for the same sentence again", async () => {
  const { pages, states } = await check(NEVER_SAID, notFound, { "Call.md": CALL }, 1);
  expect(pages).toHaveLength(2);
  expect(states).toEqual(["unsupported"]);
});

test("Documents in one language say nothing of it, and a “not found” stands at once", async () => {
  const { pages, how } = await check(NEVER_SAID, notFound, {
    "Call.md": CALL.slice(0, CALL.indexOf("下一个")),
  });
  expect(pages).toHaveLength(1);
  expect(how[0]).not.toContain("The Documents are in");
  expect(how[0]).not.toContain("what the quote states");
});

test.each([
  ["English", "兰索恩站的站长要求增加第二个装卸口。", 0, "下一个", "second loading dock"],
  ["Chinese", NEVER_SAID, "下一个", undefined, "兰索恩站 第二个装卸口"],
] as const)(
  "Documents all in %s, and a note in the other language, are searched in theirs",
  async (language, sentence, from, to, query) => {
    const place = (at: string | 0 | undefined) => (typeof at === "string" ? CALL.indexOf(at) : at);
    const files = { "Call.md": CALL.slice(place(from), place(to)) };
    const unsearched = await check(sentence, notFound, files);
    expect(unsearched.how[0]).toContain(`The Documents are in ${language}, and a search finds`);
    expect(unsearched.pages).toHaveLength(2);
    expect(unsearched.states).toEqual(["unsupported"]);
    const searched = await check(
      sentence,
      async (agent, given) => {
        await called(agent, "search", { query });
        return notFound(agent, given);
      },
      files,
    );
    expect(searched.pages).toHaveLength(1);
  },
);

const SAYS_ZH = "报告写明，销售额为12.4亿美元。";
const REPORT_EN = `${CALL.slice(0, CALL.indexOf("下一个"))}\n\nSales came to $1.24 billion.`;

test.each([
  ["in the sentence's language is kept", SAYS_ZH],
  ["left out leaves the mark as it is", undefined],
  [
    "in the quote's language is not asked for again",
    "The report gives $1.24 billion for the year.",
  ],
])("what a supported sentence's foreign quote states, %s", async (_name, explanation) => {
  const { pages, how, claims, states } = await check(
    "集团收入为12.4亿美元。",
    async (_agent, given) =>
      (given.sentences ?? []).map(({ n }) => ({
        n,
        verdict: "supported",
        cites: [
          (given.passages ?? [])
            .map(({ text }) => citeOf(text, "Sales came to $1.24 billion."))
            .find(Boolean),
        ],
        ...(explanation && { explanation }),
      })),
    { "Report.md": REPORT_EN },
  );
  expect(how[0]).toContain("in the sentence's own language, that says what the quote states");
  expect(pages).toHaveLength(1);
  expect(states).toEqual(["supported"]);
  expect(claims[0]?.check.says ?? null).toBe(explanation ?? null);
});

test("words on a foreign quote with a figure neither it nor the sentence has are left out", async () => {
  const { pages, claims, states } = await check(
    "集团收入为12.4亿美元。",
    async (_agent, given) =>
      (given.sentences ?? []).map(({ n }) => ({
        n,
        verdict: "supported",
        cites: [
          (given.passages ?? [])
            .map(({ text }) => citeOf(text, "Sales came to $1.24 billion."))
            .find(Boolean),
        ],
        explanation: "报告称收入为1.24亿美元的10倍，即12.4亿美元（1.24 billion）。",
      })),
    { "Report.md": REPORT_EN },
  );
  expect(pages).toHaveLength(1);
  expect(states).toEqual(["supported"]);
  expect(claims[0]?.check.says ?? null).toBeNull();
});

test.each([
  ["报告写明，第三季度订单为356百万美元。", "Orders peaked in Q3 FY2026, at $356 million.", true],
  ["报告写明，订单最高为3.56亿美元（$356 million）。", "Orders peaked at $356 million.", true],
  ["数据表写明，收入为412,600千美元。", "Marine pumps | 398,200 | 412,600", true],
  ["The contract caps it at EUR 2.5 million.", "赔偿责任总额以250万欧元为上限。", true],
  ["五分之一的员工为兼职（20%）。", "20% of employees work part time.", true],
  [
    "协议自2026年6月5日起生效，为期36个月。",
    "It starts on 05/06/2026 and runs for 36 months.",
    true,
  ],
  ["报告写明，出货量为3,200万台。", "The group shipped 3.2 million units.", false],
])("%s has the figures of its quote: %s, %s", (says, quote, same) => {
  const sentence = "船用泵收入为4.126亿美元。";
  expect(figuresAreIn(says, [quote, sentence])).toBe(same);
});

test("an amount written the other language's way brings its Passage with the sentence", async () => {
  const shown = async (sentence: string, said: string, filler: string[]) => {
    let passages = "";
    await check(
      sentence,
      async (agent, given) => {
        passages ||= JSON.stringify(given.passages);
        return notFound(agent, given);
      },
      { "Report.md": [...filler, said, ...filler].join("\n\n"), "Other.md": filler.join("\n\n") },
    );
    return passages;
  };
  expect(
    await shown(
      "集团收入为12.4亿美元。",
      "Sales came to $1.24 billion.",
      DEPOTS.map(
        (depot) => `${depot} opened a new gate and hired twelve drivers for the new year.`,
      ),
    ),
  ).toContain("1.24 billion");
  expect(
    await shown(
      "The office move cost EUR 45,000.",
      "办事处搬迁花费4.5万欧元。",
      DEPOTS_ZH.map((depot) => `${depot}站新开了一个门，又招了十二名司机。`),
    ),
  ).toContain("4.5万");
});

test("a report held back until a workbook's sheets are read doesn't use up the asking", async () => {
  const workbook = new WorkbookBuilder();
  const about = workbook.sheet("About");
  for (let row = 1; row <= 400; row += 1) {
    about.text(`A${row}`, `Assumption ${row}: figures are vehicles counted at the gate at five.`);
  }
  const depots = workbook.sheet("Depots").text("A1", "Depot").text("B1", "Vehicles");
  depots.text("A2", "Langthorne").number("B2", 77);

  const answers: string[][] = [];
  const { adapter: ownAi } = pagedRulesRunner(async (agent, request) => {
    const mindId = mindIdOf(request);
    const page = (await called(agent, "check_mind_yourself", { mindId })).given;
    const results = await notFound(agent, page);
    const report = { mindId, task: page.task, results };
    const early = await called(agent, "report_check", report);
    const told = await reportPage(agent, mindId, page, results);
    const again = await called(agent, "report_check", report);
    answers.push([early.text, told.text, again.text]);
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(checkingModel({}, []), { ownAi }, { modelSetUp: false });
  const files = await createSourceFolder();
  const [call, model] = await addAndProcess(core, [
    await writeSourceFile(files, "Call.md", CALL),
    await writeSourceFile(files, "Depots.xlsx", workbook.xlsx()),
  ]);
  if (!call || !model) throw new Error("The files weren't added.");
  const folder = await core.createLibraryGroup({ name: "Rollout", description: "" });
  for (const { id } of [call, model]) await core.assignDocumentGroup(id, folder.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  const ended = new Promise((resolve) => core.on("agents.ownCheck", resolve));
  await core.checkItem({ item: { kind: "file", documentId: model.id } });
  await ended;
  const [early, told, again] = answers[0] ?? [];
  expect(early).toContain("Read the remaining workbook sheet parts");
  expect(told).toContain("Documents here are also in Chinese");
  expect(again).not.toContain("Documents here are also in Chinese");
});

describe("an amount as another language writes it", () => {
  test.each([
    [
      "收入为12.4亿美元，增长8%。",
      "English",
      "1.24 billion 1,240,000 1240000 124,000 124000 1,240 1240",
    ],
    ["搬迁花费4.5万欧元。", "English", "45k 45,000 45000"],
    ["Net debt was $86.5 million.", "Chinese", "8,650万 8650万 86,500 86500 8,650 8650 86.5"],
    [
      "Sales came to $1.24 billion.",
      "Japanese",
      "12.4億 1,240,000 1240000 124,000 124000 1,240 1240",
    ],
    ["员工共6,480名，利润率11.2%。", "English", ""],
    ["协议适用丹麦法律。", "English", ""],
  ])("%s in %s", (text, language, forms) => {
    expect(otherFiguresIn([{ language, documents: 1 }])(text)).toBe(forms);
  });

  test("a sentence in the Documents' own language, or with no words, has none", () => {
    const inEnglish = otherFiguresIn([{ language: "English", documents: 1 }]);
    expect(inEnglish("Sales came to $1.24 billion.")).toBe("");
    expect(inEnglish("1,240,000")).toBe("");
  });
});

describe("which language a few words look in", () => {
  test.each([
    ["培训 装货时间", "Chinese", true],
    ["RouteDesk 培训", "English", false],
    ["Langthorne training", "English", true],
    ["Langthorne training", "Chinese", false],
    ["les frais sont payés pour une des factures", "English", false],
    ["the fee is paid", "English", true],
  ])("%s in %s: %s", (words, language, looks) => {
    expect(searchesIn(words, language)).toBe(looks);
  });

  test("a search before the last report counts for that report only", () => {
    const search = createOtherLanguageSearch(
      () => [
        { language: "English", documents: 2 },
        { language: "Chinese", documents: 1 },
      ],
      () => "Depot 1 opens in May.",
    );
    const held: [number, string][] = [];
    const check = {};
    const report = (n: number) =>
      search.searchedResults(
        check,
        [{ n, verdict: "not-found" }],
        "note",
        null,
        () => `b${n}\u00000\u0000Depot ${n} opens in May.\u0000`,
        (at, languages) => held.push([at, languages]),
      );
    search.searched("五月 开放");
    expect(report(1)).toHaveLength(1);
    expect(report(1)).toHaveLength(1);
    expect(report(2)).toHaveLength(0);
    expect(held).toEqual([[2, "Chinese"]]);
    expect(report(2)).toHaveLength(1);
  });
});
