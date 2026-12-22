/**
 * What a checked workbook or deck keeps of its results when a new version of it is read (#4972):
 * the result of every line that reads as it did, with what it was checked with, and no other. The
 * User's AI is then asked about the rest alone.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { Core } from "../../src/core";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { markedSentences } from "../../src/core/answers/checks/sentences";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { structured } from "../helpers/checkInConversation";
import { checkingModel } from "../helpers/checks";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { connectToFileCheck } from "../helpers/fileChecks";
import { type SheetBuilder, WorkbookBuilder } from "../helpers/financeWorkbooks";
import { type PlainSlide, plainDeck } from "../helpers/pptx";
import { paragraph, wordFile } from "../helpers/word";

const SOURCE = "Kestrel 100. Heron 200. Dunlin 300. The harbour has 14 berths.";

/** The figure of a line, a row's own cell or a slide's; none for a heading. */
const figureOf = (text: string) => /\d[\d,]*/u.exec(text)?.[0];

let core: Core;
let folder: string;
/** The lines the User's AI was asked about in the last check. */
let asked: string[];
let targetId = "";

const ownAi: OwnAiRunner = {
  installed: async () => true,
  purge: async () => true,
  choosesModes: () => true,
  status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
  run: async (request) => {
    request.started?.();
    const agent = await connectLegacyAgent(request.server);
    try {
      const given = structured<{ task: string; sentences?: { n: number; text: string }[] }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: targetId } }),
      );
      const sentences = given.sentences ?? [];
      asked.push(...sentences.map(({ text }) => text));
      if (sentences.length === 0) return { kind: "finished", reply: "Done." };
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
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId: targetId,
          task: given.task,
          results: sentences.map(({ n, text }) => {
            const figure = figureOf(text);
            if (!figure) return { n, verdict: "nothing to check" };
            if (SOURCE.includes(figure)) return { n, verdict: "supported", cites: [cite] };
            return { n, verdict: "contradicted", cites: [cite], explanation: "It says otherwise." };
          }),
        },
      });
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

async function check(name: string): Promise<string[]> {
  asked = [];
  const { id: documentId } = await fileNamed(name);
  const ended = new Promise<void>((resolve) => {
    const off = core.on("agents.ownCheck", () => {
      off();
      resolve();
    });
  });
  const started = await core.checkItem({ item: { kind: "file", documentId } });
  if (started.kind !== "own-ai") throw new Error(`Not checked: ${JSON.stringify(started)}`);
  targetId = started.targetId;
  await ended;
  return [...new Set(asked)];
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
    ({ core } = await startAgentsCore(checkingModel({}), { ownAi }, { modelSetUp: false }));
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
      asked: ALL,
    },
    {
      what: "a renamed row",
      after: book((sheet) => sheet.text("A2", "Tern")),
      kept: ["200", "999"],
      asked: ["100"],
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
      asked: ["North", "300", "East", "100", "200", "West", "999"],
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
      asked: ["Trips in thousands", ...ALL],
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
      asked: ALL,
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
      asked: [KESTREL, "Heron made 300 trips."],
    },
    {
      what: "a line moved to another slide",
      after: [
        { ...trips, lines: [HERON] },
        { ...harbour, lines: [BERTHS, KESTREL] },
      ],
      kept: [],
      asked: [HERON, BERTHS, KESTREL],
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
      asked: [BERTHS, "Said twice."],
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

  // protects=#4972: a file never checked has no check until the User asks for one; fails_when=looking at a file makes its check
  test("a file never checked gets no check from a look at it", async () => {
    const [plan] = await addAndProcess(core, [await writeSourceFile(folder, "Plan.xlsx", book())]);
    const item = { kind: "file", documentId: plan?.id ?? "" } as const;
    expect(await core.readCheckDoc(item)).toBeNull();
    await new Promise(setImmediate);
    expect(await core.readCheckDoc(item)).toBeNull();
  }, 60_000);
});
