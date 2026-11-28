/**
 * The card of a sentence the User's own AI checked explains its mark in the Note's language
 * (#3886). The AI writes the explanation; IncarnaMind only confirms its language, and the first
 * time a result's is another, leaves it unmarked and tells the AI which ones to report again.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { explanationLanguage } from "../../src/core/answers/checks/explanations";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

const TIDES_ZH = [
  "# 潮汐",
  "",
  "大潮每月出现两次，分别在新月和满月前后。",
  "",
  "大潮的潮差是一个月中最大的。",
].join("\n");

const TIDES_EN = [
  "# Tides",
  "",
  "Spring tides happen twice a month, at new moon and full moon.",
  "",
  "The range of a spring tide is the largest of the month.",
].join("\n");

const SPRING_ZH = "大潮每月出现两次。";
const NEAP_ZH = "小潮的潮差是一个月中最大的。";
const PENGUINS_ZH = "企鹅在港口上方的悬崖上筑巢。";
const GULLS_ZH = "海鸥冬天会飞到南方。";
const SEALS_ZH = "海豹在礁石上晒太阳。";
const WRITTEN_ZH = "这份笔记写于 2026 年 11 月。";

const SPRING = "Spring tides come twice in every month.";
const NEAP = "Neap tides have the largest range of the month.";
const PENGUINS = "Penguins nest on the cliffs above the harbour.";

const inChinese = (sentences: number | undefined) =>
  translate("en", "agents.check.explainInChinese", { sentences: String(sentences) });
const inEnglish = (sentences: number | undefined) =>
  translate("en", "agents.check.explainInEnglish", { sentences: String(sentences) });

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

interface Task {
  task: string;
  sentences: { n: number; text: string }[];
}

interface Reported {
  marked: number;
  unconfirmed: number[];
  unreported: number[];
  next: string | null;
}

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

/** A core with agents on, the tides in Chinese and in English, and a Note the agent wrote. */
async function paired(note: string) {
  const { core } = await startAgentsCore(checkingModel({}));
  const sources = await createSourceFolder();
  const added = await addAndProcess(core, [
    await writeSourceFile(sources, "潮汐.md", TIDES_ZH),
    await writeSourceFile(sources, "Tides.md", TIDES_EN),
  ]);
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  for (const each of added) await core.assignDocumentGroup(each.id, coast.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [coast.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const { mindId } = structured<{ mindId: string }>(
    await agent.callTool({ name: "create_mind", arguments: { title: "Tides", markdown: note } }),
  );
  const given = structured<Task>(
    await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
  );
  return { core, agent, mindId, given };
}

const report = async (agent: Agent, mindId: string, task: string, results: unknown[]) =>
  structured<Reported>(
    await agent.callTool({ name: "report_check", arguments: { mindId, task, results } }),
  );

/** A Citation of `quote`, which one of the tides Documents holds word for word. */
async function cited(agent: Agent, query: string, quote: string): Promise<string> {
  const { passages } = structured<{ passages: { passageId: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query } }),
  );
  const { citations } = structured<{ citations: { cite: string | null }[] }>(
    await agent.callTool({
      name: "cite",
      arguments: { citations: passages.map(({ passageId }) => ({ passageId, quote })) },
    }),
  );
  const found = citations.find((each) => each.cite !== null)?.cite;
  if (!found) throw new Error(`No Passage holds “${quote}”.`);
  return found;
}

/** Each marked sentence's state and the explanation its card shows. */
async function cards(core: Awaited<ReturnType<typeof paired>>["core"], mindId: string) {
  const client = await connectToMind(core, mindId);
  await client.settled();
  return new Map(
    claimSpans(readMind(client)).map((span) => [
      span.sentence.text,
      {
        state: span.check.state,
        explains: span.check.says ?? span.check.unsupported?.reason ?? null,
      },
    ]),
  );
}

const nOf = (given: Task, text: string) => given.sentences.find((each) => each.text === text)?.n;

describe("a card's explanation is in the Note's language (#3886)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a Chinese User can read why their AI marked a sentence; fails_when=an English explanation lands on a Chinese Note's card, or a Chinese one that quotes English titles, names, units or a quote in quotation marks is refused
  it("in a Chinese Note, leaves an English explanation unmarked and names it, and marks Chinese ones that quote English", async () => {
    const { core, agent, mindId, given } = await paired(
      [SPRING_ZH, NEAP_ZH, PENGUINS_ZH].join("\n\n"),
    );
    const twice = await cited(agent, "大潮 每月 两次", "大潮每月出现两次");
    const largest = await cited(agent, "大潮 潮差 最大", "大潮的潮差是一个月中最大的。");
    const title = "《A Guide to the Tides of the North Sea》写的是大潮的潮差最大，而不是小潮。";
    const quote =
      "文档写的是“Spring tides happen twice a month, at new moon and full moon”，没有提到 5 mg/mL 或企鹅。";

    const first = await report(agent, mindId, given.task, [
      {
        n: 1,
        verdict: "supported",
        cites: [twice],
        explanation: "The Documents show spring tides come twice a month (《潮汐》).",
      },
      { n: 2, verdict: "contradicted", cites: [largest], explanation: title },
      { n: 3, verdict: "not found", explanation: quote },
    ]);
    expect(first).toMatchObject({ marked: 2, unconfirmed: [], unreported: [] });
    expect(first.next).toBe(inChinese(1));
    expect(await cards(core, mindId)).toEqual(
      new Map([
        [NEAP_ZH, { state: "contradicted", explains: title }],
        [PENGUINS_ZH, { state: "unsupported", explains: quote }],
      ]),
    );

    const chinese = "文档写的是大潮每月出现两次，分别在新月和满月前后。";
    const again = await report(agent, mindId, given.task, [
      { n: 1, verdict: "supported", cites: [twice], explanation: chinese },
    ]);
    expect(again).toMatchObject({ marked: 1, unconfirmed: [], unreported: [], next: null });
    expect((await cards(core, mindId)).get(SPRING_ZH)).toEqual({
      state: "supported",
      explains: chinese,
    });
  });

  // protects=a check always ends, with the User keeping every mark, when the AI writes the same language twice; fails_when=the second explanation in English is refused again, so the check loops, or the sentence is left without its mark
  it("marks a result as it is given once its explanation was asked for again, and asks only once", async () => {
    const { core, agent, mindId, given } = await paired([SPRING_ZH, NEAP_ZH].join("\n\n"));
    const twice = await cited(agent, "大潮 每月 两次", "大潮每月出现两次");
    const english = "The Document says spring tides come twice a month.";

    const first = await report(agent, mindId, given.task, [
      { n: 1, verdict: "supported", cites: [twice], explanation: english },
      { n: 2, verdict: "not found", explanation: "文档没有提到小潮。" },
    ]);
    expect(first).toMatchObject({ marked: 1, next: inChinese(1) });
    expect((await cards(core, mindId)).get(SPRING_ZH)).toBeUndefined();

    const second = await report(agent, mindId, given.task, [
      { n: 1, verdict: "supported", cites: [twice], explanation: english },
    ]);
    expect(second).toMatchObject({ marked: 1, unconfirmed: [], unreported: [], next: null });
    expect((await cards(core, mindId)).get(SPRING_ZH)).toEqual({
      state: "supported",
      explains: english,
    });
    // The Note holds its result, so a later check has nothing of it to ask again.
    const left = structured<Task>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
    );
    expect(left.sentences).toEqual([]);
  });

  // protects=one answer names every result to send again, listed as the User's language lists numbers; fails_when=a sentence is left out, so its mark never comes, or Chinese gets a comma-separated list
  it("names every result to explain again in one answer, listed as the interface's language lists them", async () => {
    const { core, agent, mindId, given } = await paired([SPRING_ZH, NEAP_ZH].join("\n\n"));
    await core.updateSettings({ user: { language: "zh-CN" } });
    const twice = await cited(agent, "大潮 每月 两次", "大潮每月出现两次");

    const first = await report(agent, mindId, given.task, [
      { n: 1, verdict: "supported", cites: [twice], explanation: "It says twice a month." },
      { n: 2, verdict: "not found", explanation: "The Documents say nothing of neap tides." },
    ]);
    expect(first).toMatchObject({
      marked: 0,
      next: translate("zh-CN", "agents.check.explainInChinese", { sentences: "1、2" }),
    });
    const again = await report(agent, mindId, given.task, [
      { n: 1, verdict: "supported", cites: [twice], explanation: "文档写的是每月两次。" },
      { n: 2, verdict: "not found", explanation: "文档没有提到小潮。" },
    ]);
    expect(again).toMatchObject({ marked: 2, next: null });
  });

  // protects=an English User can read why their AI marked a sentence; fails_when=a Chinese explanation lands on an English Note's card, or an English one quoting Chinese words is refused
  it("in an English Note, leaves a Chinese explanation unmarked and names it, and marks English ones that quote Chinese", async () => {
    const { core, agent, mindId, given } = await paired([SPRING, NEAP, PENGUINS].join("\n\n"));
    const twice = await cited(agent, "spring tides twice", "Spring tides happen twice a month");
    const largest = await cited(
      agent,
      "spring tide range",
      "The range of a spring tide is the largest of the month.",
    );
    const quoted = "The Documents call them “大潮” and say they come twice a month.";

    const first = await report(agent, mindId, given.task, [
      { n: 1, verdict: "supported", cites: [twice], explanation: quoted },
      {
        n: 2,
        verdict: "contradicted",
        cites: [largest],
        explanation: "文档写的是大潮的潮差最大。",
      },
      { n: 3, verdict: "not found", explanation: "《潮汐》 says nothing of penguins." },
    ]);
    expect(first).toMatchObject({ marked: 2, unconfirmed: [], unreported: [] });
    expect(first.next).toBe(inEnglish(2));
    expect(await cards(core, mindId)).toEqual(
      new Map([
        [SPRING, { state: "supported", explains: quoted }],
        [PENGUINS, { state: "unsupported", explains: "《潮汐》 says nothing of penguins." }],
      ]),
    );
  });

  // protects=a Note written in two languages is explained in the one it is mostly written in, as its citation style is chosen; fails_when=a sentence's own language, or a quote's, decides its card's language
  it("judges a Note in two languages by the language most of it is in, not by each sentence's", async () => {
    const notFound = (given: Task, explain: (text: string) => string) =>
      given.sentences.map(({ n, text }) => ({
        n,
        verdict: "not found",
        explanation: explain(text),
      }));

    const zh = await paired([SPRING_ZH, NEAP_ZH, PENGUINS_ZH, GULLS_ZH, SPRING].join("\n\n"));
    const reportedZh = await report(
      zh.agent,
      zh.mindId,
      zh.given.task,
      notFound(zh.given, (text) =>
        text === SPRING ? "No Document says so." : "文档里没有这句话。",
      ),
    );
    expect(reportedZh).toMatchObject({ marked: 4, unconfirmed: [], unreported: [] });
    expect(reportedZh.next).toBe(inChinese(nOf(zh.given, SPRING)));

    const en = await paired([SPRING, NEAP, PENGUINS, GULLS_ZH].join("\n\n"));
    const reportedEn = await report(
      en.agent,
      en.mindId,
      en.given.task,
      notFound(en.given, (text) =>
        text === GULLS_ZH ? "文档没有提到海鸥。" : "The Documents say nothing of it.",
      ),
    );
    expect(reportedEn).toMatchObject({ marked: 3, unconfirmed: [], unreported: [] });
    expect(reportedEn.next).toBe(inEnglish(nOf(en.given, GULLS_ZH)));
  });

  // protects=a result whose card shows no explanation in another language is marked at once; fails_when=a result with none, an empty one, one that is only a quote, or one no card shows is held back for its language
  it("marks a result with no explanation, an empty one, only a quote, or one its card doesn't show", async () => {
    const { core, agent, mindId, given } = await paired(
      [SPRING_ZH, NEAP_ZH, PENGUINS_ZH, GULLS_ZH, WRITTEN_ZH, SEALS_ZH].join("\n\n"),
    );
    const twice = await cited(agent, "大潮 每月 两次", "大潮每月出现两次");
    const onlyQuote = "“The range of a spring tide is the largest of the month.”";

    const reported = await report(agent, mindId, given.task, [
      { n: 1, verdict: "supported", cites: [twice] },
      { n: 2, verdict: "not found", explanation: "  " },
      { n: 3, verdict: "not found", explanation: onlyQuote },
      // Supported on no Citation is marked Not checked, whose card gives no explanation.
      { n: 4, verdict: "supported", explanation: "Gulls fly south in winter." },
      { n: 5, verdict: "nothing to check", explanation: "It only says when the note was written." },
      { n: 6, verdict: "not found", explanation: "The Documents say nothing of seals." },
    ]);
    expect(reported).toMatchObject({ marked: 4, unconfirmed: [4], unreported: [] });
    expect(reported.next?.split("\n").slice(1)).toEqual([inChinese(6)]);
    expect(await cards(core, mindId)).toEqual(
      new Map([
        [SPRING_ZH, { state: "supported", explains: null }],
        [NEAP_ZH, { state: "unsupported", explains: null }],
        [PENGUINS_ZH, { state: "unsupported", explains: onlyQuote }],
        [GULLS_ZH, { state: "not-checked", explains: null }],
      ]),
    );
  });
});

describe("a check the User asks of their own AI, on a Chinese Note they wrote (#3886)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=the AI the User asked may send again the explanation IncarnaMind asked for in the Note's language; fails_when=the first report ends the ask, so the corrected one is refused and the sentence stays unmarked
  it("keeps the ask until the agent reports again what it was asked to explain in Chinese", async () => {
    const { core } = await startAgentsCore(checkingModel({}), {}, { modelSetUp: false });
    const sources = await createSourceFolder();
    const [tides] = await addAndProcess(core, [
      await writeSourceFile(sources, "潮汐.md", TIDES_ZH),
    ]);
    if (!tides) throw new Error("The tides weren't added.");
    const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
    await core.assignDocumentGroup(tides.id, coast.id);
    await core.setAgentsEnabled(true);
    const { pairing, launch } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [coast.id],
      propose: true,
    });
    const agent = await connectLegacyAgent(launch);
    const mind = await core.createMind({ title: "潮汐笔记", folderId: coast.id });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [note(SPRING_ZH), note(PENGUINS_ZH)]);
    await client.settled();
    await core.askAgent({ pairingId: pairing.id, mindId: mind.id, ask: { kind: "check" } });

    const given = structured<Task>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: mind.id } }),
    );
    const twice = await cited(agent, "大潮 每月 两次", "大潮每月出现两次");
    const spring = nOf(given, SPRING_ZH);
    const penguins = nOf(given, PENGUINS_ZH);
    expect(
      await report(agent, mind.id, given.task, [
        { n: spring, verdict: "supported", cites: [twice], explanation: "It says twice a month." },
        { n: penguins, verdict: "not found", explanation: "文档没有提到企鹅。" },
      ]),
    ).toMatchObject({ marked: 1, next: inChinese(spring) });

    expect(
      await report(agent, mind.id, given.task, [
        { n: spring, verdict: "supported", cites: [twice], explanation: "文档写的是每月两次。" },
      ]),
    ).toMatchObject({ marked: 1, next: null });
    expect((await cards(core, mind.id)).get(SPRING_ZH)).toEqual({
      state: "supported",
      explains: "文档写的是每月两次。",
    });
    // Nothing is left to report: the ask is over, as for any check that landed whole.
    const ended = (await agent.callTool({
      name: "check_mind_yourself",
      arguments: { mindId: mind.id },
    })) as { isError?: boolean };
    expect(ended.isError).toBe(true);
  });
});

describe("the language of an explanation that quotes a work's title (#3886)", () => {
  it("leaves a title in 《》 or 〈〉 in its own language, as a quote", () => {
    expect(
      explanationLanguage("论文题目是《The Effect of Temperature on the Retention of Analytes》。"),
    ).toBe("zh-CN");
    expect(explanationLanguage("见〈On the Origin of the Tides〉一文的第 3 节。")).toBe("zh-CN");
    expect(explanationLanguage("The review in 《色谱》 says nothing of the authors.")).toBe("en");
  });
});
