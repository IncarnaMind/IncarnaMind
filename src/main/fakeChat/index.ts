/**
 * A scripted chat model for the smoke tests: no network and no keys. Only
 * test builds (`electron-vite build --mode test`) contain this file, and only
 * `INCARNAMIND_FAKE_CHAT=1` turns it on.
 *
 * A Question with "blank reply" in it gets a reply with no text at all. One with "refused request"
 * in it is refused as a provider refuses a request it can't take (HTTP 400), quoting it; one with
 * "overloaded" in it fails the first time it is asked, as its reply begins, as Anthropic's
 * "Overloaded" does. One with "out of credit", "wrong key", "too many requests" or "no connection"
 * in it fails as OpenAI answers an account with no credit (HTTP 429), a key it doesn't know (401)
 * and a rate limit (429) do, and as a request that never reaches the provider does. A model whose id ends
 * "-not-found" fails as one its provider doesn't know when it answers; one ending "-claims-not-found"
 * does when it finds or checks claims; one ending "-claims-offline" can't reach its provider the
 * first time it finds claims; one ending "-claims-undecided" says nothing of the last sentence
 * it is shown when it finds claims, however often it is asked. A key with "refused" in it is refused,
 * as a provider refuses a wrong key (HTTP 401); one with "no-credit" in it
 * as a provider refuses an account with nothing left (HTTP 402). A model whose id ends "-no-tools" refuses
 * Tools and structured output, as a small server model does, so its Answers have no Citations;
 * a test's hold stops every sentence judgement until it releases it.
 * A Document whose text says "slowly" takes a moment to tag or organize; one whose text says "unreachable"
 * can't reach the model the first time it is tagged or organized (nor on the retry that follows; one that
 * says "stays unreachable" never can), one that says
 * "rate-limited" meets its rate limit, and one that says "out of credit" meets an account with none
 * the first time it is tagged or organized.
 */

import { APICallError, StreamProviderError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { ChatModelFactory, MeetingSummaryItem } from "../../core";
import { searchParts } from "./answers";
import { isCell } from "./cells";
import { CHECK_RUN, fakeRestate, fakeSentenceBatch, thinksPastItsRoom } from "./checks";
import { fakeBrief, fakeClaims, findsClaims } from "./claims";
import { fakeRecordJudgement } from "./confirm";
import { editParts, fakeEdit } from "./edit";
import { asksForCitations, helpModelParts, holdsHelp } from "./meetingHelp";
import { asksForPlan, fakePlan } from "./plan";
import {
  type GenerateOptions,
  lastQuestion,
  lastUserText,
  SLOWLY,
  type StreamPart,
  systemOf,
  USAGE,
} from "./prompt";
import { fakeResearchTags } from "./researchTags";
import { fakeSkillDraft } from "./skillDraft";
import { refusal, replyParts, streamedText } from "./stream";
import {
  fakeStructuredOutput,
  SLOW_TAGGING_MS,
  tagsOutOfCredit,
  tagsRateLimited,
  tagsRefused,
  tagsSlowly,
  tagsUnreachable,
} from "./structured";

/** Time between two streamed words: slow enough for a test to watch the Answer grow. */
const WORD_DELAY_MS = 60;
/** For a Question asked "slowly": the wait before each step, and between two words of the Answer. */
const SLOW_STEP_MS = 1200;
const SLOW_WORD_MS = 250;
/** An Edit with AI asked "forever" writes nothing until it is stopped, or this long. */
const HOLD_MS = 120_000;
const PAUSE_HALFWAY = /\bpause halfway\b/i;
/** Between two words of Edit with AI's new text: a passage takes a moment, not seconds. */
const EDIT_WORD_MS = 10;

const QUESTION_FAILURES: readonly {
  when: RegExp;
  status?: number;
  message: string;
  type?: string;
}[] = [
  {
    when: /\bout of credit\b/i,
    status: 429,
    message: "You exceeded your current quota, please check your plan and billing details.",
    type: "insufficient_quota",
  },
  { when: /\bwrong key\b/i, status: 401, message: "Incorrect API key provided." },
  { when: /\btoo many requests\b/i, status: 429, message: "Rate limit reached for requests" },
  { when: /\bno connection\b/i, message: "Cannot connect to API: fetch failed" },
];

/** The cells whose provider has refused them once already ("busy" in the Question). */
const refusedOnce = new Set<string>();
const offline = new Set<string>();
const overloadedOnce = new Set<string>();
/** The Questions a provider has told to "slow down" once already (#2944). */
const slowedDownOnce = new Set<string>();
/** How long a "slow down" 429 says to wait: past the 5 s a line names a wait after. */
const SLOW_DOWN_SECONDS = 6;

const SUMMARY_FIXTURES = [
  {
    opening: "The release has a new schedule and owners for the remaining work.",
    updated: "The partner briefing stays on schedule. The launch and payment review have moved.",
    rows: [
      { kind: "decision", text: "Keep the partner briefing on 26 November." },
      {
        kind: "decision",
        text: "The launch moves to 18 November.",
        revision: { status: "active", text: "The launch moves to 20 November instead." },
      },
      {
        kind: "action",
        text: "Dana will confirm the payment provider’s review on Friday.",
        revision: {
          status: "active",
          text: "Alex will confirm the payment provider’s review on Monday.",
        },
      },
      {
        kind: "action",
        text: "Dana will send the preview invitations.",
        revision: { status: "cancelled", text: "Dana’s preview invitations are canceled." },
      },
      {
        kind: "action",
        text: "Riley will publish the release checklist.",
        revision: { status: "done", text: "Riley has published the release checklist." },
      },
    ],
  },
  {
    opening: "会上调整了上线安排，明确了余下工作的负责人。",
    updated: "合作伙伴说明会如期举行。上线和审核日期已调整。",
    rows: [
      { kind: "decision", text: "合作伙伴说明会仍在11月26日举行。" },
      {
        kind: "decision",
        text: "上线改到11月18日。",
        revision: { status: "active", text: "上线改到11月20日。" },
      },
      {
        kind: "action",
        text: "Dana 周五确认支付服务方的审核进度。",
        revision: { status: "active", text: "由 Alex 周一确认支付服务方的审核进度。" },
      },
      {
        kind: "action",
        text: "Dana 负责发送预览邀请。",
        revision: { status: "cancelled", text: "取消 Dana 发送预览邀请的安排。" },
      },
      {
        kind: "action",
        text: "Riley 负责发布上线清单。",
        revision: { status: "done", text: "Riley 已发布上线清单。" },
      },
    ],
  },
] satisfies readonly {
  opening: string;
  updated: string;
  rows: readonly {
    kind: MeetingSummaryItem["kind"];
    text: string;
    revision?: Pick<MeetingSummaryItem, "status" | "text">;
  }[];
}[];

function fakeBriefQuestions({ prompt }: GenerateOptions): string | null {
  if (!systemOf(prompt).startsWith("Prepare three distinct")) return null;
  const { language, sources }: { language: string; sources: { source: number; text: string }[] } =
    JSON.parse(lastUserText(prompt));
  const examples =
    language === "zh-CN"
      ? [
          ["年费是多少？", "年费为五百四十元。"],
          ["付款期限是多久？", "付款期限为三十天。"],
          ["何时带样品过来？", "我周五带样品过来。"],
        ]
      : [
          ["What is the annual rate?", "The annual rate is $540."],
          ["When is payment due?", "Payment is due within 30 days."],
          ["When will the samples be brought?", "I will bring the samples on Friday."],
        ];
  return JSON.stringify(
    examples.map(([question, quote]) => {
      const row = sources.find((s) => quote && s.text.includes(quote));
      return { question, source: row?.source ?? null, quote: row ? quote : null };
    }),
  );
}

function fakeMeetingReview({ prompt }: GenerateOptions): string | null {
  if (!systemOf(prompt).startsWith("Review the complete finished meeting transcript")) return null;
  const { utterances }: { utterances: { text: string }[] } = JSON.parse(lastUserText(prompt));
  const candidate = [
    [
      "Could each department report how many packing crates it needs?",
      "We would have to count them first.",
    ],
    ["各部门能报一下需要多少个周转箱吗？", "这个要先回去统计一下。"],
  ].find((exchange) => exchange.every((text) => utterances.some((cue) => cue.text === text)));
  return JSON.stringify(candidate ? [candidate] : []);
}

function fakeMeetingSummary({ prompt }: GenerateOptions): string | null {
  const instructions = systemOf(prompt);
  if (!instructions.startsWith("Write a concise, standalone summary of the meeting")) return null;
  const {
    previous,
    items = [],
    utterances,
  }: {
    previous: string | null;
    items?: MeetingSummaryItem[];
    utterances: { line: number; text: string }[];
  } = JSON.parse(lastUserText(prompt));
  const sourceOf = (text: string) => utterances.find((entry) => entry.text.includes(text))?.line;
  const said = (text: string) => sourceOf(text) !== undefined;
  const known = (text: string) => said(text) || items.some((item) => item.text === text);
  const fixture = SUMMARY_FIXTURES.find((sample) =>
    sample.rows.some(({ text, revision }) => known(text) || (revision && known(revision.text))),
  );
  const accountForActive = items.some((item) => item.status === "active");
  const changes =
    fixture?.rows.flatMap(
      ({
        kind,
        text,
        revision,
      }): (Omit<MeetingSummaryItem, "id"> & {
        id: number | null;
        quotes: { source: number; quote: string }[];
      })[] => {
        const prior = items.find((item) => item.text === text || item.text === revision?.text);
        const revisedSource = revision ? sourceOf(revision.text) : undefined;
        if (revision && revisedSource !== undefined && prior?.text !== revision.text)
          return [
            {
              id: prior?.id ?? null,
              kind,
              ...revision,
              quotes: [{ source: revisedSource, quote: revision.text }],
            },
          ];
        const source = sourceOf(text);
        if (prior || source === undefined) return [];
        return [{ id: null, kind, status: "active", text, quotes: [{ source, quote: text }] }];
      },
    ) ?? [];
  return JSON.stringify({
    summary: fixture?.rows.some(({ revision }) => revision && known(revision.text))
      ? fixture.updated
      : (previous ??
        fixture?.opening ??
        "The meeting opened with a discussion of the launch date."),
    changes,
    ...(accountForActive && {
      unchanged: items
        .filter(
          (item) => item.status === "active" && !changes.some((change) => change.id === item.id),
        )
        .map((item) => item.id),
    }),
  });
}

/**
 * The scripted replies to a request that doesn't ask for JSON, in order: the first that
 * doesn't return null answers it.
 */
const GENERATE_HANDLERS: readonly ((options: GenerateOptions) => string | null)[] = [
  fakeBriefQuestions,
  fakeMeetingSummary,
  fakeMeetingReview,
  fakeSentenceBatch,
  fakeRestate,
  fakePlan,
  fakeResearchTags,
  fakeBrief,
  fakeClaims,
  fakeRecordJudgement,
  fakeSkillDraft,
  (options) => fakeEdit(options.prompt)?.text ?? null,
];

function generatedText(options: GenerateOptions): string {
  for (const handler of GENERATE_HANDLERS) {
    const text = handler(options);
    if (text !== null) return text;
  }
  return "OK";
}

/**
 * A slow check holds until a test releases it through `incarnamindSlowCheck`, so a window test can
 * open a Citation whose sentence is still judged without leaning on a time (#2375). `holdSort`
 * holds a Note's sort after the first sentence it names, so a window test sees that sentence's
 * check start while the rest are named (#1624). `holdCite` holds a reply's cite call, so a window
 * test sees the numbers a call help reply writes before its quotes come (#2847); `holdAsked`, the
 * one request for the Citations a reply left out, so it sees the reply's text while that is out.
 */
const slowCheck = {
  hold: false,
  holdSort: false,
  holdCite: false,
  holdAsked: false,
  holdCellStart: false,
  holdCellFinish: false,
  waiting: [] as (() => void)[],
  /** What each step in `waiting` is: a step of a sentence's check Run, or another. */
  kinds: [] as ("check-run" | "other")[],
  release() {
    slowCheck.kinds.length = 0;
    for (const go of slowCheck.waiting.splice(0)) go();
  },
};

const held = (kind: (typeof slowCheck.kinds)[number]) =>
  new Promise<void>((go) => {
    slowCheck.waiting.push(go);
    slowCheck.kinds.push(kind);
  });
(globalThis as { incarnamindSlowCheck?: typeof slowCheck }).incarnamindSlowCheck = slowCheck;

/**
 * Every request a model was sent, with where it would have gone and the key it carried, so a
 * window test can see that a key reaches no service before the User chooses one (#2865).
 */
const requestsSent: {
  /** The catalog id, or the kind of provider where it has none. */
  service: string;
  endpoint: string | null;
  apiKey: string | null;
}[] = [];
(globalThis as { incarnamindFakeChatRequests?: typeof requestsSent }).incarnamindFakeChatRequests =
  requestsSent;

/** A sentence's word in a sort's reply, `"1":"claim"`, as the checks read it while it streams. */
const SORT_ENTRY = /"\d+"\s*:\s*"\w+"/;

/** A sort's reply that waits, after the first sentence it names, for the test to release it. */
function heldAfterFirstClaim(
  streamed: ReturnType<typeof streamedText>,
): ReturnType<typeof streamedText> {
  let reply = "";
  return {
    stream: streamed.stream.pipeThrough(
      new TransformStream<StreamPart, StreamPart>({
        async transform(part, controller) {
          // The reply has no spaces to stream it by, so it comes an entry at a time, as a
          // provider's tokens do, and the hold falls between the first entry and the next.
          const pieces: StreamPart[] =
            part.type === "text-delta"
              ? part.delta.split(/(?<=,)/).map((delta) => ({ ...part, delta }))
              : [part];
          for (const piece of pieces) {
            if (SORT_ENTRY.test(reply) && slowCheck.holdSort) await held("other");
            controller.enqueue(piece);
            if (piece.type === "text-delta") reply += piece.delta;
          }
        },
      }),
    ),
  };
}

export const createFakeChatModel: ChatModelFactory = (spec) => {
  const sent = () =>
    requestsSent.push({
      service: spec.catalogId ?? spec.kind,
      endpoint: spec.endpoint ?? null,
      apiKey: spec.apiKey,
    });
  const generate = async (
    options: GenerateOptions,
  ): Promise<Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>> => {
    const refused = refusal(spec, options);
    if (refused) throw refused;
    // A model id ending "-claims-not-found" is one its provider doesn't know when it checks or finds claims (#764).
    if (spec.modelId.endsWith("-claims-not-found")) {
      throw new APICallError({
        message: `The model ${spec.modelId} does not exist`,
        url: "https://fake.invalid/chat",
        requestBodyValues: {},
        statusCode: 404,
      });
    }
    // A model id ending "-claims-offline" can't reach its provider the first time it finds claims (#973).
    if (
      spec.modelId.endsWith("-claims-offline") &&
      findsClaims(options) &&
      !offline.has(spec.modelId)
    ) {
      offline.add(spec.modelId);
      throw new APICallError({
        message: "Cannot connect to API: fetch failed",
        url: "https://fake.invalid/chat",
        requestBodyValues: {},
        isRetryable: false,
      });
    }
    if (spec.modelId.endsWith("-claims-undecided") && findsClaims(options)) {
      return {
        content: [{ type: "text", text: fakeClaims(options, { undecidedLast: true }) ?? "" }],
        finishReason: { unified: "stop", raw: undefined },
        usage: USAGE,
        warnings: [],
      };
    }
    if (tagsSlowly(options)) await new Promise((resolve) => setTimeout(resolve, SLOW_TAGGING_MS));
    if (tagsUnreachable(options)) {
      throw new APICallError({
        message: "Cannot connect to API: fetch failed",
        url: "https://fake.invalid/chat",
        requestBodyValues: {},
        isRetryable: false,
      });
    }
    if (tagsRateLimited(options)) {
      throw new APICallError({
        message: "Rate limit reached for requests",
        url: "https://fake.invalid/chat",
        requestBodyValues: {},
        statusCode: 429,
        responseHeaders: { "retry-after": "600" },
        isRetryable: true,
      });
    }
    if (tagsRefused(options)) {
      throw new APICallError({
        message: "Invalid API key.",
        url: "https://fake.invalid/chat",
        requestBodyValues: {},
        statusCode: 401,
        isRetryable: false,
      });
    }
    if (tagsOutOfCredit(options)) {
      throw new APICallError({
        message: "You exceeded your current quota, please check your plan and billing details.",
        url: "https://fake.invalid/chat",
        requestBodyValues: {},
        statusCode: 429,
        responseBody: JSON.stringify({
          error: {
            message: "You exceeded your current quota, please check your plan and billing details.",
            type: "insufficient_quota",
            code: "insufficient_quota",
          },
        }),
        isRetryable: false,
      });
    }
    // A model id ending "-always-thinks" thinks through its whole reply to a plan, as one with no off switch may (#1369).
    if (spec.modelId.endsWith("-always-thinks") && asksForPlan(options)) {
      return {
        content: [{ type: "text", text: "" }],
        finishReason: { unified: "length", raw: undefined },
        usage: USAGE,
        warnings: [],
      };
    }
    if (thinksPastItsRoom(options)) {
      return {
        content: [{ type: "text", text: "" }],
        finishReason: { unified: "length", raw: undefined },
        usage: USAGE,
        warnings: [],
      };
    }
    // A test's hold stops the judgement of a batch of sentences until it releases it, so the test
    // opens a Citation whose card is still Checking (#2375), or sees a run mid-flight.
    if (slowCheck.hold && fakeSentenceBatch(options) !== null) {
      await held("other");
    }
    return {
      content: [
        {
          type: "text",
          text:
            options.responseFormat?.type === "json"
              ? fakeStructuredOutput(options)
              : generatedText(options),
        },
      ],
      finishReason: { unified: "stop", raw: undefined },
      usage: USAGE,
      warnings: [],
    };
  };
  return new MockLanguageModelV4({
    provider: "incarnamind-fake",
    modelId: spec.modelId,
    // Structured output (automatic tagging) gets its Tags as JSON; Edit with AI its new text;
    // anything else (a connection test) gets "OK".
    doGenerate: (options) => {
      sent();
      return generate(options);
    },
    doStream: async (options) => {
      sent();
      const { prompt, tools, abortSignal, responseFormat } = options;
      // A Note's sort streams its reply (#2532): it is answered as when it was generated.
      if (findsClaims(options)) {
        const streamed = streamedText(await generate(options), abortSignal);
        return slowCheck.holdSort ? heldAfterFirstClaim(streamed) : streamed;
      }
      // A test's hold stops a check Run's judgement of a claim until it releases it, so a window
      // test sees the run mid-flight (#2313).
      if (slowCheck.hold && CHECK_RUN.test(systemOf(prompt))) await held("check-run");
      const refused = refusal(spec, {
        ...(tools && { tools }),
        ...(responseFormat && { responseFormat }),
      });
      if (refused) throw refused;
      // A model id ending "-not-found" is one its provider doesn't know, for a test of that Problem.
      if (spec.modelId.endsWith("-not-found")) {
        throw new APICallError({
          message: `The model ${spec.modelId} does not exist`,
          url: "https://fake.invalid/chat",
          requestBodyValues: {},
          statusCode: 404,
        });
      }
      // A busy provider refuses each "busy" cell's first request once, as an HTTP 429.
      const cell =
        isCell(prompt) && /\bbusy\b/i.test(lastQuestion(prompt)) ? lastUserText(prompt) : null;
      if (cell && !refusedOnce.has(cell)) {
        refusedOnce.add(cell);
        throw new APICallError({
          message: "Too Many Requests",
          url: "http://127.0.0.1/v1/chat/completions",
          requestBodyValues: {},
          statusCode: 429,
          isRetryable: false,
        });
      }
      const question = lastQuestion(prompt);
      if (/refused request/i.test(question)) {
        throw new APICallError({
          message: `messages.0.content: "${question}" can't be taken`,
          url: "https://fake.invalid/chat",
          requestBodyValues: {},
          statusCode: 400,
        });
      }
      const scripted = QUESTION_FAILURES.find(({ when }) => when.test(question));
      if (scripted) {
        const { status, message, type } = scripted;
        throw new APICallError({
          message,
          url: "https://fake.invalid/chat",
          requestBodyValues: {},
          ...(status && { statusCode: status }),
          ...(type && { responseBody: JSON.stringify({ error: { message, type, code: type } }) }),
          isRetryable: false,
        });
      }
      // A rate limit that says how long to wait refuses a "slow down" Question once (#2944).
      if (/\bslow down\b/i.test(question) && !slowedDownOnce.has(question)) {
        slowedDownOnce.add(question);
        throw new APICallError({
          message: "Rate limit reached for requests",
          url: "https://fake.invalid/chat",
          requestBodyValues: {},
          statusCode: 429,
          responseHeaders: { "retry-after": String(SLOW_DOWN_SECONDS) },
          isRetryable: false,
        });
      }
      if (/\boverloaded\b/i.test(question) && !overloadedOnce.has(question)) {
        overloadedOnce.add(question);
        const overloaded = new StreamProviderError({
          message: "Overloaded",
          type: "overloaded_error",
          statusCode: 529,
        });
        return {
          stream: new ReadableStream<StreamPart>({
            start(controller) {
              controller.enqueue({ type: "stream-start", warnings: [] });
              controller.enqueue({ type: "error", error: overloaded });
              controller.close();
            },
          }),
        };
      }
      const search = tools?.find((each) => each.type === "provider");
      const edit = search ? null : fakeEdit(prompt);
      const parts = search
        ? searchParts(search.name, lastQuestion(prompt))
        : edit
          ? editParts(edit.text)
          : helpModelParts(spec.modelId, prompt, replyParts(prompt, tools ?? []));
      // A check of a sentence that says "slowly" reports slowly too, as a Question asked slowly
      // does, so a spec can open its card while the check still runs.
      const checked = /<sentence>\n([\s\S]*?)\n<\/sentence>/.exec(lastUserText(prompt))?.[1] ?? "";
      const slow = edit ? edit.slow : !search && SLOWLY.test(`${lastQuestion(prompt)} ${checked}`);
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const holdUntilStopped = () =>
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, HOLD_MS);
          abortSignal?.addEventListener("abort", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      // Its first section whole in the Note, a write asked to pause halfway holds until it is
      // stopped, so a spec stops it there whatever the machine's pace (#2768).
      const halfway = !search && !edit && PAUSE_HALFWAY.test(lastQuestion(prompt));
      const holds = edit?.holds || holdsHelp(spec.modelId, prompt);
      let headings = 0;
      const stream = new ReadableStream<StreamPart>({
        async pull(controller) {
          const part = parts.shift();
          if (!part) {
            controller.close();
            return;
          }
          if (holds && part.type === "stream-start") await holdUntilStopped();
          if (slowCheck.holdCite && part.type === "tool-call" && part.toolName === "cite") {
            await held("other");
          }
          if (slowCheck.holdAsked && part.type === "stream-start" && asksForCitations(prompt)) {
            await held("other");
          }
          if (halfway && part.type === "tool-input-delta") {
            if (headings >= 2) await holdUntilStopped();
            if (part.delta.includes("##")) headings++;
          }
          if (slow && part.type === "stream-start") {
            if (slowCheck.holdCellStart && isCell(prompt)) await held("other");
            else await wait(SLOW_STEP_MS);
          }
          // A slow cell's words stand a moment before its Answer ends, for a test to see them.
          if (
            slow &&
            part.type === "finish" &&
            part.finishReason.unified === "stop" &&
            isCell(prompt)
          ) {
            if (slowCheck.holdCellFinish) await held("other");
            else await wait(SLOW_STEP_MS);
          }
          if (part.type === "text-delta" || part.type === "tool-input-delta") {
            await wait(slow ? SLOW_WORD_MS : edit ? EDIT_WORD_MS : WORD_DELAY_MS);
          }
          if (slow && part.type === "reasoning-delta") await wait(WORD_DELAY_MS);
          if (abortSignal?.aborted) {
            controller.error(new DOMException("The request was aborted.", "AbortError"));
            return;
          }
          controller.enqueue(part);
        },
      });
      return { stream };
    },
  });
};
