/**
 * A file's Check leaves its reference list out of the sentences it checks (#4244): the reference
 * check's parser proposes the entries that sit beside another, the first page hands them to the
 * User's own AI, which says in the report it makes anyway which are entries, and only a Block both
 * agree on is left out, counted on the file's card. Through the core's public interface, with the
 * scripted model standing in for the User's own AI.
 */
import { EditorState } from "@tiptap/pm/state";
import { beforeAll, describe, expect, test } from "vitest";
import type { AgentCheckTask, AgentReported } from "../../src/core/agents/access";
import { ANTIGRAVITY_RESULT_BYTES } from "../../src/core/agents/hostResultLimits";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { sentencesToCheck } from "../../src/renderer/src/editor/healthCounts";
import { mindCheckOf } from "../../src/shared/mindCheck";
import { buildAgentShim, connectLegacyAgent, resultText, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { readMind } from "../helpers/minds";
import { mindIdOf, runner } from "../helpers/ownRunShared";
import { shapeOf, stable } from "../helpers/transcript";

interface Asked {
  b: number;
  text: string;
}
interface Page {
  task?: string;
  sentences?: { n: number; text: string }[];
  references?: Asked[];
}
/** The model's answer to the Blocks a page asks about. */
type Answer = (asked: readonly Asked[]) => unknown;

/** A careful reader's answer: the Blocks that cite a work, not those that say something. */
const reader = (asked: readonly Asked[]) =>
  asked.filter(({ text }) => /^\[\d+\]|\(\d{4}\)\.|\[[JM]\]/.test(text)).map(({ b }) => b);
const every = (asked: readonly Asked[]) => asked.map(({ b }) => b);

const LOG = "# Harbour log\n\nBerth 1 handled 511 vessels in 2025.\n";
const PROSE = ["Berth 1 handled 511 vessels in 2025.", "Dredging at Berth 2 finished in May."];
const ALDRIDGE = "[1] Aldridge, A. (2001). Coastal Sediment Record. Maritime Press, 14(2), 45-62.";
const BHATIA = "[2] Bhatia, B. (2004). Harbour Dredging Survey. Ocean Journal, 8(1), 10-22.";
const COLE = "[3] Cole, M. (2019). Widgets and the tide. Journal of Maritime Studies, 3(2), 5-9.";
const ZH = [
  "[1] 张三, 李四. 海岸小部件的分布研究[J]. 海洋科学, 2019, 12(3): 1-10.",
  "[2] 王五. 小部件与潮汐[M]. 北京: 海洋出版社, 2020.",
  "[3] 赵六. 青港岸电设备调查[J]. 港口工程, 2021, 5(1): 20-28.",
] as const;
const ZH_PROSE = ["青港 2025 年接待了 511 艘船舶。", "二号泊位的疏浚已于五月完成。"];

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

/**
 * Checks a file of `paragraphs` on the User's own AI, answering each page's ask with `answer`;
 * with `apart`, each run after the first starts that many milliseconds late.
 */
async function checkFile(paragraphs: readonly string[], answer: Answer = reader, apart = 0) {
  const steps: unknown[] = [];
  const asked: string[] = [];
  const drawn: string[] = [];
  let started = 0;
  const own = runner(async (agent, request) => {
    const mindId = mindIdOf(request);
    if (started++ > 0 && apart > 0) await new Promise((resolve) => setTimeout(resolve, apart));
    const take = async (name: string, args: Record<string, unknown>) => {
      const result = (await agent.callTool({ name, arguments: args })) as {
        structuredContent?: unknown;
        content?: { text?: string }[];
      };
      steps.push({ name, ...shapeOf(result), text: result.content?.[0]?.text ?? "" });
      return (result.structuredContent ?? {}) as Page;
    };
    let page = await take("check_mind_yourself", { mindId });
    for (let round = 0; round < 40 && page.task && (page.sentences ?? []).length > 0; round += 1) {
      const sentences = page.sentences ?? [];
      drawn.push(...sentences.map(({ text }) => text));
      asked.push(...(page.references ?? []).map(({ text }) => text));
      page = await take("report_check", {
        mindId,
        task: page.task,
        results: sentences.map(({ n }) => ({
          n,
          verdict: "not found",
          explanation: "The Documents don't say.",
        })),
        ...(page.references && { references: answer(page.references) }),
      });
    }
    return { kind: "finished", reply: "" };
  });
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: own.adapter },
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const [log] = await addAndProcess(core, [await writeSourceFile(sources, "Harbour log.md", LOG)]);
  if (!log) throw new Error("The log wasn't added.");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  await core.assignDocumentGroup(log.id, coast.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [coast.id],
    propose: false,
  });
  const [report] = await addAndProcess(core, [
    await writeSourceFile(sources, "Report.md", `${paragraphs.join("\n\n")}\n`),
  ]);
  if (!report) throw new Error("The report wasn't added.");
  await core.assignDocumentGroup(report.id, coast.id);
  const ends: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  try {
    expect(await core.checkItem({ item: { kind: "file", documentId: report.id } })).toMatchObject({
      kind: "own-ai",
    });
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBeGreaterThan(0);
    const client = await connectToFileCheck(core, report.id);
    await client.settled();
    const marked = claimSpans(readMind(client), null).map(({ sentence }) => sentence.text);
    const record = mindCheckOf(client.doc);
    /** The sentences the file's card counts, those its Check left out aside, with no mark shown. */
    const counted = sentencesToCheck(
      EditorState.create({ doc: readMind(client) }),
      new Set(record?.skipped),
    ).map(({ text }) => text);
    /** The paragraphs, headings aside, a sentence of which the model judged or carries a mark. */
    const judged = (texts: readonly string[]) =>
      paragraphs.filter(
        (paragraph) => !paragraph.startsWith("#") && texts.some((text) => paragraph.includes(text)),
      );
    return {
      end: ends[0],
      runs: own.runs.length,
      steps,
      record,
      asked,
      drawn,
      checked: judged(drawn),
      marked: judged(marked),
      leftOut: record?.referenceEntries ?? 0,
      counted,
    };
  } finally {
    core.close();
  }
}

describe("a file's Check leaves its reference list out of its sentences (#4244)", () => {
  // protects=a file with no reference list is checked exactly as before #4244; fails_when=a page or report it is given differs by a byte from main's
  test("a file with no reference list is given the very pages it was given before", async () => {
    const { steps, record, asked, leftOut } = await checkFile([
      "# Harbour report",
      ...PROSE,
      "[1] Aldridge, A. (2001). Coastal Sediment Record. Maritime Press, 14(2), 45-62.",
    ]);
    expect(asked).toEqual([]);
    expect(leftOut).toBe(0);
    await expect(stable([...steps, { record }])).toMatchFileSnapshot(
      "../fixtures/file-check-references/no-list.json.snap",
    );
  });

  // protects=entries side by side that the model names are left out of the sentences and counted, the prose and heading still checked; fails_when=an entry is judged as a sentence, the count is off, or the heading is counted
  test("entries side by side that the model names are left out and counted; the prose is checked", async () => {
    const paragraphs = ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE];
    const { end, runs, asked, checked, marked, leftOut } = await checkFile(paragraphs);
    expect(end).toMatchObject({ outcome: "landed", problem: null });
    expect(runs).toBe((await checkFile(["# Harbour report", ...PROSE, "# References"])).runs);
    expect(asked).toEqual([ALDRIDGE, BHATIA, COLE]);
    expect(checked).toEqual(PROSE);
    expect(marked).toEqual(PROSE);
    expect(leftOut).toBe(3);
  });

  // protects=a wrapped entry is one entry with its lines when the model names them all, and a line it omits is checked; fails_when=a wrapped entry counts twice or an omitted line is left out
  test("a wrapped entry counts once with all its lines; a line the model omits is checked", async () => {
    const wrapped = [
      "Cole, M. (2019). Widgets and the tide. Journal of Maritime",
      "Springer,",
      "Smith, J. (2020). Harbour sediment transport. Marine Geology, 14(2), 1-10.",
      "Jones, K. (2021). Coastal currents in winter. Ocean Science. doi:10.5555/winter.2021",
    ];
    const paragraphs = ["# Harbour report", ...PROSE, "# References", ...wrapped];
    const whole = await checkFile(paragraphs, every);
    expect(whole.checked).toEqual(PROSE);
    expect(whole.leftOut).toBe(3);

    const omitted = await checkFile(paragraphs, (asked) =>
      every(asked.filter(({ text }) => text !== "Springer,")),
    );
    expect(omitted.checked).toEqual([...PROSE, "Springer,"]);
    expect(omitted.leftOut).toBe(3);
  });

  // protects=what the parser doesn't propose, or the model doesn't name, is checked: a lone entry, prose under References, author-led prose, a one-word line and Korean or Thai after the entries; fails_when=any of them is left out unjudged
  test("a lone entry, prose the model doesn't name and lines after the entries are checked", async () => {
    const lone = await checkFile(["# Harbour report", ...PROSE, "# References", ALDRIDGE]);
    expect(lone.asked).toEqual([]);
    expect(lone.checked).toEqual([...PROSE, ALDRIDGE]);
    expect(lone.leftOut).toBe(0);

    const verified = "The sources below were checked against the 2025 maritime register.";
    const smith = "Smith, J. later reported that 511 vessels called at Berth 1 in 2025.";
    const korean = "부산항은 2025년에 511척의 선박을 받았다.";
    const thai = "ท่าเรือรับเรือ 511 ลำในปี 2025";
    for (const [lines, after] of [
      [[verified, ALDRIDGE, BHATIA], [verified]],
      [[ALDRIDGE, BHATIA, smith], [smith]],
      [[ALDRIDGE, BHATIA, "Thanks."], ["Thanks."]],
      [[ALDRIDGE, BHATIA, korean], [korean]],
      [[ALDRIDGE, BHATIA, thai], [thai]],
    ] as const) {
      const { checked, leftOut } = await checkFile([
        "# Harbour report",
        ...PROSE,
        "# References",
        ...lines,
      ]);
      expect(checked).toEqual([...PROSE, ...after]);
      expect(leftOut).toBe(2);
    }
  });

  // protects=an entry the model misses is checked, and one it names alone still left out; fails_when=a missed entry goes unjudged
  test("an entry the model misses is checked", async () => {
    const paragraphs = ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE];
    const { checked, leftOut } = await checkFile(paragraphs, (asked) =>
      reader(asked.filter(({ text }) => text !== BHATIA)),
    );
    expect(checked).toEqual([...PROSE, BHATIA]);
    expect(leftOut).toBe(2);
  });

  // protects=an entry is left out by its Block, never by its words: the other of two entries with the same words stays to check unless the model names it too; fails_when=naming one entry leaves out its twin unjudged
  test("of two entries with the same words, only the one the model names is left out", async () => {
    const paragraphs = ["# Harbour report", ...PROSE, "# References", ALDRIDGE, ALDRIDGE, COLE];
    const linesOf = (run: { drawn: string[] }) =>
      run.drawn.filter((line) => ALDRIDGE.includes(line)).length;
    const both = await checkFile(paragraphs);
    expect(both.asked).toEqual([ALDRIDGE, ALDRIDGE, COLE]);
    expect(linesOf(both)).toBe(0);
    expect(both.leftOut).toBe(3);
    expect(both.counted.filter((line) => ALDRIDGE.includes(line))).toEqual([]);

    const first = await checkFile(paragraphs, (asked) => [
      asked.findIndex(({ text }) => text === ALDRIDGE) + 1,
      ...reader(asked.filter(({ text }) => text === COLE)),
    ]);
    const neither = await checkFile(paragraphs, () => []);
    expect(linesOf(first)).toBeGreaterThan(0);
    expect(linesOf(neither)).toBe(2 * linesOf(first));
    expect(first.leftOut).toBe(2);
    const counts = (run: { counted: string[] }) =>
      run.counted.filter((line) => ALDRIDGE.includes(line));
    expect(counts(first).length).toBeGreaterThan(0);
    expect(counts(neither)).toEqual([...counts(first), ...counts(first)]);
  });

  // protects=an entry left out never takes a sentence of the body with the same words with it, whether the body repeats the whole entry or one of its sentences; fails_when=the body's copy goes unjudged
  test("an entry the body repeats word for word is left out, and the body's copy is checked", async () => {
    const said = "Sea levels at Berth 1 rose 4 cm in 2025.";
    const repeating = `[3] Cole, M. (2019). ${said} Journal of Maritime Studies, 3(2), 5-9.`;
    const paragraphs = [
      "# Harbour report",
      ...PROSE,
      said,
      BHATIA,
      "# References",
      ALDRIDGE,
      BHATIA,
      repeating,
    ];
    const run = await checkFile(paragraphs);
    expect(run.asked).toEqual([ALDRIDGE, BHATIA, repeating]);
    expect(run.leftOut).toBe(3);
    expect(run.drawn.filter((line) => line === said)).toEqual([said]);
    expect(run.drawn.filter((line) => BHATIA.includes(line)).join(" ")).toBe(BHATIA);
    expect(run.counted.filter((line) => line === said)).toEqual([said]);
    expect(run.counted.filter((line) => ALDRIDGE.includes(line))).toEqual([]);
    const counts = ({ counted }: { counted: string[] }) =>
      counted.filter((line) => BHATIA.includes(line));
    const none = await checkFile(paragraphs, () => []);
    expect(counts(run).length).toBeGreaterThan(0);
    expect(counts(none)).toEqual([...counts(run), ...counts(run)]);
  });

  // protects=a sentence of the body repeated inside the list's run is left out there only when the model names it, and its copy in the body is checked either way; fails_when=leaving the copy in the list out skips the body's copy
  test("a sentence of the body repeated inside the list is left out there alone", async () => {
    const said = "Sea levels at Berth 1 rose 4 cm in 2025.";
    const paragraphs = [
      "# Harbour report",
      ...PROSE,
      said,
      "# References",
      ALDRIDGE,
      said,
      BHATIA,
      COLE,
    ];
    const named = await checkFile(paragraphs, every);
    expect(named.asked).toContain(said);
    expect(named.drawn.filter((line) => line === said)).toEqual([said]);
    const notNamed = await checkFile(paragraphs);
    expect(notNamed.drawn.filter((line) => line === said)).toEqual([said, said]);
  });

  // protects=no answer, a bad answer, numbers never asked about, or the model naming more than it was shown leave nothing out because of them; fails_when=a reference list goes unjudged on an answer the code can't confirm
  test("an answer of nothing, a bad one or numbers never asked about leaves everything checked", async () => {
    const paragraphs = ["# Harbour report", ...PROSE, "# References", ALDRIDGE, BHATIA, COLE];
    for (const answer of [
      () => undefined,
      () => [],
      () => "1, 2, 3",
      () => ["1", "2"],
      () => [1.5, 2.5],
      () => [0, 4, 7, 99],
    ] satisfies Answer[]) {
      const { checked, leftOut, record } = await checkFile(paragraphs, answer);
      expect(checked).toEqual([...PROSE, ALDRIDGE, BHATIA, COLE]);
      expect(leftOut).toBe(0);
      expect(record?.referenceEntries).toBeUndefined();
    }

    const beyond = await checkFile(paragraphs, (asked) => [...every(asked), 4, 5, 6, 99]);
    expect(beyond.checked).toEqual(PROSE);
    expect(beyond.leftOut).toBe(3);
  });

  // protects=a list longer than one page's question is asked over the pages that follow, every entry left out once and counted once, whether the runs start together or one after another, though its entries share lines word for word; fails_when=entries past the first question are judged as sentences, asked twice or counted twice
  test.each([
    ["together", 0],
    ["one after another", 2_000],
  ])(
    "a long list is asked over several pages, each entry counted once (runs start %s)",
    async (_, apart) => {
      const entries = Array.from(
        { length: 120 },
        (_, at) =>
          `[${at + 1}] Aldridge, A. (${2000 + (at % 24)}). Coastal Sediment Record ${at + 1}. Maritime Press, 14(2), 45-62.`,
      );
      const prose = Array.from(
        { length: 40 },
        (_, at) => `Berth ${at + 1} handled ${500 + at} vessels in 2025.`,
      );
      const { steps, asked, checked, leftOut } = await checkFile(
        ["# Harbour report", ...prose, "# References", ...entries],
        reader,
        apart,
      );
      const asking = steps.filter(
        (step) => ((step as { given?: Page }).given?.references ?? []).length > 0,
      );
      expect(asking.length).toBeGreaterThan(1);
      expect([...asked].sort()).toEqual([...entries].sort());
      expect(checked).toEqual(prose);
      expect(leftOut).toBe(120);
    },
    60_000,
  );

  // protects=a Chinese reference list is left out and counted as an English one is; fails_when=Chinese entries are judged as sentences
  test("a Chinese reference list is left out and counted", async () => {
    const { checked, leftOut } = await checkFile(["# 港口报告", ...ZH_PROSE, "# 参考文献", ...ZH]);
    expect(checked).toEqual(ZH_PROSE);
    expect(leftOut).toBe(3);
  });

  // protects=each sentence the issue names as checked today is still checked beside a reference list in English; fails_when=prose under a heading, a recommendation, an author-led sentence or a one-word paragraph goes unjudged
  test("every English sentence the issue lists is still checked", async () => {
    const verified = "The sources below were checked against the 2025 maritime register.";
    const cases: readonly (readonly [
      heading: string,
      lines: readonly string[],
      leftOut: number,
    ])[] = [
      ["# Literature", [verified], 0],
      ["# Literature", [verified, ALDRIDGE, BHATIA], 2],
      ["# References", [verified], 0],
      ...[
        "The harbour expects more calls in 2026.",
        "1. Recommendation: upgrade shore power at Berth 1 in 2026.",
        "and the harbour expects more calls in 2026.",
        "J. Smith reported that 511 vessels called at Berth 1 in 2025.",
        "J. Smith reviewed the harbour data for 2025 and found 511 calls at Berth 1.",
        "Smith, J. (2025) reported that 511 vessels called at Berth 1.",
        "Yes.",
        "Revenue.",
        "Conclusion",
      ].map((sentence) => ["# References", [ALDRIDGE, BHATIA, sentence], 2] as const),
    ];
    for (const [heading, lines, leftOutCount] of cases) {
      const said = lines.filter((line) => line !== ALDRIDGE && line !== BHATIA);
      const { checked, leftOut } = await checkFile([
        "# Harbour report",
        ...PROSE,
        heading,
        ...lines,
      ]);
      expect({ lines, checked }).toEqual({ lines, checked: [...PROSE, ...said] });
      expect({ lines, leftOut }).toEqual({ lines, leftOut: leftOutCount });
    }
  }, 120_000);

  // protects=each sentence the issue names as checked today is still checked beside a reference list in Simplified Chinese; fails_when=prose under 参考文献, a recommendation, an author-led sentence or a one-word paragraph goes unjudged
  test("every Simplified Chinese sentence the issue lists is still checked", async () => {
    const [first, second] = ZH;
    const verified = "以下文献均已与 2025 年海事登记册核对。";
    const cases: readonly (readonly [
      heading: string,
      lines: readonly string[],
      leftOut: number,
    ])[] = [
      ["# 参考资料", [verified], 0],
      ["# 参考资料", [verified, first, second], 2],
      ["# 参考文献", [verified], 0],
      ...[
        "我们认为青港明年应当升级岸电设备。",
        "1. 建议：明年为一号泊位升级岸电设备。",
        "张三报告称 2025 年有 511 艘船停靠一号泊位。",
        "张三, 李四 (2025) 报告称 511 艘船停靠一号泊位。",
        "是。",
        "收入。",
        "结论",
      ].map((sentence) => ["# 参考文献", [first, second, sentence], 2] as const),
    ];
    for (const [heading, lines, leftOutCount] of cases) {
      const said = lines.filter((line) => line !== first && line !== second);
      const { checked, leftOut } = await checkFile(["# 港口报告", ...ZH_PROSE, heading, ...lines]);
      expect({ lines, checked }).toEqual({ lines, checked: [...ZH_PROSE, ...said] });
      expect({ lines, leftOut }).toEqual({ lines, leftOut: leftOutCount });
    }
  }, 120_000);

  // protects=a file checked from an AI's own app, which takes the direct path, is checked as before: its entries as sentences, nothing asked and nothing left out, every page inside Antigravity's 10,000-byte bound; fails_when=the direct path drops an entry, asks a question it can't take the answer to, or a page passes the bound
  test("from an AI's own app, a file's entries are checked as sentences, as before", async () => {
    const entries = Array.from(
      { length: 40 },
      (_, at) =>
        `[${at + 1}] Aldridge, A., Bhatia, B. and Cole, M. (${2000 + at}). Coastal sediment transport and harbour dredging records for berth ${at + 1}, a long-run survey. Journal of Maritime Studies, ${at + 1}(2), ${10 + at}-${30 + at}. doi:10.5555/jms.${2000 + at}.${at + 1}`,
    );
    const prose = Array.from(
      { length: 16 },
      (_, at) => `Berth ${at + 1} handled ${500 + at} vessels in 2025.`,
    );
    const { core } = await startAgentsCore(checkingModel({}, []), {}, { modelSetUp: false });
    const sources = await createSourceFolder();
    const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
    const [log, report] = await addAndProcess(core, [
      await writeSourceFile(sources, "Harbour log.md", LOG),
      await writeSourceFile(
        sources,
        "Report.md",
        `${["# Harbour report", ...prose, "# References", ...entries].join("\n\n")}\n`,
      ),
    ]);
    if (!log || !report) throw new Error("The files weren't added.");
    await core.assignDocumentGroup(log.id, coast.id);
    await core.assignDocumentGroup(report.id, coast.id);
    await core.setAgentsEnabled(true);
    const { pairing, launch } = await core.connectAgent({
      name: "Antigravity",
      client: "antigravity",
      folderIds: [coast.id],
      propose: true,
    });
    const agy = await connectLegacyAgent(launch);
    try {
      const start = await core.checkItem({ item: { kind: "file", documentId: report.id } });
      if (start.kind !== "ask") throw new Error(`The Check wasn't handed over: ${start.kind}`);
      const mindId = start.targetId;
      // As the Check button does for an AI IncarnaMind doesn't start itself: ask it to check.
      await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
      const call = async <T>(name: string, args: Record<string, unknown>) => {
        const text = resultText(await agy.callTool({ name, arguments: args }));
        expect(Buffer.byteLength(text, "utf8"), name).toBeLessThanOrEqual(ANTIGRAVITY_RESULT_BYTES);
        return JSON.parse(text) as T & { tooLongCount?: number };
      };
      const judged: string[] = [];
      const asked: string[] = [];
      let page = await call<AgentCheckTask>("check_mind_yourself", { mindId });
      for (let round = 0; round < 40; round += 1) {
        expect(page.tooLongCount ?? 0).toBe(0);
        if (page.sentences.length === 0 && !page.more) break;
        if (page.sentences.length === 0) {
          page = await call<AgentCheckTask>("check_mind_yourself", { mindId, task: page.task });
          continue;
        }
        judged.push(...page.sentences.map(({ text }) => text));
        asked.push(...(page.references ?? []).map(({ text }) => text));
        const reported: AgentReported = await call<AgentReported>("report_check", {
          mindId,
          task: page.task,
          results: page.sentences.map(({ n }) => ({
            n,
            verdict: "not found",
            explanation: "The Documents don't say.",
          })),
          ...(page.references && { references: reader(page.references) }),
        });
        if (!reported.sentences?.length || !reported.task) break;
        page = {
          ...page,
          task: reported.task,
          sentences: reported.sentences,
          references: reported.references,
        };
      }
      expect(asked).toEqual([]);
      for (const sentence of prose) expect(judged).toContain(sentence);
      for (const entry of entries) expect(judged.some((line) => entry.includes(line))).toBe(true);
      const client = await connectToFileCheck(core, report.id);
      await client.settled();
      expect(mindCheckOf(client.doc)?.referenceEntries).toBeUndefined();
    } finally {
      await agy.close();
      core.close();
    }
  }, 60_000);
});
