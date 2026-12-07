import { describe, expect, test } from "vitest";
import type { Cue } from "../../src/core/documents/formats/vtt";
import { findTranscriptMatches } from "../../src/renderer/src/viewer/transcriptFind";
import {
  type PartRow,
  reuseUnchangedTurns,
  turnHasLine,
  turnRowsOf,
} from "../../src/renderer/src/viewer/transcriptTurnRows";
import { wordPieces } from "../../src/renderer/src/viewer/transcriptWords";

function partRow(startMs: number, endMs: number, speaker: string, text: string): PartRow {
  const cue: Cue = { startMs, endMs, speaker, text };
  return {
    id: `${startMs}-${endMs}-${speaker}`,
    cue,
    part: { at: 0, lineMs: startMs, startMs, endMs, text, label: speaker },
    pieces: [...wordPieces(text, "en")],
  };
}

describe("Transcript find and live rendering performance helpers", () => {
  test("findTranscriptMatches finds case-insensitive English and Chinese matches across lines", () => {
    const parts = [
      partRow(0, 3000, "Me", "Rotterdam solar roof reduced Rotterdam electricity use."),
      partRow(3000, 6000, "Them", "鹿特丹中心屋顶光伏改造完成。"),
    ];
    expect(findTranscriptMatches(parts, "")).toEqual([]);
    expect(findTranscriptMatches(parts, "   ")).toEqual([]);
    expect(findTranscriptMatches(parts, "rotterdam")).toEqual([
      { lineId: "0-3000-Me", start: 0, end: 9 },
      { lineId: "0-3000-Me", start: 29, end: 38 },
    ]);
    expect(findTranscriptMatches(parts, "鹿特丹中心")).toEqual([
      { lineId: "3000-6000-Them", start: 0, end: 5 },
    ]);
  });

  test("wordPieces caches repeated segmentations per language", () => {
    const line = "Third quarter revenue reached forty-eight point two million dollars.";
    const first = wordPieces(line, "en");
    const second = wordPieces(line, "en");
    const zh = wordPieces(line, "zh-CN");
    expect(second).toBe(first);
    expect(zh).not.toBe(first);
    expect(first.some((p) => p.word && p.text === "revenue")).toBe(true);
  });

  test("reuseUnchangedTurns keeps object identity for unchanged turns during live growth", () => {
    const initial = turnRowsOf(
      [partRow(0, 2000, "Me", "First turn."), partRow(2500, 4500, "Them", "Second turn.")],
      null,
      [],
      null,
    );
    const grown = reuseUnchangedTurns(
      initial,
      turnRowsOf(
        [
          partRow(0, 2000, "Me", "First turn."),
          partRow(2500, 4500, "Them", "Second turn."),
          partRow(5000, 7000, "Me", "Third turn."),
        ],
        null,
        [],
        null,
      ),
    );
    expect(grown).toHaveLength(3);
    expect(grown[0]).toBe(initial[0]);
    expect(grown[1]).toBe(initial[1]);
    expect(grown[2]).not.toBe(initial[0]);
    expect(turnHasLine(grown[0] as (typeof grown)[0], "0-2000-Me")).toBe(true);
    expect(turnHasLine(grown[0] as (typeof grown)[0], "5000-7000-Me")).toBe(false);
  });
});
