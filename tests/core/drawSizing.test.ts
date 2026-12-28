/**
 * A draw sizes each of a Note's sentences as the task it would be alone, to mark those too long
 * for any task Not checked (#3941). It works that size out from the task's size without the
 * sentence and the sentence's own (#3948): these tests hold the sum to the size of the task built
 * whole, character for character and byte for byte, at and either side of each limit.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as resultBound from "../../src/core/agents/resultBound";
import {
  DEFAULT_RESULT_BOUND,
  type JsonSize,
  joinedFits,
  jsonSize,
  RESULT_BYTES,
  RESULT_TOKENS,
  resultFits,
  resultSize,
  sizesAdded,
} from "../../src/core/agents/resultBound";
import { estimateTokens } from "../../src/core/answers/context";
import { translate } from "../../src/shared/i18n";
import * as proposals from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { structured } from "../helpers/handedFiles";
import { workbookToCheck } from "../helpers/workbookCheck";

/** A seeded generator, so a failing case comes back the same. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Text of each kind the sizes count differently. */
const PIECES = [
  "The crane opened in March.",
  "北区仓库第三季度登记核对了发运明细。",
  "🌊⚓\ufe0f👩\u200d👩\u200d👧",
  "𠀀𠂇𪚥",
  'a "quoted" word and a back\\slash',
  "tab\there\nnew line\u0001\u001f",
  "lone \ud800 and \udfff halves",
  "\u2028\u2029 separators",
  "café naïve façade",
  "ｆｕｌｌ　ｗｉｄｔｈ",
];

function textOf(random: () => number, pieces: number): string {
  let text = "";
  for (let at = 0; at < pieces; at++) text += PIECES[Math.floor(random() * PIECES.length)];
  return text;
}

interface Frame {
  id: number;
  heading: string;
  above?: string;
}

interface Sentence {
  n: number;
  text: string;
  before?: string;
  frame?: number;
  row?: string;
}

/** A check task shaped as a draw gives it, for `frame`'s sentences with `tooLong` found so far. */
function taskWithout(frame: Frame | undefined, tooLong: number, pending: number) {
  return {
    mindId: "5f0c3a52-1d3e-4c56-9a7e-2b8f9a1c4d10",
    title: "Harbour notes 港口笔记",
    task: "2as88r86hnb",
    how: `Judge each sentence against its passages. ${PIECES.join(" ")}`,
    ...(frame && { frames: [frame] }),
    sentences: [] as Sentence[],
    more: [
      `${tooLong} sentences were too long to check in one piece.`,
      `${pending - 1} of ${pending} sentences are left.`,
    ].join("\n"),
  };
}

/** A task with no sentence: one sentence's task is this with the sentence in `sentences`. */
type Envelope = { sentences: readonly object[] } & Record<string, unknown>;

const withSentence = (task: Envelope, sentence: object) => ({ ...task, sentences: [sentence] });

/** `sentence` with wide or other characters added to bring its whole task to `target`. */
function sizedTo(
  task: Envelope,
  sentence: Sentence,
  measure: "tokens" | "bytes",
  target: number,
): Sentence {
  const now = resultSize(withSentence(task, sentence));
  if (measure === "tokens") {
    // A wide character is one token whatever the count of other characters.
    return { ...sentence, text: sentence.text + "测".repeat(target - now.tokens) };
  }
  const missing = target - now.bytes;
  return {
    ...sentence,
    text: sentence.text + "🌊".repeat(Math.floor(missing / 4)) + "a".repeat(missing % 4),
  };
}

describe("a sentence's task alone, sized from its parts (#3948)", () => {
  // protects=the size of a task with one sentence is the size of the task without it plus the sentence's own, for every kind of character; fails_when=the sum misses a character, a byte or a JSON escape of the whole task's text
  it("adds up to the whole task's size for every kind of character", () => {
    const random = seeded(3948);
    const frames: Frame[] = [
      { id: 1, heading: textOf(random, 400), above: textOf(random, 40) },
      { id: 2, heading: "Ledger" },
    ];
    for (let at = 0; at < 2_000; at++) {
      const frame = random() < 0.3 ? undefined : frames[Math.floor(random() * frames.length)];
      const task = taskWithout(frame, Math.floor(random() * 12), 300);
      const sentence = {
        n: at + 1,
        text: textOf(random, 1 + Math.floor(random() * 30)),
        frame: frame?.id,
      };
      const whole = withSentence(task, sentence);
      const parts = [jsonSize(task), jsonSize(sentence)];
      expect(sizesAdded(parts), JSON.stringify(sentence)).toEqual(jsonSize(whole));
      const narrow = { tokens: resultSize(whole).tokens, bytes: resultSize(whole).bytes - 1 };
      for (const bound of [DEFAULT_RESULT_BOUND, narrow]) {
        expect(joinedFits(parts, bound)).toBe(resultFits(whole, bound));
      }
    }
  });

  // protects=a sentence one under, at and one over each limit is judged as the whole task is, whatever each part's count of other characters leaves over four; fails_when=the sum rounds each part's token estimate, or misjudges a task at a limit
  it("judges one under, at and one over each limit as the whole task", () => {
    const random = seeded(41);
    const long: Frame = { id: 7, heading: textOf(random, 120) };
    let roundedApartWouldRefuse = 0;
    for (let taskSpare = 0; taskSpare < 4; taskSpare++) {
      for (let sentenceSpare = 0; sentenceSpare < 4; sentenceSpare++) {
        const task = { ...taskWithout(long, 3, 120), title: `Harbour${"s".repeat(taskSpare)}` };
        const base = { n: 9, text: `${textOf(random, 6)}${"x".repeat(sentenceSpare)}`, frame: 7 };
        for (const [measure, limit] of [
          ["tokens", RESULT_TOKENS],
          ["bytes", RESULT_BYTES],
        ] as const) {
          const verdicts = [limit - 1, limit, limit + 1].map((target) => {
            const sentence = sizedTo(task, base, measure, target);
            const whole = withSentence(task, sentence);
            const size = resultSize(whole);
            expect(size[measure]).toBe(target);
            const otherMeasure = measure === "tokens" ? "bytes" : "tokens";
            expect(size[otherMeasure]).toBeLessThanOrEqual(DEFAULT_RESULT_BOUND[otherMeasure]);
            const parts = [jsonSize(task), jsonSize(sentence)];
            expect(joinedFits(parts)).toBe(resultFits(whole));
            if (
              resultFits(whole) &&
              estimateTokens(JSON.stringify(task)) + estimateTokens(JSON.stringify(sentence)) >
                RESULT_TOKENS
            ) {
              roundedApartWouldRefuse += 1;
            }
            return resultFits(whole);
          });
          expect(verdicts, `${measure} ${taskSpare}/${sentenceSpare}`).toEqual([true, true, false]);
        }
      }
    }
    // Each part's estimate rounded on its own would refuse a task that fits: the sum carries
    // what is left over four.
    expect(roundedApartWouldRefuse).toBeGreaterThan(0);
  });

  // protects=a Note's sentences split into those to give and those too long exactly as building each one's task whole splits them, as the count of those too long grows and changes the task; fails_when=any sentence lands on the other side
  it("splits a Note's sentences as building each one's task whole does", () => {
    const random = seeded(7);
    const frames = new Map<number | undefined, Frame | undefined>([
      [undefined, undefined],
      [1, { id: 1, heading: textOf(random, 200), above: textOf(random, 40) }],
      [2, { id: 2, heading: "Ledger" }],
    ]);
    const frameIds = [...frames.keys()];
    const pending = 400;
    const sentences: Sentence[] = [];
    for (let n = 1; n <= pending; n++) {
      const frame = frameIds[Math.floor(random() * frameIds.length)];
      const kind = random();
      let sentence: Sentence = { n, text: textOf(random, 1 + Math.floor(random() * 20)), frame };
      if (kind < 0.35) {
        // Near a limit, either side, as the task stands when it is reached.
        const task = taskWithout(frames.get(frame), Math.floor(n / 25) + 1, pending);
        const measure = random() < 0.5 ? "tokens" : "bytes";
        const limit = measure === "tokens" ? RESULT_TOKENS : RESULT_BYTES;
        sentence = sizedTo(task, sentence, measure, limit - 6 + Math.floor(random() * 13));
      }
      sentences.push(sentence);
    }
    const byBuilding = { eligible: [] as number[], tooLong: [] as number[] };
    for (const sentence of sentences) {
      const task = taskWithout(frames.get(sentence.frame), byBuilding.tooLong.length + 1, pending);
      (resultFits(withSentence(task, sentence)) ? byBuilding.eligible : byBuilding.tooLong).push(
        sentence.n,
      );
    }
    const bySum = { eligible: [] as number[], tooLong: [] as number[] };
    const tasks = new Map<string, JsonSize>();
    for (const sentence of sentences) {
      const tooLong = bySum.tooLong.length + 1;
      const key = `${sentence.frame}:${tooLong}`;
      const task =
        tasks.get(key) ?? jsonSize(taskWithout(frames.get(sentence.frame), tooLong, pending));
      tasks.set(key, task);
      (joinedFits([task, jsonSize(sentence)]) ? bySum.eligible : bySum.tooLong).push(sentence.n);
    }
    expect(bySum).toEqual(byBuilding);
    // The count of those too long passes 9 to 10 on the way, a character more in every task.
    expect(byBuilding.tooLong.length).toBeGreaterThan(10);
    expect(byBuilding.eligible.length).toBeGreaterThan(pending / 2);
  });
});

interface Given {
  task: string;
  sentences: Sentence[];
  more?: string;
}

/** Text of each kind a Note keeps as written, with no sentence's end in it. */
const NOTE_PIECES = [
  "the crane opened in March",
  "北区仓库第三季度登记核对了发运明细",
  "🌊⚓\ufe0f👩\u200d👩\u200d👧",
  "𠀀𠂇𪚥",
  'a "quoted" word and a back\\slash',
  "café naïve façade",
  "ｆｕｌｌｗｉｄｔｈ",
];

/**
 * A Note of sentences of every kind, some too long for any task and some near a limit, under a
 * long heading and a short one, within what `create_mind` writes at once.
 */
function noteOf(random: () => number): string {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  const long = [
    () => "depot ".repeat(5_400),
    () => "测".repeat(8_100),
    () => "🌊".repeat(8_100),
    () => "𠀀".repeat(8_100),
    () => '"'.repeat(16_100),
    () => "测".repeat(6_600 + Math.floor(random() * 1_400)),
    () => "🌊".repeat(6_400 + Math.floor(random() * 1_600)),
    () => "\\q".repeat(7_000 + Math.floor(random() * 1_000)),
  ];
  let room = 95_000;
  const section = () => {
    const lines: string[] = [];
    for (let at = 0; at < 6; at++) {
      let body = Array.from({ length: 1 + Math.floor(random() * 6) }, () => pick(NOTE_PIECES)).join(
        " ",
      );
      if (random() < 0.5) {
        const longer = pick(long)();
        if (longer.length < room) body = longer;
      }
      room -= body.length;
      lines.push(`${body} ${pick(NOTE_PIECES.slice(0, 3))}.`);
    }
    return lines.join("\n\n");
  };
  const heading = Array.from({ length: 90 }, () => pick(NOTE_PIECES)).join(" ");
  room -= heading.length;
  return [section(), `# ${heading}`, section(), "# Ledger", section()].join("\n\n");
}

/** An agent that makes Notes in a folder of one source, and checks them itself. */
async function checkingAgent() {
  const { core } = await startAgentsCore(checkingModel({}, []), undefined, { modelSetUp: false });
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(sources, "Depot.md", "# Depot\n\nThe crane opened in March.\n"),
  ]);
  if (!doc) throw new Error("The source wasn't read.");
  const folder = await core.createLibraryGroup({ name: "Ops", description: "Ops." });
  await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const { launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [folder.id],
    propose: true,
  });
  return { agent: await connectLegacyAgent(launch), folder };
}

describe("a Note's draw sizes each sentence as its task built whole (#3948)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 120_000);

  // protects=a draw marks too long exactly the sentences whose task alone, built whole, is over a limit, with its frames, its title and the count of those too long so far; fails_when=the draw's task without a sentence and the sentence's own size don't add up to the task built whole, or it gives a sentence the whole task refuses
  it("marks too long the sentences whose task built whole is over a limit, and gives every other", async () => {
    const { agent, folder } = await checkingAgent();
    for (const seed of [1, 2, 3, 4]) {
      const { mindId } = structured<{ mindId: string }>(
        await agent.callTool({
          name: "create_mind",
          arguments: {
            title: `Harbour ${seed} 港口`,
            markdown: noteOf(seeded(seed)),
            folderId: folder.id,
          },
        }),
      );
      const draw = async (task?: string) =>
        structured<Given>(
          await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId, ...(task && { task }) },
          }),
        );
      const measured = vi.spyOn(resultBound, "jsonSize");
      let first: Given;
      let values: object[];
      try {
        first = await draw();
        values = measured.mock.calls.map(([value]) => value);
      } finally {
        measured.mockRestore();
      }
      const envelopes = values.filter((value): value is Envelope => "sentences" in value);
      const sentences = values.filter((value): value is Sentence => "n" in value);
      expect(envelopes.length).toBeGreaterThan(2);
      expect(sentences.length).toBeGreaterThan(12);

      for (const envelope of envelopes) {
        for (const sentence of sentences) {
          const whole = withSentence(envelope, sentence);
          expect(joinedFits([jsonSize(envelope), jsonSize(sentence)])).toBe(resultFits(whole));
        }
        for (const [measure, limit] of [
          ["tokens", RESULT_TOKENS],
          ["bytes", RESULT_BYTES],
        ] as const) {
          for (const target of [limit - 1, limit, limit + 1]) {
            const sentence = sizedTo(envelope, { n: 1, text: "Edge" }, measure, target);
            expect(resultSize(withSentence(envelope, sentence))[measure]).toBe(target);
            expect(joinedFits([jsonSize(envelope), jsonSize(sentence)])).toBe(target <= limit);
          }
        }
      }

      // Each sentence's task alone, as a draw built it whole before #3948: its frame's, saying
      // how many were too long counting it.
      const tooLong: number[] = [];
      for (const sentence of sentences) {
        const count = tooLong.length + 1;
        const said = translate(
          "en",
          count === 1 ? "agents.check.sentenceTooLong.one" : "agents.check.sentenceTooLong.other",
          { count },
        );
        const frames = JSON.stringify(sentence.frame === undefined ? [] : [sentence.frame]);
        const envelope = envelopes.find(
          (each) =>
            String(each.more).startsWith(`${said}\n`) &&
            JSON.stringify(((each.frames ?? []) as { id: number }[]).map(({ id }) => id)) ===
              frames,
        );
        if (!envelope) throw new Error(`No task was sized for sentence ${sentence.n}.`);
        if (!resultFits(withSentence(envelope, sentence))) tooLong.push(sentence.n);
      }
      expect(tooLong.length).toBeGreaterThan(1);

      // A later task numbers its sentences and frames afresh, so each is known by the rest of what
      // it is given (#3948), and a sentence's result stands for each that says the same.
      const shown = ({ n: _n, frame: _frame, before: _before, ...rest }: Sentence) =>
        JSON.stringify(rest);
      const sized = new Set(sentences.map(shown));
      const given = new Set<string>();
      // A draw with no sentence but `more` gave the rules alone, the next too long beside them.
      for (
        let next = first;
        next.sentences.length > 0 || next.more !== undefined;
        next = await draw(next.sentences.length === 0 ? next.task : undefined)
      ) {
        if (next.sentences.length === 0) continue;
        for (const each of next.sentences) {
          // What was sized of each sentence is what the agent is given of it.
          expect(sized.has(shown(each))).toBe(true);
          given.add(each.text);
        }
        const reported = structured<{ unreported: number[] }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: next.task,
              results: next.sentences.map((each) => ({ n: each.n, verdict: "nothing to check" })),
            },
          }),
        );
        expect(reported.unreported).toEqual([]);
      }
      expect(given).toEqual(
        new Set(sentences.filter((each) => !tooLong.includes(each.n)).map((each) => each.text)),
      );
    }
  }, 180_000);

  /**
   * What `call` gives, how many times it writes out a check task, and how many of those hold one
   * sentence or none.
   */
  async function tasksWritten<T>(call: () => Promise<T>) {
    const written = vi.spyOn(JSON, "stringify");
    try {
      const result = await call();
      const tasks = written.mock.calls
        .map(([value]) => value as unknown)
        .filter(
          (value): value is Envelope =>
            typeof value === "object" &&
            value !== null &&
            "mindId" in value &&
            "task" in value &&
            "sentences" in value,
        );
      return {
        result,
        whole: tasks.length,
        oneOrNone: tasks.filter((each) => each.sentences.length <= 1).length,
        sentences: tasks.reduce((sum, each) => sum + each.sentences.length, 0),
      };
    } finally {
      written.mockRestore();
    }
  }

  // protects=a draw sizes its sentences from one task without a sentence, not by writing out a task for each sentence (#3948); fails_when=a draw writes its task out once a sentence it holds, as it did 315 times a draw at 300 cells and 3,020 at 3,000
  it("writes a workbook Note's task out a few times a draw, at 300 cells or 3,000", async () => {
    for (const rows of [50, 500]) {
      const { agent, mindId, cite } = await workbookToCheck(rows);
      for (let round = 0; round < 3; round++) {
        const { result: given, ...written } = await tasksWritten(async () =>
          structured<Given>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          ),
        );
        // One task with no sentence sizes the sentences, and one the sheets beside them.
        expect(written.oneOrNone, `${rows * 6} cells`).toBe(2);
        expect(written.whole, `${rows * 6} cells`).toBeLessThanOrEqual(30);
        expect(given.sentences.length).toBeGreaterThan(0);
        const reported = structured<{ unreported: number[] }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: given.task,
              results: given.sentences.map((each) =>
                each.row
                  ? { n: each.n, verdict: "supported", cites: [cite] }
                  : { n: each.n, verdict: "nothing to check" },
              ),
            },
          }),
        );
        expect(reported.unreported).toEqual([]);
      }
    }
  }, 180_000);

  // protects=a page is sized from the sentences it may hold, so a Check costs what its pages hold, not its pages times what is left (#1741); fails_when=each page is sized from every sentence left to judge, as on 4 times the cells it wrote out 10 times the sentences
  it("sizes a workbook Note's pages by what each holds, at 300 cells or 1,200", async () => {
    const writtenFor = async (rows: number) => {
      const { agent, mindId, cite } = await workbookToCheck(rows);
      let sentences = 0;
      let given = 0;
      for (;;) {
        const { result: page, ...written } = await tasksWritten(async () =>
          structured<Given>(
            await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
          ),
        );
        sentences += written.sentences;
        if (page.sentences.length === 0) break;
        given += page.sentences.length;
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId,
            task: page.task,
            results: page.sentences.map((each) =>
              each.row
                ? { n: each.n, verdict: "supported", cites: [cite] }
                : { n: each.n, verdict: "nothing to check" },
            ),
          },
        });
        if (page.more === undefined) break;
      }
      return { sentences, given };
    };
    const small = await writtenFor(50);
    const large = await writtenFor(200);
    expect(large.given).toBeGreaterThan(small.given * 3);
    expect(large.sentences / large.given).toBeLessThan((small.sentences / small.given) * 1.5);
  }, 240_000);
});

describe("a Note splits into sentences given and too long the same way, whatever its task is named (#3948)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 120_000);

  const EDGE = "Edge of the quay";
  const LONGEST_NAME = Number.MAX_SAFE_INTEGER.toString(36);
  const markdown = (waves: number, letters: number) =>
    [
      `${EDGE} ${"🌊".repeat(waves)}${"a".repeat(letters)}.`,
      "The crane opened in March.",
      "Ships berth at the north pier.",
    ].join("\n\n");

  /**
   * The first draw of a new Note of `text`, with its task's name hashed to `hash`, and what the
   * draw sized: a task is named after its sentences' block ids, which a Note is given at random,
   * and ids that hash to one character are fewer than 1 in 10^14, so the hash stands in for them.
   */
  async function drawNamed(
    agent: Awaited<ReturnType<typeof checkingAgent>>["agent"],
    folderId: string,
    text: string,
    hash: string,
  ) {
    const { mindId } = structured<{ mindId: string }>(
      await agent.callTool({
        name: "create_mind",
        arguments: { title: "Quay 码头", markdown: text, folderId },
      }),
    );
    const realHash = proposals.targetHash;
    const hashed = vi
      .spyOn(proposals, "targetHash")
      .mockImplementation((hashing) =>
        hashing.includes(`\u0000${EDGE}`) ? hash : realHash(hashing),
      );
    const measured = vi.spyOn(resultBound, "jsonSize");
    try {
      const given = structured<Given>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
      );
      const values = measured.mock.calls.map(([value]) => value);
      const envelope = values.find((value): value is Envelope => "sentences" in value);
      const edge = values.find(
        (value): value is Sentence =>
          "n" in value &&
          "text" in value &&
          typeof value.text === "string" &&
          value.text.startsWith(EDGE),
      );
      if (!envelope || !edge) throw new Error("The edge sentence wasn't sized.");
      return { given, envelope, edge };
    } finally {
      measured.mockRestore();
      hashed.mockRestore();
    }
  }

  // protects=a sentence on a limit is given or marked too long by the Note, not by how long its task's name happens to be (#3948); fails_when=a task named in fewer characters leaves room for a sentence a task named in eleven refuses, so the same Note is checked one way in one check and another way in the next
  it("marks the same sentences too long when the task's name hashes to 1 character or to 11", async () => {
    const { agent, folder } = await checkingAgent();
    const probe = await drawNamed(agent, folder.id, markdown(2_000, 0), LONGEST_NAME);
    const over = RESULT_BYTES + 1 - jsonSize(probe.envelope).bytes - jsonSize(probe.edge).bytes;
    expect(over).toBeGreaterThan(0);
    // The edge sentence's task alone is one byte over the bound with the longest name.
    const text = markdown(2_000 + Math.floor(over / 4), over % 4);

    const longest = await drawNamed(agent, folder.id, text, LONGEST_NAME);
    const alone = resultSize(withSentence(longest.envelope, longest.edge));
    expect(alone.bytes).toBe(RESULT_BYTES + 1);
    expect(alone.tokens).toBeLessThan(RESULT_TOKENS);
    expect(longest.given.more).toContain(
      translate("en", "agents.check.sentenceTooLong.one", { count: 1 }),
    );

    const shortest = await drawNamed(agent, folder.id, text, "a");
    expect(shortest.given.more).toBe(longest.given.more);
    expect(shortest.given.sentences).toEqual(longest.given.sentences);
    expect(shortest.given.task).toHaveLength(LONGEST_NAME.length);
  }, 120_000);
});
