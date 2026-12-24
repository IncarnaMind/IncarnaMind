import { join } from "node:path";
import type { LiveShape } from "../shapeRegistry";

/** `EVAL_MEETING_CALLS=en-weekly,zh-weekly` runs those calls; all four by default. */
export const shape: LiveShape = {
  name: "meeting-tasks",
  order: 73,
  async dryRunSetup({ spec }) {
    if (!spec.sealedCheck) return undefined;
    return { driver: "own-ai-check-driver", scenarioDirName: "meeting-tasks-scenario" };
  },
  async runDedicated(ctx) {
    const { CALL_IDS } = await import("../meetingTasks/call");
    const { renderMeetingTasksMarkdown, runMeetingTasks } = await import("../meetingTasks/run");
    const asked = process.env.EVAL_MEETING_CALLS?.split(",").map((each) => each.trim());
    const calls = asked ? CALL_IDS.filter((id) => asked.includes(id)) : CALL_IDS;
    if (asked && calls.length !== asked.length) {
      throw new Error(`EVAL_MEETING_CALLS takes ${CALL_IDS.join(", ")}: got "${asked.join(",")}"`);
    }
    const report = await runMeetingTasks({
      async openHost(call, run) {
        const runDataDir = join(ctx.workspaceDir, `data-tasks-${call}-${run}`);
        const host = await ctx.openHost({
          dataDir: runDataDir,
          appHome: join(ctx.workspaceDir, `app-home-tasks-${call}-${run}`),
          sourceOnly: true,
          sourceOnlyReason:
            "--shapes meeting-tasks requires source mode (omit --app) so it can seed a meeting Transcript.",
          enableSeededMeetings: true,
          tellSpeakersApart: true,
        });
        return { host, runDataDir };
      },
      calls,
      repeats: ctx.repeats,
      programId: ctx.programId,
      programTitle: ctx.programTitle,
      sealedCheck: Boolean(ctx.spec.sealedCheck),
      dryRun: ctx.dryRun,
      wireOut: ctx.wireOut,
      ...(ctx.mode && { mode: ctx.mode }),
      ...(ctx.model && { model: ctx.model }),
      timeoutMs: ctx.timeoutMs,
      checkAfter: Boolean(ctx.checkAfter),
    });
    return {
      markdown: renderMeetingTasksMarkdown(report),
      json: report,
      failed: report.notes.some((note) => note.errors.length > 0),
    };
  },
};
