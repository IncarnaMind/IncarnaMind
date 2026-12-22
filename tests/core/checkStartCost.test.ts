/**
 * What the start of a check of a wide workbook reads: each cell a few times, however many stand in
 * its row (#4972).
 */
import { join } from "node:path";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import * as sentences from "../../src/core/answers/checks/sentences";
import { columnName } from "../../src/shared/units";
import { type WorkbookTableInput, workbookBases } from "../../src/shared/workbookTable";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";

const answersNothing: OwnAiRunner = {
  installed: async () => true,
  purge: async () => true,
  choosesModes: () => true,
  status: async (): Promise<OwnAiStatus> => ({ kind: "ready" }),
  run: async (request) => {
    request.started?.();
    return { kind: "finished", reply: "Done." };
  },
};

function wideBook(columns: number): Buffer {
  const made = new WorkbookBuilder();
  const sheet = made.sheet("Plan").text("A1", "Ferry");
  for (let column = 1; column < columns; column++)
    sheet.text(`${columnName(column)}1`, `Pier ${columnName(column)}`);
  for (let row = 2; row <= 6; row++) {
    sheet.text(`A${row}`, `Ferry ${row}`);
    for (let column = 1; column < columns; column++)
      sheet.number(`${columnName(column)}${row}`, 1000 + row * column);
  }
  return made.xlsx();
}

/** Checks a sheet of `columns` columns: how many children Yjs listed until the check ended. */
async function startOf(columns: number) {
  const { core } = await startAgentsCore(
    checkingModel({}),
    { ownAi: answersNothing },
    { modelSetUp: false },
  );
  const folder = await createSourceFolder();
  await writeSourceFile(folder, "Survey.md", "Kestrel made 100 trips.");
  await writeSourceFile(folder, "Plan.xlsx", wideBook(columns));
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
  const documentId = (await core.listDocuments()).find(
    (each) => each.path === join(folder, "Plan.xlsx"),
  )?.id;
  if (!documentId) throw new Error("No workbook.");
  const item = { kind: "file", documentId } as const;
  const ended = new Promise((resolve) => core.on("agents.ownCheck", resolve));
  let children = 0;
  const { toArray } = Y.XmlFragment.prototype;
  vi.spyOn(Y.XmlFragment.prototype, "toArray").mockImplementation(function (this: Y.XmlFragment) {
    const found = toArray.call(this);
    children += found.length;
    return found;
  });
  const started = await core.checkItem({ item });
  expect(started.kind).toBe("own-ai");
  await ended;
  return { core, item, children };
}

beforeAll(async () => {
  await buildAgentShim();
}, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
});

it("starting a check of a sheet twice as wide lists about twice the cells", async () => {
  // protects=the start of a wide sheet's check reads each row a fixed number of times (#4972); fails_when=a row is listed again for each of its cells, as finding a cell's line or its place in the row did
  const { children: narrow } = await startOf(60);
  vi.restoreAllMocks();
  const { children: wide } = await startOf(120);
  expect(wide / narrow).toBeLessThan(2.3);
}, 60_000);

it("a file's state reads none of its figures while it has no results", async () => {
  // protects=a large workbook's state is read at once while its check starts (#4972); fails_when=every figure of the sheet is read with no result to compare them with
  const { core, item } = await startOf(12);
  const figures = vi.spyOn(sentences, "figuresNow");
  await core.checkStates([item]);
  expect(figures).not.toHaveBeenCalled();
}, 60_000);

it("whether a cell is a period or a scale is decided once for its row", () => {
  // protects=choosing what a wide sheet's check asks about (#4972); fails_when=each cell is judged again for every other cell of its row
  const typedReads = (columns: number) => {
    let reads = 0;
    const cells = Array.from({ length: columns }, (_, column) => ({
      text: column === 0 ? "Kestrel" : String(1000 + column),
      isFormula: false,
      get isTyped() {
        reads++;
        return column > 0;
      },
      blockId: `c${column}`,
      sentences: [{ blockId: `c${column}`, occurrence: 0, text: String(1000 + column) }],
    }));
    const table: WorkbookTableInput = {
      caption: "Plan",
      headings: cells.map((_, column) => `Pier ${columnName(column)}`),
      rows: [{ excelRow: 2, sheetPage: 1, isHeader: false, cells }],
    };
    expect(workbookBases([table], undefined).items).toHaveLength(columns);
    return reads;
  };
  expect(typedReads(80) / typedReads(40)).toBeLessThan(2.3);
});
