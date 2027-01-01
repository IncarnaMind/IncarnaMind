/**
 * Edit as a note (#4956): a checked Word file becomes a Note with every result on its sentence,
 * counted as the file's card counts them, and nothing sent to an AI.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import { carriedCheckOf } from "../../src/core/answers/checks/carriedCheck";
import { checkedSentences, markSentence } from "../../src/core/answers/checks/sentences";
import { BLOCK_ID_ATTRIBUTE, MIND_SETTINGS_FIELD } from "../../src/core/api";
import { translatorFor } from "../../src/core/checkRecord/labels";
import { readRecord } from "../../src/core/checkRecord/read";
import { keepCheckAsView } from "../../src/shared/claimParts";
import { readMindCheck, writeMindCheck } from "../../src/shared/mindCheck";
import { isRowSkipKey, rowSkipKey } from "../../src/shared/rowResults";
import { unreadPlacesIn } from "../../src/shared/unreadPlaces";
import { readVerification, writeVerification } from "../../src/shared/verification";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkedFilesCore, countsOf, resultsIn } from "../helpers/checkedFiles";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";
import { NUMBERING, note, noteMark, paragraph, run, table, wordFile } from "../helpers/word";

const TRIPS = "The ferry carried 412,000 passengers in 2025.";
const COST = "Dredging took 42% of annual capital spend.";
const VANS = "Weekday freight vans share the sole ramp.";
const ZH = "2025年渡轮共运送旅客41.2万人次。";
const ZH_COST = "疏浚占年度资本支出的42%。";
const WORD_FILES = [
  "comments/word-comments-round-trip.docx",
  "formats/Coastal Flood Risk Review.docx",
  "formats/Field Report.docx",
  "organize/files/Lease agreement 14 Elm Row.docx",
  "organize-fresh/files/f25-租赁合同(2026续签).docx",
  "word-look/changes-before.docx",
  "word-look/custom-lists-legal-exported.docx",
  "word-look/equations-zh-exported.docx",
];
const SOURCE = ["# Harbour facts", TRIPS, COST, VANS, ZH].join("\n\n");

const REPORT = wordFile({
  numbering: NUMBERING,
  footnotes: note("footnote", 2, ["Harbour office, 2026."]),
  body: [
    paragraph("Passengers grew 8% in 2025", { style: "Heading1" }),
    paragraph(
      `${run("The ferry carried 412,000 passengers")}${noteMark("footnote", 2)}${run(" in 2025. It was a good year for the harbour.")}`,
    ),
    paragraph(COST, { numId: 1 }),
    paragraph(COST, { numId: 1 }),
    paragraph(VANS, { numId: 2 }),
    table([
      ["Quarter", "Trips", "Share"],
      ["Spring", "120", "31"],
      ["Summer", "142", "34"],
      ["Winter", "88", "35"],
    ]),
    paragraph(`${ZH}${ZH_COST}`),
  ].join(""),
});

/** A report whose findings stand in a box, a table of one cell, with a one-column and an ordinary table. */
const boxed = (heading: string, findings: readonly string[], steps: readonly string[]) =>
  wordFile({
    body: [
      paragraph(VANS),
      table([
        [
          paragraph(heading, { style: "Heading2" }) +
            paragraph(findings.slice(0, 2).join(" ")) +
            findings
              .slice(2)
              .map((text) => paragraph(text))
              .join(""),
        ],
      ]),
      paragraph(""),
      table(steps.map((step) => [step])),
      paragraph(""),
      table([
        ["Quarter", "Trips"],
        ["Spring", "120"],
      ]),
    ].join(""),
  });
const BOXES = [
  {
    language: "English",
    file: boxed(
      "Key findings",
      [TRIPS, "Dredging took 52% of annual capital spend.", "Two more piers open in 2027."],
      ["The harbour office answers within 5 days.", "Tolls rose 3% in May."],
    ),
    wrong: "Dredging took 52% of annual capital spend.",
    box: [TRIPS, "Dredging took 52% of annual capital spend.", "Two more piers open in 2027."],
    steps: ["The harbour office answers within 5 days.", "Tolls rose 3% in May."],
  },
  {
    language: "Chinese",
    file: boxed(
      "主要结论",
      [ZH, "2025年渡轮共运送旅客21.4万人次。", "2027年将新开两座码头。"],
      ["港务处在5天内答复。", "5月过路费上涨3%。"],
    ),
    wrong: "2025年渡轮共运送旅客21.4万人次。",
    box: [ZH, "2025年渡轮共运送旅客21.4万人次。", "2027年将新开两座码头。"],
    steps: ["港务处在5天内答复。", "5月过路费上涨3%。"],
  },
];

const VERDICTS: readonly [RegExp, string][] = [
  [/ferry carried|渡轮/u, "supported"],
  [/^Weekday/u, "contradicted"],
  [/Spring/u, "not found"],
  [/Summer/u, "supported"],
  [/Winter|Quarter|good year/u, "nothing to check"],
];
const verdictOf = (text: string) => VERDICTS.find(([words]) => words.test(text))?.[1];

/** Types over the first `from` in the text, as the User would. */
function replaceIn({ doc, blocks }: MindClient, from: string, to: string): void {
  const texts = (node: Y.XmlElement | Y.XmlFragment): Y.XmlText[] =>
    node
      .toArray()
      .flatMap((each) =>
        each instanceof Y.XmlText ? [each] : each instanceof Y.XmlElement ? texts(each) : [],
      );
  const said = (text: Y.XmlText) =>
    (text.toDelta() as { insert: unknown }[]).map(({ insert }) => insert).join("");
  const found = texts(blocks).find((text) => said(text).includes(from));
  if (!found) throw new Error(`Nothing reads ${from}.`);
  const at = said(found).indexOf(from);
  doc.transact(() => {
    found.insert(at + from.length, to);
    found.delete(at, from.length);
  });
}

describe("Edit as a note", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a checked Word file opens as a Note with each result on its sentence and the file's own counts, without another check, in the file's Folder, which keeps its Documents inside, and the file never evidence for it; pressed again it opens the same Note (#4956); fails_when=a result is lost, moved or asked again, the Note counts a table row's cells or a heading otherwise than the file did, or a second press makes a second Note
  test("every result is on its sentence and the counts are the file's", async () => {
    const { core, files, coast, own, checked } = await checkedFilesCore(
      SOURCE,
      (text) => verdictOf(text) ?? "not found",
    );
    await core.updateLibraryGroup(coast.id, {
      name: "Coast",
      description: "",
      keepInside: true,
    });
    const { document, check } = await checked(await writeSourceFile(files, "Report.docx", REPORT));
    const item = { kind: "file", documentId: document.id } as const;

    const made = await core.editFileAsNote(item);
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    expect(made).toMatchObject({ unplaced: 0, mind: { title: "Report", folderId: coast.id } });
    const client = await connectToMind(core, made.mind.id);

    const results = resultsIn(check);
    expect(results.map(({ check: { state } }) => state)).toEqual(
      expect.arrayContaining(["supported", "contradicted", "unsupported"]),
    );
    expect(resultsIn(client)).toEqual(results);
    const file = await countsOf(core, check, check.targetId, coast.id);
    expect(file.health.toCheck).toEqual([]);
    expect(await countsOf(core, client, made.mind.id, coast.id)).toEqual(file);
    expect(own.runs).toHaveLength(1);

    const again = await core.editFileAsNote(item);
    expect(again).toMatchObject({ kind: "opened", mind: { id: made.mind.id } });
    expect((await core.listMinds()).filter((mind) => mind.title.startsWith("Report"))).toHaveLength(
      1,
    );
  });

  // protects=a file whose tables have the same heading row, and rows of the same name, is checked whole, in English and Chinese: a row is asked about once, and the card counts none of them as not checked yet, as the Note made from it doesn't (#5040); fails_when=a later table's row stays "not checked yet" though pressing Check again asks about nothing
  test.each([
    { language: "en", head: ["Measure", "Trips"], season: "Spring", pier: "Pier N opened early." },
    { language: "zh-CN", head: ["指标", "班次"], season: "春季", pier: "第N号码头提前开放。" },
  ])("tables with the same rows leave none of them to check, $language", async (given) => {
    const { head, season } = given;
    const { core, files, coast, checked, asked } = await checkedFilesCore(SOURCE, (text) =>
      text.startsWith(`${season} — `) ? "supported" : "nothing to check",
    );
    const between = Array.from({ length: 40 }, (_, at) =>
      paragraph(given.pier.replace("N", String(at + 1))),
    );
    const tables = [
      [head, [season, "120"]],
      [head, [season, "120"], ["2025", "–"]],
      [head, ["2026", "–"], ["2025", "–"]],
    ].map((rows) => table(rows));
    const { document, check } = await checked(
      await writeSourceFile(
        files,
        "Tables.docx",
        wordFile({ body: [tables[0], ...between, tables[1], tables[2]].join("") }),
      ),
    );
    expect(asked.sentences.filter((text) => text === head.join(" — "))).toHaveLength(1);
    const file = await countsOf(core, check, check.targetId, coast.id);
    expect(file.health.toCheck).toEqual([]);

    const made = await core.editFileAsNote({ kind: "file", documentId: document.id });
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    const client = await connectToMind(core, made.mind.id);
    expect((await countsOf(core, client, made.mind.id, coast.id)).health.toCheck).toEqual([]);
  });

  // protects=a file checked before its rows that say the same were each kept as left out shows none of them as not checked yet, on its card or in its record, without another check, while a row it never settled still counts (#5040); fails_when=an older check's repeated rows stay "not checked yet", or a row no finding speaks for is passed over
  test.each([
    { language: "en", head: ["Berth", "Use"], repeated: ["North", "–"], open: ["South", "–"] },
    { language: "zh-CN", head: ["泊位", "用途"], repeated: ["北侧", "–"], open: ["南侧", "–"] },
  ])("an older check's repeated rows count as it left them, $language", async (given) => {
    const { core, files, coast, checked } = await checkedFilesCore(
      SOURCE,
      () => "nothing to check",
    );
    const { check } = await checked(
      await writeSourceFile(
        files,
        "Berths.docx",
        wordFile({
          body: [[given.repeated], [given.repeated, given.open]]
            .map((rows) => paragraph(VANS) + table([given.head, ...rows]))
            .join(""),
        }),
      ),
    );
    const settings = check.doc.getMap(MIND_SETTINGS_FIELD);
    const run = readMindCheck(settings);
    if (!run) throw new Error("The file has no check.");
    const words = (key: string) => key.split("|").at(-1);
    const said = new Set<string | undefined>();
    const older = run.skipped.filter((key) => {
      if (!isRowSkipKey(key)) return true;
      const first = !said.has(words(key));
      said.add(words(key));
      return first;
    });
    expect(run.skipped.length - older.length).toBe(2);
    const toCheck = async (skipped: string[]) => {
      writeMindCheck(settings, { ...run, skipped });
      const { health } = await countsOf(core, check, check.targetId, coast.id);
      const { notChecked } = readRecord({
        fragment: check.blocks,
        language: "en",
        documents: [],
        kept: [],
        folderId: coast.id,
        title: "",
        t: translatorFor("en"),
        model: () => null,
        readQuote: () => null,
        personId: null,
      });
      return {
        card: health.toCheck.length,
        record: notChecked,
      };
    };
    expect(await toCheck(older)).toEqual({ card: 0, record: 0 });
    const open = words(rowSkipKey("", given.open));
    expect(await toCheck(older.filter((key) => words(key) !== open))).toMatchObject({ card: 1 });
    expect((await toCheck([])).record).toBeGreaterThan(0);
  });

  // protects=a digit a Word file sets raised or lowered is checked as such, "10²" and never "102", in a sentence, beside one and in a table row, while the file's own words stay as they were and a line with one that has nothing to check is settled (#5040); fails_when=a check is asked about "102", or such a line or row stays "not checked yet"
  test("raised and lowered digits are read as such", async () => {
    const { core, files, coast, checked, asked } = await checkedFilesCore(SOURCE, (text) =>
      /^(?:See|Area)/u.test(text)
        ? "nothing to check"
        : text.startsWith("The tank")
          ? "not found"
          : "supported",
    );
    const raised = run("2", { vertical: "superscript" });
    const { document, check } = await checked(
      await writeSourceFile(
        files,
        "Powers.docx",
        wordFile({
          footnotes: note("footnote", 2, ["Harbour office, 2026."]),
          body: [
            paragraph(
              `${run("The tank held 10")}${raised}${run(" litres of H")}${run("2", { vertical: "subscript" })}${run("O.")}`,
            ),
            paragraph(
              `${run("Fees came to 1,240.50")}${noteMark("footnote", 2)}${run(" in May.")}`,
            ),
            paragraph(`${run("See the plan for the 40 m")}${raised}${run(" yard.")}`),
            table([
              ["Berth", paragraph(`${run("Area in m")}${raised}`)],
              ["North", paragraph(`${run("10")}${raised}`)],
            ]),
          ].join(""),
        }),
      ),
    );
    expect(asked.sentences).toEqual([
      "The tank held 10² litres of H₂O.",
      "Fees came to 1,240.50\uFFFC in May.",
      "Harbour office, 2026.",
      "See the plan for the 40 m² yard.",
      "Berth — Area in m²",
      "North — 10²",
    ]);
    const file = await countsOf(core, check, check.targetId, coast.id);
    expect(file.health.toCheck).toEqual([]);
    expect(resultsIn(check)[0]?.sentence).toBe("The tank held 102 litres of H2O.");
    expect((await core.fileCorrections(check.targetId)).text).toContain(
      "The tank held 10² litres of H₂O.",
    );

    const made = await core.editFileAsNote({ kind: "file", documentId: document.id });
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    const client = await connectToMind(core, made.mind.id);
    expect(await countsOf(core, client, made.mind.id, coast.id)).toEqual(file);
  });

  // protects=each sentence of a one-cell box, and of a table with one column, is checked, marked and counted by itself, a wrong figure there is found, an ordinary table's row is still asked whole, and the Note made from the file keeps the results (#4967); fails_when=a box is passed over, asked as one row or left "not checked yet", or its results are lost or counted otherwise in the Note
  test.each(BOXES)("the sentences in a box are checked one by one, $language", async (given) => {
    const { core, files, coast, checked, asked } = await checkedFilesCore(SOURCE, (text) =>
      text === given.wrong ? "contradicted" : text === given.box[0] ? "supported" : "not found",
    );
    const { document, check } = await checked(
      await writeSourceFile(files, "Boxed.docx", given.file),
    );
    const lines = [...given.box, ...given.steps];
    expect(asked.sentences.filter((text) => lines.includes(text))).toEqual(lines);
    expect(asked.sentences).toContain("Spring — 120");
    const states = new Map(
      resultsIn(check).map(({ sentence, check: { state } }) => [sentence, state]),
    );
    expect(lines.map((line) => states.get(line))).toEqual([
      "supported",
      "contradicted",
      ...Array<string>(3).fill("unsupported"),
    ]);
    const file = await countsOf(core, check, check.targetId, coast.id);
    expect(file.health.toCheck).toEqual([]);
    expect(file.health.contradicted).toHaveLength(1);

    const made = await core.editFileAsNote({ kind: "file", documentId: document.id });
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    expect(made.unplaced).toBe(0);
    const client = await connectToMind(core, made.mind.id);
    expect(resultsIn(client)).toEqual(resultsIn(check));
    expect(await countsOf(core, client, made.mind.id, coast.id)).toEqual(file);
  });

  // protects=a table inside a cell, of a box or of an ordinary table, is asked by its rows, the row around it by its own words alone, and the Note made from the file counts the same (#4978); fails_when=a table in a cell is passed over, asked cell by cell or together with the row around it, or its results are lost or counted otherwise in the Note
  test("a table inside a cell is checked by its rows", async () => {
    const trips = table([
      ["Spring", "120"],
      ["Summer", "142"],
    ]);
    const tolls = table([
      ["Toll", "Rate"],
      ["Van", "£4"],
    ]);
    const cases = [
      {
        name: "Box.docx",
        body: [
          paragraph(VANS),
          table([[`${paragraph(TRIPS)}${trips}${paragraph("")}`]]),
          paragraph(""),
        ],
        asked: [VANS, TRIPS, "Spring — 120", "Summer — 142"],
        marked: [VANS, TRIPS, "Spring", "Summer"],
      },
      {
        name: "Layout.docx",
        body: [
          table([
            ["North pier", `${paragraph("Open")}${trips}${paragraph("")}`],
            [`${tolls}${paragraph("")}`, "South pier"],
            ["Berths", "12"],
          ]),
          paragraph(COST),
        ],
        asked: [
          "North pier — Open",
          "Spring — 120",
          "Summer — 142",
          "Toll — Rate",
          "Van — £4",
          "South pier",
          "Berths — 12",
          COST,
        ],
        marked: ["North pier", "Spring", "Summer", "Toll", "Van", "South pier", "Berths", COST],
      },
    ];
    const { core, files, coast, checked, asked } = await checkedFilesCore(SOURCE, (text) =>
      /Summer/u.test(text) ? "not found" : "supported",
    );
    for (const { name, body, asked: expected, marked } of cases) {
      asked.sentences.length = 0;
      const { document, check } = await checked(
        await writeSourceFile(files, name, wordFile({ body: body.join("") })),
      );
      expect(asked.sentences, name).toEqual(expected);
      const file = await countsOf(core, check, check.targetId, coast.id);
      expect(file.health.toCheck, name).toEqual([]);
      expect(
        resultsIn(check).map(({ sentence }) => sentence),
        name,
      ).toEqual(marked);
      expect(unreadPlacesIn(check.blocks), name).toEqual([]);

      const made = await core.editFileAsNote({ kind: "file", documentId: document.id });
      if (made.kind !== "opened") throw new Error(JSON.stringify(made));
      expect(made.unplaced, name).toBe(0);
      const client = await connectToMind(core, made.mind.id);
      expect(resultsIn(client), name).toEqual(resultsIn(check));
      expect(await countsOf(core, client, made.mind.id, coast.id), name).toEqual(file);
    }
  });

  // protects=a check stored when a box's text was not read yet says its sentences are not checked, keeps the results it has, and the next Check reads only those sentences (#4967); fails_when=an old check shows a box as checked or as nothing to check, or checking again asks the whole file or leaves the box out
  test("a check stored before boxes were read goes on with them", async () => {
    const [given] = BOXES;
    if (!given) throw new Error("No file with a box.");
    const boxLines = [...given.box, ...given.steps];
    let before = true;
    const { core, files, coast, checked, press, asked } = await checkedFilesCore(SOURCE, (text) =>
      before && boxLines.includes(text) ? "unread" : "not found",
    );
    const { document, check } = await checked(
      await writeSourceFile(files, "Boxed.docx", given.file),
    );
    const results = resultsIn(check);
    // As the check in the app kept it: the lines it read, among which a box's never were.
    const settings = check.doc.getMap<unknown>(MIND_SETTINGS_FIELD);
    const stored = readVerification(settings);
    if (!stored) throw new Error("The file has no check.");
    writeVerification(settings, {
      ...stored,
      claims: checkedSentences(check.blocks).map(({ element, check: { text } }) => ({
        blockId: String(element.getAttribute(BLOCK_ID_ATTRIBUTE)),
        text,
      })),
    });
    expect((await countsOf(core, check, check.targetId, coast.id)).health.toCheck).toHaveLength(
      boxLines.length,
    );
    expect(carriedCheckOf(check.blocks).leftOut).toEqual([]);

    before = false;
    asked.sentences.length = 0;
    await press({ kind: "file", documentId: document.id });
    expect(asked.sentences).toEqual(boxLines);
    const now = await connectToFileCheck(core, document.id);
    expect((await countsOf(core, now, now.targetId, coast.id)).health.toCheck).toEqual([]);
    expect(resultsIn(now)).toEqual(expect.arrayContaining(results));
  });

  // protects=in the Note an edited sentence and an edited table row ask for a check again and nothing else does, the next sentence of the same paragraph included, and Check settles them with the file never given as evidence (#4956); fails_when=an edit leaves the row's old result standing, a row still counts as unchecked after its check, a sentence nobody touched is asked again, or the draft's own words come back as a Passage
  test("only what is edited asks for a check again, and the draft is never its own evidence", async () => {
    const { core, files, coast, checked, press, asked } = await checkedFilesCore(
      SOURCE,
      (text) => verdictOf(text) ?? "not found",
    );
    const { document } = await checked(await writeSourceFile(files, "Report.docx", REPORT));
    const made = await core.editFileAsNote({ kind: "file", documentId: document.id });
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    const client = await connectToMind(core, made.mind.id);
    const count = async () =>
      (await countsOf(core, client, made.mind.id, coast.id)).health.toCheck.length;
    expect(await count()).toBe(0);

    replaceIn(client, "41.2万", "21.4万");
    expect(await count()).toBe(1);
    replaceIn(client, "21.4万", "41.2万");
    expect(await count()).toBe(0);

    replaceIn(client, "142", "150");
    expect(await count()).toBeGreaterThan(0);
    asked.sentences.length = 0;
    asked.passages.length = 0;
    await press({ kind: "note", mindId: made.mind.id });
    expect(asked.sentences.join(" | ")).toMatch(/Summer|150/);
    expect(asked.sentences.join(" | ")).not.toMatch(
      /Spring|Winter|Dredging|ferry|渡轮|疏浚|Weekday/,
    );
    expect(asked.passages.join(" ")).not.toContain("a good year for the harbour");
    expect(await count()).toBe(0);
  });

  // protects=a sentence that names a clause keeps, in the Note made from its file, what the clause said when it was judged, so another wording there asks for a check (#5150); fails_when=it stays checked on a clause that now says something else, or asks for a check as soon as the Note opens
  test.each([
    ["5. Fees are due within 30 days.", "Clause 5 applies to every ferry."],
    ["第五条 费用应在30天内支付。", "第五条适用于所有渡轮。"],
  ])("a clause a sentence names is followed in the Note: %s", async (clause, naming) => {
    const { core, files, coast, checked } = await checkedFilesCore(SOURCE, () => "supported");
    const { document } = await checked(
      await writeSourceFile(
        files,
        "Agreement.docx",
        wordFile({ body: [clause, naming].map((line) => paragraph(line)).join("") }),
      ),
    );
    const made = await core.editFileAsNote({ kind: "file", documentId: document.id });
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    const client = await connectToMind(core, made.mind.id);
    const count = async () =>
      (await countsOf(core, client, made.mind.id, coast.id)).health.toCheck.length;
    expect(await count()).toBe(0);
    replaceIn(client, "30", "90");
    expect(await count()).toBe(2);
    await core.close();
  });

  // protects=a table row kept as the User's own view speaks for its other cells as any checked row does, until one of them is edited: then they ask for a check, with Check too (#4956); fails_when=keeping a row turns its other cells into sentences not checked, or an edit beside a kept result is never checked
  test("a row kept as the User's view covers its cells until one is edited", async () => {
    const { core, files, coast, checked, press, asked } = await checkedFilesCore(
      SOURCE,
      (text) => verdictOf(text) ?? "not found",
    );
    const { document } = await checked(await writeSourceFile(files, "Report.docx", REPORT));
    const made = await core.editFileAsNote({ kind: "file", documentId: document.id });
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    const client = await connectToMind(core, made.mind.id);
    const count = async () =>
      (await countsOf(core, client, made.mind.id, coast.id)).health.toCheck.length;
    const row = checkedSentences(client.blocks).find(({ sentence }) => sentence === "Spring");
    if (!row) throw new Error("The row has no result.");
    client.doc.transact(() =>
      markSentence(row.element, row.from, row.to, keepCheckAsView(row.check)),
    );
    expect(await count()).toBe(0);

    replaceIn(client, "120", "210");
    expect(await count()).toBeGreaterThan(0);
    asked.sentences.length = 0;
    await press({ kind: "note", mindId: made.mind.id });
    expect(asked.sentences.join(" | ")).toContain("210");
    expect(asked.sentences.join(" | ")).not.toMatch(/Summer|Winter|Dredging/);
  });

  // protects=a file changed since its check makes no Note of words nobody checked: the User is told, and the Note already made still opens (#4956); fails_when=the changed file is imported with the old results, or the earlier Note is lost
  test("a file changed since its check says so", async () => {
    const { core, files, checked } = await checkedFilesCore(
      SOURCE,
      (text) => verdictOf(text) ?? "not found",
    );
    const path = await writeSourceFile(files, "Report.docx", REPORT);
    const { document, check } = await checked(path);
    const item = {
      kind: "file",
      documentId: document.id,
      contentHash: check.contentHash,
    } as const;
    await writeSourceFile(files, "Report.docx", wordFile({ body: paragraph(VANS) }));
    expect(await core.editFileAsNote(item)).toEqual({ kind: "changed" });
    await expect
      .poll(async () => (await core.listDocuments()).find(({ id }) => id === document.id))
      .not.toMatchObject({ contentHash: check.contentHash });
    expect((await core.listMinds()).map((mind) => mind.title)).not.toContain("Report");

    await writeSourceFile(files, "Report.docx", REPORT);
    const made = await core.editFileAsNote(item);
    await writeSourceFile(files, "Report.docx", wordFile({ body: paragraph(VANS) }));
    expect(await core.editFileAsNote(item)).toEqual(made);
  });

  // protects=each result from a Word file survives in its Note, with the same counts except that the Note doesn't offer its headings for Citation (#4956); fails_when=results move or other counts change
  test("real Word files keep every result", async () => {
    const { core, checked } = await checkedFilesCore(
      SOURCE,
      // By the sentence, not its number: parts checked at once are numbered as they come.
      ({ length }) =>
        ["not found", "supported", "nothing to check", "contradicted"][length % 4] ?? "",
    );
    const fixtures = join(import.meta.dirname, "../fixtures");
    const files = await createSourceFolder();
    let results = 0;
    for (const path of WORD_FILES) {
      const bytes = await readFile(join(fixtures, path));
      const { document, check, folderId } = await checked(
        await writeSourceFile(files, path.replaceAll("/", " "), bytes),
      );
      const made = await core.editFileAsNote({ kind: "file", documentId: document.id });
      if (made.kind !== "opened") throw new Error(`${path}: ${JSON.stringify(made)}`);
      expect(made.unplaced, path).toBe(0);
      const client = await connectToMind(core, made.mind.id);
      expect(resultsIn(client), path).toEqual(resultsIn(check));
      const file = await countsOf(core, check, check.targetId, folderId);
      const fileDoc = readMind(check);
      const outsideHeading = (at: number) => fileDoc.resolve(at).parent.type.name !== "heading";
      const citable = file.health.citable.filter(outsideHeading);
      expect(await countsOf(core, client, made.mind.id, folderId), path).toEqual({
        ...file,
        state: file.state && {
          ...file.state,
          canBeCited: file.state.canBeCited - file.health.citable.length + citable.length,
        },
        health: {
          ...file.health,
          noCitation: file.health.noCitation.filter(outsideHeading),
          citable,
        },
      });
      results += resultsIn(check).length;
    }
    expect(results).toBeGreaterThan(100);
  }, 60_000);

  // protects=#1930: checking the same Word file twice without a connected AI reuses its check target and creates no Note, and opening it as a Note twice opens the first Note; fails_when=a second check or a second Edit as a note makes a second Note
  test("a file checked twice without an own AI makes no extra Note", async () => {
    const { core } = await startAgentsCore(
      checkingModel({ [TRIPS]: { verdict: "supported", quote: TRIPS } }, []),
    );
    const files = await createSourceFolder();
    const [source, report] = await addAndProcess(core, [
      await writeSourceFile(files, "Facts.md", SOURCE),
      await writeSourceFile(files, "Report.docx", wordFile({ body: paragraph(TRIPS) })),
    ]);
    if (!source || !report) throw new Error("Files weren't added.");
    const item = { kind: "file", documentId: report.id } as const;

    const first = await core.checkItem({ item });
    const second = await core.checkItem({ item, again: true });
    expect(first.kind).toBe("app");
    expect(second.kind).toBe("app");
    if (first.kind !== "app" || second.kind !== "app") throw new Error("Expected app checks.");
    expect(second.targetId).toBe(first.targetId);
    expect(await core.listMinds()).toHaveLength(0);

    const made = await core.editFileAsNote(item);
    if (made.kind !== "opened") throw new Error(JSON.stringify(made));
    const again = await core.editFileAsNote(item);
    expect(again).toMatchObject({ kind: "opened", mind: { id: made.mind.id } });
    expect(await core.listMinds()).toHaveLength(1);
  });
});
