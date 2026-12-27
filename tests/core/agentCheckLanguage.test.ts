/**
 * The card of a sentence the User's own AI checked explains its mark in the Note's language
 * (#3886). The AI writes the explanation; IncarnaMind only confirms its language, marks every result
 * as given, and the first time in a check a result's is another, tells the AI which ones to report
 * again to replace them.
 */

import { beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { OwnAiRunner } from "../../src/core/adapters";
import { ASKED_CHECK_MS } from "../../src/core/agents/askedChecks";
import { explanationLanguage } from "../../src/core/answers/checks/explanations";
import {
  MIND_CONTENT_FIELD,
  type NoteTurnEvent,
  type OwnAiCheckEnd,
  type ReplyCheckEnd,
} from "../../src/core/api";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { manualClock } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind, removeCreatedTitle } from "../helpers/mindClient";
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

const COUNTED = translate("en", "agents.check.counted");

const inChinese = (sentences: number | undefined, text?: string) =>
  [
    translate("en", "agents.check.explainInChinese", { sentences: String(sentences) }),
    ...(text !== undefined
      ? [translate("en", "agents.check.sentenceHeld", { n: String(sentences), text })]
      : []),
  ].join("\n");
const inEnglish = (sentences: number | undefined, text?: string) =>
  [
    translate("en", "agents.check.explainInEnglish", { sentences: String(sentences) }),
    ...(text !== undefined
      ? [translate("en", "agents.check.sentenceHeld", { n: String(sentences), text })]
      : []),
  ].join("\n");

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
  task?: string;
  how?: string;
  sentences?: { text: string }[];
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
  await removeCreatedTitle(core, mindId, "Tides");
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

/** Looks in both languages of the Folder, as a "not found" waits for (#5036). */
async function lookedInBoth(agent: Agent) {
  for (const query of ["潮汐 企鹅 海鸥", "tides penguins gulls"])
    await agent.callTool({ name: "search", arguments: { query } });
}

/** Each marked sentence's state and the explanation its card shows: one mark to a sentence. */
async function cards(core: Awaited<ReturnType<typeof paired>>["core"], mindId: string) {
  const client = await connectToMind(core, mindId);
  await client.settled();
  const spans = claimSpans(readMind(client), null);
  const shown = new Map(
    spans.map((span) => [
      span.sentence.text,
      {
        state: span.check.state,
        explains: span.check.says ?? span.check.unsupported?.reason ?? null,
      },
    ]),
  );
  expect(shown.size).toBe(spans.length);
  return shown;
}

const nOf = (given: Task, text: string) => given.sentences.find((each) => each.text === text)?.n;

describe("a card's explanation is in the Note's language (#3886)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  it.each([
    [
      "an English Note that quotes Chinese",
      "The tide table says “大潮每月出现两次，分别在新月和满月前后，大潮的潮差是一个月中最大的” of the springs (小潮的潮差是一个月中最小的，约为一米).",
      "The table has nothing on the range of a neap tide.",
    ],
    [
      "a Chinese Note that quotes English",
      "潮汐表写明“Spring tides happen twice a month, at new moon and full moon, and the range of a spring tide is the largest of the month”。",
      "潮汐表没有写小潮的潮差。",
    ],
  ])("%s is in its own language, not in what it quotes (#5125)", async (_name, text, says) => {
    const { core, agent, mindId, given } = await paired(text);
    await lookedInBoth(agent);
    const reported = await report(
      agent,
      mindId,
      given.task,
      given.sentences.map(({ n }) => ({ n, verdict: "not found", explanation: says })),
    );
    expect(reported.next ?? "").not.toContain("Marked with an explanation in");
    const shown = [...(await cards(core, mindId)).values()];
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every(({ explains }) => explains === says)).toBe(true);
  });

  // protects=a Chinese User can read why their AI marked a sentence; fails_when=an English explanation stays on a Chinese Note's card after the AI was asked once, or a Chinese one that quotes English titles, names, units or a quote in quotation marks is asked for again
  it("in a Chinese Note, asks again for an English explanation by name, and not for Chinese ones that quote English", async () => {
    const { core, agent, mindId, given } = await paired(
      [SPRING_ZH, NEAP_ZH, PENGUINS_ZH].join("\n\n"),
    );
    const twice = await cited(agent, "大潮 每月 两次", "大潮每月出现两次");
    const largest = await cited(agent, "大潮 潮差 最大", "大潮的潮差是一个月中最大的。");
    const title = "《A Guide to the Tides of the North Sea》写的是大潮的潮差最大，而不是小潮。";
    const quote =
      "文档写的是“Spring tides happen twice a month, at new moon and full moon”，没有提到 5 mg/mL 或企鹅。";

    await lookedInBoth(agent);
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
    expect(first).toMatchObject({ marked: 3, unconfirmed: [], unreported: [] });
    expect(first.next).toBe(inChinese(1, SPRING_ZH));
    expect(await cards(core, mindId)).toEqual(
      new Map([
        [
          SPRING_ZH,
          {
            state: "supported",
            explains: "The Documents show spring tides come twice a month (《潮汐》).",
          },
        ],
        [NEAP_ZH, { state: "contradicted", explains: title }],
        [PENGUINS_ZH, { state: "unsupported", explains: quote }],
      ]),
    );

    const chinese = "文档写的是大潮每月出现两次，分别在新月和满月前后。";
    const again = await report(agent, mindId, given.task, [
      { n: 1, verdict: "supported", cites: [twice], explanation: chinese },
    ]);
    expect(again).toMatchObject({ marked: 1, unconfirmed: [], unreported: [], next: COUNTED });
    expect((await cards(core, mindId)).get(SPRING_ZH)).toEqual({
      state: "supported",
      explains: chinese,
    });
  });

  // protects=a check always ends, with the User keeping every mark, when the AI writes the same language twice; fails_when=the second explanation in English is refused again, so the check loops, or the sentence is left without its mark
  it("asks only once in a check, and keeps the explanation sent again as it is", async () => {
    const { core, agent, mindId, given } = await paired([SPRING_ZH, NEAP_ZH].join("\n\n"));
    const twice = await cited(agent, "大潮 每月 两次", "大潮每月出现两次");
    const english = "The Document says spring tides come twice a month.";

    await lookedInBoth(agent);
    const first = await report(agent, mindId, given.task, [
      { n: 1, verdict: "supported", cites: [twice], explanation: english },
      { n: 2, verdict: "not found", explanation: "文档没有提到小潮。" },
    ]);
    expect(first).toMatchObject({ marked: 2, next: inChinese(1, SPRING_ZH) });
    expect((await cards(core, mindId)).get(SPRING_ZH)).toEqual({
      state: "supported",
      explains: english,
    });

    const second = await report(agent, mindId, given.task, [
      { n: 1, verdict: "supported", cites: [twice], explanation: english },
    ]);
    expect(second).toMatchObject({ marked: 1, unconfirmed: [], unreported: [], next: COUNTED });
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

  // protects=a later check of a sentence asks again once for its explanation, even after an earlier check never sent it again; fails_when=the earlier ask, never answered, keeps the later check from asking
  it("asks once in each check, so a later check of the same sentence asks again", async () => {
    const { core, agent, mindId, given } = await paired([SPRING_ZH, NEAP_ZH].join("\n\n"));
    const twice = await cited(agent, "大潮 每月 两次", "大潮每月出现两次");
    const results = [
      { n: nOf(given, SPRING_ZH), verdict: "supported", cites: [twice], explanation: ENGLISH },
      { n: nOf(given, NEAP_ZH), verdict: "not found", explanation: "文档没有提到小潮。" },
    ];
    await lookedInBoth(agent);
    expect(await report(agent, mindId, given.task, results)).toMatchObject({
      next: inChinese(1, SPRING_ZH),
    });

    const later = structured<Task>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId, again: true } }),
    );
    expect(later.sentences.map(({ text }) => text)).toEqual([SPRING_ZH, NEAP_ZH]);
    await lookedInBoth(agent);
    expect(await report(agent, mindId, later.task, results)).toMatchObject({
      marked: 2,
      next: inChinese(1, SPRING_ZH),
    });
    expect(await report(agent, mindId, later.task, results)).toMatchObject({
      marked: 2,
      next: COUNTED,
    });
    expect((await cards(core, mindId)).get(SPRING_ZH)).toEqual({
      state: "supported",
      explains: ENGLISH,
    });
  });

  // protects=one answer names every result to send again, listed as the User's language lists numbers; fails_when=a sentence is left out, so its mark never comes, or Chinese gets a comma-separated list
  it("names every result to explain again in one answer, listed as the interface's language lists them", async () => {
    const { core, agent, mindId, given } = await paired([SPRING_ZH, NEAP_ZH].join("\n\n"));
    await core.updateSettings({ user: { language: "zh-CN" } });
    const twice = await cited(agent, "大潮 每月 两次", "大潮每月出现两次");

    await lookedInBoth(agent);
    const first = await report(agent, mindId, given.task, [
      { n: 1, verdict: "supported", cites: [twice], explanation: "It says twice a month." },
      { n: 2, verdict: "not found", explanation: "The Documents say nothing of neap tides." },
    ]);
    expect(first).toMatchObject({
      marked: 2,
      next: [
        translate("zh-CN", "agents.check.explainInChinese", { sentences: "1、2" }),
        translate("zh-CN", "agents.check.sentenceHeld", { n: "1", text: SPRING_ZH }),
        translate("zh-CN", "agents.check.sentenceHeld", { n: "2", text: NEAP_ZH }),
      ].join("\n"),
    });
    const again = await report(agent, mindId, given.task, [
      { n: 1, verdict: "supported", cites: [twice], explanation: "文档写的是每月两次。" },
      { n: 2, verdict: "not found", explanation: "文档没有提到小潮。" },
    ]);
    expect(again).toMatchObject({
      marked: 2,
      next: translate("zh-CN", "agents.check.counted"),
    });
  });

  // protects=a result not looked for in every language and explained in the wrong one comes back once, with both reasons, and its next answer stands (#5036, #3886); fails_when=the second reason comes only after the first is met, or the next answer is sent back again
  it("gives every reason a result comes back for in one answer, and sends it back once", async () => {
    const { core, agent, mindId, given } = await paired([SPRING_ZH, PENGUINS_ZH].join("\n\n"));
    const twice = await cited(agent, "大潮 每月 两次", "大潮每月出现两次");
    const spring = { n: 1, verdict: "supported", cites: [twice] };
    const penguins = {
      n: 2,
      verdict: "not found",
      explanation: "The Documents say nothing of penguins.",
    };
    const first = await report(agent, mindId, given.task, [spring, penguins]);
    expect(first).toMatchObject({ marked: 1, unreported: [2] });
    expect(first.sentences?.map(({ text }) => text)).toEqual([PENGUINS_ZH]);
    expect(first.how).toContain(
      `${translate("en", "agents.check.otherLanguage", { languages: "English" })} ${translate("en", "agents.check.explainInChineseToo")}`,
    );
    expect(first.next).not.toContain("Marked with an explanation");

    const second = await report(agent, mindId, first.task ?? "", [{ ...penguins, n: 1 }]);
    expect(second).toMatchObject({ marked: 1, unreported: [] });
    expect(second.next).toContain(COUNTED);
    expect(second.next).not.toContain("Marked with an explanation");
    expect((await cards(core, mindId)).get(PENGUINS_ZH)).toEqual({
      state: "unsupported",
      explains: penguins.explanation,
    });
  });

  // protects=an English User can read why their AI marked a sentence; fails_when=a Chinese explanation on an English Note's card isn't asked for again, or an English one quoting Chinese words is
  it("in an English Note, asks again for a Chinese explanation by name, and not for English ones that quote Chinese", async () => {
    const { core, agent, mindId, given } = await paired([SPRING, NEAP, PENGUINS].join("\n\n"));
    const twice = await cited(agent, "spring tides twice", "Spring tides happen twice a month");
    const largest = await cited(
      agent,
      "spring tide range",
      "The range of a spring tide is the largest of the month.",
    );
    const quoted = "The Documents call them “大潮” and say they come twice a month.";

    await lookedInBoth(agent);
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
    expect(first).toMatchObject({ marked: 3, unconfirmed: [], unreported: [] });
    expect(first.next).toBe(inEnglish(2, NEAP));
    expect(await cards(core, mindId)).toEqual(
      new Map([
        [SPRING, { state: "supported", explains: quoted }],
        [NEAP, { state: "contradicted", explains: "文档写的是大潮的潮差最大。" }],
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
    await lookedInBoth(zh.agent);
    const reportedZh = await report(
      zh.agent,
      zh.mindId,
      zh.given.task,
      notFound(zh.given, (text) =>
        text === SPRING ? "No Document says so." : "文档里没有这句话。",
      ),
    );
    expect(reportedZh).toMatchObject({ marked: 5, unconfirmed: [], unreported: [] });
    expect(reportedZh.next).toBe(inChinese(nOf(zh.given, SPRING), SPRING));

    const en = await paired([SPRING, NEAP, PENGUINS, GULLS_ZH].join("\n\n"));
    await lookedInBoth(en.agent);
    const reportedEn = await report(
      en.agent,
      en.mindId,
      en.given.task,
      notFound(en.given, (text) =>
        text === GULLS_ZH ? "文档没有提到海鸥。" : "The Documents say nothing of it.",
      ),
    );
    expect(reportedEn).toMatchObject({ marked: 4, unconfirmed: [], unreported: [] });
    expect(reportedEn.next).toBe(inEnglish(nOf(en.given, GULLS_ZH), GULLS_ZH));
  });

  // protects=a result whose card shows no explanation in another language isn't asked for again; fails_when=a result with none, an empty one, one that is only a quote, or one no card shows is asked for again for its language
  it("asks nothing again of a result with no explanation, an empty one, only a quote, or one its card doesn't show", async () => {
    const { core, agent, mindId, given } = await paired(
      [SPRING_ZH, NEAP_ZH, PENGUINS_ZH, GULLS_ZH, WRITTEN_ZH, SEALS_ZH].join("\n\n"),
    );
    const twice = await cited(agent, "大潮 每月 两次", "大潮每月出现两次");
    const onlyQuote = "“The range of a spring tide is the largest of the month.”";

    await lookedInBoth(agent);
    const reported = await report(agent, mindId, given.task, [
      { n: 1, verdict: "supported", cites: [twice] },
      { n: 2, verdict: "not found", explanation: "  " },
      { n: 3, verdict: "not found", explanation: onlyQuote },
      // Supported on no Citation is marked Not checked, whose card gives no explanation.
      { n: 4, verdict: "supported", explanation: "Gulls fly south in winter." },
      { n: 5, verdict: "nothing to check", explanation: "It only says when the note was written." },
      { n: 6, verdict: "not found", explanation: "The Documents say nothing of seals." },
    ]);
    expect(reported).toMatchObject({ marked: 5, unconfirmed: [4], unreported: [] });
    expect(reported.next?.split("\n").slice(1)).toEqual(inChinese(6, SEALS_ZH).split("\n"));
    expect(await cards(core, mindId)).toEqual(
      new Map([
        [SPRING_ZH, { state: "supported", explains: null }],
        [NEAP_ZH, { state: "unsupported", explains: null }],
        [PENGUINS_ZH, { state: "unsupported", explains: onlyQuote }],
        [GULLS_ZH, { state: "not-checked", explains: null }],
        [SEALS_ZH, { state: "unsupported", explains: "The Documents say nothing of seals." }],
      ]),
    );
  });
});

describe("a check the User asks of their own AI, on a Chinese Note they wrote (#3886)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=the AI the User asked may send again the explanation IncarnaMind asked for in the Note's language; fails_when=the first report ends the ask, so the corrected one is refused and the card keeps the other language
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
    ).toMatchObject({ marked: 2, next: inChinese(spring, SPRING_ZH) });

    expect(
      await report(agent, mind.id, given.task, [
        { n: spring, verdict: "supported", cites: [twice], explanation: "文档写的是每月两次。" },
      ]),
    ).toMatchObject({ marked: 1, next: COUNTED });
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

/** A Note the User wrote, in Chinese unless `paragraphs` say, in a Folder their Claude Code reaches, with no model set up. */
async function written(
  adapters: Parameters<typeof startAgentsCore>[1] = {},
  paragraphs = [SPRING_ZH, PENGUINS_ZH],
) {
  const { core } = await startAgentsCore(checkingModel({}), adapters, { modelSetUp: false });
  const sources = await createSourceFolder();
  const [tides] = await addAndProcess(core, [await writeSourceFile(sources, "潮汐.md", TIDES_ZH)]);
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
  const mind = await core.createMind({ title: "潮汐笔记", folderId: coast.id });
  const client = await connectToMind(core, mind.id);
  writeMind(
    client,
    paragraphs.map((text) => note(text)),
  );
  await client.settled();
  return { core, pairing, launch, mindId: mind.id };
}

/** One report on a Chinese Note: spring explained in English, the penguins in Chinese. */
async function reportedOnce(agent: Agent, mindId: string) {
  const given = structured<Task>(
    await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
  );
  const twice = await cited(agent, "大潮 每月 两次", "大潮每月出现两次");
  const reported = await report(agent, mindId, given.task, [
    { n: nOf(given, SPRING_ZH), verdict: "supported", cites: [twice], explanation: ENGLISH },
    { n: nOf(given, PENGUINS_ZH), verdict: "not found", explanation: "文档没有提到企鹅。" },
  ]);
  return { given, reported };
}

const ENGLISH = "It says twice a month.";

describe("a check that ends without reporting again what it was asked to explain (#3886)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a check of the User's own Claude Code that ends without the resend leaves every sentence its mark, the explanation as sent; fails_when=the result asked about is left unmarked, so the sentence reads as never checked
  it("keeps every mark when the User's own Claude Code ends its check without reporting again", async () => {
    const reports: Reported[] = [];
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      purge: async () => true,
      choosesModes: (client) => client === "claude-code",
      status: async () => ({ kind: "ready" }),
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        reports.push((await reportedOnce(agent, mindId)).reported);
        return { kind: "finished", reply: "" };
      },
    };
    const { core, mindId } = await written({ ownAi });
    const ends: OwnAiCheckEnd[] = [];
    core.on("agents.ownCheck", (end) => ends.push(end));

    expect((await core.checkWithOwnAi(mindId)).kind).toBe("started");
    await expect.poll(() => ends.length).toBe(1);
    expect(ends[0]?.outcome).toBe("landed");
    expect(reports).toEqual([expect.objectContaining({ marked: 2, unreported: [] })]);
    expect(reports[0]?.next).toBe(inChinese(1, SPRING_ZH));
    expect(await cards(core, mindId)).toEqual(
      new Map([
        [SPRING_ZH, { state: "supported", explains: ENGLISH }],
        [PENGUINS_ZH, { state: "unsupported", explains: "文档没有提到企鹅。" }],
      ]),
    );
  });

  // protects=a check the User asked that ends without the resend keeps every mark, and its ask ends as any ask does; fails_when=the sentence asked about is left unmarked, or the ask stands for good
  it("keeps every mark on a check the User asked, and the ask ends at its time", async () => {
    const clock = manualClock();
    const { core, pairing, launch, mindId } = await written({ now: clock.now });
    const agent = await connectLegacyAgent(launch);
    await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });

    const { reported } = await reportedOnce(agent, mindId);
    expect(reported).toMatchObject({ marked: 2, unreported: [], next: inChinese(1, SPRING_ZH) });
    expect((await cards(core, mindId)).get(SPRING_ZH)).toEqual({
      state: "supported",
      explains: ENGLISH,
    });

    clock.advance(ASKED_CHECK_MS + 1);
    const over = (await agent.callTool({
      name: "check_mind_yourself",
      arguments: { mindId },
    })) as { isError?: boolean };
    expect(over.isError).toBe(true);
    expect((await cards(core, mindId)).size).toBe(2);
  });
});

describe("a check of a reply in the Note's conversation, written in another language than the Note (#3886)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a reply's check asks for explanations in the language of the reply its marks are on; fails_when=the conversation's Note decides it, so a Chinese reply in an English Note keeps English explanations, or its Chinese ones are asked for in English
  it("asks for explanations in the reply's own language, not its Note's", async () => {
    const reports: Reported[] = [];
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      purge: async () => true,
      choosesModes: (client) => client === "claude-code",
      status: async () => ({ kind: "ready" }),
      async run(request) {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        const targetId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
        if (!targetId.startsWith("reply:")) {
          return {
            kind: "finished",
            reply: "大潮每月出现两次。大潮的潮差是一个月中最大的。",
          };
        }
        const given = structured<Task>(
          await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: targetId } }),
        );
        const twice = await cited(agent, "大潮 每月 两次", "大潮每月出现两次");
        const largest = await cited(agent, "大潮 潮差 最大", "大潮的潮差是一个月中最大的。");
        const results = (spring: string) =>
          given.sentences.map(({ n }, index) =>
            index === 0
              ? { n, verdict: "supported", cites: [twice], explanation: spring }
              : {
                  n,
                  verdict: "supported",
                  cites: [largest],
                  explanation: "文档写的是大潮潮差最大。",
                },
          );
        reports.push(await report(agent, targetId, given.task, results(ENGLISH)));
        reports.push(await report(agent, targetId, given.task, results("文档写的是每月两次。")));
        return { kind: "finished", reply: "Checked." };
      },
    };
    const { core, mindId } = await written({ ownAi }, [SPRING, NEAP]);
    const turns: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => turns.push(event));
    const ends: ReplyCheckEnd[] = [];
    core.on("agents.replyCheck", (event) => ends.push(event));

    await core.askInNote({ mindId, words: "大潮多久一次？" });
    await expect.poll(() => turns.some((each) => each.state !== "working")).toBe(true);
    const turn = turns.find((each) => each.state !== "working");
    expect(turn?.citations).toEqual([]);
    // The reply's Check is the one press every item has (#4170).
    const reply = { kind: "reply", turnId: turn?.turnId ?? "" } as const;
    expect(await core.checkStates([reply])).toMatchObject([{ kind: "not-checked" }]);
    await core.checkItem({ item: reply });
    await expect.poll(() => ends.length).toBe(1);
    expect(ends[0]?.outcome).toBe("landed");
    expect(await core.checkStates([reply])).toMatchObject([{ kind: "checked", total: 2, look: 0 }]);

    expect(reports[0]).toMatchObject({
      marked: 2,
      next: [
        translate("en", "agents.check.replyExplainInChinese", { sentences: "1" }),
        translate("en", "agents.check.sentenceHeld", { n: "1", text: SPRING_ZH }),
      ].join("\n"),
    });
    expect(reports[1]).toMatchObject({ marked: 2, next: null });
    const checked = (await core.noteTurnsForMind(mindId)).find((each) => each.id === turn?.turnId);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, checked?.checkDoc ?? new Uint8Array());
    const spans = claimSpans(readMind({ blocks: doc.getXmlFragment(MIND_CONTENT_FIELD) }), null);
    expect(spans.map((span) => [span.check.state, span.check.says])).toEqual([
      ["supported", "文档写的是每月两次。"],
      ["supported", "文档写的是大潮潮差最大。"],
    ]);
    doc.destroy();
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
