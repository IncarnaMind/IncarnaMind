import { getSchema } from "@tiptap/core";
import { prosemirrorToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  ChangeRefused,
  type NamedNote,
  namedNote,
  proposeNamed,
} from "../../src/core/agents/proposals";
import {
  rejectsUpdateCitationDelete,
  tightenStopCitationSpaces,
  tightenStopCitationText,
} from "../../src/core/agents/updateCitationGuard";
import { CITATION_NODE, MIND_CONTENT_FIELD } from "../../src/core/api";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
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

  test("tightens space before stop Citation markers in ordinary rewrites without touching code", () => {
    expect(tightenStopCitationText("The fee is 7% [1].", true)).toBe("The fee is 7%[1].");
    expect(tightenStopCitationText("The fee is 7% [1][2] .", true)).toBe("The fee is 7%[1][2] .");
    expect(tightenStopCitationText("Keep `code [1].` and fix days [1].", true)).toBe(
      "Keep `code [1].` and fix days[1].",
    );
    expect(tightenStopCitationText("The fee is 7% [1].", false)).toBe("The fee is 7% [1].");
  });

  test("proposeNamed tightens ordinary paragraph rewrites and refuses table row deletion on updateCitation", () => {
    const schema = getSchema(noteExtensions());
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    prosemirrorToYXmlFragment(
      schema.nodeFromJSON({
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { id: "p1" },
            content: [{ type: "text", text: "The fee is 5%." }],
          },
          {
            type: "table",
            attrs: { id: "t1" },
            content: [
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableHeader",
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "h1" },
                        content: [{ type: "text", text: "Clause" }],
                      },
                    ],
                  },
                  {
                    type: "tableHeader",
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "h2" },
                        content: [{ type: "text", text: "Terms" }],
                      },
                    ],
                  },
                ],
              },
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "c1" },
                        content: [{ type: "text", text: "Notice" }],
                      },
                    ],
                  },
                  {
                    type: "tableCell",
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "c2" },
                        content: [{ type: "text", text: "Sixty days." }],
                      },
                    ],
                  },
                ],
              },
              {
                type: "tableRow",
                content: [
                  {
                    type: "tableCell",
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "c3" },
                        content: [{ type: "text", text: "Fee" }],
                      },
                    ],
                  },
                  {
                    type: "tableCell",
                    content: [
                      {
                        type: "paragraph",
                        attrs: { id: "c4" },
                        content: [{ type: "text", text: "5% fee." }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
      blocks,
    );

    const cited = (token: string) =>
      token === "tok1"
        ? {
            citable: true as const,
            minted: { documentId: "doc1", quote: "The fee is 7%.", pageFrom: 1 },
            attributes: {
              id: "cit1",
              passageId: "p-tok1",
              documentId: "doc1",
              documentName: "Contract.md",
              contentHash: "hash-doc1",
              quote: "The fee is 7%.",
              pageFrom: 1,
              pageTo: 1,
              check: "found",
            },
          }
        : null;
    let seq = 0;
    const baseOptions = {
      request: "req-1",
      made: {
        source: "outside-agent" as const,
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-12-09T00:00:00.000Z",
      },
      cited,
      notFound: "[not found]",
      newId: () => `id-${++seq}`,
      updateCitation: true,
    };

    const noteBefore = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
    const tableIndex = noteBefore.paragraphs.findIndex((p) => p.table);
    expect(tableIndex).toBeGreaterThan(-1);

    // Omitting a body row in a whole-table rewrite is refused when updateCitation is true.
    let tableError: unknown = null;
    try {
      doc.transact(() =>
        proposeNamed(
          blocks,
          noteBefore,
          [
            {
              kind: "rewrite",
              at: tableIndex,
              text: "| Clause | Terms |\n| --- | --- |\n| Notice | Forty-five days. |",
            },
          ],
          baseOptions,
        ),
      );
    } catch (error) {
      tableError = error;
    }
    expect(tableError).toBeInstanceOf(ChangeRefused);
    expect((tableError as ChangeRefused).key).toBe("agents.propose.updateCitationNoDelete");

    // Ordinary paragraph rewrite with a space before the Citation before "." tightens to no space.
    const written = doc.transact(() =>
      proposeNamed(
        blocks,
        noteBefore,
        [{ kind: "rewrite", at: 0, text: "The fee is 7% [cite:tok1]." }],
        baseOptions,
      ),
    );
    expect(written.waiting).toBeGreaterThan(0);
    const after = (yXmlFragmentToProsemirrorJSON(blocks) as { content?: NodeJSON[] }).content ?? [];
    const firstContent = after[0]?.content ?? [];
    const citeIndex = firstContent.findIndex((node: NodeJSON) => node.type === CITATION_NODE);
    expect(citeIndex).toBeGreaterThan(0);
    expect(firstContent[citeIndex - 1]?.text?.endsWith(" ")).toBe(false);
    expect(firstContent[citeIndex + 1]?.text?.startsWith(".")).toBe(true);
  });
});
