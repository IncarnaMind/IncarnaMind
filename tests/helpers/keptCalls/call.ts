/**
 * One made call (#5203), from Start to its saved Transcript, on a clock of its own: hours of it
 * run as fast as the computer can hear them. Things happen to it as its plan says, and it returns
 * what the core kept beside what was said.
 */
import { chmod, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { vi } from "vitest";
import type { Core } from "../../../src/core";
import { MEETING_SAMPLE_RATE } from "../../../src/core/adapters";
import type {
  AudioSource,
  CheckMindResult,
  CitationToRecheck,
  Meeting,
} from "../../../src/core/api";
import type { Cue, TranscriptGap } from "../../../src/core/documents/formats/vtt";
import { readVtt } from "../../../src/core/documents/formats/vtt";
import { NotFoundError } from "../../../src/core/errors";
import { meetingFolder } from "../../../src/core/meetings/audioFiles";
import { SPEAKER_THEM } from "../../../src/shared/speakers";
import { checkingModel } from "../checks";
import { createTempDataFolder, nextTurn } from "../core";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "../documents";
import { connectToMind } from "../mindClient";
import { editMind, note, readMind } from "../minds";
import { transcribingCore } from "../transcription";
import { FRAME_MS, type Heard, type MadeCapture, madeCapture } from "./capture";
import { type Hearing, hearingEngine, type Reading } from "./engine";
import type { Plan } from "./plan";
import { hearingService, type Service } from "./service";
import { script, type Word, wordsIn } from "./speech";

/** A stretch in which the Meeting's time went on, in the call's samples. */
export interface Recorded {
  from: number;
  to: number;
}

/** Where the call's sample is in the Meeting's time, or null outside what was recorded. */
export function meetingMs(recorded: readonly Recorded[], sample: number): number | null {
  let before = 0;
  for (const { from, to } of recorded) {
    if (sample < from) return null;
    if (sample <= to) return ((before + sample - from) * 1000) / MEETING_SAMPLE_RATE;
    before += to - from;
  }
  return null;
}

/** What the screen said while it wasn't so. */
export interface Untrue {
  atMs: number;
  said: string;
}

export interface Kept {
  plan: Plan;
  words: readonly Word[];
  heard: readonly Heard[];
  recorded: readonly Recorded[];
  /** Stretches the User had the microphone paused in, in the call's samples. */
  muted: readonly Recorded[];
  readings: readonly Reading[];
  unread: readonly Word[];
  cues: readonly Cue[];
  gaps: readonly TranscriptGap[];
  meeting: Meeting;
  /** The calls recorded right after this one stopped, each held to the same. */
  others: readonly Pick<Kept, "recorded" | "cues" | "gaps" | "meeting">[];
  untrue: readonly Untrue[];
  /** Stretches no audio could be saved in, in the call's samples. */
  unsaved: readonly Recorded[];
  /** Every word the recording holds where each line is, by the line's place. */
  played: readonly (readonly number[] | null)[];
  /** The User's words the recording holds from while their microphone was paused. */
  keptWhilePaused: readonly number[];
  log: readonly string[];
}

/** Everything the core can do without time passing: messages, promises and files being read. */
async function settled(): Promise<void> {
  for (let quiet = 0; quiet < 4; ) {
    await nextTurn();
    quiet = process.getActiveResourcesInfo().some((each) => each.startsWith("FSReq"))
      ? 0
      : quiet + 1;
  }
}

const samplesIn = (ms: number) => (ms * MEETING_SAMPLE_RATE) / 1000;

export const sourceOf = (cue: Pick<Cue, "speaker">): AudioSource =>
  cue.speaker === SPEAKER_THEM ? "system" : "microphone";

/** The most lines of a call played again. */
const PLAYED = 40;

/** Plays lines of the call, spread over it, and says which words each plays. */
async function playedOf(
  core: Core,
  meetingId: string,
  cues: readonly Cue[],
): Promise<(readonly number[] | null)[]> {
  const every = Math.max(1, Math.ceil(cues.length / PLAYED));
  const played: (readonly number[] | null)[] = [];
  for (const [index, cue] of cues.entries()) {
    if (index % every !== 0) {
      played.push(null);
      continue;
    }
    const { samples } = await core.readMeetingAudio({
      meetingId,
      source: sourceOf(cue),
      fromMs: cue.startMs,
      toMs: cue.endMs + 100,
    });
    played.push(wordsIn(samples).map(({ id }) => id));
  }
  return played;
}

/** Reads the User's track again where their microphone was paused. */
async function keptWhilePaused(
  core: Core,
  meetingId: string,
  recorded: readonly Recorded[],
  muted: readonly Recorded[],
): Promise<number[]> {
  const ids: number[] = [];
  for (const { from, to } of muted) {
    const fromMs = meetingMs(recorded, from);
    const toMs = meetingMs(recorded, to);
    if (fromMs === null || toMs === null) continue;
    for (let at = fromMs; at < toMs; at += 25_000) {
      const { samples } = await core.readMeetingAudio({
        meetingId,
        source: "microphone",
        fromMs: at,
        toMs: Math.min(toMs, at + 25_500),
      });
      ids.push(...wordsIn(samples).map(({ id }) => id));
    }
  }
  return ids;
}

type Status = "recording" | "paused" | "stopped";

export interface World {
  capture: MadeCapture;
  hearing: Hearing;
  service: Service;
  core: Awaited<ReturnType<typeof transcribingCore>>["core"];
  crash(): void;
  meetingId: string;
  mindId: string;
  language: Plan["language"];
  /** The call goes on for so long. */
  goOn(ms: number): Promise<void>;
  sleep(ms: number): Promise<void>;
  pauseMicrophone(paused: boolean): Promise<void>;
  record(on: "pause" | "stop" | "resume"): Promise<void>;
  /** Whether the call records now, is paused or is over. */
  status(): Status;
  /** The call's Note isn't deleted. */
  noteOpen(): boolean;
  /** Another call starts right after this one, lasts so long, and stops. */
  otherCall(ms: number): Promise<void>;
  /** The call's Note is deleted, and restored so much later. */
  deleteNote(ms: number): Promise<void>;
  /** The computer's clock is set so much later, or earlier. */
  setClock(byMs: number): void;
  /** The User types a line of their own in the call's Note, in one keystroke at a time. */
  type(line: string): Promise<void>;
  /** The User adds a quick note from the call's panel. */
  quickNote(line: string): Promise<void>;
  /** A line of the call's Transcript, as it is by now, is cited. */
  cite(among: number): Promise<void>;
  /** No audio can be saved for so long, as with a full disk. */
  diskFull(ms: number): Promise<void>;
  /** The User adds some Documents, which are read. */
  addDocuments(): Promise<void>;
  /** The User adds a line of those Documents to the Note, and has the Note checked. */
  checkNote(): Promise<void>;
  /** Something that isn't so, seen by what happens. */
  wrong(says: string): void;
}

const RENT = "The rent is 700.";

export async function keptCall(plan: Plan): Promise<Kept> {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    now: Date.parse(plan.startsAt),
  });
  const words = script(plan.seed, plan.lengthMs, plan.spoken, {
    systemAudio: plan.systemAudio,
    overlap: plan.overlap,
  });
  const made = madeCapture(words, plan.clocks);
  const hearing: Hearing = {
    slowness: plan.slowness,
    fails: false,
    forGood: plan.seed % 2 === 0,
    unloadable: 0,
    unread: [],
    readings: [],
  };
  const { service, connect } = hearingService(words, hearing.readings);
  const log: string[] = [];
  const say = (level: string) => (message: string, details?: unknown) => {
    if (level !== "info" || message === "capture.switched")
      log.push(`${level} ${message} ${JSON.stringify(details ?? {})}`);
  };
  const dataDir = await createTempDataFolder();
  const { core, engineHost } = await transcribingCore(dataDir, {
    clock: { now: () => new Date(), advance: () => undefined },
    audioCapture: made.capture,
    engineFactory: () => hearingEngine(words, hearing),
    cloud: connect,
    model: checkingModel({ [RENT]: { verdict: "supported", quote: RENT } }),
    systemLanguages: [plan.language === "en" ? "en-US" : "zh-CN"],
    log: { debug: say("info"), info: say("info"), warn: say("warn"), error: say("error") } as never,
  });
  try {
    await core.updateSettings({ user: { language: plan.language } });
    if (plan.service) {
      await core.setTranscriptionKey({ route: "soniox", apiKey: "soniox-test-key-0123456789" });
      await core.updateSettings({ device: { transcriptionRoute: "soniox" } });
    }
    const created = await core.createMeeting();
    const meetingId = created.id;
    const recorded: Recorded[] = [];
    const muted: Recorded[] = [];
    const untrue: Untrue[] = [];
    const now = async () => {
      const found = (await core.listMeetings()).find((each) => each.id === meetingId);
      if (!found) throw new Error("The call is gone.");
      return found;
    };
    let status = "recording" as Status;
    let looked = 0;
    /** Its Note is deleted: no window shows the call. */
    let away = false;
    const wrong = (said: string) => {
      if (untrue.at(-1)?.said !== said) untrue.push({ atMs: Math.round(made.at / 16), said });
    };

    /** Holds what the window would show against what is so, once a second. */
    async function look(): Promise<void> {
      if (made.at - looked < MEETING_SAMPLE_RATE || away) return;
      looked = made.at;
      const meeting = await now();
      if (meeting.status !== status) wrong(`${meeting.status}, and it is ${status}`);
      const paused = muted.at(-1)?.to === Number.POSITIVE_INFINITY;
      if ((meeting.microphonePausedAtMs !== null) !== paused)
        wrong(paused ? "the microphone is on, and it is paused" : "the microphone is paused");
      if (status !== "recording" || paused) return;
      const last = made.heard.findLast((each) => each.source === "microphone" && !each.mute);
      const since = Math.max(
        last?.to ?? 0,
        made.toldAt.microphone,
        recorded.at(-1)?.from ?? 0,
        muted.at(-1)?.to ?? 0,
      );
      if (made.at - since > samplesIn(18_000)) {
        const { microphone } = meeting.sources;
        if (microphone === "recording" || microphone === "starting")
          wrong(`the microphone is ${microphone}, and nothing was heard for 18 seconds`);
      }
    }

    /** Those waiting for the call to go on so far. */
    let waiting: { until: number; go(): void }[] = [];

    async function tick(): Promise<void> {
      vi.advanceTimersByTime(FRAME_MS);
      made.hear();
      const open = (other ?? { recorded }).recorded.at(-1);
      if (open && (other || status === "recording")) open.to = made.at;
      await settled();
      await look();
      const due = waiting.filter(({ until }) => until <= made.at);
      waiting = waiting.filter(({ until }) => until > made.at);
      for (const { go } of due) go();
      if (due.length > 0) await settled();
    }

    const goOn = (ms: number) =>
      new Promise<void>((go) => {
        waiting.push({ until: made.at + samplesIn(Math.max(FRAME_MS, ms)), go });
      });

    const savedOf = async (id: string) => {
      const found = (await core.listMeetings()).find((each) => each.id === id);
      const path = found?.transcript?.savedPath;
      const none = { cues: [], gaps: [] };
      return { meeting: found, ...(path ? readVtt(await readFile(path, "utf8")) : none) };
    };
    const others: { id: string; recorded: Recorded[] }[] = [];
    let other: { id: string; recorded: Recorded[] } | null = null;
    let elsewhere = false;
    /** What the User presses, one after the other. */
    let pressed: Promise<unknown> = Promise.resolve();
    const press = (act: () => Promise<void>): Promise<void> => {
      const done = pressed.then(act);
      pressed = done.catch(() => undefined);
      return done;
    };
    const typed: string[] = [];
    const cited: { startMs: number; citation: CitationToRecheck }[] = [];
    const documentsAdded: string[] = [];
    const checking: {
      done: Promise<CheckMindResult | null>;
      settled: boolean;
      deletedWhileRunning: boolean;
    }[] = [];
    /** Stretches no audio could be saved in, in the call's samples. */
    const unsaved: Recorded[] = [];
    const client = await connectToMind(core, created.mindId);

    /** The audio goes a day after the call stopped, no sooner and no later. */
    async function audioDay(): Promise<void> {
      const { expiresAt } = (await now()).audio;
      if (!expiresAt) return wrong("nothing says when the audio goes");
      const minutes = async (until: number) => {
        while (Date.now() < until) {
          vi.advanceTimersByTime(60_000);
          await settled();
        }
      };
      await minutes(Date.parse(expiresAt) - 180_000);
      if (!(await now()).audio.kept) wrong("the audio went before its day was over");
      await minutes(Math.max(Date.now(), Date.parse(expiresAt)) + 180_000);
      if ((await now()).audio.kept) wrong("the audio is still there after its day");
    }

    const world: World = {
      capture: made,
      hearing,
      service,
      core,
      wrong,
      crash: () => engineHost.crash(),
      meetingId,
      mindId: created.mindId,
      language: plan.language,
      goOn,
      async sleep(ms) {
        core.systemSleeping();
        vi.setSystemTime(Date.now() + ms);
        // What is said meanwhile is lost; in a long sleep nobody goes on talking.
        made.skip(samplesIn(Math.min(ms, 20_000)), ms);
        core.systemAwake();
        if (other) other.recorded.push({ from: made.at, to: made.at });
        else if (status === "recording") recorded.push({ from: made.at, to: made.at });
        await settled();
      },
      async pauseMicrophone(paused) {
        if (status === "stopped" || (muted.at(-1)?.to === Number.POSITIVE_INFINITY) === paused)
          return;
        // A busy app takes the press after the sound that was there before it.
        made.free();
        await core.setMeetingMicrophone({ meetingId, paused });
        const open = muted.at(-1);
        if (paused) muted.push({ from: made.at, to: Number.POSITIVE_INFINITY });
        else if (open) open.to = made.at;
        await settled();
      },
      status: () => status,
      noteOpen: () => !away,
      async otherCall(ms) {
        if (elsewhere || away) return;
        elsewhere = true;
        if (status !== "stopped") await world.record("stop");
        const { id } = await core.createMeeting();
        await core.startMeeting({ meetingId: id, systemAudio: plan.systemAudio });
        other = { id, recorded: [{ from: made.at, to: made.at }] };
        others.push(other);
        await goOn(ms);
        await core.stopMeeting(id);
        other = null;
        elsewhere = false;
      },
      setClock(byMs) {
        vi.setSystemTime(Date.now() + byMs);
      },
      async type(line) {
        if (away) return;
        editMind(client, (blocks) => [...blocks, note("")]);
        for (let end = 1; end <= line.length; end++) {
          editMind(client, (blocks) => [
            ...blocks.slice(0, -1),
            { ...blocks.at(-1), content: [{ type: "text", text: line.slice(0, end) }] },
          ]);
        }
        typed.push(line);
        await client.settled();
      },
      async quickNote(line) {
        if (status === "stopped" || away) return;
        await core.addQuickNote({ meetingId, text: line, atMs: null });
        typed.push(line);
      },
      async cite(among) {
        const documentId = away ? null : (await now()).transcript?.documentId;
        const file = join(dataDir, "Transcripts", `${meetingId}.vtt`);
        if (!documentId) return;
        const cues = readVtt(await readFile(file, "utf8"))?.cues ?? [];
        // Its newest lines are read a moment later.
        const cue = cues[Math.floor((among * cues.length) / 2)];
        if (!cue) return;
        const { check, quote, location, contentHash, pageFrom, pageTo } = await core.citeSelection({
          documentId,
          parts: [{ unit: null, text: cue.text }],
        });
        if (check === "found" && location?.kind === "time")
          cited.push({
            startMs: location.from,
            citation: { documentId, quote, location, contentHash, pageFrom, pageTo },
          });
      },
      async diskFull(ms) {
        const folders = [meetingFolder(dataDir, meetingId), join(dataDir, "Transcripts")];
        for (const each of folders) await mkdir(each, { recursive: true });
        // What waits to fill a part goes with it, of a source that gives nothing any more too.
        const last = (["microphone", "system"] as const).map(
          (source) => made.heard.findLast((each) => each.source === source)?.to ?? made.at,
        );
        const from = Math.min(made.at, ...last) - samplesIn(10_500);
        unsaved.push({ from, to: Number.POSITIVE_INFINITY });
        for (const each of folders) await chmod(each, 0o555);
        await goOn(ms);
        for (const each of folders) await chmod(each, 0o755);
        (unsaved.at(-1) as Recorded).to = made.at;
      },
      async addDocuments() {
        const folder = await createSourceFolder();
        for (const name of ["Leeds lease.txt", "利兹租约.txt"]) {
          const text = Array.from({ length: 300 }, (_, line) => `${line}. The rent is ${line}00.`);
          const { documents } = await core.addDocuments([
            await writeSourceFile(folder, name, text.join("\n")),
          ]);
          documentsAdded.push(...documents.map(({ id }) => id));
        }
      },
      async checkNote() {
        if (away) return;
        await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
        await world.type(RENT);
        const started: (typeof checking)[number] = {
          done: Promise.resolve(null),
          settled: false,
          deletedWhileRunning: false,
        };
        const check = core.checkMind({
          requestId: `check-${checking.length}`,
          mindId: created.mindId,
          mode: "all",
        });
        started.done = check.then(
          (result) => {
            started.settled = true;
            return result;
          },
          (error: unknown) => {
            started.settled = true;
            if (away && error instanceof NotFoundError) return null;
            throw error;
          },
        );
        checking.push(started);
      },
      async deleteNote(ms) {
        if (away || elsewhere) return;
        away = true;
        await press(async () => {
          const open = muted.at(-1);
          if (open?.to === Number.POSITIVE_INFINITY) open.to = made.at;
          for (const check of checking) {
            if (!check.settled) check.deletedWhileRunning = true;
          }
          await core.deleteMind(created.mindId);
          status = "stopped";
        });
        await goOn(ms);
        await core.restore([{ kind: "mind", id: created.mindId }]);
        away = false;
      },
      record: (on) =>
        press(async () => {
          made.free();
          if (on === "resume") {
            if (status === "recording" || elsewhere || away) return;
            await core.resumeMeeting(meetingId);
            status = "recording";
            recorded.push({ from: made.at, to: made.at });
          } else {
            if (status === "stopped" || status === (on === "pause" ? "paused" : "stopped")) return;
            await (on === "pause" ? core.pauseMeeting(meetingId) : core.stopMeeting(meetingId));
            status = on === "pause" ? "paused" : "stopped";
            const open = muted.at(-1);
            if (on === "stop" && open?.to === Number.POSITIVE_INFINITY) open.to = made.at;
          }
          await settled();
        }),
    };

    await core.startMeeting({ meetingId, systemAudio: plan.systemAudio });
    recorded.push({ from: 0, to: 0 });
    const left = [...plan.happenings];
    const going = new Set<string>();
    let failed: unknown = null;
    while (made.at < samplesIn(plan.lengthMs + 1500) || going.size > 0) {
      while (left[0] && left[0].atMs * 16 <= made.at && (plan.together || going.size === 0)) {
        const { says, happen } = left.shift() as (typeof left)[number];
        // What is going on already doesn't start again.
        if (going.has(says)) continue;
        going.add(says);
        happen(world)
          .catch((error: unknown) => {
            failed ??= error;
          })
          .finally(() => going.delete(says));
        await settled();
      }
      await tick();
      if (failed) throw failed;
      if (made.at > samplesIn(plan.lengthMs + 900_000))
        throw new Error(`Seed ${plan.seed} still waits: ${[...going].join("; ")}.`);
    }
    if (status !== "stopped") await world.record("stop");
    if (plan.crashesAfter) {
      for (let ticks = 0; ticks < 3; ticks++) await tick();
      engineHost.crash();
    }

    // What couldn't be read is tried again for more than an hour.
    const isDone = (meeting: Meeting) =>
      ["saved", "empty"].includes(meeting.transcript?.state ?? "");
    for (let left = 0; left < 9000 && !(await core.listMeetings()).every(isDone); left++) {
      vi.advanceTimersByTime(1000);
      await settled();
    }
    const { cues, gaps } = await savedOf(meetingId);
    const meeting = await now();
    await waitForProcessing(core, documentsAdded);
    for (const started of checking) {
      const check = await started.done;
      if (
        check &&
        !["checked", "running", "no-documents"].includes(check.kind) &&
        !(check.kind === "cancelled" && started.deletedWhileRunning)
      )
        wrong(`the check of the Note ended ${check.kind}`);
    }
    for (const { startMs, citation } of cited) {
      const again = await core.recheckCitation({ ...citation, mindId: created.mindId });
      const at = "location" in again && again.location?.kind === "time" && again.location.from;
      if (!("check" in again) || again.check !== "found" || at !== startMs)
        wrong(`the Citation of ${startMs} ms no longer opens it: ${JSON.stringify(again)}`);
    }
    const text = readMind(client).textContent;
    for (const line of typed) if (!text.includes(line)) wrong(`the Note lost ${line}`);
    const read = {
      played: await playedOf(core, meetingId, cues),
      keptWhilePaused: await keptWhilePaused(core, meetingId, recorded, muted),
      others: await Promise.all(
        others.map(async ({ id, recorded }) => {
          const { meeting, ...saved } = await savedOf(id);
          if (!meeting) throw new Error("The other call is gone.");
          return { recorded, meeting, ...saved };
        }),
      ),
    };
    await audioDay();
    return {
      plan,
      words,
      heard: made.heard,
      recorded,
      muted,
      readings: hearing.readings,
      unread: hearing.unread,
      cues,
      gaps,
      meeting,
      untrue,
      unsaved,
      ...read,
      log,
    };
  } finally {
    core.close();
    vi.useRealTimers();
    await rm(dataDir, { recursive: true, force: true });
  }
}
