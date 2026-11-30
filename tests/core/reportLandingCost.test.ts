/**
 * What a report costs follows what it lands, not the Note it lands in (#3948): a report of a
 * workbook Note's cells, and the task drawn after it, work out none of the Note's sentences,
 * lines or tables again, and read none of its figures again, whether the Note holds 300 cells or
 * 3,000. Counted as the derivations each makes, not as time.
 */
import { beforeAll, expect, it, vi } from "vitest";
import * as sentences from "../../src/core/answers/checks/sentences";
import * as standing from "../../src/core/answers/checks/standing";
import { figureReadingSteps } from "../../src/shared/figures";
import * as workbookTable from "../../src/shared/workbookTable";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { WorkbookBuilder } from "../helpers/financeWorkbooks";

beforeAll(async () => {
  await buildAgentShim();
}, 120_000);

interface Given {
  task: string;
  sentences: { n: number; row?: string }[];
  more?: string;
}

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

/** What one call works out of the whole Note again. */
async function derived(call: () => Promise<unknown>) {
  const counted = {
    sentences: vi.spyOn(sentences, "everySentence"),
    lines: vi.spyOn(standing, "fileCheckLines"),
    tables: [
      vi.spyOn(standing, "workbookTablesFromBlocks"),
      // A spy can't see standing.ts read the tables itself: each of those reads ends in one of these.
      vi.spyOn(workbookTable, "resolveWorkbookBasis"),
      vi.spyOn(workbookTable, "liveWorkbookSheets"),
      vi.spyOn(workbookTable, "workbookFramingSheets"),
    ],
  };
  try {
    const steps = figureReadingSteps();
    await call();
    return {
      sentences: counted.sentences.mock.calls.length,
      lines: counted.lines.mock.calls.length,
      tables: counted.tables.reduce((sum, spy) => sum + spy.mock.calls.length, 0),
      figureSteps: figureReadingSteps() - steps,
    };
  } finally {
    vi.restoreAllMocks();
  }
}

/** Three reports into a workbook Note of `rows` rows of six cells, and the tasks drawn after them. */
async function threeReports(rows: number) {
  const { core } = await startAgentsCore(checkingModel({}, []), undefined, { modelSetUp: false });
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Source.md",
      "# Audit\n\nEvery metric value in the schedule is 42.\n",
    ),
  ]);
  if (!doc) throw new Error("The source wasn't read.");
  const folder = await core.createLibraryGroup({ name: "Audit", description: "Audit." });
  await core.assignDocumentGroup(doc.id, folder.id);
  await core.setAgentsEnabled(true);
  const { pairing, launch } = await core.connectAgent({
    name: "Claude Code",
    folderIds: [folder.id],
    propose: true,
  });
  const agent = await connectLegacyAgent(launch);
  const { passages } = structured<{ passages: { passageId: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query: "metric value 42" } }),
  );
  const { citations } = structured<{ citations: { cite: string | null }[] }>(
    await agent.callTool({
      name: "cite",
      arguments: {
        citations: passages.map(({ passageId }) => ({
          passageId,
          quote: "Every metric value in the schedule is 42.",
        })),
      },
    }),
  );
  const cite = citations.find((each) => each.cite !== null)?.cite;
  if (!cite) throw new Error("Nothing to cite.");
  const book = new WorkbookBuilder();
  const sheet = book.sheet("Large");
  sheet.text("A1", "Item").text("B1", "Q1").text("C1", "Q2").text("D1", "Q3").text("E1", "Q4");
  sheet.text("F1", "FY");
  for (let row = 2; row <= rows + 1; row++) {
    sheet.text(`A${row}`, `Metric ${row}`);
    for (const column of ["B", "C", "D", "E", "F"]) sheet.text(`${column}${row}`, "42 units");
  }
  const path = await writeSourceFile(sources, "Large.xlsx", book.xlsx());
  const verified = await core.verifyDocument({ path, folderId: folder.id, sheet: "Large" });
  if (!verified.ok) throw new Error(`Not verified: ${verified.reason}`);
  const mindId = verified.mind.id;
  await core.askAgent({ pairingId: pairing.id, mindId, ask: { kind: "check" } });
  const draw = async () =>
    structured<Given>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
  let given = await draw();
  const reports = [];
  const draws = [];
  for (let round = 0; round < 3; round++) {
    expect(given.sentences.length).toBeGreaterThan(0);
    const task = given;
    reports.push(
      await derived(async () => {
        const reported = structured<{ unreported: number[] }>(
          await agent.callTool({
            name: "report_check",
            arguments: {
              mindId,
              task: task.task,
              results: task.sentences.map((each) =>
                each.row
                  ? { n: each.n, verdict: "supported", cites: [cite] }
                  : { n: each.n, verdict: "nothing to check" },
              ),
            },
          }),
        );
        expect(reported.unreported).toEqual([]);
      }),
    );
    draws.push(
      await derived(async () => {
        given = await draw();
      }),
    );
  }
  await agent.close();
  return { reports, draws };
}

const NOTHING_AGAIN = { sentences: 0, lines: 0, tables: 0, figureSteps: 0 };

it("a report into a workbook Note and the task after it work out none of the Note again, at 300 cells or 3,000", async () => {
  // protects=a report's cost follows what it lands, not the size of its Note (#3948); fails_when=a report_check or the task drawn after it works out the Note's sentences, lines or tables, or reads its figures, again
  for (const rows of [50, 500]) {
    const { reports, draws } = await threeReports(rows);
    expect(reports, `${rows * 6} cells`).toEqual([NOTHING_AGAIN, NOTHING_AGAIN, NOTHING_AGAIN]);
    expect(draws, `${rows * 6} cells`).toEqual([NOTHING_AGAIN, NOTHING_AGAIN, NOTHING_AGAIN]);
  }
}, 120_000);
