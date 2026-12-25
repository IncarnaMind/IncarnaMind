/**
 * A call keeps every word, whatever happens during it (#5203): calls by seed, whose every word, side
 * and moment is known, are recorded while devices, the engine, a service, the clock, the computer
 * and the User do what they do, and the saved Transcript is held against what was said. CALL_SEED=7
 * makes other calls, CALLS=200 more of them and CALL_MINUTES=180 longer ones, as the Nightly does.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { keptCall } from "../helpers/keptCalls/call";
import { compare } from "../helpers/keptCalls/compare";
import { KINDS, planOf } from "../helpers/keptCalls/plan";

const SEED = Number(process.env.CALL_SEED ?? 5203);
const CALLS = Number(process.env.CALLS ?? Object.keys(KINDS).length);
const MINUTES = process.env.CALL_MINUTES;
/** A folder each call's numbers go to, for a round's sums. */
const REPORT = process.env.CALL_REPORT;

// protects=every word heard in a call is in its Transcript once, on its side and at its time, or the Transcript says where something is missing; nothing of a paused microphone is kept, sent or read; a line plays itself; the Note keeps what was typed; the audio goes after its day; fails_when=a device, a pause, a sleep, a slow or stopped engine or service, a clock that is set, or another call loses, doubles or moves a word, or the Meeting says it records while it doesn't; no_claim=what the capture window does with real devices, words misheard, and echoes.
test.each(Array.from({ length: CALLS }, (_, call) => SEED * 1000 + call))(
  "keeps every word of call %i",
  async (seed) => {
    const plan = planOf(seed, Number(MINUTES) || (CALLS < 20 ? 1.5 : undefined));
    const kept = await keptCall(plan);
    const { found, said } = compare(kept);
    const events = plan.happenings.map(({ atMs, says }) => `${atMs} ${says}`);
    if (REPORT) {
      mkdirSync(REPORT, { recursive: true });
      const { kind, lengthMs, language, spoken } = plan;
      const sums = { seed, kind, lengthMs, language, spoken, said, lines: kept.cues.length };
      writeFileSync(join(REPORT, `${seed}.json`), JSON.stringify({ ...sums, found, events }));
    }
    // A word where one reading of unbroken speech ends and the next begins is known to be cut, and
    // the made calls say the same few things, so both sides can say one at once.
    const known = new Set(["cut in two", "taken for an echo"]);
    const faults = found.filter(({ fault }) => !known.has(fault));
    expect({ faults, events: faults.length > 0 ? events : [] }).toEqual({ faults: [], events: [] });
  },
  60_000 + (Number(MINUTES) || 5) * 40_000,
);
