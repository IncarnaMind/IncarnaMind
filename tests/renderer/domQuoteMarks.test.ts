import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FileCheckMark, FileCheckView } from "../../src/renderer/src/fileCheck";
import { mountViewerDom } from "../helpers/viewerDom";

const findNeedleSpy = vi.hoisted(() => vi.fn());

vi.mock("../../src/shared/quoteMatch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/quoteMatch")>();
  return {
    ...actual,
    findNeedle: (...args: Parameters<typeof actual.findNeedle>) => {
      findNeedleSpy(...args);
      return actual.findNeedle(...args);
    },
  };
});

import { preparePieces } from "../../src/shared/quotePieces";

vi.hoisted(() => {
  if (!("window" in globalThis)) {
    const stubDoc = { oninput: null, createElement: () => ({ oninput: null, style: {} }) };
    Object.assign(globalThis, { window: { document: stubDoc }, document: stubDoc });
  }
});

const styleFor = (id: string) => ({
  className: "file-check-text",
  data: { fileCheck: id },
});

/** What the marks here are drawn as, which none of these tests reads. */
const DRAWN = { heading: "claim.state.not-checked", quiet: false, wash: null } as const;

function makeFileView(given: Omit<FileCheckMark, "heading" | "quiet" | "wash">[]): FileCheckView {
  const marks = given.map((mark) => ({ ...mark, ...DRAWN }));
  return {
    checkDoc: {
      targetId: "file:doc-1",
      documentId: "doc-1",
      contentHash: "hash-1",
      state: new Uint8Array(),
    },
    verification: {
      documentId: "doc-1",
      contentHash: "hash-1",
      pages: {},
      sheets: { "1": "Summary\nA\tB", "2": "Detail\nA\tB" },
    },
    state: null,
    health: {
      supported: 0,
      look: 0,
      contradicted: marks.length,
      checking: 0,
      notChecked: 0,
      cantCheck: 0,
      notRecalculated: 0,
      notYetCited: 0,
      total: marks.length,
      checkable: marks.length,
      skipped: 0,
      unexamined: 0,
      unchecked: 0,
    },
    wholeCheck: true,
    checkedAll: true,
    everyResult: true,
    references: 0,
    marks,
    cellNames: {},
  } as unknown as FileCheckView;
}

describe("domQuote markTexts case table (#4241)", () => {
  let dom: ReturnType<typeof mountViewerDom>;

  beforeEach(() => {
    dom = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
  });

  afterEach(async () => {
    await dom.unmount();
  });

  const makeParagraphs = (texts: string[]) => {
    const root = document.createElement("div");
    dom.container.appendChild(root);
    const paras = texts.map((text) => {
      const p = document.createElement("p");
      p.textContent = text;
      root.appendChild(p);
      return p;
    });
    return { root, paras };
  };

  for (const [label, text, outer, inner] of [
    [
      "at start",
      "Revenue rose 10% in Q4 across all ports.",
      "Revenue rose 10% in Q4 across all ports.",
      "Revenue rose 10%",
    ],
    [
      "in middle",
      "In 2025, port throughput rose 10% over plan.",
      "In 2025, port throughput rose 10% over plan.",
      "port throughput rose 10%",
    ],
    [
      "at end",
      "In 2025, port throughput rose 10%.",
      "In 2025, port throughput rose 10%.",
      "port throughput rose 10%.",
    ],
  ] as const) {
    for (const order of ["outer-first", "inner-first"] as const) {
      test(`two claims, one contains the other ${label} (same paragraph, ${order})`, async () => {
        const { markTexts, textNodes, unmarkMarks } = await import(
          "../../src/renderer/src/viewer/domQuote"
        );
        const { root, paras } = makeParagraphs([text]);
        const p = paras[0];
        expect(p?.childNodes).toHaveLength(1);
        const items =
          order === "outer-first"
            ? [
                { quote: outer, style: styleFor("outer") },
                { quote: inner, style: styleFor("inner") },
              ]
            : [
                { quote: inner, style: styleFor("inner") },
                { quote: outer, style: styleFor("outer") },
              ];

        const marked = markTexts(textNodes(root), items);
        expect(marked[0]?.length).toBe(1);
        expect(marked[1]?.length).toBe(1);
        expect(root.querySelector('mark[data-file-check="outer"]')?.textContent).toBe(outer);
        expect(root.querySelector('mark[data-file-check="inner"]')?.textContent).toBe(inner);
        expect(root.textContent).toBe(text);

        unmarkMarks(root, "mark[data-file-check]");
        expect(root.querySelectorAll("mark[data-file-check]")).toHaveLength(0);
        expect(root.textContent).toBe(text);
        // Removing parent.normalize() leaves fragmented text nodes instead of 1 rejoined Text node.
        expect(p?.childNodes).toHaveLength(1);
        expect(p?.firstChild?.nodeType).toBe(3);
      });
    }
  }

  test("two claims, one contains the other in different paragraphs (outer P1, inner P2 — with and without trailing hyphen)", async () => {
    const { markTexts, textNodes } = await import("../../src/renderer/src/viewer/domQuote");
    for (const prefix of [[], ["Preliminary review-", "continued below."]]) {
      const { root, paras } = makeParagraphs([
        ...prefix,
        "Summary: Revenue rose 10% across all ports.",
        "Revenue rose 10%.",
      ]);
      const pOuter = paras[prefix.length];
      const pInner = paras[prefix.length + 1];
      const marked = markTexts(textNodes(root), [
        { quote: "Summary: Revenue rose 10% across all ports.", style: styleFor("outer") },
        { quote: "Revenue rose 10%", style: styleFor("inner") },
      ]);
      expect(marked[0]?.length).toBe(1);
      expect(marked[1]?.length).toBe(1);
      expect(pOuter?.querySelector('mark[data-file-check="outer"]')?.textContent).toBe(
        "Summary: Revenue rose 10% across all ports.",
      );
      expect(pInner?.querySelector('mark[data-file-check="inner"]')?.textContent).toBe(
        "Revenue rose 10%",
      );
      expect(pOuter?.querySelector('mark[data-file-check="inner"]')).toBeNull();
    }
  });

  test("two claims, one contains the other in different paragraphs (inner P1, outer P2)", async () => {
    const { markTexts, textNodes } = await import("../../src/renderer/src/viewer/domQuote");
    const { root, paras } = makeParagraphs([
      "Revenue rose 10%.",
      "Summary: Revenue rose 10% across all ports.",
    ]);
    const marked = markTexts(textNodes(root), [
      { quote: "Revenue rose 10%", style: styleFor("inner") },
      { quote: "Summary: Revenue rose 10% across all ports.", style: styleFor("outer") },
    ]);
    expect(marked[0]?.length).toBe(1);
    expect(marked[1]?.length).toBe(1);
    expect(paras[0]?.querySelector('mark[data-file-check="inner"]')?.textContent).toBe(
      "Revenue rose 10%",
    );
    expect(paras[1]?.querySelector('mark[data-file-check="outer"]')?.textContent).toBe(
      "Summary: Revenue rose 10% across all ports.",
    );
  });

  test("same text twice in the file marks both paragraphs even when an earlier paragraph ends in '-'", async () => {
    const { markTexts, textNodes } = await import("../../src/renderer/src/viewer/domQuote");
    for (const prefix of [[], ["Preliminary review-", "continued below."]]) {
      const { root, paras } = makeParagraphs([...prefix, "Revenue rose 10%.", "Revenue rose 10%."]);
      const p1 = paras[prefix.length];
      const p2 = paras[prefix.length + 1];
      const marked = markTexts(textNodes(root), [
        { quote: "Revenue rose 10%.", style: styleFor("c1") },
        { quote: "Revenue rose 10%.", style: styleFor("c2") },
      ]);
      expect(marked[0]?.length).toBe(1);
      expect(marked[1]?.length).toBe(1);
      expect(p1?.querySelector('mark[data-file-check="c1"]')?.textContent).toBe(
        "Revenue rose 10%.",
      );
      expect(p2?.querySelector('mark[data-file-check="c2"]')?.textContent).toBe(
        "Revenue rose 10%.",
      );
    }
  });

  test("identical text twice in a single paragraph nests both marks cleanly", async () => {
    const { markTexts, textNodes, unmarkMarks } = await import(
      "../../src/renderer/src/viewer/domQuote"
    );
    const { root } = makeParagraphs(["Revenue rose 10%."]);
    const marked = markTexts(textNodes(root), [
      { quote: "Revenue rose 10%.", style: styleFor("c1") },
      { quote: "Revenue rose 10%.", style: styleFor("c2") },
    ]);
    expect(marked[0]?.length).toBe(1);
    expect(marked[1]?.length).toBe(1);
    expect(root.querySelector('mark[data-file-check="c1"]')?.textContent).toBe("Revenue rose 10%.");
    expect(root.querySelector('mark[data-file-check="c2"]')?.textContent).toBe("Revenue rose 10%.");
    unmarkMarks(root, "mark[data-file-check]");
    expect(root.querySelectorAll("mark[data-file-check]")).toHaveLength(0);
    expect(root.textContent).toBe("Revenue rose 10%.");
  });

  test("three nested claims all keep their marks and unwrap cleanly", async () => {
    const { markTexts, textNodes, unmarkMarks } = await import(
      "../../src/renderer/src/viewer/domQuote"
    );
    const sentence = "In 2025, port throughput rose 10% across all berths.";
    const { root } = makeParagraphs([sentence]);
    const marked = markTexts(textNodes(root), [
      { quote: sentence, style: styleFor("outer") },
      { quote: "port throughput rose 10% across all", style: styleFor("mid") },
      { quote: "throughput rose 10%", style: styleFor("inner") },
    ]);
    expect(marked[0]?.length).toBe(1);
    expect(marked[1]?.length).toBe(1);
    expect(marked[2]?.length).toBe(1);
    expect(root.querySelector('mark[data-file-check="outer"]')?.textContent).toBe(sentence);
    expect(root.querySelector('mark[data-file-check="mid"]')?.textContent).toBe(
      "port throughput rose 10% across all",
    );
    expect(root.querySelector('mark[data-file-check="inner"]')?.textContent).toBe(
      "throughput rose 10%",
    );
    expect(root.textContent).toBe(sentence);

    unmarkMarks(root, "mark[data-file-check]");
    expect(root.querySelectorAll("mark[data-file-check]")).toHaveLength(0);
    expect(root.textContent).toBe(sentence);
  });

  test("partially crossing claims both keep marks covering their full text", async () => {
    const { markTexts, textNodes, unmarkMarks } = await import(
      "../../src/renderer/src/viewer/domQuote"
    );
    const sentence = "Alpha beta gamma delta.";
    const { root } = makeParagraphs([sentence]);
    const marked = markTexts(textNodes(root), [
      { quote: "Alpha beta gamma", style: styleFor("c1") },
      { quote: "beta gamma delta.", style: styleFor("c2") },
    ]);
    expect(marked[0]?.length).toBe(1);
    expect(marked[1]?.length).toBe(2);
    expect(marked[0]?.map((el) => el.textContent).join("")).toBe("Alpha beta gamma");
    expect(marked[1]?.map((el) => el.textContent).join("")).toBe("beta gamma delta.");
    expect(root.textContent).toBe(sentence);

    unmarkMarks(root, "mark[data-file-check]");
    expect(root.querySelectorAll("mark[data-file-check]")).toHaveLength(0);
    expect(root.textContent).toBe(sentence);
  });

  test("hyphenated line breaks match with or without the hyphen, and a trailing '-' keeps 200-sentence fast path", async () => {
    const { markTexts, textNodes } = await import("../../src/renderer/src/viewer/domQuote");
    // Line-break non-compound hyphen ("inter-\nnational")
    for (const quote of [
      "The international fleet grew by 12%.",
      "The inter-national fleet grew by 12%.",
      "The inter- national fleet grew by 12%.",
    ]) {
      const { root } = makeParagraphs(["The inter-", "national fleet grew by 12%."]);
      const marked = markTexts(textNodes(root), [{ quote, style: styleFor("hyp") }]);
      expect(marked[0]?.length, `quote "${quote}"`).toBe(2);
      expect(root.querySelectorAll('mark[data-file-check="hyp"]')).toHaveLength(2);
    }

    // Compound hyphen ("well-known-\nfact") matched with and without hyphen
    for (const quote of ["A well-known-fact holds.", "A well-knownfact holds."]) {
      const { root } = makeParagraphs(["A well-known-", "fact holds."]);
      const marked = markTexts(textNodes(root), [{ quote, style: styleFor("cmp") }]);
      expect(marked[0]?.length, `compound quote "${quote}"`).toBe(2);
    }

    // Ellipsis quote with duplicate occurrences respects accept on fallback path (and DOES use findNeedle)
    findNeedleSpy.mockClear();
    const prepared = preparePieces([
      { text: "Alpha beta gamma delta epsilon zeta eta theta iota kappa.", breakAfter: true },
      { text: "Alpha beta gamma delta epsilon zeta eta theta iota kappa.", breakAfter: false },
    ]);
    const first = prepared.find("Alpha beta gamma delta ... eta theta iota kappa.");
    const second = prepared.find(
      "Alpha beta gamma delta ... eta theta iota kappa.",
      (ranges) => ranges[0]?.piece === 1,
    );
    expect(first?.[0]?.piece).toBe(0);
    expect(second?.[0]?.piece).toBe(1);
    expect(findNeedleSpy).toHaveBeenCalled();

    // 200 sentences (>200k chars) WITH a trailing '-' followed by a letter on the next line
    // MUST stay on the liveChars fast path (0 calls to findNeedle — disabling fast path turns this red!)
    const filler = "Coastal transport telemetry verified across northern tidal stations. ".repeat(
      14,
    );
    const texts = ["Preliminary harbour review-", "continued in section one."];
    const items: { quote: string; style: ReturnType<typeof styleFor> }[] = [];
    for (let i = 1; i <= 200; i++) {
      const sentence = `Audit record S${String(i).padStart(3, "0")} confirmed ${500 + i} vessels at terminal ${i}.`;
      texts.push(`${filler}${sentence} ${filler}`);
      items.push({ quote: sentence, style: styleFor(`s-${i}`) });
    }
    const { root } = makeParagraphs(texts);
    findNeedleSpy.mockClear();
    const marked = markTexts(textNodes(root), items);
    expect(marked.filter((m) => (m?.length ?? 0) > 0)).toHaveLength(200);
    expect(findNeedleSpy).toHaveBeenCalledTimes(0);
  });

  test("hasNoOverlap (.every) prefers an untouched multi-span paragraph over one partly claimed", async () => {
    const { markTexts, textNodes } = await import("../../src/renderer/src/viewer/domQuote");
    const root = document.createElement("div");
    root.innerHTML =
      "<p><span>Alpha </span><span>Beta</span></p><p><span>Alpha </span><span>Beta</span></p>";
    dom.container.appendChild(root);

    const marked = markTexts(textNodes(root), [
      { quote: "Alpha", style: styleFor("c1") },
      { quote: "Alpha Beta", style: styleFor("c2") },
    ]);
    expect(marked[0]?.length).toBe(1);
    expect(marked[1]?.length).toBe(2);
    const paragraphs = root.querySelectorAll("p");
    expect(paragraphs[0]?.querySelector('mark[data-file-check="c1"]')).not.toBeNull();
    // With .some instead of .every, c2 lands on paragraph 0 instead of untouched paragraph 1.
    expect(paragraphs[0]?.querySelector('mark[data-file-check="c2"]')).toBeNull();
    expect(paragraphs[1]?.querySelectorAll('mark[data-file-check="c2"]')).toHaveLength(2);
  });

  test("real pdf.js TextLayer <br role='presentation'> and Word <br> line-end case table (#4245)", async () => {
    const { markTexts, textNodes, unmarkMarks } = await import(
      "../../src/renderer/src/viewer/domQuote"
    );
    const pdfLayer = (lines: string[]) => {
      const page = document.createElement("div");
      page.setAttribute("data-page-number", "1");
      const layer = document.createElement("div");
      layer.className = "textLayer";
      layer.innerHTML = lines
        .map((line) => `<span role="presentation" dir="ltr">${line}</span>`)
        .join('<br role="presentation">');
      page.appendChild(layer);
      dom.container.appendChild(page);
      return page;
    };

    // 1. Plain wrap across <br>
    {
      const page = pdfLayer(["Revenue rose", "10% in Q4."]);
      const marked = markTexts(textNodes(page), [
        { quote: "Revenue rose 10% in Q4.", style: styleFor("plain") },
      ]);
      expect(marked[0]?.length).toBe(2);
      expect(marked[0]?.map((el) => el.textContent)).toEqual(["Revenue rose", "10% in Q4."]);
    }

    // 2. Hyphenated word (line-break hyphen, not the word's): matches without, with, and spaced
    for (const quote of [
      "The international fleet grew by 12%.",
      "The inter-national fleet grew by 12%.",
      "The inter- national fleet grew by 12%.",
    ]) {
      const page = pdfLayer(["The inter-", "national fleet grew by 12%."]);
      const marked = markTexts(textNodes(page), [{ quote, style: styleFor("hy") }]);
      expect(marked[0]?.length, `pdf hyphen quote "${quote}"`).toBe(2);
    }

    // 3. Word with a real compound hyphen at line end
    for (const quote of ["A well-known-fact holds.", "A well-knownfact holds."]) {
      const page = pdfLayer(["A well-known-", "fact holds."]);
      const marked = markTexts(textNodes(page), [{ quote, style: styleFor("cmp") }]);
      expect(marked[0]?.length, `pdf compound quote "${quote}"`).toBe(2);
    }

    // 4. CJK with no spaces across lines (zero space added between Chinese lines)
    {
      const page = pdfLayer(["2025 年青港共接靠", "货轮 511 艘次。"]);
      const marked = markTexts(textNodes(page), [
        { quote: "2025 年青港共接靠货轮 511 艘次。", style: styleFor("cjk") },
      ]);
      expect(marked[0]?.length).toBe(2);
      expect(marked[0]?.map((el) => el.textContent).join("")).toBe(
        "2025 年青港共接靠货轮 511 艘次。",
      );
    }

    // 5. Sentence over three lines
    {
      const page = pdfLayer(["In 2025,", "port throughput rose", "10% across all berths."]);
      const marked = markTexts(textNodes(page), [
        { quote: "In 2025, port throughput rose 10% across all berths.", style: styleFor("three") },
      ]);
      expect(marked[0]?.length).toBe(3);
    }

    // 6. Sentence ending exactly at a line end
    {
      const page = pdfLayer(["Costs fell by 3%.", "Revenue rose 10%."]);
      const marked = markTexts(textNodes(page), [
        { quote: "Costs fell by 3%.", style: styleFor("s1") },
        { quote: "Revenue rose 10%.", style: styleFor("s2") },
      ]);
      expect(marked[0]?.length).toBe(1);
      expect(marked[0]?.[0]?.textContent).toBe("Costs fell by 3%.");
      expect(marked[1]?.length).toBe(1);
      expect(marked[1]?.[0]?.textContent).toBe("Revenue rose 10%.");
    }

    // 7. Line that already ends in a space
    {
      const page = pdfLayer(["Revenue rose ", "10% in Q4."]);
      const marked = markTexts(textNodes(page), [
        { quote: "Revenue rose 10% in Q4.", style: styleFor("sp") },
      ]);
      expect(marked[0]?.length).toBe(2);
    }

    // 8. Word Shift+Enter (<br> inside a <p>): both markTexts and markQuote's piecesOf+findQuoteInPieces match across <br>
    {
      const { piecesOf } = await import("../../src/renderer/src/viewer/domQuote");
      const { findQuoteInPieces } = await import("../../src/shared/quoteMatch");
      const section = document.createElement("section");
      section.innerHTML = "<p><span>Revenue rose</span><br><span>10% in Q4.</span></p>";
      dom.container.appendChild(section);
      const nodes = textNodes(section);
      expect(piecesOf(nodes)).toEqual([
        { text: "Revenue rose", breakAfter: true },
        { text: "10% in Q4.", breakAfter: false },
      ]);
      expect(findQuoteInPieces(piecesOf(nodes), "Revenue rose 10% in Q4.")).toHaveLength(2);
      const marked = markTexts(nodes, [
        { quote: "Revenue rose 10% in Q4.", style: styleFor("wbr") },
      ]);
      expect(marked[0]?.length).toBe(2);
      unmarkMarks(section, "mark[data-file-check]");
      expect(section.querySelectorAll("mark[data-file-check]")).toHaveLength(0);
    }
  });
});

describe("File check marking paths across Word, PDF, Deck, and Workbook (#4241)", () => {
  let dom: ReturnType<typeof mountViewerDom>;

  beforeEach(() => {
    dom = mountViewerDom(() => ({ status: 404, bytes: new Uint8Array() }));
  });

  afterEach(async () => {
    await dom.unmount();
  });

  test("Word DOM path (multi-run spans + trailing hyphen): marks nested and duplicate claims cleanly", async () => {
    const { markTexts, textNodes, unmarkMarks } = await import(
      "../../src/renderer/src/viewer/domQuote"
    );
    const root = document.createElement("section");
    root.innerHTML =
      "<p><span>Preliminary note-</span></p>" +
      "<p><span>In 2025, </span><span>port throughput rose 10%</span><span> over plan.</span></p>" +
      "<p><span>Revenue rose 10%.</span></p>" +
      "<p><span>Revenue rose 10%.</span></p>";
    dom.container.appendChild(root);

    const marked = markTexts(textNodes(root), [
      { quote: "In 2025, port throughput rose 10% over plan.", style: styleFor("w-outer") },
      { quote: "port throughput rose 10%", style: styleFor("w-inner") },
      { quote: "Revenue rose 10%.", style: styleFor("w-dup-1") },
      { quote: "Revenue rose 10%.", style: styleFor("w-dup-2") },
    ]);
    expect(marked.filter((list) => (list?.length ?? 0) > 0)).toHaveLength(4);
    expect(marked[0]?.[0]?.textContent).toBe("In 2025, ");
    expect(marked[1]?.[0]?.textContent).toBe("port throughput rose 10%");
    const paragraphs = root.querySelectorAll("p");
    expect(paragraphs[2]?.querySelector('mark[data-file-check="w-dup-1"]')).not.toBeNull();
    expect(paragraphs[3]?.querySelector('mark[data-file-check="w-dup-2"]')).not.toBeNull();

    unmarkMarks(root, "mark[data-file-check]");
    expect(root.querySelectorAll("mark[data-file-check]")).toHaveLength(0);
  });

  test("PDF DOM path (real pdf.js textLayer spans + <br role='presentation'> + line-end hyphen + nested claims)", async () => {
    const { markTexts, textNodes, unmarkMarks } = await import(
      "../../src/renderer/src/viewer/domQuote"
    );
    const root = document.createElement("div");
    root.innerHTML =
      '<div data-page-number="1"><div class="textLayer">' +
      '<span role="presentation" dir="ltr">The inter-</span>' +
      '<br role="presentation">' +
      '<span role="presentation" dir="ltr">national fleet grew by 12%. Costs fell by 3%.</span>' +
      '<br role="presentation">' +
      '<span role="presentation" dir="ltr">Revenue rose</span>' +
      '<br role="presentation">' +
      '<span role="presentation" dir="ltr">10% in Q4. In 2025, port throughput rose 10%.</span>' +
      "</div></div>" +
      '<div data-page-number="2"><div class="textLayer">' +
      '<span role="presentation" dir="ltr">port throughput rose 10%</span>' +
      "</div></div>";
    dom.container.appendChild(root);

    const marked = markTexts(textNodes(root), [
      { quote: "The international fleet grew by 12%.", style: styleFor("pdf-hyp") },
      { quote: "Costs fell by 3%.", style: styleFor("pdf-eol") },
      { quote: "Revenue rose 10% in Q4.", style: styleFor("pdf-wrap") },
      { quote: "In 2025, port throughput rose 10%.", style: styleFor("pdf-outer") },
      { quote: "port throughput rose 10%", style: styleFor("pdf-page2") },
    ]);
    expect(marked.filter((list) => (list?.length ?? 0) > 0)).toHaveLength(5);
    const pages = root.querySelectorAll("[data-page-number]");
    expect(pages[0]?.querySelectorAll('mark[data-file-check="pdf-hyp"]')).toHaveLength(2);
    expect(pages[0]?.querySelectorAll('mark[data-file-check="pdf-eol"]')).toHaveLength(1);
    expect(pages[0]?.querySelectorAll('mark[data-file-check="pdf-wrap"]')).toHaveLength(2);
    expect(pages[0]?.querySelectorAll('mark[data-file-check="pdf-outer"]')).toHaveLength(1);
    expect(pages[1]?.querySelectorAll('mark[data-file-check="pdf-page2"]')).toHaveLength(1);

    unmarkMarks(root, "mark[data-file-check]");
    expect(root.querySelectorAll("mark[data-file-check]")).toHaveLength(0);
    for (const span of root.querySelectorAll(".textLayer > span")) {
      expect(span.childNodes).toHaveLength(1);
      expect(span.firstChild?.nodeType).toBe(3);
    }
  });

  test("Deck list path (FileCheckList kind='deck'): keeps nested, three-level, and duplicate slide claims", async () => {
    const { FileCheckList } = await import("../../src/renderer/src/viewer/FileCheckList");
    const file = makeFileView([
      {
        checkId: "d-outer",
        state: "contradicted",
        text: "In 2025, port throughput rose 10% across all berths.",
        page: 1,
        blockId: "b1",
      },
      {
        checkId: "d-mid",
        state: "contradicted",
        text: "port throughput rose 10% across all",
        page: 1,
        blockId: "b2",
      },
      {
        checkId: "d-inner",
        state: "look",
        text: "throughput rose 10%",
        page: 1,
        blockId: "b3",
      },
      {
        checkId: "d-dup-1",
        state: "contradicted",
        text: "Revenue rose 10%.",
        page: 1,
        blockId: "b4",
      },
      {
        checkId: "d-dup-2",
        state: "contradicted",
        text: "Revenue rose 10%.",
        page: 2,
        blockId: "b5",
      },
    ]);
    await act(async () => {
      dom.root.render(
        createElement(FileCheckList, {
          kind: "deck",
          file,
          everyResult: true,
          goTo: vi.fn(),
          onShown: vi.fn(),
        }),
      );
    });
    const rows = dom.container.querySelectorAll('[data-testid="file-check-item"]');
    expect(rows).toHaveLength(5);
  });

  test("Workbook list path (FileCheckList kind='workbook'): keeps nested and duplicate sheet claims", async () => {
    const { FileCheckList } = await import("../../src/renderer/src/viewer/FileCheckList");
    const file = makeFileView([
      {
        checkId: "x-outer",
        state: "contradicted",
        text: "Summary — Revenue: 1,200 vessels ($45M)",
        page: 1,
        blockId: "b1",
      },
      {
        checkId: "x-inner",
        state: "look",
        text: "1,200 vessels",
        page: 1,
        blockId: "b2",
      },
      {
        checkId: "x-dup-1",
        state: "contradicted",
        text: "Total: 511",
        page: 1,
        blockId: "b3",
      },
      {
        checkId: "x-dup-2",
        state: "contradicted",
        text: "Total: 511",
        page: 2,
        blockId: "b4",
      },
    ]);
    await act(async () => {
      dom.root.render(
        createElement(FileCheckList, {
          kind: "workbook",
          file,
          everyResult: true,
          goTo: vi.fn(),
          onShown: vi.fn(),
        }),
      );
    });
    const rows = dom.container.querySelectorAll('[data-testid="file-check-item"]');
    expect(rows).toHaveLength(4);
  });
});
