import { join } from "node:path";
import type { LiveShape } from "../shapeRegistry";

/** `EVAL_LONG_MEETING_MINUTES=60` runs one length; all three by default. */
function minutesWanted(): number[] | undefined {
  const raw = process.env.EVAL_LONG_MEETING_MINUTES;
  if (!raw) return undefined;
  const minutes = raw
    .split(",")
    .map((each) => Number(each.trim()))
    .filter((each) => Number.isInteger(each) && each > 0);
  if (minutes.length === 0) throw new Error(`EVAL_LONG_MEETING_MINUTES has no minutes: "${raw}"`);
  return minutes;
}

export const shape: LiveShape = {
  name: "long-meeting-notes",
  order: 72,
  async runDedicated(ctx) {
    const { renderLongMeetingNotesMarkdown, runLongMeetingNotes } = await import(
      "../longMeetingNotes"
    );
    const minutes = minutesWanted();
    const report = await runLongMeetingNotes({
      async openHost(length, run) {
        const runDataDir = join(ctx.workspaceDir, `data-long-meeting-${run}-${length}`);
        const host = await ctx.openHost({
          dataDir: runDataDir,
          appHome: join(ctx.workspaceDir, `app-home-long-meeting-${run}-${length}`),
          sourceOnly: true,
          sourceOnlyReason:
            "--shapes long-meeting-notes requires source mode (omit --app) so it can seed a meeting Transcript.",
          enableSeededMeetings: true,
        });
        return { host, runDataDir };
      },
      programId: ctx.programId,
      programTitle: ctx.programTitle,
      dryRun: ctx.dryRun,
      wireOut: ctx.wireOut,
      ...(minutes ? { minutes } : {}),
      ...(ctx.programId === "custom-acp" ? { customAcpCommand: ctx.tapShim } : {}),
      ...(ctx.mode && { mode: ctx.mode }),
      ...(ctx.model && { model: ctx.model }),
      timeoutMs: ctx.timeoutMs,
      ...(ctx.conversationFiles && { conversationFiles: true }),
    });
    return {
      markdown: renderLongMeetingNotesMarkdown(report),
      json: report,
      failed: report.runs.some((run) => run.errors.length > 0),
    };
  },
};
