/**
 * The check of a Word file that hides text (#5198): its hidden words are never asked, the card says
 * they weren't read, since whoever gets the file can show them, and the file keeps every one.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { noteStateParts } from "../../src/renderer/src/noteState";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore, countsOf } from "../helpers/checkedFiles";
import { createTempDataFolder } from "../helpers/core";
import { parseCsv } from "../helpers/csv";
import { writeSourceFile } from "../helpers/documents";
import { part, unzip } from "../helpers/docx";
import { escapeXml, note, noteMark, paragraph, run, table, wordFile } from "../helpers/word";

const hidden = (text: string) =>
  `<w:r><w:rPr><w:vanish/></w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;

const LANGUAGES = [
  {
    language: "en" as const,
    price: ["A berth costs ", ["4,900 euros ", "last year and "], "4,200 euros a day."],
    offer: "Offer them 3,800 euros at most.",
    trips: "The ferry carried 412,000 passengers in 2025.",
    row: ["Winter", "3,100", " 2,700"],
    places: "hidden text",
    piers: ["The harbour has ", "seven ", "nine ", "piers for ferries."],
    footnote: ["The count is of 2025.", " It was 377,000 the year before."],
  },
  {
    language: "zh-CN" as const,
    price: ["一个泊位", ["去年为4900欧元，", "今年"], "每天4200欧元。"],
    offer: "最多给他们3800欧元。",
    trips: "2025年渡轮共运送旅客41.2万人次。",
    row: ["冬季", "3100", " 2700"],
    places: "隐藏文字",
    piers: ["港口共有", "七座", "九座", "渡轮码头。"],
    footnote: ["该数字为2025年统计。", "前一年为377000人次。"],
  },
] as const;

const tariff = ({
  price: [berth, earlier, price],
  offer,
  trips,
  row,
}: (typeof LANGUAGES)[number]) =>
  wordFile({
    body: [
      paragraph(run(berth) + earlier.map(hidden).join("") + run(price)),
      paragraph(hidden(offer)),
      paragraph(run(trips) + hidden("  ")),
      table([[row[0], run(row[1]) + hidden(row[2])]]),
    ].join(""),
  });

const HOLDERS = {
  field: (inner: string) =>
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> DOCPROPERTY Piers </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${inner}<w:r><w:fldChar w:fldCharType="end"/></w:r>`,
  "simple field": (inner: string) =>
    `<w:fldSimple w:instr=" DOCPROPERTY Piers ">${inner}</w:fldSimple>`,
  control: (inner: string) =>
    `<w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`,
  insertion: (inner: string) =>
    `<w:ins w:id="90" w:author="Ana" w:date="2026-01-05T09:00:00Z">${inner}</w:ins>`,
};

describe.each(LANGUAGES)("a checked Word file with hidden text, $language", (words) => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a sentence is asked as its page shows it, no hidden word is sent to the User's AI, the card, the check record and the Word file with comments name the hidden text, and the file keeps it (#5198); fails_when=a hidden word is asked, the hidden text goes unnamed or an empty hidden run is named, or a hidden run is missing or shown in the exported file
  test("is asked by what it shows, and says what it hides", async () => {
    const { language, trips, offer, row, places } = words;
    const [berth, earlier, price] = words.price;
    const { core, files, coast, checked, asked } = await checkedFilesCore(
      `${berth}${price}\n\n${trips}\n\n${row[0]} — ${row[1]}`,
      () => "supported",
    );
    await core.updateSettings({ user: { language } });
    const { document, check } = await checked(
      await writeSourceFile(files, "Tariff.docx", tariff(words)),
    );
    expect(asked.sentences).toEqual([berth + price, trips, `${row[0]} — ${row[1]}`]);
    for (const each of [...earlier, offer, row[2]])
      expect(JSON.stringify(asked)).not.toContain(each.trim());

    const { state, health } = await countsOf(core, check, check.targetId, coast.id);
    if (!state) throw new Error("Nothing was checked.");
    expect(health.toCheck).toEqual([]);
    expect(
      noteStateParts(state, (key, params) => translate(language, key, params), language),
    ).toContain(translate(language, "unreadPlaces.notRead", { places }));

    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const record = await core.saveCheckRecord(check.targetId);
    if (record.status !== "saved") throw new Error(record.status);
    const csv = readdirSync(out).find((name) => name.endsWith(".csv"));
    if (!csv) throw new Error("No record was saved.");
    expect(parseCsv(readFileSync(join(out, csv), "utf8"))).toContainEqual([
      translate(language, "unreadPlaces.heading"),
      places,
    ]);

    const { data } = await core.exportMind(check.targetId, {
      format: "docx",
      commentFailedChecks: true,
    });
    const parts = unzip(data);
    expect(part(parts, "word/comments.xml")).toContain(
      translate(language, "unreadPlaces.word", { places }),
    );
    const xml = part(parts, "word/document.xml");
    for (const each of [...earlier, offer, row[2]]) expect(xml).toContain(hidden(each));

    const made = await core.editFileAsNote({ kind: "file", documentId: document.id });
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    const note = await core.exportMind(made.mind.id, { format: "docx" });
    const kept = part(unzip(note.data), "word/document.xml");
    for (const each of [...earlier, offer, row[2]]) expect(kept).toContain(hidden(each));
  });

  const checkOf = async (file: Buffer, ...facts: string[]) => {
    const made = await checkedFilesCore(facts.join("\n\n"), () => "supported");
    await made.core.updateSettings({ user: { language: words.language } });
    const { check } = await made.checked(await writeSourceFile(made.files, "Piers.docx", file));
    const { state } = await countsOf(made.core, check, check.targetId, made.coast.id);
    if (!state) throw new Error("Nothing was checked.");
    const said = noteStateParts(
      state,
      (key, params) => translate(words.language, key, params),
      words.language,
    );
    const { data } = await made.core.exportMind(check.targetId, {
      format: "docx",
      commentFailedChecks: true,
    });
    return { asked: made.asked, said, parts: unzip(data) };
  };

  // protects=words hidden inside a field, a content control or someone's insertion are not in the sentence a check asks, the card names hidden text, and the exported file keeps them (#5198); fails_when=the sentence is asked with the hidden words, they go unnamed, or the export loses them
  test.each(Object.entries(HOLDERS))("leaves out what a %s hides", async (_name, holder) => {
    const [start, earlier, now, end] = words.piers;
    const inner = hidden(earlier) + run(now);
    const { asked, said, parts } = await checkOf(
      wordFile({ body: paragraph(run(start) + holder(inner) + run(end)) }),
      start + now + end,
    );
    expect(asked.sentences).toEqual([start + now + end]);
    expect(said).toContain(
      translate(words.language, "unreadPlaces.notRead", { places: words.places }),
    );
    expect(part(parts, "word/document.xml")).toContain(inner);
  });

  // protects=words hidden in a footnote, or in a run that holds a comment's mark too, are not asked, the card names hidden text, and the exported file keeps them (#5198); fails_when=a check asks them, they go unnamed, or the export loses them
  test("leaves out what a footnote and a run with a comment's mark hide", async () => {
    const [shown, before] = words.footnote;
    const marked = `<w:r><w:rPr><w:vanish/></w:rPr><w:t>${words.offer}</w:t><w:commentReference w:id="4"/></w:r>`;
    const { asked, said, parts } = await checkOf(
      wordFile({
        body: paragraph(run(words.trips) + noteMark("footnote", 1) + marked),
        footnotes: note("footnote", 1, [run(shown) + hidden(before)]),
        comments: `<w:comment w:id="4" w:author="Ana">${paragraph("Later")}</w:comment>`,
      }),
      words.trips,
      shown,
    );
    expect(asked.sentences.join("|")).toContain(words.trips);
    expect(asked.sentences.join("|")).toContain(shown);
    for (const each of [before.trim(), words.offer])
      expect(JSON.stringify(asked)).not.toContain(each);
    expect(said).toContain(
      translate(words.language, "unreadPlaces.notRead", { places: words.places }),
    );
    expect(part(parts, "word/document.xml")).toContain(marked);
    expect(part(parts, "word/footnotes.xml")).toContain(hidden(before));
  });
});
