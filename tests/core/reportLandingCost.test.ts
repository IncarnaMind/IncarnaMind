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
import { buildAgentShim } from "../helpers/agents";
import { workbookToCheck } from "../helpers/workbookCheck";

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
  const { agent, mindId, cite } = await workbookToCheck(rows);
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

/** How many times one call reads a top-level Block's marks again. */
async function marksReadAgain(call: () => Promise<unknown>): Promise<number> {
  const before = sentences.blockMarksRead();
  await call();
  return sentences.blockMarksRead() - before;
}

const PROSE = Array.from({ length: 300 }, (_, at) => {
  const name = String.fromCharCode(97 + Math.floor(at / 26), 97 + (at % 26));
  return `The value of metric ${name} in the schedule is 42.`;
}).join("\n\n");

/**
 * Every sentence of a Note but three, each in a row of its own, checked; then two of those reported
 * alone, with the Note's record written by itself just before the second where it has one: how many
 * times each, with the task drawn after it, reads a Block's marks again. The third keeps the check
 * open for the last task.
 */
async function lastTwoReports(
  agent: Awaited<ReturnType<typeof workbookToCheck>>["agent"],
  mindId: string,
  cite: string,
  writeRecord: (() => Promise<void>) | null,
) {
  type Drawn = Given["sentences"][number] & { cell?: string; text: string };
  const keyOf = (each: Drawn) => each.cell ?? each.text;
  const marks = (each: Drawn) => each.row !== undefined || each.cell === undefined;
  const draw = async () =>
    structured<{ task: string; sentences: Drawn[] }>(
      await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
    );
  const report = async (drawn: Awaited<ReturnType<typeof draw>>, items: readonly Drawn[]) => {
    const reported = structured<{ unreported: number[] }>(
      await agent.callTool({
        name: "report_check",
        arguments: {
          mindId,
          task: drawn.task,
          results: items.map((each) =>
            marks(each)
              ? { n: each.n, verdict: "supported", cites: [cite] }
              : { n: each.n, verdict: "nothing to check" },
          ),
        },
      }),
    );
    const left = drawn.sentences.filter((each) => !items.includes(each)).map((each) => each.n);
    expect(reported.unreported).toEqual(left);
  };
  const held: string[] = [];
  const rows = new Set<string>();
  let given = await draw();
  for (;;) {
    for (const each of given.sentences) {
      const row = each.row ?? keyOf(each);
      if (held.length < 3 && marks(each) && !rows.has(row)) held.push(keyOf(each));
      rows.add(row);
    }
    const rest = given.sentences.filter((each) => !held.includes(keyOf(each)));
    if (rest.length === 0) break;
    await report(given, rest);
    given = await draw();
  }
  const reportAlone = async (key: string | undefined) => {
    const item = given.sentences.find((each) => keyOf(each) === key);
    if (!item) throw new Error(`"${key}" wasn't drawn.`);
    await report(given, [item]);
    given = await draw();
  };
  const first = await marksReadAgain(() => reportAlone(held[0]));
  const second = await marksReadAgain(async () => {
    await writeRecord?.();
    await reportAlone(held[1]);
  });
  return [first, second];
}

it("a report reads again the marks of the Block it marks and no other, in a prose Note of 300 paragraphs and a workbook Note, also after the Note's record is written alone", async () => {
  // protects=landing a report reads again the marks of only the Block it marked, and a record written without changing its workbook makes nothing read again (#3948); fails_when=a report, or the record written before it, makes any other Block's marks be read again
  const { core, agent, mindId: workbookId, cite } = await workbookToCheck(300);
  const prose = structured<{ mindId: string }>(
    await agent.callTool({
      name: "create_mind",
      arguments: { title: "Schedule notes", markdown: PROSE },
    }),
  );
  expect(await lastTwoReports(agent, prose.mindId, cite, null), "prose").toEqual([1, 1]);
  const writeRecord = () => core.setCheckComments(workbookId, true);
  expect(await lastTwoReports(agent, workbookId, cite, writeRecord), "workbook").toEqual([1, 1]);
  await agent.close();
}, 120_000);
