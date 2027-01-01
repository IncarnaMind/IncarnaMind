import { getSchema, type JSONContent } from "@tiptap/core";
import { prosemirrorToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import { describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { AgentRefusedError } from "../../src/core/agents/access";
import { CONVERSATION_TOOLS, type ConversationRun } from "../../src/core/agents/askedChecks";
import {
  parseNoteRequestPurpose,
  type UpdateCitationTarget,
} from "../../src/core/agents/noteAskPurpose";
import {
  ChangeRefused,
  type CitedToken,
  type NamedChange,
  namedNote,
  proposeNamed,
} from "../../src/core/agents/proposals";
import { withoutStaleCites } from "../../src/core/agents/updateCitationFiles";
import {
  assertUpdateCitationScope,
  updateCitationWaits,
} from "../../src/core/agents/updateCitationGuard";
import { withNamedWords } from "../../src/core/agents/updateCitationSpan";
import {
  CITATION_NODE,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_ATTRIBUTE,
} from "../../src/core/api";
import { setProposal } from "../../src/core/proposals/write";
import { writeAccepted } from "../../src/renderer/src/editor/arrivedChanges";
import { groupChangeCards } from "../../src/renderer/src/editor/changeCards";
import {
  citationSentenceSpan,
  sentenceAround,
  sentenceForUpdate,
} from "../../src/renderer/src/editor/citationSentence";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import { proposalsIn } from "../../src/renderer/src/editor/proposalReview";
import type { NodeJSON } from "../../src/shared/blockJson";
import { updateCitationRequestWords } from "../../src/shared/fixRequest";
import { translate } from "../../src/shared/i18n";
import {
  decideProposals,
  followsOf,
  outOfDateProposals,
  pendingProposals,
  readProposalAttribute,
  recordedTarget,
  resolveProposals,
} from "../../src/shared/proposals";
import { agentAccessWith } from "../helpers/fakeAgentAccess";
import { ORIGINAL, proposedTwoSpans, REWRITTEN, wordsOf } from "../helpers/staleCitationRewrite";

const schema = getSchema(noteExtensions());

const V1 = "hash-docA-v1";
const V2 = "hash-docA-v2";
const OTHER_DOC_HASH = "hash-docB-v1";

function citeNode(id: string, documentId: string, contentHash: string, quote: string): JSONContent {
  return {
    type: CITATION_NODE,
    attrs: {
      id,
      passageId: `p-${id}`,
      documentId,
      documentName: documentId === "docA" ? "Contract.md" : "Schedule.md",
      contentHash,
      quote,
      pageFrom: 1,
      pageTo: 1,
      check: "found",
    },
  };
}

function makeNote(content: JSONContent[]) {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  prosemirrorToYXmlFragment(schema.nodeFromJSON({ type: "doc", content }), blocks);
  return { doc, blocks };
}

function citedToken(token: string): CitedToken | null {
  if (token === "v2tok") {
    return {
      citable: true,
      minted: { documentId: "docA", quote: "Notice period is forty-five days.", pageFrom: 1 },
      attributes: {
        id: "cit-v2",
        passageId: "p-v2",
        documentId: "docA",
        documentName: "Contract.md",
        contentHash: V2,
        quote: "Notice period is forty-five days.",
        pageFrom: 1,
        pageTo: 1,
        check: "found",
      },
    };
  }
  if (token === "v1tok") {
    return {
      citable: true,
      minted: { documentId: "docA", quote: "Notice period is sixty days.", pageFrom: 1 },
      attributes: {
        id: "cit-v1-new",
        passageId: "p-v1",
        documentId: "docA",
        documentName: "Contract.md",
        contentHash: V1,
        quote: "Notice period is sixty days.",
        pageFrom: 1,
        pageTo: 1,
        check: "found",
      },
    };
  }
  if (token === "otherdoc") {
    return {
      citable: true,
      minted: { documentId: "docB", quote: "Fee is 5%.", pageFrom: 1 },
      attributes: {
        id: "cit-docB-new",
        passageId: "p-docB",
        documentId: "docB",
        documentName: "Schedule.md",
        contentHash: OTHER_DOC_HASH,
        quote: "Fee is 5%.",
        pageFrom: 1,
        pageTo: 1,
        check: "found",
      },
    };
  }
  return null;
}

function runPropose(
  doc: Y.Doc,
  blocks: Y.XmlFragment,
  changes: readonly NamedChange[],
  target: UpdateCitationTarget,
  cannotCite = false,
): { ok: true; waiting: number } | { ok: false; key: string } {
  const note = namedNote(blocks, { citation: () => null, waiting: "", busy: "" });
  let seq = 0;
  try {
    const written = doc.transact(() =>
      proposeNamed(blocks, note, changes, {
        request: "req-update",
        made: {
          source: "outside-agent",
          agent: "Claude Code",
          pairingId: "pair-1",
          createdAt: "2026-12-09T00:00:00.000Z",
        },
        cited: citedToken,
        notFound: "[not found]",
        newId: () => `id-${++seq}`,
        updateCitation: { kind: "update-citation", target },
        cannotCite,
      }),
    );
    return { ok: true, waiting: written.waiting };
  } catch (error) {
    if (error instanceof ChangeRefused) return { ok: false, key: error.key };
    throw error;
  }
}

describe("Update the sentence core guard (#4285)", () => {
  const twoSentenceDoc = (): JSONContent[] => [
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        { type: "text", text: "Governing law is England and Wales " },
        citeNode("c-keep", "docB", OTHER_DOC_HASH, "England and Wales"),
        { type: "text", text: ". Notice period is sixty days" },
        citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
        { type: "text", text: "." },
      ],
    },
    {
      type: "paragraph",
      attrs: { id: "p2" },
      content: [{ type: "text", text: "Other paragraph stays untouched." }],
    },
  ];

  const twoSentenceTarget: UpdateCitationTarget = {
    blockId: "p1",
    before: "Governing law is England and Wales . ",
    sentence: "Notice period is sixty days.",
    after: "",
    documentId: "docA",
    newContentHash: V2,
    citationId: "c-stale",
  };

  test("refuses re-cite only, neighbouring sentence rewrite, other paragraph edit, and deletion", () => {
    // 1. Re-cite only without changing words
    {
      const { doc, blocks } = makeNote(twoSentenceDoc());
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Governing law is England and Wales [kept:1]. Notice period is sixty days[cite:v2tok].",
          },
        ],
        twoSentenceTarget,
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationUnchanged" });
    }

    // 2. Re-cite only with an added stray space before punctuation
    {
      const { doc, blocks } = makeNote(twoSentenceDoc());
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Governing law is England and Wales [kept:1]. Notice period is sixty days [cite:v2tok].",
          },
        ],
        twoSentenceTarget,
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationUnchanged" });
    }

    // 3. Rewrites another sentence in the same paragraph
    {
      const { doc, blocks } = makeNote(twoSentenceDoc());
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Governing law is Scotland [kept:1]. Notice period is forty-five days[cite:v2tok].",
          },
        ],
        twoSentenceTarget,
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationOutside" });
    }

    // 4. Drops the user's space before the untouched Citation in the neighbouring sentence (B3)
    {
      const { doc, blocks } = makeNote(twoSentenceDoc());
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Governing law is England and Wales[kept:1]. Notice period is forty-five days[cite:v2tok].",
          },
        ],
        twoSentenceTarget,
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationOutside" });
    }

    // 5. Drops the untouched Citation in the neighbouring sentence
    {
      const { doc, blocks } = makeNote(twoSentenceDoc());
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Governing law is England and Wales . Notice period is forty-five days[cite:v2tok].",
          },
        ],
        twoSentenceTarget,
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationOutside" });
    }

    // 6. Touches another paragraph
    {
      const { doc, blocks } = makeNote(twoSentenceDoc());
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Governing law is England and Wales [kept:1]. Notice period is forty-five days[cite:v2tok].",
          },
          { kind: "rewrite", at: 1, text: "Other paragraph was altered." },
        ],
        twoSentenceTarget,
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationOutside" });
    }

    // 7. Rewrites the cited sentence without citing the new version (no cite / v1 cite / other doc)
    for (const badText of [
      "Governing law is England and Wales [kept:1]. Notice period is forty-five days.",
      "Governing law is England and Wales [kept:1]. Notice period is forty-five days[cite:v1tok].",
      "Governing law is England and Wales [kept:1]. Notice period is forty-five days[cite:otherdoc].",
      "Governing law is England and Wales [kept:1]. Notice period is forty-five days[kept:2][cite:v2tok].",
    ]) {
      const { doc, blocks } = makeNote(twoSentenceDoc());
      const res = runPropose(
        doc,
        blocks,
        [{ kind: "rewrite", at: 0, text: badText }],
        twoSentenceTarget,
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationNeedNewCite" });
    }

    // 8. Removes the paragraph or leaves the cited sentence empty
    {
      const { doc, blocks } = makeNote(twoSentenceDoc());
      expect(runPropose(doc, blocks, [{ kind: "remove", at: 0 }], twoSentenceTarget)).toEqual({
        ok: false,
        key: "agents.propose.updateCitationEmpty",
      });
      expect(
        runPropose(
          doc,
          blocks,
          [
            {
              kind: "rewrite",
              at: 0,
              text: "Governing law is England and Wales [kept:1]. [cite:v2tok]",
            },
          ],
          twoSentenceTarget,
        ),
      ).toEqual({ ok: false, key: "agents.propose.updateCitationEmpty" });
    }
  });

  test("preserves spaces in neighbouring sentences (B3) and accepts valid, unrelated, abbreviation, and Chinese rewrites", () => {
    // Valid rewrite keeps the user's space before [kept:1] untouched
    {
      const { doc, blocks } = makeNote(twoSentenceDoc());
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Governing law is England and Wales [kept:1]. Notice period is forty-five days[cite:v2tok].",
          },
        ],
        twoSentenceTarget,
      );
      expect(res.ok).toBe(true);
      const after =
        (yXmlFragmentToProsemirrorJSON(blocks) as { content?: NodeJSON[] }).content ?? [];
      const firstText = after[0]?.content?.[0]?.text ?? "";
      expect(firstText).toBe("Governing law is England and Wales ");
    }

    // Unrelated replacement of the cited sentence still passes (a)-(c)
    {
      const { doc, blocks } = makeNote(twoSentenceDoc());
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Governing law is England and Wales [kept:1]. Delivery occurs at Hamburg port[cite:v2tok].",
          },
        ],
        twoSentenceTarget,
      );
      expect(res.ok).toBe(true);
    }

    // Abbreviations ("approx. Sixty days…", "the U.S. Treasury", "Jan. Fifteenth") land cleanly
    for (const abbrevText of [
      "Governing law is England and Wales [kept:1]. Notice is approx. Forty-five days from receipt[cite:v2tok].",
      "Governing law is England and Wales [kept:1]. Payment follows the U.S. Treasury schedule[cite:v2tok].",
      "Governing law is England and Wales [kept:1]. The cutoff is Jan. Fifteenth each year[cite:v2tok].",
    ]) {
      const { doc, blocks } = makeNote(twoSentenceDoc());
      const res = runPropose(
        doc,
        blocks,
        [{ kind: "rewrite", at: 0, text: abbrevText }],
        twoSentenceTarget,
      );
      expect(res.ok).toBe(true);
    }

    // Chinese sentences (no spaces between sentences, and two Chinese clauses merged inside cited span)
    {
      const { doc, blocks } = makeNote([
        {
          type: "paragraph",
          attrs: { id: "zh1" },
          content: [
            { type: "text", text: "本协议适用英国法律" },
            citeNode("zh-keep", "docB", OTHER_DOC_HASH, "英国法律"),
            { type: "text", text: "。通知期为六十天。须书面通知" },
            citeNode("zh-stale", "docA", V1, "通知期为六十天。须书面通知"),
            { type: "text", text: "。" },
          ],
        },
      ]);
      const zhTarget: UpdateCitationTarget = {
        blockId: "zh1",
        before: "本协议适用英国法律。",
        sentence: "通知期为六十天。须书面通知。",
        after: "",
        documentId: "docA",
        newContentHash: V2,
        citationId: "zh-stale",
      };
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "本协议适用英国法律[kept:1]。通知期改为四十五天并须书面送达[cite:v2tok]。",
          },
        ],
        zhTarget,
      );
      expect(res.ok).toBe(true);
    }
  });

  test("works on a list item, a table cell, a heading, and a sentence with two Citations where one is stale", () => {
    // List item
    {
      const { doc, blocks } = makeNote([
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "li1" },
                  content: [
                    { type: "text", text: "Notice is sixty days" },
                    citeNode("c-li", "docA", V1, "Notice is sixty days."),
                    { type: "text", text: "." },
                  ],
                },
              ],
            },
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  attrs: { id: "li2" },
                  content: [{ type: "text", text: "Second item unchanged." }],
                },
              ],
            },
          ],
        },
      ]);
      const liTarget: UpdateCitationTarget = {
        blockId: "li1",
        before: "",
        sentence: "Notice is sixty days.",
        after: "",
        documentId: "docA",
        newContentHash: V2,
        citationId: "c-li",
      };
      expect(
        runPropose(
          doc,
          blocks,
          [{ kind: "rewrite", at: 0, text: "Notice is forty-five days[cite:v2tok]." }],
          liTarget,
        ).ok,
      ).toBe(true);
    }

    // Table cell (whole-table rewrite omitting a row refused; updating only that cell passes)
    {
      const tableDoc: JSONContent[] = [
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
                      content: [
                        { type: "text", text: "Sixty days" },
                        citeNode("c-cell", "docA", V1, "Sixty days."),
                        { type: "text", text: "." },
                      ],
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
      ];
      const cellTarget: UpdateCitationTarget = {
        blockId: "c2",
        before: "",
        sentence: "Sixty days.",
        after: "",
        documentId: "docA",
        newContentHash: V2,
        citationId: "c-cell",
      };

      const { doc: d1, blocks: b1 } = makeNote(tableDoc);
      const n1 = namedNote(b1, { citation: () => null, waiting: "", busy: "" });
      const tableIdx = n1.paragraphs.findIndex((p) => p.table);
      expect(
        runPropose(
          d1,
          b1,
          [
            {
              kind: "rewrite",
              at: tableIdx,
              text: "| Clause | Terms |\n| --- | --- |\n| Notice | Forty-five days[cite:v2tok]. |",
            },
          ],
          cellTarget,
        ),
      ).toEqual({ ok: false, key: "agents.propose.updateCitationOutside" });

      const { doc: d2, blocks: b2 } = makeNote(tableDoc);
      const n2 = namedNote(b2, { citation: () => null, waiting: "", busy: "" });
      const cellIdx = n2.paragraphs.findIndex((p) => p.blockId === "c2");
      expect(
        runPropose(
          d2,
          b2,
          [{ kind: "rewrite", at: cellIdx, text: "Forty-five days[cite:v2tok]." }],
          cellTarget,
        ).ok,
      ).toBe(true);
    }

    // Heading (both plain rewrite and Markdown ## replacement pass)
    {
      const headingDoc = (): JSONContent[] => [
        {
          type: "heading",
          attrs: { id: "hd1", level: 2 },
          content: [
            { type: "text", text: "Notice is sixty days" },
            citeNode("c-hd", "docA", V1, "Notice is sixty days"),
          ],
        },
      ];
      const hdTarget: UpdateCitationTarget = {
        blockId: "hd1",
        before: "",
        sentence: "Notice is sixty days",
        after: "",
        documentId: "docA",
        newContentHash: V2,
        citationId: "c-hd",
      };
      const { doc: d1, blocks: b1 } = makeNote(headingDoc());
      expect(
        runPropose(
          d1,
          b1,
          [{ kind: "rewrite", at: 0, text: "Notice is forty-five days[cite:v2tok]" }],
          hdTarget,
        ).ok,
      ).toBe(true);

      const { doc: d2, blocks: b2 } = makeNote(headingDoc());
      expect(
        runPropose(
          d2,
          b2,
          [{ kind: "rewrite", at: 0, text: "## Notice is forty-five days[cite:v2tok]" }],
          hdTarget,
        ).ok,
      ).toBe(true);
    }

    // Sentence with two Citations where one is stale (docA v1) and one is current (docB)
    {
      const { doc, blocks } = makeNote([
        {
          type: "paragraph",
          attrs: { id: "p-two" },
          content: [
            { type: "text", text: "Notice is sixty days" },
            citeNode("c-stale-a", "docA", V1, "Notice is sixty days."),
            { type: "text", text: " and fee is 5%" },
            citeNode("c-fresh-b", "docB", OTHER_DOC_HASH, "Fee is 5%."),
            { type: "text", text: "." },
          ],
        },
      ]);
      const twoCiteTarget: UpdateCitationTarget = {
        blockId: "p-two",
        before: "",
        sentence: "Notice is sixty days and fee is 5%.",
        after: "",
        documentId: "docA",
        newContentHash: V2,
        citationId: "c-stale-a",
      };
      expect(
        runPropose(
          doc,
          blocks,
          [
            {
              kind: "rewrite",
              at: 0,
              text: "Notice is forty-five days[cite:v2tok] and fee is 5%[kept:2].",
            },
          ],
          twoCiteTarget,
        ).ok,
      ).toBe(true);
    }
  });

  test("refuses re-cite only after the person edits the cited sentence during the wait, while honest rewrites still land (#4285 B1 race)", () => {
    // Person inserts "calendar " inside the cited sentence while Update is running:
    // press-time target still has "Notice period is sixty days.", live Note now has
    // "Notice period is sixty calendar days."
    const editedDoc = (sentence: string): JSONContent[] => [
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "Governing law is England and Wales " },
          citeNode("c-keep", "docB", OTHER_DOC_HASH, "England and Wales"),
          { type: "text", text: `. ${sentence}` },
          citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
          { type: "text", text: "." },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: "p2" },
        content: [{ type: "text", text: "Other paragraph stays untouched." }],
      },
    ];

    // Re-cite only on the edited sentence (word added or comma added): refused.
    for (const [edited, echoed] of [
      ["Notice period is sixty calendar days", "Notice period is sixty calendar days[cite:v2tok]."],
      ["Notice period is sixty, days", "Notice period is sixty, days[cite:v2tok]."],
    ] as const) {
      const { doc, blocks } = makeNote(editedDoc(edited));
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: `Governing law is England and Wales [kept:1]. ${echoed}`,
          },
        ],
        twoSentenceTarget,
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationUnchanged" });
    }

    // Honest rewrite after the person edited inside the cited sentence: lands.
    {
      const { doc, blocks } = makeNote(editedDoc("Notice period is sixty calendar days"));
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Governing law is England and Wales [kept:1]. Notice period is forty-five days[cite:v2tok].",
          },
        ],
        twoSentenceTarget,
      );
      expect(res.ok).toBe(true);
    }

    // Honest rewrite after the person edited another paragraph while Update waited: lands.
    {
      const content = twoSentenceDoc();
      content[1] = {
        type: "paragraph",
        attrs: { id: "p2" },
        content: [{ type: "text", text: "Person edited the other paragraph meanwhile." }],
      };
      const { doc, blocks } = makeNote(content);
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Governing law is England and Wales [kept:1]. Notice period is forty-five days[cite:v2tok].",
          },
        ],
        twoSentenceTarget,
      );
      expect(res.ok).toBe(true);
    }
  });

  test("accepts honest rewrites when literal [digits] appear outside the cited sentence", () => {
    for (const [prefix, suffix] of [
      ["See [2019] UKSC 1. ", ""],
      ["", " See para [12] below."],
      ["Under Section [4] ", " and [2019] UKSC 1."],
    ] as const) {
      const { doc, blocks } = makeNote([
        {
          type: "paragraph",
          attrs: { id: "p-legal" },
          content: [
            ...(prefix ? [{ type: "text", text: prefix }] : []),
            { type: "text", text: "Notice period is sixty days" },
            citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
            { type: "text", text: `.${suffix}` },
          ],
        },
      ]);
      const target: UpdateCitationTarget = {
        blockId: "p-legal",
        before: prefix,
        sentence: "Notice period is sixty days.",
        after: suffix,
        documentId: "docA",
        newContentHash: V2,
        citationId: "c-stale",
      };
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: `${prefix}Notice period is forty-five days[cite:v2tok].${suffix}`,
          },
        ],
        target,
      );
      expect(res.ok).toBe(true);
    }

    // Also when a kept Citation sits right after literal [2019] UKSC 1 in the prefix.
    {
      const { doc, blocks } = makeNote([
        {
          type: "paragraph",
          attrs: { id: "p-legal-cite" },
          content: [
            { type: "text", text: "In [2019] UKSC 1 " },
            citeNode("c-keep", "docB", OTHER_DOC_HASH, "UKSC 1"),
            { type: "text", text: ". Notice period is sixty days" },
            citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
            { type: "text", text: ". See para [12] and Section [4]." },
          ],
        },
      ]);
      const target: UpdateCitationTarget = {
        blockId: "p-legal-cite",
        before: "In [2019] UKSC 1 . ",
        sentence: "Notice period is sixty days.",
        after: " See para [12] and Section [4].",
        documentId: "docA",
        newContentHash: V2,
        citationId: "c-stale",
      };
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "In [2019] UKSC 1 [kept:1]. Notice period is forty-five days[cite:v2tok]. See para [12] and Section [4].",
          },
        ],
        target,
      );
      expect(res.ok).toBe(true);
    }

    // A Note that already holds "[" + U+2060 + "2019]" from an earlier AI turn still accepts an honest Update.
    {
      const { doc, blocks } = makeNote([
        {
          type: "paragraph",
          attrs: { id: "p-prev-joiner" },
          content: [
            { type: "text", text: "See [\u20602019] UKSC 1. Notice period is sixty days" },
            citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
            { type: "text", text: "." },
          ],
        },
      ]);
      const target: UpdateCitationTarget = {
        blockId: "p-prev-joiner",
        before: "See [\u20602019] UKSC 1. ",
        sentence: "Notice period is sixty days.",
        after: "",
        documentId: "docA",
        newContentHash: V2,
        citationId: "c-stale",
      };
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "See [2019] UKSC 1. Notice period is forty-five days[cite:v2tok].",
          },
        ],
        target,
      );
      expect(res.ok).toBe(true);
    }

    // Adding U+2060 outside the cited sentence is refused as outside-change, and a joiner-only
    // edit inside the cited sentence is refused as unchanged words.
    {
      const { doc, blocks } = makeNote(twoSentenceDoc());
      expect(
        runPropose(
          doc,
          blocks,
          [
            {
              kind: "rewrite",
              at: 0,
              text: "Gov\u2060erning law is England and Wales [kept:1]. Notice period is forty-five days[cite:v2tok].",
            },
          ],
          twoSentenceTarget,
        ),
      ).toEqual({ ok: false, key: "agents.propose.updateCitationOutside" });
    }
    {
      const { doc, blocks } = makeNote(twoSentenceDoc());
      expect(
        runPropose(
          doc,
          blocks,
          [
            {
              kind: "rewrite",
              at: 0,
              text: "Governing law is England and Wales [kept:1]. Notice period is six\u2060ty days[cite:v2tok].",
            },
          ],
          twoSentenceTarget,
        ),
      ).toEqual({ ok: false, key: "agents.propose.updateCitationUnchanged" });
    }
    // Mid-word U+2060 in a non-empty suffix and a bracket joiner after "[" on a non-pipe line are both refused (#4292).
    {
      const { doc, blocks } = makeNote([
        {
          type: "paragraph",
          attrs: { id: "p-bad-joiner" },
          content: [
            { type: "text", text: "Notice period is sixty days" },
            citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
            { type: "text", text: ". See para [12] below." },
          ],
        },
      ]);
      const target: UpdateCitationTarget = {
        blockId: "p-bad-joiner",
        before: "",
        sentence: "Notice period is sixty days.",
        after: " See para [12] below.",
        documentId: "docA",
        newContentHash: V2,
        citationId: "c-stale",
      };
      expect(
        runPropose(
          doc,
          blocks,
          [
            {
              kind: "rewrite",
              at: 0,
              text: "Notice period is forty-five days[cite:v2tok]. See para [12] be\u2060low.",
            },
          ],
          target,
        ),
      ).toEqual({ ok: false, key: "agents.propose.updateCitationOutside" });
    }
    // Emphasised bracket numbers in the AI's new sentence trigger core's inertBrackets fallback
    // (putting U+2060 after every "[" in the paragraph), and a Note that already holds "[\u2060sic]"
    // must still accept an honest rewrite with plain "[sic]" (#4292).
    {
      const { doc, blocks } = makeNote([
        {
          type: "paragraph",
          attrs: { id: "p-emph-bracket" },
          content: [
            { type: "text", text: "He wrote [sic] here. Notice period is sixty days" },
            citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
            { type: "text", text: "." },
          ],
        },
      ]);
      const target: UpdateCitationTarget = {
        blockId: "p-emph-bracket",
        before: "He wrote [sic] here. ",
        sentence: "Notice period is sixty days.",
        after: "",
        documentId: "docA",
        newContentHash: V2,
        citationId: "c-stale",
      };
      expect(
        runPropose(
          doc,
          blocks,
          [
            {
              kind: "rewrite",
              at: 0,
              text: "He wrote [sic] here. Notice period is forty-five days [**1**][cite:v2tok].",
            },
          ],
          target,
        ).ok,
      ).toBe(true);
    }
    {
      const { doc, blocks } = makeNote([
        {
          type: "paragraph",
          attrs: { id: "p-existing-sic-joiner" },
          content: [
            { type: "text", text: "Quote [\u2060sic] here. Notice period is sixty days" },
            citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
            { type: "text", text: "." },
          ],
        },
      ]);
      const target: UpdateCitationTarget = {
        blockId: "p-existing-sic-joiner",
        before: "Quote [\u2060sic] here. ",
        sentence: "Notice period is sixty days.",
        after: "",
        documentId: "docA",
        newContentHash: V2,
        citationId: "c-stale",
      };
      expect(
        runPropose(
          doc,
          blocks,
          [
            {
              kind: "rewrite",
              at: 0,
              text: "Quote [sic] here. Notice period is forty-five days[cite:v2tok].",
            },
          ],
          target,
        ).ok,
      ).toBe(true);
    }
  });

  test("accepts honest rewrites when a line holds a table pipe and non-numeric brackets (#4285 B1)", () => {
    // 1. Pipe before, 2. Pipe after, 3. Full-width pipe
    for (const [id, prefix, suffix] of [
      ["p-pipe-before", "He wrote [sic] | and so on. ", ""],
      ["p-pipe-after", "", " See [sic] | below."],
      ["p-full-pipe", "He wrote [sic] ｜ and so on. ", ""],
    ] as const) {
      const { doc, blocks } = makeNote([
        {
          type: "paragraph",
          attrs: { id },
          content: [
            ...(prefix ? [{ type: "text", text: prefix }] : []),
            { type: "text", text: "Notice period is sixty days" },
            citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
            { type: "text", text: `.${suffix}` },
          ],
        },
      ]);
      const target: UpdateCitationTarget = {
        blockId: id,
        before: prefix,
        sentence: "Notice period is sixty days.",
        after: suffix,
        documentId: "docA",
        newContentHash: V2,
        citationId: "c-stale",
      };
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: `${prefix}Notice period is forty-five days[cite:v2tok].${suffix}`,
          },
        ],
        target,
      );
      expect(res.ok, id).toBe(true);
    }

    // 4. Another hard-break line holding a pipe and non-numeric bracket
    {
      const { doc, blocks } = makeNote([
        {
          type: "paragraph",
          attrs: { id: "p-hb-pipe" },
          content: [
            { type: "text", text: "He wrote [sic] | top line" },
            { type: "hardBreak" },
            { type: "text", text: "Notice period is sixty days" },
            citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
            { type: "text", text: "." },
          ],
        },
      ]);
      const target: UpdateCitationTarget = {
        blockId: "p-hb-pipe",
        before: "He wrote [sic] | top line\n",
        sentence: "Notice period is sixty days.",
        after: "",
        documentId: "docA",
        newContentHash: V2,
        citationId: "c-stale",
      };
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "He wrote [sic] | top line\nNotice period is forty-five days[cite:v2tok].",
          },
        ],
        target,
      );
      expect(res.ok, "p-hb-pipe").toBe(true);
    }

    // 5. A table cell holding non-numeric brackets (table markdown carries pipes on the cell's line)
    {
      const { doc, blocks } = makeNote([
        {
          type: "table",
          attrs: { id: "tbl-pipe" },
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "th-1" },
                      content: [{ type: "text", text: "Clause" }],
                    },
                  ],
                },
                {
                  type: "tableHeader",
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "th-2" },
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
                      attrs: { id: "tc-1" },
                      content: [{ type: "text", text: "Notice" }],
                    },
                  ],
                },
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      attrs: { id: "tc-2" },
                      content: [
                        { type: "text", text: "Ref [sic] | note. Notice period is sixty days" },
                        citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
                        { type: "text", text: "." },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ]);
      const target: UpdateCitationTarget = {
        blockId: "tc-2",
        before: "Ref [sic] | note. ",
        sentence: "Notice period is sixty days.",
        after: "",
        documentId: "docA",
        newContentHash: V2,
        citationId: "c-stale",
      };
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "| Clause | Terms |\n| --- | --- |\n| Notice | Ref [sic] \\| note. Notice period is forty-five days[cite:v2tok]. |",
          },
        ],
        target,
      );
      expect(res.ok, "tbl-pipe").toBe(true);
    }
  });

  test("rejects retaining an id-less stale Citation beside the fresh one while preserving other Citations", () => {
    const idlessCite = (documentId: string, contentHash: string, quote: string): JSONContent => ({
      type: "citation",
      attrs: {
        documentId,
        documentName: `${documentId}.md`,
        contentHash,
        quote,
        check: "found",
      },
    });
    const noIdTarget: UpdateCitationTarget = {
      blockId: "p-idless",
      before: "",
      sentence: "Notice is sixty days and fee is 5%.",
      after: "",
      documentId: "docA",
      newContentHash: V2,
    };
    const buildNote = () =>
      makeNote([
        {
          type: "paragraph",
          attrs: { id: "p-idless" },
          content: [
            { type: "text", text: "Notice is sixty days" },
            idlessCite("docA", V1, "Notice is sixty days."),
            { type: "text", text: " and fee is 5%" },
            citeNode("c-fresh-b", "docB", OTHER_DOC_HASH, "Fee is 5%."),
            { type: "text", text: "." },
          ],
        },
      ]);

    // Keeping the id-less stale Citation ([kept:1]) alongside the fresh one ([cite:v2tok]): refused.
    {
      const { doc, blocks } = buildNote();
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Notice is forty-five days[kept:1][cite:v2tok] and fee is 5%[kept:2].",
          },
        ],
        noIdTarget,
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationNeedNewCite" });
    }

    // Replacing the id-less stale Citation while preserving docB ([kept:2]): accepted.
    {
      const { doc, blocks } = buildNote();
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Notice is forty-five days[cite:v2tok] and fee is 5%[kept:2].",
          },
        ],
        noIdTarget,
      );
      expect(res.ok).toBe(true);
    }
  });

  test("refuses any write outside the pressed Note under update-citation purpose", () => {
    const t = (key: string) => key;
    const grant = {
      kind: "conversation",
      front: { mindId: "note-a", purpose: { kind: "update-citation" as const } },
    };
    // Write to another Note, create_mind, library sorting, or word export are all refused.
    for (const effect of [
      { action: "write", scope: { kind: "mind", mindId: "note-b" } },
      { action: "write", scope: { kind: "mind", mindId: "" } },
      { action: "write", scope: { kind: "library" } },
      { action: "write", scope: { kind: "output" } },
    ]) {
      expect(() => assertUpdateCitationScope(grant, [effect], t)).toThrow(
        "agents.propose.updateCitationOtherNote",
      );
    }
    // Writing the pressed Note itself or reading anywhere is allowed.
    expect(() =>
      assertUpdateCitationScope(
        grant,
        [
          { action: "read", scope: { kind: "documents" } },
          { action: "write", scope: { kind: "mind", mindId: "note-a" } },
        ],
        t,
      ),
    ).not.toThrow();
    // Ordinary conversation turns without update-citation purpose are unaffected.
    expect(() =>
      assertUpdateCitationScope(
        { kind: "conversation", front: { mindId: "note-a" } },
        [{ action: "write", scope: { kind: "mind", mindId: "note-b" } }],
        t,
      ),
    ).not.toThrow();
  });
});

describe("call()-site update-citation scope enforcement through createAgentAccess (#4285)", () => {
  const grantWith = (purpose?: ConversationRun["front"]["purpose"]): ConversationRun => ({
    kind: "conversation",
    tools: [...CONVERSATION_TOOLS, "search"],
    front: {
      mindId: "note-front",
      selection: null,
      words: "Update the cited sentence.",
      folder: "/tmp/conv-folder",
      ...(purpose && { purpose }),
    },
  });

  const makeScopedAccess = (purpose?: ConversationRun["front"]["purpose"]) => {
    const spies = {
      createMind: vi.fn(),
      saveWordFile: vi.fn(),
      handOver: vi.fn(),
      publishCanvas: vi.fn(),
      search: vi.fn(async () => []),
    };
    const access = agentAccessWith(
      {
        createMind: spies.createMind as never,
        saveWordFile: spies.saveWordFile as never,
        wordFile: spies.saveWordFile as never,
        handOver: spies.handOver as never,
        canvases: {
          list: () => [],
          get: () => null,
          version: vi.fn() as never,
          publish: spies.publishCanvas as never,
          update: spies.publishCanvas as never,
        },
        search: spies.search,
      },
      grantWith(purpose),
    );
    return { access, spies };
  };

  test("refuses create_mind at call() under update-citation purpose", async () => {
    const { access, spies } = makeScopedAccess({ kind: "update-citation" });
    await expect(
      access.createMind({ title: "Side note", markdown: "Hello.", folderId: "coast" }),
    ).rejects.toMatchObject({
      name: AgentRefusedError.name,
      problem: "invalid",
      message: /only update the note whose citation was pressed/,
    });
    expect(spies.createMind).not.toHaveBeenCalled();
  });

  test("refuses save_as_word at call() under update-citation purpose", async () => {
    const { access, spies } = makeScopedAccess({ kind: "update-citation" });
    await expect(access.saveAsWord({ title: "Brief", markdown: "Summary." })).rejects.toMatchObject(
      {
        name: AgentRefusedError.name,
        problem: "invalid",
        message: /only update the note whose citation was pressed/,
      },
    );
    expect(spies.saveWordFile).not.toHaveBeenCalled();
  });

  test("refuses hand_over_file at call() under update-citation purpose", async () => {
    const { access, spies } = makeScopedAccess({ kind: "update-citation" });
    await expect(
      access.handOverFile({ path: "/tmp/conv-folder/out.xlsx", folderId: "coast" }),
    ).rejects.toMatchObject({
      name: AgentRefusedError.name,
      problem: "invalid",
      message: /only update the note whose citation was pressed/,
    });
    expect(spies.handOver).not.toHaveBeenCalled();
  });

  test("refuses publish_canvas at call() under update-citation purpose", async () => {
    const { access, spies } = makeScopedAccess({ kind: "update-citation" });
    await expect(
      access.publishCanvas({
        title: "Diagram",
        kind: "html",
        source: "<p>Hi</p>",
        folderId: "coast",
      } as never),
    ).rejects.toMatchObject({
      name: AgentRefusedError.name,
      problem: "invalid",
      message: /only update the note whose citation was pressed/,
    });
    expect(spies.publishCanvas).not.toHaveBeenCalled();
  });

  test("leaves reads open under update-citation", async () => {
    const { access, spies } = makeScopedAccess({ kind: "update-citation" });
    await expect(access.search({ query: "notice" })).resolves.toMatchObject({ passages: [] });
    expect(spies.search).toHaveBeenCalledOnce();
  });
});

describe("#4292 Part B Update-the-sentence follow-ups", () => {
  const findCitationPos = (pmDoc: ReturnType<typeof schema.nodeFromJSON>, citeId: string) => {
    let found: number | undefined;
    pmDoc.descendants((node, pos) => {
      if (node.type.name === CITATION_NODE && node.attrs.id === citeId) {
        found = pos;
        return false;
      }
      return true;
    });
    if (found === undefined) throw new Error(`Citation ${citeId} not found.`);
    return found;
  };

  test("abbreviations at a sentence end never swallow the neighbouring sentence into Update's span (#4292 B1)", () => {
    const cases: [string, string, string, string, string][] = [
      [
        "p-dec",
        "Notice is due on 5 Dec. ",
        "The fee is 5 per cent",
        "Notice is due on 6 Dec. The fee is 7 per cent[cite:v2tok].",
        "Notice is due on 5 Dec. The fee is 7 per cent[cite:v2tok].",
      ],
      [
        "p-dept",
        "Contact the dept. ",
        "Fees are 5 per cent",
        "Contact the office. Fees are 7 per cent[cite:v2tok].",
        "Contact the dept. Fees are 7 per cent[cite:v2tok].",
      ],
      [
        "p-us-gov",
        "Our office is in the U.S. ",
        "The fees apply",
        "Our office is in the U.K. The fees rose[cite:v2tok].",
        "Our office is in the U.S. The fees rose[cite:v2tok].",
      ],
      [
        "p-us-zh",
        "Terms apply in the U.S. ",
        "费用为5%",
        "Terms apply in the U.K. 费用为7%[cite:v2tok]。",
        "Terms apply in the U.S. 费用为7%[cite:v2tok]。",
      ],
    ];
    for (const [id, before, sentenceBody, badRewrite, goodRewrite] of cases) {
      const stop = sentenceBody.includes("费用") ? "。" : ".";
      const content: JSONContent[] = [
        {
          type: "paragraph",
          attrs: { id },
          content: [
            { type: "text", text: `${before}${sentenceBody}` },
            citeNode("c-stale", "docA", V1, `${sentenceBody}${stop}`),
            { type: "text", text: stop },
          ],
        },
      ];
      const pmDoc = schema.nodeFromJSON({ type: "doc", content });
      const pos = findCitationPos(pmDoc, "c-stale");
      const span = citationSentenceSpan(pmDoc, pos);
      expect(span, id).toEqual({
        blockId: id,
        before,
        sentence: `${sentenceBody}${stop}`,
        after: "",
      });
      expect(sentenceForUpdate(pmDoc, pos)?.text.replaceAll("\ufffc", ""), id).toBe(
        `${sentenceBody}${stop}`,
      );
      expect(sentenceAround(pmDoc, pos)?.text.replaceAll("\ufffc", ""), id).toBe(
        `${sentenceBody}${stop}`,
      );
      if (!span) throw new Error(`Expected span for ${id}`);
      const bad = makeNote(content);
      expect(
        runPropose(bad.doc, bad.blocks, [{ kind: "rewrite", at: 0, text: badRewrite }], {
          ...span,
          documentId: "docA",
          newContentHash: V2,
          citationId: "c-stale",
        }),
        `${id}-bad`,
      ).toEqual({ ok: false, key: "agents.propose.updateCitationOutside" });

      const good = makeNote(content);
      expect(
        runPropose(good.doc, good.blocks, [{ kind: "rewrite", at: 0, text: goodRewrite }], {
          ...span,
          documentId: "docA",
          newContentHash: V2,
          citationId: "c-stale",
        }).ok,
        `${id}-good`,
      ).toBe(true);
    }
  });

  test("leading Citation in a paragraph, heading, list item, or hard-break line names its own sentence and accepts honest rewrites", () => {
    const leadingParagraph: JSONContent[] = [
      {
        type: "paragraph",
        attrs: { id: "p-lead" },
        content: [
          citeNode("c-lead", "docA", V1, "Notice is sixty days."),
          { type: "text", text: " Notice is sixty days. Second sentence stays." },
        ],
      },
    ];
    const pmPara = schema.nodeFromJSON({ type: "doc", content: leadingParagraph });
    const leadPos = findCitationPos(pmPara, "c-lead");
    // sentenceAround stays identical to main for Checks/sign-off; only the Update path takes leading Citations.
    expect(sentenceAround(pmPara, leadPos)).toBeNull();
    expect(sentenceForUpdate(pmPara, leadPos)).not.toBeNull();
    const leadSpan = citationSentenceSpan(pmPara, leadPos);
    expect(leadSpan).toEqual({
      blockId: "p-lead",
      before: "",
      sentence: " Notice is sixty days.",
      after: " Second sentence stays.",
    });
    if (!leadSpan) throw new Error("Expected leadSpan");
    for (const rewritten of [
      "Notice is forty-five days[cite:v2tok]. Second sentence stays.",
      "[cite:v2tok] Notice is forty-five days. Second sentence stays.",
    ]) {
      const { doc, blocks } = makeNote(leadingParagraph);
      const res = runPropose(doc, blocks, [{ kind: "rewrite", at: 0, text: rewritten }], {
        ...leadSpan,
        documentId: "docA",
        newContentHash: V2,
        citationId: "c-lead",
      });
      expect(res.ok, rewritten).toBe(true);
    }

    // Heading and list item starting with a Citation also produce a non-null range and span.
    const headingAndList: JSONContent[] = [
      {
        type: "heading",
        attrs: { id: "h-lead", level: 2 },
        content: [
          citeNode("c-head", "docA", V1, "Sixty-day notice"),
          { type: "text", text: " Sixty-day notice" },
        ],
      },
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                attrs: { id: "li-lead" },
                content: [
                  citeNode("c-list", "docA", V1, "Sixty days for Supplier."),
                  { type: "text", text: " Sixty days for Supplier." },
                ],
              },
            ],
          },
        ],
      },
    ];
    const pmHL = schema.nodeFromJSON({ type: "doc", content: headingAndList });
    expect(sentenceAround(pmHL, findCitationPos(pmHL, "c-head"))).toBeNull();
    expect(sentenceForUpdate(pmHL, findCitationPos(pmHL, "c-head"))).not.toBeNull();
    expect(citationSentenceSpan(pmHL, findCitationPos(pmHL, "c-head"))?.blockId).toBe("h-lead");
    expect(sentenceAround(pmHL, findCitationPos(pmHL, "c-list"))).toBeNull();
    expect(sentenceForUpdate(pmHL, findCitationPos(pmHL, "c-list"))).not.toBeNull();
    expect(citationSentenceSpan(pmHL, findCitationPos(pmHL, "c-list"))?.blockId).toBe("li-lead");

    // Hard-break line starting with a Citation names line 2 (not line 1) for Update while sentenceAround keeps main's behaviour.
    const hbDoc: JSONContent[] = [
      {
        type: "paragraph",
        attrs: { id: "p-hb-lead" },
        content: [
          { type: "text", text: "Line one stays" },
          citeNode("c-line1", "docB", OTHER_DOC_HASH, "Line one stays."),
          { type: "text", text: "." },
          { type: "hardBreak" },
          citeNode("c-line2", "docA", V1, "Notice is sixty days."),
          { type: "text", text: " Notice is sixty days." },
        ],
      },
    ];
    const pmHb = schema.nodeFromJSON({ type: "doc", content: hbDoc });
    const hbPos = findCitationPos(pmHb, "c-line2");
    expect(sentenceAround(pmHb, hbPos)?.text.replaceAll("\ufffc", "")).toBe("Line one stays.\n");
    expect(sentenceForUpdate(pmHb, hbPos)?.text.replaceAll("\ufffc", "")).toBe(
      " Notice is sixty days.",
    );
    const hbSpan = citationSentenceSpan(pmHb, hbPos);
    expect(hbSpan).toEqual({
      blockId: "p-hb-lead",
      before: "Line one stays.\n",
      sentence: " Notice is sixty days.",
      after: "",
    });
    if (!hbSpan) throw new Error("Expected hbSpan");
    {
      const { doc, blocks } = makeNote(hbDoc);
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Line one stays[kept:1].\nNotice is forty-five days[cite:v2tok].",
          },
        ],
        {
          ...hbSpan,
          documentId: "docA",
          newContentHash: V2,
          citationId: "c-line2",
        },
      );
      expect(res.ok).toBe(true);
    }
    // Altering line 1 while rewriting line 2 is still refused as outside-change.
    {
      const { doc, blocks } = makeNote(hbDoc);
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Line one changed[kept:1].\nNotice is forty-five days[cite:v2tok].",
          },
        ],
        {
          ...hbSpan,
          documentId: "docA",
          newContentHash: V2,
          citationId: "c-line2",
        },
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationOutside" });
    }

    // Citation alone on its hard-break line falls back to the sentence on the line above (#4292 B2).
    const loneAfterBreakCases: [string, JSONContent[], string, string, string, string][] = [
      [
        "p-hb-alone-end",
        [
          {
            type: "paragraph",
            attrs: { id: "p-hb-alone-end" },
            content: [
              { type: "text", text: "Notice is due on 5 Dec. The fee is 5 per cent." },
              { type: "hardBreak" },
              citeNode("c-hb-end", "docA", V1, "The fee is 5 per cent."),
            ],
          },
        ],
        "c-hb-end",
        "Notice is due on 5 Dec. ",
        "The fee is 5 per cent.\n",
        "Notice is due on 5 Dec. The fee is 7 per cent[cite:v2tok].",
      ],
      [
        "p-hb-alone-mid",
        [
          {
            type: "paragraph",
            attrs: { id: "p-hb-alone-mid" },
            content: [
              { type: "text", text: "The fee is 5 per cent." },
              { type: "hardBreak" },
              citeNode("c-hb-mid", "docA", V1, "The fee is 5 per cent."),
              { type: "hardBreak" },
              { type: "text", text: "Closing sentence." },
            ],
          },
        ],
        "c-hb-mid",
        "",
        "The fee is 5 per cent.\n",
        "The fee is 7 per cent[cite:v2tok].\nClosing sentence.",
      ],
    ];
    for (const [
      id,
      content,
      citeId,
      expectedBefore,
      expectedSentence,
      rewritten,
    ] of loneAfterBreakCases) {
      const pmDoc = schema.nodeFromJSON({ type: "doc", content });
      const pos = findCitationPos(pmDoc, citeId);
      expect(sentenceForUpdate(pmDoc, pos)?.text.replaceAll("\ufffc", ""), id).toBe(
        expectedSentence,
      );
      const span = citationSentenceSpan(pmDoc, pos);
      expect(span?.before, id).toBe(expectedBefore);
      expect(span?.sentence, id).toBe(expectedSentence);
      if (!span) throw new Error(`Expected span for ${id}`);
      const { doc, blocks } = makeNote(content);
      const res = runPropose(doc, blocks, [{ kind: "rewrite", at: 0, text: rewritten }], {
        ...span,
        documentId: "docA",
        newContentHash: V2,
        citationId: citeId,
      });
      expect(res.ok, id).toBe(true);
    }

    // A Citation in a truly textless Block has no sentence to update.
    const textlessDoc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { id: "p-textless" },
          content: [citeNode("c-only", "docA", V1, "The fee is 5 per cent.")],
        },
      ],
    });
    const onlyPos = findCitationPos(textlessDoc, "c-only");
    expect(sentenceForUpdate(textlessDoc, onlyPos)).toBeNull();
    expect(citationSentenceSpan(textlessDoc, onlyPos)).toBeNull();

    // Adjacent sentence-1 Citation at offset === start stays protected when updating sentence 2.
    const zhAdjacentDoc: JSONContent[] = [
      {
        type: "paragraph",
        attrs: { id: "p-zh-adj" },
        content: [
          { type: "text", text: "第一句。" },
          citeNode("c-zh1", "docA", V1, "第一句。"),
          { type: "text", text: "第二句六十天。" },
          citeNode("c-zh2", "docA", V1, "第二句六十天。"),
        ],
      },
    ];
    {
      const { doc, blocks } = makeNote(zhAdjacentDoc);
      const res = runPropose(
        doc,
        blocks,
        [{ kind: "rewrite", at: 0, text: "第一句。第二句四十五天。[cite:v2tok]" }],
        {
          blockId: "p-zh-adj",
          before: "第一句。",
          sentence: "第二句六十天。",
          after: "",
          documentId: "docA",
          newContentHash: V2,
        },
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationOutside" });
    }
  });

  test("typing before or after the cited sentence after Update lands honest rewrites and still guards outside edits", () => {
    const baseTarget: UpdateCitationTarget = {
      blockId: "p-1",
      before: "Governing law is England and Wales . ",
      sentence: "Notice period is sixty days.",
      after: "",
      documentId: "docA",
      newContentHash: V2,
      citationId: "c-stale",
    };
    const typedBeforeDoc: JSONContent[] = [
      {
        type: "paragraph",
        attrs: { id: "p-1" },
        content: [
          { type: "text", text: "User added prefix. Governing law is England and Wales " },
          citeNode("c-other", "docB", OTHER_DOC_HASH, "Governing law is England and Wales."),
          { type: "text", text: ". Notice period is sixty days" },
          citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
          { type: "text", text: ". User added suffix." },
        ],
      },
    ];
    // Honest rewrite preserving the User's newly typed prefix and suffix: lands (works for Try again too).
    {
      const { doc, blocks } = makeNote(typedBeforeDoc);
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "User added prefix. Governing law is England and Wales [kept:1]. Notice period is forty-five days[cite:v2tok]. User added suffix.",
          },
        ],
        baseTarget,
      );
      expect(res.ok).toBe(true);
    }
    // Dropping the User's newly typed prefix is refused with updateCitationOutside.
    {
      const { doc, blocks } = makeNote(typedBeforeDoc);
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Governing law is England and Wales [kept:1]. Notice period is forty-five days[cite:v2tok]. User added suffix.",
          },
        ],
        baseTarget,
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationOutside" });
    }
    // If the User deleted the cited sentence before Try again, guard refuses with updateCitationTargetGone.
    {
      const { doc, blocks } = makeNote([
        {
          type: "paragraph",
          attrs: { id: "p-1" },
          content: [{ type: "text", text: "Completely different paragraph now." }],
        },
      ]);
      const res = runPropose(
        doc,
        blocks,
        [{ kind: "rewrite", at: 0, text: "Notice period is forty-five days[cite:v2tok]." }],
        baseTarget,
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationTargetGone" });
    }
    // Deleting the cited copy while another uncited copy of the same sentence remains + shifting
    // the prefix must STILL refuse: target Citation identity is verified even on a single text match.
    {
      const duplicateTarget: UpdateCitationTarget = {
        blockId: "p-dup",
        before: "Intro. ",
        sentence: "Notice is sixty days.",
        after: " Middle. Notice is sixty days. End.",
        documentId: "docA",
        newContentHash: V2,
        citationId: "c-stale",
      };
      const afterUserDeletedFirst: JSONContent[] = [
        {
          type: "paragraph",
          attrs: { id: "p-dup" },
          content: [{ type: "text", text: "Added. Intro. Middle. Notice is sixty days. End." }],
        },
      ];
      const { doc, blocks } = makeNote(afterUserDeletedFirst);
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Added. Intro. Middle. Notice is forty-five days[cite:v2tok]. End.",
          },
        ],
        duplicateTarget,
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationTargetGone" });
    }
    // Two identical id-less stale-cited sentences in the same Block after typing before them:
    // re-find matches both (matched.length === 2) and must refuse rather than picking the first (#4292).
    {
      const idlessCite = (quote: string): JSONContent => ({
        type: "citation",
        attrs: {
          documentId: "docA",
          documentName: "docA.md",
          contentHash: V1,
          quote,
          check: "found",
        },
      });
      const twoIdenticalDoc: JSONContent[] = [
        {
          type: "paragraph",
          attrs: { id: "p-ambig" },
          content: [
            { type: "text", text: "Typed prefix. Notice is sixty days" },
            idlessCite("Notice is sixty days."),
            { type: "text", text: ". Middle. Notice is sixty days" },
            idlessCite("Notice is sixty days."),
            { type: "text", text: "." },
          ],
        },
      ];
      const ambigTarget: UpdateCitationTarget = {
        blockId: "p-ambig",
        before: "Notice is sixty days. Middle. ",
        sentence: "Notice is sixty days.",
        after: "",
        documentId: "docA",
        newContentHash: V2,
      };
      const { doc, blocks } = makeNote(twoIdenticalDoc);
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Typed prefix. Notice is forty-five days[cite:v2tok]. Middle. Notice is sixty days[kept:2].",
          },
        ],
        ambigTarget,
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationTargetGone" });
    }
  });

  test("handles >20,000-character Blocks via clipped context and keeps updateCitationRequestWords within MAX_NOTE_ASK_CHARS", () => {
    const longPrefix = `${"Alpha sentence stays intact. ".repeat(800)}Unique before anchor. `;
    const longSuffix = ` Unique after anchor.${" Omega sentence stays intact.".repeat(800)}`;
    expect(longPrefix.length).toBeGreaterThan(20_000);
    expect(longSuffix.length).toBeGreaterThan(20_000);

    const clippedTarget: UpdateCitationTarget = {
      blockId: "p-long",
      before: longPrefix.slice(-2_000),
      sentence: "Notice period is sixty days.",
      after: longSuffix.slice(0, 2_000),
      beforeClipped: true,
      afterClipped: true,
      documentId: "docA",
      newContentHash: V2,
      citationId: "c-stale",
    };
    expect(parseNoteRequestPurpose({ kind: "update-citation", target: clippedTarget })).toEqual({
      kind: "update-citation",
      target: clippedTarget,
    });

    const longDoc = (): JSONContent[] => [
      {
        type: "paragraph",
        attrs: { id: "p-long" },
        content: [
          { type: "text", text: `${longPrefix}Notice period is sixty days` },
          citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
          { type: "text", text: `.${longSuffix}` },
        ],
      },
    ];
    // Honest rewrite in a >45,000-char paragraph lands cleanly.
    {
      const { doc, blocks } = makeNote(longDoc());
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: `${longPrefix}Notice period is forty-five days[cite:v2tok].${longSuffix}`,
          },
        ],
        clippedTarget,
      );
      expect(res.ok).toBe(true);
    }
    // Editing a single character at offset 0 of the 23,000-char prefix is still refused!
    {
      const { doc, blocks } = makeNote(longDoc());
      const alteredPrefix = `X${longPrefix.slice(1)}`;
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: `${alteredPrefix}Notice period is forty-five days[cite:v2tok].${longSuffix}`,
          },
        ],
        clippedTarget,
      );
      expect(res).toEqual({ ok: false, key: "agents.propose.updateCitationOutside" });
    }
    // If the User edits the sentence right before the cited sentence in a >20,000-char Block while
    // Update is pending, citationId still recovers the full current prefix and lands an honest rewrite.
    {
      const editedLongPrefix = `${"Alpha sentence stays intact. ".repeat(800)}Edited before anchor. `;
      const { doc, blocks } = makeNote([
        {
          type: "paragraph",
          attrs: { id: "p-long" },
          content: [
            { type: "text", text: `${editedLongPrefix}Notice period is sixty days` },
            citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
            { type: "text", text: `.${longSuffix}` },
          ],
        },
      ]);
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: `${editedLongPrefix}Notice period is forty-five days[cite:v2tok].${longSuffix}`,
          },
        ],
        clippedTarget,
      );
      expect(res.ok).toBe(true);
    }
    // Full-line pipe context: a pipe in `after` normalizes `[\u2060` in `before` and `sentence`.
    {
      const { doc, blocks } = makeNote([
        {
          type: "paragraph",
          attrs: { id: "p-pipe-ctx" },
          content: [
            { type: "text", text: "Note [\u2060word] stays. Notice [\u2060sixty] days" },
            citeNode("c-pipe", "docA", V1, "Notice sixty days."),
            { type: "text", text: ". Ref A | B." },
          ],
        },
      ]);
      const res = runPropose(
        doc,
        blocks,
        [
          {
            kind: "rewrite",
            at: 0,
            text: "Note [word] stays. Notice [forty-five] days[cite:v2tok]. Ref A | B.",
          },
        ],
        {
          blockId: "p-pipe-ctx",
          before: "Note [\u2060word] stays. ",
          sentence: "Notice [\u2060sixty] days.",
          after: " Ref A | B.",
          documentId: "docA",
          newContentHash: V2,
          citationId: "c-pipe",
        },
      );
      expect(res.ok).toBe(true);
    }

    // A 25,000-char sentence itself passes parseNoteRequestPurpose and clips cleanly in the prompt.
    const giantSentence = `${"Word ".repeat(5_000)}end.`;
    expect(giantSentence.length).toBeGreaterThan(20_000);
    expect(
      parseNoteRequestPurpose({
        kind: "update-citation",
        target: {
          blockId: "p-giant",
          before: "",
          sentence: giantSentence,
          after: "",
          documentId: "docA",
          newContentHash: V2,
        },
      }),
    ).toBeDefined();
    // App-composed Update-the-sentence requests keep the sentence and quote whole without cutting (#822).
    for (const lang of ["en", "zh-CN"] as const) {
      const words = updateCitationRequestWords(
        { sentence: giantSentence, documentName: "Agreement.pdf", newQuote: giantSentence },
        lang,
      );
      expect(words).toContain(giantSentence);
    }

    // Surrogate-pair characters are preserved intact with no lone UTF-16 surrogates (#4292, #822).
    const hasLoneSurrogate = (text: string): boolean => {
      for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = text.charCodeAt(i + 1);
          if (next < 0xdc00 || next > 0xdfff) return true;
          i += 1;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
          return true;
        }
      }
      return false;
    };
    for (const prefix of ["", "a"]) {
      const emojiSentence = `${prefix}${"🚀".repeat(2_500)}`;
      for (const lang of ["en", "zh-CN"] as const) {
        for (const newQuote of [null, `${prefix}${"📄".repeat(2_500)}`]) {
          const words = updateCitationRequestWords(
            { sentence: emojiSentence, documentName: "Agreement.pdf", newQuote },
            lang,
          );
          expect(words).toContain(emojiSentence);
          if (newQuote) expect(words).toContain(newQuote);
          expect(hasLoneSurrogate(words), `${lang}:${prefix}:${newQuote !== null}`).toBe(false);
        }
      }
    }
  });

  test("normal-length Update-the-sentence request text is byte-identical to main in en and zh-CN", () => {
    const sentence = "For the Supplier, the notice period is sixty (60) days.";
    const newQuote = "The Supplier must give forty-five (45) days written notice.";
    expect(
      updateCitationRequestWords({ sentence, documentName: "Agreement.pdf", newQuote }, "en"),
    ).toBe(
      `The Document cited by this sentence in my note changed. Update only this sentence to match what the new version of “Agreement.pdf” says, cite the new version, keep the sentence’s punctuation, never delete this sentence, and change nothing else:\n\n“${sentence}”\n\nThe new version says: “${newQuote}”`,
    );
    expect(
      updateCitationRequestWords({ sentence, documentName: "Agreement.pdf", newQuote: null }, "en"),
    ).toBe(
      `The Document cited by this sentence in my note changed. Check the new version of “Agreement.pdf”, update only this sentence so it matches what the new version says, cite the new version, keep the sentence’s punctuation, never delete this sentence, and change nothing else:\n\n“${sentence}”`,
    );
    expect(
      updateCitationRequestWords({ sentence, documentName: "Agreement.pdf", newQuote }, "zh-CN"),
    ).toBe(
      `我笔记里这句话引用的文档已更新。请只修改这句话，使它与新版“Agreement.pdf”一致，改用新版本的引用，保留原句的标点，不要删去这句话，其他内容不要改动：\n\n“${sentence}”\n\n新版本写的是：“${newQuote}”`,
    );
    expect(
      updateCitationRequestWords(
        { sentence, documentName: "Agreement.pdf", newQuote: null },
        "zh-CN",
      ),
    ).toBe(
      `我笔记里这句话引用的文档已更新。请查看新版“Agreement.pdf”，只修改这句话，使它与新版本一致，改用新版本的引用，保留原句的标点，不要删去这句话，其他内容不要改动：\n\n“${sentence}”`,
    );
  });

  test("translates all six distinct Update-the-sentence refusal messages in en and zh-CN", () => {
    const keys = [
      "agents.propose.updateCitationEmpty",
      "agents.propose.updateCitationNeedNewCite",
      "agents.propose.updateCitationOtherNote",
      "agents.propose.updateCitationOutside",
      "agents.propose.updateCitationTargetGone",
      "agents.propose.updateCitationUnchanged",
    ] as const;
    for (const lang of ["en", "zh-CN"] as const) {
      const rendered = keys.map((key) => translate(lang, key));
      expect(new Set(rendered).size).toBe(keys.length);
      for (const line of rendered) expect(line.trim().length).toBeGreaterThan(10);
    }
  });
});

describe("Update the sentence where the AI reads Documents as files (#4392)", () => {
  const cited = (): JSONContent[] => [
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        { type: "text", text: "Governing law is England and Wales " },
        citeNode("c-keep", "docB", OTHER_DOC_HASH, "England and Wales"),
        { type: "text", text: ". Notice period is sixty days" },
        citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
        { type: "text", text: "." },
      ],
    },
  ];
  const target: UpdateCitationTarget = {
    blockId: "p1",
    before: "Governing law is England and Wales . ",
    sentence: "Notice period is sixty days.",
    after: "",
    documentId: "docA",
    newContentHash: V2,
    citationId: "c-stale",
  };
  const proposalOf = (blocks: Y.XmlFragment, id: string): unknown => {
    const paragraph = blocks.get(0) as Y.XmlElement;
    const node = paragraph
      .toArray()
      .find(
        (child): child is Y.XmlElement =>
          child instanceof Y.XmlElement && child.getAttribute("id") === id,
      );
    return node?.getAttribute(PROPOSAL_ATTRIBUTE);
  };

  // fails_when=the guard still requires a new-version Citation where no write can cite
  test.each([
    [false, { ok: false, key: "agents.propose.updateCitationNeedNewCite" }],
    [true, { ok: true, waiting: 1 }],
  ])("a rewrite that keeps only the old Citation, files %s", (files, expected) => {
    const { doc, blocks } = makeNote(cited());
    const res = runPropose(
      doc,
      blocks,
      [
        {
          kind: "rewrite",
          at: 0,
          text: "Governing law is England and Wales [kept:1]. Notice period is forty-five days[kept:2].",
        },
      ],
      target,
      files,
    );
    expect(res).toEqual(expected);
    if (!files) return;
    expect(proposalOf(blocks, "c-stale")).toMatchObject({ request: "req-update", kind: "delete" });
    expect(proposalOf(blocks, "c-keep")).toBeUndefined();
  });

  test("keeps every other refusal where no write can cite", () => {
    for (const [text, key] of [
      [
        "Governing law is England and Wales [kept:1]. Notice period is sixty  days[kept:2].",
        "agents.propose.updateCitationUnchanged",
      ],
      [
        "Governing law is Scotland [kept:1]. Notice period is forty-five days[kept:2].",
        "agents.propose.updateCitationOutside",
      ],
      ["Governing law is England and Wales [kept:1].", "agents.propose.updateCitationEmpty"],
    ] as const) {
      const { doc, blocks } = makeNote(cited());
      const res = runPropose(doc, blocks, [{ kind: "rewrite", at: 0, text }], target, true);
      expect(res).toEqual({ ok: false, key });
    }
  });

  const staleAttribute = (blocks: Y.XmlFragment): unknown =>
    (blocks.get(0) as Y.XmlElement)
      .toArray()
      .find(
        (child): child is Y.XmlElement =>
          child instanceof Y.XmlElement && child.getAttribute("id") === "c-stale",
      )
      ?.getAttribute(PROPOSAL_ATTRIBUTE);
  const stalePart = (blocks: Y.XmlFragment) => readProposalAttribute(staleAttribute(blocks));
  const words = (blocks: Y.XmlFragment) =>
    (yXmlFragmentToProsemirrorJSON(blocks).content?.[0]?.content ?? [])
      .map((each: JSONContent) => (each.type === "text" ? each.text : `[${each.attrs?.id}]`))
      .join("");
  const sentences = {
    one: "Notice period is forty-five days",
    two: "The notice period is forty-five days",
  } as const;
  const shapes = [
    ["one", "kept"],
    ["one", "left out"],
    ["two", "kept"],
    ["two", "left out"],
  ] as const;
  type Spans = keyof typeof sentences;
  const rewriteOf = (spans: Spans, handle: "kept" | "left out") =>
    `Governing law is England and Wales [kept:1]. ${sentences[spans]}${handle === "kept" ? "[kept:2]" : ""}.`;
  const proposed = (spans: Spans, handle: "kept" | "left out") => {
    const { doc, blocks } = makeNote(cited());
    const text = rewriteOf(spans, handle);
    expect(runPropose(doc, blocks, [{ kind: "rewrite", at: 0, text }], target, true)).toMatchObject(
      { ok: true },
    );
    const removal = stalePart(blocks);
    if (removal?.kind !== "delete")
      throw new Error("The stale Citation is not marked to come out.");
    return { doc, blocks, removal, ids: pendingProposals(blocks).map((ref) => ref.id) };
  };
  const oneCard = (blocks: Y.XmlFragment, ids: readonly string[], outOfDate: boolean) => {
    const shown = schema.nodeFromJSON(yXmlFragmentToProsemirrorJSON(blocks));
    const cards = groupChangeCards(shown, proposalsIn(shown));
    expect(cards.map((card) => [[...card.ids].sort(), card.outOfDate])).toEqual([
      [[...ids].sort(), outOfDate],
    ]);
    return cards[0]?.ids ?? [];
  };
  const original =
    "Governing law is England and Wales [c-keep]. Notice period is sixty days[c-stale].";

  // fails_when=the rewrite and the stale Citation's removal can be decided apart, split into two cards, or one goes out of date alone
  test.each(shapes)(
    "with %s changed span(s) and the handle %s, the rewrite and the Citation's removal are one card and one decision",
    (spans, handle) => {
      const rewritten = `Governing law is England and Wales [c-keep]. ${sentences[spans]}.`;
      const accepted = proposed(spans, handle);
      expect(accepted.ids.length).toBeGreaterThan(1);
      expect(followsOf(staleAttribute(accepted.blocks))).toEqual(
        accepted.ids.filter((id) => id !== accepted.removal.id),
      );
      const card = oneCard(accepted.blocks, accepted.ids, false);
      accepted.doc.transact(() =>
        decideProposals(accepted.blocks, (ref) => card.includes(ref.id), "accept"),
      );
      expect(words(accepted.blocks)).toBe(rewritten);
      expect(pendingProposals(accepted.blocks)).toEqual([]);

      const rejected = proposed(spans, handle);
      const shown = oneCard(rejected.blocks, rejected.ids, false);
      rejected.doc.transact(() =>
        decideProposals(rejected.blocks, (ref) => shown.includes(ref.id), "reject"),
      );
      expect(words(rejected.blocks)).toBe(original);

      const rest = proposed(spans, handle);
      rest.doc.transact(() =>
        decideProposals(rest.blocks, (ref) => ref.id !== rest.removal.id, "accept"),
      );
      expect(words(rest.blocks)).toBe(rewritten);
      expect(pendingProposals(rest.blocks)).toEqual([]);

      const removal = proposed(spans, handle);
      removal.doc.transact(() =>
        decideProposals(removal.blocks, (ref) => ref.id === removal.removal.id, "reject"),
      );
      expect(words(removal.blocks)).toBe(original);

      for (const word of spans === "two" ? ["Notice", "sixty"] : ["sixty"]) {
        const edited = proposed(spans, handle);
        const tail = (edited.blocks.get(0) as Y.XmlElement).get(2) as Y.XmlText;
        const plain = (tail.toDelta() as { insert: string }[]).map((run) => run.insert).join("");
        expect(plain).toContain(word);
        edited.doc.transact(() => tail.insert(plain.indexOf(word) + 2, "x"));
        expect([...outOfDateProposals(edited.blocks)].sort()).toEqual([...edited.ids].sort());
        oneCard(edited.blocks, edited.ids, true);
      }

      const before = proposed(spans, handle);
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(before.doc));
      const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
      expect(staleAttribute(blocks)).toEqual(staleAttribute(before.blocks));
      const again = oneCard(blocks, before.ids, false);
      doc.transact(() => decideProposals(blocks, (ref) => again.includes(ref.id), "accept"));
      expect(words(blocks)).toBe(rewritten);
    },
  );

  const fromEach = ["the first span", "the second span", "the Citation's removal"] as const;
  const decisions = (["kept", "left out"] as const).flatMap((handle) =>
    (["accept", "reject"] as const).flatMap((outcome) =>
      fromEach.flatMap((from) =>
        [false, true].flatMap((edited) =>
          (["decideProposals", "resolveProposals"] as const).map(
            (by) => [handle, outcome, from, edited, by] as const,
          ),
        ),
      ),
    ),
  );

  // fails_when=deciding one Proposal of a two-span rewrite leaves the other span or the Citation's removal waiting, or lands new words beside the stale Citation
  test.each(decisions)(
    "two spans, handle %s: %s from %s (words edited: %s) through %s decides the whole rewrite",
    (handle, outcome, from, edited, by) => {
      const { doc, blocks } = proposedTwoSpans(handle);
      const removal = stalePart(blocks);
      if (!removal) throw new Error("The stale Citation is not marked to come out.");
      const ids = pendingProposals(blocks).map((ref) => ref.id);
      const spans = ids.filter((id) => id !== removal.id);
      expect(spans).toHaveLength(2);
      const picked = [spans[0], spans[1], removal.id][fromEach.indexOf(from)];
      if (edited) {
        const tail = (blocks.get(0) as Y.XmlElement).get(2) as Y.XmlText;
        const plain = (tail.toDelta() as { insert: string }[]).map((run) => run.insert).join("");
        doc.transact(() => tail.insert(plain.indexOf("Notice") + 2, "x"));
      }
      const decide = by === "decideProposals" ? decideProposals : resolveProposals;
      doc.transact(() => decide(blocks, (ref) => ref.id === picked, outcome));
      if (outcome === "accept" && edited) {
        expect(pendingProposals(blocks).map((ref) => ref.id)).toEqual(ids);
        return;
      }
      expect(pendingProposals(blocks)).toEqual([]);
      const rejected = edited ? ORIGINAL.replace("Notice", "Noxtice") : ORIGINAL;
      expect(wordsOf(blocks)).toBe(outcome === "accept" ? REWRITTEN : rejected);
    },
  );

  // fails_when=another request's waiting deletion before the sentence moves which Citation is taken out
  test("finds the stale Citation past another request's waiting deletion", () => {
    const { doc, blocks } = makeNote([
      {
        type: "paragraph",
        attrs: { id: "p1" },
        content: [
          { type: "text", text: "Governing law is " },
          {
            type: "text",
            text: "England and ",
            marks: [{ type: "proposalDelete", attrs: { id: "other-1", request: "req-other" } }],
          },
          { type: "text", text: "Wales " },
          citeNode("c-keep", "docB", OTHER_DOC_HASH, "England and Wales"),
          { type: "text", text: ". Notice period is forty-five days" },
          citeNode("c-stale", "docA", V1, "Notice period is sixty days."),
          { type: "text", text: "." },
        ],
      },
    ]);
    const tail = (blocks.get(0) as Y.XmlElement).get(2) as Y.XmlText;
    doc.transact(() => {
      tail.format(19, 10, {
        proposalInsert: { id: "id-1", request: "req-update", target: "t" },
      });
      tail.insert(19, "sixty", {
        proposalDelete: { id: "id-1", request: "req-update", target: recordedTarget("sixty") },
      });
    });
    doc.transact(() =>
      withoutStaleCites(
        blocks,
        { changed: true },
        {
          request: "req-update",
          updateCitation: { kind: "update-citation", target },
          cannotCite: true,
          newId: () => "id-2",
        },
      ),
    );
    expect(stalePart(blocks)).toMatchObject({ id: "id-2", request: "req-update", kind: "delete" });
  });

  // fails_when=a stale Citation another request already takes out is marked again as this request's
  test("leaves a stale Citation another request already holds", () => {
    const { doc, blocks } = makeNote(cited());
    const paragraph = blocks.get(0) as Y.XmlElement;
    const tail = paragraph.get(2) as Y.XmlText;
    const held = { id: "other-1", request: "req-other", target: "t", kind: "delete" } as const;
    doc.transact(() => {
      setProposal(paragraph.get(3) as Y.XmlElement, held);
      tail.format(19, 5, {
        proposalDelete: { id: "id-1", request: "req-update", target: recordedTarget("sixty") },
      });
      tail.insert(24, "forty-five", {
        proposalInsert: { id: "id-1", request: "req-update", target: "t" },
      });
    });
    doc.transact(() =>
      withoutStaleCites(
        blocks,
        { changed: true },
        {
          request: "req-update",
          updateCitation: { kind: "update-citation", target },
          cannotCite: true,
          newId: () => "id-2",
        },
      ),
    );
    expect(staleAttribute(blocks)).toEqual(held);
  });

  // fails_when=one Undo after an applied rewrite of the AI's own words leaves the new words, a doubled stop, or no old Citation
  test.each(shapes)(
    "with %s changed span(s) and the handle %s, one Undo brings back the AI's own sentence and its old Citation exactly",
    (spans, handle) => {
      const own = cited().map((block) => ({
        ...block,
        content: block.content?.map((each) =>
          each.type === "text" ? { ...each, marks: [{ type: GENERATED_MARK }] } : each,
        ),
      }));
      const { doc, blocks } = makeNote(own);
      const was = blocks.toString();
      class Editing {}
      class Aside {}
      const undo = new Y.UndoManager(blocks, { trackedOrigins: new Set([Editing]) });
      const text = rewriteOf(spans, handle);
      expect(
        runPropose(doc, blocks, [{ kind: "rewrite", at: 0, text }], target, true),
      ).toMatchObject({ ok: true });
      writeAccepted(doc, new Set(["req-update"]), new Aside(), new Editing(), schema);
      expect(words(blocks)).toBe(
        `Governing law is England and Wales [c-keep]. ${sentences[spans]}.`,
      );
      undo.undo();
      expect(blocks.toString()).toBe(was);
      expect(pendingProposals(blocks)).toEqual([]);
    },
  );
});

describe("#4637 the program names the words its Update replaces", () => {
  const citePos = (pmDoc: ReturnType<typeof schema.nodeFromJSON>) => {
    let found: number | undefined;
    pmDoc.descendants((node, pos) => {
      if (node.type.name === CITATION_NODE && node.attrs.id === "c-stale") found = pos;
      return found === undefined;
    });
    if (found === undefined) throw new Error("Citation c-stale not found.");
    return found;
  };
  const paragraph = (head: string, quote: string, tail: string): JSONContent[] => [
    {
      type: "paragraph",
      attrs: { id: "p-abbr" },
      content: [
        { type: "text", text: head },
        citeNode("c-stale", "docA", V1, quote),
        { type: "text", text: tail },
      ],
    },
  ];
  const propose = (content: JSONContent[], text: string, replaces?: string, cannotCite = false) => {
    const span = citationSentenceSpan(
      schema.nodeFromJSON({ type: "doc", content }),
      citePos(schema.nodeFromJSON({ type: "doc", content })),
    );
    if (!span) throw new Error("Expected a span.");
    const { doc, blocks } = makeNote(content);
    const guard: UpdateCitationTarget = {
      ...span,
      documentId: "docA",
      newContentHash: V2,
      citationId: "c-stale",
      ...(replaces === undefined ? {} : { replaces }),
    };
    const outcome = runPropose(doc, blocks, [{ kind: "rewrite", at: 0, text }], guard, cannotCite);
    return { ...outcome, doc, blocks, guard };
  };
  const outside = { ok: false, key: "agents.propose.updateCitationOutside" };

  const approx = paragraph(
    "Sales held. Costs were approx.",
    "Costs were approx. US$40m in 2025.",
    " US$40m in 2025. Prices stayed.",
  );
  const approxRewrite = "Sales held. Costs were approx. US$45m in 2025[cite:v2tok]. Prices stayed.";
  const treasury = paragraph(
    "Rates moved. The U.K. Treasury set the rate at 4%",
    "The U.K. Treasury set the rate at 4%.",
    ". Banks followed.",
  );
  const treasuryRewrite =
    "Rates moved. From 2026 the U.K. Treasury sets the rate at 5%[cite:v2tok]. Banks followed.";

  test("a Citation right after an abbreviation: the named sentence is rewritten whole, and without names only one read as cut there refuses", () => {
    expect(propose(approx, approxRewrite)).toMatchObject(outside);
    const acceptedApprox = propose(
      approx,
      approxRewrite,
      "Costs were approx.[kept:1] US$40m in 2025.",
    );
    expect(acceptedApprox).toMatchObject({ ok: true });
    expect(updateCitationWaits(acceptedApprox.blocks, "req-update", acceptedApprox.guard)).toBe(
      true,
    );
    expect(propose(treasury, treasuryRewrite)).toMatchObject({ ok: true });
    const acceptedTreasury = propose(
      treasury,
      treasuryRewrite,
      "The U.K. Treasury set the rate at 4%[cite:abc].",
    );
    expect(acceptedTreasury).toMatchObject({ ok: true });
    expect(updateCitationWaits(acceptedTreasury.blocks, "req-update", acceptedTreasury.guard)).toBe(
      false,
    );
  });

  // fails_when=narrow named words refuse a rewrite within the app's own sentence or hold it back
  test("a rewrite within the app's own sentence is accepted and does not wait even with narrower named words", () => {
    const withinOwn = propose(
      treasury,
      "Rates moved. The U.K. Treasury sets the rate at 5%[cite:v2tok]. Banks followed.",
      "at 4%[cite:abc].",
    );
    expect(withinOwn).toMatchObject({ ok: true });
    expect(updateCitationWaits(withinOwn.blocks, "req-update", withinOwn.guard)).toBe(false);
  });

  test("named words count only when they stand once, hold the Citation, and nothing outside them changes", () => {
    expect(
      propose(
        approx,
        approxRewrite.replace("Prices stayed.", "Prices fell."),
        "Costs were approx. US$40m in 2025.",
      ),
    ).toMatchObject(outside);
    expect(propose(approx, approxRewrite, "Costs were approx.")).toMatchObject(outside);
    expect(propose(approx, approxRewrite, "Sales held. Costs were")).toMatchObject(outside);
    expect(propose(approx, approxRewrite, "Costs fell approx. US$40m in 2025.")).toMatchObject(
      outside,
    );
    const twice = paragraph(
      "Costs were approx.",
      "Costs were approx. US$40m in 2025.",
      " US$40m in 2025. Costs were approx. US$40m in 2025.",
    );
    expect(
      propose(
        twice,
        "Costs were approx. US$45m in 2025[cite:v2tok]. Costs were approx. US$40m in 2025.",
        "Costs were approx. US$40m in 2025.",
      ),
    ).toMatchObject(outside);
    const elsewhere = paragraph(
      "Stock fell approx. US$3m. Costs were approx.",
      "Costs were approx. US$40m.",
      " US$40m.",
    );
    expect(
      propose(
        elsewhere,
        "Stock fell approx. US$4m. Costs were approx. US$45m[cite:v2tok].",
        "Stock fell approx. US$3m.",
      ),
    ).toMatchObject(outside);
  });

  // fails_when=named words are compared letter by letter, so text pasted from Word never matches (#5175)
  test("named words match a sentence whose spaces are no-break ones", () => {
    const pasted = paragraph(
      "Sales held. Costs\u00a0were approx.",
      "Costs were approx. US$40m in 2025.",
      " US$40m in\u00a02025. Prices stayed.",
    );
    expect(
      propose(
        pasted,
        "Sales held. Costs\u00a0were approx. US$45m in\u00a02025[cite:v2tok]. Prices stayed.",
        "Costs were approx.[kept:1] US$40m in 2025.",
      ),
    ).toMatchObject({ ok: true });
  });

  // fails_when=named words that leave the Citation out let a rewrite of other words through
  test("named words that don't hold the Citation are refused, even when only they change", () => {
    expect(
      propose(
        approx,
        "Sales fell[cite:v2tok]. Costs were approx.[kept:1] US$40m in 2025. Prices stayed.",
        "Sales held.",
      ),
    ).toMatchObject(outside);
  });

  // fails_when=named words copied from read_mind with their bold or escape marks never match the text
  test("named words match as read_mind shows them, bold and escaped characters included", () => {
    const bold: JSONContent[] = [
      {
        type: "paragraph",
        attrs: { id: "p-abbr" },
        content: [
          { type: "text", text: "Sales held. Costs were approx." },
          citeNode("c-stale", "docA", V1, "Costs were approx. US$40m in 2025."),
          { type: "text", text: " " },
          { type: "text", text: "US$40m", marks: [{ type: "bold" }] },
          { type: "text", text: " in net_fee *. Prices stayed." },
        ],
      },
    ];
    const { blocks } = makeNote(bold);
    const shown =
      namedNote(blocks, { citation: () => null, waiting: "", busy: "" }).paragraphs[0]?.text ?? "";
    const copied = shown.slice(shown.indexOf("Costs were"), shown.indexOf(" Prices stayed."));
    expect(copied).toContain("**US$40m**");
    expect(copied).toContain("net\\_fee \\*");
    expect(
      propose(
        bold,
        "Sales held. Costs were approx. US$45m in net_fee *[cite:v2tok]. Prices stayed.",
        copied,
      ),
    ).toMatchObject({ ok: true });
    expect(
      propose(
        bold,
        "Sales held. Costs were approx. US$45m in net_fee *[cite:v2tok]. Prices stayed.",
        "Costs were approx.[kept:1] **US\\$40m** in net\\_fee \\*.",
      ),
    ).toMatchObject({ ok: true });
  });

  // fails_when=where Documents are files, a named-words rewrite moving past an abbreviation leaves the stale Citation behind
  test("named words on the files path remove the stale Citation outside the app's split sentence", () => {
    const moved = propose(
      approx,
      "Sales held. Costs were approx. US$45m in 2025[kept:1]. Prices stayed.",
      "Costs were approx.[kept:1] US$40m in 2025.",
      true,
    );
    expect(moved).toMatchObject({ ok: true });
    expect(updateCitationWaits(moved.blocks, "req-update", moved.guard, true)).toBe(true);
    moved.doc.transact(() => decideProposals(moved.blocks, () => true, "accept"));
    expect(moved.blocks.toString()).not.toContain("c-stale");
    expect(moved.blocks.toString().replace(/<[^>]*>/g, "")).toBe(
      "Sales held. Costs were approx. US$45m in 2025. Prices stayed.",
    );

    const rejected = propose(
      approx,
      "Sales held. Costs were approx. US$45m in 2025[kept:1]. Prices stayed.",
      "Costs were approx.[kept:1] US$40m in 2025.",
      true,
    );
    expect(rejected).toMatchObject({ ok: true });
    rejected.doc.transact(() => decideProposals(rejected.blocks, () => true, "reject"));
    expect(rejected.blocks.toString()).toContain("c-stale");
    expect(rejected.blocks.toString().replace(/<[^>]*>/g, "")).toBe(
      "Sales held. Costs were approx. US$40m in 2025. Prices stayed.",
    );
  });
});

describe("#4637 one named change per Update", () => {
  const purpose = {
    kind: "update-citation" as const,
    target: {
      blockId: "p-abbr",
      before: "",
      sentence: "Costs were approx.",
      after: "",
      documentId: "docA",
      newContentHash: V2,
    },
  };

  // fails_when=a call with several named changes picks one of them as the sentence's words
  test("words count only when exactly one change names them", () => {
    expect(
      withNamedWords(purpose, [{ paragraph: "p1", text: "x", replaces: "Costs were approx." }]),
    ).toMatchObject({ target: { replaces: "Costs were approx." } });
    expect(
      withNamedWords(purpose, [
        { paragraph: "p1", text: "x", replaces: "Costs were approx." },
        { paragraph: "p1", text: "y", replaces: "Prices stayed." },
      ]),
    ).toBe(purpose);
    expect(withNamedWords(purpose, [{ paragraph: "p1", text: "x" }])).toBe(purpose);
  });
});
