/**
 * The assistant writing cited sentences into a Note, or the User checking a Note of their own,
 * each sentence checked by a scripted model on a scripted key, for the key cells (#2532, #2944):
 * when each check request was sent, which the key refused, and the marks that landed, on a clock
 * the test moves.
 */
import { vi } from "vitest";
import type { Core, Logger } from "../../src/core";
import { CLAIM_TIME_LIMIT_MS } from "../../src/core/answers/checks/runCheck";
import type { PaceTimers } from "../../src/core/sources/pace";
import { claimSpans } from "../../src/renderer/src/editor/claimChecks";
import { checkReply, type Plan, sentenceOf } from "./checks";
import { createTempDataFolder, startCore } from "./core";
import { addAndProcess, writeSourceFile } from "./documents";
import { connectToMind, type MindClient } from "./mindClient";
import { readMind, writeMind } from "./minds";
import {
  judgesNothing,
  type ModelCall,
  type ScriptedReply,
  scriptedModel,
  scriptedModels,
} from "./models";
import { type KeyShape, scriptedKey } from "./scriptedKeys";

/** The words of the write's sentence `n`, from 1, which the tide table's line `n` states. */
const words = (n: number) => `Spring tide ${n} comes at new and full moon`;

/** The tide table: a line for each sentence a write can hold. */
const LINES = Array.from({ length: 30 }, (_, index) => `${words(index + 1)}.`);

/** Sentence `n` as its check reads it: its Citation left out before the full stop. */
const asChecked = (n: number) => `${words(n)} .`;

const PLANS: Record<string, Plan> = Object.fromEntries(
  LINES.flatMap((line, index) => {
    const plan: Plan = { verdict: "supported", quote: line, says: line };
    // A written sentence, and the same sentence in a Note the User checks.
    return [
      [asChecked(index + 1), plan],
      [line, plan],
    ];
  }),
);

/** Which of the write's sentences a check request is for, from 1. */
const numberOf = (call: ModelCall) => Number(/Spring tide (\d+) /.exec(sentenceOf(call))?.[1]);

/** A session on Claude Haiku 5.5 with the tide table in a Folder, every model request `model`'s. */
async function coast(model: ReturnType<typeof scriptedModel>, timers: PaceTimers, log?: Logger) {
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
    paceTimers: timers,
    ...(log && { log }),
  });
  core.on("consent.requested", (asked) => void core.respondToConsent(asked.requestId, true));
  await core.updateSettings({ user: { checkAssistantWrites: true } });
  const saved = await core.saveChatProvider({
    kind: "anthropic",
    apiKey: "sk-ant-test",
    modelId: "claude-haiku-5-5",
  });
  for (const flow of ["chat", "checks"] as const) {
    if (saved.service) await core.allowDataFlow(flow, saved.service.id);
  }
  const sources = await createTempDataFolder();
  const documents = await addAndProcess(core, [
    await writeSourceFile(sources, "Tides.md", `# Tides\n\n${LINES.join("\n\n")}\n`),
  ]);
  const folder = await core.createLibraryGroup({ name: "Coast", description: "" });
  await core.moveToFolder({ documentIds: documents.map((each) => each.id), folderId: folder.id });
  return { core, folder };
}

interface WorkTracker {
  /** True while work that needs no clock advance (a model reply or sort stream) is in flight. */
  busy(): boolean;
  /** Bumps whenever non-clock work makes progress, so `virtualClock` waits for it to settle. */
  activity(): number;
}

function trackModel(
  model: ReturnType<typeof scriptedModel>,
  onActivity: () => void,
): { busy(): boolean } {
  let inFlight = 0;
  const origGenerate = model.doGenerate.bind(model);
  model.doGenerate = async (options) => {
    inFlight++;
    onActivity();
    try {
      return await origGenerate(options);
    } finally {
      inFlight--;
      onActivity();
    }
  };
  const origStream = model.doStream.bind(model);
  model.doStream = async (options) => {
    inFlight++;
    onActivity();
    let heldStream = false;
    try {
      const result = await origStream(options);
      // Unclocked streams (such as find-claims) finish without waiting on the virtual clock.
      if (!options.tools?.length) {
        heldStream = true;
        const release = () => {
          if (!heldStream) return;
          heldStream = false;
          inFlight--;
          onActivity();
        };
        options.abortSignal?.addEventListener("abort", release, { once: true });
        const reader = result.stream.getReader();
        const stream = new ReadableStream({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) {
                release();
                controller.close();
              } else {
                onActivity();
                controller.enqueue(value);
              }
            } catch (error) {
              release();
              controller.error(error);
            }
          },
          cancel(reason) {
            release();
            return reader.cancel(reason);
          },
        });
        return { ...result, stream };
      }
      return result;
    } finally {
      if (!heldStream) {
        inFlight--;
        onActivity();
      }
    }
  };
  return { busy: () => inFlight > 0 };
}

/**
 * The User checks a Note of `count` sentences, each its own paragraph, a new Note each time
 * `check` is called, in one session; each check replies as `PLANS` says, unless `hold` holds or
 * replaces its reply.
 */
async function noteChecked(
  count: number,
  hold: (call: ModelCall, reply: ScriptedReply) => ScriptedReply,
  timers: PaceTimers,
  onActivity?: () => void,
) {
  const model = scriptedModel(
    (call) => {
      onActivity?.();
      return hold(call, checkReply(call, PLANS));
    },
    { generate: judgesNothing },
  );
  const tracker = onActivity ? trackModel(model, onActivity) : null;
  const log: Logger | undefined = onActivity
    ? { info: () => onActivity(), warn: () => onActivity(), error: () => onActivity() }
    : undefined;
  const { core, folder } = await coast(model, timers, log);
  let notes = 0;
  return {
    core,
    busy: () => tracker?.busy() ?? false,
    /** Check this Note on a new Note of the session, which it gives once checked. */
    async check(): Promise<MindClient> {
      notes++;
      const into = await core.createMind({ title: `Tide notes ${notes}`, folderId: folder.id });
      const note = await connectToMind(core, into.id);
      writeMind(
        note,
        LINES.slice(0, count).map((line, index) => ({
          type: "paragraph",
          attrs: { id: `line-${index + 1}` },
          content: [{ type: "text", text: line }],
        })),
      );
      await note.settled();
      await core.checkMind({ requestId: `check-${notes}`, mindId: into.id, mode: "all" });
      return note;
    },
  };
}

/** Each written sentence's mark on the page, by its number: its state, or Not checked's reason. */
function marksOf(client: MindClient): Map<number, string> {
  return new Map(
    claimSpans(readMind(client), null).flatMap((span) => {
      const n = Number(/Spring tide (\d+) /.exec(span.sentence.text)?.[1]);
      if (Number.isNaN(n)) return [];
      const { state, reason } = span.check;
      return [[n, state === "not-checked" ? `not-checked: ${reason ?? ""}` : state] as const];
    }),
  );
}

/** The longest timer `virtualClock` leaves to the computer's own clock: the test's own waits. */
const OWN_TIMER_MS = 50;

/** Where the AI SDK waits before it sends a refused request again. */
const SDK_WAIT = "@ai-sdk/provider-utils";

/**
 * A clock the test moves on by hand: a scripted reply that takes `ms` waits for it, and so do the
 * run's pauses and the AI SDK's own waits before it sends a refused request again; a check's time
 * limit never comes. Time moves only once all the work that can go on without it has, so the
 * times a run gets don't depend on this computer.
 */
export function virtualClock(work?: WorkTracker) {
  let now = 0;
  let clockActivity = 0;
  const due: { at: number; fire(): void }[] = [];
  const pushDue = (entry: { at: number; fire(): void }) => {
    clockActivity++;
    due.push(entry);
  };
  const removeDue = (entry: { at: number; fire(): void }) => {
    const at = due.indexOf(entry);
    if (at >= 0) {
      clockActivity++;
      due.splice(at, 1);
    }
  };
  const after = (ms: number) =>
    new Promise<void>((resolve) => {
      pushDue({ at: now + ms, fire: resolve });
    });
  const timers: PaceTimers = {
    now: () => now,
    sleep: (ms, signal) =>
      new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason);
        const entry = { at: now + Math.max(0, ms), fire: () => resolve() };
        if (ms < CLAIM_TIME_LIMIT_MS) pushDue(entry);
        signal.addEventListener(
          "abort",
          () => {
            removeDue(entry);
            reject(signal.reason);
          },
          { once: true },
        );
      }),
  };
  /** The AI SDK waits on `setTimeout` before it sends a refused request again: on this clock too. */
  const ownTimers = () => {
    const realSet = globalThis.setTimeout;
    const realClear = globalThis.clearTimeout;
    const virtual = new Set<{ at: number; fire(): void }>();
    const set = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      run: () => void,
      ms?: number,
      ...args: unknown[]
    ) => {
      if ((ms ?? 0) <= OWN_TIMER_MS || !new Error().stack?.includes(SDK_WAIT)) {
        return realSet(run, ms, ...args);
      }
      const entry = {
        at: now + (ms ?? 0),
        fire: () => {
          virtual.delete(entry);
          run();
        },
        unref: () => entry,
        ref: () => entry,
        hasRef: () => false,
      };
      virtual.add(entry);
      pushDue(entry);
      return entry;
    }) as unknown as typeof setTimeout);
    const clear = vi.spyOn(globalThis, "clearTimeout").mockImplementation(((
      timer: Parameters<typeof clearTimeout>[0],
    ) => {
      const entry = [...virtual].find((each) => each === (timer as unknown));
      if (!entry) return realClear(timer);
      virtual.delete(entry);
      removeDue(entry);
    }) as typeof clearTimeout);
    return () => {
      set.mockRestore();
      clear.mockRestore();
    };
  };
  return {
    timers,
    after,
    now: () => now,
    /** Runs `work` to its end, moving the clock to the next thing due whenever nothing else can go on. */
    async until<T>(run: () => Promise<T>): Promise<T> {
      const restore = ownTimers();
      try {
        let done = false;
        const result = run();
        result.then(
          () => {
            done = true;
          },
          () => {
            done = true;
          },
        );
        while (!done) {
          let quiet = 0;
          while (!done && quiet < 5) {
            const before = clockActivity + (work?.activity() ?? 0);
            await new Promise((resolve) => setTimeout(resolve, 0));
            if (work?.busy() || clockActivity + (work?.activity() ?? 0) !== before) quiet = 0;
            else quiet++;
          }
          if (done || due.length === 0) continue;
          now = Math.min(...due.map((each) => each.at));
          for (const each of due.filter((entry) => entry.at <= now)) {
            removeDue(each);
            each.fire();
          }
        }
        return await result;
      } finally {
        restore();
      }
    },
  };
}

/** One write on a scripted key: when it ended, what was refused, and what each mark came to. */
export interface KeyWrite {
  end: number;
  refused: number;
  sent: number;
  marks: Record<string, number>;
  /** Its check requests, refused ones too, in the order sent: each sentence's number and turn. */
  order: string[];
  /** The same, each with when it was sent from the write's start, in ms, and "refused" for one refused. */
  timeline: string[];
  /** What its check said of its wait on a rate limit, in order: when it resumes from the write's start in ms, or null once it didn't wait. */
  waits: (number | null)[];
}

/**
 * `checks` Notes of `count` sentences checked with Check this Note, one after another in one
 * session, on a key shaped as `key`. With `states`, each reply says
 * what is left of the key's minute, in Anthropic's headers. A scripted reply's headers come as
 * its request is sent; a service's come with the reply's first byte.
 */
export const keyNotes = (
  count: number,
  replyMs: number,
  key: KeyShape,
  states: boolean,
  checks = 2,
): Promise<KeyWrite[]> =>
  onKey(replyMs, key, states, checks, async (hold, timers, onActivity) => {
    const { core, check, busy } = await noteChecked(count, hold, timers, onActivity);
    return { core, run: check, busy };
  });

/** `runs` runs of what `start` gives, one after another in one session, on a key shaped as `key`. */
async function onKey(
  replyMs: number,
  key: KeyShape,
  states: boolean,
  runs: number,
  start: (
    hold: (call: ModelCall, reply: ScriptedReply) => ScriptedReply,
    timers: PaceTimers,
    onActivity: () => void,
  ) => Promise<{ core: Core; run(): Promise<MindClient>; busy(): boolean }>,
): Promise<KeyWrite[]> {
  let workActivity = 0;
  let isBusy = () => false;
  const clock = virtualClock({
    busy: () => isBusy(),
    activity: () => workActivity,
  });
  const scripted = scriptedKey(key, replyMs);
  let refused = 0;
  let sent = 0;
  let started = 0;
  const order: string[] = [];
  const timeline: string[] = [];
  const { core, run, busy } = await start(
    (call, planned) => {
      const answer = scripted.send(clock.now(), call.results.length);
      const request = `${numberOf(call)}:${call.step}`;
      order.push(request);
      timeline.push(`${clock.now() - started} ${request}${answer.fits ? "" : " refused"}`);
      if (!answer.fits) {
        refused++;
        return {
          error: {
            status: 429,
            message: "Rate limit reached.",
            retryable: true,
            ...(answer.retryAfter !== null && { retryAfter: String(answer.retryAfter) }),
          },
        };
      }
      sent++;
      const given = clock.after(replyMs).then(() => scripted.replied());
      const stated = states ? scripted.stated(clock.now()) : null;
      return {
        ...planned,
        pause: { after: 0, until: given },
        ...(stated && {
          headers: {
            "anthropic-ratelimit-requests-remaining": String(stated.requests),
            "anthropic-ratelimit-input-tokens-remaining": String(stated.inputTokens),
          },
        }),
      };
    },
    clock.timers,
    () => {
      workActivity++;
    },
  );
  isBusy = busy;
  const waits: (number | null)[] = [];
  core.on("rateLimit.waiting", ({ resumesAt }) =>
    waits.push(resumesAt === null ? null : Date.parse(resumesAt) - started),
  );
  const results: KeyWrite[] = [];
  for (let each = 0; each < runs; each++) {
    const before = {
      refused,
      sent,
      order: order.length,
      timeline: timeline.length,
      waits: waits.length,
    };
    scripted.newWrite();
    started = clock.now();
    const note = await clock.until(run);
    const marks: Record<string, number> = {};
    for (const mark of marksOf(note).values()) marks[mark] = (marks[mark] ?? 0) + 1;
    results.push({
      end: clock.now() - started,
      refused: refused - before.refused,
      sent: sent - before.sent,
      marks,
      order: order.slice(before.order),
      timeline: timeline.slice(before.timeline),
      waits: waits.slice(before.waits),
    });
  }
  return results;
}
