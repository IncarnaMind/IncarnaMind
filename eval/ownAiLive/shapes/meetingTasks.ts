import { join } from "node:path";
import { type CallId, CALL_IDS as EVERY_CALL, readCall } from "../meetingTasks/call";
import type { LiveShape } from "../shapeRegistry";

/** The call whose Transcript the request carries, by its first line. */
const callIn = (prompt: string): CallId | undefined =>
  EVERY_CALL.find((id) => prompt.includes(readCall(id).lines[0]?.text ?? "\0"));

/** `--calls en-weekly,zh-weekly` runs those calls; else `--langs en` or `zh` picks its two. */
export const shape: LiveShape = {
  name: "meeting-tasks",
  order: 73,
  async dryRunSetup({ spec, again }) {
    // `dryRun` below answers when Write notes is pressed again: that driver writes no tasks.
    if (!spec.sealedCheck || again) return undefined;
    return { driver: "own-ai-check-driver", scenarioDirName: "meeting-tasks-scenario" };
  },
  async runDedicated(ctx) {
    const { CALL_IDS, CALLS } = await import("../meetingTasks/call");
    const { renderMeetingTasksMarkdown, runMeetingTasks } = await import("../meetingTasks/run");
    const asked = ctx.calls;
    const calls = CALL_IDS.filter((id) =>
      asked ? asked.includes(id) : ctx.langs.some((lang) => CALLS[id].lang.startsWith(lang)),
    );
    if (asked && calls.length !== asked.length) {
      throw new Error(`--calls takes ${CALL_IDS.join(", ")}: got "${asked.join(",")}"`);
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
      ...(ctx.programId === "custom-acp" && { customAcpCommand: ctx.tapShim }),
      timeoutMs: ctx.timeoutMs,
      checkAfter: Boolean(ctx.checkAfter),
      again: Boolean(ctx.again),
      transcriptAsFile: Boolean(ctx.transcriptAsFile),
    });
    return {
      markdown: renderMeetingTasksMarkdown(report),
      json: report,
      failed: report.notes.some((note) => note.errors.length > 0),
    };
  },
  // Lists every task, and pressed again lists them all again beside what it must keep.
  dryRun: {
    priority: 200,
    matchNote: (prompt) => prompt.includes("<preloaded-transcript-data>") && !!callIn(prompt),
    async handleNote({ session, mindId, promptText, emitReply }) {
      const { TRUTH } = await import("../meetingTasks/truth");
      const call = callIn(promptText);
      if (!session.mcp || !call) return;
      const tasks = TRUTH[call].items.filter((item) => item.kind === "task");
      const text = `## ${call.startsWith("zh") ? "待办" : "Action items"}\n\n${tasks.map((item) => `- ${item.what}`).join("\n")}`;
      const read = await session.mcp.callTool("read_mind", { mindId, named: true });
      const earlier = [...String(read.markdown ?? "").matchAll(/^(¶\d+) (?!\()\S/gm)].map(
        ([, paragraph]) => ({ paragraph, remove: true }),
      );
      await session.mcp.callTool("propose_changes", {
        mindId,
        version: read.version,
        changes: [{ paragraph: "¶end+", text }, ...earlier],
      });
      emitReply("Done.");
    },
  },
};
