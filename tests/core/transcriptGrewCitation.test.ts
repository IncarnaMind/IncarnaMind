/**
 * A Citation of a meeting's Transcript, checked again once the Transcript has a newer version
 * (#3762): a Transcript that only grew, lines added after the ones it had, stands as cited
 * (`grew`), so the card says nothing changed, in the Note and in a web page to share; any other
 * change to its lines is a change.
 */
import { parseHTML } from "linkedom";
import { describe, expect, test } from "vitest";
import { recheckCitation } from "../../src/core/answers/citations";
import { type Cue, transcriptUnits } from "../../src/core/documents/formats/vtt";
import { citationOf } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  sha256,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { writeMind } from "../helpers/minds";

const cues: Cue[] = [
  { startMs: 0, endMs: 2000, text: "The launch is on Monday.", speaker: "Them" },
  { startMs: 2000, endMs: 4000, text: "The budget holds at one point two million.", speaker: "Me" },
];
const later: Cue = {
  startMs: 4000,
  endMs: 6000,
  text: "Press waits for the date.",
  speaker: "Them",
};

/** A Transcript's versions by their content hash, the one named `current` its version now. */
function transcript(versions: Record<string, Cue[]>, current: string) {
  const units = new Map(
    Object.entries(versions).map(([hash, each]) => [
      hash,
      transcriptUnits({ cues: each, gaps: [] }),
    ]),
  );
  return {
    currentVersion: () => current,
    documentName: () => "Transcript · Launch",
    pageTexts: (_documentId: string, version: string, from: number | null, to: number | null) =>
      (units.get(version) ?? []).filter(
        (unit) =>
          from === null ||
          to === null ||
          (unit.page !== null && unit.page >= from && unit.page <= to),
      ),
    passagesCovering: () => [
      { id: "passage", text: (units.get(current) ?? []).map((unit) => unit.text).join("\n") },
    ],
  };
}

const cited = {
  documentId: "transcript",
  contentHash: "cited",
  pageFrom: 1,
  pageTo: 1,
  quote: "The launch is on Monday.",
  location: { kind: "time" as const, from: 0, to: 2000, speaker: "Them" },
};

// protects=a Citation of a live Transcript stays as cited while the meeting only adds lines after it; fails_when=each new line of a recording makes every earlier Citation say its Document changed
test("a Transcript that only grew after its line was cited stands as cited", () => {
  const grown = transcript({ cited: cues, grown: [...cues, later] }, "grown");
  expect(recheckCitation(grown, cited)).toMatchObject({
    check: "found",
    contentHash: "grown",
    grew: true,
  });
  // Its own version, unchanged, says nothing of growing.
  expect(recheckCitation(transcript({ cited: cues }, "cited"), cited)).not.toHaveProperty("grew");
});

// protects=a real change to a Transcript's lines still counts as a change for its Citations; fails_when=an edited, split, relabelled or reordered Transcript passes for one that only grew
test.each([
  ["its line edited", [{ ...cues[0], text: "The launch is on Tuesday." } as Cue, cues[1] as Cue]],
  ["another line edited", [cues[0] as Cue, { ...cues[1], text: "The budget was cut." } as Cue]],
  [
    "its line split",
    [
      { startMs: 0, endMs: 1000, text: "The launch is", speaker: "Them" },
      { startMs: 1000, endMs: 2000, text: "on Monday.", speaker: "Them" },
      cues[1] as Cue,
    ],
  ],
  ["a speaker renamed in the file", [cues[0] as Cue, { ...cues[1], speaker: "Speaker 2" } as Cue]],
  ["a line dropped", [cues[0] as Cue, later]],
  [
    "a line put in before the last",
    [cues[0] as Cue, { ...later, startMs: 1500, endMs: 1900 }, cues[1] as Cue],
  ],
])("a Transcript with %s has changed", (_what, now) => {
  const result = recheckCitation(transcript({ cited: cues, now }, "now"), cited);
  expect(result.contentHash).toBe("now");
  expect(result).not.toHaveProperty("grew");
});

// protects=a Citation of a call's line opens it after lines were filled in before it; fails_when=the line is in a later block of the Transcript now and its Citation says it isn't there, or another line with its words passes for it
test("a line moved to a later block by lines filled in before it is found at its time", () => {
  const line = (each: number, text = `Point ${each} is settled.`): Cue => ({
    startMs: each * 3000,
    endMs: each * 3000 + 2000,
    text,
    speaker: each % 2 === 0 ? "Them" : "Me",
  });
  const all = Array.from({ length: 60 }, (_, each) => line(each));
  const before = all.slice(10);
  const last = transcriptUnits({ cues: before, gaps: [] })[0]?.label?.to;
  const at = before.find((cue) => cue.endMs === last) as Cue;
  const of = (cue: Cue) => ({
    ...cited,
    quote: cue.text,
    location: {
      kind: "time" as const,
      from: cue.startMs,
      to: cue.endMs,
      speaker: cue.speaker as string,
    },
  });
  const filled = recheckCitation(transcript({ cited: before, filled: all }, "filled"), of(at));
  expect(filled).toMatchObject({
    check: "found",
    pageFrom: 2,
    pageTo: 2,
    location: of(at).location,
  });
  const edited = all.map((cue) => (cue === at ? { ...cue, text: "Point none is open." } : cue));
  const elsewhere = [...edited, line(60, at.text)];
  const gone = transcript({ cited: before, elsewhere }, "elsewhere");
  expect(recheckCitation(gone, of(at))).toMatchObject({ check: "not-found", pageFrom: 1 });
});

// protects=a Transcript Citation whose cue had unknown speaker ("Speaker ?") still opens the cue once a newer version identifies its speaker even when an earlier cue keeps "Speaker ?"; fails_when=recheckCitation requires "Speaker ?" to disappear from the entire Transcript before matching the identified cue, or loosens same-version / changed-quote / known-speaker matching
test("a Speaker ? cue identified in a newer Transcript version is still found when another cue stays Speaker ?", () => {
  const before: Cue[] = [
    { startMs: 1250, endMs: 1800, text: "设计", speaker: "Speaker ?" },
    { startMs: 1800, endMs: 3100, text: "1422号会议室，等律师看完。", speaker: "Speaker ?" },
  ];
  const now: Cue[] = [
    { startMs: 1250, endMs: 1800, text: "设计", speaker: "Speaker ?" },
    { startMs: 1800, endMs: 3100, text: "1422号会议室，等律师看完。", speaker: "Me" },
    { startMs: 8130, endMs: 10920, text: "已经批准。", speaker: "Them" },
  ];
  const unknownCited = {
    ...cited,
    quote: "1422号会议室，等律师看完。",
    location: { kind: "time" as const, from: 1800, to: 3100, speaker: "Speaker ?" },
  };
  const identified = recheckCitation(transcript({ cited: before, now }, "now"), unknownCited);
  expect(identified).toMatchObject({
    check: "found",
    contentHash: "now",
    location: { kind: "time", from: 1800, to: 3100, speaker: "Me" },
    inQuotedVersion: { check: "found", checkReason: null },
  });
  expect(identified).not.toHaveProperty("grew");

  // Against the same version, a wrong "Speaker ?" label must not pass.
  expect(
    recheckCitation(transcript({ now }, "now"), { ...unknownCited, contentHash: "now" }),
  ).toMatchObject({ check: "not-found", checkReason: "quote-not-on-pages" });

  // If the words at 1800–3100 changed, it must stay not-found even if they appear later.
  const reworded: Cue[] = [
    { startMs: 1250, endMs: 1800, text: "设计", speaker: "Speaker ?" },
    { startMs: 1800, endMs: 3100, text: "换了别的会议室。", speaker: "Me" },
    { startMs: 8130, endMs: 10920, text: "1422号会议室，等律师看完。", speaker: "Me" },
  ];
  expect(
    recheckCitation(transcript({ cited: before, reworded }, "reworded"), unknownCited),
  ).toMatchObject({ check: "not-found", checkReason: "quote-not-on-pages" });

  // A known speaker that still appears in the Transcript must still match its own speaker.
  const knownBefore: Cue[] = [
    { startMs: 1250, endMs: 1800, text: "设计", speaker: "Me" },
    { startMs: 1800, endMs: 3100, text: "1422号会议室，等律师看完。", speaker: "Me" },
  ];
  const knownSwapped: Cue[] = [
    { startMs: 1250, endMs: 1800, text: "设计", speaker: "Me" },
    { startMs: 1800, endMs: 3100, text: "1422号会议室，等律师看完。", speaker: "Them" },
  ];
  expect(
    recheckCitation(transcript({ cited: knownBefore, knownSwapped }, "knownSwapped"), {
      ...unknownCited,
      location: { kind: "time", from: 1800, to: 3100, speaker: "Me" },
    }),
  ).toMatchObject({ check: "not-found", checkReason: "quote-not-on-pages" });
});

const vtt = (...lines: string[]) => `WEBVTT\n\n${lines.join("\n\n")}\n`;
const MONDAY = "00:00:00.000 --> 00:00:02.000\n<v Them>The launch is on Monday.";
const BUDGET = "00:00:02.000 --> 00:00:04.000\n<v Me>The budget holds at one point two million.";
const PRESS = "00:00:04.000 --> 00:00:06.000\n<v Them>Press waits for the date.";

describe("a web page to share of a Note citing a Transcript", { timeout: 60_000 }, () => {
  /** A Note citing the first line of a Transcript of two, and its card in the page shared now. */
  async function citedTranscript() {
    const sources = await createSourceFolder();
    const core = startCore(await createTempDataFolder());
    const name = "Launch call.vtt";
    const [document] = await addAndProcess(core, [
      await writeSourceFile(sources, name, vtt(MONDAY, BUDGET)),
    ]);
    if (!document) throw new Error("Nothing was added.");
    const mind = await core.createMind({ title: "Launch" });
    const client = await connectToMind(core, mind.id);
    writeMind(client, [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "It is on Monday" },
          await citationOf(core, document, "The launch is on Monday."),
        ],
      },
    ]);
    await client.settled();
    const rewrite = async (contents: string) => {
      await writeSourceFile(sources, name, contents);
      await core.reconcileDocuments();
      const [processed] = await waitForProcessing(core, [document.id]);
      expect(processed?.contentHash).toBe(sha256(contents));
    };
    const card = async () => {
      const shared = await core.exportMind(mind.id, { format: "share-page" });
      return parseHTML(new TextDecoder().decode(shared.data)).document.getElementById("card-1");
    };
    return { core, rewrite, card };
  }

  // protects=a shared page of a Note citing a Transcript that only grew since, lines added after its own, says nothing changed, as the Note's card doesn't (#3762); fails_when=the page says the Document changed after it was cited because a meeting recorded more
  test("a Transcript that only grew says nothing changed", async () => {
    const { core, rewrite, card } = await citedTranscript();
    try {
      await rewrite(vtt(MONDAY, BUDGET, PRESS));
      const shown = await card();
      expect(shown?.classList.contains("check-found")).toBe(true);
      expect(shown?.querySelector("mark.quote")?.textContent).toBe("The launch is on Monday.");
      expect(shown?.querySelector(".card-verdict")).toBeNull();
    } finally {
      core.close();
    }
  });

  // protects=a shared page of a Note citing a Transcript whose lines changed, not only grew, still says the Document changed after it was cited (#3762); fails_when=a Transcript edited after it was cited passes for one that only grew
  test("a Transcript whose cited line changed says so", async () => {
    const { core, rewrite, card } = await citedTranscript();
    try {
      await rewrite(vtt(MONDAY.replace("Monday", "Tuesday"), BUDGET, PRESS));
      expect((await card())?.querySelector(".card-verdict")?.textContent).toBe(
        "The Document changed after this was cited.",
      );
    } finally {
      core.close();
    }
  });
});
