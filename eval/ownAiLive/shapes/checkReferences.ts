import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CheckReferencesReport, ReferenceFileRun } from "../checkReferences";
import type { LiveShape } from "../shapeRegistry";

const SCENARIO_DIR = "check-references-scenario";

export const shape: LiveShape = {
  name: "check-references",
  order: 65,
  async dryRunSetup({ spec, workspaceDir }) {
    if (!spec.sealedCheck) return undefined;
    const scenarioDir = join(workspaceDir, SCENARIO_DIR);
    await mkdir(scenarioDir, { recursive: true });
    await writeFile(join(scenarioDir, "check.json"), JSON.stringify({ references: "all" }));
    return { driver: "own-ai-check-driver", scenarioDirName: SCENARIO_DIR };
  },
  async runDedicated(ctx) {
    const { renderCheckReferencesMarkdown, runCheckReferencesRepeat } = await import(
      "../checkReferences"
    );
    const runs: ReferenceFileRun[] = [];
    for (let repeat = 1; repeat <= ctx.repeats; repeat += 1) {
      const runDataDir = join(ctx.workspaceDir, `data-check-references-r${repeat}`);
      const runAppHome = join(ctx.workspaceDir, `app-home-check-references-r${repeat}`);
      const host = await ctx.openHost({ dataDir: runDataDir, appHome: runAppHome });
      try {
        runs.push(
          ...(await runCheckReferencesRepeat({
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
    const report: CheckReferencesReport = {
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
      markdown: renderCheckReferencesMarkdown(report),
      json: report,
      failed: runs.some((run) => run.errors.length > 0),
    };
  },
};
