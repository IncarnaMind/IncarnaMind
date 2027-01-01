import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { everySentence, sourceNamesIn } from "../../src/core/answers/checks/sentences";
import { judgedNow } from "../../src/core/answers/checks/standing";
import { ownSectionUnitLines, unitLinesCache } from "../../src/core/answers/checks/unitLinesAbove";
import {
  BLOCK_ID_ATTRIBUTE,
  CALCULATED_FIGURE_NODE,
  CITATION_NODE,
  CLAIM_CHECK_MARK,
  FOOTNOTE_NODE,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
  WORD_CHANGE_ID,
} from "../../src/core/api";

function makeRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(rng: () => number, items: readonly T[]): T =>
  items[Math.floor(rng() * items.length)] as T;

const el = (
  name: string,
  attrs: Record<string, unknown>,
  kids: (Y.XmlElement | Y.XmlText)[] = [],
) => {
  const made = new Y.XmlElement(name);
  for (const [k, v] of Object.entries(attrs)) made.setAttribute(k, v as string);
  if (kids.length > 0) made.insert(0, kids);
  return made;
};

const TEXT_POOL = [
  "Revenue reached 412 in Q3.",
  "All amounts in USD millions.",
  "Figures in thousands.",
  "Operating margin fell to 14.5% in May.",
  "The berth closed on Monday. Repairs finished in June.",
  "See Annual Report 2026.",
  "Unit volume rose by 18% year on year.",
  "Net debt stood at 95.4 at year end.",
];

const CITE_ATTRS = {
  id: "c-1",
  passageId: "p-1",
  documentId: "d-1",
  documentName: "Annual Report.pdf",
  quote: "Revenue reached 412 in Q3.",
  status: "found",
};

const FIGURE_ATTRS = {
  id: "fig-1",
  figureId: "f-1",
  display: "412.0",
  value: 412,
  unit: "USD million",
};

const validCheck = (
  id: string,
  state: "supported" | "contradicted" | "unsupported",
  text: string,
  footnote = false,
) => ({
  id,
  state,
  text,
  judgedWith: {
    framing: "f0",
    frame: "fr0",
    opening: "op0",
    units: "u0",
    context: "ctx0",
  },
  ...(footnote && { footnote: true }),
});

function makeNote(doc: Y.Doc, nextId: () => string) {
  const blocks = doc.getXmlFragment("content");
  const para = (text: string, extras: Y.XmlElement[] = []) =>
    el("paragraph", { [BLOCK_ID_ATTRIBUTE]: nextId() }, [new Y.XmlText(text), ...extras]);
  const checkedText = new Y.XmlText("Revenue reached 412 in Q3. Operating costs fell 8%.");
  checkedText.format(0, "Revenue reached 412 in Q3.".length, {
    [CLAIM_CHECK_MARK]: validCheck("chk-init", "supported", "Revenue reached 412 in Q3."),
  });
  const cell = (kids: Y.XmlElement[]) => el("tableCell", {}, kids);
  const headerCell = (text: string) => el("tableHeader", {}, [para(text)]);
  const nestedTable = el("table", { [BLOCK_ID_ATTRIBUTE]: nextId() }, [
    el("tableRow", {}, [headerCell("Region"), headerCell("Sales")]),
    el("tableRow", {}, [cell([para("North America")]), cell([para("Sales reached 210 in Q2.")])]),
  ]);
  const tableA = el("table", { [BLOCK_ID_ATTRIBUTE]: nextId() }, [
    el("tableRow", {}, [headerCell("Segment"), headerCell("Detail")]),
    el("tableRow", {}, [
      cell([para("Harbour")]),
      cell([
        para("Fees rose by 9% over the quarter.", [el(CITATION_NODE, { ...CITE_ATTRS })]),
        nestedTable,
      ]),
    ]),
    el("tableRow", {}, [
      cell([para("Cargo")]),
      cell([para("Total tonnage was ", [el(CALCULATED_FIGURE_NODE, { ...FIGURE_ATTRS })])]),
    ]),
  ]);
  const tableB = el("table", { [BLOCK_ID_ATTRIBUTE]: nextId() }, [
    el("tableRow", {}, [headerCell("Metric"), headerCell("Value")]),
    el("tableRow", {}, [cell([para("Margin")]), cell([para("Gross margin was 41.2%.")])]),
  ]);
  const list = el("bulletList", { [BLOCK_ID_ATTRIBUTE]: nextId() }, [
    el("listItem", {}, [para("All amounts in USD millions.")]),
    el("listItem", {}, [
      para("Vessel calls reached 412.", [
        el(FOOTNOTE_NODE, { [BLOCK_ID_ATTRIBUTE]: nextId() }, [
          new Y.XmlText("Excludes coastal barges with 12 calls."),
        ]),
      ]),
    ]),
  ]);
  const quote = el("blockquote", { [BLOCK_ID_ATTRIBUTE]: nextId() }, [
    para("All amounts in USD millions. Costs declined 6% in Q4."),
  ]);

  doc.transact(() => {
    blocks.insert(0, [
      el("heading", { [BLOCK_ID_ATTRIBUTE]: nextId(), level: 1 }, [new Y.XmlText("Q3 Review")]),
      para("All amounts in USD millions."),
      el("paragraph", { [BLOCK_ID_ATTRIBUTE]: nextId() }, [
        checkedText,
        el(CITATION_NODE, { ...CITE_ATTRS, id: "c-0" }),
      ]),
      list,
      quote,
      tableA,
      el("heading", { [BLOCK_ID_ATTRIBUTE]: nextId(), level: 2 }, [new Y.XmlText("Appendix")]),
      tableB,
      para("Final summary line with 19 vessels."),
    ]);
  });
  return blocks;
}

function walkElements(root: Y.XmlFragment | Y.XmlElement): Y.XmlElement[] {
  const out: Y.XmlElement[] = [];
  const visit = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlElement) {
        out.push(child);
        visit(child);
      }
    }
  };
  visit(root);
  return out;
}

function snapshotReads(doc: Y.Doc) {
  const blocks = doc.getXmlFragment("content");
  const sentences = everySentence(blocks, { headings: true, figures: true });
  const unitCacheFalse = unitLinesCache();
  const unitCacheTrue = unitLinesCache();
  return {
    sentences: sentences.map((s) => ({
      blockId: s.blockId,
      from: s.from,
      to: s.to,
      text: s.text,
      context: s.context,
      occurrence: s.occurrence,
      cited: s.cited,
      citations: s.citations,
      figures: (s.figures ?? []).map((f) => ({
        reading: f.reading,
        locator: f.locator,
        label: f.label,
        unitLines: f.unitLines,
        table: f.table,
      })),
      unitsFalse: ownSectionUnitLines(s, false, unitCacheFalse),
      unitsTrue: ownSectionUnitLines(s, true, unitCacheTrue),
    })),
    sourceNames: sourceNamesIn(blocks).map((s) => ({
      blockId: s.element.getAttribute(BLOCK_ID_ATTRIBUTE),
      from: s.from,
      to: s.to,
    })),
    judged: [...judgedNow(blocks, "Test Note").entries()].sort(([a], [b]) => a.localeCompare(b)),
  };
}

function snapshotFresh(doc: Y.Doc) {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return snapshotReads(copy);
}

function cloneElement(source: Y.XmlElement, nextId: () => string): Y.XmlElement {
  const attrs: Record<string, unknown> = { ...source.getAttributes() };
  if (typeof attrs[BLOCK_ID_ATTRIBUTE] === "string") attrs[BLOCK_ID_ATTRIBUTE] = nextId();
  const kids: (Y.XmlElement | Y.XmlText)[] = [];
  for (const child of source.toArray()) {
    if (child instanceof Y.XmlText) {
      const text = new Y.XmlText();
      text.applyDelta(child.toDelta());
      kids.push(text);
    } else if (child instanceof Y.XmlElement) {
      kids.push(cloneElement(child, nextId));
    }
  }
  return el(source.nodeName, attrs, kids);
}

function runSeed(seed: number, steps: number) {
  const rng = makeRng(seed);
  let idSeq = 1;
  const nextId = () => `b-${seed}-${idSeq++}`;
  const doc = new Y.Doc();
  const blocks = makeNote(doc, nextId);
  const undo = new Y.UndoManager(blocks, { captureTimeout: 0 });
  const initial = snapshotReads(doc);
  expect(initial.judged.length).toBeGreaterThan(0);
  expect(initial).toEqual(snapshotFresh(doc));
  let sawNonEmptyJudged = initial.judged.length > 0;

  const TEXT_CONTAINERS = new Set(["paragraph", "heading", FOOTNOTE_NODE]);
  const CHANGE_HOLDERS = new Set([
    "paragraph",
    "heading",
    "blockquote",
    "tableRow",
    "tableCell",
    "listItem",
    FOOTNOTE_NODE,
  ]);

  for (let step = 0; step < steps; step += 1) {
    const all = walkElements(blocks);
    const textEls = all.filter((e) => TEXT_CONTAINERS.has(e.nodeName));
    const holders = all.filter((e) => CHANGE_HOLDERS.has(e.nodeName));
    const tables = all.filter((e) => e.nodeName === "table");
    const op = Math.floor(rng() * 11);

    if (op === 0 && textEls.length > 0) {
      // Edit text inside a paragraph, heading, cell, quote, list item, or footnote.
      const target = pick(rng, textEls);
      const xmlTexts = target.toArray().filter((c): c is Y.XmlText => c instanceof Y.XmlText);
      doc.transact(() => {
        const textNode = xmlTexts[0] ?? new Y.XmlText();
        if (xmlTexts.length === 0) target.insert(0, [textNode]);
        const len = textNode.length;
        if (len > 4 && rng() < 0.45) {
          const at = Math.floor(rng() * (len - 2));
          const del = Math.min(len - at, 1 + Math.floor(rng() * 8));
          textNode.delete(at, del);
        } else {
          const insert = ` ${pick(rng, TEXT_POOL)}`;
          const at = Math.floor(rng() * (len + 1));
          textNode.insert(at, insert);
        }
      });
    } else if (op === 1 && textEls.length > 0) {
      // Put on, update, or remove a check mark (including custom sentence-cut spans).
      const target = pick(rng, textEls);
      const xmlText = target.toArray().find((c): c is Y.XmlText => c instanceof Y.XmlText);
      if (xmlText && xmlText.length >= 6) {
        const from = Math.floor(rng() * (xmlText.length - 4));
        const len = Math.min(xmlText.length - from, 3 + Math.floor(rng() * 16));
        const slice = xmlText.toString().slice(from, from + len);
        doc.transact(() => {
          const clear = rng() < 0.35;
          xmlText.format(from, len, {
            [CLAIM_CHECK_MARK]: clear
              ? null
              : validCheck(
                  `chk-${step}`,
                  pick(rng, ["supported", "contradicted", "unsupported"] as const),
                  slice,
                  target.nodeName === FOOTNOTE_NODE,
                ),
          });
        });
      }
    } else if (op === 2 && holders.length > 0) {
      // Put on or take back a Word tracked change or app Proposal on a row, cell, quote, list item, or block.
      const target = pick(rng, holders);
      const isWord = rng() < 0.6;
      const mode = rng();
      doc.transact(() => {
        if (mode < 0.35) {
          target.removeAttribute(PROPOSAL_ATTRIBUTE);
        } else {
          target.setAttribute(PROPOSAL_ATTRIBUTE, {
            id: isWord ? `${WORD_CHANGE_ID}${step}` : `prop-${step}`,
            kind: rng() < 0.65 ? "delete" : "insert",
            request: isWord ? "w" : `req-${step}`,
          } as unknown as string);
        }
      });
    } else if (op === 3 && textEls.length > 0) {
      // Put on, accept, or reject a Word tracked change or app Proposal on a text range.
      const target = pick(rng, textEls);
      const xmlText = target.toArray().find((c): c is Y.XmlText => c instanceof Y.XmlText);
      if (xmlText && xmlText.length >= 4) {
        const from = Math.floor(rng() * (xmlText.length - 2));
        const len = Math.min(xmlText.length - from, 2 + Math.floor(rng() * 10));
        const isWord = rng() < 0.55;
        const markKey = rng() < 0.55 ? PROPOSAL_DELETE_MARK : PROPOSAL_INSERT_MARK;
        const action = rng();
        doc.transact(() => {
          if (action < 0.5) {
            xmlText.format(from, len, {
              [markKey]: {
                id: isWord ? `${WORD_CHANGE_ID}t-${step}` : `pt-${step}`,
                request: isWord ? "w" : `rt-${step}`,
              },
            });
          } else if (action < 0.78) {
            // Accept/take back mark (clear format).
            xmlText.format(from, len, {
              [PROPOSAL_DELETE_MARK]: null,
              [PROPOSAL_INSERT_MARK]: null,
            });
          } else {
            // Reject insert / accept delete by removing the text stretch.
            xmlText.delete(from, len);
          }
        });
      }
    } else if (op === 4 && textEls.length > 0) {
      // Insert or remove an inline Citation, calculated figure, or footnote.
      const target = pick(
        rng,
        textEls.filter((e) => e.nodeName !== FOOTNOTE_NODE),
      );
      if (target) {
        doc.transact(() => {
          const inlineEls = target
            .toArray()
            .map((node, index) => ({ node, index }))
            .filter(
              ({ node }) =>
                node instanceof Y.XmlElement &&
                (node.nodeName === CITATION_NODE ||
                  node.nodeName === CALCULATED_FIGURE_NODE ||
                  node.nodeName === FOOTNOTE_NODE),
            );
          if (inlineEls.length > 0 && rng() < 0.45) {
            target.delete(pick(rng, inlineEls).index, 1);
          } else {
            const kind = Math.floor(rng() * 3);
            const node =
              kind === 0
                ? el(CITATION_NODE, { ...CITE_ATTRS, id: `c-${step}` })
                : kind === 1
                  ? el(CALCULATED_FIGURE_NODE, {
                      ...FIGURE_ATTRS,
                      id: `fig-${step}`,
                      value: 100 + step,
                    })
                  : el(FOOTNOTE_NODE, { [BLOCK_ID_ATTRIBUTE]: nextId() }, [
                      new Y.XmlText(`Footnote ${step} states 75 units.`),
                    ]);
            target.insert(Math.floor(rng() * (target.length + 1)), [node]);
          }
        });
      }
    } else if (op === 5 && tables.length >= 2) {
      // Move a non-header row between two tables (avoiding cycles by moving only plain rows).
      const src = pick(rng, tables);
      const dst = pick(
        rng,
        tables.filter((t) => t !== src),
      );
      const rows = src.toArray();
      if (rows.length > 2) {
        const idx = 1 + Math.floor(rng() * (rows.length - 1));
        const row = rows[idx];
        const hasNestedTable =
          row instanceof Y.XmlElement && walkElements(row).some((e) => e.nodeName === "table");
        if (row instanceof Y.XmlElement && !hasNestedTable) {
          doc.transact(() => {
            const copy = cloneElement(row, nextId);
            src.delete(idx, 1);
            dst.insert(dst.length, [copy]);
          });
        }
      }
    } else if (op === 6 && holders.length > 0) {
      // Toggle leftOut (includeInContext) on a block or container.
      const target = pick(rng, holders);
      doc.transact(() => {
        if (target.getAttribute(INCLUDE_IN_CONTEXT_ATTRIBUTE) === (false as unknown as string)) {
          target.removeAttribute(INCLUDE_IN_CONTEXT_ATTRIBUTE);
        } else {
          target.setAttribute(INCLUDE_IN_CONTEXT_ATTRIBUTE, false as unknown as string);
        }
      });
    } else if (op === 7) {
      // Insert or delete a top-level paragraph, heading, or blockquote.
      doc.transact(() => {
        if (blocks.length > 4 && rng() < 0.35) {
          const removable = blocks
            .toArray()
            .map((n, i) => ({ n, i }))
            .filter(({ n }) => n instanceof Y.XmlElement && n.nodeName !== "table");
          if (removable.length > 1) blocks.delete(pick(rng, removable).i, 1);
        } else {
          const at = Math.floor(rng() * (blocks.length + 1));
          const kind = Math.floor(rng() * 3);
          const created =
            kind === 0
              ? el("paragraph", { [BLOCK_ID_ATTRIBUTE]: nextId() }, [
                  new Y.XmlText(pick(rng, TEXT_POOL)),
                ])
              : kind === 1
                ? el("heading", { [BLOCK_ID_ATTRIBUTE]: nextId(), level: 2 }, [
                    new Y.XmlText(`Section ${step}`),
                  ])
                : el("blockquote", { [BLOCK_ID_ATTRIBUTE]: nextId() }, [
                    el("paragraph", { [BLOCK_ID_ATTRIBUTE]: nextId() }, [
                      new Y.XmlText(pick(rng, TEXT_POOL)),
                    ]),
                  ]);
          blocks.insert(at, [created]);
        }
      });
    } else if (op === 8 && holders.length > 0) {
      // Accept or reject a whole-block Word/app Proposal by removing attribute or deleting block.
      const withProp = holders.filter((h) => h.getAttribute(PROPOSAL_ATTRIBUTE) != null);
      if (withProp.length > 0) {
        const target = pick(rng, withProp);
        doc.transact(() => {
          if (
            rng() < 0.65 ||
            !(target.parent instanceof Y.XmlElement || target.parent instanceof Y.XmlFragment)
          ) {
            target.removeAttribute(PROPOSAL_ATTRIBUTE);
          } else {
            const parent = target.parent;
            const idx = parent.toArray().indexOf(target);
            if (idx >= 0 && parent.length > 1) parent.delete(idx, 1);
            else target.removeAttribute(PROPOSAL_ATTRIBUTE);
          }
        });
      }
    } else if (op === 9) {
      undo.undo();
    } else {
      undo.redo();
    }

    const live = snapshotReads(doc);
    if (live.judged.length > 0) sawNonEmptyJudged = true;
    expect(live, `cache mismatch at seed=${seed} step=${step} op=${op}`).toEqual(
      snapshotFresh(doc),
    );
  }
  expect(sawNonEmptyJudged).toBe(true);
}

// protects=all kept Y.Doc reads (everySentence, sourceNamesIn, ownSectionUnitLines, judgedNow) match a fresh decoded Y.Doc after arbitrary edits, tracked changes, moves, and Undo; fails_when=any per-element or per-block cache returns stale results after ancestor, sibling, mark, or Undo changes
describe("kept reads match a fresh Y.Doc across random edits", () => {
  for (const seed of [101, 202, 303]) {
    test(`seed ${seed}: 200 random edits keep everySentence, sourceNamesIn, unit lines, and judgedNow exact`, () => {
      runSeed(seed, 200);
    }, 30_000);
  }
});
