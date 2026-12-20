/**
 * An Answer's stored usage counts every model call it made (#2817): its own requests, and each
 * judge's question it asked on the way, the claimed-change check read from a reply that didn't
 * hold to its schema too. A judgement of its sentences after it ends is not the Answer's.
 */
import { describe, expect, test } from "vitest";
import { type AnswerTools, createAiSdkAnswerEngine } from "../../src/core/answers/engine";
import { countingJudges, type JudgeQuestion } from "../../src/core/answers/judge";
import { endsAtLimit } from "../../src/core/providers/outputLimits";
import type { TokenUsage } from "../../src/core/runs/engine";
import {
  
  
  
  type ReportedUsage,
  
  scriptedModel,
  
} from "../helpers/models";

/** Tokens a request reports: `input` in, a tenth of it out. */
const reported = (input: number): ReportedUsage => ({
  inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: input / 10, text: input / 10, reasoning: undefined },
});



/** Records each judge's question a model was asked. */
const asking = () => {
  const asked: (JudgeQuestion | undefined)[] = [];
  return {
    asked,
    heard: <T>(question: JudgeQuestion | undefined, reply: T) => {
      asked.push(question);
      return reply;
    },
  };
};

describe("An Answer's stored usage", { timeout: 30_000 }, () => {




  // protects=a local model's retries of its quotes and its figures count where the Answer counts its own requests; fails_when=either retry's tokens are left out, as they were (#2817).
  test("counts a local model's retries of its quotes and its figures", async () => {
    const margin = "Gross margin 41.2% 38.9%";
    const figure = {
      marker: 1,
      label: "Change in gross margin",
      formula: "gm2025 - gm2024",
      inputs: [
        { name: "gm2025", label: "Gross margin 2025", citation: 1, number: "41.2%" },
        { name: "gm2024", label: "Gross margin 2024", citation: 1, number: "38.9%" },
      ],
    };
    const calculated: unknown[][] = [];
    const documents: AnswerTools = {
      documentCount: 1,
      async searchDocuments() {
        return {
          text: `<passage id="P1" document="Acme Annual Report 2025" pages="2">\n${margin}\n</passage>`,
          passageCount: 1,
        };
      },
      cite: () => "Recorded [^1].",
      hasRecord: () => true,
      unfoundQuotes: () => [
        { marker: 1, passage: "P1", quote: "Gross margins 41.2 and 38.9", text: margin },
      ],
      correctQuote: () => true,
      calculate(figures) {
        calculated.push([...figures]);
        return "";
      },
      figureProblems: () =>
        calculated.length < 2
          ? [
              {
                marker: 1,
                given: JSON.stringify(figure),
                problems: ['[=1] gm2025: the quote has no number "42.1%".'],
                passages: [{ id: "P1", text: margin }],
              },
            ]
          : [],
    };
    const { asked, heard } = asking();
    const model = scriptedModel((call) => {
      if (call.question === "quote-retry")
        return heard(call.question, {
          text: JSON.stringify({ quotes: [{ marker: 1, quote: margin }] }),
          usage: reported(300),
        });
      if (call.question === "figure-retry")
        return heard(call.question, {
          text: JSON.stringify({ calculations: [figure] }),
          usage: reported(400),
        });
      return {
        text: JSON.stringify({
          answer: "Gross margin rose [=1][^1].",
          citations: [
            { marker: 1, passage: "P1", location: "p. 2", quote: "Gross margins 41.2 and 38.9" },
          ],
          calculations: [
            { ...figure, inputs: [{ ...figure.inputs[0], number: "42.1%" }, figure.inputs[1]] },
          ],
        }),
        usage: reported(1_000),
      };
    });
    const counted: TokenUsage[] = [];
    const events = createAiSdkAnswerEngine().generate({
      instructions: () => "Answer from the Passages.",
      messages: [{ role: "user", content: "How did gross margin change?" }],
      question: "How did gross margin change?",
      model: endsAtLimit(model),
      documents,
      tools: [],
      support: "structured-output",
      window: { tokens: 8_192, outputTokens: 1_024 },
      retryQuotes: true,
      signal: new AbortController().signal,
    });

    // As the Answer counts them: its own requests' usage events, and its judges' calls.
    for await (const event of countingJudges(events, (usage) => counted.push(usage))) {
      if (event.type === "usage") counted.push(event.usage);
    }

    expect(asked).toEqual(["quote-retry", "figure-retry"]);
    const sum = (key: keyof TokenUsage) =>
      counted.reduce((total, each) => total + (each[key] ?? 0), 0);
    expect({ inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens") }).toEqual({
      inputTokens: 1_700,
      outputTokens: 170,
    });
  });
});
