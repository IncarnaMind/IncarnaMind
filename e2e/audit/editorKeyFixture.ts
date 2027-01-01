import * as Y from "yjs";
import {
  GENERATED_MARK,
  PROPOSAL_ATTRIBUTE,
  PROPOSAL_DELETE_MARK,
  PROPOSAL_INSERT_MARK,
} from "../../src/core/api";
import { blockProposal } from "../../src/core/proposals/write";
import { FORMULA_VERSION } from "../../src/shared/formula";
import { markKeyOf } from "../../src/shared/markKeys";
import { recordedTarget } from "../../src/shared/proposals";
import { type MindChild, mindNode } from "../app";
import { PICTURE } from "../stress/walkEngine";

const paragraph = (id: string, ...children: MindChild[]) => mindNode("paragraph", { id }, children);
const marked = (text: string, marks: Record<string, unknown>) => {
  const run = new Y.XmlText();
  run.insert(0, text, marks);
  return run;
};
const change = (id: string, oldText: string, newText: string) => {
  const ref = { id, request: `request-${id}`, target: recordedTarget(oldText) };
  const text = new Y.XmlText();
  text.insert(0, oldText, { [markKeyOf(PROPOSAL_DELETE_MARK, id)]: ref });
  text.insert(oldText.length, newText, {
    [markKeyOf(PROPOSAL_INSERT_MARK, id)]: ref,
    [GENERATED_MARK]: {},
  });
  return text;
};
const proposal = (id: string, kind: "insert" | "delete", text = "") =>
  blockProposal({ id, request: `request-${id}` }, kind, text);

const checked = (text: string) =>
  marked(text, {
    claimCheck: {
      id: "checked-claim",
      request: "check-note",
      action: "check-against-documents",
      state: "supported",
      reason: null,
      detail: null,
      providerId: "provider",
      modelId: "model",
      text,
      evidence: null,
      says: null,
      unsupported: null,
      calculation: null,
      citedCaseUnchecked: false,
      citedCaseFound: false,
      scope: { folderId: null, widened: true },
      versions: [],
      excluded: [],
      checkedAt: "2026-11-12T09:00:00.000Z",
    },
  });

const chartValue = (value: number) => ({
  shown: String(value),
  value,
  unit: { kind: "plain" },
  scale: 1,
  citation: null,
  from: { kind: "text", line: 0 },
});

export function keyFixture(citation: Record<string, unknown>, documentId: string): Y.XmlElement[] {
  if (typeof citation.quote !== "string" || !citation.quote.includes("3"))
    throw new Error("The fixture needs its cited number.");
  const figure = {
    label: "Tide count",
    formula: "tide",
    inputs: [
      {
        name: "tide",
        label: "Tide count",
        citation,
        number: {
          chars: "3",
          at: citation.quote.indexOf("3"),
          value: 3,
          scale: 1,
          scaleWord: null,
          unit: { kind: "plain" },
          decimals: 0,
          approximate: false,
          reading: null,
        },
        cell: null,
        unitStatement: null,
      },
    ],
    value: 3,
    unit: { kind: "plain" },
    approximate: false,
    shown: "3",
    show: { language: "en", as: "number", decimals: 0, scale: null },
    literals: [],
    engine: FORMULA_VERSION,
    written: null,
  };
  const cite = (id: string) => mindNode("citation", { ...citation, id });
  const cell = (id: string, text: string, colspan = 1) =>
    mindNode("tableCell", { colspan, rowspan: 1 }, [paragraph(id, text)]);
  const item = (id: string, text: string, nested?: Y.XmlElement) =>
    mindNode("listItem", {}, [paragraph(id, text), ...(nested ? [nested] : [])]);
  const checkedText = "The tide was checked.";
  return [
    paragraph("start", "Start 港口 👩‍👩‍👧‍👦 e\u0301."),
    mindNode("heading", { id: "heading", level: 2 }, ["Heading 标题"]),
    mindNode("bulletList", { id: "bullets" }, [
      item(
        "bullet-one",
        "Bullet first.",
        mindNode("bulletList", { id: "nested-bullets" }, [item("bullet-nested", "Bullet inner.")]),
      ),
      item("bullet-two", "Bullet next."),
    ]),
    mindNode("orderedList", { id: "numbers", start: 1 }, [
      item(
        "number-one",
        "Number first.",
        mindNode("orderedList", { id: "nested-numbers", start: 1 }, [
          item("number-nested", "Number inner."),
        ]),
      ),
      item("number-two", "Number next."),
    ]),
    mindNode("taskList", { id: "tasks" }, [
      mindNode("taskItem", { checked: true }, [paragraph("task", "Todo checked.")]),
    ]),
    mindNode("table", { id: "table" }, [
      mindNode("tableRow", {}, [cell("merged", "Merged cell.", 2)]),
      mindNode(
        "tableRow",
        { [PROPOSAL_ATTRIBUTE]: proposal("row-change", "delete", "Old row left.Old row right.") },
        [cell("removed-cell-a", "Old row left."), cell("removed-cell-b", "Old row right.")],
      ),
      mindNode("tableRow", {}, [cell("cell-a", "Table left."), cell("cell-b", "Table right.")]),
    ]),
    mindNode("blockquote", { id: "quote" }, [paragraph("quote-text", "Quoted words.")]),
    mindNode("codeBlock", { id: "code", language: "text" }, ["const tide = 3;"]),
    paragraph("formula", "Formula ", mindNode("inlineMath", { latex: "a+b" }), " end."),
    paragraph(
      "figure",
      "Figure ",
      mindNode("calculatedFigure", { id: "figure-one", figure }),
      " end.",
    ),
    mindNode("picture", {
      id: "picture",
      src: PICTURE,
      alt: "Picture caption",
      width: 240,
      height: 120,
    }),
    mindNode("chart", {
      id: "chart",
      kind: "bar",
      title: "Chart 图表",
      drawn: null,
      source: { kind: "figures" },
      data: {
        labelHeading: "Period",
        series: ["2025", "2026"],
        rows: [{ label: "Harbour", values: [chartValue(10), chartValue(20)] }],
        cutFrom: null,
        cutRows: [],
      },
    }),
    mindNode("horizontalRule", { id: "divider" }),
    paragraph("page-break", "Page before", mindNode("pageBreak", {}), "Page after"),
    paragraph(
      "footnote",
      "Footnote before",
      mindNode("footnote", { id: "footnote-one" }, ["Footnote words."]),
      "Footnote after",
    ),
    paragraph(
      "cited",
      cite("citation-first"),
      "Citation first. Middle ",
      cite("citation-middle"),
      " Citation end.",
      cite("citation-last"),
    ),
    paragraph(
      "link",
      "Link ",
      marked("linked words", { link: { href: "https://example.test/" } }),
      " end.",
    ),
    paragraph("bold", "Bold ", marked("bright words", { bold: {} }), " end."),
    paragraph("generated", marked("Generated words.", { [GENERATED_MARK]: {} })),
    paragraph("check", checked(checkedText), " After check."),
    paragraph(
      "chip",
      "Document ",
      mindNode("documentChip", { documentId, name: "Tides" }),
      " end.",
    ),
    paragraph(
      "words-change",
      "Before ",
      change("words-change", "old words", "new words"),
      " after.",
    ),
    paragraph("rewrite-before", "Before rewrite."),
    paragraph(
      "rewrite",
      change("rewrite-change", "Original paragraph stays.", "Replacement paragraph shows."),
    ),
    paragraph("rewrite-after", "After rewrite."),
    mindNode(
      "paragraph",
      { id: "added", [PROPOSAL_ATTRIBUTE]: proposal("added-change", "insert") },
      [marked("Added paragraph.", { [GENERATED_MARK]: {} })],
    ),
    mindNode(
      "paragraph",
      {
        id: "removed",
        [PROPOSAL_ATTRIBUTE]: proposal("removed-change", "delete", "Removed paragraph."),
      },
      ["Removed paragraph."],
    ),
    mindNode("picture", {
      id: "picture-old",
      src: PICTURE,
      alt: "Earlier picture",
      width: 240,
      height: 120,
      [PROPOSAL_ATTRIBUTE]: proposal("picture-change", "delete"),
    }),
    mindNode("picture", {
      id: "picture-new",
      src: PICTURE,
      alt: "New picture",
      width: 240,
      height: 120,
      [PROPOSAL_ATTRIBUTE]: proposal("picture-change", "insert"),
    }),
    mindNode("heading", { id: "folded-heading", level: 2 }, [
      change("heading-change", "Earlier heading", "Current heading"),
    ]),
    mindNode(
      "paragraph",
      {
        id: "folded-old",
        [PROPOSAL_ATTRIBUTE]: proposal("section-old", "delete", "Folded section words."),
      },
      ["Folded section words."],
    ),
    mindNode(
      "paragraph",
      { id: "folded-new", [PROPOSAL_ATTRIBUTE]: proposal("section-new", "insert") },
      [marked("Current section words.", { [GENERATED_MARK]: {} })],
    ),
    paragraph("finish", "End 最后。"),
  ];
}
