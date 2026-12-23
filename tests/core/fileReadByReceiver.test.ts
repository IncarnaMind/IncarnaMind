/** What a colleague without IncarnaMind reads in a file sent back to them, and in the copied corrections (#5062). */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore } from "../helpers/checkedFiles";
import { createTempDataFolder } from "../helpers/core";
import { parseCsv } from "../helpers/csv";
import { writeSourceFile } from "../helpers/documents";
import { textOf, unzip } from "../helpers/docx";
import { plainDeck } from "../helpers/pptx";
import {
  NUMBERING,
  note,
  noteMark,
  paragraph,
  run,
  STYLES,
  table,
  wordFile,
} from "../helpers/word";

beforeAll(buildAgentShim, 60_000);

const WORDS = {
  en: {
    facts: "The ferry carried 412,000 passengers in 2025.\n\nThe harbour has 42 moorings.",
    heading: "Traffic",
    right: "The harbour has 42 moorings.",
    missing: "Every freight van used the north ramp.",
    half: "The harbour has 42 moorings and a sauna.",
    lease: "The lease ends on 30 June 2028.",
    second: "The council met four times in May.",
    third: "Rent rises 9% in 2027.",
    unread: [
      "1 sentence in this file wasn’t checked.",
      "2 sentences in this file weren’t checked.",
    ],
    under: "Under “Traffic”",
    slide: ["Slide 1", "Slide 1, speaker notes"],
    footnote: ["Footnote under “Traffic”", "Endnote under “Traffic”", "Footnote"],
    others: "Someone else’s text",
    citation: "Citation",
    now: "Now: ",
  },
  "zh-CN": {
    facts: "2025年渡轮共运送旅客41.2万人次。\n\n港口共有42个泊位。",
    heading: "客运情况",
    right: "港口共有42个泊位。",
    missing: "所有货车都使用北侧坡道。",
    half: "港口共有42个泊位和一间桑拿房。",
    lease: "租约于2028年6月30日到期。",
    second: "市政府五月开了四次会。",
    third: "2027年租金上涨9%。",
    unread: ["这个文件中有 1 句未核对。", "这个文件中有 2 句未核对。"],
    under: "“客运情况”部分",
    slide: ["第 1 张幻灯片", "第 1 张幻灯片的演讲者备注"],
    footnote: ["“客运情况”部分的脚注", "“客运情况”部分的尾注", "脚注"],
    others: "他人的文字",
    citation: "引用",
    now: "原文：",
  },
} as const;

describe.each(["en", "zh-CN"] as const)("whoever gets a checked file reads, %s", (language) => {
  const words = WORDS[language];
  const setup = async () => {
    const files = await checkedFilesCore(words.facts, (text) => {
      if (text === words.half) return "partly supported";
      if (text === words.second || text === words.third) return "unread";
      if (text === words.heading) return "nothing to check";
      return text.includes(words.right) ? "supported" : "not found";
    });
    await files.core.updateSettings({ user: { language } });
    const checked = async (name: string, data: Uint8Array) =>
      (await files.checked(await writeSourceFile(files.files, name, data))).check;
    return { ...files, checkedAs: checked };
  };
  const placesOf = (list: string) =>
    list
      .split("\n\n")
      .slice(1)
      .map((entry) =>
        entry
          .split("\n")
          .slice(0, 2)
          .join("\n")
          .replace(/^\d+\. /u, ""),
      );

  // protects=a line without a comment never passes for a checked one (#5062); fails_when=the Word copy doesn't say how many sentences weren't checked, or says so of a file checked whole
  test("how many sentences the check didn't reach, in the copy's first comment", async () => {
    const { core, checkedAs } = await setup();
    const commentsOf = async (lines: readonly string[]) => {
      const body = lines.map((line) => paragraph(line)).join("");
      const { targetId } = await checkedAs(`Report ${lines.length}.docx`, wordFile({ body }));
      const { data } = await core.exportMind(targetId, {
        format: "docx",
        commentFailedChecks: true,
        checkComments: true,
      });
      return textOf(unzip(data).get("word/comments.xml")?.toString("utf8") ?? "");
    };
    const [one, two] = words.unread;
    const whole = await commentsOf([words.missing]);
    expect(whole).not.toContain(one);
    expect(await commentsOf([words.missing, words.second])).toContain(one);
    expect(await commentsOf([words.missing, words.second, words.third])).toContain(two);
  });

  // protects=a line is found where it stands in the file, a Markdown file's too (#5062); fails_when=a Markdown line has no place, or one in the speaker notes or a footnote is said to stand on the slide or in the text
  test("where each line to correct stands", async () => {
    const { core, checkedAs } = await setup();
    const listOf = async (name: string, data: Uint8Array) =>
      placesOf((await core.fileCorrections((await checkedAs(name, data)).targetId)).text);
    const now = (sentence: string) => `${words.now}${sentence}`;

    const markdown = `${words.lease}\n\n# ${words.heading}\n\n${words.right}\n\n${words.missing}\n`;
    expect(await listOf("Report.md", Buffer.from(markdown))).toEqual([
      expect.stringContaining(now(words.lease)),
      `${words.under}\n${now(words.missing)}`,
    ]);

    const deck = plainDeck([
      { title: words.heading, lines: [words.lease, words.right], notes: [words.missing] },
    ]);
    const [onSlide, inNotes] = words.slide;
    expect(await listOf("Report.pptx", deck)).toEqual([
      `${onSlide}\n${now(words.lease)}`,
      `${inNotes}\n${now(words.missing)}`,
    ]);

    const [footnote, endnote, alone] = words.footnote;
    const noted = wordFile({
      styles: STYLES,
      footnotes: note("footnote", 2, [words.lease]) + note("footnote", 3, [words.missing]),
      endnotes: note("endnote", 2, [words.missing]),
      body: [
        paragraph(run(words.right) + noteMark("footnote", 2)),
        paragraph(words.heading, { style: "Heading1" }),
        paragraph(run(words.right) + noteMark("footnote", 3)),
        paragraph(run(words.right) + noteMark("endnote", 2)),
      ].join(""),
    });
    expect(await listOf("Report.docx", noted)).toEqual([
      `${alone}\n${now(words.lease)}`,
      `${footnote}\n${now(words.missing)}`,
      `${endnote}\n${now(words.missing)}`,
    ]);
  });

  // protects=the record of someone else's file never calls their words the User's (#5062); fails_when=a Citation in a list, a table or a footnote reads "Your text"
  test("whose words each line of the check record is, in lists, tables and footnotes too", async () => {
    const { core, checkedAs } = await setup();
    const { targetId } = await checkedAs(
      "Report.docx",
      wordFile({
        styles: STYLES,
        numbering: NUMBERING,
        footnotes: note("footnote", 2, [words.right]),
        body: [
          paragraph(run(words.missing) + noteMark("footnote", 2)),
          paragraph(words.right, { numId: 1 }),
          table([[words.heading, words.right]]),
        ].join(""),
      }),
    );
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const record = await core.saveCheckRecord(targetId);
    if (record.status !== "saved") throw new Error(record.status);
    const csv = readdirSync(out).find((name) => name.endsWith(".csv"));
    if (!csv) throw new Error("No record was saved.");
    const rows = parseCsv(readFileSync(join(out, csv), "utf8"));
    const cited = rows.filter((row) => row.length > 2 && row.includes(words.citation));
    expect(cited.length).toBeGreaterThanOrEqual(3);
    for (const row of cited) expect(row).toContain(words.others);
  });

  // protects=the Saved line counts a sentence under the word its comment is headed by (#5062); fails_when=a partly supported one is counted as Not found
  test("a partly supported sentence isn't counted as not found", async () => {
    const { core, checkedAs } = await setup();
    const body = [words.half, words.missing].map((line) => paragraph(line)).join("");
    const { targetId } = await checkedAs("Report.docx", wordFile({ body }));
    const { sentenceChecks } = await core.exportMind(targetId, {
      format: "docx",
      commentFailedChecks: true,
      checkComments: true,
    });
    expect(sentenceChecks).toMatchObject({ comments: 2, notFound: 1, unsupported: 1 });
  });
});
