import { describe, expect, test } from "vitest";
import { wordsOf } from "../../src/core/answers/markerPlacement";
import { mayDrawOn, parseAsked, settleOrphans } from "../../src/core/answers/unmarkedQuotes";

/*
 * #760, #3410: a sentence an Answer's model didn't cite has no Citation, however closely it
 * repeats a Passage; the model is asked once for the Citations it left out, and only a quote the
 * check finds is taken from its reply.
 */





describe("What the one request for Citations reads", () => {
  // protects=a marker without a record stays only in the sentence that took it; elsewhere it becomes that sentence's own Citation's marker, or goes; fails_when=a sentence keeps another's Citation; no_claim=none beyond protects.
  test("a shared marker without a record stays only where it was taken", () => {
    const answer = "A one [^1]. B two [^1]. C three [^1].";
    const span = (sentence: string) => {
      const start = answer.indexOf(sentence);
      return { start, end: start + sentence.length };
    };
    expect(
      settleOrphans(answer, [
        { marker: 1, took: true, ...span("A one [^1].") },
        { marker: 4, took: false, ...span("B two [^1].") },
      ]),
    ).toBe("A one [^1]. B two [^4]. C three .");
  });

  // protects=a footnote definition ("[^1]: Source, p. 1") keeps its marker when a sentence takes that number, so the line is dropped whole afterwards and no ": Source, p. 1" stays in the Answer; fails_when=the definition loses its marker and the rest of the line shows; no_claim=none beyond protects.
  test("a footnote definition keeps its marker", () => {
    const answer = "A one [^1]. B two [^1].\n\n[^1]: Tea history, p. 1";
    const start = answer.indexOf("A one");
    expect(
      settleOrphans(answer, [{ marker: 1, took: true, start, end: start + "A one [^1].".length }]),
    ).toBe("A one [^1]. B two .\n\n[^1]: Tea history, p. 1");
  });

  // protects=#1415: across languages a reply is worth asking about when it shares a number of 2+ digits or a Latin term of 4+ letters with the Passages, as summaries of English Documents in Chinese do, and not otherwise; fails_when=a Chinese summary naming a figure or a term isn't asked, or a greeting, a "didn't find", a question back or a count of Documents is; no_claim=the replay of real Answers in the pull request.
  test("across languages, a number or a Latin term shared with the Passages", () => {
    const passages = [
      {
        id: "P1",
        text: "The Transformer achieves 28.4 BLEU on the WMT 2014 English-to-German translation task.",
      },
      { id: "P2", text: "Table 2 lists the 7 models we trained on 12 GPUs." },
    ];
    expect(mayDrawOn("该论文提出了 Transformer 架构。", passages)).toBe(true);
    expect(mayDrawOn("在英德翻译任务上达到了 28.4 的成绩。", passages)).toBe(true);
    expect(mayDrawOn("训练在 8 块 GPU 上进行了 12 小时。", passages)).toBe(true);
    for (const reply of [
      "你好！有什么可以帮你？",
      "我在你的文档中没有找到关于停车位的内容。",
      "你是想问哪一处房产的停车位？",
      "以下内容不是来自你的文档：注意力机制让模型关注输入中最相关的部分。",
      "我查看了 7 个文档，都没有提到停车位。",
      "你是指第 2 份报告吗？",
    ]) {
      expect(mayDrawOn(reply, passages)).toBe(false);
    }
    expect(mayDrawOn("I didn't find anything about parking in your documents.", passages)).toBe(
      false,
    );
  });

  // protects=the reply to the one request is read leniently and only well-formed items are kept; fails_when=a malformed item throws or is kept; no_claim=none beyond protects.
  test("the one request's reply: only whole items", () => {
    expect(
      parseAsked({
        citations: [
          { sentence: " A. ", passage: "P1", quote: " q " },
          { sentence: "B.", passage: 2, quote: "q" },
          "nonsense",
        ],
      }),
    ).toEqual([{ sentence: "A.", passage: "P1", quote: "q" }]);
    expect(parseAsked(undefined)).toEqual([]);
  });

  // protects=the words a sentence is compared by hold none for a figure's marker, as none for a Citation's, in English and Chinese; fails_when=a figure marker's digits come back as a word; no_claim=none beyond protects.
  test("a figure's marker gives no word", () => {
    const year = "The full cost of the survey is covered by the supplier in the first year.";
    const years = "合同前几年去各个现场的差旅费由客户支付。";
    expect(wordsOf(year.replace(/\.$/, " [=12]."))).toEqual(wordsOf(year));
    expect(wordsOf(years.replace(/。$/, "[=2]。"))).toEqual(wordsOf(years));
  });

  // protects=whether an uncited Answer in another language may draw on the Passages reads its figures without its markers' digits, so a marker [^12] doesn't share "12" with a Passage; fails_when=a marker's digits count as the Answer's figure; no_claim=none beyond protects.
  test("an Answer's figures for the one request are read without its markers' digits", () => {
    const passages = [
      {
        id: "P1",
        text: "The Transformer achieves 28.4 BLEU on the WMT 2014 English-to-German translation task.",
      },
      { id: "P2", text: "Table 2 lists the 7 models we trained on 12 GPUs." },
    ];
    expect(mayDrawOn("我在你的文档中没有找到相关内容 [^12]。", passages)).toBe(false);
    expect(mayDrawOn("训练在 8 块 GPU 上进行了 12 小时。", passages)).toBe(true);
  });
});

