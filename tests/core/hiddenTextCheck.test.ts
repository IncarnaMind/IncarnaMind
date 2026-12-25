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
import { escapeXml, paragraph, run, table, wordFile } from "../helpers/word";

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
  },
  {
    language: "zh-CN" as const,
    price: ["一个泊位", ["去年为4900欧元，", "今年"], "每天4200欧元。"],
    offer: "最多给他们3800欧元。",
    trips: "2025年渡轮共运送旅客41.2万人次。",
    row: ["冬季", "3100", " 2700"],
    places: "隐藏文字",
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
});
