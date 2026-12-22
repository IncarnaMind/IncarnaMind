/**
 * A check reads a Word file's tracked changes as if accepted, and what its content controls hold
 * (#4978): in the file and in the Note made from it, each result and comment on its sentence.
 */
import { beforeAll, describe, expect, test } from "vitest";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore, countsOf, resultsIn } from "../helpers/checkedFiles";
import { writeSourceFile } from "../helpers/documents";
import { part, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import { paragraph, run, table, tracked, wordFile } from "../helpers/word";

const ins = (id: number, text: string) => tracked("ins", id, "Mira", text);
const del = (id: number, text: string) => tracked("del", id, "Mira", text);
/** An insertion whose words someone else deleted, which Word keeps with nothing left in it. */
const insertedThenDeleted = (id: number, text: string) =>
  `<w:ins w:id="${id}" w:author="Mira">${tracked("del", id + 1, "Ben", text)}</w:ins>`;
/** Text Word marks as moved, at the place it left or the place it went to. */
const moved = (kind: "moveFrom" | "moveTo", id: number, text: string) =>
  `<w:${kind}RangeStart w:id="${id}" w:author="Mira" w:name="move1"/><w:${kind} w:id="${id + 1}" w:author="Mira">${run(text)}</w:${kind}><w:${kind}RangeEnd w:id="${id}"/>`;
const wholeParagraph = (kind: "ins" | "del", id: number, text: string) =>
  `<w:p><w:pPr><w:rPr><w:${kind} w:id="${id}" w:author="Mira"/></w:rPr></w:pPr>${tracked(kind, id + 1, "Mira", text)}</w:p>`;

const CASES = {
  en: {
    figure: ["Dredging took 3", "6", "8", ".6% of annual spend."],
    joined: ["Tolls rose in May", ".", " by 3%", " The pier stays open."],
    gone: "The north pier closed in May.",
    added: "Two more piers open next year.",
    kept: "The quay was rebuilt in 2024.",
    berths: ["Berths number ", "1", "8", "4 in all."],
    around: ["Cargo grew 4% in 2022.", " Two cranes were sold.", " Ferries ran 40 trips."],
    moved: ["The dock has 9 berths.", " Six are leased."],
    row: ["Spring", "120", "142"],
    held: ["The harbour office answers within 5 days.", "Letters are kept for a year."],
    sentences: [
      "Dredging took 38.6% of annual spend.",
      "Tolls rose in May by 3% The pier stays open.",
      "Two more piers open next year.",
      "The quay was rebuilt in 2024.",
      "Berths number 14 in all.",
      "Cargo grew 4% in 2022.",
      "Ferries ran 40 trips.",
      "The dock has 9 berths.",
      "Six are leased.",
      "Spring — 142",
      "The harbour office answers within 5 days.",
      "Letters are kept for a year.",
    ],
  },
  "zh-CN": {
    figure: ["疏浚占年度支出的3", "6", "8", ".6%。"],
    joined: ["过路费五月上涨", "。", "3%，", "码头照常开放。"],
    gone: "北码头已于五月关闭。",
    added: "明年还将新开两座码头。",
    kept: "码头于2024年重建。",
    berths: ["泊位共有", "1", "8", "4个。"],
    around: ["货运量2022年增长4%。", "两台起重机已售出。", "渡轮共开行40班。"],
    moved: ["船坞有9个泊位。", "其中六个已出租。"],
    row: ["春季", "120", "142"],
    held: ["港务处在5天内答复来信。", "信件保存一年。"],
    sentences: [
      "疏浚占年度支出的38.6%。",
      "过路费五月上涨3%，码头照常开放。",
      "明年还将新开两座码头。",
      "码头于2024年重建。",
      "泊位共有14个。",
      "货运量2022年增长4%。",
      "渡轮共开行40班。",
      "船坞有9个泊位。",
      "其中六个已出租。",
      "春季 — 142",
      "港务处在5天内答复来信。",
      "信件保存一年。",
    ],
  },
} as const;

describe("a check of a Word file with tracked changes", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a sentence is asked, counted and commented on as it reads with the file's tracked changes accepted, a figure or a full stop they change included, in the file and in the Note made from it (#4978); fails_when=deleted words are asked, a sentence is cut where a change starts, the Note's results differ from the file's, or a comment stands on other words
  test.each(["en", "zh-CN"] as const)("reads them as accepted, %s", async (language) => {
    const {
      figure,
      joined,
      gone,
      added,
      kept,
      berths,
      around,
      moved: to,
      row,
      held,
      sentences,
    } = CASES[language];
    const { core, files, coast, checked, asked } = await checkedFilesCore(
      sentences.join("\n\n"),
      () => "contradicted",
    );
    await core.updateSettings({ user: { language } });
    const { document, check } = await checked(
      await writeSourceFile(
        files,
        "Report.docx",
        wordFile({
          body: [
            paragraph(`${run(figure[0])}${del(1, figure[1])}${ins(2, figure[2])}${run(figure[3])}`),
            paragraph(`${run(joined[0])}${del(3, joined[1])}${ins(4, joined[2])}${run(joined[3])}`),
            wholeParagraph("del", 5, gone),
            wholeParagraph("ins", 7, added),
            paragraph(`${del(9, gone)}${run(kept)}`),
            paragraph(
              `${run(berths[0])}${ins(12, berths[1])}${insertedThenDeleted(13, berths[2])}${run(berths[3])}`,
            ),
            paragraph(`${run(around[0])}${moved("moveFrom", 20, around[1])}${run(around[2])}`),
            paragraph(`${run(to[0])}${moved("moveTo", 22, around[1])}${run(to[1])}`),
            table([[row[0], `${del(10, row[1])}${ins(11, row[2])}`]]),
            `<w:sdt><w:sdtPr/><w:sdtContent>${paragraph(held[0])}${paragraph(held[1])}</w:sdtContent></w:sdt>`,
          ].join(""),
        }),
      ),
    );
    expect(asked.sentences).toEqual(sentences);
    const file = await countsOf(core, check, check.targetId, coast.id);
    expect(file.health.toCheck).toEqual([]);
    expect(file.health.unreadPlaces).toEqual([
      { kind: "change", at: expect.any(Number), words: around[1].trim() },
    ]);

    const made = await core.editFileAsNote({ kind: "file", documentId: document.id });
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    const client = await connectToMind(core, made.mind.id);
    expect(resultsIn(client)).toEqual(resultsIn(check));
    expect((await countsOf(core, client, made.mind.id, coast.id)).health).toEqual(file.health);

    const { data } = await core.exportMind(check.targetId, {
      format: "docx",
      commentFailedChecks: true,
    });
    const xml = part(unzip(data), "word/document.xml");
    const commented = [
      ...xml.matchAll(
        /<w:commentRangeStart w:id="(\d+)"\/>(.*?)<w:commentRangeEnd w:id="\1"\/>/gsu,
      ),
    ].map(([, , on = ""]) =>
      [...on.matchAll(/<w:t[ >][^<]*?>?([^<>]*)<\/w:t>/gu)].map((m) => m[1]).join(""),
    );
    expect(commented).toEqual(sentences.map((text) => text.replace(" — ", "")));
    const [, inControl = ""] = /<w:sdtContent>(.*)<\/w:sdtContent>/su.exec(xml) ?? [];
    expect(inControl.match(/<w:commentRange(?:Start|End) /gu)).toHaveLength(4);
    expect(xml.match(/<w:ins /gu)).toHaveLength(7);
    expect(xml.match(/<w:del /gu)).toHaveLength(7);
  });
});
