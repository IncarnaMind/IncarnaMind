import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import {
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { INLINE_CODE_MARK } from "../../src/shared/aiText";
import { askedFor, ownTextRemoved, turnWaits, waitsForUser } from "../../src/shared/askedChanges";
import { recordProposalRequest } from "../../src/shared/proposals";

const MIND = "mind-1";
const REQUEST = "request-1";

/** A Mind holding `text` of the User's, `request` recorded in it; `removes` marks the text for deletion. */
function mindHolding(
  text: string,
  { request = REQUEST, removes = false }: { request?: string; removes?: boolean } = {},
): Y.Doc {
  const doc = new Y.Doc();
  recordProposalRequest(doc, request, {
    source: "answer-added",
    providerId: "anthropic",
    modelId: "claude-haiku-5-5",
    createdAt: "2026-10-31T09:00:00.000Z",
    requested: "edit",
  });
  const block = new Y.XmlElement("paragraph");
  const content = new Y.XmlText();
  content.insert(0, text, removes ? { [PROPOSAL_DELETE_MARK]: { id: "proposal-1", request } } : {});
  block.insert(0, [content]);
  doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [block]);
  return doc;
}

describe("Whether the window applies an asked-for change at once (#880)", () => {
  // protects=a change that takes out most of the User's own text waits for them, though they asked for it; one that keeps most of it applies; fails_when=the window or the agent is told otherwise; no_claim=how the window applies a change.
  test("a change that takes out most of the User's text waits; one that keeps it doesn't", () => {
    const removing = mindHolding("The pension paragraph goes.", { removes: true });
    expect(askedFor(removing, REQUEST)).toBe(true);
    expect(turnWaits(removing, new Set([REQUEST]), MIND)).toBe(true);
    const keeping = mindHolding("The pension paragraph goes.");
    expect(turnWaits(keeping, new Set([REQUEST]), MIND)).toBe(false);
  });

  // protects=another request's change in the same Note doesn't hold this one's back; fails_when=it counts as this turn's; no_claim=none beyond protects.
  test("a change of another request holds nothing back", () => {
    const doc = mindHolding("The pension paragraph goes.", {
      request: "other-request",
      removes: true,
    });
    expect(turnWaits(doc, new Set([REQUEST]), MIND)).toBe(false);
  });

  test.each([
    ["翻成英文", false],
    ["把它翻成中文", false],
    ["把这段翻为日文", false],
    ["翻为英文", false],
    ["译为英文", false],
    ["全文翻译成英文", false],
    ["translate this", false],
    ["翻一下资料", true],
    ["翻页", true],
    ["翻番", true],
    ["营收翻了一倍", true],
    ["推翻成本过高的方案，重新写一版", true],
    ["推翻为期三年的计划，重新写一版", true],
  ])("whole-note rewrite for %s waits=%s", (instruction, expectedWaits) => {
    const doc = new Y.Doc();
    try {
      recordProposalRequest(doc, REQUEST, {
        source: "outside-agent",
        agent: "Claude Code",
        pairingId: "pair-1",
        createdAt: "2026-10-31T09:00:00.000Z",
        requested: "edit",
        instruction,
      });
      const block = new Y.XmlElement("paragraph");
      const content = new Y.XmlText();
      content.insert(0, "本季度营收达到四千八百万元，同比增长百分之十一点五。", {
        [PROPOSAL_DELETE_MARK]: { id: "proposal-1", request: REQUEST },
      });
      block.insert(0, [content]);
      doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [block]);
      expect(turnWaits(doc, new Set([REQUEST]), MIND)).toBe(expectedWaits);
    } finally {
      doc.destroy();
    }
  });
});

/** A paragraph of runs: the User's text, or a Proposal's struck (`out`) or new (`in`) text. */
function paragraphOf(runs: readonly { text: string; out?: string; in?: string }[]): Y.XmlFragment {
  const doc = new Y.Doc();
  const block = new Y.XmlElement("paragraph");
  const content = new Y.XmlText();
  let at = 0;
  for (const run of runs) {
    const marks = run.out
      ? { [PROPOSAL_DELETE_MARK]: { id: run.out, request: REQUEST } }
      : run.in
        ? { [PROPOSAL_INSERT_MARK]: { id: run.in, request: REQUEST } }
        : {};
    content.insert(at, run.text, marks);
    at += run.text.length;
  }
  block.insert(0, [content]);
  doc.getXmlFragment(MIND_CONTENT_FIELD).insert(0, [block]);
  return doc.getXmlFragment(MIND_CONTENT_FIELD);
}

describe("How much of the User's text a change takes out (#880, #2356), held out", () => {
  // protects=the share of the User's text a change takes out is the same whether its paragraph reads whole, struck and written again, or word by word, and counts words, not the spaces and marks between them, in English as in Chinese; fails_when=the words written again, or the spaces and marks struck with them, count as taken out; no_claim=how a change reads.
  test.each([
    {
      case: "en",
      before: "The ferry leaves at nine every morning.",
      after: "The ferry leaves at ten every morning.",
      kept: ["The ferry leaves at ", " every morning."],
      was: "nine",
      now: "ten",
      share: 4 / 32,
    },
    {
      case: "zh",
      before: "渡轮每天早上九点出发。",
      after: "渡轮每天早上十点出发。",
      kept: ["渡轮每天早上", "点出发。"],
      was: "九",
      now: "十",
      share: 1 / 10,
    },
  ])("read whole or word by word, the same share goes: $case", (each) => {
    const whole = paragraphOf([
      { text: each.before, out: "whole" },
      { text: each.after, in: "whole" },
    ]);
    const words = paragraphOf([
      { text: each.kept[0] ?? "" },
      { text: each.was, out: "word" },
      { text: each.now, in: "word" },
      { text: each.kept[1] ?? "" },
    ]);

    expect(ownTextRemoved(whole, new Set([REQUEST]))).toBeCloseTo(each.share, 5);
    expect(ownTextRemoved(words, new Set([REQUEST]))).toBeCloseTo(each.share, 5);
  });

  // protects=inline code uses its own GENERATED_MARK provenance rather than neighboring prose, so User-typed inline code inside an AI paragraph counts toward the >50% hold while AI-generated inline code does not (#3839); fails_when=User-typed inline code beside generated text is excluded from User text counts or AI-generated inline code triggers a hold
  test("counts User-typed inline code beside generated prose while excluding AI-generated inline code", () => {
    const userCodeDoc = new Y.Doc();
    try {
      const blocks = userCodeDoc.getXmlFragment(MIND_CONTENT_FIELD);
      const p1 = new Y.XmlElement("paragraph");
      const t1 = new Y.XmlText();
      // Generated prose beside 8 letters of User-typed inline code (no GENERATED_MARK).
      t1.insert(0, "Run ", {
        [GENERATED_MARK]: {},
        [PROPOSAL_DELETE_MARK]: { id: "prop-1", request: REQUEST },
      });
      t1.insert(4, "mySecret", {
        [INLINE_CODE_MARK]: {},
        [PROPOSAL_DELETE_MARK]: { id: "prop-1", request: REQUEST },
      });
      p1.insert(0, [t1]);
      const p2 = new Y.XmlElement("paragraph");
      const t2 = new Y.XmlText();
      // 2 User letters elsewhere -> deleting p1 removes 8 of 10 User letters (80% > 50%).
      t2.insert(0, "ok");
      p2.insert(0, [t2]);
      blocks.insert(0, [p1, p2]);

      expect(ownTextRemoved(blocks, new Set([REQUEST]))).toBeCloseTo(0.8, 5);
      expect(waitsForUser(userCodeDoc, new Set([REQUEST]))).toBe(true);
    } finally {
      userCodeDoc.destroy();
    }

    const aiCodeDoc = new Y.Doc();
    try {
      const blocks = aiCodeDoc.getXmlFragment(MIND_CONTENT_FIELD);
      const p1 = new Y.XmlElement("paragraph");
      const t1 = new Y.XmlText();
      t1.insert(0, "Run ", { [GENERATED_MARK]: {} });
      t1.insert(4, "npm test", {
        [INLINE_CODE_MARK]: {},
        [GENERATED_MARK]: {},
        [PROPOSAL_DELETE_MARK]: { id: "prop-2", request: REQUEST },
      });
      t1.insert(12, "npm check", {
        [INLINE_CODE_MARK]: {},
        [GENERATED_MARK]: {},
        [PROPOSAL_INSERT_MARK]: { id: "prop-2", request: REQUEST },
      });
      p1.insert(0, [t1]);
      blocks.insert(0, [p1]);

      expect(ownTextRemoved(blocks, new Set([REQUEST]))).toBe(0);
      expect(waitsForUser(aiCodeDoc, new Set([REQUEST]))).toBe(false);
    } finally {
      aiCodeDoc.destroy();
    }
  });
});
