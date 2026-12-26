import { describe, expect, test } from "vitest";
import type { CitationLocation } from "../../src/core";
import { saidBetween, withCueMarks } from "../../src/core/answers/cueMarks";
import { extractUnits } from "../../src/core/documents/formats";
import {
  listedGaps,
  readVtt,
  transcriptUnits,
  writeVtt,
} from "../../src/core/documents/formats/vtt";
import { badgeMessage, citationSource, citedLocation } from "../../src/shared/citations";
import { clockTime, parseClockTime } from "../../src/shared/clock";
import { type MessageKey, type MessageParams, translate } from "../../src/shared/i18n";
import {
  formatLocation,
  locationOf,
  parseLocation,
  parseRequestedLocation,
  quoteInUnits,
  resolveRequested,
} from "../../src/shared/locations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

const FILE = `WEBVTT - Steering committee

NOTE
Written by hand.

1
00:00:40.000 --> 00:00:44.500 align:start
<v Dana>So the launch moves to the eighteenth
of November &amp; the review &lt;slips&gt;.</v>

NOTE gap 00:12:07.000 to 00:12:19.000 restarted

00:12:20.000 --> 00:12:25.000
Two weeks. Can the contingency cover it?

STYLE
::cue { color: white }

01:02:03.450 --> 01:02:05.000
发布日期推迟到十一月十八日。
`;

const en = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate("en", key, params);

describe("Transcripts as WebVTT", () => {
  test("cues are read with their times and speakers, notes and styles left out, gaps kept", () => {
    expect(readVtt(FILE)).toEqual({
      cues: [
        {
          startMs: 40_000,
          endMs: 44_500,
          text: "So the launch moves to the eighteenth of November & the review <slips>.",
          speaker: "Dana",
        },
        {
          startMs: 740_000,
          endMs: 745_000,
          text: "Two weeks. Can the contingency cover it?",
          speaker: null,
        },
        {
          startMs: 3_723_450,
          endMs: 3_725_000,
          text: "发布日期推迟到十一月十八日。",
          speaker: null,
        },
      ],
      gaps: [{ fromMs: 727_000, toMs: 739_000, reason: "restarted" }],
    });
  });

  test("what is written reads back the same, with what WebVTT can't hold escaped", () => {
    const transcript = {
      cues: [
        { startMs: 0, endMs: 1500, text: "A --> B & <c>", speaker: "Speaker 1" },
        { startMs: 2000, endMs: 3000, text: "第二句。", speaker: null },
      ],
      gaps: [{ fromMs: 1500, toMs: 2000, reason: "lost" as const }],
    };
    const written = writeVtt(transcript);
    expect(written).toBe(
      "WEBVTT\n\n00:00:00.000 --> 00:00:01.500\n<v Speaker 1>A --&gt; B &amp; &lt;c&gt;\n\n" +
        "NOTE gap 00:00:01.500 to 00:00:02.000 lost\n\n00:00:02.000 --> 00:00:03.000\n第二句。\n",
    );
    expect(readVtt(written)).toEqual(transcript);
    const ampersand = {
      cues: [{ startMs: 0, endMs: 900, text: "Yes.", speaker: "R&D" }],
      gaps: [],
    };
    expect(writeVtt(ampersand)).toContain("<v R&amp;D>Yes.");
    expect(readVtt(writeVtt(ampersand))).toEqual(ampersand);
  });

  test("a stretch the User paused their microphone is a gap that reads back, and no Unit holds it", async () => {
    const transcript = {
      cues: [
        { startMs: 1000, endMs: 2500, text: "Before.", speaker: "Me" },
        { startMs: 4000, endMs: 5000, text: "The other side goes on.", speaker: "Them" },
        { startMs: 12_000, endMs: 13_000, text: "After.", speaker: "Me" },
      ],
      gaps: [{ fromMs: 3000, toMs: 11_000, reason: "muted" as const }],
    };
    const written = writeVtt(transcript);
    expect(written).toContain("NOTE gap 00:00:03.000 to 00:00:11.000 muted\n");
    expect(readVtt(written)).toEqual(transcript);
    const [unit] = await extractUnits("transcript", new TextEncoder().encode(written));
    expect(unit?.text).not.toContain("muted");
    expect(unit?.text.split("\n")).toEqual(["Before.", "The other side goes on.", "After."]);
  });

  // protects=a Transcript lists a gap of a second or more, and a point in time, but not a stretch under a second, and a gap with no audio captured reads back as such; fails_when=a 0 s or 400 ms gap is listed, or the reason is lost on the way through the file; no_claim=how the gap is worded, which the views carry.
  test("a stretch under a second isn't listed, and the reason no audio was recorded is kept", () => {
    const gaps = [
      { fromMs: 0, toMs: 300_000, reason: "uncaptured" as const },
      { fromMs: 312_000, toMs: 312_400, reason: "lost" as const },
      { fromMs: 470_000, toMs: 470_000, reason: "interrupted" as const },
      { fromMs: 475_000, toMs: 476_000, reason: "lost" as const },
    ];
    const written = writeVtt({ cues: [], gaps });
    expect(written).toContain("NOTE gap 00:00:00.000 to 00:05:00.000 uncaptured");
    expect(readVtt(written).gaps).toEqual(gaps);
    expect(listedGaps(readVtt(written).gaps).map((gap) => gap.fromMs)).toEqual([
      0, 470_000, 475_000,
    ]);
  });

  test("a file that isn't WebVTT is refused", () => {
    expect(() => readVtt("1\n00:00:01,000 --> 00:00:02,000\nAn SRT file\n")).toThrow(
      "doesn't start with WEBVTT",
    );
  });

  test("Units are blocks of cues, each cue a line anchored by its times", async () => {
    const units = await extractUnits("transcript", new TextEncoder().encode(FILE));
    expect(units).toEqual([
      {
        page: 1,
        kind: "cues",
        label: { from: 40_000, to: 3_725_000, speakers: ["Dana", null, null] },
        text: [
          "So the launch moves to the eighteenth of November & the review <slips>.",
          "Two weeks. Can the contingency cover it?",
          "发布日期推迟到十一月十八日。",
        ].join("\n"),
        anchors: [
          { start: 0, end: 71, target: "t40000-44500" },
          { start: 72, end: 112, target: "t740000-745000" },
          { start: 113, end: 127, target: "t3723450-3725000" },
        ],
      },
    ]);
    const many = transcriptUnits({
      cues: Array.from({ length: 100 }, (_, index) => ({
        startMs: index * 1000,
        endMs: index * 1000 + 900,
        text: `Line ${index}`,
        speaker: null,
      })),
      gaps: [],
    });
    expect(many.map((unit) => unit.label)).toEqual([
      { from: 0, to: 39_900 },
      { from: 40_000, to: 79_900 },
      { from: 80_000, to: 99_900 },
    ]);
  });
});

describe("Citations of a Transcript", () => {
  const units = transcriptUnits(readVtt(FILE));

  test("a time in the end of an overlapping cue still finds its Transcript block", async () => {
    const [unit] = await extractUnits(
      "transcript",
      new TextEncoder().encode(
        writeVtt({
          cues: [
            { startMs: 9000, endMs: 16_000, text: "We should schedule a review.", speaker: "Lin" },
            { startMs: 12_500, endMs: 14_500, text: "Yes.", speaker: "Dana" },
          ],
          gaps: [],
        }),
      ),
    );
    if (!unit) throw new Error("The transcript has no cues.");
    expect(unit.label).toEqual({ from: 9000, to: 16_000, speakers: ["Lin", "Dana"] });
    const legacy = { ...unit, label: { ...unit.label, to: 14_500 } };
    const requested = { kind: "time", from: 15_000, to: 15_000 } as const;
    expect(resolveRequested(requested, [legacy])).toEqual({ from: 1, to: 1 });
    expect(locationOf([legacy], null)).toEqual({ kind: "time", from: 9000, to: 16_000 });
    expect(locationOf([legacy], quoteInUnits([legacy], "Yes."))).toEqual({
      kind: "time",
      from: 12_500,
      to: 14_500,
      speaker: "Dana",
    });
  });

  test("a Location is the time its quote starts, through the end of the cue it ends in", () => {
    const quote = "the contingency cover it";
    const ranges = quoteInUnits(units, quote);
    expect(locationOf(units, ranges)).toEqual({ kind: "time", from: 740_000, to: 745_000 });
    // A quote across two cues spans both, and names who said the first.
    const across = quoteInUnits(units, "the review <slips>. Two weeks.");
    expect(locationOf(units, across)).toEqual({
      kind: "time",
      from: 40_000,
      to: 745_000,
      speaker: "Dana",
    });
    // Not found, it is the cited block's.
    expect(locationOf(units, null)).toEqual({ kind: "time", from: 40_000, to: 3_725_000 });
  });

  test("a live Meeting's Citation carries who said it: Me, Them or Speaker ?, then the time (#941)", () => {
    const live = transcriptUnits({
      cues: [
        { startMs: 5000, endMs: 8000, text: "Where are we with the provider?", speaker: "Them" },
        { startMs: 9000, endMs: 12_000, text: "The review is not done yet.", speaker: "Me" },
        {
          startMs: 13_000,
          endMs: 15_000,
          text: "Somebody in the room agrees.",
          speaker: "Speaker ?",
        },
      ],
      gaps: [],
    });
    const at = (quote: string) => locationOf(live, quoteInUnits(live, quote));
    expect(at("The review is not done")).toEqual({
      kind: "time",
      from: 9000,
      to: 12_000,
      speaker: "Me",
    });
    expect(at("with the provider")).toMatchObject({ speaker: "Them" });
    expect(at("in the room agrees")).toMatchObject({ speaker: "Speaker ?" });
    const zh = (key: MessageKey, params?: MessageParams) => translate("zh-CN", key, params);
    expect(formatLocation({ kind: "time", from: 723_000, to: 725_000, speaker: "Me" }, en)).toBe(
      "Me · 12:03",
    );
    expect(formatLocation({ kind: "time", from: 723_000, to: 725_000, speaker: "Me" }, zh)).toBe(
      "我 · 12:03",
    );
    expect(formatLocation({ kind: "time", from: 723_000, to: 725_000, speaker: "Them" }, zh)).toBe(
      "对方 · 12:03",
    );
    expect(
      formatLocation({ kind: "time", from: 723_000, to: 725_000, speaker: "Speaker ?" }, zh),
    ).toBe("发言人 ? · 12:03");
    expect(formatLocation({ kind: "time", from: 723_000, to: 725_000, speaker: "Dana" }, en)).toBe(
      "Dana · 12:03",
    );
    const stored: CitationLocation = { kind: "time", from: 723_000, to: 725_000, speaker: "Them" };
    expect(parseLocation(JSON.stringify(stored))).toEqual(stored);
    expect(citedLocation({ location: stored }, en)).toBe("Them · 12:03");
    expect(
      citationSource({ documentName: "Transcript · Steering", location: stored }, en).text,
    ).toBe("Transcript · Steering, Them · 12:03");
  });

  test("a Citation's badge keeps to the time, and an older Citation, with no speaker, reads as it did", () => {
    const withSpeaker: CitationLocation = {
      kind: "time",
      from: 723_000,
      to: 725_000,
      speaker: "Me",
    };
    const state = {
      check: "found" as const,
      reason: null,
      documentId: "d",
      changedAfterCited: false,
    };
    const badge = badgeMessage(state, { location: withSpeaker }, en);
    expect(en(badge.key, badge.params)).toBe("Quote found in the transcript at 12:03");
    const older: CitationLocation = { kind: "time", from: 723_000, to: 725_000 };
    expect(formatLocation(older, en)).toBe("12:03");
    expect(parseLocation({ kind: "time", from: 1, to: 2, speaker: "  " })).toEqual({
      kind: "time",
      from: 1,
      to: 2,
    });
  });

  test("its label is the clock time, and its check is labelled the transcript's", () => {
    const location: CitationLocation = { kind: "time", from: 740_000, to: 745_000 };
    expect(formatLocation(location, en)).toBe("12:20");
    expect(formatLocation({ kind: "time", from: 3_723_450, to: 3_725_000 }, en)).toBe("1:02:03");
    expect(parseLocation(JSON.stringify(location))).toEqual(location);
    expect(parseLocation({ kind: "time", from: -1, to: 2 })).toBeNull();
    const state = {
      check: "found" as const,
      reason: null,
      documentId: "d",
      changedAfterCited: false,
    };
    const badge = badgeMessage(state, { location, documentName: "Transcript · Steering" }, en);
    expect(en(badge.key, badge.params)).toBe("Quote found in the transcript at 12:20");
    const zh = badgeMessage({ ...state, check: "not-found" }, { location }, (key, params) =>
      translate("zh-CN", key, params),
    );
    expect(translate("zh-CN", zh.key, zh.params)).toBe("未在转写稿 12:20 处找到引文");
  });

  test("a time the model names finds the block it falls in", () => {
    const requested = parseRequestedLocation("12:20");
    expect(requested).toEqual({ kind: "time", from: 740_000, to: 740_000 });
    expect(parseRequestedLocation("at 1:02:03")).toEqual({
      kind: "time",
      from: 3_723_000,
      to: 3_723_000,
    });
    expect(resolveRequested(requested as NonNullable<typeof requested>, units)).toEqual({
      from: 1,
      to: 1,
    });
    expect(parseRequestedLocation("lines 3–4")).toEqual({ kind: "lines", from: 3, to: 4 });
  });

  test("the model reads each cue with its time before it", () => {
    const text = units[0]?.text ?? "";
    expect(withCueMarks(text, units)).toBe(
      [
        "[0:40 Dana] So the launch moves to the eighteenth of November & the review <slips>.",
        "[12:20] Two weeks. Can the contingency cover it?",
        "[1:02:03] 发布日期推迟到十一月十八日。",
      ].join("\n"),
    );
    // A line said twice is marked twice, each time on its own line.
    const twice = transcriptUnits({
      cues: [
        { startMs: 1000, endMs: 2000, text: "Yes.", speaker: null },
        { startMs: 3000, endMs: 4000, text: "Yes.", speaker: null },
        { startMs: 5000, endMs: 6000, text: "Yes", speaker: null },
      ],
      gaps: [],
    });
    expect(withCueMarks(twice[0]?.text ?? "", twice)).toBe("[0:01] Yes.\n[0:03] Yes.\n[0:05] Yes");
    // A Passage that starts part way through keeps the marks of the cues it holds.
    const tail = text.slice(text.indexOf("Two weeks"));
    expect(withCueMarks(tail, units)).toMatch(/^\[12:20\] Two weeks/);
  });

  test("a clipped Transcript excerpt keeps the speaker of a split turn", () => {
    const text = "I will send the invoice. You can review the updated forecast tomorrow.";
    const second = text.indexOf("You");
    const units = transcriptUnits({
      cues: [{ startMs: 0, endMs: 5000, speaker: "Me", text }],
      gaps: [],
    });
    const speakers = {
      labels: {},
      lines: { "2000 Me": "Them" },
      splits: { "0 Me": { text, parts: [{ at: second, ms: 2000 }] } },
    };
    expect(withCueMarks(text.slice(0, second + 7), units, speakers)).toBe(
      "[0:00 Me] I will send the invoice. [0:02 Them] You can",
    );
    const start = text.indexOf("review");
    expect(withCueMarks(text, units, speakers, { start, end: start + 6 })).toBe(
      "[0:02 Them] review",
    );
    expect(withCueMarks(text, units, speakers, { start: 2, end: second + 3 })).toBe(
      "[0:00 Me] will send the invoice. [0:02 Them] You",
    );
  });

  // protects=a Passage that starts part way through its block marks each line with its own time, when a short cue before it ("Yeah.") also starts a later line (#3151); fails_when=a line gets an earlier cue's time, or the lines before it get none; no_claim=a Passage that starts inside a cue marks that first piece.
  test("a short cue before the Passage isn't taken for a later line that starts with its words", () => {
    const said = [
      "Yeah.",
      "Right, the menu opens on a right click.",
      "So the double click picks the most common choice.",
      "Yeah. But if you double-click on something, don't you expect something to happen?",
      "Yeah.",
      "Then that is the default",
    ];
    const block = transcriptUnits({
      cues: said.map((text, index) => ({
        startMs: 60_000 * (index + 1),
        endMs: 60_000 * (index + 1) + 2000,
        text,
        speaker: null,
      })),
      gaps: [],
    });
    const from = (first: number) => said.slice(first).join("\n");
    const marked = (first: number) =>
      said
        .slice(first)
        .map((text, index) => `[${first + index + 1}:00] ${text}`)
        .join("\n");
    expect(withCueMarks(from(1), block)).toBe(marked(1));
    expect(withCueMarks(from(4), block)).toBe(marked(4));
    // A Passage that ends inside a cue marks the piece it holds; one that starts inside a cue doesn't mark that piece.
    expect(withCueMarks(from(1).slice(0, -8), block)).toBe(marked(1).slice(0, -8));
    expect(withCueMarks(`on a right click.\n${from(2)}`, block)).toBe(
      `on a right click.\n${marked(2)}`,
    );
  });

  // protects=where the same short lines are said twice in a call, a Passage's lines take the times of the cues that run to its end, each whole: not an earlier run of as many lines that stops before the end, and not an earlier one whose last cue only starts with the Passage's last line (#3151); fails_when=a line gets the earlier cue's time, or the last line gets none; no_claim=two runs alike in every line, which can't be told apart.
  test.each([
    {
      name: "an earlier run of as many lines that stops short",
      said: ["tail", "B", "X", "Opening tail", "B", "C"],
      passage: "tail\nB\nC",
      marked: "tail\n[5:00] B\n[6:00] C",
    },
    {
      name: "an earlier run whose last cue is longer",
      said: [
        "Agreed.",
        "Ship tomorrow. Then notify support.",
        "Next item.",
        "Agreed.",
        "Ship tomorrow.",
      ],
      passage: "Agreed.\nShip tomorrow.",
      marked: "[4:00] Agreed.\n[5:00] Ship tomorrow.",
    },
    {
      name: "a last line cut short where the Passage ends, with a whole short cue later",
      said: ["Agreed.", "Ship tomorrow. Then notify support.", "Next item.", "Ship"],
      passage: "Agreed.\nShip",
      marked: "[1:00] Agreed.\n[2:00] Ship",
    },
  ])("repeated lines take the times of the run that fits: $name", ({ said, passage, marked }) => {
    const block = transcriptUnits({
      cues: said.map((text, index) => ({
        startMs: 60_000 * (index + 1),
        endMs: 60_000 * (index + 1) + 2000,
        text,
        speaker: null,
      })),
      gaps: [],
    });
    expect(withCueMarks(passage, block)).toBe(marked);
  });

  // protects=when a Transcript Passage's lines were said is read from its cues: from its first line's start to its last line's end, for a Passage that is the whole block and for one that starts and ends part way, and text that is no cue's has no times (#3287); fails_when=a Passage takes the times of the block's first or last cue where it holds neither, or text outside the Transcript gets times.
  test("a Passage's lines were said from its first cue's start to its last cue's end", () => {
    const said = [
      "Opening remarks.",
      "The budget is approved.",
      "Dana sends the plan.",
      "Goodbye.",
    ];
    const block = transcriptUnits({
      cues: said.map((text, index) => ({
        startMs: 60_000 * (index + 1),
        endMs: 60_000 * (index + 1) + 2500,
        text,
        speaker: null,
      })),
      gaps: [],
    });
    expect(saidBetween(said.join("\n"), block)).toEqual({ from: 60_000, to: 242_500 });
    expect(saidBetween(said.slice(1, 3).join("\n"), block)).toEqual({ from: 120_000, to: 182_500 });
    expect(saidBetween("A paragraph of a report.", block)).toBeNull();
  });

  test("clock times read back", () => {
    expect(clockTime(0)).toBe("0:00");
    expect(clockTime(866_000)).toBe("14:26");
    expect(parseClockTime("14:26")).toBe(866_000);
    expect(parseClockTime("1:02:05")).toBe(3_725_000);
    expect(parseClockTime("1:72:05")).toBeNull();
    expect(parseClockTime("14:6")).toBeNull();
  });
});

describe("A .vtt the User adds", () => {
  test("is read as a Transcript, its cues the Document's text and ready to cite", async () => {
    const core = startCore(await createTempDataFolder());
    const sources = await createSourceFolder();
    const [document] = await addAndProcess(core, [
      await writeSourceFile(sources, "Meeting transcript.vtt", FILE),
    ]);
    expect(
      document,
      `Transcript processing failed: ${JSON.stringify(document?.failure)}`,
    ).toMatchObject({ kind: "transcript", status: "ready", keptByApp: false, failure: null });
    const { pages } = await core.readDocumentText(document?.id ?? "");
    const text = pages.map((page) => page.text).join("\n");
    expect(text).toContain(
      "So the launch moves to the eighteenth of November & the review <slips>.",
    );
    expect(text).toContain("发布日期推迟到十一月十八日。");
  });
});
