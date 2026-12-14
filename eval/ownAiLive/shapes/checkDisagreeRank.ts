import { join } from "node:path";
import type { LiveShape } from "../shapeRegistry";

export const shape: LiveShape = {
  name: "check-disagree-rank",
  order: 65,
  async dryRunSetup({ spec }) {
    const env: Record<string, string> = {
      INCARNAMIND_DRY_RUN_DETECT_CONFLICTS: "1",
    };
    if (!spec.sealedCheck) return { env };
    return {
      driver: "own-ai-check-driver",
      scenarioDirName: "check-one-scenario",
      env,
    };
  },
  async runDedicated(ctx) {
    const { renderCheckDisagreeRankMarkdown, runCheckDisagreeRank } = await import(
      "../checkDisagreeRank"
    );
    const runDataDir = join(ctx.workspaceDir, "data-check-disagree-rank");
    const runAppHome = join(ctx.workspaceDir, "app-home-check-disagree-rank");
    const host = await ctx.openHost({ dataDir: runDataDir, appHome: runAppHome });
    try {
      const report = await runCheckDisagreeRank({
        host,
        programId: ctx.programId,
        programTitle: ctx.programTitle,
        sealedCheck: Boolean(ctx.spec.sealedCheck),
        hostKind: ctx.hostKind,
        dryRun: ctx.dryRun,
        docsDir: ctx.docsDir,
        wireOut: ctx.wireOut,
        ...(ctx.mode && { mode: ctx.mode }),
        ...(ctx.model && { model: ctx.model }),
        timeoutMs: ctx.timeoutMs,
      });
      return {
        markdown: renderCheckDisagreeRankMarkdown(report),
        json: report,
        failed: report.errors.length > 0,
      };
    } finally {
      await host.close().catch(() => {});
    }
  },
};
