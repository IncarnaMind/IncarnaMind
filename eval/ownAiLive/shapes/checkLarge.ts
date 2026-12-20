import { join } from "node:path";
import type { CheckLargeReport, CheckLargeRunResult } from "../checkLarge";
import type { LiveShape } from "../shapeRegistry";

export const shape: LiveShape = {
  name: "check-large",
  order: 55,
  async dryRunSetup({ spec }) {
    if (!spec.sealedCheck) return undefined;
    return {
      driver: "own-ai-check-driver",
      scenarioDirName: "check-large-scenario",
    };
  },
  async runDedicated(ctx) {
    const [
      { DEFAULT_CHECK_FIRST_DRAW },
      { CHECK_LARGE_SENTENCES, renderCheckLargeMarkdown, runCheckLargeCase },
      { wholeNoteCheckPathOf },
    ] = await Promise.all([
      import("../../../src/core/agents/checkFirstDraw"),
      import("../checkLarge"),
      import("../wholeNoteCheck"),
    ]);
    if (ctx.firstDrawFirstSessionOnly && !ctx.spec.sealedCheck) {
      throw new Error(
        `--first-draw-first-session-only has no effect on ${ctx.programId}: check-large uses the Note's conversation (one session), not parallel background Check sessions.`,
      );
    }
    const firstDraws =
      ctx.firstDraws && ctx.firstDraws.length > 0
        ? [...ctx.firstDraws]
        : [DEFAULT_CHECK_FIRST_DRAW];
    const runs: CheckLargeRunResult[] = [];

    for (let repeat = 1; repeat <= ctx.repeats; repeat += 1) {
      for (const firstDraw of firstDraws) {
        for (const lang of ctx.langs) {
          const runDataDir = join(
            ctx.workspaceDir,
            `data-check-large-fd${firstDraw}-${lang}-r${repeat}`,
          );
          const runAppHome = join(
            ctx.workspaceDir,
            `app-home-check-large-fd${firstDraw}-${lang}-r${repeat}`,
          );
          const corpusDir = join(
            ctx.workspaceDir,
            `corpus-check-large-fd${firstDraw}-${lang}-r${repeat}`,
          );
          const host = await ctx.openHost({
            dataDir: runDataDir,
            appHome: runAppHome,
            sourceOnly: true,
            sourceOnlyReason:
              "check-large sets checkFirstDraw through CoreAdapters and requires source mode (omit --app).",
            checkFirstDraw: firstDraw,
            ...(ctx.firstDrawFirstSessionOnly && { checkFirstDrawFirstSessionOnly: true }),
          });
          try {
            const result = await runCheckLargeCase({
              repeat,
              firstDraw,
              firstDrawFirstSessionOnly: Boolean(ctx.firstDrawFirstSessionOnly),
              lang,
              host,
              programId: ctx.programId,
              sealedCheck: Boolean(ctx.spec.sealedCheck),
              ...(ctx.mode && { mode: ctx.mode }),
              ...(ctx.model && { model: ctx.model }),
              corpusDir,
              runDataDir,
              timeoutMs: ctx.timeoutMs,
            });
            runs.push(result);
          } finally {
            await host.close().catch(() => {});
          }
        }
      }
    }

    const report: CheckLargeReport = {
      program: ctx.programId,
      title: ctx.programTitle,
      checkPath: wholeNoteCheckPathOf(Boolean(ctx.spec.sealedCheck)),
      ...(ctx.mode && { mode: ctx.mode }),
      host: ctx.hostKind,
      dryRun: ctx.dryRun,
      repeats: ctx.repeats,
      firstDraws,
      firstDrawFirstSessionOnly: Boolean(ctx.firstDrawFirstSessionOnly),
      langs: [...ctx.langs],
      sentenceCount: CHECK_LARGE_SENTENCES,
      startedAt: ctx.startedAt,
      finishedAt: new Date().toISOString(),
      runs,
    };
    return {
      markdown: renderCheckLargeMarkdown(report),
      json: report,
      failed: runs.some((r) => r.errors.length > 0 || r.endStatus !== "ended"),
    };
  },
};
