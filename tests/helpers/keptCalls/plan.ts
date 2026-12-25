/** What happens in a made call, by its seed (#5203). */
import { random } from "../random";
import type { World } from "./call";
import type { Clocks } from "./capture";
import type { Spoken } from "./speech";

export interface Happening {
  atMs: number;
  says: string;
  happen(world: World): Promise<void>;
}

export interface Plan {
  seed: number;
  /** What this call tries: its kind in the numbers. */
  kind: string;
  lengthMs: number;
  startsAt: string;
  language: "en" | "zh-CN";
  spoken: Spoken;
  systemAudio: boolean;
  overlap: number;
  slowness: number;
  clocks: Clocks;
  /** Transcribed by a service, with the User's key. */
  service: boolean;
  happenings: Happening[];
  /** A happening starts while others go on, or once the last is over. */
  together: boolean;
  /** Transcription crashes once the call is over, before its Transcript is done. */
  crashesAfter: boolean;
}

type Dice = ReturnType<typeof random> & {
  /** Between two numbers, small ones as likely as large ones. */
  between(low: number, high: number): number;
};

interface Kind {
  says: string;
  /** Needs the computer's sound. */
  call?: true;
  happen(world: World, dice: Dice): Promise<void>;
}

const microphone: Kind[] = [
  {
    says: "the default microphone changes",
    async happen({ capture }, { between }) {
      capture.change("microphone", between(100, 3000));
    },
  },
  {
    says: "headphones come, and wake slowly",
    async happen({ capture, goOn }, { between }) {
      capture.change("microphone", between(200, 1500));
      capture.turn("microphone", "mute");
      await goOn(between(1000, 25_000));
      capture.turn("microphone", "on");
    },
  },
  {
    says: "the microphone goes and comes back",
    async happen({ capture, goOn }, { between, pick }) {
      capture.turn("microphone", "closed", pick(["unavailable", "ended"]));
      await goOn(between(500, 60_000));
      capture.turn("microphone", "on");
    },
  },
  {
    says: "another app takes the microphone, which stays open and gives nothing",
    async happen({ capture, goOn }, { between }) {
      capture.turn("microphone", "stalled");
      await goOn(between(300, 45_000));
      capture.turn("microphone", "on");
    },
  },
  {
    says: "the microphone is muted on the headset",
    async happen({ capture, goOn }, { between }) {
      capture.turn("microphone", "mute");
      await goOn(between(1000, 60_000));
      capture.turn("microphone", "on");
    },
  },
];

const system: Kind[] = [
  {
    says: "the computer's sound goes and comes back",
    call: true,
    async happen({ capture, goOn }, { between }) {
      capture.turn("system", "closed", "ended");
      await goOn(between(500, 60_000));
      capture.turn("system", "on");
    },
  },
  {
    says: "the computer's sound stays open and gives nothing",
    call: true,
    async happen({ capture, goOn }, { between }) {
      capture.turn("system", "stalled");
      await goOn(between(300, 45_000));
      capture.turn("system", "on");
    },
  },
  {
    says: "the computer's sound moves to another device",
    call: true,
    async happen({ capture }, { between }) {
      capture.change("system", between(100, 3000));
    },
  },
];

const busy: Kind[] = [
  {
    says: "the app is too busy to take audio for a while",
    async happen({ capture, goOn }, { between }) {
      capture.busy();
      await goOn(between(200, 4500));
      capture.free();
    },
  },
  {
    says: "the disk is full for a while",
    async happen({ diskFull }, { between }) {
      await diskFull(between(500, 60_000));
    },
  },
  {
    says: "the User adds Documents",
    async happen({ addDocuments }) {
      await addDocuments();
    },
  },
  {
    says: "the User adds Documents and has the call's Note checked",
    async happen({ addDocuments, checkNote }) {
      await addDocuments();
      await checkNote();
    },
  },
];

const pauses: Kind[] = [
  {
    says: "the User pauses their microphone",
    async happen({ pauseMicrophone, goOn }, { between }) {
      await pauseMicrophone(true);
      await goOn(between(100, 60_000));
      await pauseMicrophone(false);
    },
  },
  {
    says: "the User pauses their microphone twice in a row",
    async happen({ pauseMicrophone, goOn }, { between }) {
      for (let times = 2; times > 0; times--) {
        await pauseMicrophone(true);
        await goOn(between(100, 2000));
        await pauseMicrophone(false);
        await goOn(between(100, 1000));
      }
    },
  },
  {
    says: "the User pauses the recording",
    async happen({ record, goOn }, { between }) {
      await record("pause");
      await goOn(between(100, 90_000));
      await record("resume");
    },
  },
  {
    says: "the User stops, and records on",
    async happen({ record, goOn }, { between }) {
      await record("stop");
      await goOn(between(100, 60_000));
      await record("resume");
    },
  },
];

const sleep: Kind[] = [
  {
    says: "the computer sleeps for a moment",
    async happen({ sleep }, { between }) {
      await sleep(between(1000, 20_000));
    },
  },
  {
    says: "the computer sleeps for hours",
    async happen({ sleep }, { between }) {
      await sleep(between(60_000, 9 * 3_600_000));
    },
  },
  {
    says: "the computer sleeps twice in a row",
    async happen({ sleep, goOn }, { between }) {
      await sleep(between(1000, 60_000));
      await goOn(between(100, 3000));
      await sleep(between(1000, 60_000));
    },
  },
];

const engine: Kind[] = [
  {
    says: "transcription crashes",
    async happen({ crash, goOn }) {
      crash();
      await goOn(100);
    },
  },
  {
    says: "transcription crashes again and again",
    async happen({ crash, goOn }, { between }) {
      for (let times = 5; times > 0; times--) {
        crash();
        await goOn(between(100, 6000));
      }
    },
  },
  {
    says: "the computer is too slow for a while",
    async happen({ hearing, goOn }, { between, next }) {
      const { slowness } = hearing;
      hearing.slowness = 1 + 3 * next();
      await goOn(between(5000, 90_000));
      hearing.slowness = slowness;
    },
  },
  {
    says: "the model can't read what it hears for a while",
    async happen({ hearing, goOn }, { between }) {
      hearing.fails = true;
      await goOn(between(2000, 30_000));
      hearing.fails = false;
    },
  },
  {
    says: "transcription crashes and its model loads only the third time",
    async happen({ hearing, crash, goOn }, { between }) {
      hearing.unloadable = 2;
      crash();
      await goOn(between(1000, 20_000));
    },
  },
];

const service: Kind[] = [
  {
    says: "the service closes the connection",
    async happen({ service }, { pick }) {
      service.close(pick([1006, 1000, 1011]));
    },
  },
  {
    says: "the network goes for a while",
    async happen({ service, goOn }, { between, pick }) {
      service.away = true;
      if (pick([true, true, false])) service.close(1006);
      await goOn(between(1000, 60_000));
      service.away = false;
    },
  },
  {
    says: "the service is slow for a while",
    async happen({ service, goOn }, { between }) {
      service.lagMs = between(1000, 30_000);
      await goOn(between(5000, 60_000));
      service.lagMs = 200;
    },
  },
  {
    says: "the service takes the audio and answers nothing for a while",
    async happen({ service, goOn }, { between }) {
      service.quiet = true;
      await goOn(between(2000, 60_000));
      service.quiet = false;
    },
  },
  {
    says: "the service closes the connection and refuses the next",
    async happen({ service, goOn }, { between, pick }) {
      service.refuses = pick([401, 402, 429, 503]);
      service.close(1006);
      await goOn(between(2000, 30_000));
      service.refuses = null;
    },
  },
  {
    says: "the service sends each line twice for a while",
    async happen({ service, goOn }, { between }) {
      service.repeats = true;
      await goOn(between(2000, 30_000));
      service.repeats = false;
    },
  },
  {
    says: "the User moves transcription to this computer, and back",
    async happen({ service, core, goOn, wrong }, { between }) {
      if (service.barred) return;
      await core.updateSettings({ device: { transcriptionRoute: "local" } });
      await goOn(200);
      const { sent } = service;
      await goOn(between(500, 30_000));
      if (service.sent > sent) wrong("audio still goes to the service the User left");
      await core.updateSettings({ device: { transcriptionRoute: "soniox" } });
    },
  },
  {
    says: "the User removes the service's key",
    async happen({ service, core, goOn, wrong }, { between }) {
      if (service.barred) return;
      await core.removeTranscriptionKey("soniox");
      await goOn(200);
      const { sent } = service;
      await goOn(between(500, 30_000));
      if (service.sent > sent) wrong("audio still goes to the service whose key was removed");
      await core.setTranscriptionKey({ route: "soniox", apiKey: "soniox-test-key-0123456789" });
      await core.updateSettings({ device: { transcriptionRoute: "soniox" } });
    },
  },
  {
    says: "the User chooses to keep everything on this computer",
    async happen({ service, core, goOn, wrong }) {
      service.barred = true;
      await core.setLocalOnly(true);
      await goOn(200);
      const { sent } = service;
      await goOn(3000);
      if (service.sent > sent) wrong("audio still goes to the service in Local mode");
    },
  },
  {
    says: "the User pauses their microphone",
    async happen({ pauseMicrophone, goOn }, { between }) {
      await pauseMicrophone(true);
      await goOn(between(100, 60_000));
      await pauseMicrophone(false);
    },
  },
];

const LINES = {
  en: ["Ask Leeds for the signed copy", "Budget: 48,200 by June", "They won’t extend the deadline"],
  "zh-CN": ["向利兹办公室要签字的副本", "预算：六月前四万八千二百", "他们不同意延期"],
};

const note: Kind[] = [
  {
    says: "the User types in the call's Note",
    async happen({ type, language }, { pick, next }) {
      await type(`${pick(LINES[language])} ${Math.floor(next() * 1e6)}`);
    },
  },
  {
    says: "the User adds a quick note",
    async happen({ quickNote, language }, { pick, next }) {
      await quickNote(`${pick(LINES[language])} ${Math.floor(next() * 1e6)}`);
    },
  },
  {
    says: "a line of the call is cited",
    async happen({ cite }, { next }) {
      await cite(next());
    },
  },
  {
    says: "the User renames the Note",
    async happen({ core, mindId, noteOpen }, { next }) {
      if (noteOpen()) await core.renameMind(mindId, `周会 Weekly ${Math.floor(next() * 1000)}`);
    },
  },
  {
    says: "the User moves the Note to another Folder",
    async happen({ core, mindId, noteOpen }, { next }) {
      if (!noteOpen()) return;
      const { id } = await core.createLibraryGroup({ name: `Leeds ${next()}`, description: "" });
      await core.moveToFolder({ mindIds: [mindId], folderId: id });
    },
  },
  {
    says: "the User deletes the Note, restores it and records on",
    async happen({ deleteNote, record }, { between }) {
      await deleteNote(between(500, 30_000));
      await record("resume");
    },
  },
  {
    says: "the User changes the app's language",
    async happen({ core }, { pick }) {
      await core.updateSettings({ user: { language: pick(["en", "zh-CN"]) } });
    },
  },
  {
    says: "the User records another call, then goes on with this one",
    async happen({ otherCall, record }, { between }) {
      await otherCall(between(3000, 60_000));
      await record("resume");
    },
  },
];

const clock: Kind[] = [
  {
    says: "the computer's clock is put right by a moment",
    async happen({ setClock }, { between, pick }) {
      setClock(pick([1, -1]) * between(100, 5000));
    },
  },
  {
    says: "the computer's clock is set an hour or a day off",
    async happen({ setClock }, { pick }) {
      setClock(pick([1, -1]) * pick([3_600_000, 24 * 3_600_000]));
    },
  },
];

/** Nothing happens but that the two devices' clocks part, as far in minutes as they do in hours. */
const clocks: Kind[] = [];

export const KINDS = {
  microphone,
  system,
  busy,
  pauses,
  clocks,
  sleep,
  engine,
  service,
  note,
  clock,
  mixed: [microphone, system, busy, pauses, sleep, engine, note].flat(),
} satisfies Record<string, Kind[]>;
export type KindName = keyof typeof KINDS;

/** An ordinary morning, a minute before midnight, New Year's Eve, and as summer time ends and begins. */
const STARTS = [
  "2026-10-06T09:00:00.000Z",
  "2026-10-06T23:59:00.000Z",
  "2026-12-31T23:58:30.000Z",
  "2026-10-25T00:59:00.000Z",
  "2027-03-28T00:59:00.000Z",
];

export function planOf(seed: number, minutes?: number): Plan {
  const { next, pick } = random(seed);
  const between = (low: number, high: number) =>
    Math.round((low * (high / low) ** next()) / 100) * 100;
  const dice: Dice = { next, pick, between };
  const names = Object.keys(KINDS) as KindName[];
  const kind = names[seed % names.length] as KindName;
  const systemAudio = kind === "system" || kind === "clocks" || next() < 0.8;
  const lengthMs = minutes === undefined ? between(90_000, 300_000) : minutes * 60_000;
  // Up to 1.5 s from the computer's by the end, as real devices in a call of hours; more than 0.2 %
  // moves the tones too far for the words to be read.
  const most = Math.min(2000, 1.5e9 / lengthMs);
  const parted = () => (kind === "clocks" ? Math.round((next() * 2 - 1) * most) : 0);
  const happenings: Happening[] = [];
  for (let atMs = between(1000, 30_000); KINDS[kind].length > 0 && atMs < lengthMs - 10_000; ) {
    const one = pick<Kind>(KINDS[kind]);
    happenings.push({ atMs, says: one.says, happen: (world) => one.happen(world, dice) });
    atMs += between(kind === "mixed" ? 500 : 2000, Math.max(60_000, lengthMs / 12));
  }
  return {
    seed,
    kind,
    lengthMs,
    startsAt: pick(STARTS),
    // The app's language and the call's go apart: half of each is Chinese.
    language: (seed >> 2) % 2 === 0 ? "en" : "zh-CN",
    spoken: pick(["en", "zh-CN", "zh-CN", "en", "both"]),
    systemAudio,
    overlap: pick([0, 0.15, 0.5]),
    slowness: 0.1,
    clocks: { microphone: parted(), system: parted() },
    service: kind === "service",
    happenings,
    together: kind === "mixed",
    crashesAfter: kind === "engine" && next() < 0.3,
  };
}
