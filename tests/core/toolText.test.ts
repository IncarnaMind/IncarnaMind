import { describe, expect, test } from "vitest";
import {
  type AnswerEngineEvent,
  type AnswerTools,
  type CitationRecordInput,
  createAiSdkAnswerEngine,
} from "../../src/core/answers/engine";
import { heldBackFrom, takeToolText, toolTextIn } from "../../src/core/answers/toolText";
import {
  
  
  
  scriptedModel,
} from "../helpers/models";









/** Documents that find nothing and record what `cite` is given. */
function recordingDocuments(given: CitationRecordInput[]): AnswerTools {
  return {
    documentCount: 1,
    async searchDocuments() {
      return { text: "", passageCount: 0 };
    },
    cite: (records) => {
      given.push(...records);
      return "Recorded.";
    },
  };
}

describe("While the reply streams", () => {
  // protects=tool-call text never shows, not even while it comes in, and what shows at the end is the text without it; its records are given to cite; fails_when=a moment of the shown text holds a tag, or the records are lost; no_claim=none beyond protects.
  test("the block is held back as it is typed, and its record is recorded", async () => {
    const reply = `Tea began in China [^1].\n\n<cite>\n[{"marker":1,"passage":"P1","quote":"Tea began."}]\n</cite>`;
    const model = scriptedModel(() => ({ text: reply }), { judgesItsAnswers: true });
    const given: CitationRecordInput[] = [];
    const events: AnswerEngineEvent[] = [];
    for await (const event of createAiSdkAnswerEngine().generate({
      instructions: () => "Answer.",
      messages: [{ role: "user", content: "Where?" }],
      question: "Where?",
      model,
      documents: recordingDocuments(given),
      tools: [],
      support: "tools",
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }

    let shown = "";
    for (const event of events) {
      if (event.type === "text-delta") shown += event.text;
      else if (event.type === "text-retracted") shown = shown.slice(0, -event.length);
      expect(shown).not.toMatch(/<cite>|&lt;cite|\[\{/);
    }
    expect(shown).toBe("Tea began in China [^1].");
    expect(given).toEqual([
      { marker: 1, passage: "P1", pageFrom: null, pageTo: null, quote: "Tea began." },
    ]);
  });
});

describe("Which text is tool-call text", () => {
  const SAMPLE = [
    "First [^1].",
    "",
    '<cite>\n[{"marker":1,"passage":"P5","quote":"A quote."}][^6]\n</cite>',
    "",
    "Last.",
  ].join("\n");

  // protects=a block alone on its lines goes with them, a block inside a sentence leaves the words around it, one cut off goes to the end, and the records come back as written; fails_when=blank lines pile up, words are lost, or a record is; no_claim=none beyond protects.
  test("a block goes with its lines, and its records come back", () => {
    expect(takeToolText(SAMPLE)).toEqual({
      text: "First [^1].\n\nLast.",
      records: [{ marker: 1, passage: "P5", quote: "A quote." }],
    });
    expect(takeToolText('So it is <invoke>{"name": "x"}</invoke> true.').text).toBe(
      "So it is true.",
    );
    expect(takeToolText('A.\n\n<cite>[{"marker": 1, "pas').text).toBe("A.");
    expect(takeToolText("先说一点[^1]。\n\n<cite>[]</cite>").text).toBe("先说一点[^1]。");
  });

  // protects=a block never closed goes with its JSON and keeps the words after it, or the rest of its paragraph when its JSON is cut off; fails_when=the words after it go; no_claim=none beyond protects.
  test("a block never closed keeps the words after it", () => {
    expect(
      takeToolText('A [^1]. <cite>[{"marker":1,"passage":"P1","quote":"q"}]\n\nMore words stay.'),
    ).toEqual({
      text: "A [^1].\n\nMore words stay.",
      records: [{ marker: 1, passage: "P1", quote: "q" }],
    });
    expect(takeToolText('A.\n\n<cite>[{"marker": 1, "pas\n\nMore words stay.').text).toBe(
      "A.\n\nMore words stay.",
    );
    expect(takeToolText('更多[^1]。<tool_call>{"name":"x"}\n- 要点').text).toBe(
      "更多[^1]。\n- 要点",
    );
  });

  // protects=a Tool's call written out, name, bracket, JSON, bracket, is a block as a tag is, its records come back, and one cut off goes to the end of its paragraph; fails_when=the call shows or a record is lost; no_claim=none beyond protects.
  test("a call written out is a block too", () => {
    const written =
      'Calventis 大模型（large 配置）在德英翻译上的 BLEU 分数是 34.6[^1]。\n\n同一份表格中，Calventis base 配置的德英分数是 31.8[^3]。\n\ncite([{"marker": 1, "passage": "P2", "location": "p. 8", "quote": "Calventis, large 34.6 37.9 Low"}, {"marker": 2, "passage": "P2", "location": "p. 8", "quote": "That is three points above the strongest baseline"}, {"marker": 3, "passage": "P2", "location": "p. 8", "quote": "Calventis, base 31.8 35.2 Low"}])';
    const { text, records } = takeToolText(written);
    expect(text).toBe(
      "Calventis 大模型（large 配置）在德英翻译上的 BLEU 分数是 34.6[^1]。\n\n同一份表格中，Calventis base 配置的德英分数是 31.8[^3]。",
    );
    expect(records.map((each) => (each as { marker: number }).marker)).toEqual([1, 2, 3]);
    expect(toolTextIn(written)).toHaveLength(1);
    expect(takeToolText('So it is calculate({"figures": [{"marker": 1}]}) true.').text).toBe(
      "So it is true.",
    );
    expect(takeToolText('A.\n\ncite([{"marker": 1, "pas\n\nMore.').text).toBe("A.\n\nMore.");
    for (const kept of ["Papers cite (2024) work.", "We cite([1]) here.", "Call recite([{}])."]) {
      expect(takeToolText(kept).text).toBe(kept);
    }
  });

  // protects=a Tool's name and a colon at a line's start, then JSON, is a block as a call is, and its records come back; fails_when=the record is lost and the figure it backs goes Not checked, or prose with a colon loses words; no_claim=none beyond protects.
  test("a name and a colon at a line's start, then JSON, is a block too", () => {
    const written = [
      "Verdict: supported",
      "The Document states net debt of £5,704m [^1].",
      "",
      'cite: [{"marker":1,"passage":"P1","location":"§ Results","quote":"Net debt was £5,704m."}]',
      "",
      'Figures: {"items":[],"remainder":null}',
    ].join("\n");
    const { text, records } = takeToolText(written);
    expect(text).toBe(
      'Verdict: supported\nThe Document states net debt of £5,704m [^1].\n\nFigures: {"items":[],"remainder":null}',
    );
    expect(records).toEqual([
      { marker: 1, passage: "P1", location: "§ Results", quote: "Net debt was £5,704m." },
    ]);
    for (const kept of [
      "They cite: [1] and more.",
      "We cite: no record here.",
      'Note: {"a": 1} stays.',
    ])
      expect(takeToolText(kept).text).toBe(kept);
  });

  // protects=a cite tag whose attribute holds the records is a block, its records come back whichever quote it uses, and a tag whose attribute holds no JSON stays; fails_when=the records are lost and every sentence they back reads as uncited (a meeting fill then drops every item), or prose with a tag loses words; no_claim=none beyond protects.
  test("a tag whose attribute holds the records is a block too", () => {
    const records = [
      { marker: 1, passage: "P1", location: "0:05", quote: "这样的话，一年两万八千八百元。" },
      { marker: 2, passage: "P1", location: "0:09", quote: "It's agreed." },
    ];
    const written = [
      "电梯维保一年两万八千八百元[^1]。",
      "",
      `<cite citations='${JSON.stringify(records)}'></cite>`,
    ].join("\n");
    expect(takeToolText(written)).toEqual({ text: "电梯维保一年两万八千八百元[^1]。", records });
    const escaped = `So it is [^2]. <cite records="${JSON.stringify(records).replace(/"/g, "&quot;")}" /> Done.`;
    expect(takeToolText(escaped)).toEqual({ text: "So it is [^2]. Done.", records });
    const doubled = `A [^2].\n\n<cite citations="${JSON.stringify(records)}">\n</cite>`;
    expect(takeToolText(doubled)).toEqual({ text: "A [^2].", records });
    for (const kept of ['Use <cite title="a">words</cite> here.', "The <cite id='x'> tag."])
      expect(takeToolText(kept).text).toBe(kept);
  });

  // protects=a tag holding its records in an attribute ends at its own end, so the words after it stay, whether it is escaped, wraps words, has broken JSON or never ends; fails_when=visible words are taken with the tag, or a stray quote or closing tag shows; no_claim=none beyond protects.
  test("a tag holding its records in an attribute takes only itself", () => {
    const records = [{ marker: 1, passage: "P1", quote: "收入增长了百分之十二。" }];
    const second = [{ marker: 2, passage: "P1", quote: "利润持平。" }];
    const json = JSON.stringify(records);
    const escaped = `&lt;cite citations='${json.replace(/"/g, "&quot;")}'&gt;&lt;/cite&gt; Revenue grew &gt; 10% here.`;
    const taken = takeToolText(escaped);
    expect(taken.text.trim()).toBe("Revenue grew &gt; 10% here.");
    expect(taken.records).toEqual(records);
    expect(takeToolText(`<cite citations='${json}'>收入增长了[^1]。</cite> 更多。`)).toEqual({
      text: "收入增长了[^1]。 更多。",
      records,
    });
    expect(
      takeToolText(
        `<cite citations='[{"marker":1}'> The figure is [^1] {see note}]. Last.`,
      ).text.trim(),
    ).toBe("The figure is [^1] {see note}]. Last.");
    expect(takeToolText(`A [^1].\n\n<cite citations='${json}'`)).toEqual({
      text: "A [^1].",
      records,
    });
    expect(
      takeToolText(
        `One [^1]. <cite citations='${json}' /> Two [^2]. <cite citations='${JSON.stringify(second)}'></cite> End.`,
      ),
    ).toEqual({ text: "One [^1]. Two [^2]. End.", records: [...records, ...second] });
    expect(
      takeToolText(`<cite citations='${json}' /> The <cite>Odyssey</cite> is old.`).text.trim(),
    ).toBe("The <cite>Odyssey</cite> is old.");
    expect(
      takeToolText(
        `<cite citations='${json}'>One.</cite> <cite citations='${JSON.stringify(second)}'>Two.</cite> End.`,
      ).text,
    ).toBe("One. Two. End.");
  });

  // protects=two blocks side by side on a line leave the line and paragraph breaks after them; fails_when=the next line is joined to the sentence; no_claim=none beyond protects.
  test("blocks side by side keep the breaks after them", () => {
    expect(takeToolText('S.<cite>[{"a":1}]</cite><cite>[{"a":2}]</cite>\n- item').text).toBe(
      "S.\n- item",
    );
    expect(takeToolText('S.\n<cite>[{"a":1}]</cite>\n<cite>[{"a":2}]</cite>\n- item').text).toBe(
      "S.\n- item",
    );
    expect(takeToolText('S. <cite>[{"a":1}]</cite><cite>[{"a":2}]</cite>\n\nNext.').text).toBe(
      "S.\n\nNext.",
    );
  });

  // protects=only a tag of a Tool with JSON after it counts, and code or maths keeps its own; fails_when=prose with a tag, inline code, a double-backtick span or maths loses text; no_claim=none beyond protects.
  test("prose, code and maths keep their tags", () => {
    for (const kept of [
      "The <cite> element and <cite>Title</cite>.",
      'Write `<cite>[{"a":1}]</cite>` for it.',
      'Write ``<cite>[{"a":1}]</cite>`` for it.',
      'Maths $<cite>[{"a":1}]</cite>$ stays.',
      '```\n<cite>[{"a":1}]</cite>\n```',
    ]) {
      expect(takeToolText(kept).text).toBe(kept);
      expect(toolTextIn(kept)).toEqual([]);
    }
  });

  // protects=text is held back from a tag of a Tool that has JSON or nothing after it, or is still being typed, and not otherwise; fails_when=an Answer about an HTML tag stalls, or a block shows; no_claim=none beyond protects.
  test("held back from where a block starts or is typed", () => {
    expect(heldBackFrom("Hello <cite>")).toBe(6);
    expect(heldBackFrom('Hello <cite>[{"mar')).toBe(6);
    expect(heldBackFrom("Hello &lt;cite&gt;{&quot;a")).toBe(6);
    expect(heldBackFrom("Hello <ci")).toBe(6);
    expect(heldBackFrom("Hello &lt;ci")).toBe(6);
    expect(heldBackFrom("Hello <tool_c")).toBe(6);
    expect(heldBackFrom('Hello cite([{"mar')).toBe(6);
    expect(heldBackFrom("Hello cite(")).toBe(6);
    expect(heldBackFrom("Hello cit")).toBe(6);
    expect(heldBackFrom("Hello <cite>Title")).toBe("Hello <cite>Title".length);
    expect(heldBackFrom("a < b and <div")).toBe("a < b and <div".length);
    expect(heldBackFrom("Hello")).toBe(5);
    const fenced = '```\n<tool_call>{"name": "x"}</tool_call>\n```\nafter';
    expect(heldBackFrom(fenced)).toBe(fenced.length);
    expect(heldBackFrom('```\n<tool_call>{"name": "x"')).toBe(
      '```\n<tool_call>{"name": "x"'.length,
    );
  });

  // protects=a cite tag still being written, or one whose attribute is starting its records, is held back while the reply streams; fails_when=the tag shows for a moment; no_claim=none beyond protects.
  test("held back from a tag whose attributes are still being written", () => {
    expect(heldBackFrom("Price [^1]. <cite citat")).toBe(12);
    expect(heldBackFrom("Price [^1]. <cite citations='[{\"mar")).toBe(12);
    expect(heldBackFrom("价格[^1]。<cite citations=")).toBe(7);
    expect(heldBackFrom("Use the <cite element.\nMore.")).toBe(28);
  });
});

describe("An Answer with no Tools, or written as JSON", () => {
  const written = (events: AnswerEngineEvent[]) => {
    let shown = "";
    for (const event of events) {
      if (event.type === "text-delta") shown += event.text;
      else if (event.type === "text-retracted") shown = shown.slice(0, -event.length);
    }
    return shown;
  };

  async function generate(
    model: ReturnType<typeof scriptedModel>,
    support: "none" | "structured-output",
  ) {
    const events: AnswerEngineEvent[] = [];
    for await (const event of createAiSdkAnswerEngine().generate({
      instructions: () => "Answer.",
      messages: [{ role: "user", content: "Where?" }],
      question: "Where?",
      model,
      documents: recordingDocuments([]),
      tools: [],
      support,
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }
    return events;
  }

  // protects=the plain way and the JSON way of answering show no tool-call text either, once the reply is whole; fails_when=a block is left in the shown text; no_claim=none beyond protects.
  test("tool-call text is taken out of the shown text at the end", async () => {
    const block =
      '<tool_call>{"name": "search_documents", "arguments": {"query": "tea"}}</tool_call>';
    const plain = await generate(
      scriptedModel(() => ({ text: `Tea began in China.\n\n${block}` }), {
        judgesItsAnswers: true,
      }),
      "none",
    );
    expect(written(plain)).toBe("Tea began in China.");

    const json = await generate(
      scriptedModel(
        () => ({
          text: JSON.stringify({ answer: `茶起源于中国。\n\n${block}`, citations: [] }),
        }),
        { judgesItsAnswers: true },
      ),
      "structured-output",
    );
    expect(written(json)).toBe("茶起源于中国。");
  });
});
