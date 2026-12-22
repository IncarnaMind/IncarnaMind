/**
 * Edit as a note (#4956): a checked Word file becomes a Note with every result on its sentence,
 * counted as the file's card counts them, and nothing sent to an AI.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import type { Core } from "../../src/core";
import { carriedCheckOf } from "../../src/core/answers/checks/carriedCheck";
import { checkedSentences, markSentence } from "../../src/core/answers/checks/sentences";
import {
  BLOCK_ID_ATTRIBUTE,
  type CheckItem,
  MIND_SETTINGS_FIELD,
  type OwnAiCheckEnd,
} from "../../src/core/api";
import { readNoteState } from "../../src/renderer/src/noteState";
import { keepCheckAsView } from "../../src/shared/claimParts";
import { readVerification, writeVerification } from "../../src/shared/verification";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToFileCheck, type FileCheckClient } from "../helpers/fileChecks";
import { connectToMind, type MindClient } from "../helpers/mindClient";
import { type Agent, called, mindIdOf, type RunRequest, runner } from "../helpers/ownRunShared";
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

type Verdict = (text: string, n: number) => string;
interface Asked {
  sentences: string[];
  passages: string[];
}

/**
 * Claude Code as it checks: each sentence it is given by `verdict`, cited to a Passage it came with.
 * It ends without a word on a sentence whose verdict is "unread".
 */
const checkingBy =
  (verdict: Verdict, asked: Asked) => async (agent: Agent, request: RunRequest) => {
    const mindId = mindIdOf(request);
    let { given } = await called(agent, "check_mind_yourself", { mindId });
    while (given.task && (given.sentences ?? []).length > 0) {
      asked.sentences.push(...(given.sentences ?? []).map(({ text }) => text));
      asked.passages.push(...(given.passages ?? []).map(({ text }) => text));
      const handleFor = (refs: readonly string[] = []) =>
        (given.passages ?? [])
          .filter(({ ref }) => refs.includes(ref))
          .flatMap(({ text }) => text.match(/\[:\d+\.\d+[a-z]{2}\]|\[cite:[^\]\s]+\]/gu) ?? [])
          .slice(0, 1);
      const reported = await called(agent, "report_check", {
        mindId,
        task: given.task,
        results: (given.sentences ?? []).flatMap(({ n, text, passages }) => {
          const said = verdict(text, n);
          if (said === "unread") return [];
          const cites = ["supported", "contradicted"].includes(said) ? handleFor(passages) : null;
          return { n, verdict: cites?.length === 0 ? "not found" : said, cites: cites ?? [] };
        }),
      });
      if (reported.refused) throw new Error(reported.text);
      given = reported.given;
      if (given.sentences?.every(({ text, n }) => verdict(text, n) === "unread")) break;
    }
    return { kind: "finished", reply: "" } as const;
  };

async function started(verdict: Verdict) {
  const asked: Asked = { sentences: [], passages: [] };
  const own = runner(checkingBy(verdict, asked));
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: own.adapter },
    { modelSetUp: false },
  );
  const files = await createSourceFolder();
  const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
  const [source] = await addAndProcess(core, [
    await writeSourceFile(files, "Harbour facts.md", SOURCE),
  ]);
  if (!source) throw new Error("The source wasn't added.");
  await core.assignDocumentGroup(source.id, coast.id);
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [coast.id],
    propose: false,
  });
  const ends: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  const press = async (item: CheckItem) => {
    const before = ends.length;
    const start = await core.checkItem({ item });
    if (start.kind !== "own-ai") throw new Error(JSON.stringify(start));
    await expect.poll(() => ends.length, { timeout: 30_000 }).toBeGreaterThan(before);
  };
  const checked = async (path: string) => {
    const [document] = await addAndProcess(core, [path]);
    if (!document) throw new Error("The file wasn't added.");
    await core.assignDocumentGroup(document.id, coast.id);
    await press({ kind: "file", documentId: document.id });
    return {
      document,
      check: await connectToFileCheck(core, document.id),
      folderId: coast.id,
    };
  };
  return { core, files, coast, own, checked, press, asked };
}

const resultsIn = ({ blocks }: Pick<MindClient, "blocks">) =>
  checkedSentences(blocks).map(({ sentence, check: { judgedWith: _basis, ...check } }) => ({
    sentence,
    check,
  }));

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

async function countsOf(
  core: Core,
  client: MindClient | FileCheckClient,
  targetId: string,
  folderId: string,
) {
  await client.settled();
  const { state, health } = readNoteState({
    doc: client.doc,
    cellFigures: [],
    footing: [],
    judged: (await core.judgedWithNow(targetId)).lines,
    documents: await core.listDocuments(),
    keptCitationTexts: [],
    folderId,
  });
  // What the check left out, a heading among them: counted for the log alone, never shown.
  const { skipped: _leftOut, ...counts } = health;
  return { state, health: counts };
}

describe("Edit as a note", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a checked Word file opens as a Note with each result on its sentence and the file's own counts, without another check, in the file's Folder, which keeps its Documents inside, and the file never evidence for it; pressed again it opens the same Note (#4956); fails_when=a result is lost, moved or asked again, the Note counts a table row's cells or a heading otherwise than the file did, or a second press makes a second Note
  test("every result is on its sentence and the counts are the file's", async () => {
    const { core, files, coast, own, checked } = await started(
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

  // protects=each sentence of a one-cell box, and of a table with one column, is checked, marked and counted by itself, a wrong figure there is found, an ordinary table's row is still asked whole, and the Note made from the file keeps the results (#4967); fails_when=a box is passed over, asked as one row or left "not checked yet", or its results are lost or counted otherwise in the Note
  test.each(BOXES)("the sentences in a box are checked one by one, $language", async (given) => {
    const { core, files, coast, checked, asked } = await started((text) =>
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

  // protects=a check stored when a box's text was not read yet says its sentences are not checked, keeps the results it has, and the next Check reads only those sentences (#4967); fails_when=an old check shows a box as checked or as nothing to check, or checking again asks the whole file or leaves the box out
  test("a check stored before boxes were read goes on with them", async () => {
    const [given] = BOXES;
    if (!given) throw new Error("No file with a box.");
    const boxLines = [...given.box, ...given.steps];
    let before = true;
    const { core, files, coast, checked, press, asked } = await started((text) =>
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
    const { core, files, coast, checked, press, asked } = await started(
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

  // protects=a table row kept as the User's own view speaks for its other cells as any checked row does, until one of them is edited: then they ask for a check, with Check too (#4956); fails_when=keeping a row turns its other cells into sentences not checked, or an edit beside a kept result is never checked
  test("a row kept as the User's view covers its cells until one is edited", async () => {
    const { core, files, coast, checked, press, asked } = await started(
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
    const { core, files, checked } = await started((text) => verdictOf(text) ?? "not found");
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

  // protects=a Word file with tables, lists, notes, equations, tracked changes, comments or Chinese opens as a Note with no result lost and the file's own counts (#4956); fails_when=the check's Blocks and the Note's are paired wrongly, or a row, heading or left-out line counts otherwise in the Note
  test("real Word files keep every result", async () => {
    const { core, checked } = await started(
      (_text, n) => ["not found", "supported", "nothing to check", "contradicted"][n % 4] ?? "",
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
      expect(await countsOf(core, client, made.mind.id, folderId), path).toEqual(
        await countsOf(core, check, check.targetId, folderId),
      );
      results += resultsIn(check).length;
    }
    expect(results).toBeGreaterThan(100);
  }, 60_000);
});
