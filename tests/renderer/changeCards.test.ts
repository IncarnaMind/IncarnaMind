import { getSchema } from "@tiptap/core";
import { DOMParser } from "linkedom";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { PROPOSAL_ATTRIBUTE } from "../../src/core/api";
import {
  changeCardMeta,
  describeAppliedChange,
  describeChangeCard,
  groupChangeCards,
  removesWithoutReplacing,
  stackMarginCards,
} from "../../src/renderer/src/editor/changeCards";
import {
  sameCardGroupList,
  setMarginCardsHeight,
  touchesCommentCards,
} from "../../src/renderer/src/editor/changeCardsMargin";
import { MARGIN_CARDS_EDGE, marginCheckEdge } from "../../src/renderer/src/editor/marginMarks";
import { noteExtensions } from "../../src/renderer/src/editor/noteSchema";
import type { PendingProposal } from "../../src/renderer/src/editor/proposalReview";
import { translate } from "../../src/shared/i18n";
import { recordProposalRequest } from "../../src/shared/proposals";

const schema = getSchema(noteExtensions());

const makeDoc = (paragraphs: { text: string; proposal?: Record<string, unknown> }[]) =>
  schema.node(
    "doc",
    null,
    paragraphs.map(({ text, proposal }, index) =>
      schema.node(
        "paragraph",
        {
          blockId: `b${index + 1}`,
          ...(proposal ? { [PROPOSAL_ATTRIBUTE]: proposal } : {}),
        },
        text ? [schema.text(text)] : undefined,
      ),
    ),
  );

const proposal = (
  overrides: Partial<PendingProposal> & Pick<PendingProposal, "id" | "request" | "from" | "to">,
): PendingProposal => ({
  blockEnd: overrides.to,
  block: null,
  removed: "old",
  added: "new",
  droppedCitations: 0,
  citations: [],
  ranges: [
    {
      from: overrides.from,
      to: overrides.to,
      ...(overrides.block === "insert" || overrides.block === "delete"
        ? { node: overrides.block }
        : {}),
    },
  ],
  outOfDate: false,
  theirs: false,
  ...overrides,
});

describe("Change Card grouping, description, metadata and margin stacking", () => {
  test("groups proposals from one request that belong together, while keeping unrelated paragraphs separate", () => {
    const doc = makeDoc([
      { text: "First paragraph with two inline edits here." },
      { text: "Second paragraph edited independently." },
      { text: "Third block added whole." },
      { text: "Fourth block added whole right after." },
    ]);
    const pos: number[] = [];
    doc.forEach((_node, offset) => {
      pos.push(offset);
    });

    const p1a = proposal({
      id: "p1a",
      request: "req-1",
      from: (pos[0] ?? 0) + 1,
      to: (pos[0] ?? 0) + 6,
      removed: "First",
      added: "Opening",
    });
    const p1b = proposal({
      id: "p1b",
      request: "req-1",
      from: (pos[0] ?? 0) + 20,
      to: (pos[0] ?? 0) + 25,
      removed: "edits",
      added: "changes",
    });
    const p2 = proposal({
      id: "p2",
      request: "req-1",
      from: (pos[1] ?? 0) + 1,
      to: (pos[1] ?? 0) + 7,
      removed: "Second",
      added: "Next",
    });
    const p3 = proposal({
      id: "p3",
      request: "req-1",
      block: "insert",
      from: pos[2] ?? 0,
      to: (pos[2] ?? 0) + doc.child(2).nodeSize,
      removed: "",
      added: "Third block added whole.",
    });
    const p4 = proposal({
      id: "p4",
      request: "req-1",
      block: "insert",
      from: pos[3] ?? 0,
      to: (pos[3] ?? 0) + doc.child(3).nodeSize,
      removed: "",
      added: "Fourth block added whole right after.",
    });

    const cards = groupChangeCards(doc, [p1a, p1b, p2, p3, p4]);
    expect(cards.map((c) => c.ids)).toEqual([["p1a", "p1b"], ["p2"], ["p3", "p4"]]);
    expect(cards[0]?.removed).toBe("First edits");
    expect(cards[0]?.added).toBe("Opening changes");
  });

  test("groups proposals linked by follows even across non-adjacent blocks, and keeps Word changes separate", () => {
    const doc = makeDoc([
      {
        text: "Alpha paragraph.",
        proposal: { id: "a", request: "req-link", kind: "delete" },
      },
      { text: "Unchanged middle paragraph." },
      {
        text: "Beta paragraph.",
        proposal: { id: "b", request: "req-link", kind: "insert", follows: ["a"] },
      },
    ]);
    const pos: number[] = [];
    doc.forEach((_node, offset) => {
      pos.push(offset);
    });

    const linkedA = proposal({
      id: "a",
      request: "req-link",
      block: "delete",
      from: pos[0] ?? 0,
      to: (pos[0] ?? 0) + doc.child(0).nodeSize,
    });
    const linkedB = proposal({
      id: "b",
      request: "req-link",
      block: "insert",
      from: pos[2] ?? 0,
      to: (pos[2] ?? 0) + doc.child(2).nodeSize,
    });
    expect(groupChangeCards(doc, [linkedA, linkedB]).map((c) => c.ids)).toEqual([["a", "b"]]);

    const wordA = proposal({
      id: "w1",
      request: "word",
      from: (pos[0] ?? 0) + 1,
      to: (pos[0] ?? 0) + 4,
      theirs: true,
    });
    const wordB = proposal({
      id: "w2",
      request: "word",
      from: (pos[0] ?? 0) + 6,
      to: (pos[0] ?? 0) + 10,
      theirs: true,
    });
    expect(groupChangeCards(doc, [wordA, wordB]).map((c) => c.ids)).toEqual([["w1"], ["w2"]]);
  });

  // protects=a locked card under review never absorbs proposals outside its id set, whether adjacent in the same block, in an adjacent block, or linked by follows (#4263); fails_when=groupChangeCards merges an unlocked proposal into a locked card or splits proposals already inside the locked card
  test("keeps a locked card under review separate from newly arriving same-request proposals (#4263)", () => {
    const doc = makeDoc([
      { text: "One paragraph with three edits." },
      { text: "Block A.", proposal: { id: "b1", request: "req-1", kind: "insert" } },
      {
        text: "Block B.",
        proposal: { id: "b2", request: "req-1", kind: "insert", follows: ["b1"] },
      },
      { text: "Block C.", proposal: { id: "b3", request: "req-1", kind: "insert" } },
    ]);
    const pos: number[] = [];
    doc.forEach((_node, offset) => {
      pos.push(offset);
    });
    const p1a = proposal({ id: "p1a", request: "req-1", from: 1, to: 5 });
    const p1b = proposal({ id: "p1b", request: "req-1", from: 6, to: 11 });
    const p1c = proposal({ id: "p1c", request: "req-1", from: 12, to: 18 });
    const b1 = proposal({
      id: "b1",
      request: "req-1",
      block: "insert",
      from: pos[1] ?? 0,
      to: (pos[1] ?? 0) + doc.child(1).nodeSize,
    });
    const b2 = proposal({
      id: "b2",
      request: "req-1",
      block: "insert",
      from: pos[2] ?? 0,
      to: (pos[2] ?? 0) + doc.child(2).nodeSize,
    });
    const b3 = proposal({
      id: "b3",
      request: "req-1",
      block: "insert",
      from: pos[3] ?? 0,
      to: (pos[3] ?? 0) + doc.child(3).nodeSize,
    });

    // Multi-proposal locked card stays together while rejecting an arriving same-paragraph proposal.
    expect(
      groupChangeCards(doc, [p1a, p1b, p1c], [new Set(["p1a", "p1b"])]).map((c) => c.ids),
    ).toEqual([["p1a", "p1b"], ["p1c"]]);
    // Locked card rejects a proposal arriving immediately before it too.
    expect(groupChangeCards(doc, [p1a, p1b], [new Set(["p1b"])]).map((c) => c.ids)).toEqual([
      ["p1a"],
      ["p1b"],
    ]);
    // Locked whole-block card stays separate even when the arriving block has `follows`; unlocked siblings still group.
    expect(groupChangeCards(doc, [b1, b2, b3], [new Set(["b1"])]).map((c) => c.ids)).toEqual([
      ["b1"],
      ["b2", "b3"],
    ]);
  });

  test("describes waiting and applied changes in one plain sentence in English and Chinese", () => {
    const tEn = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("en", key, params);
    const tZh = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("zh-CN", key, params);

    expect(describeChangeCard({ removed: "twice", added: "two times", block: null }, tEn)).toBe(
      "Replace “twice” with “two times”",
    );
    expect(describeChangeCard({ removed: "", added: "A new note.", block: "insert" }, tEn)).toBe(
      "Add “A new note.”",
    );
    expect(describeChangeCard({ removed: "old line", added: "", block: "delete" }, tEn)).toBe(
      "Remove “old line”",
    );
    expect(describeChangeCard({ removed: "twice", added: "two times", block: null }, tZh)).toBe(
      "将“twice”改为“two times”",
    );

    expect(
      describeAppliedChange(
        {
          id: "r1",
          agent: "Claude Code",
          appliedAt: "2026-10-05T14:20:00.000Z",
          blockIds: ["b1"],
          changed: 1,
          added: 0,
          tables: 0,
          removedText: "twice",
          addedText: "two times",
          checkpointId: null,
        },
        tEn,
      ),
    ).toBe("Replace “twice” with “two times”");
  });

  test("extracts author and formatted timestamp from proposal request metadata", () => {
    const yDoc = new Y.Doc();
    recordProposalRequest(yDoc, "req-agent", {
      source: "outside-agent",
      agent: "Claude Code",
      pairingId: "pair-1",
      createdAt: "2026-10-05T14:20:00.000Z",
    });
    const tEn = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate("en", key, params);
    const meta = changeCardMeta(yDoc, { request: "req-agent", theirs: false }, tEn, "en");
    expect(meta.author).toBe("Claude Code");
    expect(meta.pairingId).toBe("pair-1");
    expect(meta.when).toBeTruthy();
    expect(meta.canRegenerate).toBe(false);
  });

  test("stacks margin cards level with their words without overlapping each other or comment cards", () => {
    const placed = stackMarginCards(
      [
        { id: "c1", anchorTop: 40, height: 100 },
        { id: "c2", anchorTop: 70, height: 80 },
        { id: "c3", anchorTop: 260, height: 80 },
      ],
      [{ top: 240, bottom: 300 }],
      8,
    );
    // c1 at 40..140; c2 at 148..228 (148+80+8 = 236 <= 240, fits cleanly above comment band!);
    // c3 at 260 collides with comment band 240..300 so moves to 308.
    expect(placed).toEqual([
      { id: "c1", top: 40 },
      { id: "c2", top: 148 },
      { id: "c3", top: 308 },
    ]);
  });

  test("caps margin check edge to 56px when data-margin-cards is set on the editor frame", () => {
    const frame = { hasAttribute: (name: string) => name === "data-margin-cards" };
    const column = { parentElement: frame } as unknown as HTMLElement;
    const rect = { left: 100, right: 148 } as DOMRect;
    expect(marginCheckEdge(column, 500, rect)).toBe(MARGIN_CARDS_EDGE);

    const plainFrame = { hasAttribute: () => false };
    const plainColumn = { parentElement: plainFrame } as unknown as HTMLElement;
    expect(marginCheckEdge(plainColumn, 500, rect)).toBe(392);
  });

  test("identifies pure removals vs replacements for the selection-held note", () => {
    expect(removesWithoutReplacing({ removed: "old text", added: "", block: null })).toBe(true);
    expect(removesWithoutReplacing({ removed: "", added: "", block: "delete" })).toBe(true);
    expect(removesWithoutReplacing({ removed: "old text", added: "new text", block: null })).toBe(
      false,
    );
    expect(removesWithoutReplacing({ removed: "", added: "new text", block: null })).toBe(false);
    expect(removesWithoutReplacing({ removed: "", added: "", block: "insert" })).toBe(false);
  });
});

describe("touchesCommentCards", () => {
  // protects=ChangeCardsLayer re-measures when margin comment cards mount, move, or unmount without looping on its own change-card style updates; fails_when=comment-card mutations are missed or change-card mutations trigger re-measurement
  test("detects comment card mutations and ignores change-card slot updates", () => {
    const doc = new DOMParser().parseFromString(
      `<div class="mind-editor-frame">
        <div data-testid="comment-layer"><div data-comment-card="c1" style="top: 40px"></div></div>
        <div data-testid="change-cards-layer"><div data-change-card-slot="p1" style="top: 80px"></div></div>
      </div>`,
      "text/html",
    );
    const frame = doc.querySelector(".mind-editor-frame");
    const commentLayer = doc.querySelector('[data-testid="comment-layer"]');
    const commentCard = doc.querySelector('[data-comment-card="c1"]');
    const changeSlot = doc.querySelector('[data-change-card-slot="p1"]');
    if (!frame || !commentLayer || !commentCard || !changeSlot) throw new Error("Missing DOM.");
    const prevElement = globalThis.Element;
    globalThis.Element = doc.defaultView.Element as unknown as typeof Element;
    try {
      const recordOf = (
        target: Node,
        addedNodes: Node[] = [],
        removedNodes: Node[] = [],
      ): MutationRecord => ({ target, addedNodes, removedNodes }) as unknown as MutationRecord;

      expect(touchesCommentCards([recordOf(commentCard)])).toBe(true);
      expect(touchesCommentCards([recordOf(frame, [commentLayer])])).toBe(true);
      expect(touchesCommentCards([recordOf(frame, [], [commentCard])])).toBe(true);
      expect(touchesCommentCards([recordOf(changeSlot)])).toBe(false);
      expect(touchesCommentCards([recordOf(frame, [changeSlot])])).toBe(false);
    } finally {
      globalThis.Element = prevElement;
    }
  });
});

describe("typing above waiting Change Cards", () => {
  // protects=typing before waiting Change Cards does not invalidate card snapshots or bounce --change-cards-height on every keystroke; fails_when=offset-only shifts compare unequal or setMarginCardsHeight writes unchanged heights
  test("sameCardGroupList ignores document offset shifts while detecting card changes", () => {
    const doc = makeDoc([{ text: "Intro paragraph." }, { text: "Second paragraph with edits." }]);
    const before = groupChangeCards(doc, [
      proposal({ id: "p1", request: "r1", from: 20, to: 30, removed: "old", added: "new" }),
    ]);
    const shifted = groupChangeCards(doc, [
      proposal({ id: "p1", request: "r1", from: 21, to: 31, removed: "old", added: "new" }),
    ]);
    const staled = groupChangeCards(doc, [
      proposal({
        id: "p1",
        request: "r1",
        from: 21,
        to: 31,
        removed: "old",
        added: "new",
        outOfDate: true,
      }),
    ]);
    const reworded = groupChangeCards(doc, [
      proposal({ id: "p1", request: "r1", from: 21, to: 31, removed: "old", added: "newer" }),
    ]);
    expect(sameCardGroupList(before, shifted)).toBe(true);
    expect(sameCardGroupList(before, staled)).toBe(false);
    expect(sameCardGroupList(before, reworded)).toBe(false);
  });

  test("setMarginCardsHeight skips redundant style writes when height is unchanged", () => {
    const values = new Map<string, string>();
    let writes = 0;
    let removes = 0;
    const frame = {
      style: {
        getPropertyValue: (name: string) => values.get(name) ?? "",
        setProperty: (name: string, value: string) => {
          writes += 1;
          values.set(name, value);
        },
        removeProperty: (name: string) => {
          removes += 1;
          values.delete(name);
          return "";
        },
      },
    } as unknown as HTMLElement;

    setMarginCardsHeight(frame, 0);
    expect(writes).toBe(0);
    expect(removes).toBe(0);

    setMarginCardsHeight(frame, 420.2);
    setMarginCardsHeight(frame, 420.8);
    expect(writes).toBe(1);
    expect(values.get("--change-cards-height")).toBe("421px");

    setMarginCardsHeight(frame, 500);
    expect(writes).toBe(2);
    expect(values.get("--change-cards-height")).toBe("500px");

    setMarginCardsHeight(frame, 0);
    setMarginCardsHeight(frame, 0);
    expect(removes).toBe(1);
    expect(values.get("--change-cards-height")).toBeUndefined();
  });
});
