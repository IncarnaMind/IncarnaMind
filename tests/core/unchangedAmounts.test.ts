import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { namedNote, proposeNamed } from "../../src/core/agents/proposals";
import {
  BLOCK_ID_ATTRIBUTE,
  COMMENT_MARK,
  GENERATED_MARK,
  MIND_CONTENT_FIELD,
  MISSING_NUMBER_NODE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { proposeRewrite, readSelection } from "../../src/core/proposals/write";
import { INLINE_CODE_MARK } from "../../src/shared/aiText";
import { markKeyOf, markValueOf } from "../../src/shared/markKeys";
import { resolveProposals } from "../../src/shared/proposals";

interface DeltaRun {
  insert: unknown;
  attributes?: Record<string, unknown>;
}

function makeDoc(
  content: readonly (
    | { text: string; attrs?: Record<string, unknown> }
    | { node: string; attrs?: Record<string, unknown> }
  )[],
): { doc: Y.Doc; blocks: Y.XmlFragment } {
  const doc = new Y.Doc();
  const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
  doc.transact(() => {
    const p = new Y.XmlElement("paragraph");
    p.setAttribute(BLOCK_ID_ATTRIBUTE, "blk-1");
    blocks.insert(0, [p]);
    let textNode: Y.XmlText | null = null;
    for (const part of content) {
      if ("text" in part) {
        if (!textNode) {
          textNode = new Y.XmlText();
          p.insert(p.length, [textNode]);
        }
        textNode.insert(textNode.length, part.text, part.attrs);
      } else {
        textNode = null;
        const el = new Y.XmlElement(part.node);
        for (const [k, v] of Object.entries(part.attrs ?? {})) {
          (el as unknown as { setAttribute(key: string, val: unknown): void }).setAttribute(k, v);
        }
        p.insert(p.length, [el]);
      }
    }
  });
  return { doc, blocks };
}

function runsOf(blocks: Y.XmlFragment): { text: string; attrs: Record<string, unknown> }[] {
  const p = blocks.get(0);
  if (!(p instanceof Y.XmlElement)) return [];
  const out: { text: string; attrs: Record<string, unknown> }[] = [];
  for (const child of p.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const run of child.toDelta() as DeltaRun[]) {
        if (typeof run.insert === "string") {
          out.push({ text: run.insert, attrs: run.attributes ?? {} });
        }
      }
    } else if (child instanceof Y.XmlElement) {
      out.push({ text: `<${child.nodeName}>`, attrs: child.getAttributes() });
    }
  }
  return out;
}

function aiMarkedText(blocks: Y.XmlFragment): string {
  return runsOf(blocks)
    .filter((run) => GENERATED_MARK in run.attrs)
    .map((run) => run.text)
    .join("");
}

function proposalDeleteText(blocks: Y.XmlFragment): string {
  return runsOf(blocks)
    .filter((run) => markValueOf(PROPOSAL_DELETE_MARK, run.attrs) !== undefined)
    .map((run) => run.text)
    .join("");
}

function proposalInsertText(blocks: Y.XmlFragment): string {
  return runsOf(blocks)
    .filter((run) => markValueOf(PROPOSAL_INSERT_MARK, run.attrs) !== undefined)
    .map((run) => run.text)
    .join("");
}

function blockLength(blocks: Y.XmlFragment): number {
  const p = blocks.get(0);
  if (!(p instanceof Y.XmlElement)) return 0;
  let total = 0;
  for (const child of p.toArray()) {
    total += child instanceof Y.XmlText ? child.length : 1;
  }
  return total;
}

function applyRewrite(doc: Y.Doc, blocks: Y.XmlFragment, nextText: string, accept = true): void {
  let seq = 0;
  const note = namedNote(blocks, { citation: () => null, waiting: "(w)", busy: "(b)" });
  doc.transact(() => {
    proposeNamed(blocks, note, [{ kind: "rewrite", at: 0, text: nextText }], {
      request: "req-1",
      newId: () => `p-${++seq}`,
      cited: () => null,
      notFound: "[not found]",
      made: {
        source: "outside-agent",
        agent: "Claude",
        pairingId: "pair-1",
        createdAt: "2026-12-28T10:00:00.000Z",
      },
    });
    if (accept) resolveProposals(blocks, () => true, "accept");
  });
}

describe("unchanged dollar amounts and non-node markers in newParagraphs", () => {
  it("keeps a single unchanged dollar amount unmarked when another word changes", () => {
    const { doc, blocks } = makeDoc([{ text: "Acme reported revenue of $48.2 million." }]);
    applyRewrite(doc, blocks, "Acme Inc reported revenue of $48.2 million.");
    expect(
      runsOf(blocks)
        .map((r) => r.text)
        .join(""),
    ).toBe("Acme Inc reported revenue of $48.2 million.");
    expect(aiMarkedText(blocks)).toBe("Inc ");
    doc.destroy();
  });

  it("keeps two unchanged dollar amounts unmarked", () => {
    const { doc, blocks } = makeDoc([{ text: "Acme spent $10 million and earned $48.2 million." }]);
    applyRewrite(doc, blocks, "Acme Inc spent $10 million and earned $48.2 million.");
    expect(aiMarkedText(blocks)).toBe("Inc ");
    doc.destroy();
  });

  it("keeps a highlighted dollar amount highlighted and unmarked as AI text", () => {
    const { doc, blocks } = makeDoc([
      { text: "Acme reported revenue of " },
      { text: "$48.2", attrs: { highlight: { color: "yellow" } } },
      { text: " million.", attrs: { highlight: null } },
    ]);
    applyRewrite(doc, blocks, "Acme Inc reported revenue of $48.2 million.");
    const amountRun = runsOf(blocks).find((run) => run.text.includes("$48.2"));
    expect(amountRun?.text).toBe("$48.2");
    expect(amountRun?.attrs.highlight).toEqual({ color: "yellow" });
    expect(GENERATED_MARK in (amountRun?.attrs ?? {})).toBe(false);
    expect(aiMarkedText(blocks)).toBe("Inc ");
    doc.destroy();
  });

  it("keeps partial emphasis (plain '$' before bold digits) intact and unmarked as AI text", () => {
    const { doc, blocks } = makeDoc([
      { text: "Acme reported revenue of $" },
      { text: "48.2", attrs: { bold: true } },
      { text: " million.", attrs: { bold: null } },
    ]);
    applyRewrite(doc, blocks, "Acme Inc reported revenue of $**48.2** million.");
    const boldRun = runsOf(blocks).find((run) => run.text === "48.2");
    expect(boldRun?.attrs.bold).toBe(true);
    expect(GENERATED_MARK in (boldRun?.attrs ?? {})).toBe(false);
    expect(aiMarkedText(blocks)).toBe("Inc ");
    doc.destroy();
  });

  it("keeps US$ and A$ amounts unmarked", () => {
    const { doc, blocks } = makeDoc([{ text: "Acme booked US$48.2 million and A$12 million." }]);
    applyRewrite(doc, blocks, "Acme Inc booked US$48.2 million and A$12 million.");
    expect(aiMarkedText(blocks)).toBe("Inc ");
    doc.destroy();
  });

  it("marks only the changed dollar amount as AI text", () => {
    const { doc, blocks } = makeDoc([{ text: "Acme earned $40 million." }]);
    applyRewrite(doc, blocks, "Acme earned $48.2 million.");
    expect(
      runsOf(blocks)
        .map((r) => r.text)
        .join(""),
    ).toBe("Acme earned $48.2 million.");
    expect(aiMarkedText(blocks)).toBe("$48.2");
    doc.destroy();
  });

  it("keeps an inline formula beside an unchanged dollar amount both intact and unmarked", () => {
    const { doc, blocks } = makeDoc([
      { text: "Acme uses " },
      { node: "inlineMath", attrs: { latex: "x^2" } },
      { text: " and earned $48.2 million." },
    ]);
    applyRewrite(doc, blocks, "Acme Inc uses $x^2$ and earned $48.2 million.");
    const runs = runsOf(blocks);
    expect(runs.some((r) => r.text === "<inlineMath>" && r.attrs.latex === "x^2")).toBe(true);
    expect(aiMarkedText(blocks)).toBe("Inc ");
    doc.destroy();
  });

  it("keeps a trailing '$' at the end of a paragraph unmarked", () => {
    const { doc, blocks } = makeDoc([{ text: "Acme reports in $" }]);
    applyRewrite(doc, blocks, "Acme Inc reports in $");
    expect(
      runsOf(blocks)
        .map((r) => r.text)
        .join(""),
    ).toBe("Acme Inc reports in $");
    expect(aiMarkedText(blocks)).toBe("Inc ");
    doc.destroy();
  });

  it("does not strike out an unchanged dollar amount in a waiting change", () => {
    const { doc, blocks } = makeDoc([{ text: "Acme reported revenue of $48.2 million." }]);
    applyRewrite(doc, blocks, "Acme Inc reported revenue of $48.2 million.", false);
    expect(proposalDeleteText(blocks)).toBe("");
    expect(proposalInsertText(blocks)).toBe("Inc ");
    doc.destroy();
  });

  it("does not split surrounding text around literal missing-number words once marks are used", () => {
    const { doc, blocks } = makeDoc([
      { text: "Acme growth was " },
      { node: MISSING_NUMBER_NODE },
      { text: " and 营收[缺少数字]亿元." },
    ]);
    const read = readSelection(
      blocks,
      { blockId: "blk-1", offset: 0 },
      { blockId: "blk-1", offset: blockLength(blocks) },
      "[缺少数字]",
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    let seq = 0;
    doc.transact(() => {
      proposeRewrite(
        read.selection,
        "Acme Inc growth was [缺少数字] and 营收[缺少数字]亿元.",
        "req-1",
        () => `p-${++seq}`,
      );
      resolveProposals(blocks, () => true, "accept");
    });
    expect(aiMarkedText(blocks)).toBe("Inc ");
    doc.destroy();
  });

  it("does not split a dollar amount when a leftover unmatched [n] sits inside it", () => {
    const { doc, blocks } = makeDoc([{ text: "Acme reported revenue of $48.2 million." }]);
    const read = readSelection(
      blocks,
      { blockId: "blk-1", offset: 0 },
      { blockId: "blk-1", offset: blockLength(blocks) },
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    let seq = 0;
    let unmatched = 0;
    doc.transact(() => {
      const written = proposeRewrite(
        read.selection,
        "Acme Inc reported revenue of $[9]48.2 million.",
        "req-1",
        () => `p-${++seq}`,
      );
      unmatched = written.notes.unmatchedMarkers;
      resolveProposals(blocks, () => true, "accept");
    });
    expect(unmatched).toBe(1);
    expect(
      runsOf(blocks)
        .map((r) => r.text)
        .join(""),
    ).toBe("Acme Inc reported revenue of $48.2 million.");
    expect(aiMarkedText(blocks)).toBe("Inc ");
    doc.destroy();
  });

  const amountMarks: readonly {
    name: string;
    attrs: Record<string, unknown>;
    clear: Record<string, null>;
    markdown?: (amount: string) => string;
  }[] = [
    { name: "highlight", attrs: { highlight: { color: "yellow" } }, clear: { highlight: null } },
    { name: "underline", attrs: { underline: {} }, clear: { underline: null } },
    { name: "colour", attrs: { textStyle: { color: "#2563eb" } }, clear: { textStyle: null } },
    { name: "inline code", attrs: { [INLINE_CODE_MARK]: {} }, clear: { [INLINE_CODE_MARK]: null } },
    {
      name: "link",
      attrs: { link: { href: "https://example.com" } },
      clear: { link: null },
    },
    {
      name: "bold",
      attrs: { bold: true },
      clear: { bold: null },
      markdown: (amount) => `**${amount}**`,
    },
    {
      name: "comment",
      attrs: { [markKeyOf(COMMENT_MARK, "c-1")]: { id: "c-1" } },
      clear: { [markKeyOf(COMMENT_MARK, "c-1")]: null },
    },
  ];

  it.each(amountMarks)(
    "preserves formatting and AI marks when '$' is plain and only '48.2' has $name (English and Chinese)",
    ({ attrs, clear, markdown }) => {
      const en = makeDoc([
        { text: "Acme reported revenue of $" },
        { text: "48.2", attrs },
        { text: " million.", attrs: clear },
      ]);
      const shown = markdown ? `$${markdown("48.2")}` : "$48.2";
      applyRewrite(en.doc, en.blocks, `Acme Inc reported revenue of ${shown} million.`);
      const enRuns = runsOf(en.blocks);
      expect(enRuns.map((r) => r.text).join("")).toBe(
        "Acme Inc reported revenue of $48.2 million.",
      );
      const enNum = enRuns.find((r) => r.text === "48.2");
      expect(enNum?.attrs).toEqual(attrs);
      expect(aiMarkedText(en.blocks)).toBe("Inc ");
      en.doc.destroy();

      const zh = makeDoc([
        { text: "公司营收$" },
        { text: "48.2", attrs },
        { text: "万元。", attrs: clear },
      ]);
      applyRewrite(zh.doc, zh.blocks, `公司今年营收${shown}万元。`);
      const zhRuns = runsOf(zh.blocks);
      expect(zhRuns.map((r) => r.text).join("")).toBe("公司今年营收$48.2万元。");
      const zhNum = zhRuns.find((r) => r.text === "48.2");
      expect(zhNum?.attrs).toEqual(attrs);
      expect(aiMarkedText(zh.blocks)).toBe("今年");
      zh.doc.destroy();
    },
  );

  it.each(amountMarks)(
    "preserves formatting and AI marks when the whole '$48.2' has $name (English and Chinese)",
    ({ attrs, clear, markdown }) => {
      const en = makeDoc([
        { text: "Acme reported revenue of " },
        { text: "$48.2", attrs },
        { text: " million.", attrs: clear },
      ]);
      const shown = markdown ? markdown("$48.2") : "$48.2";
      applyRewrite(en.doc, en.blocks, `Acme Inc reported revenue of ${shown} million.`);
      const enRuns = runsOf(en.blocks);
      expect(enRuns.map((r) => r.text).join("")).toBe(
        "Acme Inc reported revenue of $48.2 million.",
      );
      const enWhole = enRuns.find((r) => r.text === "$48.2");
      expect(enWhole?.attrs).toEqual(attrs);
      expect(aiMarkedText(en.blocks)).toBe("Inc ");
      en.doc.destroy();

      const zh = makeDoc([
        { text: "公司营收" },
        { text: "$48.2", attrs },
        { text: "万元。", attrs: clear },
      ]);
      applyRewrite(zh.doc, zh.blocks, `公司今年营收${shown}万元。`);
      const zhRuns = runsOf(zh.blocks);
      expect(zhRuns.map((r) => r.text).join("")).toBe("公司今年营收$48.2万元。");
      const zhWhole = zhRuns.find((r) => r.text === "$48.2");
      expect(zhWhole?.attrs).toEqual(attrs);
      expect(aiMarkedText(zh.blocks)).toBe("今年");
      zh.doc.destroy();
    },
  );

  it("keeps both a uniformly formatted and a partially formatted identical amount in one paragraph", () => {
    const { doc, blocks } = makeDoc([
      { text: "Acme paid " },
      { text: "$48.2", attrs: { highlight: { color: "yellow" } } },
      { text: " and billed $", attrs: { highlight: null } },
      { text: "48.2", attrs: { underline: {} } },
      { text: " today.", attrs: { underline: null } },
    ]);
    applyRewrite(doc, blocks, "Acme Inc paid $48.2 and billed $48.2 today.");
    const runs = runsOf(blocks);
    expect(runs.map((r) => r.text).join("")).toBe("Acme Inc paid $48.2 and billed $48.2 today.");
    expect(runs.find((r) => r.text === "$48.2")?.attrs).toEqual({ highlight: { color: "yellow" } });
    expect(runs.find((r) => r.text === "48.2")?.attrs).toEqual({ underline: {} });
    expect(aiMarkedText(blocks)).toBe("Inc ");
    doc.destroy();
  });
});
