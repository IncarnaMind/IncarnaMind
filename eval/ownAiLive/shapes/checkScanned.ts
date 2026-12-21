import { join } from "node:path";
import type { CheckScannedReport, ScannedLangRun } from "../checkScanned";
import type { LiveShape } from "../shapeRegistry";

export const shape: LiveShape = {
  name: "check-scanned",
  order: 66,
  async dryRunSetup({ spec }) {
    if (!spec.sealedCheck) return undefined;
    return {
      driver: "own-ai-check-driver",
      scenarioDirName: "check-scanned-scenario",
    };
  },
  async runDedicated(ctx) {
    const { renderCheckScannedMarkdown, runCheckScannedLang, scannedPackFor } = await import(
      "../checkScanned"
    );
    const runs: ScannedLangRun[] = [];
    for (let repeat = 1; repeat <= ctx.repeats; repeat += 1) {
      for (const lang of ctx.langs) {
        const runDataDir = join(ctx.workspaceDir, `data-check-scanned-${lang}-r${repeat}`);
        const runAppHome = join(ctx.workspaceDir, `app-home-check-scanned-${lang}-r${repeat}`);
        const pack = scannedPackFor(lang);
        const host = await ctx.openHost({
          dataDir: runDataDir,
          appHome: runAppHome,
          sourceOnly: true,
          sourceOnlyReason:
            "check-scanned injects createFakeTextRecognizer through CoreAdapters and requires source mode (omit --app).",
          scanScript: pack.scanScript,
        });
        try {
          const langRun = await runCheckScannedLang({
            repeat,
            lang,
            host,
            programId: ctx.programId,
            sealedCheck: Boolean(ctx.spec.sealedCheck),
            docsDir: ctx.docsDir,
            runDataDir,
            wireOut: ctx.wireOut,
            ...(ctx.mode && { mode: ctx.mode }),
            ...(ctx.model && { model: ctx.model }),
            timeoutMs: ctx.timeoutMs,
          });
          runs.push(langRun);
        } finally {
          await host.close().catch(() => {});
        }
      }
    }
    const report: CheckScannedReport = {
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
      markdown: renderCheckScannedMarkdown(report),
      json: report,
      failed: runs.some((run) => run.errors.length > 0 || run.cases.some((c) => !c.passed)),
    };
  },
};
