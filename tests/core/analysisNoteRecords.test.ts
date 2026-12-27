import { describe, expect, test } from "vitest";
import { createAnalysisRecorder } from "../../src/core/analysis/recorder";
import type { CalculatedFigure, ConversationAnswer } from "../../src/core/api";
import { noAnalysisOutput } from "../../src/shared/analysis";
import { answerBlocks } from "../../src/shared/answerBlocks";
import type { NodeJSON } from "../../src/shared/blockJson";
import { calculatedFiguresIn } from "../../src/shared/figureRuns";
import { FORMULA_VERSION } from "../../src/shared/formula";

/** What Blocks say, their text run together. */
const textOf = (node: NodeJSON): string =>
  node.type === "text"
    ? (node.text ?? "")
    : (node.content ?? []).map((child) => textOf(child)).join("");

describe("an Analysis's figures in a Note (#2378)", () => {
  test.each(["en", "zh-CN"] as const)(
    "%s: a figure whose Analysis this Answer can't give the Note is written without claiming one",
    async (language) => {
      const figure: ConversationAnswer["figures"][number] = {
        marker: 1,
        label: language === "en" ? "Total revenue" : "收入合计",
        formula: "",
        inputs: [],
        value: 35550,
        unit: { kind: "plain" },
        approximate: false,
        shown: "35,550",
        show: { language, as: null, decimals: 0, scale: null },
        literals: [],
        engine: FORMULA_VERSION,
        written: null,
        analysis: { analysis: 1, result: "total_amount" },
      };
      const blocks = answerBlocks({
        text: language === "en" ? "It came to [=1]." : "合计为 [=1]。",
        citations: [],
        figures: [figure],
        status: "done",
      });
      // No figure names an Analysis its record can't back; its value reads as text, which the
      // Note's own checks may check, never as a figure an Analysis checked.
      expect(calculatedFiguresIn(blocks)).toEqual([]);
      expect(blocks.map(textOf).join("")).toContain("35,550");
    },
  );

  // protects=#1930: an Analysis whole total like 35,550 is recorded verbatim ("35,550") rather than rounded to a scale word ("36 thousand"); fails_when=createAnalysisRecorder rounds a plain integer total to thousands
  test.each(["en", "zh-CN"] as const)(
    "%s: a whole Analysis total of 35,550 is written out rather than rounded to thousands",
    (language) => {
      const figures: CalculatedFigure[] = [];
      const recorder = createAnalysisRecorder({
        figure: (figure) => figures.push(figure),
        language,
      });
      recorder.mark(
        recorder.next(),
        {
          ...noAnalysisOutput(),
          results: [
            {
              kind: "figure",
              name: "total_amount",
              label: language === "en" ? "Total revenue" : "收入合计",
              unit: null,
              value: 35550,
            },
          ],
        },
        [],
      );
      expect(figures).toHaveLength(1);
      expect(figures[0]?.shown).toBe("35,550");
    },
  );
});
