import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FileCheckMark, FileCheckView } from "../../src/renderer/src/fileCheck";
import { preparePieces } from "../../src/shared/quotePieces";
import { mountViewerDom } from "../helpers/viewerDom";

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

function makeFileView(marks: FileCheckMark[]): FileCheckView {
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
        const { root } = makeParagraphs([text]);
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

    // Ellipsis quote with duplicate occurrences respects accept on fallback path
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

    // 200 sentences (>200k chars) WITH a trailing '-' paragraph on page 1 stays fast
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
    const start = performance.now();
    const marked = markTexts(textNodes(root), items);
    const elapsedMs = performance.now() - start;
    expect(marked.filter((m) => (m?.length ?? 0) > 0)).toHaveLength(200);
    expect(elapsedMs).toBeLessThan(1500);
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

  test("PDF DOM path (loose text-layer spans + line-end hyphen + nested claims): marks every claim cleanly", async () => {
    const { markTexts, textNodes, unmarkMarks } = await import(
      "../../src/renderer/src/viewer/domQuote"
    );
    const root = document.createElement("div");
    root.innerHTML =
      '<div data-page-number="1">' +
      "<p><span>The inter-</span></p>" +
      "<p><span>national fleet grew by 12%.</span></p>" +
      "<p><span>In 2025, port throughput rose 10% across all berths.</span></p>" +
      "</div>" +
      '<div data-page-number="2">' +
      "<p><span>port throughput rose 10%</span></p>" +
      "</div>";
    dom.container.appendChild(root);

    const marked = markTexts(textNodes(root), [
      { quote: "The inter-national fleet grew by 12%.", style: styleFor("pdf-hyp") },
      {
        quote: "In 2025, port throughput rose 10% across all berths.",
        style: styleFor("pdf-outer"),
      },
      { quote: "port throughput rose 10% across all", style: styleFor("pdf-mid") },
      { quote: "port throughput rose 10%", style: styleFor("pdf-page2") },
    ]);
    expect(marked.filter((list) => (list?.length ?? 0) > 0)).toHaveLength(4);
    const pages = root.querySelectorAll("[data-page-number]");
    expect(pages[0]?.querySelector('mark[data-file-check="pdf-hyp"]')).not.toBeNull();
    expect(pages[0]?.querySelector('mark[data-file-check="pdf-outer"]')).not.toBeNull();
    expect(pages[0]?.querySelector('mark[data-file-check="pdf-mid"]')).not.toBeNull();
    expect(pages[1]?.querySelector('mark[data-file-check="pdf-page2"]')).not.toBeNull();

    unmarkMarks(root, "mark[data-file-check]");
    expect(root.querySelectorAll("mark[data-file-check]")).toHaveLength(0);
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
        createElement(FileCheckList, { kind: "deck", file, everyResult: true, goTo: vi.fn() }),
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
        createElement(FileCheckList, { kind: "workbook", file, everyResult: true, goTo: vi.fn() }),
      );
    });
    const rows = dom.container.querySelectorAll('[data-testid="file-check-item"]');
    expect(rows).toHaveLength(4);
  });
});
