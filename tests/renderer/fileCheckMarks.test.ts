import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { createElement as createYElement } from "../../src/core/answers/blocks";
import {
  BLOCK_ID_ATTRIBUTE,
  type CheckDoc,
  MIND_CONTENT_FIELD,
  MIND_SETTINGS_FIELD,
} from "../../src/core/api";
import { writeVerification } from "../../src/shared/verification";
import { mountViewerDom } from "../helpers/viewerDom";

vi.hoisted(() => {
  if (!("window" in globalThis)) {
    const stubDoc = { oninput: null, createElement: () => ({ oninput: null, style: {} }) };
    Object.assign(globalThis, { window: { document: stubDoc }, document: stubDoc });
  }
});

describe("domQuote single-pass multi-quote marking (#4226)", () => {
  let dom: ReturnType<typeof mountViewerDom>;

  beforeEach(() => {
    dom = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
  });

  afterEach(async () => {
    await dom.unmount();
  });

  test("marks 250 claims across a 50-page (>200k char) DOM in a single pass", async () => {
    const { markTexts, textNodes } = await import("../../src/renderer/src/viewer/domQuote");
    const filler = "Coastal transport telemetry verified across northern tidal stations. ".repeat(
      12,
    );
    const buildDoc = (pages: number) => {
      const el = document.createElement("div");
      const reqs: Array<{
        quote: string;
        style: { className: string; data: Record<string, string> };
      }> = [];
      for (let page = 1; page <= pages; page++) {
        const section = document.createElement("section");
        for (let c = 1; c <= 5; c++) {
          const idx = (page - 1) * 5 + c;
          const p = document.createElement("p");
          const sentence = `Audit record P${page}-C${c} confirmed ${100 + idx} vessels at terminal ${idx}.`;
          p.textContent = `${filler}${sentence} ${filler}`;
          section.appendChild(p);
          reqs.push({
            quote: sentence,
            style: {
              className:
                idx % 4 === 0
                  ? "file-check-text claim-wash claim-wash--contradicted"
                  : "file-check-text",
              data: { fileCheck: `chk-${idx}` },
            },
          });
        }
        el.appendChild(section);
      }
      return { el, reqs };
    };

    const measureOn50Pages = (claimCount: number) => {
      const built = buildDoc(50);
      dom.container.replaceChildren(built.el);
      const nodes = textNodes(built.el);
      const reqs = built.reqs.slice(0, claimCount);
      const start = performance.now();
      const lastMarked = markTexts(nodes, reqs);
      return { ms: performance.now() - start, el: built.el, lastMarked };
    };

    // Warm up JIT, then compare 25 claims vs 250 claims (10×) on the same 50-page (>200k char) DOM, best of three.
    measureOn50Pages(25);
    const smallSamples: number[] = [];
    const bigSamples: number[] = [];
    let bigRoot: HTMLDivElement | null = null;
    let marked: ReturnType<typeof markTexts> = [];
    for (let i = 0; i < 3; i += 1) {
      smallSamples.push(measureOn50Pages(25).ms);
      const big = measureOn50Pages(250);
      bigSamples.push(big.ms);
      bigRoot = big.el;
      marked = big.lastMarked;
    }

    expect(bigRoot?.textContent?.length ?? 0).toBeGreaterThan(200_000);
    expect(marked.filter((list) => (list?.length ?? 0) > 0)).toHaveLength(250);
    expect(bigRoot?.querySelectorAll("mark[data-file-check]").length).toBe(250);
    // Single-pass preparePieces runs once for both 25 and 250 claims (~1.1-1.5×); per-claim preparation scales ~10×.
    expect(Math.min(...bigSamples)).toBeLessThan(Math.min(...smallSamples) * 4);
  });

  test("preserves distinct checks when identical sentence text appears in two paragraphs", async () => {
    const { markTexts, textNodes } = await import("../../src/renderer/src/viewer/domQuote");
    const root = document.createElement("div");
    dom.container.appendChild(root);

    const p1 = document.createElement("p");
    p1.textContent = "Revenue grew by 10%.";
    const p2 = document.createElement("p");
    p2.textContent = "Revenue grew by 10%.";
    root.append(p1, p2);

    const marked = markTexts(textNodes(root), [
      {
        quote: "Revenue grew by 10%.",
        style: { className: "file-check-text", data: { fileCheck: "chk-1" } },
      },
      {
        quote: "Revenue grew by 10%.",
        style: { className: "file-check-text", data: { fileCheck: "chk-2" } },
      },
    ]);

    expect(marked[0]?.length).toBe(1);
    expect(marked[1]?.length).toBe(1);
    expect(root.querySelector('mark[data-file-check="chk-1"]')).not.toBeNull();
    expect(root.querySelector('mark[data-file-check="chk-2"]')).not.toBeNull();
  });
});

describe("a check's marks in a Word file's page", () => {
  let dom: ReturnType<typeof mountViewerDom>;

  beforeEach(() => {
    dom = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
  });

  afterEach(async () => {
    await dom.unmount();
  });

  const marksIn = async (
    html: string,
    sentences: readonly {
      text: string;
      stand?: "cell" | "note";
      row?: string;
      page?: number;
      onPage?: number;
    }[],
  ) => {
    const { markChecksInDom } = await import("../../src/renderer/src/viewer/checkMarksInDom");
    const root = document.createElement("div");
    root.innerHTML = html;
    dom.container.appendChild(root);
    const claims = sentences.map(({ text }, index) => ({
      sentence: { from: index, to: index + 1, text },
      shown: { state: "unsupported" },
      check: { id: `check-${index}`, state: "unsupported" },
    }));
    markChecksInDom(
      root,
      claims as unknown as Parameters<typeof markChecksInDom>[1],
      false,
      (claim) => {
        const {
          stand = "text",
          row = null,
          page = null,
          onPage = null,
        } = sentences[claim.sentence.from] ?? {};
        return { stand, row, page, onPage };
      },
    );
    return sentences.map((_, index) =>
      [...root.querySelectorAll<HTMLElement>(`mark[data-file-check="check-${index}"]`)].map(
        (mark) => {
          const page = mark.closest<HTMLElement>("[data-page-number]")?.dataset.pageNumber;
          return `${page ? `page ${page}` : mark.closest("td") ? "cell" : mark.closest("ol") ? "note" : "text"}: ${mark.textContent}`;
        },
      ),
    );
  };

  test("a sentence with a footnote after it has its mark", async () => {
    expect(
      await marksIn(
        "<p><span>The Mill Lane station cost £48,500.</span><sup>4</sup><span> The town hall station cost £31,200.</span></p>",
        [
          { text: "The Mill Lane station cost £48,500.\uFFFC" },
          { text: "The town hall station cost £31,200." },
        ],
      ),
    ).toEqual([
      ["text: The Mill Lane station cost £48,500."],
      ["text: The town hall station cost £31,200."],
    ]);
  });

  test("a table row is marked in the table, not at the same word in the text above it", async () => {
    const page =
      "<p>Trips by quarter are set out below.</p><table><tr><td><p>Quarter</p></td><td><p>Trips</p></td></tr></table>";
    expect(await marksIn(page, [{ text: "Quarter", stand: "cell" }])).toEqual([["cell: Quarter"]]);
    // A PDF's page draws a table as loose text.
    expect(await marksIn("<p>Quarter</p>", [{ text: "Quarter", stand: "cell" }])).toEqual([
      ["text: Quarter"],
    ]);
  });

  // protects=a footnote's sentence has its mark on its own words under the page, and the same words in the text keep theirs (#4978); fails_when=the footnote's result is drawn on the text above it
  test("a footnote's sentence is marked in the footnote", async () => {
    const words = "Counts leave out school trips.";
    expect(
      await marksIn(
        `<section class="docx"><article><p>${words}<sup>1</sup></p></article><ol><li><p>${words}</p></li></ol></section>`,
        [{ text: words, stand: "note" }, { text: `${words}\uFFFC` }],
      ),
    ).toEqual([[`note: ${words}`], [`text: ${words}`]]);
  });

  const pdfPage = (number: number, ...lines: string[]) =>
    `<section data-page-number="${number}">${lines.map((line) => `<span>${line}</span><br>`).join("")}</section>`;

  test("a PDF's sentence is marked on its own page, not where its words stand first", async () => {
    const pages =
      pdfPage(2, "5 Money 8") +
      pdfPage(8, "5 Money", "The service spent less.") +
      pdfPage(9, "5 Money");
    expect(
      await marksIn(pages, [
        { text: "5 Money", page: 8 },
        { text: "The service spent less.", page: 8 },
      ]),
    ).toEqual([["page 8: 5 Money"], ["page 8: The service spent less."]]);
    expect(await marksIn(pdfPage(2, "5 Money 8"), [{ text: "5 Money", page: 8 }])).toEqual([[]]);
  });

  test("a PDF's sentence that runs over the page's end has its mark on the first page", async () => {
    const first = "The council paid for the roof and";
    const text = `${first} the new boiler in March.`;
    const pages =
      pdfPage(4, "The council paid for two things.", "The council paid for the", "roof and") +
      pdfPage(5, "the new boiler in March.", "Work ended in May.");
    expect(await marksIn(pages, [{ text, page: 4, onPage: first.length }])).toEqual([
      ["page 4: The council paid for the", "page 4: roof and", "page 5: the new boiler in March."],
    ]);
    // Its first words may stand higher on the page too, and its last ones twice on the next.
    const twice = pdfPage(4, "In May the roof leaks.", "In", "May") + pdfPage(5, "2025", "In 2025");
    expect(await marksIn(twice, [{ text: "In May 2025", page: 4, onPage: 7 }])).toEqual([
      ["page 4: In", "page 4: May"],
    ]);
    expect(
      await marksIn(pdfPage(5, "the new boiler in March."), [
        { text, page: 4, onPage: first.length },
      ]),
    ).toEqual([[]]);
    const zh = "全县共有茶农6140户，其中784户参加了";
    expect(
      await marksIn(
        pdfPage(4, "全县共有茶农6140户，", "其中784户参加了") + pdfPage(5, "有机认证。"),
        [{ text: `${zh}有机认证。`, page: 4, onPage: zh.length }],
      ),
    ).toEqual([["page 4: 全县共有茶农6140户，", "page 4: 其中784户参加了", "page 5: 有机认证。"]]);
  });

  test("a PDF's table row is marked at the row, not at its first word in the text above", async () => {
    const pages = pdfPage(8, "Staff remain its largest cost.", "Staff", "2,410,000", "2,385,000");
    expect(
      await marksIn(pages, [
        { text: "Staff", stand: "cell", row: "Staff 2,410,000 2,385,000", page: 8 },
      ]),
    ).toEqual([["page 8: Staff", "page 8: 2,410,000", "page 8: 2,385,000"]]);
  });
});

describe("evaluateFileCheck preserves all 80 references (#4226)", () => {
  let dom: ReturnType<typeof mountViewerDom>;

  beforeEach(() => {
    dom = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
  });

  afterEach(async () => {
    await dom.unmount();
  });

  test("80-reference paper preserves all 80 checkable references for explicit reference checking", async () => {
    const { evaluateFileCheck } = await import("../../src/renderer/src/fileCheck");
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const pages: Record<string, number> = {};

    const add = (kind: "heading" | "paragraph", id: string, text: string, page: number) => {
      const el = createYElement({
        type: kind,
        attrs: {
          [BLOCK_ID_ATTRIBUTE]: id,
          ...(kind === "heading" ? { level: 1 } : {}),
        },
        content: [{ type: "text", text }],
      });
      blocks.insert(blocks.length, [el]);
      pages[id] = page;
    };

    add("heading", "b-title", "Coastal Sediment Synthesis", 1);
    add("paragraph", "b-body-1", "Alderwick Berth 1 handled 511 vessels in 2025.", 1);
    add("paragraph", "b-ref-head", "References", 2);
    for (let i = 1; i <= 80; i++) {
      add(
        "paragraph",
        `b-ref-${i}`,
        `[${i}] Aldridge, A. (${2000 + (i % 24)}). Coastal Sediment Record ${i}. Coast. Sci. doi:10.5555/cr.${i}`,
        2,
      );
    }

    writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
      documentId: "doc-paper",
      documentName: "Coastal Sediment.pdf",
      pages,
      claims: null,
      comments: false,
    });

    const checkDoc: CheckDoc = {
      of: { kind: "file", documentId: "doc-paper", contentHash: "hash-paper" },
      targetId: "mind-paper",
      state: Y.encodeStateAsUpdate(doc),
    };

    const evaluated = evaluateFileCheck(checkDoc, {
      documents: [],
      keptCitationTexts: [],
      folderId: null,
      keptInside: null,
    });
    expect(evaluated.references).toHaveLength(80);
    expect(evaluated.evaluation.health.checkable).toBeGreaterThanOrEqual(1);
  });
});

describe("ReferenceCheckList groups issues and folds found works into one row (#4226)", () => {
  let dom: ReturnType<typeof mountViewerDom>;

  beforeEach(() => {
    dom = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
  });

  afterEach(async () => {
    await dom.unmount();
  });

  test("groups not found first, then mismatches, and folds 60 found works until clicked", async () => {
    const { ReferenceCheckList } = await import("../../src/renderer/src/editor/ReferenceCheckList");
    const makeReference = (
      overrides: Partial<Parameters<typeof ReferenceCheckList>[0]["references"][number]> & {
        blockId: string;
        reference: string;
      },
    ) => ({
      mark: "found" as const,
      service: "crossref" as const,
      record: {
        title: "Sample Coastal Study",
        authors: [{ family: "Aldridge", given: "A." }],
        year: 2022,
        doi: "10.5555/sample.1",
      },
      differences: [],
      reason: null,
      ...overrides,
    });

    const onShow = vi.fn();
    const references = [
      ...Array.from({ length: 60 }, (_, i) =>
        makeReference({
          blockId: `found-${i + 1}`,
          reference: `[${i + 1}] Author, A. (2020). Found coastal paper ${i + 1}.`,
          mark: "found",
        }),
      ),
      ...Array.from({ length: 5 }, (_, i) =>
        makeReference({
          blockId: `mismatch-${i + 1}`,
          reference: `[${61 + i}] Mercer, M. (2014). Mismatched coastal paper ${i + 1}.`,
          mark: "mismatch",
          differences: [{ field: "year", cited: "2014", found: "2021" }],
        }),
      ),
      ...Array.from({ length: 15 }, (_, i) =>
        makeReference({
          blockId: `missing-${i + 1}`,
          reference: `[${66 + i}] Phantom, P. (2022). Unindexed coastal paper ${i + 1}.`,
          mark: "not-listed",
          service: null,
          record: null,
        }),
      ),
    ];

    await act(async () => {
      dom.root.render(createElement(ReferenceCheckList, { references, onShow }));
    });

    // Only the 15 not-listed + 5 mismatch rows are expanded initially; 60 found are folded.
    expect(dom.container.querySelectorAll('[data-testid="reference-check"]')).toHaveLength(20);
    const groupOrder = [
      ...dom.container.querySelectorAll('[data-testid^="references-group-"]'),
    ].map((el) => el.getAttribute("data-testid"));
    expect(groupOrder).toEqual([
      "references-group-not-listed",
      "references-group-mismatch",
      "references-group-found",
    ]);
    const notListedGroup = dom.container.querySelector(
      '[data-testid="references-group-not-listed"]',
    );
    expect(notListedGroup?.textContent).toContain("15 not in Crossref or OpenAlex");
    expect(notListedGroup?.textContent).not.toContain("15 not found");

    const foundToggle = dom.container.querySelector<HTMLButtonElement>(
      '[data-testid="references-found-toggle"]',
    );
    expect(foundToggle?.textContent).toContain("60 found");
    expect(foundToggle?.getAttribute("aria-expanded")).toBe("false");

    // Clicking the folded found row reveals all 60 found entries.
    await act(async () => {
      foundToggle?.click();
    });
    expect(foundToggle?.getAttribute("aria-expanded")).toBe("true");
    expect(dom.container.querySelectorAll('[data-testid="reference-check"]')).toHaveLength(80);
  });

  test("core everySentence and renderer evaluateFileCheck agree when a table cell says References", async () => {
    const { everySentence } = await import("../../src/core/answers/checks/sentences");
    const { evaluateFileCheck } = await import("../../src/renderer/src/fileCheck");
    const doc = new Y.Doc();
    const blocks = doc.getXmlFragment(MIND_CONTENT_FIELD);
    const table = createYElement({
      type: "table",
      attrs: { [BLOCK_ID_ATTRIBUTE]: "t-1" },
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              content: [
                {
                  type: "paragraph",
                  attrs: { [BLOCK_ID_ATTRIBUTE]: "c-head" },
                  content: [{ type: "text", text: "References" }],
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
                  attrs: { [BLOCK_ID_ATTRIBUTE]: "c-entry" },
                  content: [
                    {
                      type: "text",
                      text: "[1] Aldridge, A. (2001). Coastal Sediment Record. Maritime Press, 14(2), 45-62.",
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    const body = createYElement({
      type: "paragraph",
      attrs: { [BLOCK_ID_ATTRIBUTE]: "b-body" },
      content: [{ type: "text", text: "Berth 1 handled 511 vessels in 2025." }],
    });
    blocks.insert(blocks.length, [table, body]);

    writeVerification(doc.getMap(MIND_SETTINGS_FIELD), {
      documentId: "doc-table-ref",
      documentName: "TableRef.pdf",
      pages: { "t-1": 1, "c-head": 1, "c-entry": 1, "b-body": 1 },
      claims: null,
      comments: false,
    });

    const coreIds = everySentence(blocks).map((s) => s.blockId);
    const view = evaluateFileCheck(
      {
        of: { kind: "file", documentId: "doc-table-ref", contentHash: "hash-1" },
        targetId: "file:doc-table-ref",
        state: Y.encodeStateAsUpdate(doc),
      },
      { documents: [], keptCitationTexts: [], folderId: null, keptInside: null },
    );
    expect(coreIds).toContain("b-body");
    expect(coreIds).toContain("c-entry");
    expect(view.evaluation.health.checkable).toBeGreaterThan(1);
    expect(view.evaluation.health.toCheck.length).toBe(view.evaluation.health.checkable);
  });
});
