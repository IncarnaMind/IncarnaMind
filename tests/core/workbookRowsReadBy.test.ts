import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import * as Y from "yjs";
import { MIND_SETTINGS_FIELD } from "../../src/core/api";
import { claimsOf } from "../../src/renderer/src/editor/claimChecks";
import { readClaimCheck, storedCheck } from "../../src/shared/claimChecks";
import { countingCheckOf } from "../../src/shared/markKeys";
import { readMindCheck } from "../../src/shared/mindCheck";
import { parseWorkbookSkipKey, workbookReadBy } from "../../src/shared/workbookTable";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";
import { type Handed, handOver, started, structured } from "../helpers/handedFiles";
import { connectToMind } from "../helpers/mindClient";
import { readMind } from "../helpers/minds";

/**
 * A Note made from a workbook, checked by an outside agent that names the rows of `sheets` it read
 * each figure by (#3986): a change to one of those rows asks a new check of the figures read by it
 * and of no others; a figure it named none for is read by its whole sheet, as before.
 */

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

/** What the agent reports, besides each figure's verdict: the rows it read them by. */
interface Reading {
  rows?: Record<string, string[]>;
  /** A figure's own rows, by its cell. */
  byCell?: Record<string, string[]>;
}

const RENT = "Rent for 2026 is 14000.";
const MOORINGS = "Moorings for 2026 cost 2200.";

function* elementsOf(parent: Y.XmlFragment | Y.XmlElement): Generator<Y.XmlElement> {
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    yield child;
    yield* elementsOf(child);
  }
}

/** Two sheets: a unit row and a note row on the first, a note row on the second. */
async function workbookNote() {
  const { core, coast, writer, files } = await started();
  for (const provider of await core.listChatProviders()) await core.deleteChatProvider(provider.id);
  const agent = await connectLegacyAgent(writer.launch);
  const book = new WorkbookBuilder();
  book
    .sheet("Inputs")
    .text("A1", "Item")
    .text("B1", "2026")
    .text("A2", "Rent")
    .number("B2", 14000)
    .text("A3", "Moorings")
    .number("B3", 2200)
    .text("A5", "Units")
    .text("B5", "£ thousands")
    .text("A6", "Figures are budgets.");
  book
    .sheet("Costs")
    .text("A1", "Item")
    .text("B1", "2026")
    .text("A2", "Rent")
    .number("B2", 14000)
    .text("A4", "Costs exclude VAT.");
  const path = join(files, "Harbour budget.xlsx");
  await writeFile(path, book.xlsx());
  const { mindId } = structured<Handed>(await handOver(agent, { path, folderId: coast.id }));
  if (!mindId) throw new Error("The workbook made no Note.");
  const client = await connectToMind(core, mindId);
  await client.settled();

  const { passages } = structured<{ passages: { passageId: string; document: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "rent moorings 2026" } }),
  );
  const notes = passages.filter((each) => each.document === "Harbour budget notes");
  const cite = async (quote: string) => {
    const { citations } = structured<{ citations: { cite: string | null }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: { citations: notes.map(({ passageId }) => ({ passageId, quote })) },
      }),
    );
    return citations.find((each) => each.cite !== null)?.cite;
  };

  /**
   * Checks the Note as the agent does, all it is given; each report's reply, the figures drawn and
   * every cell it asks of.
   */
  const check = async ({ rows, byCell = {} }: Reading = {}) => {
    const replies: Record<string, unknown>[] = [];
    const drawn: string[] = [];
    const asked: string[] = [];
    for (;;) {
      const given = structured<{
        task?: string;
        sentences?: { n: number; text: string; cell?: string }[];
      }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
      const sentences = given.sentences ?? [];
      if (!given.task || sentences.length === 0) break;
      const results = [];
      for (const { n, text, cell } of sentences) {
        asked.push(cell ?? text);
        const own = cell ? byCell[cell] : undefined;
        if (text === "14000" || text === "2200") {
          drawn.push(cell ?? text);
          const cites = [await cite(text === "14000" ? RENT : MOORINGS)];
          results.push({ n, verdict: "supported", cites, ...(own && { rows: own }) });
        } else results.push({ n, verdict: "nothing to check" });
      }
      replies.push(
        structured(
          await agent.callTool({
            name: "report_check",
            arguments: { mindId, task: given.task, results, ...(rows && { rows }) },
          }),
        ),
      );
    }
    await client.settled();
    return { replies, drawn, asked };
  };

  /** Each figure's mark as the Note shows it, in the workbook's order. */
  const marks = async () => {
    await client.settled();
    const documents = await core.listDocuments();
    const { lines } = await core.judgedWithNow(mindId);
    const { claims } = claimsOf(readMind(client), {
      footing: "not-yet-known",
      versions: new Map(documents.map((each) => [each.id, each.contentHash])),
      folderId: coast.id,
      scope: null,
      judgedNow: new Map(Object.entries(lines)),
    });
    return claims.map(({ sentence, shown }) => `${sentence.text.trim()}: ${shown.state}`);
  };

  /** Each figure's check as its mark keeps it, in the workbook's order. */
  const stored = () => {
    const kept: Record<string, unknown>[] = [];
    for (const element of elementsOf(client.blocks))
      for (const text of element.toArray()) {
        if (!(text instanceof Y.XmlText)) continue;
        for (const run of text.toDelta() as { attributes?: Record<string, unknown> }[]) {
          const key = countingCheckOf(run.attributes)?.key;
          const value = key ? run.attributes?.[key] : undefined;
          if (value && typeof value === "object") kept.push(value as Record<string, unknown>);
        }
      }
    return kept;
  };

  /** Writes `to` over the cell that reads `from`, as the User types it. */
  const edit = (from: string, to: string) =>
    client.doc.transact(() => {
      const cell = [...elementsOf(client.blocks)].find(
        (each) => each.nodeName === "paragraph" && each.toString().includes(`>${from}<`),
      );
      const text = cell?.get(0);
      if (!(text instanceof Y.XmlText)) throw new Error(`No cell reads "${from}".`);
      text.delete(0, text.length);
      text.insert(0, to);
    });

  return { client, check, marks, stored, edit };
}

const CHECKED = ["14000: supported", "2200: supported", "14000: supported"];

describe("A workbook's figure, read by the rows the agent names (#3986)", () => {
  // protects=a unit or note row edited asks a new check of the figures read by it and of no others; fails_when=every figure of the workbook asks a new check, or one read by the row stays Supported
  test("asks a new check when a row it was read by changes, and only then", async () => {
    const note = await workbookNote();
    const { drawn } = await note.check({ rows: { Inputs: ["Inputs!5"], Costs: ["Costs!A4"] } });
    expect(drawn).toEqual(["Inputs!B2", "Inputs!B3", "Costs!B2"]);
    expect(await note.marks()).toEqual(CHECKED);

    note.edit("£ thousands", "£ millions");
    expect(await note.marks()).toEqual([
      "14000: needs-recheck",
      "2200: needs-recheck",
      "14000: supported",
    ]);
    note.edit("£ millions", "£ thousands");
    expect(await note.marks()).toEqual(CHECKED);

    note.edit("Costs exclude VAT.", "Costs include VAT.");
    expect(await note.marks()).toEqual([
      "14000: supported",
      "2200: supported",
      "14000: needs-recheck",
    ]);
    expect((await note.check()).drawn).toEqual(["Costs!B2"]);
    expect(await note.marks()).toEqual(CHECKED);

    note.edit("Moorings", "Berths");
    expect(await note.marks()).toEqual([
      "14000: supported",
      "2200: needs-recheck",
      "14000: supported",
    ]);
  });

  // protects=a figure the agent names no rows for, or a mark from before, is read by its whole sheet as today; fails_when=it stays Supported after its sheet's note row changes
  test("named none, or checked before rows were named, is read by its whole sheet", async () => {
    const note = await workbookNote();
    await note.check({ rows: { Inputs: ["Inputs!5"] } });
    expect(note.stored().map((check) => typeof check.judgedRows)).toEqual([
      "string",
      "string",
      "undefined",
    ]);

    note.edit("Costs exclude VAT.", "Costs include VAT.");
    expect(await note.marks()).toEqual([
      "14000: supported",
      "2200: supported",
      "14000: needs-recheck",
    ]);
  });

  // protects=a figure's own list of rows takes the place of its sheet's, rows on another sheet included; fails_when=its sheet's list still decides, or a figure read by another sheet's row stays Supported after that row changes
  test("read by its own rows in place of its sheet's, another sheet's among them", async () => {
    const note = await workbookNote();
    await note.check({
      rows: { Inputs: ["Inputs!5"], Costs: ["Costs!4"] },
      byCell: { "Costs!B2": ["Inputs!5"] },
    });

    note.edit("Costs exclude VAT.", "Costs include VAT.");
    expect(await note.marks()).toEqual(CHECKED);
    note.edit("Costs include VAT.", "Costs exclude VAT.");
    note.edit("£ thousands", "£ millions");
    expect(await note.marks()).toEqual([
      "14000: needs-recheck",
      "2200: needs-recheck",
      "14000: needs-recheck",
    ]);
  });

  // protects=a cell found nothing to check is read by the rows named for its sheet too, so a change to another row asks it again of none but the cells on a named row, read by their sheet as a whole; fails_when=every text cell of the workbook is asked again after any framing edit, or one stays unasked after a row named for its sheet changes
  test("a cell with nothing to check, read by the rows named for its sheet", async () => {
    const note = await workbookNote();
    await note.check({ rows: { Inputs: ["Inputs!5"], Costs: ["Costs!4"] } });

    const onNamedRows = ["Inputs!A5", "Inputs!B5", "Costs!A4"];
    note.edit("Figures are budgets.", "Figures are forecasts.");
    expect((await note.check()).asked.sort()).toEqual([...onNamedRows, "Inputs!A6"].sort());
    note.edit("Figures are forecasts.", "Figures are budgets.");
    expect((await note.check()).asked.sort()).toEqual([...onNamedRows, "Inputs!A6"].sort());

    note.edit("£ thousands", "£ millions");
    expect((await note.check()).asked.sort()).toEqual(
      [...onNamedRows, "Inputs!A2", "Inputs!B2", "Inputs!A3", "Inputs!B3", "Inputs!A6"].sort(),
    );
  });

  // protects=a cell's skip by the rows it was read by decides in place of its whole-sheet one, as a figure's record does; fails_when=a cell read by another sheet's row stays skipped after that row changes
  test("a cell with nothing to check, read by another sheet's row", async () => {
    const note = await workbookNote();
    await note.check({ rows: { Inputs: ["Inputs!5"], Costs: ["Inputs!3"] } });

    note.edit("Moorings", "Berths");
    expect((await note.check()).asked.sort()).toEqual(
      ["Inputs!A3", "Inputs!B3", "Costs!A2", "Costs!B2", "Costs!A4"].sort(),
    );
  });

  // protects=a build before #3986 reads only a cell's whole-sheet skip, so it is kept beside the one by rows; fails_when=a cell skipped by the rows it was read by has no whole-sheet skip, and those builds ask it again
  test("a cell with nothing to check keeps its whole-sheet skip beside the one by rows", async () => {
    const note = await workbookNote();
    await note.check({ rows: { Inputs: ["Inputs!5"], Costs: ["Costs!4"] } });
    const skips = (readMindCheck(note.client.doc.getMap(MIND_SETTINGS_FIELD))?.skipped ?? [])
      .flatMap((entry) => parseWorkbookSkipKey(entry) ?? [])
      .map((skip) => ({ cell: `${skip.blockId}:${skip.sentenceIndex}`, byRows: !skip.basisHash }));
    const byRows = skips.filter((skip) => skip.byRows).map((skip) => skip.cell);
    const bySheet = skips.filter((skip) => !skip.byRows).map((skip) => skip.cell);
    expect(byRows).toHaveLength(4);
    expect(bySheet).toHaveLength(7);
    expect(bySheet).toEqual(expect.arrayContaining(byRows));
  });

  // protects=rows named that `sheets` doesn't give are said back and kept out of the record; fails_when=the reply is silent about them, or the record names a row nobody was given
  test("named but not given: said back, and left out", async () => {
    const note = await workbookNote();
    const { replies } = await note.check({
      rows: { Inputs: ["Inputs!5", "B5", "Inputs!9", "Summary!3"], "'Costs'": ["4"] },
    });
    expect(replies.flatMap((reply) => reply.rowsNotGiven ?? [])).toEqual(["Inputs!9", "Summary!3"]);
    expect(note.stored().map((check) => String(check.judgedRows).split("\n").slice(1))).toEqual([
      ["Inputs!5"],
      ["Inputs!5"],
      ["Costs!4"],
    ]);
  });
});

describe("a figure's record of the rows it was read by, as marks keep it", () => {
  const RAW = {
    id: "check-1",
    request: "request-1",
    action: "check-against-documents",
    state: "supported",
    text: "2200",
    scope: { folderId: null, widened: false },
    versions: [],
    excluded: [],
    checkedAt: "2026-12-01T10:00:00.000Z",
    judgedWith: "a-fingerprint",
    judgedRows: "a-digest\nInputs!5",
  };

  // protects=a build before #3986 reads a figure's file record as it always did, so it still asks a new check on any edit of the sheet; fails_when=the file record is kept as an object those builds drop
  test("keeps the file's record the plain string builds before it read, and the rows beside it", () => {
    const check = readClaimCheck(RAW);
    if (!check) throw new Error("The mark wasn't read.");
    expect(check.judgedWith).toEqual({ file: "a-fingerprint", rows: "a-digest\nInputs!5" });
    const kept = storedCheck(check);
    expect(kept.judgedWith).toBe("a-fingerprint");
    expect(kept.judgedRows).toBe("a-digest\nInputs!5");
  });

  // protects=marks in Users' Notes keep this record, so what goes into it stays as it is; fails_when=the digest's inputs or their order change
  test("is the digest of the claim, its row and each row named, as it was shipped", () => {
    const sheetRows = new Map([["Inputs!5", "Row 5: Units | £ thousands"]]);
    const item = {
      claim: "Inputs!B3: Moorings, 2026: 2200",
      rowText: "Inputs\nRow 3: Item: Moorings | 2026: 2200",
    };
    expect(workbookReadBy(item, ["Inputs!5"], sheetRows)).toBe("zeiwn9c1vg\nInputs!5");
  });
});
