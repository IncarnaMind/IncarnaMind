import { describe, expect, test } from "vitest";
import type { NamedNote } from "../../src/core/agents/proposals";
import {
  rejectsUpdateCitationDelete,
  tightenStopCitationSpaces,
} from "../../src/core/agents/updateCitationGuard";
import { CITATION_NODE } from "../../src/core/api";
import type { NodeJSON } from "../../src/shared/blockJson";

const noteWith = (...paragraphs: string[]): NamedNote =>
  ({
    paragraphs: paragraphs.map((text, index) => ({
      name: `¶${index + 1}`,
      blockId: `b${index + 1}`,
      text,
    })),
  }) as unknown as NamedNote;

describe("Update the sentence core guards (#4285)", () => {
  test("refuses remove, empty/citation-only rewrites, and sentence deletion in a multi-sentence paragraph", () => {
    const single = noteWith(
      "The Supplier pays a 5% early-termination fee if it cancels before completion.[kept:1]",
    );
    expect(rejectsUpdateCitationDelete([{ kind: "remove", at: 0 }], single)).toBe(true);
    expect(rejectsUpdateCitationDelete([{ kind: "rewrite", at: 0, text: "   " }], single)).toBe(
      true,
    );
    expect(
      rejectsUpdateCitationDelete([{ kind: "rewrite", at: 0, text: "[cite:abc12345]" }], single),
    ).toBe(true);
    expect(
      rejectsUpdateCitationDelete(
        [
          {
            kind: "rewrite",
            at: 0,
            text: "For the Supplier, the notice period is forty-five (45) days[cite:abc12345].",
          },
        ],
        single,
      ),
    ).toBe(false);

    const twoSentences = noteWith(
      "Governing law is England and Wales. The Supplier pays a 5% early-termination fee[kept:1].",
    );
    expect(
      rejectsUpdateCitationDelete(
        [{ kind: "rewrite", at: 0, text: "Governing law is England and Wales." }],
        twoSentences,
      ),
    ).toBe(true);
    expect(
      rejectsUpdateCitationDelete(
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Governing law is England and Wales. Notice is forty-five (45) days[cite:abc12345].",
          },
        ],
        twoSentences,
      ),
    ).toBe(false);
  });

  test("tightens an added space right before a Citation that stands before closing punctuation", () => {
    const cite: NodeJSON = { type: CITATION_NODE, attrs: { id: "c1" } };
    const blocks: NodeJSON[] = [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "For the Supplier, the notice period is forty-five (45) days " },
          cite,
          { type: "text", text: "." },
        ],
      },
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "Initial delivery is scheduled for November 30, 2026 at the Rotterdam depot ",
          },
          cite,
          { type: "text", text: "." },
        ],
      },
    ];
    const tightened = tightenStopCitationSpaces(blocks);
    expect(tightened[0]?.content).toEqual([
      { type: "text", text: "For the Supplier, the notice period is forty-five (45) days" },
      cite,
      { type: "text", text: "." },
    ]);
    expect(tightened[1]?.content).toEqual([
      {
        type: "text",
        text: "Initial delivery is scheduled for November 30, 2026 at the Rotterdam depot",
      },
      cite,
      { type: "text", text: "." },
    ]);
  });
});
