/**
 * What a checked workbook or deck keeps of its results when a new version of it is read (#4972):
 * the result of every line that reads as it did, with what it was checked with, and no other. The
 * User's AI is then asked about the rest alone.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import * as Y from "yjs";
import { type Core, DATABASE_FILE, MIND_CONTENT_FIELD, MIND_SETTINGS_FIELD } from "../../src/core";
import type { CoreAdapters, OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { carryChecks } from "../../src/core/answers/checks/carryChecks";
import { rowKeyOf } from "../../src/core/answers/checks/rowResults";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import { openDatabase } from "../../src/core/storage";
import { madeForFootnote } from "../../src/shared/footnoteChecks";
import { readMindCheck } from "../../src/shared/mindCheck";
import { readOtherwiseSince, readVerification } from "../../src/shared/verification";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { structured } from "../helpers/checkInConversation";
import { checkingModel } from "../helpers/checks";
import { NO_MODEL_FILES } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { type SheetBuilder, WorkbookBuilder } from "../helpers/financeWorkbooks";
import { buildPdf } from "../helpers/pdf";
import { type PlainSlide, plainDeck } from "../helpers/pptx";
import { recognizerFor } from "../helpers/scanChecks";
import { paragraph, run, table, wordFile } from "../helpers/word";

const SOURCE = "Kestrel 100. Heron 200. Dunlin 300. The harbour has 14 berths.";

/** The figure of a line, a row's own cell or a slide's; none for a heading. */
const figureOf = (text: string) => /\d[\d,]*/u.exec(text)?.[0];

let core: Core;
let folder: string;
let targetId = "";
let dataDir: string;
/** What the User's AI says of a line, where it isn't what the survey says. */
let verdictOf: (text: string) => "supported" | "contradicted" | undefined;
type RowsSaid = Record<string, unknown>;
/** What it says each row of words applies to, in the check's report of that number, from 0. */
let rowsSaid: RowsSaid | ((report: number) => RowsSaid) | undefined;
/** The lines each of its reports was about, in the last check. */
let parts: string[][];

const ownAi: OwnAiRunner = {
  installed: async () => true,
  purge: async () => true,
  choosesModes: () => true,
  status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
  run: async (request) => {
    request.started?.();
    const agent = await connectLegacyAgent(request.server);
    try {
      type Given = { task: string; sentences?: { n: number; text: string }[] };
      let given = structured<Given>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: targetId } }),
      );
      if (!given.sentences?.length) return { kind: "finished", reply: "Done." };
      const { passages } = structured<{ passages: { passageId: string }[] }>(
        await agent.callTool({ name: "search", arguments: { query: SOURCE } }),
      );
      const { citations } = structured<{ citations: { cite: string | null }[] }>(
        await agent.callTool({
          name: "cite",
          arguments: { citations: passages.map(({ passageId }) => ({ passageId, quote: SOURCE })) },
        }),
      );
      const cite = citations.find((each) => each.cite !== null)?.cite;
      while (given.sentences?.length) {
        const { task, sentences } = given;
        const rows = typeof rowsSaid === "function" ? rowsSaid(parts.length) : rowsSaid;
        parts.push(sentences.map(({ text }) => text));
        given = structured<Given>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: targetId,
              task,
              ...(rows && { rows }),
              results: sentences.map(({ n, text }) => {
                const said = verdictOf(text);
                if (said === "supported") return { n, verdict: said, cites: [cite] };
                const figure = said ? undefined : figureOf(text);
                if (!said && !figure) return { n, verdict: "nothing to check" };
                if (figure && SOURCE.includes(figure))
                  return { n, verdict: "supported", cites: [cite] };
                return {
                  n,
                  verdict: "contradicted",
                  cites: [cite],
                  explanation: "It says otherwise.",
                };
              }),
            },
          }),
        );
      }
      return { kind: "finished", reply: "Done." };
    } finally {
      await agent.close();
    }
  },
};

const fileNamed = async (name: string) => {
  const found = (await core.listDocuments()).find((each) => each.path === join(folder, name));
  if (!found) throw new Error(`No ${name}.`);
  return found;
};

/** The file's results as they show: each line's words with its state. */
async function resultsOf(name: string): Promise<string[]> {
  const { id } = await fileNamed(name);
  const { blocks } = await connectToFileCheck(core, id);
  return markedSentences(blocks).map(({ check }) => `${check.text}: ${check.state}`);
}

const wordsOf = (results: readonly string[]) => results.map((each) => each.split(": ")[0]);

/** Saves the file again, as its program does, and waits for what it keeps. */
async function save(name: string, contents: Buffer): Promise<void> {
  const before = await fileNamed(name);
  const kept = new Promise<void>((resolve) => {
    const off = core.on("checkDoc.changed", ({ of }) => {
      if (of.kind !== "file" || of.documentId !== before.id) return;
      off();
      resolve();
    });
  });
  await writeFile(join(folder, name), contents);
  await core.reconcileDocuments();
  await waitForProcessing(core, [before.id]);
  expect((await fileNamed(name)).contentHash).not.toBe(before.contentHash);
  // The file is open: its tab reads the check of the new version, which has none yet.
  await core.readCheckDoc({ kind: "file", documentId: before.id });
  await kept;
  await new Promise(setImmediate);
}

/** Saves a version that was checked before: its own check shows, and nothing is kept. */
async function putBack(name: string, contents: Buffer): Promise<void> {
  const { id } = await fileNamed(name);
  await writeFile(join(folder, name), contents);
  await core.reconcileDocuments();
  await waitForProcessing(core, [id]);
}

/** The file's checks as they are stored, removed ones left out. */
function storedChecks(): { version: string; bytes: number }[] {
  const db = openDatabase(join(dataDir, DATABASE_FILE));
  try {
    return db.all<{ version: string; bytes: number }>(
      `SELECT c.version, (SELECT coalesce(sum(length(u.data)), 0) FROM file_check_updates u
         WHERE u.check_id = c.id) AS bytes
       FROM file_checks c WHERE c.deleted_at IS NULL OR bytes > 0 ORDER BY c.rowid`,
    );
  } finally {
    db.close();
  }
}

async function check(name: string, again = false): Promise<string[]> {
  parts = [];
  const { id: documentId } = await fileNamed(name);
  const ended = new Promise<void>((resolve) => {
    const off = core.on("agents.ownCheck", () => {
      off();
      resolve();
    });
  });
  const started = await core.checkItem({ item: { kind: "file", documentId }, again });
  if (started.kind !== "own-ai") throw new Error(`Not checked: ${JSON.stringify(started)}`);
  targetId = started.targetId;
  await ended;
  return [...new Set(parts.flat())];
}

async function begin(name: string, contents: Buffer): Promise<void> {
  await writeSourceFile(folder, "Survey.md", SOURCE);
  await writeSourceFile(folder, name, contents);
  const { bound } = await core.addLinkedFolder(folder);
  await core.reconcileDocuments();
  await waitForProcessing(
    core,
    (await core.listDocuments()).map(({ id }) => id),
  );
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: bound ? [bound.folder.id] : [],
    propose: false,
  });
  await check(name);
}

describe("results a checked file keeps (#4972)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  beforeEach(async () => {
    verdictOf = () => undefined;
    rowsSaid = undefined;
    ({ core, dataDir } = await startAgentsCore(
      checkingModel({}),
      { ownAi },
      { modelSetUp: false },
    ));
    folder = await createSourceFolder();
  });

  /** A workbook of ferries with their trips; the last figure is not what the survey says. */
  const book = (change: (sheet: SheetBuilder) => void = () => {}, name = "Plan"): Buffer => {
    const made = new WorkbookBuilder();
    const sheet = made.sheet(name).text("A1", "Ferry").text("B1", "Trips");
    sheet.text("A2", "Kestrel").number("B2", 100);
    sheet.text("A3", "Heron").number("B3", 200);
    sheet.text("A4", "Dunlin").number("B4", 999);
    change(sheet);
    return made.xlsx();
  };
  const ALL = ["100", "200", "999"];
  const sections = (rows: readonly (string | readonly [string, number])[]): Buffer => {
    const made = new WorkbookBuilder();
    const sheet = made.sheet("Plan").text("A1", "Ferry").text("B1", "Trips");
    rows.forEach((row, at) => {
      if (typeof row === "string") sheet.text(`A${at + 2}`, row);
      else sheet.text(`A${at + 2}`, row[0]).number(`B${at + 2}`, row[1]);
    });
    return made.xlsx();
  };

  const ROWS: [string, number][] = [
    ["Kestrel", 100],
    ["Heron", 200],
    ["Dunlin", 999],
  ];
  /** Sheets laid out alike, each with its own rows. */
  const sheets = (rows: Record<string, readonly [string, number][]>): Buffer => {
    const made = new WorkbookBuilder();
    for (const [name, each] of Object.entries(rows)) {
      const sheet = made.sheet(name).text("A1", "Ferry").text("B1", "Trips");
      each.forEach(([ferry, trips], at) => {
        sheet.text(`A${at + 2}`, ferry).number(`B${at + 2}`, trips);
      });
    }
    return made.xlsx();
  };

  // protects=#4972: a new version of a checked workbook shows the result of each figure that reads the same, with its sheet, column, row and the labels above it, and the next check asks about the others alone; fails_when=an unchanged figure is asked about again, or a result stands on a figure that says something else now
  test.each<{ what: string; before?: Buffer; after: Buffer; kept: string[]; asked: string[] }>([
    {
      what: "an edited cell",
      after: book((sheet) => sheet.number("B3", 250)),
      kept: ["100", "999"],
      asked: ["250"],
    },
    {
      what: "a row inserted above",
      after: book((sheet) => {
        sheet.text("A2", "Puffin").number("B2", 300);
        sheet.text("A3", "Kestrel").number("B3", 100);
        sheet.text("A4", "Heron").number("B4", 200);
        sheet.text("A5", "Dunlin").number("B5", 999);
      }),
      kept: ALL,
      asked: ["300"],
    },
    {
      what: "a row inserted above, with words beside its figure",
      before: book((sheet) => {
        sheet.text("C1", "Pier").text("C2", "East").text("C3", "West").text("C4", "East");
      }),
      after: book((sheet) => {
        sheet.text("C1", "Pier").text("C2", "West").text("C3", "East").text("C4", "West");
        sheet.text("A2", "Puffin").number("B2", 300);
        sheet.text("A3", "Kestrel").number("B3", 100);
        sheet.text("A4", "Heron").number("B4", 200);
        sheet.text("A5", "Dunlin").number("B5", 999).text("C5", "East");
      }),
      kept: ALL,
      asked: ["300", "West"],
    },
    {
      what: "a row added below",
      after: book((sheet) => sheet.text("A5", "Puffin").number("B5", 300)),
      kept: ALL,
      asked: ["300"],
    },
    {
      what: "a renamed column",
      after: book((sheet) => sheet.text("B1", "Cars")),
      kept: [],
      asked: ["Plan", ...ALL],
    },
    {
      what: "a renamed row",
      after: book((sheet) => sheet.text("A2", "Tern")),
      kept: ["200", "999"],
      asked: ["100"],
    },
    {
      what: "a row moved to another sheet",
      before: sheets({ Plan: ROWS, Other: [["Tern", 14]] }),
      after: sheets({ Plan: ROWS.slice(0, 2), Other: [["Tern", 14], ...ROWS.slice(2)] }),
      kept: ["100", "200", "14"],
      asked: ["999"],
    },
    {
      what: "a row moved under another section",
      before: sections(["East", ["Kestrel", 100], ["Heron", 200], "West", ["Dunlin", 999]]),
      after: sections(["East", ["Heron", 200], "West", ["Kestrel", 100], ["Dunlin", 999]]),
      kept: ["200", "999"],
      asked: ["100"],
    },
    {
      what: "a section put in above",
      before: sections(["East", ["Kestrel", 100], ["Heron", 200], "West", ["Dunlin", 999]]),
      after: sections([
        "North",
        ["Puffin", 300],
        "East",
        ["Kestrel", 100],
        ["Heron", 200],
        "West",
        ["Dunlin", 999],
      ]),
      kept: [],
      asked: ["Plan", "North", "300", "East", "100", "200", "West", "999"],
    },
    {
      what: "a row that may state a unit put in above",
      after: book((sheet) => {
        sheet.text("A2", "Trips in thousands").text("B2", "");
        sheet.text("A3", "Kestrel").number("B3", 100);
        sheet.text("A4", "Heron").number("B4", 200);
        sheet.text("A5", "Dunlin").number("B5", 999);
      }),
      kept: [],
      asked: ["Plan", "Trips in thousands", ...ALL],
    },
    {
      what: "a renamed sheet",
      after: book(undefined, "Forecast"),
      kept: [],
      asked: ["Forecast", ...ALL],
    },
    {
      what: "a unit line added",
      after: book((sheet) => sheet.text("C1", "(thousands)")),
      kept: [],
      asked: ["Plan", ...ALL],
    },
    {
      what: "a formula whose result another cell changed",
      before: book((sheet) => sheet.text("A5", "All").formula("B5", "SUM(B2:B4)", 1299)),
      after: book((sheet) =>
        sheet.number("B2", 300).text("A5", "All").formula("B5", "SUM(B2:B4)", 1499),
      ),
      kept: ["200", "999"],
      asked: ["300"],
    },
    {
      what: "a row that reads the same twice, one of them gone",
      before: book((sheet) => sheet.text("A5", "Heron").number("B5", 200)),
      after: book(),
      kept: ALL,
      asked: [],
    },
    {
      what: "a save without a change",
      after: book((sheet) => sheet.text("A9", "")),
      kept: ALL,
      asked: [],
    },
  ])(
    "a workbook: $what",
    async ({ before = book(), after, kept, asked }) => {
      await begin("Plan.xlsx", before);
      await save("Plan.xlsx", after);
      expect(wordsOf(await resultsOf("Plan.xlsx"))).toEqual(kept);
      expect(await check("Plan.xlsx")).toEqual(asked);
    },
    60_000,
  );

  const EAST = "Kestrel leaves from the east pier.";
  const TWICE = "Heron is counted both ways.";
  const ONCE = "Heron is counted one way.";
  const noted = (east: string, heron: string, last?: string): Buffer =>
    sections([
      east,
      ["Kestrel", 100],
      heron,
      ["Heron", 200],
      ["Dunlin", 999],
      ...(last ? [last] : []),
    ]);

  // protects=#5002: one sentence changed on a sheet asks again about the figures its check said it applies to, and no others, version after version; fails_when=the whole sheet is asked about again, or a figure keeps a result read by words that changed or that no answer was given for
  test.each<{ what: string; said?: Record<string, unknown>; kept: string[]; asked: string[] }>([
    {
      what: "said to apply to one row",
      said: { "Plan!2": ["Plan!3"], "Plan!4": ["Plan!5"] },
      kept: ["100", "999"],
      asked: ["Plan", ONCE, "200"],
    },
    {
      what: "said to apply to its whole sheet",
      said: { "Plan!2": ["Plan!3"], "Plan!4": "all" },
      kept: [],
      asked: ["Plan", EAST, "100", ONCE, "200", "999"],
    },
    {
      what: "that no answer was given for",
      said: { "Plan!2": ["Plan!3"] },
      kept: [],
      asked: ["Plan", EAST, "100", ONCE, "200", "999"],
    },
  ])(
    "a workbook: a sentence changed, $what",
    async ({ said, kept, asked }) => {
      rowsSaid = said;
      await begin("Plan.xlsx", noted(EAST, TWICE));
      await save("Plan.xlsx", noted(EAST, ONCE));
      expect(wordsOf(await resultsOf("Plan.xlsx"))).toEqual(kept);
      expect(await check("Plan.xlsx")).toEqual(asked);
    },
    60_000,
  );

  const WIDE = "All figures on this sheet are in thousands.";
  const NARROW = { "Plan!2": ["Plan!3"], "Plan!4": ["Plan!5"] };

  // protects=#5002: a sentence whose new words apply to more figures than its old ones has those figures read again with it, in the same press; fails_when=a figure keeps a result read without a sentence the AI has just said applies to it, or one the new words don't reach is asked about
  test.each<{ what: string; said: RowsSaid; more: string[] }>([
    {
      what: "to the whole sheet",
      said: { ...NARROW, "Plan!4": "all" },
      more: [EAST, "100", "999"],
    },
    { what: "to one row more", said: { ...NARROW, "Plan!4": ["Plan!5", "Plan!6"] }, more: ["999"] },
    {
      what: "to nobody knows which, no answer given",
      said: { "Plan!2": ["Plan!3"] },
      more: [EAST, "100", "999"],
    },
    {
      what: "to nobody knows which, the answer unreadable",
      said: { ...NARROW, "Plan!4": ["Heron"] },
      more: [EAST, "100", "999"],
    },
    { what: "to the same row", said: NARROW, more: [] },
  ])(
    "a workbook: a sentence's new words apply $what",
    async ({ said, more }) => {
      rowsSaid = NARROW;
      await begin("Plan.xlsx", noted(EAST, TWICE));
      await save("Plan.xlsx", noted(EAST, WIDE));
      expect(wordsOf(await resultsOf("Plan.xlsx"))).toEqual(["100", "999"]);
      rowsSaid = said;
      await check("Plan.xlsx");
      expect(parts).toEqual([["Plan", WIDE, "200"], ...(more.length > 0 ? [more] : [])]);
      expect(await check("Plan.xlsx")).toEqual([]);
      expect(wordsOf(await resultsOf("Plan.xlsx"))).toEqual(["100", "200", "999"]);
    },
    60_000,
  );

  // protects=#5002: a check in several parts goes by every answer about a sentence that changed, and by none about one that didn't; fails_when=another answer about an unchanged sentence asks figures again, a later part's answer about the changed one is passed over, or the check never ends
  test("a workbook: a later part of the check answers otherwise", async () => {
    const more = Array.from({ length: 60 }, (_, at): [string, number] => [
      `Ferry ${at}`,
      4000 + at,
    ]);
    const long = (heron: string) =>
      sections([EAST, ["Kestrel", 100], heron, ["Heron", 200], ["Dunlin", 999], ...more]);
    rowsSaid = NARROW;
    await begin("Plan.xlsx", noted(EAST, TWICE));
    await save("Plan.xlsx", long(WIDE));
    rowsSaid = (report) => (report === 0 ? NARROW : { "Plan!2": "all", "Plan!4": "all" });
    await check("Plan.xlsx");
    expect(parts.length).toBeGreaterThan(2);
    const counts = Map.groupBy(parts.flat(), (text) => text);
    expect([...counts.values()].every(({ length }) => length === 1)).toBe(true);
    expect(parts.flat()).toEqual(expect.arrayContaining(["100", "200", "999"]));
    expect(await check("Plan.xlsx")).toEqual([]);
  }, 60_000);

  // protects=#5002: a result kept by the rows it was read by still knows them in the version after; fails_when=the second edited sentence asks about the whole sheet, or a row of words put in is taken to say nothing of the figures
  test("a workbook: a sentence changed in each of two versions, then one added", async () => {
    rowsSaid = { "Plan!2": ["Plan!3"], "Plan!4": ["Plan!5"] };
    await begin("Plan.xlsx", noted(EAST, TWICE));
    await save("Plan.xlsx", noted(EAST, ONCE));
    await save("Plan.xlsx", noted("Kestrel leaves from the west pier.", ONCE));
    expect(wordsOf(await resultsOf("Plan.xlsx"))).toEqual(["999"]);
    await save("Plan.xlsx", noted("Kestrel leaves from the west pier.", ONCE, "In thousands."));
    expect(await resultsOf("Plan.xlsx")).toEqual([]);
  }, 60_000);

  const trips: PlainSlide = {
    title: "Trips",
    lines: ["Kestrel made 100 trips.", "Heron made 200 trips."],
  };
  const harbour: PlainSlide = { title: "Harbour", lines: ["The harbour has 99 berths."] };
  const [KESTREL, HERON, BERTHS] = [...(trips.lines ?? []), ...(harbour.lines ?? [])] as [
    string,
    string,
    string,
  ];

  // protects=#4972: a new version of a checked deck shows the results of each slide that reads the same, wherever it stands now, and the next check asks about the others alone; fails_when=an unchanged slide is asked about again, or a line takes a result to a slide that says something else
  test.each<{ what: string; after: PlainSlide[]; kept: string[]; asked: string[] }>([
    {
      what: "an edited line",
      after: [{ ...trips, lines: [KESTREL, "Heron made 300 trips."] }, harbour],
      kept: [BERTHS],
      asked: ["Trips", KESTREL, "Heron made 300 trips."],
    },
    {
      what: "a line moved to another slide",
      after: [
        { ...trips, lines: [HERON] },
        { ...harbour, lines: [BERTHS, KESTREL] },
      ],
      kept: [],
      asked: ["Trips", HERON, "Harbour", BERTHS, KESTREL],
    },
    {
      what: "a slide added above and the others swapped",
      after: [{ title: "Ferries", lines: ["Dunlin made 300 trips."] }, harbour, trips],
      kept: [BERTHS, KESTREL, HERON],
      asked: ["Ferries", "Dunlin made 300 trips."],
    },
    {
      what: "a renamed title",
      after: [{ ...trips, title: "Crossings" }, harbour],
      kept: [BERTHS],
      asked: ["Crossings", KESTREL, HERON],
    },
    {
      what: "speaker notes added",
      after: [trips, { ...harbour, notes: ["Said twice."] }],
      kept: [KESTREL, HERON],
      asked: ["Harbour", BERTHS, "Said twice."],
    },
    {
      what: "a slide copied",
      after: [trips, harbour, harbour],
      kept: [KESTREL, HERON, BERTHS],
      asked: [BERTHS],
    },
  ])(
    "a deck: $what",
    async ({ after, kept, asked }) => {
      await begin("Deck.pptx", plainDeck([trips, harbour]));
      await save("Deck.pptx", plainDeck(after));
      expect(wordsOf(await resultsOf("Deck.pptx"))).toEqual(kept);
      expect(await check("Deck.pptx")).toEqual(asked);
    },
    60_000,
  );

  // protects=#4972: a kept result is still read against its Documents, so one that changed since is asked about again; fails_when=a new version of the file makes an outdated result look current
  test("a source that changed since asks for its results again", async () => {
    await begin("Plan.xlsx", book());
    await writeFile(join(folder, "Survey.md"), `${SOURCE} The survey was made in May.`);
    await core.reconcileDocuments();
    await waitForProcessing(core, [(await fileNamed("Survey.md")).id]);
    await save(
      "Plan.xlsx",
      book((sheet) => sheet.number("B3", 250)),
    );
    expect(await resultsOf("Plan.xlsx")).toEqual(["100: supported", "999: contradicted"]);
    expect(await check("Plan.xlsx")).toEqual(["100", "250", "999"]);
  }, 60_000);

  // protects=#4972: a result read from a Document that is gone is asked about again, whatever the file kept; fails_when=an edit of the file makes a result look current whose source is gone
  test("a source removed since asks for its results again", async () => {
    await begin("Plan.xlsx", book());
    await writeSourceFile(folder, "Copy.md", `${SOURCE} A copy.`);
    await core.reconcileDocuments();
    await waitForProcessing(core, [(await fileNamed("Copy.md")).id]);
    await core.deleteDocument((await fileNamed("Survey.md")).id);
    await save(
      "Plan.xlsx",
      book((sheet) => sheet.number("B3", 250)),
    );
    expect(await check("Plan.xlsx")).toEqual(["100", "250", "999"]);
  }, 60_000);

  // protects=#4972: a Word file's paragraphs keep their results as a workbook's figures do, wherever a new one pushes them; fails_when=an edit in Word loses every result, or a changed paragraph keeps its own
  test("a Word file saved with one paragraph changed and one added keeps the others' results", async () => {
    const page = (...lines: string[]) =>
      wordFile({ body: lines.map((each) => paragraph(each)).join("") });
    await begin("Plan.docx", page("Kestrel ran 100 trips.", "Heron ran 200.", "Dunlin ran 999."));
    await save(
      "Plan.docx",
      page("Plover ran 14.", "Kestrel ran 100 trips.", "Heron ran 250.", "Dunlin ran 999."),
    );
    expect(await resultsOf("Plan.docx")).toEqual([
      "Kestrel ran 100 trips.: supported",
      "Dunlin ran 999.: contradicted",
    ]);
    expect(await check("Plan.docx")).toEqual(["Plover ran 14.", "Heron ran 250."]);
  }, 60_000);

  // protects=#2994: a total's result, which stands on the rows above it, isn't kept once one of them changed; fails_when=a total that no longer adds up keeps "supported" because its own line reads the same
  test("a total is asked about again once a row above it changed", async () => {
    const page = (heron: string) =>
      wordFile({
        body: table([
          ["Ferry", "Trips"],
          ["Kestrel", "100"],
          ["Heron", heron],
          ["Total", "300"],
        ]),
      });
    await begin("Plan.docx", page("200"));
    await save("Plan.docx", page("250"));
    expect(await check("Plan.docx")).toEqual(["Heron — 250", "Total — 300"]);
  }, 60_000);

  test("rows below unmarked leading rows are asked about again once a leading row changes", async () => {
    const twoHeadings = (term: string) =>
      wordFile({
        body: table([
          ["Loan", "Principal", "Interest"],
          ["Facility", term, "Long term"],
          ["Kestrel", "100", "200"],
          ["Heron", "200", "300"],
        ]),
      });
    await begin("Plan.docx", twoHeadings("Short term"));
    expect((await stateOf("Plan.docx"))[0]).toBe("checked");
    await save("Plan.docx", twoHeadings("Medium term"));
    expect((await stateOf("Plan.docx"))[0]).toBe("partly");
    expect(await check("Plan.docx")).toEqual([
      "Facility — Medium term; Long term",
      "Kestrel — 100; 200",
      "Heron — 200; 300",
    ]);

    const tenorHeadings = (tenor: string) =>
      wordFile({
        body: table([
          ["Tenor", tenor, "12 m"],
          ["Kestrel", "100", "200"],
          ["Heron", "200", "300"],
        ]),
      });
    await save("Plan.docx", tenorHeadings("3 m"));
    await check("Plan.docx");
    expect((await stateOf("Plan.docx"))[0]).toBe("checked");
    await save("Plan.docx", tenorHeadings("6 m"));
    expect((await stateOf("Plan.docx"))[0]).toBe("partly");
    expect(await check("Plan.docx")).toEqual([
      "Tenor — 6 m; 12 m",
      "Kestrel — 100; 200",
      "Heron — 200; 300",
    ]);
  }, 60_000);

  /** One row of All: whether the file counts as checked, and how many of its results need a look. */
  const stateOf = async (name: string) => {
    const { id: documentId } = await fileNamed(name);
    const [state] = await core.checkStates([{ kind: "file", documentId }]);
    return [state?.partly ? "partly" : state?.kind, state?.look];
  };
  const word = (...rows: [string, number][]) =>
    wordFile({
      body: [
        paragraph("Ferries"),
        ...rows.map(([ferry, n]) => paragraph(`${ferry} ran ${n}.`)),
      ].join(""),
    });
  const deck = (...rows: [string, number][]) =>
    plainDeck([
      { title: "Ferries" },
      ...rows.map(([ferry, n]) => ({ lines: [`${ferry} ran ${n}.`] })),
    ]);

  // protects=#4972: a version with a line its kept results say nothing of isn't called checked, and is again once that line has its result; fails_when=All and Versions say Checked of words nobody checked, or go on saying a checked file isn't
  test.each([
    ["Plan.docx", word],
    ["Plan.pptx", deck],
    ["Plan.xlsx", (...rows: [string, number][]) => sheets({ Plan: rows })],
  ])(
    "%s isn't called checked while a line of its new version is left",
    async (name, file) => {
      await begin(name, file(["Kestrel", 100], ["Heron", 200], ["Dunlin", 300]));
      expect(await stateOf(name)).toEqual(["checked", 0]);
      await save(name, file(["Kestrel", 100], ["Heron", 250], ["Dunlin", 300]));
      expect((await resultsOf(name)).length).toBe(2);
      expect(await stateOf(name)).toEqual(["partly", 0]);
      expect((await check(name)).length).toBe(1);
      expect(await stateOf(name)).toEqual(["checked", 1]);
      await save(name, file(["Kestrel", 100], ["Heron", 14], ["Dunlin", 300]));
      expect(await stateOf(name)).toEqual(["partly", 0]);
      expect((await check(name)).length).toBe(1);
      expect(await stateOf(name)).toEqual(["checked", 0]);
    },
    60_000,
  );

  // protects=#4972: a heading under a changed line and a table's row of names stay left out, so that a new version asks for what changed alone; fails_when=the card counts headings or column names as not checked yet
  test("headings and a table's names aren't asked about again when a line near them changes", async () => {
    const heading = (words: string) => paragraph(words, { style: "Heading1" });
    const rows = [
      ["Station", "Build cost"],
      ["Mill Lane", "200"],
      ["Railway", "100"],
    ];
    const page = (trips: string, riders: string) =>
      wordFile({
        body: [
          heading("Trips"),
          paragraph(trips),
          heading("Riders"),
          paragraph(riders),
          paragraph("Heron ran 200."),
          table(rows),
        ].join(""),
      });
    await begin("Plan.docx", page("Kestrel ran 250.", "Dunlin ran 999."));
    await save("Plan.docx", page("Kestrel ran 100.", "Dunlin ran 300."));
    const { id } = await fileNamed("Plan.docx");
    const { doc, blocks } = await connectToFileCheck(core, id);
    const run = readMindCheck(doc.getMap(MIND_SETTINGS_FIELD));
    expect(run?.unchecked).toHaveLength(2);
    let name: unknown = blocks.toArray().at(-1);
    while (name instanceof Y.XmlElement && name.nodeName !== "paragraph") name = name.get(0);
    expect(run?.skipped).toContain(name instanceof Y.XmlElement && rowKeyOf(name));
    expect(await check("Plan.docx")).toEqual(["Kestrel ran 100.", "Dunlin ran 300."]);
  }, 60_000);

  // protects=#4978: a footnote keeps its result when the body is edited, still as the footnote's own and not its paragraph's; fails_when=an edit of the body has every footnote asked again, or its result comes back on the sentence it is noted on
  test("a footnote keeps its result when the body of its Word file is edited", async () => {
    const noted = `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="2"/></w:r>`;
    const page = (last: string) =>
      wordFile({
        body: paragraph(`${run("Kestrel ran 100 trips.")}${noted}`) + paragraph(last),
        footnotes: `<w:footnote w:id="2">${paragraph("Heron ran 999 trips.")}</w:footnote>`,
      });
    const results = async () => {
      const { blocks } = await connectToFileCheck(core, (await fileNamed("Plan.docx")).id);
      return markedSentences(blocks).map(({ check }) => [
        check.text.replace("\uFFFC", ""),
        check.state,
        madeForFootnote(check),
      ]);
    };
    await begin("Plan.docx", page("Dunlin ran 300."));
    await save("Plan.docx", page("Dunlin ran 14."));
    expect(await results()).toEqual([
      ["Kestrel ran 100 trips.", "supported", false],
      ["Heron ran 999 trips.", "contradicted", true],
    ]);
    expect(await check("Plan.docx")).toEqual(["Dunlin ran 14."]);
  }, 60_000);

  // protects=#4972: a check pressed at once on a new version keeps what a look at the file would, and a later look puts no older result over one the new version has; fails_when=the press asks about every line, or an edit's new result is replaced
  test("a check pressed at once asks about the rest alone", async () => {
    await begin("Plan.xlsx", book());
    const { id } = await fileNamed("Plan.xlsx");
    await writeFile(
      join(folder, "Plan.xlsx"),
      book((sheet) => sheet.number("B4", 300)),
    );
    await core.reconcileDocuments();
    await waitForProcessing(core, [id]);
    expect(await check("Plan.xlsx")).toEqual(["300"]);
    await core.readCheckDoc({ kind: "file", documentId: id });
    expect(await resultsOf("Plan.xlsx")).toEqual([
      "100: supported",
      "200: supported",
      "300: supported",
    ]);
  }, 60_000);

  // protects=#4972: a new version takes the newest results the file has, whichever version they were checked on; fails_when=a result kept earlier is put over one the User's AI gave since
  test("a version put back and checked again gives the next one its results", async () => {
    const first = sheets({ Plan: ROWS });
    await begin("Plan.xlsx", first);
    await save("Plan.xlsx", sheets({ Plan: [...ROWS.slice(0, 2), ["Dunlin", 998]] }));
    expect(await resultsOf("Plan.xlsx")).toEqual(["100: supported", "200: supported"]);
    await putBack("Plan.xlsx", first);
    verdictOf = (text) => (text === "200" ? "contradicted" : undefined);
    await check("Plan.xlsx", true);
    verdictOf = () => undefined;
    await save("Plan.xlsx", sheets({ Plan: [["Kestrel", 101], ...ROWS.slice(1)] }));
    expect(await resultsOf("Plan.xlsx")).toEqual(["200: contradicted", "999: contradicted"]);
    expect(await check("Plan.xlsx")).toEqual(["101"]);
  }, 60_000);

  const wordPage = (...lines: string[]) =>
    wordFile({
      body: lines
        .map((each) =>
          each.startsWith("# ") ? paragraph(each.slice(2), { style: "Heading1" }) : paragraph(each),
        )
        .join(""),
    });

  // protects=#4972: a line found to make no claim is asked about again once what it is read with changes, as a result is; fails_when=a line that says something else now, by its slide, its heading or the line above it, stays left out unasked
  test.each<{ what: string; name: string; before: Buffer; after: Buffer; asked: string[] }>([
    {
      what: "a slide's title",
      name: "Deck.pptx",
      before: plainDeck([
        { title: "Notes", lines: ["It rose sharply.", "Kestrel made 100 trips."] },
      ]),
      after: plainDeck([
        {
          title: "Trips rose from 100 to 200",
          lines: ["It rose sharply.", "Kestrel made 100 trips."],
        },
      ]),
      asked: ["Trips rose from 100 to 200", "It rose sharply.", "Kestrel made 100 trips."],
    },
    {
      what: "the sentence before it",
      name: "Plan.docx",
      before: wordPage("Kestrel ran 100 trips. That is half the figure above."),
      after: wordPage("Kestrel ran 300 trips. That is half the figure above."),
      asked: ["Kestrel ran 300 trips.", "That is half the figure above."],
    },
    {
      what: "the paragraph above it",
      name: "Plan.docx",
      before: wordPage("Kestrel ran 100 trips.", "That is half the figure above.", "A quiet year."),
      after: wordPage("Kestrel ran 300 trips.", "That is half the figure above.", "A quiet year."),
      asked: ["Kestrel ran 300 trips.", "That is half the figure above."],
    },
    {
      what: "the heading of one of two that say the same",
      name: "Plan.docx",
      before: wordPage("# 2024", "It rose.", "# 2025", "It rose.", "A quiet year."),
      after: wordPage("# 2024", "It rose.", "# 2026", "It rose.", "A quiet year."),
      asked: ["It rose.", "2026", "A quiet year."],
    },
  ])(
    "a line left out, and $what changed",
    async ({ name, before, after, asked }) => {
      await begin(name, before);
      await save(name, after);
      expect(await check(name)).toEqual(asked);
    },
    60_000,
  );

  const TWINS: [string, number][] = [
    ["Heron", 200],
    ["Kestrel", 100],
    ["Heron", 200],
  ];
  // protects=#4972: of rows that read the same with different results, none takes another's once one of them is gone or moved; fails_when=the row left over shows the result of the one deleted
  test.each<{
    what: string;
    before: [string, number][];
    after: [string, number][];
    kept: string[];
  }>([
    {
      what: "the first gone",
      before: TWINS,
      after: TWINS.slice(1),
      kept: ["100: supported"],
    },
    {
      what: "the first gone, right above the other",
      before: [["Heron", 200], ...ROWS.slice(1, 2), ["Kestrel", 100]],
      after: [
        ["Heron", 200],
        ["Kestrel", 100],
      ],
      kept: ["100: supported"],
    },
    {
      what: "both where they were",
      before: TWINS,
      after: [
        ["Heron", 200],
        ["Kestrel", 101],
        ["Heron", 200],
      ],
      kept: ["200: contradicted", "200: supported"],
    },
  ])(
    "two rows that read the same, $what",
    async ({ before, after, kept }) => {
      let heard = 0;
      verdictOf = (text) => {
        if (text !== "200") return undefined;
        // The quote gives 200 too, so the first is asked again and says the same.
        return [0, 2].includes(heard++) ? "contradicted" : "supported";
      };
      await begin("Plan.xlsx", sheets({ Plan: before }));
      expect((await resultsOf("Plan.xlsx")).filter((each) => each.startsWith("200"))).toEqual([
        "200: contradicted",
        "200: supported",
      ]);
      await save("Plan.xlsx", sheets({ Plan: after }));
      expect(await resultsOf("Plan.xlsx")).toEqual(kept);
    },
    60_000,
  );

  // protects=#4972: of the checks a look at an edited file makes, only the newest version's is stored, beside each the User ran; fails_when=every save of a large sheet adds a whole check to the disk, or one the User ran is removed
  test("a file edited many times stores one check more than the User ran", async () => {
    const version = (trips: number) =>
      sheets({
        Plan: [
          ["Kestrel", 100],
          ["Heron", trips],
        ],
      });
    await begin("Plan.xlsx", version(200));
    const [ran] = storedChecks();
    for (const trips of [201, 202, 203]) await save("Plan.xlsx", version(trips));
    const now = (await fileNamed("Plan.xlsx")).contentHash;
    expect(storedChecks()).toEqual([ran, { version: now, bytes: expect.any(Number) }]);
    expect(await resultsOf("Plan.xlsx")).toEqual(["100: supported"]);

    expect(await check("Plan.xlsx")).toEqual(["203"]);
    await save("Plan.xlsx", version(204));
    await save("Plan.xlsx", version(205));
    expect(storedChecks().map(({ version }) => version)).toEqual([
      ran?.version,
      now,
      (await fileNamed("Plan.xlsx")).contentHash,
    ]);
    expect(await resultsOf("Plan.xlsx")).toEqual(["100: supported"]);
  }, 60_000);

  // protects=#4972: a version with nothing left to ask still counts as checked by the User once they press Check on it; fails_when=the check they pressed is removed when the file changes again
  test("a kept check the User pressed Check on stays", async () => {
    await begin("Plan.xlsx", sheets({ Plan: ROWS }));
    await save("Plan.xlsx", sheets({ Plan: ROWS.slice(0, 2) }));
    const pressed = (await fileNamed("Plan.xlsx")).contentHash;
    expect(await check("Plan.xlsx")).toEqual([]);
    await save("Plan.xlsx", sheets({ Plan: ROWS.slice(0, 1) }));
    expect(storedChecks().map(({ version }) => version)).toContain(pressed);
  }, 60_000);

  // protects=#4972: a line that has a result keeps its own, also where an older one would reach it by how its row reads; fails_when=results carried from an earlier version replace newer ones
  test("a line's own result is never replaced by a carried one", async () => {
    await begin("Plan.xlsx", sheets({ Plan: ROWS }));
    const { id } = await fileNamed("Plan.xlsx");
    const older = await connectToFileCheck(core, id);
    verdictOf = (text) => (text === "200" ? "contradicted" : undefined);
    await save("Plan.xlsx", sheets({ Plan: [["Puffin", 300], ...ROWS] }));
    await check("Plan.xlsx", true);
    const newer = await connectToFileCheck(core, id);
    const docs = new Map([older, newer].map((each) => [each.targetId, each.doc]));
    const docOf = (target: string) => {
      const doc = docs.get(target);
      if (!doc) throw new Error(`No ${target}.`);
      return doc;
    };
    const read = <T>(target: string, look: (blocks: Y.XmlFragment) => T) =>
      look(docOf(target).getXmlFragment(MIND_CONTENT_FIELD));
    const readSettings = <T>(target: string, look: (settings: Y.Map<unknown>) => T) =>
      look(docOf(target).getMap(MIND_SETTINGS_FIELD));
    const states = () => markedSentences(newer.blocks).map(({ check }) => check.state);
    const own = states();
    expect(own).toEqual(["supported", "supported", "contradicted", "contradicted"]);
    carryChecks(
      {
        content: { read, edit: read, readSettings, editSettings: readSettings },
        now: () => new Date(),
      },
      older.targetId,
      newer.targetId,
    );
    expect(states()).toEqual(own);
  }, 60_000);

  // protects=#4972: a file changed again while a version is looked at keeps results on the newest alone; fails_when=a look at a version the Library no longer holds makes it a check
  test("a version that is no longer the file's keeps nothing", async () => {
    await begin("Plan.xlsx", sheets({ Plan: ROWS }));
    const { id } = await fileNamed("Plan.xlsx");
    const version = async (trips: number) => {
      await putBack(
        "Plan.xlsx",
        sheets({
          Plan: [
            ["Kestrel", 100],
            ["Heron", trips],
          ],
        }),
      );
      return (await fileNamed("Plan.xlsx")).contentHash;
    };
    const passed = await version(201);
    await version(202);
    const item = { kind: "file", documentId: id, contentHash: passed } as const;
    expect(await core.readCheckDoc(item)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await core.readCheckDoc(item)).toBeNull();
    expect(storedChecks()).toHaveLength(1);
  }, 60_000);

  // protects=#4972: a file never checked has no check until the User asks for one; fails_when=looking at a file makes its check
  test("a file never checked gets no check from a look at it", async () => {
    const [plan] = await addAndProcess(core, [await writeSourceFile(folder, "Plan.xlsx", book())]);
    const item = { kind: "file", documentId: plan?.id ?? "" } as const;
    expect(await core.readCheckDoc(item)).toBeNull();
    await new Promise(setImmediate);
    expect(await core.readCheckDoc(item)).toBeNull();
  }, 60_000);

  // protects=#5002: after a check of a next version, what it fixed of the one checked before is counted, a version nobody checked in between left out; fails_when=results only kept count as a check, or a line the sources don't support is fixed
  test("a checked version says what it fixed of the one checked before", async () => {
    await begin("Plan.xlsx", sheets({ Plan: [...ROWS.slice(0, 2), ["Dunlin", 999], ["Teal", 7]] }));
    const { id } = await fileNamed("Plan.xlsx");
    const item = { kind: "file", documentId: id } as const;
    expect(await core.fixedSince(item)).toBeNull();
    await save("Plan.xlsx", sheets({ Plan: [...ROWS.slice(0, 2), ["Dunlin", 998], ["Teal", 7]] }));
    expect(await core.fixedSince(item)).toBeNull();
    await save("Plan.xlsx", sheets({ Plan: [...ROWS.slice(0, 2), ["Dunlin", 300], ["Teal", 7]] }));
    await check("Plan.xlsx");
    expect(await core.fixedSince(item)).toEqual({ fixed: 1, removed: 0, added: 0, of: 2 });
    await save("Plan.xlsx", sheets({ Plan: [...ROWS.slice(0, 2), ["Dunlin", 300]] }));
    await check("Plan.xlsx");
    expect(await core.fixedSince(item)).toEqual({ fixed: 0, removed: 1, added: 0, of: 1 });
  }, 60_000);

  // protects=#5002: a Word file's sentences and table rows, and a deck's lines, are followed too; fails_when=only a sheet's cells say what was fixed
  test.each([
    {
      name: "Report.docx",
      before: wordFile({
        body:
          paragraph("Kestrel made 100 trips.") +
          paragraph("Heron made 250 trips.") +
          table([
            ["Ferry", "Trips"],
            ["Dunlin", "999"],
            ["Kestrel", "100"],
          ]) +
          paragraph("Dunlin made 77 trips in all."),
      }),
      after: wordFile({
        body:
          paragraph("Kestrel made 100 trips.") +
          paragraph("Heron made 200 trips.") +
          table([
            ["Ferry", "Trips"],
            ["Dunlin", "300"],
            ["Kestrel", "100"],
          ]),
      }),
      since: { fixed: 2, removed: 1, added: 0, of: 3 },
    },
    {
      name: "Deck.pptx",
      before: plainDeck([
        { title: "Ferries", lines: ["Kestrel made 100 trips.", "Heron made 250 trips."] },
        { title: "Birds", lines: ["Dunlin made 999 trips."] },
      ]),
      after: plainDeck([
        { title: "Ferries", lines: ["Kestrel made 100 trips.", "Heron made 200 trips."] },
        { title: "Birds", lines: ["Dunlin made 998 trips."] },
      ]),
      since: { fixed: 1, removed: 0, added: 0, of: 2 },
    },
  ])(
    "$name says what it fixed",
    async ({ name, before, after, since }) => {
      await begin(name, before);
      await save(name, after);
      await check(name);
      const { id } = await fileNamed(name);
      expect(await core.fixedSince({ kind: "file", documentId: id })).toEqual(since);
    },
    60_000,
  );

  /**
   * The file as a later IncarnaMind reads it: the same version, whose words read otherwise since
   * it is read again as the app starts.
   */
  async function readBetter(
    name: string,
    contents: Buffer,
    adapters: Partial<CoreAdapters> = {},
  ): Promise<string> {
    const { id, contentHash: before } = await fileNamed(name);
    await core.close();
    const path = join(folder, name);
    await writeFile(path, contents);
    const contentHash = createHash("sha256").update(contents).digest("hex");
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run(
        `UPDATE documents SET processing_version = 30, content_hash = ?, size = ?, file_mtime_ms = ?
         WHERE id = ?`,
        [contentHash, contents.byteLength, (await stat(path)).mtimeMs, id],
      );
      for (const table of ["passages", "document_pages"])
        db.run(`UPDATE ${table} SET content_hash = ? WHERE content_hash = ?`, [
          contentHash,
          before,
        ]);
      db.run("UPDATE file_checks SET version = replace(version, ?, ?)", [before, contentHash]);
      db.run(
        `UPDATE document_pages SET label = json_set(label, '$.scan.reader', 'PP-OCRv5 mobile/2')
         WHERE json_extract(label, '$.scan') IS NOT NULL`,
      );
    } finally {
      db.close();
    }
    ({ core } = await startAgentsCore(
      checkingModel({}),
      { ownAi, ...adapters },
      { modelSetUp: false, dataDir },
    ));
    await waitForProcessing(core, [id]);
    const { targetId: shown } = (await core.readCheckDoc({ kind: "file", documentId: id })) ?? {};
    expect((await fileNamed(name)).contentHash).toBe(contentHash);
    await vi.waitFor(async () => {
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        const read = db.get<{ at: string }>(
          "SELECT MAX(updated_at) AS at FROM document_pages WHERE document_id = ? AND deleted_at IS NULL",
          [id],
        );
        const made = db.get<{ at: string }>(
          "SELECT created_at AS at FROM file_checks WHERE version = ? AND deleted_at IS NULL",
          [contentHash],
        );
        expect(read && made && made.at >= read.at).toBe(true);
      } finally {
        db.close();
      }
    });
    return shown ?? "";
  }

  const shownIn = async (name: string) => {
    const { id } = await fileNamed(name);
    const { blocks, doc } = await connectToFileCheck(core, id);
    return {
      ids: markedSentences(blocks).map(({ check }) => check.id),
      readOtherwise: readOtherwiseSince(
        readVerification(doc.getMap(MIND_SETTINGS_FIELD)),
        readMindCheck(doc.getMap(MIND_SETTINGS_FIELD)),
      ),
    };
  };

  // protects=#5047: a file read better keeps the result of each line that reads the same, under the same check, and says how many that needed a look read otherwise; fails_when=a result shows on other words, a line that reads the same is asked about again, or a contradiction is gone without a word
  test.each([
    ["Plan.docx", word],
    ["Plan.pptx", deck],
    ["Plan.xlsx", (...rows: [string, number][]) => sheets({ Plan: rows })],
  ])(
    "%s read better keeps the results of what reads the same",
    async (name, file) => {
      await begin(name, file(["Kestrel", 100], ["Heron", 77], ["Dunlin", 999], ["Teal", 14]));
      const checked = targetId;
      const { ids } = await shownIn(name);
      expect(await stateOf(name)).toEqual(["checked", 2]);

      parts = [];
      expect(
        await readBetter(
          name,
          file(["Kestrel", 100], ["Heron", 200], ["Dunlin", 999], ["Teal", 14]),
        ),
      ).toBe(checked);
      expect(parts).toEqual([]);
      const results = await resultsOf(name);
      expect(results.map((each) => each.split(": ")[1])).toEqual([
        "supported",
        "contradicted",
        "supported",
      ]);
      expect(results.join()).not.toContain("77");
      expect(await stateOf(name)).toEqual(["partly", 1]);
      const now = await shownIn(name);
      expect(now.readOtherwise).toBe(1);
      expect(now.ids).toEqual(ids.filter((_, at) => at !== 1));

      // Read better once more before anybody checked the rest.
      await readBetter(name, file(["Kestrel", 100], ["Heron", 200], ["Dunlin", 300], ["Teal", 14]));
      expect((await shownIn(name)).readOtherwise).toBe(2);
      expect((await resultsOf(name)).length).toBe(2);

      expect((await check(name)).length).toBe(2);
      expect(targetId).toBe(checked);
      expect(await stateOf(name)).toEqual(["checked", 0]);
      expect((await shownIn(name)).readOtherwise).toBe(0);
      const stored = storedChecks().map(({ version }) => version.includes("@"));
      expect(stored.toSorted()).toEqual([false, true, true]);
    },
    60_000,
  );

  // protects=#5099: a slide an update reads more lines of keeps the results of its other lines, and only the new line waits; one whose line reads otherwise is asked about again; fails_when=an update that reads a slide's SmartArt or equation drops the results beside it, or the new line passes as checked
  test.each([
    ["en", ["Kestrel ran 100.", "Heron ran 77."], "Teal ran 14."],
    ["zh", ["红隼号跑了 100 次。", "苍鹭号跑了 77 次。"], "水鸭号跑了 14 次。"],
  ] as const)(
    "a slide that only gains a line, %s",
    async (_, [first, last], added) => {
      const slide = (...lines: string[]) => plainDeck([{ lines }]);
      await begin("Plan.pptx", slide(first, last));
      const [before, { ids }] = [await resultsOf("Plan.pptx"), await shownIn("Plan.pptx")];
      expect(ids).toHaveLength(2);

      parts = [];
      await readBetter("Plan.pptx", slide(first, added, last));
      expect(parts).toEqual([]);
      expect(await resultsOf("Plan.pptx")).toEqual(before);
      expect(await shownIn("Plan.pptx")).toEqual({ ids, readOtherwise: 0 });
      expect((await stateOf("Plan.pptx"))[0]).toBe("partly");
      expect(await check("Plan.pptx")).toEqual([added]);

      await readBetter("Plan.pptx", slide(first, added, last.replace("77", "78")));
      expect((await shownIn("Plan.pptx")).ids).toEqual([]);
    },
    60_000,
  );

  // protects=#5047: a file read again that reads the same is left as it was, its results, what no check could settle and what was left out; fails_when=an update gives the User something to check again
  test("a Word file read again that reads the same has nothing to check again", async () => {
    const file = word(["Kestrel", 100], ["Heron", 77]);
    await begin("Plan.docx", file);
    const before = [await stateOf("Plan.docx"), await shownIn("Plan.docx")];
    await readBetter("Plan.docx", file);
    expect([await stateOf("Plan.docx"), await shownIn("Plan.docx")]).toEqual(before);
    expect(storedChecks()).toHaveLength(1);
    expect(await check("Plan.docx")).toEqual([]);
  }, 60_000);

  // protects=a check whose remaking stopped half-way, the app gone or the disk full, leaves nothing behind at the next start; fails_when=what was made of it stays beside the check it was for (#5198)
  test("a check being made again as the app stopped", async () => {
    await begin("Plan.docx", word(["Kestrel", 100], ["Heron", 77]));
    const before = await shownIn("Plan.docx");
    await core.close();
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    db.run(
      `INSERT INTO file_checks (id, item_kind, item_id, version, doc, created_at, updated_at)
       SELECT 'half', item_kind, item_id, version || '@', doc, created_at, updated_at FROM file_checks`,
    );
    db.run(
      `INSERT INTO file_check_updates (id, check_id, data, created_at, updated_at)
       SELECT 'half-' || id, 'half', data, created_at, updated_at FROM file_check_updates`,
    );
    db.close();
    expect(storedChecks()).toHaveLength(2);
    ({ core } = await startAgentsCore(
      checkingModel({}),
      { ownAi },
      { modelSetUp: false, dataDir },
    ));
    expect(storedChecks()).toHaveLength(1);
    expect(await shownIn("Plan.docx")).toEqual(before);
  }, 60_000);

  // protects=#5047: the ideograph macOS's Songti draws for ⼜ is the same character read better, in a sentence and in the heading above it, and a raised digit isn't; fails_when=every result of a Chinese PDF is asked about again after an update, or 10² keeps the result of 102
  test("the same character read another way keeps its result, a raised digit doesn't", async () => {
    const page = (mouth: string, area: string) =>
      wordFile({
        body: [
          paragraph(`港${mouth}情况`, { style: "Heading1" }),
          paragraph(`港${mouth}共有 14 个泊位。`),
          paragraph(`码头面积为 ${area} 平方米。`),
        ].join(""),
      });
    await begin("Plan.docx", page("⼜", "102"));
    expect(await stateOf("Plan.docx")).toEqual(["checked", 1]);
    await readBetter("Plan.docx", page("口", "10²"));
    expect(await resultsOf("Plan.docx")).toEqual(["港口共有 14 个泊位。: supported"]);
    expect(await stateOf("Plan.docx")).toEqual(["partly", 0]);
  }, 60_000);

  // protects=#5047: a sentence that stands twice keeps each its own result where both read the same still, and neither where one of them reads otherwise; fails_when=a result goes to the other of two that read alike
  test("a sentence that stands twice", async () => {
    const page = (first: string, second: string) =>
      wordFile({
        body: [
          paragraph("North", { style: "Heading1" }),
          paragraph(first),
          paragraph("South", { style: "Heading1" }),
          paragraph(second),
        ].join(""),
      });
    let seen = 0;
    verdictOf = (text) =>
      text.startsWith("The pier") ? (seen++ ? "contradicted" : "supported") : undefined;
    await begin("Plan.docx", page("The pier is open.", "The pier is open."));
    const before = await resultsOf("Plan.docx");
    expect(before).toEqual(["The pier is open.: supported", "The pier is open.: contradicted"]);
    await readBetter("Plan.docx", page("The pier is shut.", "The pier is open."));
    expect(await resultsOf("Plan.docx")).toEqual(["The pier is open.: contradicted"]);
  }, 60_000);

  // protects=#5047: a file read again while it is checked keeps the check that runs, and its lines are matched to what it reads now once that ends; fails_when=a running check loses its results, or the check it reports to
  test("a Word file read again while it is checked", async () => {
    await begin("Plan.docx", word(["Kestrel", 100], ["Heron", 77]));
    const checked = targetId;
    const made = () => {
      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        return db.get<{ at: string }>("SELECT created_at AS at FROM file_checks")?.at;
      } finally {
        db.close();
      }
    };
    const first = made();
    let seen: Promise<unknown> | undefined;
    verdictOf = () => {
      if (!seen) {
        const db = openDatabase(join(dataDir, DATABASE_FILE));
        db.run("UPDATE document_pages SET updated_at = ?", [new Date().toISOString()]);
        db.close();
        seen = stateOf("Plan.docx");
      }
      return undefined;
    };
    await check("Plan.docx", true);
    await seen;
    expect(await stateOf("Plan.docx")).toEqual(["checked", 1]);
    await vi.waitFor(() => expect(made()).not.toBe(first));
    expect(targetId).toBe(checked);
    expect(await resultsOf("Plan.docx")).toEqual([
      expect.stringMatching(/: supported$/u),
      expect.stringMatching(/: contradicted$/u),
    ]);
    expect(await stateOf("Plan.docx")).toEqual(["checked", 1]);
  }, 60_000);

  const scan = readFileSync(join(import.meta.dirname, "../fixtures/scans/en-clean.jpg"));
  const reading = (...lines: string[]) => ({
    textRecognizer: recognizerFor({ pages: { 1: { lines }, 2: { lines } } }),
    textRecognitionModelSource: NO_MODEL_FILES,
  });

  // protects=#5047: the results on a scan's words stay with the words that read the same when its text is recognized better, in a picture and on a PDF's page, though the page is stored before its scan is read again; fails_when=an update that reads scans better loses their results, or shows one on words it isn't about
  test.each([
    ["Plan.jpg", scan],
    ["Plan.pdf", Buffer.from(buildPdf([{ lines: ["Kestrel ran 100."] }, { scan }]))],
  ])(
    "%s whose scan is read better keeps the results of what reads the same",
    async (name, file) => {
      await core.close();
      ({ core, dataDir } = await startAgentsCore(
        checkingModel({}),
        { ownAi, ...reading("Heron ran 200.", "Dunlin ran 77.", "Teal ran 999.") },
        { modelSetUp: false },
      ));
      await begin(name, file);
      const before = await resultsOf(name);
      expect(before.slice(-3)).toEqual([
        "Heron ran 200.: supported",
        "Dunlin ran 77.: contradicted",
        "Teal ran 999.: contradicted",
      ]);
      parts = [];
      await readBetter(name, file, reading("Heron ran 200.", "Dunlin ran 300.", "Teal ran 999."));
      expect(parts).toEqual([]);
      expect(await resultsOf(name)).toEqual(
        before.filter((each) => each !== "Dunlin ran 77.: contradicted"),
      );
      expect((await shownIn(name)).readOtherwise).toBe(1);
      expect(await stateOf(name)).toEqual(["partly", 1]);
      expect(await check(name)).toEqual(["Dunlin ran 300."]);
    },
    60_000,
  );
});
