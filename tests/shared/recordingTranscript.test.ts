/**
 * What a check found in a Transcript while its meeting records (#5048): a quote stands by its own
 * lines, whatever is said after them, and what was found nowhere is asked again once, at the end.
 */
import { describe, expect, test } from "vitest";
import type {
  ClaimCheckAttributes,
  TranscriptLinePlace,
  TranscriptVersions,
} from "../../src/core/api";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { versionsNow } from "../../src/shared/readAlike";

const QUOTED = { from: 2000, to: 4000, speaker: "Them" };

const found: ClaimCheckAttributes = {
  id: "check",
  request: "check-note",
  action: "check-against-documents",
  state: "supported",
  reason: null,
  detail: null,
  providerId: "provider",
  modelId: "model",
  text: "The launch is on Friday.",
  evidence: {
    documentId: "call",
    passageId: null,
    documentName: "Transcript",
    contentHash: "then",
    pageFrom: 1,
    pageTo: 1,
    location: { kind: "time", ...QUOTED },
    quote: "The launch is on Friday.",
    check: "found",
    checkReason: null,
  },
  says: null,
  unsupported: null,
  calculation: null,
  citedCaseUnchecked: false,
  citedCaseFound: false,
  scope: { folderId: null, widened: false },
  versions: [{ documentId: "call", contentHash: "then" }],
  excluded: [],
  checkedAt: "2026-12-21T09:00:00.000Z",
};
const nowhere: ClaimCheckAttributes = { ...found, state: "unsupported", evidence: null };
const wholeRead: ClaimCheckAttributes = {
  ...found,
  evidence: null,
  readDocuments: [
    { documentId: "call", documentName: "Transcript", contentHash: "then", locations: [] },
  ],
};

const shown = (check: ClaimCheckAttributes, transcript?: TranscriptVersions) => {
  const state = claimCheckShown(check, {
    text: check.text,
    versions: versionsNow([{ id: "call", contentHash: "now", ...(transcript && { transcript }) }]),
    folderId: null,
    scope: null,
    footing: new Map(),
  });
  return state.state === "needs-recheck" ? state.why : state.state;
};
const now = (recording: boolean, ...gone: TranscriptLinePlace[]): TranscriptVersions => ({
  recording,
  earlier: [{ contentHash: "then", gone }],
});

describe("a Transcript with a newer version than the one a check read", () => {
  // protects=a result with a quote stays while the quoted lines are in the Transcript as they were, recording or not; fails_when=each line a meeting adds, or a change to another line, puts it out of date
  test.each([
    ["lines were added", []],
    ["the line before was corrected", [{ from: 0, to: 2000, speaker: "Them" }]],
    ["the line after was dropped", [{ from: 4000, to: 6000, speaker: "Them" }]],
    [
      "the other side's line across its start was dropped",
      [{ from: 1500, to: 2500, speaker: "Me" }],
    ],
  ])("a quote stands where %s", (_, gone) => {
    expect(shown(found, now(true, ...gone))).toBe("supported");
    expect(shown(found, now(false, ...gone))).toBe("supported");
  });

  // protects=a result whose quoted line was corrected, or given another speaker in the file, is out of date; fails_when=a result stands on a line that no longer says it
  test("a quote whose own line changed is out of date", () => {
    expect(shown(found, now(true, QUOTED))).toBe("new-version");
    expect(shown(found, now(false, QUOTED))).toBe("new-version");
    const both = {
      ...found,
      evidence: {
        ...found.evidence,
        location: { kind: "time", from: 2000, to: 6000, speaker: "Them" },
      },
    } as ClaimCheckAttributes;
    expect(shown(both, now(true, { from: 4000, to: 6000, speaker: "Me" }))).toBe("new-version");
  });

  // protects=what was found nowhere isn't marked with each line said, and is asked again once the meeting has ended; fails_when=every new line marks it, or a line said later never does
  test.each([
    ["a sentence found nowhere", nowhere, "unsupported"],
    ["an absence read whole", wholeRead, "supported"],
  ] as const)("%s is asked again when the recording ends", (_, check, state) => {
    expect(shown(check, now(true))).toBe(state);
    expect(shown(check, now(false))).toBe("new-version");
  });

  test("a version whose text is no longer kept is out of date", () => {
    expect(shown(found)).toBe("new-version");
    expect(shown(nowhere)).toBe("new-version");
  });
});
