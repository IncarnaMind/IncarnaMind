import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CheckTotalsReport, TotalsFileRun } from "../checkTotals";
import type { LiveShape } from "../shapeRegistry";

const SCENARIO_DIR = "check-totals-scenario";
/** The totals a scripted program that checks in its own app says don't add up. */
const WRONG_TOTALS = "INCARNAMIND_DRY_RUN_WRONG_TOTALS";

interface AskedLine {
  n: number;
  text: string;
  sums?: { id: number; total: string }[];
}

export const shape: LiveShape = {
  name: "check-totals",
  order: 66,
  async dryRunSetup({ spec, workspaceDir }) {
    const { TOTAL_CASES, totalOf } = await import("../checkTotalsCases");
    const wrong = Object.values(TOTAL_CASES)
      .flat()
      .filter((each) => each.kind === "wrong")
      .map(totalOf);
    if (!spec.sealedCheck) return { env: { [WRONG_TOTALS]: JSON.stringify(wrong) } };
    const scenarioDir = join(workspaceDir, SCENARIO_DIR);
    await mkdir(scenarioDir, { recursive: true });
    await writeFile(join(scenarioDir, "check.json"), JSON.stringify({ wrongTotals: wrong }));
    return { driver: "own-ai-check-driver", scenarioDirName: SCENARIO_DIR };
  },
  async runDedicated(ctx) {
    const { countTotals, renderCheckTotalsMarkdown, runCheckTotalsRepeat } = await import(
      "../checkTotals"
    );
    const sealedCheck = Boolean(ctx.spec.sealedCheck);
    const runs: TotalsFileRun[] = [];
    for (let repeat = 1; repeat <= ctx.repeats; repeat += 1) {
      const runDataDir = join(ctx.workspaceDir, `data-check-totals-r${repeat}`);
      const runAppHome = join(ctx.workspaceDir, `app-home-check-totals-r${repeat}`);
      const host = await ctx.openHost({
        dataDir: runDataDir,
        appHome: runAppHome,
        ...(!sealedCheck && {
          sourceOnly: true,
          sourceOnlyReason: `${ctx.programTitle} checks a file in its own app, which this shape runs in source mode only (omit --app).`,
        }),
      });
      try {
        runs.push(
          ...(await runCheckTotalsRepeat({
            repeat,
            host,
            programId: ctx.programId,
            sealedCheck,
            docsDir: ctx.docsDir,
            runDataDir,
            wireOut: ctx.wireOut,
            langs: ctx.langs,
            ...(ctx.mode && { mode: ctx.mode }),
            ...(ctx.model && { model: ctx.model }),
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
  dryRun: {
    priority: 121,
    matchNote: (promptText) =>
      Boolean(process.env[WRONG_TOTALS]) && /mindId: file:[0-9a-f-]+/i.test(promptText),
    async handleNote({ session, sessionId, promptText, emitReply, helpers }) {
      const mindId = promptText.match(/mindId: (file:[0-9a-f-]+)/i)?.[1];
      if (!mindId || !session.mcp) {
        emitReply("No file check target found.");
        return;
      }
      const wrong: string[] = JSON.parse(process.env[WRONG_TOTALS] ?? "[]");
      await helpers.requestPermission(
        sessionId,
        `check-totals-${helpers.nextId()}`,
        "check_mind_yourself",
        "read",
        { mindId },
      );
      let marked = 0;
      let batch = await session.mcp.callTool("check_mind_yourself", { mindId });
      for (let calls = 0; calls < 80 && typeof batch.task === "string"; calls += 1) {
        const lines = (Array.isArray(batch.sentences) ? batch.sentences : []) as AskedLine[];
        if (lines.length === 0) {
          batch = await session.mcp.callTool("check_mind_yourself", { mindId, task: batch.task });
          continue;
        }
        batch = await session.mcp.callTool("report_check", {
          mindId,
          task: batch.task,
          results: lines.map(({ n, sums = [] }) => {
            const gaps = sums.filter(({ total }) => wrong.includes(total)).map(({ id }) => id);
            return { n, verdict: "not found", ...(gaps.length > 0 && { doesntAddUp: gaps }) };
          }),
        });
        marked += lines.length;
      }
      emitReply(`Checked ${marked} sentence(s).`);
    },
  },
};
