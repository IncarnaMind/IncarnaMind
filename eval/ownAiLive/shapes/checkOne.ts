import { join } from "node:path";
import type { CheckOneReport } from "../checkOne";
import type { LiveShape } from "../shapeRegistry";

function renderCheckOneSweepMarkdown(
  reports: readonly CheckOneReport[],
  defaultFirstDraw: number,
  formatToolCounts: (counts: Readonly<Record<string, number>>) => string,
): string {
  const first = reports[0];
  if (!first) return "# One-sentence Check Profile\n";
  const fmtMs = (ms: number | null | undefined) =>
    ms === null || ms === undefined ? "—" : `${(ms / 1000).toFixed(2)}s (${ms}ms)`;
  const lines: string[] = [
    `# One-sentence Check First-Draw Sweep — ${first.title} (\`${first.program}\`)`,
    "",
    "| Repeat | First draw | firstMarkMs | longestGapMs | totalMs | Draw-0 sents | Draw-0 bytes | Right | Wrong | Never reported | Requests by Tool |",
    "| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const report of reports) {
    const m = report.steps.find((step) => step.id === "whole-note")?.wholeMetrics;
    lines.push(
      `| ${report.repeat ?? 1} | ${report.firstDraw ?? defaultFirstDraw} | ${fmtMs(m?.firstMarkMs)} | ${fmtMs(m?.longestGapMs)} | ${fmtMs(m?.totalMs)} | ${m?.firstDrawSentences ?? "—"} | ${m?.firstDrawBytes ?? "—"} | ${m?.right ?? "—"} | ${m?.wrong ?? "—"} | ${m?.neverReported ?? "—"} | ${m ? formatToolCounts(m.requestsByTool).replaceAll("|", "\\|") : "—"} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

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
    const [
      { DEFAULT_CHECK_FIRST_DRAW },
      { formatToolCounts },
      { renderCheckOneMarkdown, runCheckOne },
    ] = await Promise.all([
      import("../../../src/core/agents/checkFirstDraw"),
      import("../checkMarkMetrics"),
      import("../checkOne"),
    ]);
    const hasSweep = (ctx.firstDraws !== undefined && ctx.firstDraws.length > 0) || ctx.repeats > 1;
    const firstDraws =
      ctx.firstDraws && ctx.firstDraws.length > 0 ? [...ctx.firstDraws] : [undefined];
    const reports: CheckOneReport[] = [];

    for (let repeat = 1; repeat <= ctx.repeats; repeat += 1) {
      for (const firstDraw of firstDraws) {
        const suffix =
          firstDraw !== undefined || ctx.firstDrawFirstSessionOnly || ctx.repeats > 1
            ? `-fd${firstDraw ?? DEFAULT_CHECK_FIRST_DRAW}${ctx.firstDrawFirstSessionOnly ? "-fso" : ""}-r${repeat}`
            : "";
        const runDataDir = join(ctx.workspaceDir, `data-check-one${suffix}`);
        const runAppHome = join(ctx.workspaceDir, `app-home-check-one${suffix}`);
        const needsSource = firstDraw !== undefined || Boolean(ctx.firstDrawFirstSessionOnly);
        const host = await ctx.openHost({
          dataDir: runDataDir,
          appHome: runAppHome,
          ...(needsSource && {
            sourceOnly: true,
            sourceOnlyReason:
              "--first-draw and --first-draw-first-session-only set CoreAdapters options and require source mode (omit --app).",
            ...(firstDraw !== undefined && { checkFirstDraw: firstDraw }),
            ...(ctx.firstDrawFirstSessionOnly && { checkFirstDrawFirstSessionOnly: true }),
          }),
        });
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
            ...(firstDraw !== undefined && { firstDraw }),
            ...(ctx.firstDrawFirstSessionOnly && { firstDrawFirstSessionOnly: true }),
            repeat,
            timeoutMs: ctx.timeoutMs,
          });
          reports.push(report);
        } finally {
          await host.close().catch(() => {});
        }
      }
    }

    if (!hasSweep && reports.length === 1 && reports[0]) {
      return {
        markdown: renderCheckOneMarkdown(reports[0]),
        json: reports[0],
        failed: reports[0].steps.some((step) => step.errors.length > 0),
      };
    }

    const combinedMarkdown = [
      renderCheckOneSweepMarkdown(reports, DEFAULT_CHECK_FIRST_DRAW, formatToolCounts),
      ...reports.map((each) => renderCheckOneMarkdown(each)),
    ].join("\n---\n\n");
    return {
      markdown: combinedMarkdown,
      json: {
        program: ctx.programId,
        title: ctx.programTitle,
        host: ctx.hostKind,
        dryRun: ctx.dryRun,
        repeats: ctx.repeats,
        firstDraws: firstDraws.map((each) => each ?? DEFAULT_CHECK_FIRST_DRAW),
        firstDrawFirstSessionOnly: Boolean(ctx.firstDrawFirstSessionOnly),
        startedAt: ctx.startedAt,
        finishedAt: new Date().toISOString(),
        runs: reports,
      },
      failed: reports.some((report) => report.steps.some((step) => step.errors.length > 0)),
    };
  },
};
