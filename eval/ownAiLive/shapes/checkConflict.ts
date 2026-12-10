import { join } from "node:path";
import type { CheckConflictReport, ConflictLangRun } from "../checkConflict";
import type { LiveShape } from "../shapeRegistry";

export const shape: LiveShape = {
  name: "check-conflict",
  order: 60,
  async dryRunSetup({ spec }) {
    const env: Record<string, string> = {
      INCARNAMIND_DRY_RUN_DETECT_CONFLICTS: "1",
    };
    if (process.env.INCARNAMIND_DRY_RUN_CONFLICT_OVERRIDE) {
      env.INCARNAMIND_DRY_RUN_CONFLICT_OVERRIDE = process.env.INCARNAMIND_DRY_RUN_CONFLICT_OVERRIDE;
    }
    if (!spec.sealedCheck) return { env };
    return {
      driver: "own-ai-check-driver",
      scenarioDirName: "check-one-scenario",
      env,
    };
  },
  async runDedicated(ctx) {
    const { renderCheckConflictMarkdown, runCheckConflictRepeat } = await import(
      "../checkConflict"
    );
    const runs: ConflictLangRun[] = [];
    for (let repeat = 1; repeat <= ctx.repeats; repeat += 1) {
      const runDataDir = join(ctx.workspaceDir, `data-check-conflict-r${repeat}`);
      const runAppHome = join(ctx.workspaceDir, `app-home-check-conflict-r${repeat}`);
      const host = await ctx.openHost({ dataDir: runDataDir, appHome: runAppHome });
      try {
        const repeatRuns = await runCheckConflictRepeat({
          repeat,
          host,
          programId: ctx.programId,
          sealedCheck: Boolean(ctx.spec.sealedCheck),
          dryRun: ctx.dryRun,
          docsDir: ctx.docsDir,
          runDataDir,
          wireOut: ctx.wireOut,
          langs: [...ctx.langs],
          ...(ctx.mode && { mode: ctx.mode }),
          ...(ctx.model && { model: ctx.model }),
          timeoutMs: ctx.timeoutMs,
        });
        runs.push(...repeatRuns);
      } finally {
        await host.close().catch(() => {});
      }
    }
    const report: CheckConflictReport = {
      program: ctx.programId,
      title: ctx.programTitle,
      host: ctx.hostKind,
      dryRun: ctx.dryRun,
      ...(ctx.mode && { mode: ctx.mode }),
      repeats: ctx.repeats,
      langs: [...ctx.langs],
      startedAt: ctx.startedAt,
      finishedAt: new Date().toISOString(),
      runs,
    };
    return {
      markdown: renderCheckConflictMarkdown(report),
      json: report,
      failed: runs.some((run) => run.errors.length > 0 || run.cases.some((c) => !c.passed)),
    };
  },
};
