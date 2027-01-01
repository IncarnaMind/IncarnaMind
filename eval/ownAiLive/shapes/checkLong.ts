import { join } from "node:path";
import type { LiveShape } from "../shapeRegistry";

export const shape: LiveShape = {
  name: "check-long",
  order: 56,
  recordsReplyTokens: true,
  async dryRunSetup({ spec }) {
    if (!spec.sealedCheck) return undefined;
    return {
      driver: "own-ai-check-driver",
      scenarioDirName: "check-long-scenario",
      env: { INCARNAMIND_DRY_RUN_READS_ROWS: "1" },
    };
  },
  async runDedicated(ctx) {
    if (!ctx.spec.sealedCheck)
      throw new Error(`check-long needs a program that checks in the background: ${ctx.programId}`);
    const { renderCheckLongMarkdown, runCheckLong } = await import("../checkLong");
    const runs: Awaited<ReturnType<typeof runCheckLong>>[] = [];
    for (let repeat = 1; repeat <= ctx.repeats; repeat += 1) {
      for (const lang of ctx.langs) {
        for (const of of ctx.checkTargets ?? ["note", "file"]) {
          for (const sentences of ctx.sentenceCounts ?? [100, 400]) {
            const name = `check-long-${sentences}-${lang}-${of}-r${repeat}`;
            const host = await ctx.openHost({
              dataDir: join(ctx.workspaceDir, `data-${name}`),
              appHome: join(ctx.workspaceDir, `app-home-${name}`),
            });
            try {
              runs.push(
                await runCheckLong({
                  repeat,
                  lang,
                  of,
                  sentences,
                  host,
                  programId: ctx.programId,
                  docsDir: join(ctx.workspaceDir, `docs-${name}`),
                  wireOut: ctx.wireOut,
                  timeoutMs: ctx.timeoutMs,
                }),
              );
            } finally {
              await host.close().catch(() => {});
            }
          }
        }
      }
    }
    const report = {
      program: ctx.programId,
      title: ctx.programTitle,
      dryRun: ctx.dryRun,
      startedAt: ctx.startedAt,
      finishedAt: new Date().toISOString(),
      runs,
    };
    return {
      markdown: renderCheckLongMarkdown(report),
      json: report,
      failed: runs.some((run) => run.errors.length > 0),
    };
  },
};
