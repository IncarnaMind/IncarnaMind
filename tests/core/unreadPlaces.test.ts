/**
 * What a check doesn't read of a Word file (#4978): named with its number on the card, in the
 * record and in the Word file with comments, while a value inside a sentence is read with it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import { createElement, type NodeJSON } from "../../src/core/answers/blocks";
import { checkedSentences, markSentence } from "../../src/core/answers/checks/sentences";
import { unreadPlacesOfChecked } from "../../src/core/answers/checks/unreadPlaces";
import { CLAIM_CHECK_MARK } from "../../src/core/api";
import { commentOnFirstWords } from "../../src/core/exports/unreadComment";
import type { Language } from "../../src/core/language";
import { checkButtonOf } from "../../src/renderer/src/editor/checkButtonState";
import { cardStageOf } from "../../src/renderer/src/editor/checkCardStage";
import { noteStateParts } from "../../src/renderer/src/noteState";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim } from "../helpers/agents";
import { checkedFilesCore, countsOf, resultsIn } from "../helpers/checkedFiles";
import { createTempDataFolder } from "../helpers/core";
import { parseCsv } from "../helpers/csv";
import { writeSourceFile } from "../helpers/documents";
import { part, unzip } from "../helpers/docx";
import { connectToMind } from "../helpers/mindClient";
import {
  field,
  note,
  noteMark,
  paragraph,
  run,
  table,
  textBox,
  tracked,
  wordFile,
} from "../helpers/word";

const control = (content: string, properties = "") =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;

interface Words {
  language: Language;
  /** Before, in and after a control; after it a tracked change took a figure out and put one in. */
  trips: [string, string, string];
  cost: [string, string, string, string];
  deleted: string;
  added: string;
  box: string;
  section: string;
  inner: string;
  said: string;
  source: string;
  row: [string, string];
  date: string;
  placeholder: string;
  places: string;
}

const EN: Words = {
  language: "en",
  trips: ["The ferry carried ", "412,000", " passengers in 2025."],
  cost: ["Dredging took ", "52%", "42%", " of annual capital spend."],
  deleted: "The north pier closed in May.",
  added: "The south pier stays open all winter.",
  box: "Tolls rose 3% in May.",
  section: "The harbour office answers within 5 days.",
  inner: "Two more piers open next year.",
  said: "The count leaves out school trips.",
  source: "Harbour office (2026), p. 4.",
  row: ["Spring", "120"],
  date: "March 2026",
  placeholder: "Click or tap here to enter text.",
  places: "1 text box, 1 content control, and 1 table inside a table",
};
const ZH: Words = {
  language: "zh-CN",
  trips: ["2025年渡轮共运送旅客", "41.2万", "人次。"],
  cost: ["疏浚占", "52%", "42%", "的年度资本支出。"],
  deleted: "北码头已于五月关闭。",
  added: "南码头整个冬季照常开放。",
  box: "5月过路费上涨3%。",
  section: "港务处在5天内答复来信。",
  inner: "明年还将新开两座码头。",
  said: "该数字不包括学校团体。",
  source: "港务处，《年度统计》，https://harbour.example。",
  row: ["春季", "120"],
  date: "2026年3月",
  placeholder: "单击或点击此处输入文字。",
  places: "1 个文本框、1 个内容控件和 1 个嵌套表格",
};

const around = (label: string, value: string, inner: string) =>
  table([[label, paragraph(value) + inner + paragraph("")]]);

const reportOf = (words: Words) =>
  wordFile({
    footnotes: note("footnote", 2, [words.said]) + note("footnote", 3, [words.source]),
    body: [
      paragraph(textBox([words.date])),
      paragraph(
        `${run(words.trips[0])}${control(run(words.trips[1]))}${run(words.trips[2])}${noteMark("footnote", 2)}${tracked("del", 7, "Mira", words.deleted)}`,
      ),
      paragraph(
        `${run(words.cost[0])}${tracked("del", 8, "Mira", words.cost[1])}${tracked("ins", 9, "Mira", words.cost[2])}${run(words.cost[3])}${noteMark("footnote", 3)}`,
      ),
      paragraph(tracked("ins", 10, "Mira", words.added)),
      paragraph(textBox([words.box])),
      control(paragraph(words.section), '<w:dataBinding w:xpath="/a" w:storeItemID="{1}"/>'),
      control(paragraph(words.placeholder), "<w:showingPlcHdr/>"),
      table([[words.row[0], control(run(words.row[1]))]]),
      paragraph(""),
      around("A", "B", around("C", "D", table([[words.inner]]))),
      paragraph(field("PAGE", "7")),
    ].join(""),
  });

const stateShown = (
  { state, health }: Awaited<ReturnType<typeof countsOf>>,
  language: Language,
) => {
  const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
    translate(language, key, params);
  if (!state) throw new Error("Nothing was checked.");
  const button = checkButtonOf(
    { state, running: null, asked: null, waiting: false, justChecked: false, wholeCheck: true },
    t,
    language,
  );
  if (!button) throw new Error("No button.");
  return {
    parts: noteStateParts(state, t, language),
    button,
    card: cardStageOf({
      progress: null,
      state,
      wholeCheck: true,
      health: { ...health, skipped: 0 },
      problem: false,
    }),
  };
};

describe("what a check doesn't read", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a value in a content control or a tracked change is asked in its sentence and a deleted sentence never is, and the card, the button, the Note made from the file, the check record and the Word file with comments all name what wasn't read (#4978); fails_when=a sentence is asked with a hole in it or with deleted words, a place with a sentence or a figure goes unnamed, a source, a date, a page number or an empty control is named, or the file reads as all supported
  test.each([EN, ZH])("is named wherever the check is shown, $language", async (words) => {
    const { language } = words;
    const trips = words.trips.join("");
    const cost = words.cost[0] + words.cost[2] + words.cost[3];
    const { core, files, coast, checked, asked } = await checkedFilesCore(
      `${trips}\n\n${words.said}\n\n${cost}\n\n${words.added}\n\n${words.row.join(" — ")}`,
      () => "supported",
    );
    await core.updateSettings({ user: { language } });
    const { document, check } = await checked(
      await writeSourceFile(files, "Report.docx", reportOf(words)),
    );
    const lines = asked.sentences.map((text) => text.replace(/￼+$/u, ""));
    expect(lines).toEqual([
      trips,
      words.said,
      cost,
      words.added,
      words.row.join(" — "),
      "A — B",
      "C — D",
    ]);
    expect(lines.join(" ")).not.toContain(words.cost[1]);
    expect(lines.join(" ")).not.toContain(words.deleted);

    const file = await countsOf(core, check, check.targetId, coast.id);
    expect(file.health.toCheck).toEqual([]);
    const notRead = translate(language, "unreadPlaces.notRead", { places: words.places });
    const shown = stateShown(file, language);
    expect(shown.parts).toContain(notRead);
    expect(shown.button.tone).toBe("neutral");
    expect(shown.button.title).toContain(notRead);
    expect(shown.card?.kind).toBe("done");

    const made = await core.editFileAsNote({ kind: "file", documentId: document.id });
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    const client = await connectToMind(core, made.mind.id);
    expect(resultsIn(client)).toEqual(resultsIn(check));
    expect(stateShown(await countsOf(core, client, made.mind.id, coast.id), language)).toEqual(
      shown,
    );

    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const record = await core.saveCheckRecord(made.mind.id);
    if (record.status !== "saved") throw new Error(record.status);
    const csv = readdirSync(out).find((name) => name.endsWith(".csv"));
    if (!csv) throw new Error("No record was saved.");
    expect(parseCsv(readFileSync(join(out, csv), "utf8"))).toContainEqual([
      translate(language, "unreadPlaces.heading"),
      words.places,
    ]);

    const { data } = await core.exportMind(check.targetId, {
      format: "docx",
      commentFailedChecks: true,
    });
    const parts = unzip(data);
    const said = translate(language, "unreadPlaces.word", { places: words.places });
    expect(part(parts, "word/comments.xml")).toContain(said);
    expect(part(parts, "word/document.xml").match(/<w:sdt>/gu)).toHaveLength(4);
  });

  // protects=an equation the app holds as text is asked in its sentence, and a sentence with one it can't read is named and never asked (#4978); fails_when=a sentence is asked with a hole where its equation is, or it goes unnamed
  test("an equation is read with its sentence, or the sentence is named", async () => {
    const equation = (...runs: string[]) =>
      `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">${runs
        .map((words) => `<m:r><m:t>${words}</m:t></m:r>`)
        .join("")}</m:oMath>`;
    const { core, files, coast, checked, asked } = await checkedFilesCore(
      "The wave height is h=2 metres.",
      () => "supported",
    );
    const { check } = await checked(
      await writeSourceFile(
        files,
        "Report.docx",
        wordFile({
          body: [
            paragraph(`${run("The wave height is ")}${equation("h=2")}${run(" metres.")}`),
            // The same equation written another way is kept as the file has it.
            paragraph(`${run("The swell is ")}${equation("h", "=2")}${run(" metres.")}`),
          ].join(""),
        }),
      ),
    );
    expect(asked.sentences).toEqual(["The wave height is $h=2$ metres."]);
    const file = await countsOf(core, check, check.targetId, coast.id);
    expect(file.health.toCheck).toEqual([]);
    expect(stateShown(file, "en").parts).toContain("Not read: 1 equation");
  });

  // protects=a control nobody filled in, in any language and also around a table's cell, is never part of what is asked, and its line is named as a field still to fill in (#4978); fails_when=a prompt is asked as the file's claim, or the line with it reads as checked
  test.each([
    {
      language: "en" as const,
      count: ["The vessel count was ", "[number of vessels]", " in 2025."],
      spanish: ["El puerto movió ", "Haga clic o pulse aquí para escribir texto.", " toneladas."],
      japanese: [
        "2025年の取扱量は",
        "ここをタップしてテキストを入力してください。",
        "トンでした。",
      ],
      row: ["Berths", "[number of berths]"],
      places: "4 content controls",
    },
    {
      language: "zh-CN" as const,
      count: ["2025年船舶数为", "【船舶数量】", "艘。"],
      spanish: ["El puerto movió ", "Haga clic o pulse aquí para escribir texto.", " toneladas."],
      japanese: [
        "2025年の取扱量は",
        "ここをタップしてテキストを入力してください。",
        "トンでした。",
      ],
      row: ["泊位", "【泊位数量】"],
      places: "4 个内容控件",
    },
  ])("a field still to fill in is named, never asked, $language", async (words) => {
    const { language, count, spanish, japanese, row, places } = words;
    const prompt = (content: string) =>
      `<w:sdt><w:sdtPr><w:showingPlcHdr/><w:text/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
    const { core, files, coast, checked, asked } = await checkedFilesCore(
      EN.trips.join(""),
      () => "supported",
    );
    await core.updateSettings({ user: { language } });
    const line = ([before = "", inside = "", after = ""]: string[]) =>
      paragraph(`${run(before)}${prompt(run(inside))}${run(after)}`);
    const cellOf = (content: string) =>
      `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragraph(content)}</w:tc>`;
    const file = wordFile({
      body: [
        paragraph(EN.trips.join("")),
        line(count),
        line(spanish),
        line(japanese),
        prompt(paragraph(row[1] ?? "")),
        `<w:tbl><w:tr>${cellOf(run(row[0] ?? ""))}${prompt(cellOf(run(row[1] ?? "")))}</w:tr></w:tbl>`,
        paragraph(""),
      ].join(""),
    });
    const { check } = await checked(await writeSourceFile(files, "Form.docx", file));
    expect(asked.sentences).toEqual([EN.trips.join("")]);
    const counts = await countsOf(core, check, check.targetId, coast.id);
    expect(counts.health.toCheck).toEqual([]);
    expect(stateShown(counts, language).parts).toContain(
      translate(language, "unreadPlaces.notRead", { places }),
    );
    const { data } = await core.exportMind(check.targetId, { format: "docx" });
    const xml = part(unzip(data), "word/document.xml");
    expect(xml.match(/<w:showingPlcHdr\/>/gu)).toHaveLength(5);
    expect(xml.split(row[1] ?? "")).toHaveLength(3);
  });

  // protects=a table row with a cell nobody filled in or an equation the app can't read is asked for its other cells, that cell left empty, and the Note made from it counts the same (#4978); fails_when=nobody checks the row's figures, a cell is asked with a hole in it, a row left with its label alone is asked, or the Note asks for a check the file doesn't
  test.each([
    {
      language: "en" as const,
      rows: { vans: "Vans", trips: "Trips", berths: "Berths", pier: "Pier 12" },
      prompt: "[number]",
      beside: " metres of quay. Tolls rose 3% in May.",
      places: "5 content controls and 2 equations",
    },
    {
      language: "zh-CN" as const,
      rows: { vans: "货车", trips: "班次", berths: "泊位", pier: "12号码头" },
      prompt: "【数量】",
      beside: "米岸线。5月过路费上涨3%。",
      places: "5 个内容控件和 2 个公式",
    },
  ])("a row is asked without the cell that has a hole, $language", async (words) => {
    const { language, rows, beside, places } = words;
    const unfilled = `<w:sdt><w:sdtPr><w:showingPlcHdr/><w:text/></w:sdtPr><w:sdtContent>${run(words.prompt)}</w:sdtContent></w:sdt>`;
    const equation = `${run("≈ ")}<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:phant><m:e><m:r><m:t>h=2</m:t></m:r></m:e></m:phant></m:oMath>`;
    const { core, files, coast, checked, asked } = await checkedFilesCore(
      "Vans 120, 142.",
      () => "supported",
    );
    await core.updateSettings({ user: { language } });
    const { document, check } = await checked(
      await writeSourceFile(
        files,
        "Table.docx",
        wordFile({
          body: `${table([
            [rows.vans, "120", unfilled, "142"],
            [rows.trips, "210", equation, "225"],
            [rows.berths, `${unfilled}${run(beside)}`, "31", ""],
            [rows.pier, unfilled, equation, ""],
            [unfilled, "52", "61", ""],
            [`${unfilled}${run(rows.pier)}`, "", "", ""],
          ])}${paragraph("")}`,
        }),
      ),
    );
    expect(asked.sentences).toEqual([
      `${rows.vans} — 120; 142`,
      `${rows.trips} — 210; 225`,
      `${rows.berths} — 31`,
      "52; 61",
    ]);
    const file = await countsOf(core, check, check.targetId, coast.id);
    expect(file.health.toCheck).toEqual([]);
    const shown = stateShown(file, language);
    expect(shown.parts).toContain(translate(language, "unreadPlaces.notRead", { places }));

    const made = await core.editFileAsNote({ kind: "file", documentId: document.id });
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    const client = await connectToMind(core, made.mind.id);
    expect(resultsIn(client)).toEqual(resultsIn(check));
    const note = await countsOf(core, client, made.mind.id, coast.id);
    expect(note.health.toCheck).toEqual([]);
    expect(stateShown(note, language)).toEqual(shown);
  });

  // protects=a file whose check found no sentence to check still says in its record and in its Word file with comments what wasn't read, as its button does (#4978); fails_when=either says nothing of a text box nobody read
  test("what wasn't read is named where no sentence was checked", async () => {
    const { core, files, checked, asked } = await checkedFilesCore(EN.box, () => "supported");
    const unfilled = `<w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent>${run("[name]")}</w:sdtContent></w:sdt>`;
    const { check } = await checked(
      await writeSourceFile(
        files,
        "Poster.docx",
        wordFile({
          body: `${paragraph(`${run("The pier opens for ")}${unfilled}`)}${paragraph(textBox([EN.box]))}`,
        }),
      ),
    );
    expect(asked.sentences).toEqual([]);
    const places = "1 text box and 1 content control";
    const out = await createTempDataFolder();
    await core.setOutputLocation(out);
    const record = await core.saveCheckRecord(check.targetId);
    if (record.status !== "saved") throw new Error(record.status);
    const csv = readdirSync(out).find((name) => name.endsWith(".csv"));
    if (!csv) throw new Error("No record was saved.");
    expect(parseCsv(readFileSync(join(out, csv), "utf8"))).toContainEqual([
      translate("en", "unreadPlaces.heading"),
      places,
    ]);
    const { data } = await core.exportMind(check.targetId, {
      format: "docx",
      commentFailedChecks: true,
    });
    expect(part(unzip(data), "word/comments.xml")).toContain(
      translate("en", "unreadPlaces.word", { places }),
    );
  });

  // protects=a check made when a control's value was a hole in its sentence no longer stands: the sentence asks for a check again, and what wasn't read stays named (#4978); fails_when=a verdict on words the sentence doesn't say still shows, or the line goes until the next check
  test("a result on a sentence with a hole no longer stands", async () => {
    const { core, files, coast, checked } = await checkedFilesCore(
      EN.trips.join(""),
      () => "supported",
    );
    const { check } = await checked(
      await writeSourceFile(
        files,
        "Report.docx",
        wordFile({
          body: [
            paragraph(`${run(EN.trips[0])}${control(run(EN.trips[1]))}${run(EN.trips[2])}`),
            paragraph(textBox([EN.box])),
          ].join(""),
        }),
      ),
    );
    const [marked] = checkedSentences(check.blocks);
    if (!marked) throw new Error("Nothing was checked.");
    expect((await countsOf(core, check, check.targetId, coast.id)).health.toCheck).toEqual([]);
    // Its parts are read by their places in the text it judged.
    const { parts: _parts, ...judged } = marked.check;
    const holed = `${EN.trips[0]}￼${EN.trips[2]}`;
    check.doc.transact(() =>
      markSentence(marked.element, marked.from, marked.to, { ...judged, text: holed }),
    );
    const now = await countsOf(core, check, check.targetId, coast.id);
    expect(now.health.supportedAt).toEqual([]);
    expect(now.health.recheck).toHaveLength(1);
    expect(stateShown(now, "en").parts).toContain("Not read: 1 text box");
  });

  // protects=a file whose words all stand in links still gets the comment that says what wasn't read (#4978); fails_when=the exported file says nothing of it, or the comment's marks land inside the box
  test("the comment stands on a link where the file has no other words", () => {
    const link = `<w:hyperlink r:id="rId9">${run("Harbour report")}</w:hyperlink>`;
    const parts = unzip(wordFile({ body: paragraph(textBox([EN.box])) + paragraph(link) }));
    const out = commentOnFirstWords(part(parts, "word/document.xml"), () => 4, "Reference");
    expect(out).toMatch(
      /<w:commentRangeStart w:id="4"\/><w:hyperlink [^>]*>.*?<\/w:hyperlink><w:commentRangeEnd w:id="4"\/>/u,
    );
  });

  // protects=a check whose only result stood on a sentence no check asks now still names what wasn't read (#4978); fails_when=the line is missing from the record of a file checked before
  test("what wasn't read is named for a check whose only result no longer counts", () => {
    const blocks = new Y.Doc().getXmlFragment("blocks");
    const atom = (kind: string, text: string): NodeJSON => ({
      type: "wordAtom",
      attrs: { kind, label: "", text, source: "x", hash: "h", info: null },
    });
    const mark = { type: CLAIM_CHECK_MARK, attrs: { id: "one", state: "supported" } };
    const paragraphOf = (...content: NodeJSON[]) =>
      createElement({ type: "paragraph", attrs: { id: crypto.randomUUID() }, content });
    blocks.insert(0, [
      paragraphOf(
        { type: "text", text: "Tolls rose ", marks: [mark] },
        atom("control", "3%. A new pier"),
      ),
      paragraphOf(atom("textBox", EN.box)),
    ]);
    expect(checkedSentences(blocks)).toEqual([]);
    expect(unreadPlacesOfChecked(blocks).map(({ kind }) => kind)).toContain("textBox");
  });
});
