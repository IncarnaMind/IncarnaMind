import { describe, expect, test } from "vitest";
import type {  MarkedFigure } from "../../src/core";
import { answerBlocks } from "../../src/shared/answerBlocks";
import type { NodeJSON } from "../../src/shared/blockJson";
import { inputInWorking, readCalculatedFigureAttributes } from "../../src/shared/calculatedFigures";






/** An Answer's text as its reader sees it, a figure as its shown text, a missing one as ‹mark›. */
const shown = (nodes: readonly NodeJSON[]): string =>
  nodes
    .map((node) =>
      node.type === "text"
        ? (node.text ?? "")
        : node.type === "calculatedFigure"
          ? (readCalculatedFigureAttributes(node.attrs)?.figure.shown ?? "")
          : node.type === "missingNumber"
            ? "‹mark›"
            : shown(node.content ?? []),
    )
    .join("");


describe("The plain calculator", { timeout: 60_000 }, () => {



  // protects=a figure an older build worked out, its unit read by rule, still opens and shows as it did, its card's line writing each input as its quote does; fails_when=an older figure's shown text or input numbers read otherwise than they were saved
  test("a figure an older build worked out still shows as it did", () => {
    const quote = "Revenue was $1,482.6 million in 2025, compared with $1,231.0 million in 2024.";
    const input = (name: string, chars: string, value: number) => ({
      name,
      label: name,
      citation: {
        passageId: "p1",
        documentId: "d1",
        documentName: "Acme Annual Report 2025",
        contentHash: "h1",
        pageFrom: 1,
        pageTo: 1,
        location: null,
        quote,
        check: "found" as const,
        checkReason: null,
      },
      number: {
        chars,
        at: quote.indexOf(chars),
        value,
        scale: 1_000_000,
        scaleWord: "million",
        unit: { kind: "currency" as const, code: "USD" },
        decimals: 1,
        approximate: false,
        reading: null,
      },
      cell: null,
      unitStatement: null,
    });
    const older: MarkedFigure = {
      marker: 1,
      label: "Revenue growth 2025",
      formula: "rev2025 / rev2024 - 1",
      inputs: [
        input("rev2025", "$1,482.6 million", 1_482_600_000),
        input("rev2024", "$1,231.0 million", 1_231_000_000),
      ],
      value: 1482.6 / 1231 - 1,
      unit: { kind: "ratio" },
      approximate: false,
      shown: "20.4%",
      show: { language: "en", as: "percent", decimals: null, scale: null },
      literals: [],
      engine: 1,
      written: null,
    };
    const blocks = answerBlocks({
      text: "Revenue grew [=1] in 2025.",
      citations: [],
      figures: [older],
      status: "done",
    });
    expect(shown(blocks)).toBe("Revenue grew 20.4% in 2025.");
    const [saved] = blocks.flatMap((block) =>
      (block.content ?? []).flatMap((node) =>
        node.type === "calculatedFigure" ? [readCalculatedFigureAttributes(node.attrs)] : [],
      ),
    );
    expect(saved?.figure.inputs.map(inputInWorking)).toEqual([
      "$1,482.6 million",
      "$1,231.0 million",
    ]);
  });
});
