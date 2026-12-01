/**
 * What matching quotes costs a check (#3948): each cited page's text is normalised once in a
 * check, not again for every quote looked for in it, report after report.
 */

import { beforeAll, describe, expect, it, vi } from "vitest";
import * as text from "../../src/shared/text";
import { buildAgentShim } from "../helpers/agents";
import {
  called,
  type Given,
  mindIdOf,
  runner,
  supportedFrom,
  written,
} from "../helpers/ownRunShared";

/**
 * A Note of `count` lines checked on the User's own Claude Code, every line cited from the log
 * that holds it: the pages normalised in each report, and how often each page was in the check.
 */
async function pagesNormalised(count: number) {
  const lines = Array.from(
    { length: count },
    (_, at) => `Station ${at + 1} of ${count} logged ${at + 11} high tides in March.`,
  );
  const normalised = vi.spyOn(text, "normaliseWithOffsets");
  // A page's text holds its lines; a quote is one sentence.
  const pagesRead = () => {
    const read = normalised.mock.calls.map(([each]) => each).filter((each) => each.includes("\n"));
    normalised.mockClear();
    return read;
  };
  try {
    const perReport: number[] = [];
    const times = new Map<string, number>();
    const counted = (pages: string[]) => {
      for (const page of pages) times.set(page, (times.get(page) ?? 0) + 1);
      return pages.length;
    };
    // The runs a long Note gets call one at a time, so each report's pages are its own.
    let turn: Promise<unknown> = Promise.resolve();
    const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
      const next = turn.then(work, work);
      turn = next.catch(() => undefined);
      return next;
    };
    const run = runner(async (agent, request) => {
      const mindId = mindIdOf(request);
      const draw = () =>
        inTurn(async () => {
          counted(pagesRead());
          const { given } = await called(agent, "check_mind_yourself", { mindId });
          counted(pagesRead());
          return given;
        });
      let given: Given = await draw();
      while ((given.sentences ?? []).length > 0 && given.task) {
        const task = given.task;
        const reported = await inTurn(async () => {
          counted(pagesRead());
          const result = await called(agent, "report_check", {
            mindId,
            task,
            results: supportedFrom(given),
          });
          perReport.push(counted(pagesRead()));
          return result;
        });
        given = reported.refused ? await draw() : reported.given;
      }
      return { kind: "finished", reply: "" };
    });
    const { core, mindId, ended } = await written(run.adapter, lines, { cited: true, log: lines });
    pagesRead();
    await core.checkWithOwnAi(mindId);
    const [end] = await ended();
    counted(pagesRead());
    return { outcome: end?.outcome, perReport, times: [...times.values()] };
  } finally {
    normalised.mockRestore();
  }
}

describe("matching quotes in a check (#3948)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=a check normalises each cited page once, not once for each quote looked for in it in every report (#3948); fails_when=a page's text is normalised again in a later quote, report or draw of the same check
  it.each([111, 201])(
    "normalises each page once in a check of %i sentences",
    async (count) => {
      const { outcome, perReport, times } = await pagesNormalised(count);
      expect(outcome).toBe("landed");
      expect(perReport.length).toBeGreaterThan(1);
      expect(times.length).toBeGreaterThan(0);
      expect(times.filter((each) => each > 1)).toEqual([]);
      expect(perReport.reduce((sum, each) => sum + each, 0)).toBeLessThanOrEqual(times.length);
    },
    120_000,
  );
});
