import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { AudioSource, CoreBridge, Meeting } from "../../../src/core/api";
import { listedGaps, readVtt } from "../../../src/core/documents/formats/vtt";
import { wavSamples } from "../../../src/core/meetings/fakeCapture";
import { CAPTURE_PARTITION } from "../../../src/shared/capture";
import { random } from "../../../tests/helpers/random";
import {
  createDataFolder,
  launchApp,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  stopMeeting,
  transcriptSaved,
} from "../../app";

/*
 * Calls recorded by the real capture window from made devices (./madeDevices.cjs) while things
 * happen to them (#5203): every half second a device gave is looked for in the audio kept, at its
 * time, and what the app says of each source is compared with what its device did. A seed's calls
 * are the same each time:
 *
 *   gh workflow run stress.yml --ref <branch> -f suite=call-window -f seed=17 -f steps=10
 */

const SEEDS = (process.env.CAPTURE_SEEDS || "1").split(",").map(Number);
const CALLS = Number(process.env.CAPTURE_CALLS || 1);
const REPORT = join(__dirname, "../../../test-results/call-window");
const MADE_DEVICES = join(__dirname, "madeDevices.cjs");

const RATE = 16_000;
const STEP_MS = 500;
const STEPS = 100;
const STEP_HZ = 20;
const LOWEST: Record<AudioSource, number> = { microphone: 300, system: 2600 };
const SOURCES = ["microphone", "system"] as const;

type Span = { from: number; to: number };
type Poll = Span & {
  status: string;
  sources: Meeting["sources"];
  recordedMs: number;
  since: number | null;
  shown: string;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What each device gives, on the computer's clock, as the calls to it and to the app make it. */
function givenBy() {
  const held = { microphone: new Set<string>(), system: new Set<string>() };
  const since: Record<AudioSource, number | null> = { microphone: null, system: null };
  const given: Record<AudioSource, Span[]> = { microphone: [], system: [] };
  const gone: Record<AudioSource, Span[]> = { microphone: [], system: [] };
  const paused: Span[] = [];
  const goneSince: Partial<Record<AudioSource, number>> = {};
  return {
    given,
    gone,
    paused,
    start(source: AudioSource, at: number) {
      since[source] = at;
    },
    /** Nothing is expected of the source from `at`, for this reason. */
    holds(source: AudioSource, why: string, at: number, noDevice = false) {
      const from = since[source];
      if (from !== null && at - 300 > from) given[source].push({ from, to: at - 300 });
      since[source] = null;
      held[source].add(why);
      if (noDevice) goneSince[source] = at;
    },
    /** That reason is over at `at`; the source is expected again after `within` ms. */
    lets(source: AudioSource, why: string, at: number, within: number) {
      held[source].delete(why);
      const from = goneSince[source];
      if (from !== undefined && why === "gone") {
        gone[source].push({ from, to: at });
        delete goneSince[source];
      }
      if (held[source].size === 0) since[source] = at + within;
    },
    end(at: number) {
      for (const source of SOURCES) this.holds(source, "stopped", at);
    },
  };
}

type Given = ReturnType<typeof givenBy>;

interface Call {
  app: ElectronApplication;
  window: Page;
  meetingId: string;
  given: Given;
  random: ReturnType<typeof random>;
}

const madeDevice = (app: ElectronApplication, call: string) =>
  app.evaluate(({ webContents }, code) => {
    const page = webContents.getAllWebContents().find((each) => each.getURL().includes("capture"));
    if (!page) throw new Error("The capture window isn't open.");
    return page.executeJavaScript(`madeDevices.${code}`) as Promise<number>;
  }, call);

const inApp = (call: Call, name: "pauseMeeting" | "resumeMeeting") =>
  call.window.evaluate(
    async ([id, asked]) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core[asked](id);
      return Date.now();
    },
    [call.meetingId, name] as const,
  );

const setMicrophone = (call: Call, paused: boolean) =>
  call.window.evaluate(
    async ([meetingId, off]) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const at = Date.now();
      await core.setMeetingMicrophone({ meetingId, paused: off });
      return { asked: at, done: Date.now() };
    },
    [call.meetingId, paused] as const,
  );

const power = (call: Call, event: "suspend" | "resume") =>
  call.app.evaluate(({ powerMonitor }, name) => {
    powerMonitor.emit(name);
    return Date.now();
  }, event);

const between = (call: Call, from: number, to: number) =>
  Math.round(from + call.random.next() * (to - from));

/** A device that comes back is tried at once where the system tells of it, within five seconds where it doesn't. */
const BACK_WITHIN_MS = 3000;
const BACK_UNTOLD_WITHIN_MS = 8000;

const HAPPENINGS = {
  async unplugged(call) {
    call.given.holds("microphone", "gone", await madeDevice(call.app, "unplugMicrophone()"), true);
    await wait(between(call, 5000, 15_000));
    const at = await madeDevice(call.app, "plugMicrophone()");
    call.given.lets("microphone", "gone", at, BACK_WITHIN_MS);
  },
  async headphones(call) {
    const came = await madeDevice(call.app, "plugHeadphones()");
    call.given.holds("microphone", "changing", came);
    call.given.lets("microphone", "changing", came, BACK_WITHIN_MS);
    await wait(between(call, 6000, 12_000));
    const went = await madeDevice(call.app, "unplugHeadphones()");
    call.given.holds("microphone", "changing", went);
    call.given.lets("microphone", "changing", went, BACK_WITHIN_MS);
  },
  async soundEnds(call) {
    call.given.holds("system", "gone", await madeDevice(call.app, "endComputerSound()"), true);
    await wait(between(call, 5000, 15_000));
    const at = await madeDevice(call.app, "returnComputerSound()");
    call.given.lets("system", "gone", at, BACK_UNTOLD_WITHIN_MS);
  },
  async microphonePaused(call) {
    const off = await setMicrophone(call, true);
    call.given.holds("microphone", "paused", off.asked);
    await wait(between(call, 3000, 12_000));
    const on = await setMicrophone(call, false);
    call.given.paused.push({ from: off.done, to: on.asked });
    call.given.lets("microphone", "paused", on.done, BACK_WITHIN_MS);
  },
  async recordingPaused(call) {
    const asked = Date.now();
    for (const source of SOURCES) call.given.holds(source, "not recording", asked);
    await inApp(call, "pauseMeeting");
    await wait(between(call, 3000, 10_000));
    const at = await inApp(call, "resumeMeeting");
    for (const source of SOURCES) call.given.lets(source, "not recording", at, BACK_WITHIN_MS);
  },
  async asleep(call) {
    const asked = Date.now();
    for (const source of SOURCES) call.given.holds(source, "asleep", asked);
    await power(call, "suspend");
    await wait(between(call, 4000, 12_000));
    const at = await power(call, "resume");
    for (const source of SOURCES) call.given.lets(source, "asleep", at, BACK_WITHIN_MS);
  },
  async crashed(call) {
    const asked = Date.now();
    for (const source of SOURCES) call.given.holds(source, "crashed", asked);
    await call.app.evaluate(({ webContents }) => {
      const page = webContents
        .getAllWebContents()
        .find((each) => each.getURL().includes("capture"));
      page?.forcefullyCrashRenderer();
    });
    for (const source of SOURCES) {
      call.given.lets(source, "crashed", Date.now(), BACK_UNTOLD_WITHIN_MS);
    }
  },
  async pageBusy(call) {
    await madeDevice(call.app, `hold(${between(call, 500, 4000)})`);
  },
  async appBusy(call) {
    await call.app.evaluate(
      (_electron, ms) => {
        const until = performance.now() + ms;
        while (performance.now() < until);
      },
      between(call, 500, 4000),
    );
  },
} satisfies Record<string, (call: Call) => Promise<void>>;

type Happening = keyof typeof HAPPENINGS;

/** Pairs that can happen at once: each to what the other leaves alone. */
const TOGETHER: readonly (readonly [Happening, Happening])[] = [
  ["unplugged", "soundEnds"],
  ["microphonePaused", "soundEnds"],
  ["headphones", "soundEnds"],
  ["unplugged", "microphonePaused"],
  ["headphones", "microphonePaused"],
  ["unplugged", "appBusy"],
  ["soundEnds", "appBusy"],
  ["microphonePaused", "pageBusy"],
  ["recordingPaused", "appBusy"],
];

/** The step a source's tone was at in these samples, or null when they are silent. */
function stepOf(samples: Int16Array, source: AudioSource): number | null {
  let best = -1;
  let most = 0;
  let all = 0;
  for (const sample of samples) all += sample * sample;
  if (Math.sqrt(all / samples.length) < 300) return null;
  for (let step = 0; step < STEPS; step++) {
    const turn = 2 * Math.cos((2 * Math.PI * (LOWEST[source] + step * STEP_HZ)) / RATE);
    let a = 0;
    let b = 0;
    for (const sample of samples) [a, b] = [sample + turn * a - b, a];
    const power = a * a + b * b - turn * a * b;
    if (power > most) [best, most] = [step, power];
  }
  return best;
}

interface Part {
  fromMs: number;
  samples: Int16Array;
}

function partsOf(folder: string, source: AudioSource): Part[] {
  return readdirSync(folder)
    .filter((name) => name.startsWith(`${source}-`) && name.endsWith(".wav"))
    .sort()
    .map((name) => ({
      fromMs: Number(name.slice(source.length + 1, -".wav".length)),
      samples: wavSamples(readFileSync(join(folder, name))),
    }));
}

/** What was kept from `fromMs` for `ms`, in the Meeting's time; null where a part of it wasn't. */
function keptAt(parts: readonly Part[], fromMs: number, ms: number): Int16Array | null {
  const kept = new Int16Array((ms * RATE) / 1000);
  let filled = 0;
  for (const part of parts) {
    const at = Math.round(((fromMs - part.fromMs) * RATE) / 1000);
    const from = Math.max(0, at);
    const to = Math.min(part.samples.length, at + kept.length);
    if (to <= from) continue;
    kept.set(part.samples.subarray(from, to), from - at);
    filled += to - from;
  }
  return filled >= kept.length * 0.95 ? kept : null;
}

/** The stretches it recorded: when each began and ended, and what the Meeting's time was then. */
function stretchesOf(polls: readonly Poll[], stoppedAt: number, recordedMs: number) {
  const seen: { since: number; recordedMs: number }[] = [];
  for (const { since, recordedMs } of polls) {
    if (since !== null && seen.at(-1)?.since !== since) seen.push({ since, recordedMs });
  }
  return seen.map((each, i) => {
    const length = (seen[i + 1]?.recordedMs ?? recordedMs) - each.recordedMs;
    return { ...each, until: Math.min(each.since + length, stoppedAt) };
  });
}

/** Looks at what is on the screen and what the app says of its sources, four times a second. */
const watch = (window: Page, meetingId: string) =>
  window.evaluate((id) => {
    const kept = globalThis as unknown as { incarnamind: CoreBridge; polls: unknown[] };
    kept.polls = [];
    setInterval(async () => {
      const from = Date.now();
      const meeting = (await kept.incarnamind.listMeetings()).find((each) => each.id === id);
      if (!meeting) return;
      const text = (name: string) =>
        document.querySelector<HTMLElement>(`[data-testid="${name}"]`)?.innerText ?? "";
      kept.polls.push({
        from,
        to: Date.now(),
        status: meeting.status,
        sources: meeting.sources,
        recordedMs: meeting.recordedMs,
        since: meeting.recordingSince && Date.parse(meeting.recordingSince),
        shown: `${text("meeting-foot")} ${text("meeting-foot-problem")}`.replace(/\s+/g, " "),
      });
    }, 250);
  }, meetingId);

const inside = (at: number, spans: readonly Span[]) =>
  spans.some((span) => at >= span.from && at < span.to);

function faultsOf(call: Call, polls: readonly Poll[], meeting: Meeting, folder: string) {
  const { given } = call;
  const faults = new Map<string, number[]>();
  const tell = (what: string, at: number) => faults.set(what, [...(faults.get(what) ?? []), at]);
  const stretches = stretchesOf(polls, Date.parse(meeting.stoppedAt ?? ""), meeting.recordedMs);
  const start = stretches[0]?.since ?? 0;
  const timeOf = (at: number) => {
    const stretch = stretches.find((each) => at >= each.since && at < each.until);
    return stretch ? stretch.recordedMs + at - stretch.since : null;
  };
  let looked = 0;
  let missing = 0;
  let away = 0;
  const { gaps } = readVtt(readFileSync(meeting.transcript?.savedPath as string, "utf8"));
  const listed = listedGaps(gaps);
  const keptSteps: Record<AudioSource, number[]> = { microphone: [], system: [] };
  for (const source of SOURCES) {
    const parts = partsOf(folder, source);
    const missed: number[] = [];
    for (const { from, to } of given.given[source]) {
      for (let step = Math.ceil(from / STEP_MS); (step + 1) * STEP_MS <= to; step++) {
        const at = timeOf(step * STEP_MS + 100);
        if (at === null || timeOf(step * STEP_MS + 400) === null) continue;
        looked++;
        const kept = keptAt(parts, at, 300);
        const heard = kept && stepOf(kept, source);
        if (heard === null) {
          // One alone can be a block the machine's made device gave late.
          if (missed.at(-1) === step - 1) tell(`${source}: not kept`, step * STEP_MS - start);
          missed.push(step);
          missing++;
          continue;
        }
        keptSteps[source].push(at);
        const off = ((heard - (step % STEPS) + STEPS + STEPS / 2) % STEPS) - STEPS / 2;
        away = Math.max(away, Math.abs(off));
        if (Math.abs(off) > 1) tell(`${source}: kept at another time`, step * STEP_MS - start);
      }
    }
    const last = meeting.recordedMs;
    let covered = 0;
    for (const part of [...parts, { fromMs: last, samples: new Int16Array(0) }]) {
      const hole = { from: covered, to: part.fromMs };
      covered = Math.max(covered, part.fromMs + (part.samples.length * 1000) / RATE);
      if (hole.to - hole.from < 2500) continue;
      const pausedFor = given.paused.reduce((sum, span) => {
        const [from, to] = [timeOf(span.from), timeOf(span.to)];
        if (from === null || to === null || source === "system") return sum;
        return sum + Math.max(0, Math.min(to, hole.to) - Math.max(from, hole.from));
      }, 0);
      const said = listed.reduce(
        (sum, gap) =>
          sum + Math.max(0, Math.min(gap.toMs, hole.to) - Math.max(gap.fromMs, hole.from)),
        0,
      );
      if (hole.to - hole.from - pausedFor > 2500 && said < (hole.to - hole.from) * 0.6) {
        tell(`${source}: missing and the Transcript doesn't say so`, hole.from);
      }
    }
  }
  for (const gap of listed) {
    const both = keptSteps.microphone.filter(
      (at) => at >= gap.fromMs && at + 300 <= gap.toMs && keptSteps.system.includes(at),
    );
    if (both.length * STEP_MS > 1500)
      tell(`a gap (${gap.reason}) where nothing is missing`, gap.fromMs);
  }
  const microphone = partsOf(folder, "microphone");
  for (const { from, to } of given.paused) {
    for (let at = from + 700; at + 300 < to; at += STEP_MS) {
      const time = timeOf(at);
      if (time !== null && keptAt(microphone, time, 200)) {
        tell("microphone: kept while paused", at - start);
      }
    }
  }
  for (const poll of polls) {
    for (const source of SOURCES) {
      const state = poll.sources[source];
      const gone = given.gone[source].some(
        (span) => poll.from > span.from + 4000 && poll.to < span.to,
      );
      if (gone && state === "recording")
        tell(`${source}: said to record while gone`, poll.from - start);
      // It says so once the first sound is in: a busy machine takes a moment.
      if (inside(poll.from - 1000, given.given[source]) && inside(poll.to, given.given[source])) {
        if (state !== "recording")
          tell(`${source}: said ${state} while recording`, poll.from - start);
      }
    }
  }
  return { faults: Object.fromEntries(faults), looked, missing, away, gaps: listed, stretches };
}

for (const seed of SEEDS) {
  test(`the calls of seed ${seed}`, async () => {
    test.setTimeout(CALLS * 5 * 60_000);
    mkdirSync(REPORT, { recursive: true });
    const wrong: string[] = [];
    for (let number = 1; number <= CALLS; number++) {
      const callSeed = seed * 1000 + number;
      const dice = random(callSeed);
      const dataDir = await createDataFolder();
      const { app, window } = await launchApp(dataDir, {
        extraEnv: { INCARNAMIND_TEST_AUDIO: "window" },
      });
      try {
        await app.evaluate(
          ({ session, systemPreferences }, [partition, filePath]) => {
            session
              .fromPartition(partition, { cache: false })
              .registerPreloadScript({ type: "frame", filePath });
            if (process.platform === "darwin") {
              systemPreferences.getMediaAccessStatus = () => "granted";
            }
          },
          [CAPTURE_PARTITION, MADE_DEVICES] as const,
        );
        if (callSeed % 4 >= 2) await setLanguage(window, "zh-CN");
        await recordMeeting(window);
        const meetings = () =>
          window.evaluate(() =>
            (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMeetings(),
          );
        await expect
          .poll(async () => (await meetings())[0]?.sources)
          .toEqual({ microphone: "recording", system: "recording" });
        const meetingId = (await meetings())[0]?.id as string;
        await watch(window, meetingId);
        const given = givenBy();
        const call: Call = { app, window, meetingId, given, random: dice };
        for (const source of SOURCES) given.start(source, Date.now() + 500);
        const happened: string[] = [];
        for (let i = 0; i < 5; i++) {
          await wait(between(call, 5000, 12_000));
          const names: readonly Happening[] =
            dice.next() < 0.35
              ? dice.pick(TOGETHER)
              : [dice.pick(Object.keys(HAPPENINGS) as Happening[])];
          happened.push(names.join(" + "));
          await Promise.all(
            names.map(async (name, order) => {
              await wait(order * between(call, 200, 4000));
              await HAPPENINGS[name](call);
            }),
          );
          if (number === 1) await window.screenshot({ path: join(REPORT, `${callSeed}-${i}.png`) });
        }
        await wait(between(call, 4000, 11_000));
        given.end(Date.now());
        await stopMeeting(window);
        await transcriptSaved(window, 60_000);
        const meeting = (await meetings()).find((each) => each.id === meetingId) as Meeting;
        const polls = (await window.evaluate(
          () => (globalThis as unknown as { polls: unknown[] }).polls,
        )) as Poll[];
        const found = faultsOf(call, polls, meeting, join(dataDir, "meetings", meetingId));
        const shown = polls
          .map(
            ({ status, sources, shown }) =>
              `${status} ${sources.microphone}/${sources.system}: ${shown}`,
          )
          .filter((line, i, all) => line.replace(/\d/g, "") !== all[i - 1]?.replace(/\d/g, ""));
        const told = {
          seed: callSeed,
          happened,
          recordedMs: meeting.recordedMs,
          ...found,
          shown,
          given,
        };
        writeFileSync(join(REPORT, `${callSeed}.json`), JSON.stringify(told, null, 1));
        const faults = Object.entries(found.faults).map(([what, at]) => `${what} × ${at.length}`);
        console.log(`${callSeed} (${happened.join(", ")}): ${faults.join("; ") || "all kept"}`);
        if (faults.length > 0) wrong.push(`${callSeed}: ${faults.join("; ")}`);
      } finally {
        await app.close();
        await removeDataFolder(dataDir);
      }
    }
    expect(wrong).toEqual([]);
  });
}
