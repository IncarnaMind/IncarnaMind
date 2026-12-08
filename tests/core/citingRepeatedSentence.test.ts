import { describe, expect, test } from "vitest";
import { citeSpansOf, createPassageCiteRegistry } from "../../src/core/agents/passageCites";
import { createCiting } from "../../src/core/answers/citing";
import { transcriptUnits } from "../../src/core/documents/formats/vtt";
import { buildPassages } from "../../src/core/documents/passages";

describe("sentence-handle citations across multi-Unit Passages", () => {
  test("resolves a repeated sentence inside a 3-Unit Transcript Passage to its exact Unit and time", () => {
    const cues = Array.from({ length: 180 }, (_, index) => ({
      startMs: index * 10_000,
      endMs: index * 10_000 + 8_000,
      text: `Topic ${(index % 6) + 1}. Warehouse capacity in Seattle reached ninety two percent during peak season.`,
      speaker: index % 2 === 0 ? "Them" : "Me",
    }));
    const units = transcriptUnits({ cues, gaps: [] });
    const passages = buildPassages(units);
    const threeUnitIndex = passages.findIndex(
      (passage) =>
        passage.pageFrom !== null &&
        passage.pageTo !== null &&
        passage.pageTo - passage.pageFrom + 1 >= 3,
    );
    expect(threeUnitIndex).toBeGreaterThanOrEqual(0);
    const passage = passages[threeUnitIndex];
    if (!passage) throw new Error("Expected a 3-Unit Passage");

    const citing = createCiting({
      search: async () => [],
      citationSource: (id) =>
        id === "p-three"
          ? {
              passageId: id,
              documentId: "doc-1",
              documentName: "Long call",
              documentKind: "transcript",
              contentHash: "hash-1",
              pageFrom: passage.pageFrom,
              pageTo: passage.pageTo,
              text: passage.text,
              documentDeleted: false,
              notCited: false,
              citedBy: null,
              yourNoteAt: null,
            }
          : null,
      pageTexts: (_docId, _hash, from, to) =>
        units.filter(
          (unit) => (from === null || unit.page >= from) && (to === null || unit.page <= to),
        ),
    });

    const store = createPassageCiteRegistry();
    const entry = store.indexPassage("pair-1", "p-three", "hash-1", passage.text);
    const spans = citeSpansOf(passage.text);
    expect(spans.length).toBeGreaterThan(20);
    expect(entry.number).not.toBeNull();

    const times = new Set<number>();
    for (const span of spans) {
      const resolved = store.resolveShort(
        "pair-1",
        entry.number ?? 0,
        span.index,
        entry.checkOf(span.index),
      );
      expect(resolved.status).toBe("ok");
      if (resolved.status !== "ok") continue;
      expect(resolved.span).toEqual({ start: span.start, end: span.end });

      const citation = citing.citeQuote("p-three", resolved.quote, resolved.span);
      expect(citation?.check).toBe("found");
      expect(citation?.location?.kind).toBe("time");
      if (citation?.location?.kind === "time") {
        times.add(citation.location.from);
      }
    }
    // Repeated phrases resolve to their distinct cue timestamps rather than colliding on one cue.
    expect(times.size).toBeGreaterThan(10);
  });
});
