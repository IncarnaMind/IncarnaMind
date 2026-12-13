import { join } from "node:path";
import type { LiveShape } from "../shapeRegistry";

export const shape: LiveShape = {
  name: "check-one",
  order: 50,
  async dryRunSetup({ spec }) {
    if (!spec.sealedCheck) return undefined;
    return {
      driver: "own-ai-check-driver",
      scenarioDirName: "check-one-scenario",
    };
  },
  async runDedicated(ctx) {
    const { renderCheckOneMarkdown, runCheckOne } = await import("../checkOne");
    const runDataDir = join(ctx.workspaceDir, "data-check-one");
    const runAppHome = join(ctx.workspaceDir, "app-home-check-one");
    const host = await ctx.openHost({ dataDir: runDataDir, appHome: runAppHome });
    try {
      const report = await runCheckOne({
        host,
        programId: ctx.programId,
        programTitle: ctx.programTitle,
        sealedCheck: Boolean(ctx.spec.sealedCheck),
        hostKind: ctx.hostKind,
        dryRun: ctx.dryRun,
        docsDir: ctx.docsDir,
        docPaths: ctx.docPaths,
        runDataDir,
        wireOut: ctx.wireOut,
        ...(ctx.mode && { mode: ctx.mode }),
        ...(ctx.model && { model: ctx.model }),
        timeoutMs: ctx.timeoutMs,
      });
      return {
        markdown: renderCheckOneMarkdown(report),
        json: report,
        failed: report.steps.some((step) => step.errors.length > 0),
      };
    } finally {
      await host.close().catch(() => {});
    }
  },
};
