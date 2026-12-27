import type { JSONContent } from "@tiptap/core";
import type { Document } from "../../src/core";
import { calculatedFigureNode } from "../../src/shared/calculatedFigures";
import { FORMULA_VERSION } from "../../src/shared/formula";

export function sourceInMemo(kind: "chip" | "figure" | "chart", doc: Document): JSONContent[] {
  const citation = {
    passageId: `p-${doc.id}`,
    documentId: doc.id,
    documentName: doc.name,
    contentHash: doc.contentHash,
    pageFrom: 1,
    pageTo: 1,
    location: { kind: "page" as const, from: 1, to: 1 },
    quote: "Figure 987654.",
    check: "found" as const,
    checkReason: null,
  };
  const figure = calculatedFigureNode(
    {
      label: "Amount",
      formula: "b",
      inputs: [
        {
          name: "b",
          label: "Amount",
          citation,
          number: {
            chars: "987654",
            at: 7,
            value: 987654,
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
      value: 987654,
      unit: { kind: "plain" },
      approximate: false,
      shown: "987654",
      show: { language: "en", as: "number", decimals: 0, scale: null },
      literals: [],
      engine: FORMULA_VERSION,
      written: null,
    },
    "memo-figure",
  );
  const inline =
    kind === "chip"
      ? { type: "documentChip", attrs: { documentId: doc.id, name: doc.name } }
      : figure;
  const heading: JSONContent = {
    type: "heading",
    attrs: { id: "memo-heading", level: 1 },
    content: [{ type: "text", text: "Existing heading " }, ...(kind === "chart" ? [] : [inline])],
  };
  if (kind !== "chart") return [heading];
  return [
    heading,
    {
      type: "chart",
      attrs: {
        id: "memo-chart",
        kind: "bar",
        title: "Secret chart",
        drawn: null,
        source: { kind: "figures" },
        data: {
          labelHeading: "Item",
          series: ["Amount"],
          cutFrom: null,
          cutRows: [],
          rows: [
            {
              label: "Private",
              values: [
                {
                  shown: "987654",
                  value: 987654,
                  unit: { kind: "plain" },
                  scale: 1,
                  citation,
                  from: { kind: "text", line: 0 },
                },
              ],
            },
          ],
        },
      },
    },
  ];
}
