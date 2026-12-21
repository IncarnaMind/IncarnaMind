import { describe, expect, test } from "vitest";
import { labelled } from "../../src/core/meetings/speakerPass";
import {
  joinedVoices,
  mapVoiceSegments,
  refineTurnsWithSpans,
  segmentsByWindow,
  soloIntervalsOf,
  toMeetingTime,
} from "../../src/core/transcription/diarization";

const SECOND_SAMPLES = 16_000;

describe("The speaker engine's times, in the Meeting's (#138)", () => {
  // protects=the engine reads a Meeting's parts joined end to end, so a turn is put back where its audio was recorded, cut where the recording paused, with voices numbered as first heard; fails_when=a turn after a pause is early, spans the pause, or keeps the engine's numbers; no_claim=the engine's turns themselves.
  test("turns go back to where their audio was recorded, cut at a pause, voices numbered as first heard", () => {
    const spans = [
      { at: 0, length: 10 * SECOND_SAMPLES, offsetMs: 0 },
      { at: 10 * SECOND_SAMPLES, length: 10 * SECOND_SAMPLES, offsetMs: 60_000 },
    ];
    expect(
      toMeetingTime(
        [
          { start: 2, end: 4, speaker: 7 },
          { start: 8, end: 12, speaker: 3 },
          { start: 15, end: 16, speaker: 7 },
        ],
        spans,
      ),
    ).toEqual([
      { startMs: 2000, endMs: 4000, voice: 0 },
      { startMs: 8000, endMs: 10_000, voice: 1 },
      { startMs: 60_000, endMs: 62_000, voice: 1 },
      { startMs: 65_000, endMs: 66_000, voice: 0 },
    ]);
  });

  test("a turn across two parts recorded one after the other stays one", () => {
    const spans = [
      { at: 0, length: 10 * SECOND_SAMPLES, offsetMs: 0 },
      { at: 10 * SECOND_SAMPLES, length: 10 * SECOND_SAMPLES, offsetMs: 10_000 },
    ];
    expect(toMeetingTime([{ start: 8, end: 12, speaker: 0 }], spans)).toEqual([
      { startMs: 8000, endMs: 12_000, voice: 0 },
    ]);
  });
});

const print = (...values: number[]) => Float32Array.from(values);

describe("Solo intervals exclude overlapping speech (#138)", () => {
  // protects=a voiceprint is built from stretches where only that voice speaks, so simultaneous speech in a room does not pull two speakers' voiceprints together; fails_when=overlapped parts remain in the solo stretches, or slivers under 0.3 s are kept; no_claim=how CAM++ embeds those stretches.
  test("subtracts other speakers' intervals and drops slivers under 0.3 s", () => {
    const segments = [
      { start: 0, end: 5, speaker: 0 },
      { start: 1, end: 2.5, speaker: 1 },
      { start: 4.8, end: 6, speaker: 2 },
      { start: 6, end: 6.2, speaker: 0 },
      { start: 7, end: 9, speaker: 0 },
    ];
    expect(soloIntervalsOf(segments, 0)).toEqual([
      { start: 0, end: 1 },
      { start: 2.5, end: 4.8 },
      { start: 7, end: 9 },
    ]);
  });
});

describe("Voices joined by voiceprint after the engine's clustering (#138)", () => {
  // protects=a person the engine split into two voices is one again when their voiceprints are alike enough, and a voice with a stray stretch or two joins the voice most like it; fails_when=unlike voices join, alike ones stay apart, or a stray voice is left on its own; no_claim=the threshold's best value, which eval/speakers measures.
  test("alike voices become one, unlike ones stay apart", () => {
    const joined = joinedVoices(
      new Map([
        [0, { print: print(1, 0, 0), seconds: 100, soloSeconds: 80 }],
        [1, { print: print(0.95, 0.1, 0), seconds: 60, soloSeconds: 50 }],
        [2, { print: print(0, 1, 0), seconds: 80, soloSeconds: 70 }],
      ]),
      0.9,
    );
    expect(joined.get(1)).toBe(joined.get(0));
    expect(joined.get(2)).not.toBe(joined.get(0));
  });

  test("a stray voice joins a kept voice only when its voiceprint meets the match floor, and otherwise stays unmapped", () => {
    const joined = joinedVoices(
      new Map([
        [0, { print: print(1, 0, 0, 0), seconds: 100, soloSeconds: 80 }],
        [1, { print: print(0, 1, 0, 0), seconds: 100, soloSeconds: 80 }],
        // Stray with enough voiceprint support (>= 0.3) joins voice 1.
        [2, { print: print(0.1, 0.35, 0.93, 0), seconds: 1, soloSeconds: 1 }],
        // Stray with weak voiceprint support (< 0.3) stays unidentified instead of forcing a match.
        [3, { print: print(0.1, 0.2, 0, 0.97), seconds: 1, soloSeconds: 0.8 }],
      ]),
    );
    expect(joined.get(2)).toBe(joined.get(1));
    expect(joined.get(3)).toBeUndefined();
    expect(new Set(joined.values()).size).toBe(2);
  });

  test("a short clip under 1 s solo cannot invent a third speaker, while a brief distinct speaker with >= 1 s solo can", () => {
    const shortClip = joinedVoices(
      new Map([
        [0, { print: print(1, 0, 0), seconds: 14, soloSeconds: 13 }],
        [1, { print: print(0, 1, 0), seconds: 7, soloSeconds: 7 }],
        [2, { print: print(0.2, 0, 0.98), seconds: 0.9, soloSeconds: 0.9 }],
      ]),
    );
    expect(shortClip.get(2)).toBeUndefined();
    expect(new Set(shortClip.values()).size).toBe(2);

    const briefThird = joinedVoices(
      new Map([
        [0, { print: print(1, 0, 0), seconds: 14, soloSeconds: 13 }],
        [1, { print: print(0, 1, 0), seconds: 7, soloSeconds: 7 }],
        [2, { print: print(0, 0.15, 0.988), seconds: 1.2, soloSeconds: 1.2 }],
      ]),
    );
    expect(briefThird.get(2)).toBeDefined();
    expect(new Set(briefThird.values()).size).toBe(3);
  });

  // protects=solid speakers are joined only when their voiceprints meet samePerson, rough fragments (< 5 s solo) attach to the nearest solid without pulling solid prints together or bridging distinct speakers, a speaker with plenty of solo speech stays distinct even if its individual turns are short, and a zero-solo overlap artifact never stays its own speaker (#138, #3708); fails_when=rough fragments bridge two solid speakers, a speaker with >= 5 s solo speech merges below samePerson, a short rough fragment stays apart from its speaker, or a zero-solo overlap fragment stays its own speaker; no_claim=the likeness threshold's best value, which eval/speakers measures.
  test("solid speakers resist bridging by rough fragments, rough fragments attach, and zero-solo artifacts do not become speakers", () => {
    const joined = joinedVoices(
      new Map([
        [0, { print: print(1, 0, 0, 0), seconds: 60, soloSeconds: 40 }],
        [1, { print: print(0.5, 0.866, 0, 0), seconds: 50, soloSeconds: 30 }],
        // Halfway between speakers 0 and 1 (cosine ~0.866 to both), must attach without bridging 0 and 1.
        [2, { print: print(0.866, 0.5, 0, 0), seconds: 3, soloSeconds: 2 }],
        // Distinct speaker with enough total solo speech (>= 5 s) stays apart at cosine 0.45.
        [3, { print: print(0.45, 0, 0.893, 0), seconds: 25, soloSeconds: 12 }],
        // Short rough fragment of speaker 0 attaches at cosine 0.45.
        [4, { print: print(0.45, 0, 0, 0.893), seconds: 2, soloSeconds: 1.5 }],
        // Zero-solo overlap artifact with weak cosine stays unmapped instead of inventing a speaker.
        [5, { print: print(0.2, 0.1, 0, 0.975), seconds: 5, soloSeconds: 0 }],
      ]),
    );
    expect(joined.get(1)).not.toBe(joined.get(0));
    expect(joined.get(3)).not.toBe(joined.get(0));
    expect(joined.get(4)).toBe(joined.get(0));
    expect(joined.get(5)).toBeUndefined();
    expect(new Set(joined.values()).size).toBe(3);
  });

  // protects=unmapped stray voices from joinedVoices are omitted from meeting turns while mapped voices keep their stretches, so CI catches regressions without real speaker models (#3708, #4825); fails_when=unmapped stray segments stay in the turns as an invented speaker or mapped stray segments disappear.
  test("drops unmapped stray voice segments from meeting turns while keeping mapped stretches", () => {
    const joined = joinedVoices(
      new Map([
        [0, { print: print(1, 0, 0, 0), seconds: 14, soloSeconds: 13 }],
        [1, { print: print(0, 1, 0, 0), seconds: 7, soloSeconds: 7 }],
        // Supported stray (>= 0.3 to voice 0): attaches to voice 0 and keeps its turn.
        [2, { print: print(0.4, 0, 0.916, 0), seconds: 0.6, soloSeconds: 0.6 }],
        // Unsupported stray (< 0.3 to all kept voices, < 1.0 s solo): unmapped and omitted from turns.
        [3, { print: print(0.15, 0.05, 0, 0.987), seconds: 0.6, soloSeconds: 0.6 }],
      ]),
    );
    const segments = [
      { start: 0, end: 14, speaker: 0 },
      { start: 15, end: 22, speaker: 1 },
      { start: 22.5, end: 23.1, speaker: 2 },
      { start: 23.5, end: 24.1, speaker: 3 },
    ];
    const spans = [{ at: 0, length: 25 * SECOND_SAMPLES, offsetMs: 0 }];
    const turns = toMeetingTime(mapVoiceSegments(segments, joined), spans);
    expect(turns).toEqual([
      { startMs: 0, endMs: 14_000, voice: 0 },
      { startMs: 15_000, endMs: 22_000, voice: 1 },
      { startMs: 22_500, endMs: 23_100, voice: 0 },
    ]);
    const cues = [
      { startMs: 0, endMs: 14_000, text: "First turn.", speaker: "Speaker ?" },
      { startMs: 15_000, endMs: 22_000, text: "Second turn.", speaker: "Speaker ?" },
      { startMs: 22_500, endMs: 23_100, text: "Supported short.", speaker: "Speaker ?" },
      { startMs: 23_500, endMs: 24_100, text: "Weak short.", speaker: "Speaker ?" },
    ];
    expect(labelled(cues, turns, false)?.map((cue) => cue.speaker)).toEqual([
      "Speaker 1",
      "Speaker 2",
      "Speaker 1",
      "Speaker ?",
    ]);
  });
});

describe("Cue-span refinement slides CAM++ across Transcript spans (#138)", () => {
  const prints = new Map([
    [0, print(1, 0, 0)],
    [1, print(0, 1, 0)],
  ]);

  test("preserves short clean handoffs, clarifies ambiguous short cues, and decodes long spans", () => {
    const base = [
      { startMs: 0, endMs: 2000, voice: 0 },
      { startMs: 4000, endMs: 5400, voice: 0 },
      { startMs: 5500, endMs: 7000, voice: 1 },
      { startMs: 10_000, endMs: 12_000, voice: 0 },
      { startMs: 10_200, endMs: 11_800, voice: 1 },
      { startMs: 15_000, endMs: 20_000, voice: 0 },
    ];
    const spans = [
      { startMs: 0, endMs: 2000 },
      { startMs: 4000, endMs: 7000 },
      { startMs: 10_000, endMs: 12_000 },
      { startMs: 15_000, endMs: 25_000 },
    ];
    const embedded: [number, number][] = [];
    const refined = refineTurnsWithSpans(base, prints, spans, (startMs, endMs) => {
      embedded.push([startMs, endMs]);
      const mid = (startMs + endMs) / 2;
      if (mid >= 10_000 && mid <= 12_000) return print(0, 1, 0);
      if (mid >= 20_000 && mid < 22_500) return print(0, 1, 0);
      return print(1, 0, 0);
    });
    expect(refined).toContainEqual({ startMs: 4000, endMs: 5400, voice: 0 });
    expect(refined).toContainEqual({ startMs: 5500, endMs: 7000, voice: 1 });
    expect(refined.filter((t) => t.startMs < 12_000 && t.endMs > 10_000)).toEqual([
      { startMs: 10_000, endMs: 12_000, voice: 1 },
    ]);
    expect(refined).toContainEqual({ startMs: 15_000, endMs: 20_000, voice: 0 });
    expect(refined).toContainEqual({ startMs: 20_000, endMs: 22_500, voice: 1 });
    expect(refined).toContainEqual({ startMs: 22_500, endMs: 25_000, voice: 0 });
    expect(embedded.some(([startMs, endMs]) => startMs >= 4000 && endMs <= 7000)).toBe(false);
  });

  test("smooths single-window flicker with Viterbi decoding and never invents voices", () => {
    const base = [
      { startMs: 0, endMs: 10_000, voice: 0 },
      { startMs: 10_000, endMs: 20_000, voice: 1 },
    ];
    const spans = [
      { startMs: 0, endMs: 10_000 },
      { startMs: 10_000, endMs: 20_000 },
    ];
    const refined = refineTurnsWithSpans(base, prints, spans, (startMs, endMs) => {
      const mid = (startMs + endMs) / 2;
      // One brief noisy hop inside voice 0's span should be smoothed away by Viterbi.
      if (mid >= 5000 && mid < 5500) return print(0.65, 0.76, 0);
      if (mid < 10_000) return print(1, 0, 0);
      return print(0, 1, 0);
    });
    expect(refined).toEqual([
      { startMs: 0, endMs: 10_000, voice: 0 },
      { startMs: 10_000, endMs: 20_000, voice: 1 },
    ]);
  });

  test("leaves an uncovered short span unidentified when no speaker profile meets MIN_PROFILE_MATCH, while attributing one that does", () => {
    const base = [
      { startMs: 0, endMs: 10_000, voice: 0 },
      { startMs: 10_000, endMs: 20_000, voice: 1 },
    ];
    const spans = [
      { startMs: 0, endMs: 10_000 },
      { startMs: 10_000, endMs: 20_000 },
      // Uncovered short span with weak similarity (0.15 < 0.30): must stay uncovered.
      { startMs: 21_000, endMs: 21_500 },
      // Uncovered short span with clear similarity (0.60 >= 0.30): gets voice 0.
      { startMs: 22_000, endMs: 22_700 },
    ];
    const refined = refineTurnsWithSpans(base, prints, spans, (startMs, endMs) => {
      const mid = (startMs + endMs) / 2;
      if (mid >= 21_000 && mid <= 21_500) return print(0.15, 0.05, 0.987);
      if (mid >= 22_000 && mid <= 22_700) return print(0.6, 0.05, 0.798);
      return mid < 10_000 ? print(1, 0, 0) : print(0, 1, 0);
    });
    expect(refined).toEqual([
      { startMs: 0, endMs: 10_000, voice: 0 },
      { startMs: 10_000, endMs: 20_000, voice: 1 },
      { startMs: 22_000, endMs: 22_700, voice: 0 },
    ]);
  });

  test("leaves a one-person track untouched without calling embed", () => {
    const singleBase = [{ startMs: 0, endMs: 10_000, voice: 0 }];
    let calls = 0;
    const singleRefined = refineTurnsWithSpans(
      singleBase,
      new Map([[0, print(1, 0, 0)]]),
      [{ startMs: 0, endMs: 10_000 }],
      () => {
        calls++;
        return print(0, 0, 1);
      },
    );
    expect(singleRefined).toEqual(singleBase);
    expect(calls).toBe(0);
  });

  test("does not fill gaps when base turns cover less than half of the spans", () => {
    const base = [{ startMs: 0, endMs: 1000, voice: 0 }];
    const spans = [
      { startMs: 0, endMs: 2000 },
      { startMs: 2000, endMs: 6000 },
    ];
    let calls = 0;
    const refined = refineTurnsWithSpans(base, prints, spans, () => {
      calls++;
      return print(0, 1, 0);
    });
    expect(refined).toEqual(base);
    expect(calls).toBe(0);
  });
});

describe("A long recording is clustered a window at a time (#138)", () => {
  // protects=the engine's clustering, whose memory grows with the square of the audio's length, sees at most one window: a long recording is cut into even windows, each window's segments are put back at its place, and each window's voices stay its own for the voiceprint join; fails_when=a window is longer than asked, the last one is a sliver, a segment keeps its window's time, or two windows share a voice number; no_claim=whether the join then finds the same person across windows, which eval/speakers measures.
  test("in even windows, each segment at its place, each window's voices its own", () => {
    const samples = new Float32Array(2.5 * SECOND_SAMPLES);
    const windows: number[] = [];
    const segments = segmentsByWindow(samples, 1, (window) => {
      windows.push(window.length);
      return [
        { start: 0.1, end: 0.3, speaker: 1 },
        { start: 0.4, end: 0.6, speaker: 0 },
      ];
    });
    expect(windows).toEqual([13_334, 13_334, 13_332]);
    expect(segments.map((segment) => segment.speaker)).toEqual([1, 0, 3, 2, 5, 4]);
    expect(segments[2]?.start).toBeCloseTo(13_334 / SECOND_SAMPLES + 0.1);
    expect(segments[4]?.end).toBeCloseTo((2 * 13_334) / SECOND_SAMPLES + 0.3);
  });

  // protects=a recording no longer than a window is clustered whole, as the evaluation measured it; fails_when=it is cut; no_claim=the engine's turns.
  test("a recording no longer than a window is clustered whole", () => {
    const windows: number[] = [];
    segmentsByWindow(new Float32Array(SECOND_SAMPLES), 1, (window) => {
      windows.push(window.length);
      return [];
    });
    expect(windows).toEqual([SECOND_SAMPLES]);
  });
});
