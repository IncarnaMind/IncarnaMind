/**
 * A check reads what footnotes and endnotes say (#4978): each sentence of theirs asked as said of
 * the sentence its number stands on, in the file and in the Note made from it.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore, countsOf, resultsIn } from "../helpers/checkedFiles";
import { writeSourceFile } from "../helpers/documents";
import { part, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { note, noteMark, paragraph, run, table, wordFile } from "../helpers/word";

const CASES = {
  en: {
    visits: ["The library had 214,300 visits in 2025", ". It opens daily."],
    counted: "Counts come from the 4 door sensors. They miss school groups.",
    closed: "The survey ran for 6 weeks.",
    source: "Harbour office (2026), p. 4.",
    mixed: "Works cost £2.1 million. See annex.pdf, p. 3.",
    row: ["Spring", "120"],
    inTable: "The pool was shut for 9 days.",
    asked: [
      "The library had 214,300 visits in 2025.",
      "It opens daily.",
      "Counts come from the 4 door sensors.",
      "They miss school groups.",
      "The survey ran for 6 weeks.",
      "Works cost £2.1 million.",
      "Spring — 120",
      "The pool was shut for 9 days.",
    ],
  },
  "zh-CN": {
    visits: ["2025年图书馆共接待读者21.4万人次", "。图书馆每天开放。"],
    counted: "人次由4台门禁统计。该数字不包括学校团体。",
    closed: "调查历时6周。",
    source: "港务处，《年度统计》，https://harbour.example。",
    mixed: "工程费用为210万元。见附件.pdf，第3页。",
    row: ["春季", "120"],
    inTable: "泳池关闭9天。",
    asked: [
      "2025年图书馆共接待读者21.4万人次。",
      "图书馆每天开放。",
      "人次由4台门禁统计。",
      "该数字不包括学校团体。",
      "调查历时6周。",
      "工程费用为210万元。",
      "春季 — 120",
      "泳池关闭9天。",
    ],
  },
} as const;

describe("a check of a Word file with footnotes", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  test.each(["en", "zh-CN"] as const)("reads what they say, %s", async (language) => {
    const { visits, counted, closed, source, mixed, row, inTable, asked: lines } = CASES[language];
    const { core, files, coast, checked, asked } = await checkedFilesCore(
      lines.join("\n\n"),
      () => "contradicted",
    );
    await core.updateSettings({ user: { language } });
    const report = wordFile({
      footnotes: [counted, source, mixed, inTable]
        .map((text, at) => note("footnote", at + 2, [text]))
        .join(""),
      endnotes: note("endnote", 2, [closed]),
      body: [
        paragraph(
          `${run(visits[0])}${noteMark("footnote", 2)}${noteMark("endnote", 2)}${run(visits[1])}${noteMark("footnote", 3)}${noteMark("footnote", 4)}`,
        ),
        table([[row[0], `${run(row[1])}${noteMark("footnote", 5)}`]]),
      ].join(""),
    });
    const { document, check } = await checked(await writeSourceFile(files, "Report.docx", report));
    expect(asked.sentences.map((text) => text.replaceAll("￼", ""))).toEqual(lines);
    const file = await countsOf(core, check, check.targetId, coast.id);
    expect(file.health.contradicted).toHaveLength(lines.length);
    expect(file.health.toCheck).toEqual([]);
    expect(file.health.unreadPlaces).toEqual([]);

    const made = await core.editFileAsNote({ kind: "file", documentId: document.id });
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    const client = await connectToMind(core, made.mind.id);
    expect(resultsIn(client)).toEqual(resultsIn(check));
    expect((await countsOf(core, client, made.mind.id, coast.id)).health).toEqual(file.health);

    const { data } = await core.exportMind(check.targetId, {
      format: "docx",
      commentFailedChecks: true,
    });
    const parts = unzip(data);
    const xml = part(parts, "word/document.xml");
    const comments = part(parts, "word/comments.xml");
    const said = [...xml.matchAll(/<w:commentRangeStart w:id="(\d+)"\/>/gu)].map(([, id]) => {
      const [, words = ""] =
        new RegExp(`<w:comment w:id="${id}".*?<w:t[^>]*>([^<]*)<`, "su").exec(comments) ?? [];
      return words;
    });
    const inNote = (at: number) =>
      translate(language, "export.comment.sentence.inNote", { sentence: lines[at] ?? "" });
    expect(said.filter((words) => words.startsWith(inNote(-1).slice(0, 4)))).toEqual(
      [2, 3, 4, 5, 7].map(inNote),
    );
    expect(said).toHaveLength(8);
    expect(part(parts, "word/footnotes.xml")).toBe(part(unzip(report), "word/footnotes.xml"));
    expect(part(parts, "word/endnotes.xml")).toBe(part(unzip(report), "word/endnotes.xml"));
  });
});
