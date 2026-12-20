/**
 * A decision model reads each sentence of Check this Note first (#3118), through the core's
 * public interface, with a scripted AI model and a decision host that stands in for OpenRouter.
 */
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, onTestFinished, test } from "vitest";
import type { CheckDecisionModel, CheckMindInput, Core, Reranker } from "../../src/core";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import {
  type PassageScores,
  type Reading,
  readingOf,
} from "../../src/core/answers/checks/decisionLines";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { askAssistant } from "../helpers/assistant";
import { checkGenerate, checkReply, isCheckRun, type Plan, sentenceOf } from "../helpers/checks";
import { shownPassages } from "../helpers/citations";
import { createMemoryKeychain, createTempDataFolder, startCore } from "../helpers/core";
import { recordRows } from "../helpers/csv";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { unzip } from "../helpers/docx";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind, writeMind } from "../helpers/minds";
import {
  type ModelCall,
  type ScriptedReply,
  scriptedModel,
  scriptedModels,
} from "../helpers/models";
import { WAIT_LIMIT_MS } from "../setup/waits";

const LINES = {
  verdict: {
    supported: 0.98,
    contradicted: 0.9,
    band: 0.005,
    quote: { supported: 0.98, contradicted: 0.9 },
    sameAmount: 0.92,
    unsupported: 0.25,
  },
  firstReading: { supported: 0.8, contradicted: 0.5 },
};

const scores = (...each: [states: number, opposes: number][]): PassageScores[] =>
  each.map(([states, opposes], index) => ({ passageId: `p${index}`, states, opposes }));

const told = (reading: Reading): string =>
  !reading
    ? "nothing"
    : reading.verdict === "unsupported"
      ? "unsupported"
      : `${reading.verdict} ${reading.passageId} ${reading.final ? "final" : "first reading"}${
          reading.ifLimitsKept ? " if limits kept" : ""
        }`;

describe("What a sentence's scores come to", () => {
  // protects=a verdict needs a score clear of its line by the band, a lower score is only a first reading, Passages that disagree give no reading, and a sentence is Unsupported only when every Passage scores under the Unsupported line on both questions; fails_when=a score inside the band becomes a verdict, a sentence one Passage states and another opposes gets a reading, or a sentence a Passage scores between the Unsupported line and a first reading reads Unsupported; no_claim=that the lines themselves are right, which the gate's real-model run measures.
  test.each([
    ["states it, clear of the line", scores([0.99, 0.01], [0.2, 0.02]), "supported p0 final"],
    ["states it, inside the band", scores([0.983, 0.01]), "supported p0 first reading"],
    ["states it, below the line", scores([0.85, 0.01]), "supported p0 first reading"],
    ["opposes, clear of the line", scores([0.1, 0.95], [0.2, 0.02]), "contradicted p0 final"],
    ["one states it, one opposes", scores([0.99, 0.01], [0.1, 0.95]), "nothing"],
    ["states it, one nearly opposes", scores([0.99, 0.01], [0.1, 0.897]), "nothing"],
    ["states it, one leans to the opposite", scores([0.99, 0.01], [0.1, 0.5]), "nothing"],
    ["states it, one just under a lean", scores([0.99, 0.01], [0.1, 0.49]), "supported p0 final"],
    ["opposes, one leans to stating it", scores([0.8, 0.01], [0.1, 0.95]), "nothing"],
    ["opposes, one just under a lean", scores([0.79, 0.01], [0.1, 0.95]), "contradicted p1 final"],
    ["opposes, inside the band", scores([0.1, 0.903]), "contradicted p0 first reading"],
    ["opposes, below the line", scores([0.1, 0.6]), "contradicted p0 first reading"],
    ["both lean", scores([0.85, 0.6]), "nothing"],
    ["nothing is about it", scores([0.1, 0.05], [0.02, 0.2]), "unsupported"],
    ["one half states it", scores([0.4, 0.05], [0.02, 0.01]), "nothing"],
    ["one half opposes", scores([0.02, 0.01], [0.05, 0.4]), "nothing"],
    ["at the Unsupported line", scores([0.25, 0.01]), "nothing"],
    ["no Passage", scores(), "nothing"],
  ])("%s", (_, given, expected) => {
    expect(told(readingOf(given, LINES))).toBe(expected);
  });

  // protects=a model with a guarded line reads a Supported between that line and the verdict's as final only on condition, and nothing else moves: over the verdict's line no condition, under the guarded line a first reading, and Contradicted as before; fails_when=a Supported under the verdict's line is final with no condition, the guarded line's band is ignored, or the guarded line changes a Contradicted; no_claim=that the guarded line is right, which the real-model replays measure.
  test.each([
    ["states it, over the verdict's line", scores([0.99, 0.01]), "supported p0 final"],
    ["states it, over the guarded line", scores([0.95, 0.01]), "supported p0 final if limits kept"],
    [
      "states it, inside the guarded line's band",
      scores([0.923, 0.01]),
      "supported p0 first reading",
    ],
    ["states it, under the guarded line", scores([0.85, 0.01]), "supported p0 first reading"],
    [
      "over the guarded line, one leans to the opposite",
      scores([0.95, 0.01], [0.1, 0.5]),
      "nothing",
    ],
    ["opposes, under its line", scores([0.1, 0.88]), "contradicted p0 first reading"],
  ])("with a guarded line: %s", (_, given, expected) => {
    const guarded = {
      ...LINES,
      verdict: { ...LINES.verdict, guarded: { supported: 0.92, leavesOut: 0.1 } },
    };
    expect(told(readingOf(given, guarded))).toBe(expected);
  });

  // protects=a model with no measured verdict lines never gives a verdict, Unsupported included; fails_when=its high score is final, or a sentence none of its Passages leans to reads Unsupported; no_claim=which models have lines.
  test("a model without verdict lines only gives a first reading", () => {
    const unmeasured = { firstReading: LINES.firstReading };
    expect(told(readingOf(scores([0.999, 0.001]), unmeasured))).toBe("supported p0 first reading");
    expect(told(readingOf(scores([0.03, 0.01]), unmeasured))).toBe("nothing");
  });
});

const DECIDER: CheckDecisionModel = { host: "openrouter", modelId: "perplexity/pplx-decider-v1.2" };
const KEY = "sk-or-test";
const AI_MODEL = "anthropic/claude-haiku-5.5";

// A paragraph of two sentences: a decision verdict quotes the one its model scores highest.
const TIDES_LINE = "Spring tides come at new and full moon. Neap tides come at the quarter moons.";
const TIDES = { name: "Tides.md", contents: `# Tides\n\n${TIDES_LINE}\n` };
const OFFICE = {
  name: "Harbour office.md",
  contents:
    "# Harbour office\n\nThe harbour office publishes the times of high water every week.\n",
};
const WEEKLY = "The harbour office publishes the times of high water every week.";

const MOON = "Spring tides come at new and full moon.";
const YEARLY = "The harbour office publishes the times of high water every year.";
const PENGUINS = "Penguins nest on the cliffs above the harbour.";
const IN_LIBRARY = "Your Library holds a Document called Tides.";
const TONNES = "The harbour office handled 54,000 tonnes of cargo.";
const FERRY = "The ferry to the island leaves the harbour at seven every morning.";
// A sentence whose search finds both Documents.
const BOTH = "The harbour office publishes the times of spring tides.";

// More sentences than a cloud model checks at once, and more requests than the host is sent at once.
const MOONS = [
  ...["new", "full", "half", "red", "blue", "low", "high", "late", "early", "pale"],
  ...["dark", "cold", "warm", "thin", "wide", "first", "last", "white", "grey", "gold"],
].map((moon) => `Spring tides come at the ${moon} moon.`);

const LAMP = "The lighthouse lamp is lit at dusk every evening of the year.";
// One Document of many Passages: a search returns a few of them, not the lamp's.
const LOG = {
  name: "Harbour log.md",
  contents: [
    "# Harbour log",
    ...["Ferries", "Moorings", "Pilots", "Cranes", "Dredging", "Customs", "Fishing", "Lamp"].map(
      (topic, at) =>
        `## ${topic}\n\n${
          topic === "Lamp"
            ? LAMP
            : `Entry ${at} on ${topic.toLowerCase()} in the harbour, kept by the clerk. `.repeat(30)
        }`,
    ),
  ].join("\n\n"),
};

const CARGO_CSV = "Month,Cargo tonnes\n2026-01,26000\n2026-02,28000\n";
const CARGO_TOTAL = "Cargo tonnes came to 54,000 over the two months.";

const PLANS: Record<string, Plan> = {
  ...Object.fromEntries(MOONS.map((sentence) => [sentence, { verdict: "unsupported" }])),
  [MOON]: { verdict: "supported", quote: MOON },
  [YEARLY]: {
    verdict: "contradicted",
    quote: WEEKLY,
    says: "The harbour office says every week, not every year.",
  },
  [PENGUINS]: { verdict: "unsupported" },
  [IN_LIBRARY]: { verdict: "unsupported" },
  [TONNES]: { verdict: "unsupported" },
  [FERRY]: { verdict: "unsupported" },
  [BOTH]: { verdict: "unsupported" },
  [CARGO_TOTAL]: { verdict: "unsupported" },
};

interface Shown {
  document: string;
  page?: string;
  text: string;
}

/** A request's state: the sentence with one Passage, or with several, each under its name. */
interface State {
  sentence: string;
  context?: { paragraph: string };
  passage?: Shown;
  passages?: Record<string, Shown>;
}

/** One question as the host is asked it: the sentence, and the Passage or the line it is about, alone or among others. */
interface Asked {
  sentence: string;
  passage: Shown;
  among: boolean;
}

type Answer = { B: number; C: number; N?: number; L?: number } | { status: number };

/** What the decision model says by default: sure of the two sentences the Documents decide. */
const sure = ({ sentence, passage }: Asked): Answer => ({
  B: sentence === MOON && passage.text.includes(MOON) ? 0.995 : 0.03,
  C: sentence === YEARLY && passage.text.includes(WEEKLY) ? 0.97 : 0.02,
});

async function startDecisionHost() {
  const asked: { model: unknown; state: State; questions: string[] }[] = [];
  /** The states of the requests that ask whether a sentence needs a check (#3334). */
  const sorted: State[] = [];
  let answer: (asked: Asked) => Answer | Promise<Answer> = sure;
  let sort: (sentence: string) => number | { status: number } = () => 0.95;
  let library: (sentence: string) => number = () => 0.02;
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const send = (status: number, payload: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
    };
    if (request.method === "GET") return send(200, { data: [] });
    const body = JSON.parse(text) as { model: unknown; state: State; questions: object };
    const questions = Object.keys(body.questions);
    if (questions.join() === "S") {
      sorted.push(body.state);
      const given = sort(body.state.sentence);
      if (typeof given !== "number") return send(given.status, { error: { message: "Refused." } });
      return send(200, {
        model: body.model,
        answers: { S: { type: "noul", noul: given } },
        usage: { input_tokens: 10, output_tokens: 0 },
      });
    }
    if (questions.join() === "LIB") {
      return send(200, {
        model: body.model,
        answers: { LIB: { type: "noul", noul: library(body.state.sentence) } },
        usage: { input_tokens: 10, output_tokens: 0 },
      });
    }
    asked.push({ model: body.model, state: body.state, questions });
    const answers: Record<string, { type: "noul"; noul: number }> = {};
    for (const question of questions) {
      const [kind, name] = question.split("_") as ["B" | "C" | "N" | "L", string | undefined];
      const passage = name ? body.state.passages?.[name] : body.state.passage;
      if (!passage) return send(400, { error: { message: `No Passage for ${question}.` } });
      const given = await answer({
        sentence: body.state.sentence,
        passage,
        among: name !== undefined,
      });
      if ("status" in given) return send(given.status, { error: { message: "Refused." } });
      answers[question] = { type: "noul", noul: given[kind] ?? 0.95 };
    }
    send(200, { model: body.model, answers, usage: { input_tokens: 10, output_tokens: 0 } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    asked,
    sorted,
    answers(next: typeof answer) {
      answer = next;
    },
    /** How sure the host is, from now on, that a sentence needs a check. */
    sorts(next: typeof sort) {
      sort = next;
    },
    /** How sure the host is, from now on, that a sentence is about the Library itself (#2525). */
    aboutLibrary(next: typeof library) {
      library = next;
    },
  };
}

const text = (value: string): JSONContent => ({ type: "text", text: value });

/** A core with the two Documents, a Note of `sentences`, an AI model on OpenRouter and its decision host. */
async function setUp(
  sentences: readonly string[] = [MOON, YEARLY, PENGUINS],
  {
    readsByDefault = false,
    asShipped = false,
    reranker,
    cargoSheet = false,
    python = cargoSheet,
    writes,
  }: {
    readsByDefault?: boolean;
    asShipped?: boolean;
    reranker?: Reranker;
    /** A CSV file of cargo by month is among the Documents, and Python can run. */
    cargoSheet?: boolean;
    /** Python can run, with or without a data file among the Documents. */
    python?: boolean;
    /** What the assistant writes into a new Note when asked, checked as it lands. */
    writes?: string;
  } = {},
) {
  const host = await startDecisionHost();
  const checks: ModelCall[] = [];
  let held: Promise<void> | null = null;
  let sortsByAiModel = 0;
  const generate = checkGenerate(PLANS);
  const model = scriptedModel(
    (call) => {
      if (writes !== undefined && !isCheckRun(call)) return writesNote(call, writes);
      checks.push(call);
      const reply = checkReply(call, PLANS);
      return held && isCheckRun(call) ? { ...reply, pause: { after: 0, until: held } } : reply;
    },
    {
      generate: (call) => {
        if (call.question === "find-claims") sortsByAiModel += 1;
        return generate(call);
      },
    },
  );
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
    keychain: createMemoryKeychain(),
    decisionOrigins: { openrouter: host.url },
    ...(!asShipped && { decisionReadsByDefault: readsByDefault }),
    ...(reranker && { reranker }),
    ...(python && { analysisRuntime: createFakeAnalysisRuntime() }),
  });
  let accepts = true;
  core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, accepts));
  if (writes !== undefined) await core.updateSettings({ user: { checkAssistantWrites: true } });
  const provider = await core.saveChatProvider({
    kind: "openrouter",
    apiKey: KEY,
    modelId: AI_MODEL,
  });
  if (provider.service) await core.allowDataFlow("checks", provider.service.id);
  const sources = await createTempDataFolder();
  await addAndProcess(core, [
    await writeSourceFile(sources, TIDES.name, TIDES.contents),
    await writeSourceFile(sources, OFFICE.name, OFFICE.contents),
    ...(cargoSheet ? [await writeSourceFile(sources, "Cargo.csv", CARGO_CSV)] : []),
  ]);
  const mind = await core.createMind({ title: "Harbour notes" });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [
    { type: "paragraph", attrs: { id: "one" }, content: [text(sentences.join(" "))] },
  ]);
  await client.settled();
  const run = (id = "run"): CheckMindInput => ({ requestId: id, mindId: mind.id, mode: "all" });
  /** The sentences the AI model's own check read. */
  const readByAiModel = () => [
    ...new Set(checks.filter((call) => isCheckRun(call)).map((call) => sentenceOf(call))),
  ];
  /** The AI model's checks wait from now until the returned function is called. */
  const holdAiModel = () => {
    const waiting = Promise.withResolvers<void>();
    held = waiting.promise;
    return waiting.resolve;
  };
  /** What the AI model's own checks were sent, from the `from`th request on, in no order. */
  const sentToAiModel = (from = 0) =>
    checks
      .slice(from)
      .filter((call) => isCheckRun(call))
      .map((call) => JSON.stringify([call.system, call.prompt, call.tools, call.results]))
      .sort();
  /** The Documents the AI model's latest search showed it, the first shown first. */
  const shownBySearch = () => {
    const found = checks
      .flatMap((call) => call.results.filter((result) => result.tool === "search_documents"))
      .at(-1);
    return [...new Set(shownPassages(found?.text ?? "").map((passage) => passage.document))];
  };
  return {
    core,
    client,
    host,
    run,
    readByAiModel,
    sentToAiModel,
    shownBySearch,
    aiRequests: () => checks.length,
    /** How often the AI model was asked to sort the Note's sentences. */
    sortsByAiModel: () => sortsByAiModel,
    holdAiModel,
    aiModelId: AI_MODEL,
    providerId: provider.id,
    service: provider.service,
    /** From now on the User declines whatever they are asked to allow. */
    declineFromNow() {
      accepts = false;
    },
  };
}

/** The assistant's turn that writes `content` into a new Note, once more where it is told the Note has no Citation. */
function writesNote(call: ModelCall, content: string): ScriptedReply {
  const made = call.results.filter((result) => result.tool === "create_mind");
  const refused = made.length === 1 && made[0]?.text.includes("content has no Citation");
  return made.length === 0 || refused
    ? { calls: [{ tool: "create_mind", input: { title: "Library notes", content } }] }
    : { text: "Wrote it." };
}

const choose = (core: Core, model: CheckDecisionModel | "off" | null = DECIDER) =>
  core.updateSettings({ device: { checkDecisionModel: model } });

/** Each sentence's Mark as stored: its verdict, its quote, the model that gave it and any first reading. */
async function marks(client: MindClient) {
  await client.settled();
  return Object.fromEntries(
    claimSpans(readMind(client), null).map(({ sentence, check }) => {
      const part = check.parts?.[0];
      return [
        sentence.text.trim(),
        {
          state: check.state,
          quote: part?.evidence?.[0]?.quote ?? null,
          by: part?.modelId ?? check.modelId,
          ...(part?.firstReading && { firstReading: part.firstReading.verdict }),
          ...(part?.restsOnPassage && { restsOnPassage: true }),
        },
      ];
    }),
  );
}

/** What the stored check of `sentence` says its Document says, on the check and on its part. */
function said(client: MindClient, sentence: string) {
  const check = claimSpans(readMind(client), null).find(
    (each) => each.sentence.text.trim() === sentence,
  )?.check;
  return [check?.says ?? null, check?.parts?.[0]?.says ?? null];
}

/** Whether a request asks about one line alone: a Passage alone comes with its page. */
const lineAlone = ({ among, passage }: Asked) => !among && passage.page === undefined;

describe("Check this Note with a decision model chosen (#3118)", { timeout: 30_000 }, () => {
  // protects=a sentence one Passage clearly states or contradicts gets its verdict from the decision model, with the sentence of that Passage the model scores highest as its quote and the decision model named on it; a sentence none of its Passages leans to, alone or together, is Unsupported by the decision model; none of them costs a request to the AI model; fails_when=the AI model is asked about a sentence the decision model decided, the quote is the whole paragraph or another sentence of it, or a sentence nothing supports waits for the AI model; no_claim=that a real decision model's scores are right, which the gate's real-model run measures.
  test("the decision model gives the clear verdicts, and Unsupported where no Passage leans", async () => {
    const { core, client, host, run, readByAiModel } = await setUp();
    await choose(core);

    const result = await core.checkMind(run());

    expect(result).toMatchObject({ kind: "checked", sentences: 3, checked: 3 });
    expect(result).not.toHaveProperty("decisionStopped");
    expect(await marks(client)).toEqual({
      [MOON]: { state: "supported", quote: MOON, by: DECIDER.modelId },
      [YEARLY]: { state: "contradicted", quote: WEEKLY, by: DECIDER.modelId },
      [PENGUINS]: { state: "unsupported", quote: null, by: DECIDER.modelId },
    });
    expect(readByAiModel()).toEqual([]);
    expect(host.asked.every((each) => each.model === DECIDER.modelId)).toBe(true);
    expect(
      host.asked.flatMap((each) => each.questions).every((q) => /^[BC](_p\d+)?$/.test(q)),
    ).toBe(true);
    expect(said(client, YEARLY)).toEqual([WEEKLY, WEEKLY]);
    // One request reads a sentence against all its Passages; a verdict costs three more, and
    // Unsupported one more.
    const requests = (sentence: string) =>
      host.asked.filter(({ state }) => state.sentence === sentence).length;
    expect([requests(MOON), requests(YEARLY), requests(PENGUINS)]).toEqual([4, 4, 2]);
  });

  // protects=a Mark the decision model gave is in the Note's record of AI use under that model, as the AI model's checks are under theirs (#3118); fails_when=the decision model's checks are missing from the record, or filed under the AI model that never saw the sentence; no_claim=how the AI use statement words them.
  test("its Marks are in the record of AI use under its own name", async () => {
    const { core, run } = await setUp();
    await choose(core);

    await core.checkMind(run());

    const checked = (await core.listAiUse(run().mindId)).filter(
      ({ kind }) => kind === "sentence-checked",
    );
    expect(checked.map(({ modelId }) => modelId)).toEqual(Array(3).fill(DECIDER.modelId));
  });

  // protects=the line under a decision model's verdict is asked about alone, under its Document's name, after the Passage's lines are scored; where it doesn't pass what a Passage alone must, the verdict stays the decision model's and rests on its Passage: the Mark says so, says no quote, and keeps the line only to place the Passage; the AI model's own check of the sentence, later, leaves no such flag; fails_when=the line is never asked alone, a line that fails alone is still said as the quote, the Mark doesn't say it rests on its Passage, the sentence loses the decision model's verdict, or the flag outlives the verdict it was given with; no_claim=how the card shows such a Mark, or how often a real model's line fails alone, which the gate's real-model run counted.
  test("a verdict whose line doesn't hold it alone rests on its Passage", async () => {
    const { core, client, host, run, readByAiModel, aiModelId } = await setUp([MOON, YEARLY]);
    await choose(core);
    host.answers((asked) => (lineAlone(asked) ? { B: 0.9, C: 0.6 } : sure(asked)));

    await core.checkMind(run());

    expect(await marks(client)).toEqual({
      [MOON]: { state: "supported", quote: MOON, by: DECIDER.modelId, restsOnPassage: true },
      [YEARLY]: {
        state: "contradicted",
        quote: WEEKLY,
        by: DECIDER.modelId,
        restsOnPassage: true,
      },
    });
    expect(said(client, YEARLY)).toEqual([null, null]);
    expect(readByAiModel()).toEqual([]);
    const last = host.asked.findLast(({ state }) => state.sentence === MOON);
    expect(last?.questions).toEqual(["B", "C"]);
    expect(last?.state).toEqual({
      sentence: MOON,
      context: { paragraph: `${MOON} ${YEARLY}` },
      passage: { document: "Tides", text: MOON },
    });

    await choose(core, null);
    await core.checkMind(run("without a decision model"));

    expect((await marks(client))[MOON]).toEqual({ state: "supported", quote: MOON, by: aiModelId });
  });

  // protects=a line the host can't be asked about alone gives no verdict from the decision model: the sentence keeps its first reading and its own check reads it, as after any request that fails; fails_when=the sentence is marked by the decision model with a quote no one confirmed, or without one for good; no_claim=how often a real host fails one request of a reading.
  test("a line the host can't be asked about alone leaves its sentence to the AI model", async () => {
    const { core, client, host, run, readByAiModel, aiModelId } = await setUp([MOON]);
    await choose(core);
    host.answers((asked) => (lineAlone(asked) ? { status: 429 } : sure(asked)));

    await core.checkMind(run());

    expect(readByAiModel()).toEqual([MOON]);
    expect((await marks(client))[MOON]).toEqual({
      state: "supported",
      quote: MOON,
      by: aiModelId,
      firstReading: "supported",
    });
  });

  // protects=what leaves the app says the same as the Mark: the check record's Quote cell and a Word comment on a Contradicted sentence give the line only where it is the verdict's quote, and otherwise name the Document and the place with no words of it; fails_when=the record or the comment prints a line that failed alone as the Document's words, or drops the Document's name with it; no_claim=the record's PDF, or how the card shows it.
  test.each([
    ["holds the verdict alone", null, [MOON, WEEKLY]],
    ["doesn't hold it alone", { B: 0.9, C: 0.6 }, ["", ""]],
  ] as const)(
    "the check record and a Word comment quote a line that %s",
    async (_, alone, quotes) => {
      const { core, host, run } = await setUp([MOON, YEARLY]);
      const out = await createTempDataFolder();
      await core.setOutputLocation(out);
      await choose(core);
      host.answers((asked) => (alone && lineAlone(asked) ? alone : sure(asked)));
      const { mindId } = run();

      await core.checkMind(run());

      const saved = await core.saveCheckRecord(mindId);
      if (saved.status !== "saved")
        throw new Error(`The check record wasn't saved: ${saved.status}`);
      const csv = await readFile(
        join(out, `${saved.file.name.replace(/\.(pdf|csv)$/, "")}.csv`),
        "utf8",
      );
      const rows = recordRows(csv).filter((row) => row.Kind === "Sentence");
      expect(rows.map((row) => [row.Sentence, row.Result, row.Document, row.Quote])).toEqual([
        [MOON, "Supported", "Tides", quotes[0]],
        [YEARLY, "Contradicted", "Harbour office", quotes[1]],
      ]);
      const word = await core.exportMind(mindId, { format: "docx", commentFailedChecks: true });
      const comments = unzip(word.data).get("word/comments.xml")?.toString("utf8") ?? "";
      expect(comments).toContain("Harbour office");
      expect(comments.includes(WEEKLY)).toBe(quotes[1] !== "");
    },
  );

  // protects=a line longer than a check stores is never said as a quote: the verdict rests on its Passage, with no request about the line alone, and the stored line is cut as any receipt's; fails_when=a cut line is said as the quote, or the host is asked about a line no one will be shown whole; no_claim=that 200 characters is the right length.
  test("a verdict whose line is longer than a check stores rests on its Passage", async () => {
    const long = `${FERRY.slice(0, -1)}, ${"and calls at the old pier, ".repeat(8)}and comes back at dusk.`;
    const { core, client, host, run } = await setUp([FERRY]);
    await addAndProcess(core, [
      await writeSourceFile(await createTempDataFolder(), "Ferry.md", `# Ferry\n\n${long}\n`),
    ]);
    await choose(core);
    host.answers(({ passage }) => ({ B: passage.text.includes("ferry") ? 0.995 : 0.03, C: 0.02 }));

    await core.checkMind(run());

    expect(long.length).toBeGreaterThan(200);
    const mark = (await marks(client))[FERRY];
    expect(mark).toMatchObject({ state: "supported", by: DECIDER.modelId, restsOnPassage: true });
    expect(mark?.quote).toMatch(/^The ferry to the island.*…$/);
    expect(
      host.asked.filter(({ state }) => state.passage?.page === undefined && state.passage),
    ).toEqual([]);
  });

  // protects=before a sentence reads Unsupported the decision model is asked once more about the Passages nearest to stating it, at most five, joined as one Passage in the order of their scores, each under its Document's name and page; fails_when=the request is missing, holds more than five Passages, another order, or a Passage without its Document's name; no_claim=that five is the right number, which the gate's real-model run measured.
  test("a sentence no Passage is about is asked of the nearest five together", async () => {
    const { core, host, run } = await setUp([PENGUINS]);
    await addAndProcess(core, [
      await writeSourceFile(await createTempDataFolder(), LOG.name, LOG.contents),
    ]);
    await choose(core);
    const states = ({ text }: Shown) => 0.01 + 0.02 * Number(/Entry (\d)/.exec(text)?.[1] ?? 0);
    host.answers(({ passage }) => ({ B: states(passage), C: 0.02 }));

    await core.checkMind(run());

    const [first, second, ...more] = host.asked;
    expect(more).toEqual([]);
    const read = Object.values(first?.state.passages ?? {});
    expect(read.length).toBeGreaterThan(5);
    const nearest = read
      .map((passage) => ({ passage, score: states(passage) }))
      .sort((one, other) => other.score - one.score)
      .slice(0, 5)
      .map(({ passage }) => passage);
    expect(second?.questions).toEqual(["B", "C"]);
    expect(second?.state).toEqual({
      sentence: PENGUINS,
      context: { paragraph: PENGUINS },
      passage: {
        document: [...new Set(nearest.map((each) => each.document))].join("; "),
        text: nearest
          .map((each) => `[${each.document}, p. ${each.page?.split("–")[0]}]\n${each.text}`)
          .join("\n\n"),
      },
    });
  });

  // protects=Passages that state or oppose the sentence only together, surely or leaning, give it a first reading, never a verdict: its own check reads it; Passages that together are about it without settling it (a real model scored 0.76 for a summary its Passages bear out), or that the host can't be asked about, give it no Unsupported either; fails_when=the sentence is marked Unsupported, Supported or Contradicted on the decision model's word, or shows no first reading where the Passages together lean; no_claim=that a real model reads several Passages together right, which the gate's real-model run measured.
  test.each([
    ["state it", { B: 0.995, C: 0.02 }, "supported"],
    ["lean to stating it", { B: 0.85, C: 0.02 }, "supported"],
    ["oppose it", { B: 0.03, C: 0.97 }, "contradicted"],
    ["are about without settling it", { B: 0.4, C: 0.02 }, null],
    ["can't be asked about", { status: 429 }, null],
  ] as const)(
    "a sentence its Passages only together %s goes to the AI model",
    async (_, asOne, firstReading) => {
      const { core, client, host, run, readByAiModel, aiModelId } = await setUp([PENGUINS]);
      await choose(core);
      host.answers(({ among }) => (among ? { B: 0.03, C: 0.02 } : asOne));

      await core.checkMind(run());

      expect(readByAiModel()).toEqual([PENGUINS]);
      expect((await marks(client))[PENGUINS]).toEqual({
        state: "unsupported",
        quote: null,
        by: aiModelId,
        ...(firstReading && { firstReading }),
      });
    },
  );

  // protects=what goes to the decision model's host is the sentence, its paragraph and its Passages with their Documents' names, and nothing else of the Note or the Library; fails_when=a request carries another field; no_claim=what the AI model's own check sends.
  test("a request holds one sentence, its paragraph and its Passages", async () => {
    const { core, host, run } = await setUp([BOTH]);
    await choose(core);
    host.answers(({ passage }) => ({ B: passage.text.includes(MOON) ? 0.995 : 0.03, C: 0.02 }));
    await core.checkMind(run());

    const [first] = host.asked;
    expect(first?.state).toEqual({
      sentence: BOTH,
      context: { paragraph: BOTH },
      passages: expect.any(Object),
    });
    expect(Object.keys(first?.state.passages ?? {}).sort()).toEqual(["p1", "p2"]);
    expect(Object.values(first?.state.passages ?? {})).toEqual(
      expect.arrayContaining([
        { document: "Tides", page: "1", text: expect.stringContaining(MOON) },
        { document: "Harbour office", page: "1", text: expect.stringContaining(WEEKLY) },
      ]),
    );
    expect(first?.questions).toEqual(["B_p1", "C_p1", "B_p2", "C_p2"]);
    const alone = host.asked.find(({ state }) => state.passage);
    expect(alone?.state).toEqual({
      sentence: BOTH,
      context: { paragraph: BOTH },
      passage: { document: "Tides", page: "1", text: expect.stringContaining(MOON) },
    });
  });

  // protects=a verdict rests on its Passage twice: one the Passage doesn't hold when asked about alone is only a first reading, and the AI model checks the sentence; fails_when=the first request's score alone marks the sentence; no_claim=how often a real model's two answers differ.
  test("a verdict its Passage doesn't hold alone is a first reading", async () => {
    const { core, client, host, run, readByAiModel, aiModelId } = await setUp([MOON]);
    await choose(core);
    host.answers((asked) => {
      const given = sure(asked);
      return "B" in given && !asked.among ? { ...given, B: Math.min(given.B, 0.9) } : given;
    });

    await core.checkMind(run());

    expect(readByAiModel()).toEqual([MOON]);
    expect((await marks(client))[MOON]).toEqual({
      state: "supported",
      quote: MOON,
      by: aiModelId,
      firstReading: "supported",
    });
  });

  // protects=a Supported its Passage holds under the verdict's line, among the Passages or alone, is the decision model's only once it also says the sentence leaves out no condition or limit of the Passage's: asked in a request of its own, about that Passage alone, and only for such a sentence; the Mark then rests on its Passage unless its line alone clears the quote's own line, and the AI model is never asked (a real model scored sentences that drop a condition 0.25 to 0.97 on that question, and ones that keep them 0.2 and under); fails_when=such a sentence is marked without the question, the question is asked of a sentence over the line, a score at the question's line marks it, or a sentence the model says leaves a limit out is marked rather than left to the AI model; no_claim=that the lines are right, which the real-model replays measure.
  test.each([
    ["among the Passages", (asked: Asked) => asked.among, {}],
    ["alone", (asked: Asked) => !asked.among, { restsOnPassage: true }],
  ])(
    "a Supported under the line %s stands once its Passage's limits are kept",
    async (_, lower, rests) => {
      const { core, client, host, run, readByAiModel } = await setUp([MOON, YEARLY]);
      await choose(core);
      host.answers((asked) => {
        const given = sure(asked);
        if (!("B" in given)) return given;
        return { ...given, B: lower(asked) ? Math.min(given.B, 0.95) : given.B, L: 0.03 };
      });

      await core.checkMind(run());

      expect(readByAiModel()).toEqual([]);
      expect((await marks(client))[MOON]).toEqual({
        state: "supported",
        quote: MOON,
        by: DECIDER.modelId,
        ...rests,
      });
      const guards = host.asked.filter(({ questions }) => questions.includes("L"));
      expect(
        guards.map(({ questions, state }) => [questions, state.sentence, state.passage]),
      ).toEqual([[["L"], MOON, expect.objectContaining({ document: "Tides" })]]);
    },
  );

  test.each([
    ["at the question's line", 0.097],
    ["well over it", 0.4],
  ])(
    "a Supported under the line that leaves a limit out, %s, is the AI model's",
    async (_, leavesOut) => {
      const { core, client, host, run, readByAiModel, aiModelId } = await setUp([MOON, YEARLY]);
      await choose(core);
      host.answers((asked) => {
        const given = sure(asked);
        return "B" in given ? { ...given, B: Math.min(given.B, 0.95), L: leavesOut } : given;
      });

      await core.checkMind(run());

      expect(readByAiModel()).toEqual([MOON]);
      expect((await marks(client))[MOON]).toEqual({
        state: "supported",
        quote: MOON,
        by: aiModelId,
        firstReading: "supported",
      });
    },
  );

  // protects=a sentence its Passage opposes less surely than a quote needs still gets the decision model's Contradicted where the Passage, asked about alone, opposes it as surely: the Mark rests on its Passage, says no quote, and the AI model is never asked (a real model scored 0.85 to 0.9 alone for nine such sentences, all labelled Contradicted); fails_when=such a sentence waits for the AI model, or its line is said as a quote under the quote's own line; no_claim=that the lines are right, which the real-model replays measure.
  test("a Contradicted surer than its quote rests on its Passage", async () => {
    const { core, client, host, run, readByAiModel } = await setUp([MOON, YEARLY]);
    await choose(core);
    host.answers((asked) => {
      const given = sure(asked);
      return "C" in given ? { ...given, C: Math.min(given.C, 0.87) } : given;
    });

    await core.checkMind(run());

    expect(readByAiModel()).toEqual([]);
    expect(await marks(client)).toEqual({
      [MOON]: { state: "supported", quote: MOON, by: DECIDER.modelId },
      [YEARLY]: {
        state: "contradicted",
        quote: WEEKLY,
        by: DECIDER.modelId,
        restsOnPassage: true,
      },
    });
    expect(said(client, YEARLY)).toEqual([null, null]);
  });

  // protects=Documents that disagree about a sentence give it no verdict and no first reading from the decision model: its own check reads it; fails_when=the sentence is marked on the Passage that states it, or on the one that opposes it; no_claim=how the card should show Documents that disagree.
  test("a sentence one Document states and another opposes goes to the AI model unread", async () => {
    const { core, client, host, run, readByAiModel, aiModelId } = await setUp([BOTH]);
    await choose(core);
    host.answers(({ passage }) => ({
      B: passage.text.includes(MOON) ? 0.995 : 0.03,
      C: passage.text.includes(WEEKLY) ? 0.97 : 0.02,
    }));

    await core.checkMind(run());

    expect(host.asked).toHaveLength(1);
    expect(readByAiModel()).toEqual([BOTH]);
    const mark = (await marks(client))[BOTH];
    expect(mark).toMatchObject({ state: "unsupported", by: aiModelId });
    expect(mark).not.toHaveProperty("firstReading");
  });

  // protects=a sentence that holds a figure IncarnaMind worked out is never read by the decision model: its number rests on a calculation's record, which the host is never sent; fails_when=the host is asked about it, or the decision model gives its Mark
  test("a sentence with a figure IncarnaMind worked out goes to the AI model unread", async () => {
    const { core, client, host, run } = await setUp();
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "one" },
        content: [
          text("The harbour office handled "),
          calculatedFigureNode(
            {
              label: "Cargo",
              formula: "",
              inputs: [],
              value: 54000,
              unit: { kind: "plain" },
              approximate: false,
              shown: "54,000",
              show: { language: "en", as: "number", decimals: 0, scale: null },
              literals: [],
              engine: FORMULA_VERSION,
              written: null,
              analysis: { analysis: 1, result: "cargo" },
            },
            "figure",
            "run",
          ),
          text(" tonnes of cargo."),
        ],
      },
    ]);
    await client.settled();
    await choose(core);

    await core.checkMind(run());

    expect(host.asked).toEqual([]);
    const [mark] = Object.values(await marks(client));
    expect(mark?.by).not.toBe(DECIDER.modelId);
  });

  // protects=a sentence whose nearest Passages are a data file's rows is never settled by the decision model where its own check can work the figure out from the whole file (#3282): a sheet's rows state no total, so the host would call a right total Unsupported; fails_when=the host is asked about such a sentence, or its Mark is the decision model's; no_claim=what the AI model then makes of it
  test("a sentence that reads a data file's rows goes to the AI model unread", async () => {
    const { core, client, host, run, readByAiModel } = await setUp([CARGO_TOTAL], {
      cargoSheet: true,
    });
    await choose(core);

    await core.checkMind(run());

    expect(host.asked).toEqual([]);
    expect(readByAiModel()).toEqual([CARGO_TOTAL]);
    const [mark] = Object.values(await marks(client));
    expect(mark?.by).not.toBe(DECIDER.modelId);
  });

  // protects=where a check can count the Library's lists, a sentence about the Library that no Passage is about is left to the AI model's check instead of reading Unsupported; another such sentence still reads Unsupported by the decision model; fails_when=the decision model's Unsupported stands on a sentence the lists could confirm, or every Unsupported is handed to the AI model.
  test("a sentence about the Library that no Passage is about goes to the AI model", async () => {
    const { core, client, host, run, readByAiModel } = await setUp([PENGUINS, IN_LIBRARY], {
      python: true,
    });
    host.aboutLibrary((sentence) => (sentence === IN_LIBRARY ? 0.995 : 0.02));
    await choose(core);

    await core.checkMind(run());

    expect(readByAiModel()).toEqual([IN_LIBRARY]);
    const found = await marks(client);
    expect(found[PENGUINS]).toMatchObject({ state: "unsupported", by: DECIDER.modelId });
    expect(found[IN_LIBRARY]?.by).not.toBe(DECIDER.modelId);
  });

  // protects=in the check that runs by itself on what the assistant writes, which may count the Library's lists too (#3357), a sentence about the Library that no Passage is about is left to the AI model's check rather than read Unsupported by the decision model; fails_when=the decision model's Unsupported stands on a sentence the automatic check could count.
  test("a sentence about the Library the assistant writes goes to the AI model too", async () => {
    const { core, host, readByAiModel } = await setUp([MOON], {
      python: true,
      writes: `${PENGUINS} ${IN_LIBRARY}`,
    });
    host.aboutLibrary((sentence) => (sentence === IN_LIBRARY ? 0.995 : 0.02));
    await choose(core);

    await askAssistant(core, { text: "Write a note on the harbour" });

    expect(readByAiModel()).toEqual([IN_LIBRARY]);
  });

  // protects=a score inside the band of its line is a first reading, not a verdict: the Mark shows it while the AI model checks the sentence, and keeps it as the record once the AI model has answered; fails_when=a score just over the line marks the sentence, the first reading isn't on the Mark while the check runs, or it is gone afterwards; no_claim=how wide the band should be, or how the card draws a first reading.
  test("a score too near its line is a first reading the AI model confirms", async () => {
    const { core, client, host, run, readByAiModel, holdAiModel, aiModelId } = await setUp();
    await choose(core);
    host.answers((asked) => {
      const given = sure(asked);
      return "B" in given ? { B: Math.min(given.B, 0.983), C: Math.min(given.C, 0.853) } : given;
    });
    const release = holdAiModel();

    const running = core.checkMind(run());
    await expect
      .poll(async () => marks(client))
      .toMatchObject({
        [MOON]: { state: "checking", firstReading: "supported" },
        [YEARLY]: { state: "checking", firstReading: "contradicted" },
      });
    expect((await marks(client))[PENGUINS]).not.toHaveProperty("firstReading");
    release();
    await running;

    expect(readByAiModel().sort()).toEqual([MOON, YEARLY].sort());
    expect(await marks(client)).toEqual({
      [MOON]: { state: "supported", quote: MOON, by: aiModelId, firstReading: "supported" },
      [YEARLY]: {
        state: "contradicted",
        quote: WEEKLY,
        by: aiModelId,
        firstReading: "contradicted",
      },
      [PENGUINS]: { state: "unsupported", quote: null, by: DECIDER.modelId },
    });
  });

  // protects=a Mark shows what the Passages' scores lean to as soon as they do, while the decision model is still asked whether that stands as a verdict; and a verdict the decision model then gives itself keeps no first reading; fails_when=a sentence shows nothing until the questions about its Passage alone are answered (the Passage alone, its top line, the conditions it sets), or a first reading stays on a Mark the decision model gave; no_claim=how long a real host takes to answer those questions
  test("a first reading shows while the decision model is still asked whether it stands", async () => {
    const { core, client, host, run, readByAiModel } = await setUp();
    await choose(core);
    const alone = Promise.withResolvers<void>();
    host.answers(async (asked) => {
      if (!asked.among) await alone.promise;
      return sure(asked);
    });

    const running = core.checkMind(run());
    await expect
      .poll(async () => marks(client))
      .toMatchObject({
        [MOON]: { state: "checking", firstReading: "supported" },
        [YEARLY]: { state: "checking", firstReading: "contradicted" },
      });
    alone.resolve();
    await running;

    expect(await marks(client)).toEqual({
      [MOON]: { state: "supported", quote: MOON, by: DECIDER.modelId },
      [YEARLY]: { state: "contradicted", quote: WEEKLY, by: DECIDER.modelId },
      [PENGUINS]: { state: "unsupported", quote: null, by: DECIDER.modelId },
    });
    expect(readByAiModel()).toEqual([]);
  });

  // protects=a first reading belongs to the run that made it: a sentence checked again with no decision model chosen shows none; fails_when=an old first reading stays on a Mark the AI model alone gave; no_claim=how the card draws a Mark.
  test("a sentence checked again with no decision model keeps no old first reading", async () => {
    const { core, client, host, run } = await setUp([MOON, PENGUINS]);
    await choose(core);
    host.answers(({ sentence, passage }) => ({
      B: sentence === MOON && passage.text.includes(MOON) ? 0.9 : 0.02,
      C: 0.01,
    }));
    await core.checkMind(run("with a decision model"));
    expect((await marks(client))[MOON]).toMatchObject({ firstReading: "supported" });

    await choose(core, null);
    await core.checkMind(run("without one"));

    expect((await marks(client))[MOON]).toMatchObject({ state: "supported" });
    expect((await marks(client))[MOON]).not.toHaveProperty("firstReading");
  });

  // protects=every sentence is read by the decision model as the run starts, not as its check gets one of the AI model's places: each Mark shows its first reading while the AI model has answered nothing; fails_when=a sentence past the first six waits for a place before it is read; no_claim=how long a real host takes.
  test("every sentence gets its first reading at once, before the AI model answers any", async () => {
    const { core, client, host, run, holdAiModel } = await setUp(MOONS);
    await choose(core);
    host.answers(({ passage }) => ({
      B: passage.text.includes("Spring tides") ? 0.9 : 0.02,
      C: 0.01,
    }));
    const release = holdAiModel();

    const running = core.checkMind(run());
    await expect
      .poll(async () => Object.values(await marks(client)).filter((mark) => mark.firstReading), {
        timeout: WAIT_LIMIT_MS,
      })
      .toHaveLength(MOONS.length);
    expect(Object.values(await marks(client)).map((mark) => mark.state)).toEqual(
      MOONS.map(() => "checking"),
    );
    release();

    expect(await running).toMatchObject({ kind: "checked", checked: MOONS.length });
  });

  // protects=a first reading adds nothing to what the AI model is asked: the check of the sentence is sent the instructions, the question and the tools it is sent with no decision model chosen, and each sentence is still checked once; fails_when=a reading adds to, or changes, a request to the AI model, or a sentence is checked twice; no_claim=that the AI model's answers are the same, which a real model's run measures, or the order of a search's Passages where the reading and search disagree, which the next test covers.
  test("a first reading changes nothing the AI model is asked", async () => {
    const { core, host, run, sentToAiModel, aiRequests } = await setUp([MOON, PENGUINS]);
    await core.checkMind(run("first"));
    const second = aiRequests();
    await core.checkMind(run("no decision model"));
    const third = aiRequests();
    const plain = sentToAiModel(second);

    await choose(core);
    host.answers(() => ({ B: 0.9, C: 0.01 }));
    await core.checkMind(run("first reading"));

    expect(host.asked.length).toBeGreaterThan(0);
    expect(plain.length).toBeGreaterThan(0);
    expect(sentToAiModel(third)).toEqual(plain);
  });

  // protects=a sentence the decision model read and left to the AI model is checked in the reading's order: each of its searches shows first the Document whose Passage the reading found to be about the sentence, whichever that is, and no check's search reaches the reranking model, read by the decision model or not (#3326); fails_when=the reading's Passages aren't put first, or a check's search is scored by the reranking model; no_claim=which Passages keyword search ranks first.
  test("a sentence it read is checked in the reading's order, with no reranking model", async () => {
    const reranked: string[] = [];
    const { core, host, run, shownBySearch } = await setUp([BOTH], {
      reranker: async (query, candidates) => {
        reranked.push(query);
        return [...candidates];
      },
    });
    await core.checkMind(run("no decision model"));
    expect(shownBySearch().sort()).toEqual(["Harbour office", "Tides"]);

    await choose(core);
    for (const about of ["Tides", "Harbour office"]) {
      host.answers(({ passage }) => ({ B: passage.document === about ? 0.9 : 0.02, C: 0.01 }));
      await core.checkMind(run(`leans on ${about}`));
      expect(shownBySearch()[0]).toBe(about);
    }

    host.answers(() => ({ status: 500 }));
    await core.checkMind(run("unread"));
    expect(reranked).toEqual([]);
  });

  // protects=the Passages a sentence cites are read by the decision model with those its search finds, once each, and a sentence that cites one is never Unsupported on the decision model's word: what its own Citation fails to say is its check's to explain; fails_when=a cited Passage isn't sent, is sent twice, or a citing sentence nothing leans to is marked without the AI model; no_claim=what the AI model's check does with a Citation.
  test("the Passage a sentence cites is read too, and its sentence is never Unsupported unread", async () => {
    const { core, client, host, run, readByAiModel } = await setUp([PENGUINS]);
    const [log] = await addAndProcess(core, [
      await writeSourceFile(await createTempDataFolder(), LOG.name, LOG.contents),
    ]);
    const [lamp] = await core.searchPassages("lighthouse lamp", { mode: "keyword" });
    if (!log || !lamp?.text.includes(LAMP)) throw new Error("The log wasn't added.");
    writeMind(client, [
      {
        type: "paragraph",
        attrs: { id: "one" },
        content: [
          text(`${PENGUINS} `),
          {
            type: "citation",
            attrs: {
              passageId: lamp.passageId,
              documentId: log.id,
              documentName: "Harbour log",
              contentHash: log.contentHash,
              pageFrom: null,
              pageTo: null,
              quote: LAMP,
              check: "found",
              checkReason: null,
            },
          },
        ],
      },
    ]);
    await client.settled();
    await choose(core);

    await core.checkMind(run());

    const [read, ...more] = host.asked.filter(({ state }) => state.sentence === PENGUINS);
    expect(more).toEqual([]);
    const passages = Object.values(read?.state.passages ?? {});
    expect(passages[0]?.text).toContain(LAMP);
    expect(passages.filter((each) => each.text.includes(LAMP))).toHaveLength(1);
    expect(passages.length).toBeGreaterThan(1);
    expect(readByAiModel()).toEqual([PENGUINS]);
  });

  // protects=a number a sentence writes is the Passage's amount only on the decision model's own answer to that question, whether the Passage writes it the same way or another (a table's unit line can make the same digits another amount): without that answer the sentence gets a first reading and its check; fails_when=a sentence with a number is marked Supported with the amounts question unasked or answered no; no_claim=that a real model tells the same amount from another, which the gate's real-model run measures.
  test.each([
    ["written another way, the same amount", "54 thousand", 0.95, "decision model"],
    ["written another way, not surely the same", "54 thousand", 0.6, "AI model"],
    ["written as the sentence writes it, the same amount", "54,000", 0.95, "decision model"],
    ["written as the sentence writes it, not surely the same", "54,000", 0.6, "AI model"],
  ])("a sentence's number %s", async (_, written, sameAmount, by) => {
    const { core, client, host, run, readByAiModel, aiModelId } = await setUp([TONNES]);
    const line = `The harbour office handled ${written} tonnes of cargo.`;
    await addAndProcess(core, [
      await writeSourceFile(await createTempDataFolder(), "Cargo.md", `# Cargo\n\n${line}\n`),
    ]);
    await choose(core);
    host.answers(({ passage }) => ({
      B: passage.text.includes("cargo") ? 0.999 : 0.02,
      C: 0.01,
      N: sameAmount,
    }));

    await core.checkMind(run());

    expect(host.asked.some((each) => each.questions.join() === "N")).toBe(true);
    const mark = (await marks(client))[TONNES];
    if (by === "decision model") {
      expect(mark).toEqual({ state: "supported", quote: line, by: DECIDER.modelId });
      expect(readByAiModel()).toEqual([]);
    } else {
      expect(mark).toMatchObject({ by: aiModelId, firstReading: "supported" });
      expect(readByAiModel()).toEqual([TONNES]);
    }
  });

  // protects=a sentence a Passage is about without settling it (a real model scored 0.36 to 0.70 where the Passage gave the figure by a sum, or said "may" for the sentence's "must") is never Unsupported on the decision model's word: its own check reads it, with no first reading shown; fails_when=such a sentence is marked without the AI model, or shows a first reading; no_claim=that the AI model then reads it right, or that the line is right for another model.
  test.each([
    ["half states it", { B: 0.4, C: 0.05 }],
    ["half opposes", { B: 0.05, C: 0.4 }],
  ])("a sentence a Passage %s goes to the AI model unread", async (_, answer) => {
    const { core, client, host, run, readByAiModel, aiModelId } = await setUp([PENGUINS]);
    await choose(core);
    host.answers(() => answer);

    await core.checkMind(run());

    expect(readByAiModel()).toEqual([PENGUINS]);
    const mark = (await marks(client))[PENGUINS];
    expect(mark).toMatchObject({ state: "unsupported", by: aiModelId });
    expect(mark).not.toHaveProperty("firstReading");
  });

  // protects=a first reading the AI model never confirmed stays on the Mark, which reads not checked for the reason the check gave; fails_when=the first reading is lost with the failed check, or the sentence reads Supported on it; no_claim=the words the card puts to it.
  test("a first reading stays when the AI model's check is stopped", async () => {
    const { core, client, host, run, holdAiModel } = await setUp([MOON]);
    await choose(core);
    host.answers(({ passage }) => ({ B: passage.text.includes(MOON) ? 0.9 : 0.02, C: 0.01 }));
    holdAiModel();

    const running = core.checkMind(run("stopped"));
    await expect
      .poll(async () => (await marks(client))[MOON]?.firstReading, { timeout: WAIT_LIMIT_MS })
      .toBe("supported");
    await core.cancelCheck("stopped");
    await running;

    expect((await marks(client))[MOON]).toMatchObject({
      state: "not-checked",
      firstReading: "supported",
    });
  });

  // protects=a decision host that refuses every request stops being asked for the rest of the run, the AI model checks every sentence, and the run ends as one with no decision model does, with no problem to show; fails_when=sentences stay unchecked, the host keeps being asked, or the result carries a failure; no_claim=which failures a real host returns, or how long a host that never answers is waited for.
  test("a host that refuses every request leaves every sentence to the AI model, with no problem", async () => {
    const { core, client, host, run, readByAiModel } = await setUp(MOONS);
    const plain = await core.checkMind(run("plain"));
    await choose(core);
    host.answers(() => ({ status: 401 }));

    const result = await core.checkMind(run());

    expect(result).toEqual(plain);
    expect(result).toMatchObject({ kind: "checked", checked: MOONS.length });
    expect(readByAiModel().sort()).toEqual([...MOONS].sort());
    expect(Object.values(await marks(client)).map((mark) => mark.state)).toEqual(
      MOONS.map(() => "unsupported"),
    );
    // The host is sent 32 requests at once: those that would start after the refusal never go.
    expect(host.asked.length).toBeLessThanOrEqual(32);
  });

  // protects=nothing goes to a decision host until the User chooses a model for checks, choosing it is the consent to that host, and taking the consent back stops the requests; fails_when=a request leaves before the choice or after the consent is revoked; no_claim=the Settings row that makes the choice.
  test("nothing goes to the host before the choice, or after its consent is taken back", async () => {
    const { core, host, run, readByAiModel } = await setUp();
    await core.checkMind(run("before"));
    expect(host.asked).toEqual([]);
    expect(readByAiModel().sort()).toEqual([MOON, PENGUINS, YEARLY].sort());

    await choose(core);
    const flow = (await core.listDataFlows()).find((each) => each.flow.id === "decision-checks");
    expect(flow).toMatchObject({ consent: "accepted", flow: { sends: ["checked-sentences"] } });
    await core.checkMind(run("chosen"));
    const sent = host.asked.length;
    expect(sent).toBeGreaterThan(0);

    if (!flow) throw new Error("The flow isn't listed.");
    await core.revokeConsent("decision-checks", flow.flow.service.id);
    await core.checkMind(run("revoked"));
    expect(host.asked).toHaveLength(sent);
  });

  // protects=a second run reads the same sentences to the same Marks; fails_when=a Mark or its quote differs between two runs of the same Note; no_claim=a real model's run-to-run movement, which the band covers.
  test("checking twice gives the same Marks", async () => {
    const { core, client, run } = await setUp();
    await choose(core);
    await core.checkMind(run("first"));
    const first = await marks(client);

    await core.checkMind(run("second"));

    expect(await marks(client)).toEqual(first);
  });

  // protects=Stop ends a run whose sentences wait on the decision host; fails_when=the run goes on, or hangs, after Stop; no_claim=how fast a real host answers.
  test("Stop ends a run that waits on the decision host", async () => {
    const { core, host, run } = await setUp();
    await choose(core);
    const asked = Promise.withResolvers<void>();
    host.answers(() => {
      asked.resolve();
      return new Promise<Answer>(() => {});
    });

    const running = core.checkMind(run("stopped"));
    await asked.promise;
    await core.cancelCheck("stopped");

    expect(await running).toEqual({ kind: "cancelled" });
  });

  // protects=a host that refuses some requests costs no sentence its Mark: a sentence it read keeps its reading, every sentence it didn't goes to the AI model, and the run ends with no problem; fails_when=a sentence is left without a Mark, or the result carries a failure; no_claim=which sentences the host answered before it refused.
  test("a host that refuses some requests still leaves every sentence a Mark", async () => {
    const { core, client, host, run, readByAiModel, aiModelId } = await setUp([
      MOON,
      YEARLY,
      PENGUINS,
    ]);
    await choose(core);
    host.answers((asked) => (asked.sentence === YEARLY ? { status: 429 } : sure(asked)));

    const result = await core.checkMind(run());

    expect(result).toEqual({
      kind: "checked",
      sentences: 3,
      checked: 3,
      smallModel: false,
      stop: null,
    });
    const marked = await marks(client);
    expect(marked[YEARLY]).toEqual({ state: "contradicted", quote: WEEKLY, by: aiModelId });
    expect(marked[PENGUINS]?.state).toBe("unsupported");
    expect(marked[MOON]?.state).toBe("supported");
    expect(readByAiModel()).toContain(YEARLY);
  });

  // protects=only a model with measured lines can be chosen, and none while everything stays on this computer; fails_when=an unmeasured model or a host with no key is saved as the choice; no_claim=which models are measured.
  test("a model without measured lines, or a host without its key, can't be chosen", async () => {
    const { core } = await setUp();
    await expect(choose(core, { host: "openrouter", modelId: "liquid/d1-ultra" })).rejects.toThrow(
      /can’t use that decision model/,
    );
    await expect(choose(core, { host: "liquid", modelId: "d1-ultra" })).rejects.toThrow();
    expect((await core.getSettings()).device.checkDecisionModel).toBeNull();

    await choose(core);
    expect((await core.getSettings()).device.checkDecisionModel).toEqual(DECIDER);
    await choose(core, null);
    expect((await core.getSettings()).device.checkDecisionModel).toBeNull();
  });

  // protects=choosing the decision model while its host has no key says which key to add, in the words of checking, and saves nothing; fails_when=the sentence says the key is for sorting, or the choice is kept; no_claim=the wording for a host that also needs account details.
  test("choosing it before its host has a key says which key to add, to check with it", async () => {
    const core = startCore(await createTempDataFolder(), { keychain: createMemoryKeychain() });

    await expect(choose(core)).rejects.toThrow("Add your OpenRouter key to check with it.");
    expect((await core.getSettings()).device.checkDecisionModel).toBeNull();
  });
});

const SOURCE_LINE = "These lines come from the Tides file alone.";

describe("The decision model sorts the Note's sentences (#3334)", { timeout: 30_000 }, () => {
  const leavesOut =
    (...left: string[]) =>
    (sentence: string) =>
      left.includes(sentence) ? 0.02 : 0.95;

  // protects=with a decision model in use the Note's sentences are sorted by it, each sent whole and alone, and one it says needs no check gets no Mark; fails_when=the AI model is still asked to sort, a sentence about the Note itself gets a Mark, or a sort request holds more of the Note than its one sentence.
  test("it decides which sentences need a check, each asked alone, and the AI model is not asked to sort", async () => {
    const { core, client, host, run, sortsByAiModel } = await setUp([MOON, SOURCE_LINE]);
    host.sorts(leavesOut(SOURCE_LINE));
    await choose(core);

    expect(await core.checkMind(run())).toMatchObject({ kind: "checked", checked: 1 });

    expect(Object.keys(await marks(client))).toEqual([MOON]);
    expect(sortsByAiModel()).toBe(0);
    expect(host.sorted).toHaveLength(2);
    expect(host.sorted).toEqual(
      expect.arrayContaining([{ sentence: MOON }, { sentence: SOURCE_LINE }]),
    );
  });

  // protects=a sentence that writes a figure is checked whatever the sort says of it, as with the AI model's sort; fails_when=a low score leaves a figure in the Note unchecked.
  test("a sentence with a figure is checked even where it says none is needed", async () => {
    const { core, client, host, run } = await setUp([MOON, TONNES]);
    host.sorts(leavesOut(TONNES));
    await choose(core);

    await core.checkMind(run());

    expect(Object.keys(await marks(client)).sort()).toEqual([MOON, TONNES].sort());
  });

  // protects=a sentence about the Library itself, which reads like words about the Note, is asked about once more and checked; fails_when=the sort leaves it out with no Mark, so its count is never checked.
  test("a sentence about the Library that it would leave out is checked", async () => {
    const { core, client, host, run, sortsByAiModel } = await setUp([
      MOON,
      IN_LIBRARY,
      SOURCE_LINE,
    ]);
    host.sorts(leavesOut(IN_LIBRARY, SOURCE_LINE));
    host.aboutLibrary((sentence) => (sentence === IN_LIBRARY ? 0.995 : 0.6));
    await choose(core);

    await core.checkMind(run());

    expect(Object.keys(await marks(client)).sort()).toEqual([MOON, IN_LIBRARY].sort());
    expect(sortsByAiModel()).toBe(0);
  });

  // protects=a host that can't be asked leaves the sort to the AI model, and every sentence still gets its Mark; fails_when=a refused sort request ends the check or leaves sentences unsorted.
  test("a host that refuses the sort leaves it to the AI model", async () => {
    const { core, client, host, run, sortsByAiModel } = await setUp([MOON, PENGUINS]);
    host.sorts(() => ({ status: 500 }));
    await choose(core);

    expect(await core.checkMind(run())).toMatchObject({ kind: "checked", checked: 2 });

    expect(sortsByAiModel()).toBe(1);
    expect(Object.keys(await marks(client)).sort()).toEqual([MOON, PENGUINS].sort());
  });

  // protects=with no decision model the AI model sorts as before; fails_when=the sort is skipped or sent anywhere else without one.
  test("with no decision model the AI model sorts", async () => {
    const { core, host, run, sortsByAiModel } = await setUp([MOON, PENGUINS]);

    await core.checkMind(run());

    expect(sortsByAiModel()).toBe(1);
    expect(host.sorted).toEqual([]);
  });
});

describe("A decision model that reads by default (#3118)", { timeout: 30_000 }, () => {
  /** The decision-checks flow's services as Settings › Privacy lists them. */
  const listed = async (core: Core) =>
    (await core.listDataFlows())
      .filter(({ flow }) => flow.id === "decision-checks")
      .map(({ flow, consent }) => `${flow.service.id} ${consent}`);

  // protects=a User who never chose reads with the measured model where their check's AI model already runs on its host's service, and Privacy lists that from the first run; fails_when=nothing reads, the AI model is asked about a sentence the decision model decided, or Privacy doesn't list the flow; no_claim=that reading by default ships, which is one value, or that the model's scores are right.
  test("it reads where the check's AI model runs on its host's service, and Privacy lists it", async () => {
    const { core, client, run, readByAiModel, service } = await setUp(undefined, {
      readsByDefault: true,
    });
    expect(await listed(core)).toEqual([`${service?.id} not-asked`]);

    await core.checkMind(run());

    expect(await marks(client)).toEqual({
      [MOON]: { state: "supported", quote: MOON, by: DECIDER.modelId },
      [YEARLY]: { state: "contradicted", quote: WEEKLY, by: DECIDER.modelId },
      [PENGUINS]: { state: "unsupported", quote: null, by: DECIDER.modelId },
    });
    expect(readByAiModel()).toEqual([]);
    expect(await listed(core)).toEqual([`${service?.id} accepted`]);
    expect((await core.getSettings()).device.checkDecisionModel).toBeNull();
  });

  // protects=the build ships with the measured model reading for a User who hasn't said, where their check already goes to its host's service (#3118); fails_when=the shipped value is off, so that User's check is read by nobody first; no_claim=anything of what the reading does, which the tests around this one show with the value set.
  test("as shipped, it reads for a User who hasn't said", async () => {
    const { core, host, run } = await setUp(undefined, { asShipped: true });

    await core.checkMind(run());

    expect(new Set(host.asked.map(({ state }) => state.sentence))).toEqual(
      new Set([MOON, YEARLY, PENGUINS]),
    );
    expect((await core.getSettings()).device.checkDecisionModel).toBeNull();
  });

  // protects=turning it off ends it and forgets what allowed it, before its first run too, and so does taking it back in Privacy, which no later run puts back by itself; fails_when=a run reads after either, Privacy still lists the flow, or the flow is allowed again without the User; no_claim=how Settings draws the switch.
  test("off, or taken back in Privacy, ends it until the User turns it on again", async () => {
    const { core, host, run, readByAiModel, service } = await setUp(undefined, {
      readsByDefault: true,
    });
    const serviceId = service?.id ?? "";
    const readsNow = async (id: string) => {
      const before = host.asked.length;
      await core.checkMind(run(id));
      return host.asked.length > before;
    };
    await choose(core, "off");
    expect(await listed(core)).toEqual([]);
    expect(await readsNow("off before any run")).toBe(false);
    expect(readByAiModel().sort()).toEqual([MOON, YEARLY, PENGUINS].sort());

    await choose(core, null);
    expect(await readsNow("on again")).toBe(true);
    expect(await listed(core)).toEqual([`${serviceId} accepted`]);
    await choose(core, "off");
    expect(await listed(core)).toEqual([]);
    expect(await readsNow("off after a run")).toBe(false);

    await choose(core, null);
    expect(await readsNow("on once more")).toBe(true);
    await core.revokeConsent("decision-checks", serviceId);
    expect((await core.getSettings()).device.checkDecisionModel).toBe("off");
    expect(await listed(core)).toEqual([]);
    expect(await readsNow("taken back")).toBe(false);
  });

  // protects=Undo of a Privacy turn-off never brings back a choice the User ended afterwards: a later change of the switch in Settings voids what Undo kept; fails_when=Undo turns the decision model on again after the User turned it on and then off in Settings
  test("Undo of a Privacy turn-off doesn't turn it on again after a later off in Settings", async () => {
    const { core, host, run, service } = await setUp(undefined, { readsByDefault: true });
    const serviceId = service?.id ?? "";
    await core.checkMind(run("read once"));
    const revokedAt = await core.revokeConsent("decision-checks", serviceId);
    if (revokedAt === null) throw new Error("Nothing was taken back.");
    await choose(core);
    await choose(core, "off");

    await core.restoreConsent("decision-checks", serviceId, revokedAt);

    expect((await core.getSettings()).device.checkDecisionModel).toBe("off");
    const before = host.asked.length;
    await core.checkMind(run("after Undo"));
    expect(host.asked).toHaveLength(before);
  });

  // protects=reading by default is only for a check whose AI model runs on the decision model's own service: a key to that service saved beside an AI model elsewhere sends it nothing, and neither does Local mode; once the User turns it on themselves it reads every check, that one too; fails_when=the host is asked for a check that goes to another service under the default alone, or in Local mode, or isn't asked for it after the User's own choice; no_claim=which services host a measured model.
  test("a check whose AI model runs elsewhere, or Local mode, sends the host nothing until the User turns it on", async () => {
    const { core, host, run } = await setUp(undefined, { readsByDefault: true });
    const elsewhere = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-test",
      modelId: "claude-haiku-5-5",
    });
    if (elsewhere.service) await core.allowDataFlow("checks", elsewhere.service.id);
    const withModelElsewhere = (id: string) => ({
      ...run(id),
      model: { providerId: elsewhere.id, modelId: "claude-haiku-5-5" },
    });

    const checked = await core.checkMind(withModelElsewhere("elsewhere"));
    expect(checked).toMatchObject({ kind: "checked", checked: 3 });
    expect(host.asked).toEqual([]);

    await core.setLocalOnly(true);
    await core.checkMind(run("local"));
    expect(host.asked).toEqual([]);

    await core.setLocalOnly(false);
    await choose(core);
    await core.checkMind(withModelElsewhere("elsewhere, turned on"));
    expect(new Set(host.asked.map(({ state }) => state.sentence))).toEqual(
      new Set([MOON, YEARLY, PENGUINS]),
    );
  });

  // protects=the screen never says off while it reads: with the User's own AI model for checks elsewhere, a Note checked with a model on the decision model's service is not read by default, Settings shows the switch off and Privacy lists nothing; fails_when=the default is decided by the run's service while Settings and Privacy go by the User's own model's, so a Note's own model sends the host its sentences behind a switch that shows off
  test("a Note with its own model on the host's service is not read while the User's own model is elsewhere", async () => {
    const { core, host, run, providerId, aiModelId } = await setUp(undefined, {
      readsByDefault: true,
    });
    const elsewhere = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-test",
      modelId: "claude-haiku-5-5",
    });
    if (elsewhere.service) await core.allowDataFlow("checks", elsewhere.service.id);
    await core.updateSettings({
      user: { chatModel: { providerId: elsewhere.id, modelId: "claude-haiku-5-5" } },
    });

    const checked = await core.checkMind({
      ...run("the Note's own model"),
      model: { providerId, modelId: aiModelId },
    });

    expect(checked).toMatchObject({ kind: "checked", checked: 3 });
    expect(host.asked).toEqual([]);
    expect((await core.getCheckDecision()).reads).toBeNull();
    expect(await listed(core)).toEqual([]);
  });

  // protects=Settings is told the one model its switch turns on, its host by name, and whether it is set to read: by default where the User's checks go to its service, also before their first check has asked about checks, by choice once they turn it on, not at all when off, in Local mode, with the AI model elsewhere and no choice, or once the key it rides on is gone, which also forgets the choice; fails_when=the switch would show off where a check will be read, on where none will, or a model stays chosen with no key; no_claim=how Settings words it.
  test("Settings is told whether it reads, by default or by choice, and why it can't", async () => {
    const { core, providerId, service } = await setUp(undefined, { readsByDefault: true });
    const shown = async () => {
      const { reads, blocked } = await core.getCheckDecision();
      return { reads, blocked };
    };
    expect(await core.getCheckDecision()).toEqual({
      model: { ...DECIDER, name: "Decider v1.2" },
      hostName: { en: "OpenRouter", zh: "OpenRouter" },
      maker: "Perplexity",
      reads: "default",
      blocked: null,
    });
    // Before the User's first check has asked about checks, the switch already shows what it
    // will do, and Privacy lists nothing: nothing goes yet.
    await core.revokeConsent("checks", service?.id ?? "");
    expect(await shown()).toEqual({ reads: "default", blocked: null });
    expect((await core.listDataFlows()).map(({ flow }) => flow.id)).not.toContain(
      "decision-checks",
    );
    await core.allowDataFlow("checks", service?.id ?? "");
    await choose(core, "off");
    expect(await shown()).toEqual({ reads: null, blocked: null });
    await choose(core);
    expect(await shown()).toEqual({ reads: "chosen", blocked: null });
    await core.setLocalOnly(true);
    expect(await shown()).toEqual({ reads: null, blocked: "local-mode" });
    await core.setLocalOnly(false);

    const elsewhere = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-test",
      modelId: "claude-haiku-5-5",
    });
    await choose(core, null);
    await core.updateSettings({
      user: { chatModel: { providerId: elsewhere.id, modelId: "claude-haiku-5-5" } },
    });
    expect(await shown()).toEqual({ reads: null, blocked: null });
    await choose(core);
    expect(await shown()).toEqual({ reads: "chosen", blocked: null });

    await core.deleteChatProvider(providerId);
    expect(await shown()).toEqual({ reads: null, blocked: "no-key" });
    expect((await core.getSettings()).device.checkDecisionModel).toBeNull();
  });

  // protects=Settings › Privacy can say the flow is on by default before anything was sent, and since when once it has read, from the same rule a run reads by and not from a record of an act; a User's own choice is not marked so; fails_when=the flow by default is listed as waiting to be allowed, carries a date before its first run, or the User's own choice is marked as the default; no_claim=the words Privacy uses.
  test("Privacy is told it is on by default, and since when once it has read", async () => {
    const { core, run } = await setUp(undefined, { readsByDefault: true });
    const flow = async () => {
      const found = (await core.listDataFlows()).find((each) => each.flow.id === "decision-checks");
      return found && { byDefault: found.byDefault ?? false, since: found.decidedAt };
    };
    expect(await flow()).toEqual({ byDefault: true, since: null });

    await core.checkMind(run());
    expect(await flow()).toEqual({ byDefault: true, since: expect.any(String) });

    await choose(core);
    expect(await flow()).toEqual({ byDefault: false, since: expect.any(String) });
  });

  // protects=turning it off in Settings › Privacy can be undone: Undo puts the choice back as it was, by default or the User's own, with the date it had, before its first run too, when there is no decision to bring back; fails_when=Undo leaves it off, turns a default into a choice, or the first Turn off returns nothing to undo; no_claim=how Privacy offers Undo.
  test.each([
    ["on by default, before its first run", null, false],
    ["on by default, after a run", null, true],
    ["turned on by the User", DECIDER, true],
  ] as const)("Privacy's Turn off is undone for one %s", async (_, chosen, ranFirst) => {
    const { core, host, run, service } = await setUp(undefined, { readsByDefault: true });
    const serviceId = service?.id ?? "";
    if (chosen) await choose(core, chosen);
    if (ranFirst) await core.checkMind(run("first"));
    const before = await core.listDataFlows();

    const at = await core.revokeConsent("decision-checks", serviceId);
    expect((await core.getCheckDecision()).reads).toBeNull();
    if (!at) throw new Error("Turn off gave nothing to undo.");
    await core.restoreConsent("decision-checks", serviceId, at);

    expect((await core.getSettings()).device.checkDecisionModel).toEqual(chosen);
    expect(await core.listDataFlows()).toEqual(before);
    const asked = host.asked.length;
    await core.checkMind(run("after Undo"));
    expect(host.asked.length).toBeGreaterThan(asked);
  });

  // protects=reading by default rests on the User having allowed checks to that service: one who took that back, and declines when asked, sends the decision model's host nothing and Privacy lists no flow to it; fails_when=the host is asked, or the flow is listed or recorded; no_claim=what the check itself says when the User declines.
  test("a User who hasn't allowed checks to that service sends the host nothing", async () => {
    const { core, host, run, service, declineFromNow } = await setUp(undefined, {
      readsByDefault: true,
    });
    await core.revokeConsent("checks", service?.id ?? "");
    declineFromNow();
    expect(await listed(core)).toEqual([]);

    const result = await core.checkMind(run());

    expect(result.kind).not.toBe("checked");
    expect(host.asked).toEqual([]);
    expect(await listed(core)).toEqual([]);
  });

  // protects=with reading by default not shipped, a User who never chose is read by no decision model; fails_when=the host is asked; no_claim=nothing more.
  test("it reads nothing where it isn't on by default", async () => {
    const { core, host, run } = await setUp();
    await core.checkMind(run());
    expect(host.asked).toEqual([]);
  });
});
