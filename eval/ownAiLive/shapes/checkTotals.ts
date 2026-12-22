import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CheckTotalsReport, TotalsFileRun } from "../checkTotals";
import type { LiveShape } from "../shapeRegistry";

const SCENARIO_DIR = "check-totals-scenario";

export const shape: LiveShape = {
  name: "check-totals",
  order: 66,
  async dryRunSetup({ spec, workspaceDir }) {
    if (!spec.sealedCheck) return undefined;
    const { TOTAL_CASES, totalOf } = await import("../checkTotalsCases");
    const wrong = Object.values(TOTAL_CASES)
      .flat()
      .filter((each) => each.kind === "wrong")
      .map(totalOf);
    const scenarioDir = join(workspaceDir, SCENARIO_DIR);
    await mkdir(scenarioDir, { recursive: true });
    await writeFile(join(scenarioDir, "check.json"), JSON.stringify({ wrongTotals: wrong }));
    return { driver: "own-ai-check-driver", scenarioDirName: SCENARIO_DIR };
  },
  async runDedicated(ctx) {
    const { countTotals, renderCheckTotalsMarkdown, runCheckTotalsRepeat } = await import(
      "../checkTotals"
    );
    const runs: TotalsFileRun[] = [];
    for (let repeat = 1; repeat <= ctx.repeats; repeat += 1) {
      const runDataDir = join(ctx.workspaceDir, `data-check-totals-r${repeat}`);
      const runAppHome = join(ctx.workspaceDir, `app-home-check-totals-r${repeat}`);
      const host = await ctx.openHost({ dataDir: runDataDir, appHome: runAppHome });
      try {
        runs.push(
          ...(await runCheckTotalsRepeat({
            repeat,
            host,
            programId: ctx.programId,
            docsDir: ctx.docsDir,
            runDataDir,
            wireOut: ctx.wireOut,
            langs: ctx.langs,
            timeoutMs: ctx.timeoutMs,
          })),
        );
      } finally {
        await host.close().catch(() => {});
      }
    }
    const report: CheckTotalsReport = {
      program: ctx.programId,
      title: ctx.programTitle,
      host: ctx.hostKind,
      dryRun: ctx.dryRun,
      repeats: ctx.repeats,
      langs: ctx.langs,
      startedAt: ctx.startedAt,
      finishedAt: new Date().toISOString(),
      runs,
    };
    return {
      markdown: renderCheckTotalsMarkdown(report),
      json: report,
      failed:
        runs.some((run) => run.errors.length > 0) ||
        countTotals(runs.flatMap((run) => run.totals)).calledWrong > 0,
    };
  },
};
