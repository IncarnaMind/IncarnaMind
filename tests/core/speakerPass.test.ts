import { readFileSync } from "node:fs";
import type { JSONContent } from "@tiptap/core";
import { describe, expect, test, vi } from "vitest";
import type { Core, SpeakerSeparator } from "../../src/core";
import { type Cue, readVtt } from "../../src/core/documents/formats/vtt";
import { labelled, speakerLabels } from "../../src/core/meetings/speakerPass";
import { speakerThreads } from "../../src/core/transcription/speakerModel";
import { clockTime } from "../../src/shared/clock";
import { lineKey, partsOf, speakerOf, splitsHold } from "../../src/shared/speakers";
import { createTempDataFolder } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";
import {
  fakeSeparator,
  recordedCall,
  savedCues,
  toldCues,
  transcribingCore,
  until,
} from "../helpers/transcription";

const SECOND = 1000;

const line = (startMs: number, speaker: string): Cue => ({
  startMs,
  endMs: startMs + 2 * SECOND,
  text: `Line at ${startMs / SECOND} s.`,
  speaker,
});

async function meetingOf(core: Core, meetingId: string) {
  const meeting = (await core.listMeetings()).find((each) => each.id === meetingId);
  if (!meeting) throw new Error(`No Meeting ${meetingId}`);
  return meeting;
}

describe("The labels the speaker pass gives (#138)", () => {
  // protects=DESIGN.md › Speakers: in a call the microphone stays "Me", several voices of the other side are "Speaker 1, 2…" in the order first heard, one stays "Them", and a room's are "Speaker n"; fails_when=a line takes a voice it overlaps less, "Me" changes, one voice is numbered, or the numbers follow the engine's; no_claim=the engine's own accuracy, which eval/speakers measures.
  test('in a call, several voices of the other side are numbered as first heard, one stays "Them", and in a room every voice is numbered', () => {
    const call = [line(0, "Me"), line(2000, "Them"), line(4000, "Them"), line(6000, "Them")];
    const turns = [
      { startMs: 1900, endMs: 4200, voice: 5 },
      { startMs: 4200, endMs: 6100, voice: 2 },
      { startMs: 6100, endMs: 8000, voice: 5 },
    ];
    expect(labelled(call, turns, true)?.map((cue) => cue.speaker)).toEqual([
      "Me",
      "Speaker 1",
      "Speaker 2",
      "Speaker 1",
    ]);
    expect(
      labelled(call, [{ startMs: 0, endMs: 8000, voice: 0 }], true)?.map((cue) => cue.speaker),
    ).toEqual(["Me", "Them", "Them", "Them"]);
    const room = [line(0, "Speaker ?"), line(2000, "Speaker ?")];
    expect(
      labelled(room, [{ startMs: 0, endMs: 4000, voice: 3 }], false)?.map((cue) => cue.speaker),
    ).toEqual(["Speaker 1", "Speaker 1"]);
  });

  test("a short interjection gets its own speaker when both voices cover the whole line", () => {
    const room = [0, 10_000, 12_000, 14_000].map((start) => line(start, "Speaker ?"));
    const turns = [
      { startMs: 0, endMs: 20_000, voice: 5 },
      { startMs: 9_000, endMs: 15_000, voice: 2 },
    ];
    expect(labelled(room, turns, false)?.map((cue) => cue.speaker)).toEqual([
      "Speaker 1",
      "Speaker 1",
      "Speaker 2",
      "Speaker 1",
    ]);
  });

  // protects=after the pass numbers voices in a call or room, an uncovered line never reads "Them" beside "Speaker 1, 2…" (#138) and never silently takes a neighboring speaker's label (#3708): it gets "Speaker ?" (while a one-voice call keeps "Them"); fails_when=an uncovered line in a numbered call reads "Them" or takes a nearby Speaker n, or an uncovered room line takes a nearby Speaker n.
  test('an uncovered line gets "Speaker ?" beside numbered voices (never "Them"), and keeps "Them" in a one-voice call', () => {
    const call = [
      line(0, "Me"),
      line(2000, "Them"),
      line(4000, "Them"),
      line(9000, "Them"),
      line(14_000, "Speaker 3"),
    ];
    const turns = [
      { startMs: 1900, endMs: 4100, voice: 5 },
      { startMs: 4100, endMs: 6100, voice: 2 },
      { startMs: 11_500, endMs: 12_000, voice: 5 },
    ];
    const numberedCall = labelled(call, turns, true)?.map((cue) => cue.speaker);
    expect(numberedCall).toEqual(["Me", "Speaker 1", "Speaker 2", "Speaker ?", "Speaker ?"]);
    expect(numberedCall).not.toContain("Them");
    expect(
      labelled(
        [line(0, "Me"), line(2000, "Them"), line(4000, "Them"), line(9000, "Them")],
        [{ startMs: 1900, endMs: 6100, voice: 5 }],
        true,
      )?.map((cue) => cue.speaker),
    ).toEqual(["Me", "Them", "Them", "Them"]);
    const room = [line(0, "Speaker ?"), line(2000, "Speaker ?"), line(7000, "Speaker ?")];
    expect(
      labelled(
        room,
        [
          { startMs: 0, endMs: 2000, voice: 1 },
          { startMs: 2000, endMs: 4000, voice: 0 },
        ],
        false,
      )?.map((cue) => cue.speaker),
    ).toEqual(["Speaker 1", "Speaker 2", "Speaker ?"]);
  });

  // protects=a pass that heard too little of the lines' speech changes nothing, so a broken or empty result never relabels a Transcript; fails_when=the lines are relabelled from a voice covering a fraction of them; no_claim=the threshold's best value, which #85's set tunes.
  test("when too little of the lines' speech has a voice, the labels stay", () => {
    const call = [line(0, "Them"), line(2000, "Them"), line(4000, "Them")];
    expect(labelled(call, [{ startMs: 0, endMs: 500, voice: 0 }], true)).toBeNull();
    expect(labelled(call, [], true)).toBeNull();
    const room = [line(0, "Speaker ?")];
    const first = { startMs: 100, endMs: 800, voice: 1 };
    const second = { startMs: 300, endMs: 900, voice: 2 };
    expect(speakerLabels(room, [second, first], false)).toBeNull();
    expect(
      speakerLabels(room, [second, first, { startMs: 1100, endMs: 1300, voice: 2 }], false),
    ).toMatchObject({ lines: { [lineKey(0, "Speaker ?")]: "Speaker 1" } });
  });

  // protects=the voices a cloud service numbered as they spoke are not final: the pass gives every line of the side it tells apart its voice, whatever the service called it, in a call and in a room, one voice heard on the other side is "Them" again, and the who's who is kept by the file's own labels, so a Citation of such a line follows; fails_when=a line keeps the service's voice where the pass heard another, a "Me" line changes, one voice stays two speakers, or the who's who is kept by the new label; no_claim=which of the two is right on real audio, which eval/speakers measures.
  test("lines a cloud service numbered take the pass's voices, in a call and in a room", () => {
    const call = [
      line(0, "Me"),
      line(2000, "Speaker 1"),
      line(4000, "Speaker 2"),
      line(6000, "Speaker 1"),
      line(8000, "Them"),
    ];
    const turns = [
      { startMs: 1900, endMs: 6100, voice: 4 },
      { startMs: 6100, endMs: 10_000, voice: 1 },
    ];
    expect(labelled(call, turns, true)?.map((cue) => cue.speaker)).toEqual([
      "Me",
      "Speaker 1",
      "Speaker 1",
      "Speaker 2",
      "Speaker 2",
    ]);
    expect(
      labelled(call, [{ startMs: 0, endMs: 10_000, voice: 0 }], true)?.map((cue) => cue.speaker),
    ).toEqual(["Me", "Them", "Them", "Them", "Them"]);
    const room = [line(0, "Speaker 1"), line(2000, "Speaker 2"), line(4000, "Speaker 1")];
    const heard = [
      { startMs: 0, endMs: 2000, voice: 7 },
      { startMs: 2000, endMs: 6000, voice: 3 },
    ];
    expect(labelled(room, heard, false)?.map((cue) => cue.speaker)).toEqual([
      "Speaker 1",
      "Speaker 2",
      "Speaker 2",
    ]);
    expect(speakerLabels(room, heard, false)).toEqual({
      labels: {},
      lines: { "4000 Speaker 1": "Speaker 2" },
    });
  });
});

describe("A speaker change inside a timed Transcript line", () => {
  test("keeps a word-supported handoff when consecutive voices cover equal parts of the first phrase", () => {
    const cue = {
      startMs: 10_000,
      endMs: 12_500,
      text: "This one. Another word.",
      speaker: "Speaker ?",
      words: [
        { at: 0, ms: 10_100 },
        { at: 5, ms: 10_450 },
        { at: 10, ms: 11_000 },
        { at: 18, ms: 11_300 },
      ],
    };
    const speakers = speakerLabels(
      [cue],
      [
        { startMs: 0, endMs: 10_500, voice: 0 },
        { startMs: 10_500, endMs: 13_000, voice: 1 },
      ],
      false,
    );
    const parts = partsOf(speakers, { ...cue, label: cue.speaker });
    expect(
      parts.map((part) => [part.text.trim(), speakerOf(speakers, part.startMs, part.label)]),
    ).toEqual([
      ["This one.", "Speaker 1"],
      ["Another word.", "Speaker 2"],
    ]);
  });

  test.each([
    {
      text: "Created equal. Thank you.",
      before: "Created equal.",
      after: "Thank you.",
      anchors: [0, 8, 15, 21],
    },
    {
      text: "已经签了。我们继续。",
      before: "已经签了。",
      after: "我们继续。",
      anchors: [2, 3, 5, 6],
    },
  ])("assigns each part of $text to the voice that said it", ({ text, before, after, anchors }) => {
    const cue = {
      startMs: 100,
      endMs: 3000,
      text,
      speaker: "Speaker ?",
      words: anchors.map((at, index) => ({ at, ms: [800, 1150, 1650, 1850][index] ?? 0 })),
    };
    const fileLine = { ...cue, label: cue.speaker };
    for (const [firstEnds, secondStarts] of [
      [1400, 1550],
      [1550, 1400],
    ] as const) {
      const speakers = speakerLabels(
        [cue],
        [
          { startMs: 100, endMs: firstEnds, voice: 3 },
          { startMs: secondStarts, endMs: 3000, voice: 4 },
        ],
        false,
      );
      if (!speakers) throw new Error("No speaker labels");
      expect(splitsHold(speakers, [fileLine])).toBe(true);
      expect(
        partsOf(speakers, fileLine).map((part) => [
          part.text,
          speakerOf(speakers, part.startMs, part.label),
        ]),
      ).toEqual([
        [before, "Speaker 1"],
        [after, "Speaker 2"],
      ]);
    }

    const overlapping = speakerLabels(
      [cue],
      [
        { startMs: 100, endMs: 1800, voice: 3 },
        { startMs: 1550, endMs: 3000, voice: 4 },
      ],
      false,
    );
    expect(partsOf(overlapping, fileLine).map((part) => part.text)).toEqual([text]);
  });

  test("snaps a word-aligned cut to a sentence end one word away when overlap pulls the change point inside the final word", () => {
    const english: Cue = {
      startMs: 574,
      endMs: 12_908,
      text: "All men are created equal. Thank you. Our next meeting is on Thursday morning.",
      speaker: "Speaker ?",
      words: [
        { at: 8, ms: 6040 },
        { at: 12, ms: 6200 },
        { at: 20, ms: 6720 },
        { at: 27, ms: 7160 },
        { at: 33, ms: 7280 },
      ],
    };
    const englishTurns = [
      { startMs: 574, endMs: 6574, voice: 0 },
      { startMs: 6574, endMs: 12_908, voice: 1 },
    ];
    const englishSpeakers = speakerLabels([english], englishTurns, false);
    if (!englishSpeakers) throw new Error("No speaker labels");
    const englishLine = { ...english, label: "Speaker ?" };
    expect(splitsHold(englishSpeakers, [englishLine])).toBe(true);
    expect(
      partsOf(englishSpeakers, englishLine).map((part) => [
        part.text,
        speakerOf(englishSpeakers, part.startMs, part.label),
      ]),
    ).toEqual([
      ["All men are created equal.", "Speaker 1"],
      ["Thank you. Our next meeting is on Thursday morning.", "Speaker 2"],
    ]);

    const chinese: Cue = {
      startMs: 0,
      endMs: 6000,
      text: "就是要做这个事情。大家共同努力。",
      speaker: "Speaker ?",
      words: [
        { at: 5, ms: 2100 },
        { at: 6, ms: 2300 },
        { at: 7, ms: 2550 },
        { at: 9, ms: 2950 },
      ],
    };
    const chineseSpeakers = speakerLabels(
      [chinese],
      [
        { startMs: 0, endMs: 2500, voice: 0 },
        { startMs: 2500, endMs: 6000, voice: 1 },
      ],
      false,
    );
    if (!chineseSpeakers) throw new Error("No speaker labels");
    const chineseLine = { ...chinese, label: "Speaker ?" };
    expect(
      partsOf(chineseSpeakers, chineseLine).map((part) => [
        part.text,
        speakerOf(chineseSpeakers, part.startMs, part.label),
      ]),
    ).toEqual([
      ["就是要做这个事情。", "Speaker 1"],
      ["大家共同努力。", "Speaker 2"],
    ]);

    // A sentence end one word earlier (boundary lands one word into the new sentence) also snaps back.
    const lateBoundary: Cue = {
      startMs: 0,
      endMs: 6000,
      text: "It is ringing. Yeah. So you know where it is.",
      speaker: "Speaker ?",
      words: [
        { at: 15, ms: 2000 },
        { at: 21, ms: 2450 },
        { at: 24, ms: 2620 },
        { at: 28, ms: 2900 },
      ],
    };
    const lateSpeakers = speakerLabels(
      [lateBoundary],
      [
        { startMs: 0, endMs: 2550, voice: 0 },
        { startMs: 2550, endMs: 6000, voice: 1 },
      ],
      false,
    );
    if (!lateSpeakers) throw new Error("No speaker labels");
    const lateLine = { ...lateBoundary, label: "Speaker ?" };
    expect(
      partsOf(lateSpeakers, lateLine).map((part) => [
        part.text,
        speakerOf(lateSpeakers, part.startMs, part.label),
      ]),
    ).toEqual([
      ["It is ringing. Yeah.", "Speaker 1"],
      ["So you know where it is.", "Speaker 2"],
    ]);
  });

  test("a later voice cannot take a part whose word timings support an earlier voice", () => {
    const text = "Alpha left. Bravo goes on. Charlie speaks.";
    const cue = {
      startMs: 0,
      endMs: 2000,
      text,
      speaker: "Speaker ?",
      words: [
        { at: 0, ms: 400 },
        { at: 6, ms: 580 },
        { at: 12, ms: 900 },
        { at: 18, ms: 1020 },
        { at: 23, ms: 1150 },
        { at: 27, ms: 1800 },
        { at: 35, ms: 1900 },
      ],
    };
    const speakers = speakerLabels(
      [cue],
      [
        { startMs: 0, endMs: 800, voice: 0 },
        { startMs: 600, endMs: 1450, voice: 1 },
        { startMs: 1200, endMs: 2000, voice: 2 },
      ],
      false,
    );
    expect(partsOf(speakers, { ...cue, label: cue.speaker }).map((part) => part.text)).toEqual([
      text,
    ]);
  });

  test("a clear handoff followed by an unaligned handoff leaves the line intact", () => {
    const cue = {
      startMs: 100,
      endMs: 4300,
      text: "Created equal. Thank you. And welcome.",
      speaker: "Speaker ?",
      words: [
        { at: 0, ms: 800 },
        { at: 8, ms: 1150 },
        { at: 15, ms: 1650 },
        { at: 21, ms: 1850 },
      ],
    };
    const speakers = speakerLabels(
      [cue],
      [
        { startMs: 100, endMs: 1400, voice: 3 },
        { startMs: 1550, endMs: 3000, voice: 4 },
        { startMs: 3200, endMs: 4300, voice: 3 },
      ],
      false,
    );
    expect(speakers?.splits).toBeUndefined();
  });

  test("an untimed line with no punctuation mark near the change point, an empty-text line, or a part under 1.5 s or 4 characters stays whole", () => {
    const shortCue = {
      startMs: 100,
      endMs: 3000,
      text: "This one. Another word.",
      speaker: "Them",
    };
    const shortTurns = [
      { startMs: 100, endMs: 1400, voice: 3 },
      { startMs: 1550, endMs: 3000, voice: 4 },
    ];
    for (const words of [
      [],
      [
        { at: 0, ms: 950 },
        { at: 5, ms: 1200 },
        { at: 11, ms: 1650 },
        { at: 18, ms: 1950 },
      ],
    ]) {
      const speakers = speakerLabels([{ ...shortCue, words }], shortTurns, true);
      expect(speakers?.splits).toBeUndefined();
      expect(
        partsOf(speakers, { ...shortCue, label: shortCue.speaker }).map((part) => part.text),
      ).toEqual([shortCue.text]);
    }

    const longTurns = [
      { startMs: 0, endMs: 4000, voice: 1 },
      { startMs: 4000, endMs: 8000, voice: 2 },
    ];
    for (const text of [
      "This speaker keeps talking with no punctuation break anywhere near the middle",
      "Hi. This second speaker takes almost the entire rest of the eight second turn",
      "",
    ]) {
      const cue = { startMs: 0, endMs: 8000, text, speaker: "Speaker ?" };
      const speakers = speakerLabels([cue], longTurns, false);
      expect(speakers?.splits).toBeUndefined();
    }
  });

  test.each([
    {
      language: "Chinese",
      text: "我们先把会议场地定在东三环附近，大家交通方便一些。另外预算控制在一万以内。",
      before: "我们先把会议场地定在东三环附近，大家交通方便一些。",
      after: "另外预算控制在一万以内。",
      turns: [
        { startMs: 0, endMs: 5200, voice: 1 },
        { startMs: 5200, endMs: 8000, voice: 2 },
      ],
      sparseWords: [
        { at: 0, ms: 200 },
        { at: 25, ms: 5400 },
      ],
    },
    {
      language: "English",
      text: "We can book the conference room near the station. Everyone gets there on time.",
      before: "We can book the conference room near the station.",
      after: "Everyone gets there on time.",
      turns: [
        { startMs: 0, endMs: 5000, voice: 1 },
        { startMs: 5000, endMs: 8000, voice: 2 },
      ],
      sparseWords: [
        { at: 0, ms: 150 },
        { at: 50, ms: 5150 },
      ],
    },
  ])(
    "falls back to a clause or sentence punctuation mark within 1.5 s in $language when word timings are sparse or missing",
    ({ text, before, after, turns, sparseWords }) => {
      for (const words of [undefined, sparseWords]) {
        const cue: Cue = {
          startMs: 0,
          endMs: 8000,
          text,
          speaker: "Speaker ?",
          ...(words && { words }),
        };
        const fileLine = { ...cue, label: "Speaker ?" };
        const speakers = speakerLabels([cue], turns, false);
        if (!speakers) throw new Error("No speaker labels");
        expect(splitsHold(speakers, [fileLine])).toBe(true);
        expect(
          partsOf(speakers, fileLine).map((part) => [
            part.text,
            speakerOf(speakers, part.startMs, part.label),
          ]),
        ).toEqual([
          [before, "Speaker 1"],
          [after, "Speaker 2"],
        ]);
      }
    },
  );

  test("Citations into a punctuation-snapped split line resolve to each part's speaker and time, and one Undo restores the unsplit line with its speaker", {
    timeout: 60_000,
  }, async () => {
    const text = "我们先把会议场地定在东三环附近，大家交通方便一些。另外预算控制在一万以内。";
    const separator: SpeakerSeparator = {
      async separate({ spans }) {
        const first = spans?.[0];
        if (!first) return [];
        const splitAt = Math.round(first.startMs + (first.endMs - first.startMs) * 0.65);
        return [
          { startMs: first.startMs, endMs: splitAt, voice: 0 },
          { startMs: splitAt, endMs: first.endMs, voice: 1 },
        ];
      },
    };
    const started = await transcribingCore(await createTempDataFolder(), {
      engine: { lines: [text], maxSpeechMs: 8000 },
      capture: { system: "denied" },
      speakerSeparator: separator,
    });
    const { core } = started;
    try {
      const meeting = await core.createMeeting();
      await core.startMeeting({ meetingId: meeting.id });
      started.record(8000, ["microphone"]);
      await core.stopMeeting(meeting.id);
      await toldCues(core, meeting.id);
      const cues = await savedCues(core, meeting.id);
      const documentId = (await meetingOf(core, meeting.id)).transcript?.documentId;
      const transcript = (await core.listDocuments()).find((each) => each.id === documentId);
      if (!transcript) throw new Error("No Transcript");
      const cue = cues[0];
      if (!cue?.speaker) throw new Error("No saved cue");
      const fileLine = {
        startMs: cue.startMs,
        endMs: cue.endMs,
        text: cue.text,
        label: cue.speaker,
      };
      const parts = partsOf(transcript.speakers, fileLine);
      expect(
        parts.map((part) => [part.text, speakerOf(transcript.speakers, part.startMs, part.label)]),
      ).toEqual([
        ["我们先把会议场地定在东三环附近，大家交通方便一些。", "Speaker 1"],
        ["另外预算控制在一万以内。", "Speaker 2"],
      ]);
      const [first, second] = parts;
      if (!first || !second) throw new Error("Expected two split parts");

      const mind = await core.createMind({ title: "Split citations" });
      const client = await connectToMind(core, mind.id);
      const citation = (quote: string): JSONContent => ({
        type: "citation",
        attrs: {
          passageId: "passage-1",
          documentId: transcript.id,
          documentName: transcript.name,
          contentHash: transcript.contentHash,
          location: { kind: "time", from: cue.startMs, to: cue.endMs, speaker: cue.speaker },
          quote,
          check: "found",
        },
      });
      writeMind(client, [
        { type: "paragraph", content: [{ type: "text", text: "First " }, citation(first.text)] },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Second " }, citation(second.text)],
        },
      ]);
      await client.settled();
      await core.closeMind(mind.id);
      const exported = async () =>
        new TextDecoder().decode((await core.exportMind(mind.id, { format: "markdown" })).data);
      const withSplit = await exported();
      expect(withSplit).toContain(`Speaker 1 · ${clockTime(cue.startMs)}`);
      expect(withSplit).toContain(`Speaker 2 · ${clockTime(second.startMs)}`);

      await core.setTranscriptSpeakers({
        documentId: transcript.id,
        speakers: { labels: {}, lines: {} },
      });
      const afterUndo = (await core.listDocuments()).find((each) => each.id === transcript.id);
      expect(partsOf(afterUndo?.speakers, fileLine)).toEqual([
        {
          startMs: cue.startMs,
          endMs: cue.endMs,
          at: 0,
          text: cue.text,
          label: cue.speaker,
          lineMs: cue.startMs,
        },
      ]);
      expect(speakerOf(afterUndo?.speakers, cue.startMs, cue.speaker)).toBe("Speaker ?");
      const withoutSplit = await exported();
      expect(withoutSplit).not.toContain(clockTime(second.startMs));
    } finally {
      core.close();
    }
  });
});

describe("The speaker pass after the call (#138)", { timeout: 60_000 }, () => {
  // protects=after Stop the Transcript is saved with the labels of where lines came from at once, then the pass gives the other side's lines their voices in its who's who, its file and version untouched (#2839), and the Meeting says it is separating until then; fails_when=the save waits for the pass, "Me" lines change, the file is rewritten, a version is made, or separating never ends; no_claim=the real engine, which the eval and the native import test cover.
  test("in a call, the other side's voices become Speaker 1 and 2 after the save, and the User's lines stay \"Me\"", async () => {
    const dataDir = await createTempDataFolder();
    let release = () => {};
    const holds = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { separator, requests } = fakeSeparator({ holds });
    const { core, meeting } = await recordedCall(dataDir, { speakerSeparator: separator });

    const saved = await until(core, meeting.id, (transcript) => transcript.state === "saved");
    expect(saved.separating).toBe(true);
    const file = readFileSync(saved.savedPath as string, "utf8");
    const before = readVtt(file).cues;
    expect(new Set(before.map((cue) => cue.speaker))).toEqual(new Set(["Me", "Them"]));
    // The pass starts once the finished text is indexed, passing only the separated side's cue spans.
    await vi.waitFor(() => expect(requests[0]?.parts.length).toBeGreaterThan(0), {
      timeout: 10_000,
    });
    expect(requests[0]?.spans).toEqual(
      before
        .filter((cue) => cue.speaker !== null && cue.speaker !== "Me")
        .map(({ startMs, endMs }) => ({ startMs, endMs })),
    );
    const version = (await core.listDocuments()).find(
      (each) => each.id === saved.documentId,
    )?.contentHash;

    release();
    const cues = await toldCues(core, meeting.id);
    expect(cues.map((cue) => cue.text)).toEqual(before.map((cue) => cue.text));
    expect(readFileSync(saved.savedPath as string, "utf8")).toBe(file);
    expect(
      (await core.listDocuments()).find((each) => each.id === saved.documentId)?.contentHash,
    ).toBe(version);
    expect(
      cues
        .filter((cue) => before[cues.indexOf(cue)]?.speaker === "Me")
        .every((cue) => cue.speaker === "Me"),
    ).toBe(true);
    const theirs = cues.filter((cue) => cue.speaker !== "Me");
    expect(new Set(theirs.map((cue) => cue.speaker))).toEqual(new Set(["Speaker 1", "Speaker 2"]));
    // The fake hears voice 0 in the first ten seconds, voice 1 in the next.
    expect(theirs.find((cue) => cue.startMs < 10 * SECOND)?.speaker).toBe("Speaker 1");
    expect(
      theirs.find((cue) => cue.startMs >= 10 * SECOND && cue.endMs <= 20 * SECOND)?.speaker,
    ).toBe("Speaker 2");
    core.close();
  });

  // protects=a call's Note deleted while its speakers are told apart gets who spoke each line when it is back, and a who's who the User set before then is kept, never written over by the pass (#2839, #1253); fails_when=the pass's result is lost while the Note is in Recently deleted, or replaces the User's names; no_claim=a pass that fails, which the tests below cover.
  test("a Note deleted during the pass gets its speakers back with it, and the User's own who's who stays", async () => {
    for (const named of [false, true]) {
      let release = () => {};
      const holds = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { separator: told } = fakeSeparator({ holds });
      let answered = false;
      const separator: SpeakerSeparator = {
        async separate(request) {
          const turns = await told.separate(request);
          answered = true;
          return turns;
        },
      };
      const { core, meeting } = await recordedCall(await createTempDataFolder(), {
        speakerSeparator: separator,
      });
      const saved = await until(
        core,
        meeting.id,
        (transcript) => transcript.state === "saved" && transcript.separating,
      );
      const theirs = { labels: { Them: "Dana" }, lines: {} };
      if (named) {
        await core.setTranscriptSpeakers({
          documentId: saved.documentId as string,
          speakers: theirs,
        });
      }
      await core.deleteMind(meeting.mindId);
      release();
      await vi.waitFor(() => expect(answered).toBe(true));
      // The pass ends in the promise turns after its answer: the next task sees it ended.
      await new Promise((resolve) => setTimeout(resolve, 0));
      await core.restore([{ kind: "mind", id: meeting.mindId }], { reopen: true });
      const cues = await toldCues(core, meeting.id);
      const document = (await core.listDocuments()).find((each) => each.id === saved.documentId);
      if (named) {
        expect(document?.speakers).toEqual(theirs);
        expect(new Set(cues.map((cue) => cue.speaker))).toEqual(new Set(["Me", "Them"]));
      } else {
        expect(new Set(cues.map((cue) => cue.speaker))).toEqual(
          new Set(["Me", "Speaker 1", "Speaker 2"]),
        );
      }
      core.close();
    }
  });

  // protects=the pass says who's who changed only when it wrote it: once for a pass that gives lines to Speakers, never for one that renames no one, and never when the User's own who's who, set while the Note was in Recently deleted, kept the pass's result out (#2839); fails_when=an event says who's who changed when nothing was written, or none comes after a write; no_claim=the event's listeners in the window.
  test.each([
    ["gives lines to Speakers", undefined, false, 1],
    ["renames no one", () => 0, false, 0],
    ["meets the User's own who's who", undefined, true, 0],
  ] as const)(
    "a pass that %s says who's who changed only when it wrote it",
    async (_, voiceOf, named, events) => {
      let release = () => {};
      const holds = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { separator: told } = fakeSeparator({ holds, ...(voiceOf && { voiceOf }) });
      let answered = false;
      const separator: SpeakerSeparator = {
        async separate(request) {
          const turns = await told.separate(request);
          answered = true;
          return turns;
        },
      };
      const { core, meeting } = await recordedCall(await createTempDataFolder(), {
        speakerSeparator: separator,
      });
      const saved = await until(
        core,
        meeting.id,
        (transcript) => transcript.state === "saved" && transcript.separating,
      );
      const theirs = { labels: { Them: "Dana" }, lines: {} };
      if (named) {
        await core.setTranscriptSpeakers({
          documentId: saved.documentId as string,
          speakers: theirs,
        });
        await core.deleteMind(meeting.mindId);
      }
      const changed: string[] = [];
      core.on("documents.speakersChanged", (documents) => {
        for (const document of documents) changed.push(document.id);
      });
      release();
      await vi.waitFor(() => expect(answered).toBe(true));
      // The pass ends in the promise turns after its answer: the next task sees it ended.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (named) await core.restore([{ kind: "mind", id: meeting.mindId }], { reopen: true });
      await toldCues(core, meeting.id);
      expect(changed).toEqual(Array.from({ length: events }, () => saved.documentId));
      const document = (await core.listDocuments()).find((each) => each.id === saved.documentId);
      if (named) expect(document?.speakers).toEqual(theirs);
      core.close();
    },
  );

  // protects=one voice on the other side keeps "Them", in a call; fails_when=it becomes "Speaker 1"; no_claim=a real recording's one voice, which the eval covers.
  test('with one voice on the other side, its lines stay "Them"', async () => {
    const dataDir = await createTempDataFolder();
    const { separator } = fakeSeparator({ voiceOf: () => 0 });
    const { core, meeting } = await recordedCall(dataDir, { speakerSeparator: separator });
    const cues = await toldCues(core, meeting.id);
    expect(new Set(cues.map((cue) => cue.speaker))).toEqual(new Set(["Me", "Them"]));
    core.close();
  });

  // protects=in a room the pass numbers every voice, and when it fails the room's lines stay "Speaker ?" and the Transcript says its speakers couldn't be told apart; fails_when=a failure leaves the Meeting separating, says nothing, changes a label, or loses a line; no_claim=why the engine failed, which only the log says.
  test('in a room the voices are numbered, and a pass that fails leaves "Speaker ?"', async () => {
    const room = fakeSeparator();
    const told = await recordedCall(
      await createTempDataFolder(),
      { speakerSeparator: room.separator, capture: { system: "denied" } },
      ["microphone"],
    );
    const cues = await toldCues(told.core, told.meeting.id);
    expect(new Set(cues.map((cue) => cue.speaker))).toEqual(new Set(["Speaker 1", "Speaker 2"]));
    expect(room.requests[0]?.parts.every((part) => part.path.includes("microphone"))).toBe(true);
    expect(room.requests[0]?.spans).toEqual(cues.map(({ startMs, endMs }) => ({ startMs, endMs })));
    told.core.close();

    const failing = fakeSeparator({ fails: "The model couldn't load." });
    const kept = await recordedCall(
      await createTempDataFolder(),
      { speakerSeparator: failing.separator, capture: { system: "denied" } },
      ["microphone"],
    );
    const unchanged = await toldCues(kept.core, kept.meeting.id);
    expect(unchanged.length).toBeGreaterThan(0);
    expect(new Set(unchanged.map((cue) => cue.speaker))).toEqual(new Set(["Speaker ?"]));
    expect((await meetingOf(kept.core, kept.meeting.id)).transcript?.problem?.kind).toBe(
      "speakers",
    );
    kept.core.close();
  });

  test("Stop keeps the saved room lines when simultaneous voices leave most speech uncovered", async () => {
    const separator: SpeakerSeparator = {
      async separate({ parts }) {
        return parts.flatMap(({ offsetMs }) =>
          Array.from({ length: 100 }, (_, i) => offsetMs + i * 100).flatMap((startMs) => [
            { startMs, endMs: startMs + 35, voice: 0 },
            { startMs, endMs: startMs + 35, voice: 1 },
          ]),
        );
      },
    };
    const { core, meeting } = await recordedCall(
      await createTempDataFolder(),
      { speakerSeparator: separator, capture: { system: "denied" } },
      ["microphone"],
    );
    try {
      const saved = await savedCues(core, meeting.id);
      expect(new Set(saved.map((cue) => cue.speaker))).toEqual(new Set(["Speaker ?"]));
      expect(await toldCues(core, meeting.id)).toEqual(saved);
    } finally {
      core.close();
    }
  });

  // protects=after a failed pass, Try again runs it again while the audio is kept, and its labels replace the old ones; once the audio is deleted, nothing offers it; fails_when=Try again does nothing, the problem stays after a pass that worked, or it is offered with no audio left; no_claim=why the first pass failed.
  test("Try again runs a failed pass again while the audio is kept", async () => {
    const working = fakeSeparator();
    let failed = 0;
    const separator: SpeakerSeparator = {
      separate: (request) =>
        failed++ === 0
          ? Promise.reject(new Error("The speaker process stopped."))
          : working.separator.separate(request),
    };
    const { core, meeting } = await recordedCall(await createTempDataFolder(), {
      speakerSeparator: separator,
    });
    await until(core, meeting.id, (transcript) => transcript.problem?.kind === "speakers");
    await core.retryTranscript(meeting.id);
    const cues = await toldCues(core, meeting.id);
    expect(new Set(cues.map((cue) => cue.speaker))).toEqual(
      new Set(["Me", "Speaker 1", "Speaker 2"]),
    );
    expect((await meetingOf(core, meeting.id)).transcript?.problem).toBeNull();
    core.close();

    const gone = await recordedCall(await createTempDataFolder(), {
      speakerSeparator: fakeSeparator({ fails: "The speaker process stopped." }).separator,
    });
    await until(
      gone.core,
      gone.meeting.id,
      (transcript) => transcript.problem?.kind === "speakers",
    );
    await gone.core.deleteMeetingAudio(gone.meeting.id);
    expect((await meetingOf(gone.core, gone.meeting.id)).transcript?.problem).toBeNull();
    gone.core.close();
  });

  // protects=with the speaker models missing (their download failing), the pass gives up, the labels stay, the Meeting stops separating and says its speakers couldn't be told apart; fails_when=it hangs, says nothing, or relabels with no model; no_claim=a download that comes back later, which the next Meeting's start retries.
  test("with the speaker models missing, the labels stay", async () => {
    const { separator, requests } = fakeSeparator();
    const missing = await transcribingCore(await createTempDataFolder(), {
      speakerSeparator: separator,
      speakerModelSource: {
        segmentation: {
          baseUrl: "http://127.0.0.1:9/",
          files: [{ path: "model.int8.onnx", size: 10, sha256: "0".repeat(64) }],
        },
        embedding: { baseUrl: "http://127.0.0.1:9/", files: [] },
      },
    });
    const meeting = await missing.core.createMeeting();
    await missing.core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    missing.record(25 * SECOND);
    await until(missing.core, meeting.id, (transcript) => transcript.lines >= 8);
    await missing.core.stopMeeting(meeting.id);
    const cues = await toldCues(missing.core, meeting.id);
    expect(new Set(cues.map((cue) => cue.speaker))).toEqual(new Set(["Me", "Them"]));
    expect(requests).toHaveLength(0);
    expect((await meetingOf(missing.core, meeting.id)).transcript?.problem?.kind).toBe("speakers");
    missing.core.close();
  });

  // protects=a quit during the pass leaves the saved Transcript as it was, and the next start runs the pass again while the audio is kept; with the audio deleted meanwhile, the labels stay; fails_when=the restart never relabels, relabels with no audio, or the quit loses the Transcript; no_claim=a crash of the speaker process itself, which rejects like any failure.
  test("a quit during the pass runs it again at the next start, while the audio is kept", async () => {
    const dataDir = await createTempDataFolder();
    const hung = fakeSeparator({ holds: new Promise(() => {}) });
    const first = await recordedCall(dataDir, { speakerSeparator: hung.separator });
    const saved = await until(
      first.core,
      first.meeting.id,
      (transcript) => transcript.state === "saved" && transcript.separating,
    );
    first.core.close();
    expect(
      new Set(
        readVtt(readFileSync(saved.savedPath as string, "utf8")).cues.map((cue) => cue.speaker),
      ),
    ).toEqual(new Set(["Me", "Them"]));

    const again = fakeSeparator();
    const second = await transcribingCore(dataDir, { speakerSeparator: again.separator });
    const cues = await toldCues(second.core, first.meeting.id);
    expect(again.requests).toHaveLength(1);
    expect(new Set(cues.map((cue) => cue.speaker))).toEqual(
      new Set(["Me", "Speaker 1", "Speaker 2"]),
    );
    second.core.close();

    const gone = await createTempDataFolder();
    const cut = await recordedCall(gone, {
      speakerSeparator: fakeSeparator({ holds: new Promise(() => {}) }).separator,
    });
    await until(
      cut.core,
      cut.meeting.id,
      (transcript) => transcript.state === "saved" && transcript.separating,
    );
    await cut.core.deleteMeetingAudio(cut.meeting.id);
    cut.core.close();
    const later = fakeSeparator();
    const third = await transcribingCore(gone, { speakerSeparator: later.separator });
    const kept = await toldCues(third.core, cut.meeting.id);
    expect(later.requests).toHaveLength(0);
    expect(new Set(kept.map((cue) => cue.speaker))).toEqual(new Set(["Me", "Them"]));
    third.core.close();
  });

  // protects=the speaker pass uses 4 threads only on an 8+-core computer that is neither recording nor on battery, and 2 everywhere else (#687); fails_when=a smaller computer, a battery-powered one or a queued pass during another recording uses 4 threads, or an idle plugged-in 8+-core computer stays at 2.
  test("speakerThreads uses 4 threads only on 8+ cores when not recording or on battery", () => {
    expect(speakerThreads({})).toBe(2);
    expect(speakerThreads({ cores: 1 })).toBe(2);
    expect(speakerThreads({ cores: 4 })).toBe(2);
    expect(speakerThreads({ cores: 7 })).toBe(2);
    expect(speakerThreads({ cores: 8 })).toBe(4);
    expect(speakerThreads({ cores: 12 })).toBe(4);
    expect(speakerThreads({ cores: 8, onBattery: false, recording: false })).toBe(4);
    expect(speakerThreads({ cores: 12, onBattery: true })).toBe(2);
    expect(speakerThreads({ cores: 12, recording: true })).toBe(2);
    expect(speakerThreads({ cores: 12, recording: true, onBattery: true })).toBe(2);
  });

  test("the speaker pass chooses 4 threads on 8+ cores plugged in, and 2 on fewer cores, on battery, or while another Meeting records", async () => {
    const fast = fakeSeparator();
    const plugged = await recordedCall(await createTempDataFolder(), {
      speakerSeparator: fast.separator,
      adapters: { cores: 8, onBattery: () => false },
    });
    await toldCues(plugged.core, plugged.meeting.id);
    expect(fast.requests).toHaveLength(1);
    expect(fast.requests[0]?.model.threads).toBe(4);
    plugged.core.close();

    const small = fakeSeparator();
    const fourCore = await recordedCall(await createTempDataFolder(), {
      speakerSeparator: small.separator,
      adapters: { cores: 4, onBattery: () => false },
    });
    await toldCues(fourCore.core, fourCore.meeting.id);
    expect(small.requests[0]?.model.threads).toBe(2);
    fourCore.core.close();

    let battery = true;
    const portable = fakeSeparator();
    const unplugged = await recordedCall(await createTempDataFolder(), {
      speakerSeparator: portable.separator,
      adapters: { cores: 12, onBattery: () => battery },
    });
    await toldCues(unplugged.core, unplugged.meeting.id);
    expect(portable.requests[0]?.model.threads).toBe(2);
    unplugged.core.close();

    // A queued pass that starts while another Meeting is recording stays at 2 threads.
    const firstPass = Promise.withResolvers<void>();
    let calls = 0;
    const seenThreads: number[] = [];
    const queuedSeparator: SpeakerSeparator = {
      async separate(request) {
        calls++;
        seenThreads.push(request.model.threads);
        if (calls === 1) await firstPass.promise;
        return request.parts.map((part, index) => ({
          startMs: part.offsetMs,
          endMs: part.offsetMs + 10_000,
          voice: index % 2,
        }));
      },
    };
    battery = false;
    const shared = await transcribingCore(await createTempDataFolder(), {
      speakerSeparator: queuedSeparator,
      adapters: { cores: 12, onBattery: () => battery },
    });
    const first = await shared.core.createMeeting();
    await shared.core.startMeeting({ meetingId: first.id, systemAudio: true });
    shared.record(25 * SECOND);
    await until(shared.core, first.id, (transcript) => transcript.lines >= 8);
    await shared.core.stopMeeting(first.id);
    await vi.waitFor(() => expect(seenThreads).toHaveLength(1));
    expect(seenThreads[0]).toBe(4);

    const second = await shared.core.createMeeting();
    await shared.core.startMeeting({ meetingId: second.id, systemAudio: true });
    shared.record(25 * SECOND);
    await until(shared.core, second.id, (transcript) => transcript.lines >= 8);
    await shared.core.stopMeeting(second.id);
    await until(shared.core, second.id, (transcript) => transcript.state === "saved");

    const third = await shared.core.createMeeting();
    await shared.core.startMeeting({ meetingId: third.id, systemAudio: true });
    firstPass.resolve();
    await toldCues(shared.core, second.id);
    expect(seenThreads).toEqual([4, 2]);
    await shared.core.stopMeeting(third.id);
    shared.core.close();
  });
});
