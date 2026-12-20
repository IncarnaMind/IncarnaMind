import { describe, expect, test } from "vitest";
import {
  type AnswerSteps,
  
  
  
  
  
  
  
  type MarkedCitation,
} from "../../src/core";
import {
  mergeStoredSteps,
  
  STEP_KEYS,
  withStoredRawCells,
} from "../../src/core/conversations/storedJson";














describe("Stored Answers keep values and phases this version does not know (#3072)", {
  timeout: 60_000,
}, () => {


  // protects=unknown values are carried only on an exact identity match (phase + at; coverage.used id; uncitedChecks sentence; Citation marker + documentId + quote and QuoteCell name + value), and any known optional key cleared by this version is removed from storage; fails_when=a positional or marker-only fallback attaches an unknown value to a different record, or a cleared known optional key comes back from the stored row; no_claim=none beyond protects.
  test("never attaches an unknown value to a different record at the same position or marker, and removes cleared known optional keys", () => {
    const rawSteps = JSON.stringify({
      sentAt: "2026-03-01T00:00:00.000Z",
      finishedAt: "2026-03-01T00:00:02.000Z",
      phases: [
        {
          phase: "loading",
          at: "2026-03-01T00:00:00.100Z",
          futurePhaseMeta: "belongs-to-t1-loading",
        },
      ],
      reasoning: { summary: "First thought", ms: 100, futureReasoningMeta: "kept" },
      readShare: 0.5,
      careful: true,
      textBehind: true,
      pressed: "say",
      stillReading: {
        count: 2,
        name: "Old.pdf",
        futureStillReadingMeta: "kept-on-still-reading",
      },
      sent: {
        documents: ["doc-1"],
        transcript: true,
        futureSentMeta: "kept-on-sent",
      },
      coverage: {
        kind: "main",
        used: [{ id: "doc-1", name: "Tides", futureUsedMeta: "belongs-to-doc-1" }],
        rest: [],
        futureCoverageMeta: "kept-on-coverage",
      },
      uncitedChecks: [
        {
          sentence: "First sentence.",
          check: "unsupported",
          verdict: "Not stated.",
          judgedAt: "2026-03-01T00:00:01.000Z",
          futureUncitedMeta: "belongs-to-first-sentence",
        },
      ],
      futureTopLevel: "kept",
    });

    // Save with:
    // - a different timestamp on the loading phase at index 0,
    // - a different document id in coverage.used at index 0,
    // - a different sentence in uncitedChecks at index 0,
    // - known optional keys cleared (readShare, careful, textBehind, pressed, stillReading.name, sent.transcript).
    const nextSteps: AnswerSteps = {
      sentAt: "2026-03-01T00:00:00.000Z",
      finishedAt: "2026-03-01T00:00:02.000Z",
      phases: [{ phase: "loading", at: "2026-03-01T00:00:00.999Z" }],
      reasoning: null,
      stillReading: { count: 2 },
      sent: { documents: ["doc-1"] },
      coverage: {
        kind: "main",
        used: [{ id: "doc-2", name: "Other" }],
        rest: [],
      },
      uncitedChecks: [
        {
          sentence: "Different sentence at index 0.",
          check: "contradicted",
          verdict: "Contradicted.",
          judgedAt: "2026-03-01T00:00:02.000Z",
        },
      ],
    };

    const merged = JSON.parse(mergeStoredSteps(rawSteps, nextSteps)) as Record<string, unknown>;
    expect(merged.futureTopLevel).toBe("kept");
    // Cleared top-level known optional keys are gone.
    expect(merged).not.toHaveProperty("readShare");
    expect(merged).not.toHaveProperty("careful");
    expect(merged).not.toHaveProperty("textBehind");
    expect(merged).not.toHaveProperty("pressed");
    expect(merged.reasoning).toBeNull();
    // Cleared nested known optional keys (stillReading.name, sent.transcript) are gone while unknown sibling keys stay.
    expect(merged.stillReading).toEqual({
      count: 2,
      futureStillReadingMeta: "kept-on-still-reading",
    });
    expect(merged.sent).toEqual({
      documents: ["doc-1"],
      futureSentMeta: "kept-on-sent",
    });
    // Non-matching items at the same index take nothing from the old items.
    expect((merged.phases as Record<string, unknown>[])[0]).toEqual({
      phase: "loading",
      at: "2026-03-01T00:00:00.999Z",
    });
    expect(
      ((merged.coverage as Record<string, unknown>).used as Record<string, unknown>[])[0],
    ).toEqual({
      id: "doc-2",
      name: "Other",
    });
    expect((merged.uncitedChecks as Record<string, unknown>[])[0]).toEqual({
      sentence: "Different sentence at index 0.",
      check: "contradicted",
      verdict: "Contradicted.",
      judgedAt: "2026-03-01T00:00:02.000Z",
    });

    // Citations: a different citation at marker 1 or a different cell at index 0 takes nothing.
    const rawCitations = JSON.stringify([
      {
        marker: 1,
        passageId: "p-1",
        documentId: "doc-1",
        documentName: "Tides",
        contentHash: "h-1",
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote: "Original quote",
        check: "found",
        checkReason: null,
        cells: [
          { name: "Tide", value: "Spring", futureCellMeta: "belongs-to-spring" },
          { name: "Range", value: "4.2m", futureCellMeta: "belongs-to-range" },
        ],
      },
    ]);
    const baseCitation: MarkedCitation = {
      marker: 1,
      passageId: "p-1",
      documentId: "doc-1",
      documentName: "Tides",
      contentHash: "h-1",
      pageFrom: 1,
      pageTo: 1,
      location: null,
      quote: "Different quote on the same marker",
      check: "found",
      checkReason: null,
      cells: [
        { name: "Tide", value: "Spring" },
        { name: "Range", value: "4.2m" },
      ],
    };
    // Different quote at marker 1 -> cell takes nothing.
    expect(withStoredRawCells(rawCitations, [baseCitation])[0]?.cells).toEqual([
      { name: "Tide", value: "Spring" },
      { name: "Range", value: "4.2m" },
    ]);
    // Same citation identity, but cell 0 has a different value -> cell 0 takes nothing while cell 1 keeps its unknown field.
    const sameCitDifferentCell0: MarkedCitation = {
      ...baseCitation,
      quote: "Original quote",
      cells: [
        { name: "Tide", value: "Neap" },
        { name: "Range", value: "4.2m" },
      ],
    };
    expect(withStoredRawCells(rawCitations, [sameCitDifferentCell0])[0]?.cells).toEqual([
      { name: "Tide", value: "Neap" },
      { name: "Range", value: "4.2m", futureCellMeta: "belongs-to-range" },
    ]);

    // Every key of a fully set AnswerSteps is written to storage when mergeStoredSteps saves over a stored row.
    const everyStepField: Required<AnswerSteps> = {
      sentAt: "2026-03-01T00:00:00.000Z",
      finishedAt: "2026-03-01T00:00:02.000Z",
      phases: [{ phase: "writing", at: "2026-03-01T00:00:00.500Z" }],
      reasoning: { summary: "Thought", ms: 80 },
      readShare: 0.75,
      citedAfterChecking: 2,
      notCitedAfterAsking: true,
      firstWordMs: 300,
      careful: true,
      unbackedClaims: ["added"],
      unbackedCommands: ["command"],
      unrunTools: ["calculate"],
      calculateUnavailable: true,
      askedAgainFor: ["search"],
      example: true,
      meetingHelpAgent: { meetingId: "call", pairingId: "agent", client: "codex" },
      coverage: { kind: "main", used: [{ id: "doc-1", name: "Tides" }], rest: ["doc-2"] },
      writtenFrom: { documents: 1, total: 2 },
      stillReading: { count: 1, name: "Harbour.pdf" },
      sent: { documents: ["doc-1"], transcript: true },
      textBehind: true,
      pressed: "say",
      readPassages: ["p-1"],
      uncitedChecks: [
        {
          sentence: "The harbour opens at dawn.",
          check: "unsupported",
          verdict: "Not stated.",
          judgedAt: "2026-03-01T00:00:01.500Z",
        },
      ],
    };
    const savedAll = JSON.parse(
      mergeStoredSteps(JSON.stringify({ futureExtra: "kept" }), everyStepField),
    ) as Record<string, unknown>;
    expect(savedAll.futureExtra).toBe("kept");
    expect(
      Object.keys(savedAll)
        .filter((key) => Object.hasOwn(STEP_KEYS, key))
        .sort(),
    ).toEqual(Object.keys(STEP_KEYS).sort());
  });


});
