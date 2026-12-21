/**
 * In call help, a ✓ means the app found a Citation's quote word for word in its Passage, never
 * that a sentence the model wrote was judged (#2847): a press is never judged, each Citation keeps
 * the check its quote got when it was recorded, from the cite on, and the panel draws that quote
 * under the line that cites it. Through the core's public interface, as the floating panel asks and
 * reads; `quoteLines` is the panel's own rule.
 */
import { describe, expect, test, vi } from "vitest";
import {
  CLAIM_CHECK_MARK,
  type ConversationAnswer,
  type ConversationAskResult,
  type Core,
  type Meeting,
  type MeetingHelpKind,
} from "../../src/core";
import { asQuoteChecked, pageBlocks, withAnswerChecks } from "../../src/shared/answerBlocks";
import type { NodeJSON } from "../../src/shared/blockJson";
import { markersOf, momentFound, quoteLines, quoteState } from "../../src/shared/helpQuotes";
import { readHelpReply } from "../../src/shared/helpReplyRead";
import { answerJudged, shownPassages } from "../helpers/citations";
import { createTempDataFolder, queryDatabase, startCore } from "../helpers/core";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "../helpers/documents";
import {
  type GenerateCall,
  type GeneratedReply,
  type ModelCall,
  scriptedModel,
  scriptedModels,
  unscripted,
} from "../helpers/models";
import { transcribingCore, until } from "../helpers/transcription";

const SECOND = 1000;
const PRICE = "Enterprise plan: $45 per seat a month, single sign-on included.";
/** Its last line is what the call's newest lines are about, so the sheet is found ahead for them. */
const SHEET = `Price sheet 2026\n\nTeam plan: $25 per seat a month.\n${PRICE}\nThe launch moves to the eighteenth of November for every plan.`;
/** A quote the sheet doesn't hold. */
const NOWHERE = "Every Enterprise seat comes with free onboarding.";

const block = (text: string, tag: string) =>
  new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(text)?.[1] ?? "";

interface Verdict {
  verdict: "supported" | "unsupported" | "contradicted";
  kind?: "fact" | "opinion";
  quoted?: "states" | "other";
}

/** A batch's reply: each sentence as the first of `verdicts` whose words it holds says, else supported. */
function batchOf(call: GenerateCall, verdicts: readonly [string, Verdict][]): { text: string } {
  const sentences = [
    ...call.prompt.matchAll(/<sentence number="(\d+)">\n([\s\S]*?)\n<\/sentence>/g),
  ];
  return {
    text: JSON.stringify({
      sentences: sentences.map(([, number, sentence = ""]) => {
        const plan = verdicts.find(([words]) => sentence.includes(words))?.[1] ?? {
          verdict: "supported",
        };
        return {
          number: Number(number),
          kind: plan.kind ?? "fact",
          verdict: plan.verdict,
          roles: "same",
          time: "same",
          quoted: plan.quoted ?? "states",
          says: plan.verdict === "supported" ? null : "The price sheet says something else.",
        };
      }),
    }),
  };
}

interface Marking {
  /** The reply, or the reply given the call's newest line, which a "call" record quotes. */
  reply: string | ((heard: string) => string);
  /** What each marker quotes: the price line found ahead, the call's newest line, or words neither holds. */
  records?: readonly { marker: number; from: "sheet" | "call" | "nowhere" }[];
  verdicts?: readonly [string, Verdict][];
  /** The batch's reply instead of `verdicts`', given theirs: an error, or one held. */
  judge?(call: GenerateCall, judged: { text: string }): GeneratedReply;
  /** The reply's text stops after this many characters, or as many as its text gives, until `until` resolves. */
  pause?: {
    after: number | ((text: string) => number);
    until: Promise<void>;
    reached?: () => void;
  };
  /** What the call says instead of the fake engine's own lines. */
  said?: { lines: readonly string[]; theirLines: readonly string[] };
  /**
   * Asked once more for the Citations the reply left out: the price line for the sentence of the
   * reply's first line, held from the request's start until `until` resolves.
   */
  asked?: { until: Promise<void>; reached(): void };
}

/** A model that records its Citations, writes `reply`, and judges its sentences as `given` says. */
function markingModel(given: Marking, calls: ModelCall[], batches: GenerateCall[]) {
  return scriptedModel(
    (call) => {
      calls.push(call);
      if (given.asked && call.question === "unmarked-quotes") {
        const sentence = (block(call.prompt, "answer").split("\n")[0] ?? "").replace(/^★\s*/u, "");
        const passage = [
          ...call.prompt.matchAll(/<passage id="([^"]+)">\n([\s\S]*?)\n<\/passage>/g),
        ].find(([, , text = ""]) => text.includes(PRICE))?.[1];
        const citations = passage ? [{ sentence, passage, quote: PRICE }] : [];
        const { until, reached } = given.asked;
        return { text: JSON.stringify({ citations }), pause: { after: 0, until, reached } };
      }
      const [sheet] = shownPassages(block(call.prompt, "found-in-documents"));
      const heard = shownPassages(block(call.prompt, "live-transcript")).at(-1);
      const newest = (heard?.text.split("\n").at(-1) ?? "").replace(/^\[[^\]]*\]\s*/, "");
      const text = typeof given.reply === "function" ? given.reply(newest) : given.reply;
      if (call.results.some((result) => result.tool === "cite")) {
        const { pause } = given;
        if (!pause) return { text };
        const after = typeof pause.after === "number" ? pause.after : pause.after(text);
        return { text, pause: { ...pause, after } };
      }
      const citations = (given.records ?? [{ marker: 1, from: "sheet" }]).flatMap((record) => {
        const passage = record.from === "call" ? heard : sheet;
        if (!passage) return [];
        const quote = record.from === "sheet" ? PRICE : record.from === "call" ? newest : NOWHERE;
        return [{ marker: record.marker, passage: passage.id, quote }];
      });
      return citations.length > 0 ? { calls: [{ tool: "cite", input: { citations } }] } : { text };
    },
    {
      generate: (call) => {
        // Stop starts the Transcript's own work (its tags, the notes filled in), none of it this test's.
        if (call.question === undefined) return { error: { status: 500, message: "Not here." } };
        if (call.question !== "sentence-batch") return unscripted(call.question, call.system);
        batches.push(call);
        const judged = batchOf(call, given.verdicts ?? []);
        return given.judge?.(call, judged) ?? judged;
      },
    },
  );
}

/**
 * A meeting recording, with the price sheet in its Library, its help answered by `given`, on a
 * model in Ollama unless `cloud` names an Anthropic one.
 */
async function setUp(given: Marking, cloud?: string) {
  const calls: ModelCall[] = [];
  const batches: GenerateCall[] = [];
  const dataDir = await createTempDataFolder();
  const models = scriptedModels(markingModel(given, calls, batches));
  const { core, record } = await transcribingCore(dataDir, {
    createChatModel: models.createChatModel,
    ...(given.said && { engine: given.said }),
  });
  const saved = await core.saveChatProvider(
    cloud
      ? { kind: "anthropic", apiKey: "sk-ant-test", modelId: cloud }
      : { kind: "ollama", modelId: "local-model" },
  );
  if (saved.service) {
    core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
    await core.allowDataFlow("chat", saved.service.id);
  }
  const sources = await createSourceFolder();
  const added = await core.addDocuments([await writeSourceFile(sources, "Price sheet.txt", SHEET)]);
  await waitForProcessing(
    core,
    added.documents.map((document) => document.id),
  );
  const meeting = await core.createMeeting();
  await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
  record(9 * SECOND);
  await until(core, meeting.id, (transcript) => transcript.lines >= 4);
  return { core, meeting, calls, batches, dataDir, models, sheet: added.documents[0]?.id ?? "" };
}

async function answerOf(core: Core, conversationId: string, answerId: string) {
  const { messages } = await core.getConversation(conversationId);
  const answer = messages.find((message) => message.id === answerId);
  if (answer?.kind !== "answer") throw new Error("No reply.");
  return answer;
}

/** Presses a button: the reply as it ends, and as it is once nothing more settles on it. */
const pressed = (core: Core, meeting: Meeting, kind: MeetingHelpKind) =>
  repliedTo(core, () => core.askMeetingHelp({ meetingId: meeting.id, kind }));

/** A question typed in the panel's field (#2925), as `pressed` presses a button. */
const questioned = (core: Core, meeting: Meeting, text: string) =>
  repliedTo(core, () => core.askMeetingQuestion({ meetingId: meeting.id, text }));

async function repliedTo(core: Core, ask: () => Promise<ConversationAskResult>) {
  const ended = new Set<string>();
  const stop = core.on("answer.finished", ({ answerId }) => ended.add(answerId));
  const asked = await ask();
  if (!asked.asked) throw new Error("Not asked.");
  await vi.waitFor(
    () => {
      if (!ended.has(asked.answerId)) throw new Error("The reply hasn't ended.");
    },
    { timeout: 20_000, interval: 5 },
  );
  stop();
  const ids = { conversationId: asked.conversation.id, answerId: asked.answerId };
  return {
    ids,
    atEnd: await answerOf(core, ids.conversationId, ids.answerId),
    judged: () => answerJudged(core, ids.conversationId, ids.answerId),
  };
}

/**
 * A press whose reply's text pauses after `after` characters, once its Citations are recorded: the
 * reply as the panel reads it there, still written, then as it ends.
 */
async function pausedPress(
  given: Omit<Marking, "pause">,
  after: number | ((text: string) => number),
  /** A button, or a question typed in the panel's field (#2925). */
  kind: MeetingHelpKind | { typed: string } = "answer",
  meanwhile?: (core: Core, sheet: string) => Promise<void>,
  /** How many Citations the reply holds by its pause, read once all are there. */
  holds = 1,
) {
  let release = () => {};
  let reached = () => {};
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  const there = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const set = await setUp({ ...given, pause: { after, until, reached } });
  const asked =
    typeof kind === "string"
      ? await set.core.askMeetingHelp({ meetingId: set.meeting.id, kind })
      : await set.core.askMeetingQuestion({ meetingId: set.meeting.id, text: kind.typed });
  if (!asked.asked) throw new Error("Not asked.");
  await there;
  const ids = { conversationId: asked.conversation.id, answerId: asked.answerId };
  const written = await vi.waitFor(
    async () => {
      const answer = await answerOf(set.core, ids.conversationId, ids.answerId);
      expect(answer.status).toBe("streaming");
      expect(answer.text.length).toBeGreaterThan(0);
      expect(answer.citations.length).toBeGreaterThanOrEqual(holds);
      return answer;
    },
    { timeout: 20_000, interval: 5 },
  );
  await meanwhile?.(set.core, set.sheet);
  release();
  // A quote's check shows from the cite, so the reply reads settled before it ends: wait for its end.
  await vi.waitFor(
    async () =>
      expect((await answerOf(set.core, ids.conversationId, ids.answerId)).status).not.toBe(
        "streaming",
      ),
    { timeout: 20_000, interval: 5 },
  );
  const ended = await answerJudged(set.core, ids.conversationId, ids.answerId);
  return { ...set, written, ended };
}

/** Each Citation's check, and whether its quote line shows ✓ as the panel draws it. */
const marks = (answer: ConversationAnswer) =>
  answer.citations.map((citation) => ({
    marker: citation.marker,
    check: citation.check,
    passed: quoteState(citation, answer.status) === "found",
  }));

/** The quote lines under each line to say, as the panel draws them: their states and markers. */
const quoteRows = (answer: ConversationAnswer) =>
  readHelpReply(answer.text).map((item) =>
    quoteLines(
      markersOf([item.lead]),
      (marker) => answer.citations.find((each) => each.marker === marker),
      answer.status,
    ).map((line) => ({ markers: line.markers, state: line.state })),
  );

const ENGLISH = "★ Yes, Enterprise is $45 a seat with single sign-on [^1]\n→ answers at once";
const CHINESE = "★ 是的，企业版每个席位每月 45 美元，含单点登录 [^1]\n→ 直接回答，推进通话";

describe("call help's ✓ comes only from a quote the app found (#2847)", { timeout: 60_000 }, () => {
  // protects=a press is never judged: it sends no request of the sentence check, and each Citation keeps its quote's own check, its quote line ✓ where the quote was found, in English and Chinese; fails_when=a check request goes out for a press, or a Citation waits for one; no_claim=whether the model's sentence says what its quote does.
  test.each([
    ["English", ENGLISH],
    ["Chinese", CHINESE],
  ])("in %s, a press sends no check request and keeps its quote's check", async (_, reply) => {
    const { core, meeting, batches } = await setUp({ reply });
    const { atEnd, judged } = await pressed(core, meeting, "answer");
    const settled = await judged();

    expect(batches).toEqual([]);
    expect(atEnd.citations.map((citation) => citation.check)).toEqual(["found"]);
    expect(settled.citations[0]?.judgedAt).toBeUndefined();
    expect(marks(settled)).toEqual([{ marker: 1, check: "found", passed: true }]);
    expect(quoteRows(settled)).toEqual([[{ markers: [1], state: "found" }]]);
  });

  // protects=a Citation's quote check is the one made when the cite lands, shown while the reply is still written, and the one the end keeps, for a quote found on a Document, one found on the call and one not found, so the ✓ comes with its quote and never moves at the end, in English and Chinese; fails_when=a Citation reads checking while written, or its check at the end differs from the cite's; no_claim=how soon a model cites.
  test.each([
    [
      "English",
      "★ Yes, Enterprise is $45 a seat [^1]\n→ answers at once\n\nThey asked about the price [^2] [^3]\n→ buys time",
    ],
    [
      "Chinese",
      "★ 是的，企业版每个席位 45 美元 [^1]\n→ 直接回答\n\n他们问了价格 [^2] [^3]\n→ 争取时间",
    ],
  ])("in %s, the cite's check is shown at once and kept at the end", async (_, reply) => {
    const { written, ended } = await pausedPress(
      {
        reply,
        records: [
          { marker: 1, from: "sheet" },
          { marker: 2, from: "call" },
          { marker: 3, from: "nowhere" },
        ],
      },
      reply.length - 4,
    );
    const checks = (answer: ConversationAnswer) =>
      answer.citations.map(({ marker, check, checkReason }) => ({ marker, check, checkReason }));
    expect(checks(written)).toEqual([
      { marker: 1, check: "found", checkReason: null },
      { marker: 2, check: "found", checkReason: null },
      { marker: 3, check: "not-found", checkReason: "quote-not-on-pages" },
    ]);
    expect(checks(ended)).toEqual(checks(written));
    expect(quoteRows(written)).toEqual([
      [{ markers: [1], state: "found" }],
      [
        { markers: [2], state: "found" },
        { markers: [3], state: "not-found" },
      ],
    ]);
  });

  // protects=the first of the two named cases where the end differs from the cite: words the reply puts in quotation marks that its cited place doesn't hold make the number not found at the end, with its reason, while the Citation's own quote keeps the ✓ it had from the cite beneath it, in English and Chinese; fails_when=the quote line loses its ✓, or the number keeps a found look; no_claim=how often a model misquotes.
  test.each([
    [
      "English",
      "★ Enterprise comes with “free onboarding for every single seat” at $45 [^1]\n→ answers at once",
    ],
    // The quoted words in the sheet's own language: in another they would read as a translation.
    ["Chinese", "★ 企业版包含 “free onboarding for every single seat”，45 美元 [^1]\n→ 直接回答"],
  ])(
    "in %s, quoted words the place doesn't hold: the number ends not found, the quote keeps ✓",
    async (_, reply) => {
      const { written, ended } = await pausedPress({ reply }, reply.length - 4);

      expect(written.citations.map(({ check }) => check)).toEqual(["found"]);
      expect(ended.citations.map(({ check, checkReason }) => ({ check, checkReason }))).toEqual([
        { check: "not-found", checkReason: "quoted-words-not-on-pages" },
      ]);
      expect(quoteRows(ended)).toEqual([[{ markers: [1], state: "found" }]]);
    },
  );

  // protects=the second named case: a Document deleted while the reply is written leaves its Citation can't check at the end, the end's check winning over the cite's, and its quote line says so with no ✓; fails_when=the line keeps the ✓ the cite gave a Document that is gone; no_claim=how often a Document goes during a press.
  test("a Document deleted while the reply is written: the end's check, can't check, wins", async () => {
    const { written, ended } = await pausedPress(
      { reply: ENGLISH },
      ENGLISH.length - 4,
      "answer",
      async (core, sheet) => core.deleteDocument(sheet),
    );

    expect(written.citations.map(({ check }) => check)).toEqual(["found"]);
    expect(ended.citations.map(({ check, checkReason }) => ({ check, checkReason }))).toEqual([
      { check: "cant-check", checkReason: "document-removed" },
    ]);
    expect(quoteRows(ended)).toEqual([[{ markers: [1], state: "cant-check" }]]);
  });

  // protects=a number the model writes and never cites shows while the reply is written, with the room its quote would take, and is gone when the reply ends, as on main, its room with it; fails_when=the number stays with no Citation, or its room is left empty; no_claim=how often a model leaves a number uncited.
  test("a number never cited keeps a room while written, and the end takes both away", async () => {
    const reply =
      "★ Yes, Enterprise is $45 a seat [^1], and the launch moves to November [^2]\n→ answers at once";
    const { written, ended } = await pausedPress({ reply }, reply.length - 4);

    expect(written.text).toContain("[^2]");
    expect(quoteRows(written)).toEqual([
      [
        { markers: [1], state: "found" },
        { markers: [2], state: "waiting" },
      ],
    ]);
    expect(ended.text).not.toContain("[^2]");
    expect(quoteRows(ended)).toEqual([[{ markers: [1], state: "found" }]]);
  });

  // protects=a reading's plain moment of the call is read as soon as its line is finished: words the call did say are found then, and words it never said make the number not found then, as the end will, so the ✓ or the call's own words come while the reply is still written, in English and Chinese; fails_when=the moment waits for the reply's end, or reads otherwise than the end; no_claim=how a model words a reading.
  test.each([
    [
      "English",
      "said",
      (heard: string) =>
        `★ They want a lower price\n0:02 “${heard}” [^1]\n→ offer the two-year term`,
    ],
    ["Chinese", "said", (heard: string) => `★ 对方想压价\n0:02 “${heard}” [^1]\n→ 先给阶梯价`],
    [
      "English",
      "never said",
      () =>
        "★ They want a lower price\n0:02 “We will sign this week” [^1]\n→ offer the two-year term",
    ],
    // A Chinese reply on this English call quotes the call's words as said: in Chinese they would
    // read as a translation.
    [
      "Chinese",
      "never said",
      () => "★ 对方想压价\n0:02 “We will sign this week” [^1]\n→ 先给阶梯价",
    ],
  ] as const)(
    "in %s, a moment the call %s is read once its line is finished",
    async (_, said, reply) => {
      const heardOf = (text: string) => /“([^”]*)”/u.exec(text)?.[1] ?? "";
      const { written, ended } = await pausedPress(
        {
          reply,
          records: [{ marker: 1, from: "call" }],
        },
        (text) => text.indexOf("\n→") + 2,
        "want",
      );
      const citation = written.citations[0];
      if (said === "said") {
        expect(citation?.check).toBe("found");
        expect(citation && momentFound(heardOf(written.text), citation)).toBe(true);
        expect(ended.citations[0]?.quotedWordsFound).toEqual(citation?.quotedWordsFound);
      } else {
        expect(citation?.check).toBe("not-found");
        expect(citation?.checkReason).toBe("quoted-words-not-on-pages");
        expect(ended.citations[0]?.checkReason).toBe("quoted-words-not-on-pages");
      }
    },
  );

  test("kept into the Note, a reply carries its quotes' checks, as an Answer added from the assistant does", async () => {
    const reply = `${ENGLISH}\n\nI'll confirm the price in writing today [^2]\n→ buys time`;
    const { core, meeting } = await setUp({
      reply,
      records: [
        { marker: 1, from: "sheet" },
        { marker: 2, from: "nowhere" },
      ],
    });
    const after = await (await pressed(core, meeting, "answer")).judged();

    const states: unknown[] = [];
    const collect = (nodes: readonly NodeJSON[]) => {
      for (const node of nodes) {
        for (const mark of node.marks ?? []) {
          if (mark.type === CLAIM_CHECK_MARK) states.push((mark.attrs as { state: string }).state);
        }
        collect(node.content ?? []);
      }
    };
    collect(withAnswerChecks(pageBlocks(after), after, null));

    expect(after.citations.map((citation) => citation.check)).toEqual(["found", "not-found"]);
    expect([...new Set(states)].sort()).toEqual([]);
  });

  // protects=a ✓ only where what is stored proves the quote found: a reply that ended with a quote not found, its row then left as a build that judged sentences wrote it mid-reply (being written, every Citation checking), reads with no ✓ at the next start, stopped with its Citations checking, and none at the start after, its Citations not checked; a found quote on a reply that ended keeps its ✓ through both (#2847); fails_when=a stopped reply's checking or not checked Citation shows ✓, or the ended reply's found quote loses it; no_claim=Check again, which the earlier-calls tests cover.
  test("a reply left being written reads with no ✓ at the next two starts; one that ended keeps its ✓", async () => {
    const reply = `${ENGLISH}\n\nI'll confirm the term in writing today [^2]\n→ buys time`;
    const records = [
      { marker: 1, from: "sheet" },
      { marker: 2, from: "nowhere" },
    ] as const;
    const { core, meeting, dataDir, models } = await setUp({ reply, records });
    const ended = await pressed(core, meeting, "answer");
    const left = await pressed(core, meeting, "answer");
    expect(marks(left.atEnd)).toEqual([
      { marker: 1, check: "found", passed: true },
      { marker: 2, check: "not-found", passed: false },
    ]);
    core.close();
    queryDatabase(
      dataDir,
      "UPDATE conversation_messages SET status = 'streaming', citations = ? WHERE id = ? RETURNING id",
      [
        JSON.stringify(
          left.atEnd.citations.map((citation) => ({
            ...citation,
            check: "checking",
            checkReason: null,
          })),
        ),
        left.ids.answerId,
      ],
    );

    const both = async (started: Core) => [
      marks(await answerOf(started, ended.ids.conversationId, ended.ids.answerId)),
      marks(await answerOf(started, left.ids.conversationId, left.ids.answerId)),
      (await answerOf(started, left.ids.conversationId, left.ids.answerId)).status,
    ];
    const kept = [
      { marker: 1, check: "found", passed: true },
      { marker: 2, check: "not-found", passed: false },
    ];
    const next = startCore(dataDir, { createChatModel: models.createChatModel });
    expect(await both(next)).toEqual([
      kept,
      [
        { marker: 1, check: "checking", passed: false },
        { marker: 2, check: "checking", passed: false },
      ],
      "stopped",
    ]);
    next.close();
    const after = startCore(dataDir, { createChatModel: models.createChatModel });
    expect(await both(after)).toEqual([
      kept,
      [
        { marker: 1, check: "not-checked", passed: false },
        { marker: 2, check: "not-checked", passed: false },
      ],
      "stopped",
    ]);
  });
});

/** Each write of a press's reply, as every window hears of it, from the first. */
function writesOf(core: Core): (answerId: string) => ConversationAnswer[] {
  const written: ConversationAnswer[] = [];
  core.on("conversation.message", (message) => {
    if (message.kind === "answer") written.push(message);
  });
  return (answerId) => written.filter((each) => each.id === answerId);
}

const NUMBER = /\[\^\d+\]/u;
const withoutNumbers = (text: string) => text.replace(/ ?\[\^\d+\]/gu, "");

/** Options with no number, the first in its own words about the price line: too few of them for the app to cite it unasked. */
const OWN_WORDS = {
  en: "★ Yes, Enterprise runs $45 per seat each month, and single sign-on comes built in for every team, however large, without any extra setup fee or separate contract\n→ answers at once\n\nCould you tell me what matters most to you here?\n→ learns their priority",
  zh: "★ 是的，企业版每个席位每月 45 美元，单点登录也一并包含，不论团队多大都不用另付设置费，也不必另签合同\n→ 直接回答\n\n能多说说你最看重哪一点吗？\n→ 了解对方重点",
};

/** An option citing the price line, then quoting it again with no number of its own. */
const QUOTED_AGAIN = {
  en: `★ Yes, it's $45 a seat [^1]. As the sheet puts it, “${PRICE}”\n→ answers at once\n\nCould you tell me what matters most to you here?\n→ learns their priority`,
  zh: `★ 是的，每个席位 45 美元 [^1]。价目表上写着“${PRICE}”\n→ 直接回答\n\n能多说说你最看重哪一点吗？\n→ 了解对方重点`,
};

/** The reply's last write and the reply read again: what the panel draws from each. */
const asDrawn = (answer: ConversationAnswer) => ({
  status: answer.status,
  text: answer.text,
  citations: answer.citations,
  rows: quoteRows(answer),
});

describe("Citations the app adds as a reply ends land with its end (#2847)", {
  timeout: 60_000,
}, () => {
  // protects=the third movement allowed while a reply is written: options that came with no number get their Citations from the one request the app sends once more, and the numbers, their quote lines and the reply's end land in one write, each number under the line it belongs to, the reply's words as they stood; until then the reply's text stands whole with no number and no room; the reply read again later is the one that ended, in English and Chinese; fails_when=a number shows before the reply has ended or without its Citation, lands on another line, a line's words change, or the reply read again differs from its last write; no_claim=how often a model leaves its Citations out, which the description counts.
  test.each([
    ["English", OWN_WORDS.en],
    ["Chinese", OWN_WORDS.zh],
  ])("in %s, Citations asked for again land with the end, in one write", async (_, reply) => {
    let release = () => {};
    let reached = () => {};
    const until = new Promise<void>((resolve) => {
      release = resolve;
    });
    const out = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const { core, meeting } = await setUp({ reply, records: [], asked: { until, reached } });
    const writes = writesOf(core);
    const asked = await core.askMeetingHelp({ meetingId: meeting.id, kind: "answer" });
    if (!asked.asked) throw new Error("Not asked.");
    await out;
    const standing = await vi.waitFor(
      () => {
        const last = writes(asked.answerId).at(-1);
        expect(last?.text).toBe(reply);
        return last;
      },
      { timeout: 20_000, interval: 5 },
    );
    expect(standing?.status).toBe("streaming");
    expect(standing?.citations).toEqual([]);
    release();
    await vi.waitFor(() => expect(writes(asked.answerId).at(-1)?.status).toBe("done"), {
      timeout: 20_000,
      interval: 5,
    });

    const all = writes(asked.answerId);
    const numbered = all.filter((each) => NUMBER.test(each.text));
    const [end] = numbered;
    if (!end) throw new Error("No number landed.");
    expect(numbered.map((each) => each.status)).toEqual(numbered.map(() => "done"));
    expect(end.citations.map(({ marker, check }) => ({ marker, check }))).toEqual([
      { marker: 1, check: "found" },
    ]);
    expect(quoteRows(end)).toEqual([[{ markers: [1], state: "found" }], []]);
    expect(withoutNumbers(end.text)).toBe(reply);
    for (const later of all.slice(all.indexOf(end))) expect(asDrawn(later)).toEqual(asDrawn(end));
    const again = await answerOf(core, asked.conversation.id, asked.answerId);
    expect(asDrawn(again)).toEqual(asDrawn(end));
  });

  // protects=the end's edits are written with the end alone: a number the app puts in for a Citation the model gave without one waits for the end, though the app's request for the reply's other Citations is still out, so it never shows in a reply still being written; fails_when=a write before the end shows that number; no_claim=what the request gives, here nothing.
  test("a number the app puts in for a Citation the model gave waits for the end, while a request is out", async () => {
    let release = () => {};
    let reached = () => {};
    const until = new Promise<void>((resolve) => {
      release = resolve;
    });
    const out = new Promise<void>((resolve) => {
      reached = resolve;
    });
    // The second option's number has no Citation, so the app asks once more for one.
    const reply =
      "★ Yes, Enterprise plan is $45 per seat a month, single sign-on included\n→ answers at once\n\nI'll confirm the term in writing today [^3]\n→ buys time";
    const { core, meeting } = await setUp({ reply, asked: { until, reached } });
    const writes = writesOf(core);
    const asked = await core.askMeetingHelp({ meetingId: meeting.id, kind: "answer" });
    if (!asked.asked) throw new Error("Not asked.");
    await out;
    // A write the reply's edits asked for comes 50 ms after them: this gives it four times that.
    // On a slower machine it could only come later, which this test then misses, never fails on.
    await new Promise((resolve) => setTimeout(resolve, 200));
    release();
    await vi.waitFor(() => expect(writes(asked.answerId).at(-1)?.status).toBe("done"), {
      timeout: 20_000,
      interval: 5,
    });

    const placed = writes(asked.answerId).filter((each) => each.text.includes("[^1]"));
    const [end] = placed;
    if (!end) throw new Error("The number never landed.");
    expect(placed.map((each) => each.status)).toEqual(placed.map(() => "done"));
    expect(quoteRows(end)).toEqual([[{ markers: [1], state: "found" }], []]);
  });

  // protects=the join comes first: a Citation the one request adds as the reply ends, quoting the same words of the same place as one already drawn under that line, adds no line: its number joins that quote line, landing with the end, in English and Chinese; fails_when=the added Citation draws a line of its own, its number goes on another line, or it shows before the end; no_claim=which elements the panel keeps, which the renderer test pins.
  test.each([
    ["English", QUOTED_AGAIN.en],
    ["Chinese", QUOTED_AGAIN.zh],
  ])("in %s, an added Citation repeating a drawn quote joins its line", async (_, reply) => {
    let release = () => {};
    let reached = () => {};
    const until = new Promise<void>((resolve) => {
      release = resolve;
    });
    const there = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const { core, meeting } = await setUp({
      reply,
      pause: { after: (text) => text.length, until, reached },
      // The quotation's Citation comes of the one request, which a typed Question's lines are
      // asked about by: code cites no sentence by its words (#3410).
      asked: { until: Promise.resolve(), reached: () => {} },
    });
    const writes = writesOf(core);
    const asked = await core.askMeetingQuestion({
      meetingId: meeting.id,
      text: "What does Enterprise cost?",
    });
    if (!asked.asked) throw new Error("Not asked.");
    await there;
    const shown = await vi.waitFor(
      () => {
        const last = writes(asked.answerId).at(-1);
        expect(last?.text).toBe(reply);
        return last;
      },
      { timeout: 20_000, interval: 5 },
    );
    if (!shown) throw new Error("Not shown.");
    expect(shown.status).toBe("streaming");
    expect(quoteRows(shown)).toEqual([[{ markers: [1], state: "found" }], []]);
    release();
    await vi.waitFor(() => expect(writes(asked.answerId).at(-1)?.status).toBe("done"), {
      timeout: 20_000,
      interval: 5,
    });

    const all = writes(asked.answerId);
    const end = all.at(-1);
    if (!end) throw new Error("No end.");
    const joined = all.filter((each) => each.text.includes("[^2]"));
    expect(joined.length).toBeGreaterThan(0);
    expect(joined.map((each) => each.status)).toEqual(joined.map(() => "done"));
    const [first, added] = end.citations;
    expect(added).toMatchObject({
      marker: 2,
      passageId: first?.passageId,
      quote: first?.quote,
      location: first?.location,
    });
    expect(quoteRows(end)).toEqual([[{ markers: [1, 2], state: "found" }], []]);
  });
});

describe("a question typed during the call (#2925)", { timeout: 60_000 }, () => {
  // protects=a question typed in the panel is drawn as a press is: it sends no request of the sentence check, its Citation keeps its quote's own check, and its quote line shows ✓ only where the quote was found, in English and Chinese; fails_when=a check request goes out for a typed question, or its ✓ waits for a verdict; no_claim=whether the model's sentence says what its quote does.
  test.each([
    {
      language: "English",
      question: "How much is the Enterprise plan per seat?",
      reply: "The Enterprise plan is $45 per seat a month, with single sign-on [^1]",
    },
    {
      language: "Chinese",
      question: "Enterprise plan 每个席位多少钱？",
      reply: "企业版每个席位每月 45 美元，含单点登录 [^1]",
    },
  ])(
    "in $language, its answer cites the Document fact found ahead for the question, with no check request, its ✓ beside the quote found",
    async ({ question, reply }) => {
      const { core, meeting, calls, batches } = await setUp({ reply });

      const { atEnd, judged } = await questioned(core, meeting, question);
      const after = await judged();

      const [first] = calls;
      expect(first?.prompt).toContain("typed a question about it");
      expect(block(first?.prompt ?? "", "found-in-documents")).toContain(PRICE);
      expect(atEnd).toMatchObject({ status: "done", text: reply });
      expect(batches).toEqual([]);
      expect(after.citations[0]?.judgedAt).toBeUndefined();
      expect(marks(after)).toEqual([{ marker: 1, check: "found", passed: true }]);
      expect(quoteRows(after)).toEqual([[{ markers: [1], state: "found" }]]);
    },
  );

  // protects=a typed reply's line of fact the model left uncited is the line the one request for Citations is asked about, and the Citation it gives, its number and its quote line land with the reply's end in one write, as a press's do (#2847), in English and Chinese; fails_when=the line stays uncited, or a number shows while the reply is still written; no_claim=how often a model leaves a Citation out.
  test.each([
    [
      "English",
      "How much is the Enterprise plan per seat?",
      OWN_WORDS.en.split("\n")[0]?.replace(/^★ Yes, /u, "") ?? "",
    ],
    [
      "Chinese",
      "企业版每个席位多少钱？",
      OWN_WORDS.zh.split("\n")[0]?.replace(/^★ 是的，/u, "") ?? "",
    ],
  ])(
    "in %s, an uncited line of fact gets its Citation from the one request, with the end",
    async (_, question, reply) => {
      let release = () => {};
      let reached = () => {};
      const until = new Promise<void>((resolve) => {
        release = resolve;
      });
      const out = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const { core, meeting } = await setUp({ reply, records: [], asked: { until, reached } });
      const writes = writesOf(core);
      const asked = await core.askMeetingQuestion({ meetingId: meeting.id, text: question });
      if (!asked.asked) throw new Error("Not asked.");
      await out;
      const standing = await vi.waitFor(
        () => {
          const last = writes(asked.answerId).at(-1);
          expect(last?.text).toBe(reply);
          return last;
        },
        { timeout: 20_000, interval: 5 },
      );
      expect(standing?.status).toBe("streaming");
      release();
      await vi.waitFor(() => expect(writes(asked.answerId).at(-1)?.status).toBe("done"), {
        timeout: 20_000,
        interval: 5,
      });

      const all = writes(asked.answerId);
      const numbered = all.filter((each) => NUMBER.test(each.text));
      const [end] = numbered;
      if (!end) throw new Error("No number landed.");
      expect(numbered.map((each) => each.status)).toEqual(numbered.map(() => "done"));
      expect(end.citations.map(({ quote, check }) => ({ quote, check }))).toEqual([
        { quote: PRICE, check: "found" },
      ]);
      expect(quoteRows(end)).toEqual([[{ markers: [end.citations[0]?.marker], state: "found" }]]);
      expect(withoutNumbers(end.text)).toBe(reply);
    },
  );

  // protects=a question typed in the panel is drawn as a press is while its reply is still written: a quote the app found at the cite reads found with its ✓ at once, a quote it didn't find shows in its room with no ✓, and the end keeps both as they were, in English and Chinese; fails_when=a found quote waits for the end, a ✓ shows beside a quote not found, or a ✓ comes or goes at the end; no_claim=how soon a real model cites.
  test.each([
    {
      language: "English",
      question: "How much is the Enterprise plan per seat?",
      reply: "- Enterprise is $45 a seat a month [^1]\n- The lease also covers parking [^2].",
    },
    {
      language: "Chinese",
      question: "Enterprise plan 每个席位多少钱？",
      reply: "- 企业版每个席位每月 45 美元 [^1]\n- 租约还包括停车位 [^2]。",
    },
  ])(
    "in $language, while the reply is written a quote found at the cite shows its ✓, one not found shows none, and the end keeps both",
    async ({ question, reply }) => {
      const { written, ended } = await pausedPress(
        {
          reply,
          records: [
            { marker: 1, from: "sheet" },
            { marker: 2, from: "nowhere" },
          ],
        },
        reply.length - 1,
        { typed: question },
        undefined,
        2,
      );
      const checks = (answer: ConversationAnswer) =>
        answer.citations.map(({ marker, check }) => ({ marker, check }));

      expect(written.status).toBe("streaming");
      expect(checks(written)).toEqual([
        { marker: 1, check: "found" },
        { marker: 2, check: "not-found" },
      ]);
      expect(quoteRows(written)).toEqual([
        [{ markers: [1], state: "found" }],
        [{ markers: [2], state: "not-found" }],
      ]);
      expect(checks(ended)).toEqual(checks(written));
      expect(quoteRows(ended)).toEqual(quoteRows(written));
    },
  );

  // protects=a typed question's quote the Document doesn't hold shows no ✓ beside it, as a press's; fails_when=a quote not found is drawn with ✓; no_claim=what the card's words say.
  test("a quote the Document doesn't hold shows no ✓", async () => {
    const reply = "The Enterprise plan is $45 per seat a month, with free onboarding [^1]";
    const { core, meeting, batches } = await setUp({
      reply,
      records: [{ marker: 1, from: "nowhere" }],
    });
    const after = await (
      await questioned(core, meeting, "How much is the Enterprise plan per seat?")
    ).judged();
    expect(batches).toEqual([]);
    expect(marks(after)).toEqual([{ marker: 1, check: "not-found", passed: false }]);
    expect(quoteRows(after)).toEqual([[{ markers: [1], state: "not-found" }]]);
  });
});

/** The text of a note's Blocks, in order. */
const textIn = (nodes: readonly NodeJSON[]): string =>
  nodes.map((node) => `${node.text ?? ""}${textIn(node.content ?? [])}`).join("");

describe("a reply is kept, checked and read again as the panel shows it (#2925)", {
  timeout: 60_000,
}, () => {
  // protects=an option the model wrapped whole in its own quotation marks, its marker inside the marks or after them, in English and Chinese marks, is kept and checked as the panel shows it, so its Citation keeps its found quote's ✓ as a bare option's does; fails_when=the check reads the option's own words as the Document's and shows its Citation not found, or the reply is kept with the marks the panel doesn't show; no_claim=how often a model wraps an option.
  test.each([
    {
      form: "its marker inside the marks",
      reply: '★ "Yes, Enterprise is $45 a seat with single sign-on [^1]"\n→ answers at once',
      kept: ENGLISH,
    },
    {
      form: "its marker after the marks",
      reply: '★ "Yes, Enterprise is $45 a seat with single sign-on" [^1]\n→ answers at once',
      kept: ENGLISH,
    },
    {
      form: "Chinese marks",
      reply: "★ “是的，企业版每个席位每月 45 美元，含单点登录 [^1]”\n→ 直接回答，推进通话",
      kept: CHINESE,
    },
    {
      form: "bold after its star",
      reply: '★ **"Yes, Enterprise is $45 a seat with single sign-on" [^1]**\n→ answers at once',
      kept: "★ **Yes, Enterprise is $45 a seat with single sign-on [^1]**\n→ answers at once",
    },
  ])(
    "an option wrapped in its own quotation marks, $form, is kept as shown and its quote keeps ✓",
    async ({ reply, kept }) => {
      const { core, meeting } = await setUp({ reply });
      const after = await (await pressed(core, meeting, "answer")).judged();
      expect(after.text).toBe(kept);
      expect(marks(after)).toEqual([{ marker: 1, check: "found", passed: true }]);
    },
  );

  // protects=a reply stored before #2847 whose sentences were left not checked keeps Check the rest after the call has stopped: it judges a wrapped option in the words the panel showed, every place it passes is where it was written, and the note it is then added to holds those words, while a new press is never judged; fails_when=the option goes to the judge or into the note in the model's quotation marks, a passed place moves or is lost, or the press itself sends a check; no_claim=which verdict the judge gives.
  test("after the call stops, Check the rest of a reply stored before and the note read the option as it was shown", async () => {
    const reply = [
      '★ "Yes, Enterprise is $45 a seat with single sign-on [^1]"',
      "→ answers at once",
      "",
      '"I\'ll confirm the Team plan price in writing today [^2]"',
      "→ buys time",
    ].join("\n");
    const { core, meeting, batches, dataDir } = await setUp({
      reply,
      records: [
        { marker: 1, from: "sheet" },
        { marker: 2, from: "sheet" },
      ],
    });
    const first = await (await pressed(core, meeting, "answer")).judged();
    expect(batches).toEqual([]);
    await core.stopMeeting(meeting.id);
    // As a version that judged a press stored it when its checking limit stopped the judging: no
    // operation of this version writes a press's Citation not checked.
    queryDatabase(
      dataDir,
      "UPDATE conversation_messages SET citations = ? WHERE id = ? RETURNING id",
      [
        JSON.stringify(
          first.citations.map((citation) => ({
            ...citation,
            check: "not-checked",
            checkReason: "answer-limit",
          })),
        ),
        first.id,
      ],
    );

    await core.checkAnswerAgain({ conversationId: first.conversationId, answerId: first.id });
    const after = await answerJudged(core, first.conversationId, first.id);

    expect(batches).toHaveLength(1);
    expect(batches[0]?.prompt).toContain("I'll confirm the Team plan price in writing today");
    expect(batches[0]?.prompt).not.toContain("\"I'll confirm");
    expect(after.citations.map((citation) => citation.passedAt)).toEqual([[0], [1]]);
    const note = textIn(pageBlocks(after));
    expect(note).toContain("I'll confirm the Team plan price in writing today");
    expect(note).not.toMatch(/["“”]/);
  });

  // protects=a reading's moment of the call keeps its quotation marks, after a blank line too, and its words are looked for on the call it cites; fails_when=the moment is kept or checked without its marks, so words the call never had pass; no_claim=how a model words a reading.
  test("a reading's moment after a blank line keeps its marks, and words the call never had leave it not found", async () => {
    const reply =
      '★ They want a lower price for the whole team [^1]\n\n"We cannot go above forty dollars this year" [^1]\n→ offer the two-year term';
    const { core, meeting } = await setUp({ reply, records: [{ marker: 1, from: "call" }] });
    const after = await (await pressed(core, meeting, "want")).judged();
    // The reading's first line is the reply's own and loses its marker; its moment keeps its own.
    expect(after.text).toBe(
      '★ They want a lower price for the whole team\n\n"We cannot go above forty dollars this year" [^1]\n→ offer the two-year term',
    );
    expect(after.citations.map((citation) => citation.check)).toEqual(["not-found"]);
  });

  // protects=a reading's first line or an option's "→" line that puts words in quotation marks keeps its marker, so the quote check reads those words as on main: words the call never had leave the Citation not found, and a reply's own line quoting them never shows them with nothing beside it; fails_when=the marker comes off such a line, so its Citation goes and its words stay in quotation marks unchecked; no_claim=how a model quotes.
  test.each([
    {
      kind: "want",
      reply:
        '★ They want a lower price: "We cannot go above forty dollars this year" [^1]\n→ offer the two-year term',
      records: [{ marker: 1, from: "call" }],
      not: 1,
    },
    {
      kind: "want",
      reply: '★ They call the price "far too steep for a pilot" [^1]\n→ offer the two-year term',
      records: [{ marker: 1, from: "call" }],
      not: 1,
    },
    {
      kind: "answer",
      reply:
        '★ Yes, Enterprise is $45 a seat with single sign-on [^1]\n→ they said "we must sign by Friday", so this answers it [^2]',
      records: [
        { marker: 1, from: "sheet" },
        { marker: 2, from: "call" },
      ],
      not: 2,
    },
  ] as const)(
    "a line that quotes words the call never had keeps its marker, its Citation not found: $reply",
    async ({ kind, reply, records, not }) => {
      const { core, meeting } = await setUp({ reply, records });
      const after = await (await pressed(core, meeting, kind)).judged();
      expect(after.text).toBe(reply);
      expect(after.citations.find((citation) => citation.marker === not)?.check).toBe("not-found");
    },
  );

  // protects=a Chinese reading's first line quoting the other side keeps its marker, so the quote check reads the words and, on an English call, takes their marks off as a translation, as on main; fails_when=the marker comes off and the words stay in quotation marks with no Citation beside them; no_claim=how a model translates.
  test("a Chinese reading that quotes the other side keeps its marker, and the quote check reads it", async () => {
    const reply = "★ 对方想压价：“今年我们最多只能出四十美元” [^1]\n→ 先给阶梯价";
    const { core, meeting } = await setUp({ reply, records: [{ marker: 1, from: "call" }] });
    const after = await (await pressed(core, meeting, "want")).judged();
    expect(after.text).toBe("★ 对方想压价：今年我们最多只能出四十美元 [^1]\n→ 先给阶梯价");
    expect(after.citations.map((citation) => citation.marker)).toEqual([1]);
  });

  // protects=a reading's first line or an option's "→" line that quotes words the call did have keeps its marker and its Citation, found by the quote check; fails_when=the marker comes off such a line or the words aren't looked for on the call; no_claim=how a model quotes.
  test.each([
    {
      kind: "want",
      reply: (heard: string) => `★ They asked: "${heard}" [^1]\n→ answer it first`,
      records: [{ marker: 1, from: "call" }],
      marker: 1,
    },
    {
      kind: "want",
      reply: (heard: string) => `★ They put it as "${heard}" [^1]\n→ answer it first`,
      records: [{ marker: 1, from: "call" }],
      marker: 1,
    },
    {
      kind: "answer",
      reply: (heard: string) =>
        `★ Yes, Enterprise is $45 a seat with single sign-on [^1]\n→ they asked "${heard}", so this answers it [^2]`,
      records: [
        { marker: 1, from: "sheet" },
        { marker: 2, from: "call" },
      ],
      marker: 2,
    },
  ] as const)(
    "a line that quotes words the call did have keeps its Citation, found ($kind, [^$marker])",
    async ({ kind, reply, records, marker }) => {
      const { core, meeting } = await setUp({ reply, records });
      const after = await (await pressed(core, meeting, kind)).judged();
      expect(after.text).toContain(`[^${marker}]`);
      expect(after.citations.find((citation) => citation.marker === marker)?.check).toBe("found");
    },
  );

  // protects=words quoted inside an option, not on the cited page, still read as a quotation and make its number not found, in English and Chinese marks, while the Citation's own quote keeps its ✓ beneath; fails_when=the option's own marks taken off hide a quotation inside it; no_claim=what a model quotes.
  test.each([
    {
      marks: "English marks inside straight ones",
      reply:
        '★ "Enterprise comes with “free onboarding for every single seat” at $45 [^1]"\n→ answers at once',
    },
    // In the page's own language: Chinese words on the English sheet read as a translation.
    {
      marks: "Chinese marks inside curly ones",
      reply:
        "★ “Enterprise comes with 「free onboarding for every single seat」 at $45 [^1]”\n→ answers at once",
    },
  ])(
    "words quoted inside an option and not on its page still read not found: $marks",
    async ({ reply }) => {
      const { core, meeting } = await setUp({ reply });
      const after = await (await pressed(core, meeting, "answer")).judged();
      expect(after.citations.map((citation) => citation.check)).toEqual(["not-found"]);
      expect(marks(after)[0]?.passed).toBe(true);
    },
  );

  test("asQuoteChecked and withAnswerChecks carry supported, unsupported (with covered/uncovered/missing), calculated, and table-cell judgements (#4689)", () => {
    const baseCitation = (marker: number, extra: Record<string, unknown> = {}) => ({
      marker,
      documentId: "doc-1",
      documentName: "Price sheet",
      contentHash: "h1",
      passageId: "p-1",
      pageFrom: 1,
      pageTo: 1,
      location: { kind: "page" as const, from: 1, to: 1 },
      quote: "Enterprise is $45 a seat.",
      check: "found" as const,
      checkReason: null,
      ...extra,
    });

    // asQuoteChecked turns a waiting citation on a done Answer into check: "found"
    const checkingBlocks = [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Price is $45 " },
          { type: "citation", attrs: { ...baseCitation(1), check: "checking" } },
          { type: "text", text: "." },
        ],
      },
    ];
    const quoteChecked = asQuoteChecked(checkingBlocks, "done");
    expect(quoteChecked[0]?.content?.[1]?.attrs?.check).toBe("found");

    // withAnswerChecks handles trailing text, unsupported judgements with covered/uncovered/missing,
    // calculated sentences (skipped), and table cells (`carriedChecks`, `judgementOf`)
    const answer = {
      kind: "answer" as const,
      id: "ans-checks",
      conversationId: "conv-1",
      questionId: "q-1",
      text: [
        "Intro note. All regions grew fast [^1]. Trailing remark.",
        "",
        "| Plan | Note |",
        "| --- | --- |",
        "| Enterprise | Includes SSO [^2] |",
        "| Pro [^3] | Adds SAML [^4] |",
      ].join("\n"),
      citations: [
        baseCitation(1, {
          check: "unsupported",
          verdict: "Only Europe grew fast.",
          unstated: {
            covered: 1,
            uncovered: 2,
            missing: ["Asia", "Americas"],
          },
          judgedAt: "2026-03-01T10:00:00.000Z",
        }),
        baseCitation(2, {
          check: "found",
          quote: "Enterprise includes single sign-on.",
          judgedAt: "2026-03-01T10:00:00.000Z",
        }),
        baseCitation(3, {
          check: "unsupported",
          quote: "Pro tier is available.",
          verdict: "Pro does not include SAML.",
          judgedAt: "2026-03-01T10:00:00.000Z",
        }),
        baseCitation(4, {
          check: "found",
          quote: "SAML is Enterprise-only.",
          judgedAt: "2026-03-01T10:00:00.000Z",
        }),
      ],
      figures: [],
      analyses: [],
      model: { providerId: "prov-1", modelId: "local-model" },
      status: "done" as const,
      errorKind: null,
      errorMessage: null,
      errorSignInRoute: null,
      errorTooLong: null,
      citationSupport: "tools" as const,
      toolCalls: [],
      textOrigin: null,
      read: null,
      steps: null,
      createdAt: "2026-03-01T10:00:00.000Z",
      updatedAt: "2026-03-01T10:00:00.000Z",
    };

    const carried = withAnswerChecks(pageBlocks(answer), answer, null);
    const json = JSON.stringify(carried);
    expect(json).toContain('"state":"unsupported"');
    expect(json).toContain('"reason":"Only Europe grew fast."');
    expect(json).toContain('"covered":1');
    expect(json).toContain('"uncovered":2');
    expect(json).toContain("Intro note.");
    expect(json).toContain("Trailing remark.");
    expect(json).toContain('"state":"supported"');
    // A multi-cited table row that isn't supported cannot say which cell failed, so neither cell carries a claimCheck mark.
    expect(json).not.toContain('"says":"Pro does not include SAML."');
  });
});
