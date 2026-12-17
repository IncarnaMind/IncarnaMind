/**
 * Write notes pressed the moment a recording is saved writes the template's section names in the
 * call's language, as the notes are, whatever the interface's (#4319): it waits for the
 * Transcript as the notes written here do before it tells the language.
 */
import { expect, test, vi } from "vitest";
import type { CoreAdapters, OwnAiRunner } from "../../src/core/adapters";
import { startLiveAgentMeeting } from "../helpers/liveAgentMeeting";
import { until } from "../helpers/transcription";

test("A Write notes pressed as the recording is saved names the sections in the call's language", async () => {
  const prompts: string[] = [];
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    purge: async () => true,
    choosesModes: (client: string) => client === "claude-code",
    async run(request) {
      prompts.push(request.prompt);
      request.started?.();
      return { kind: "finished", reply: "Notes written." };
    },
  };
  const started = await startLiveAgentMeeting(
    vi.fn<NonNullable<CoreAdapters["summarizeWithMeetingAgent"]>>(),
    false,
    ["我们决定周五发布新版。", "请王明在周四前完成回归测试。"],
    "claude-code",
    { ownAi: runner, paths: { builtInSkills: "resources/skills" } },
  );
  try {
    await started.core.updateSettings({ user: { language: "en" } });
    const team = (await started.core.listSkills()).find(
      (each) => each.name === "meeting-team" && each.meetingTemplate,
    );
    if (!team) throw new Error("The built-in Team sync template is missing.");
    started.push(4500);
    await until(started.core, started.meeting.id, (state) => state.lines >= 1);
    await started.core.stopMeeting(started.meeting.id);
    await until(
      started.core,
      started.meeting.id,
      (state) => state.state === "saved" && !!state.documentId,
    );
    const asked = await started.core.askInNote({
      mindId: started.meeting.mindId,
      words: "Write the notes from the call using the “Team sync” template",
      purpose: { kind: "meeting-notes", templateId: team.id },
    });
    expect(asked).toMatchObject({ kind: "started" });
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    expect(prompts[0]).toContain('["工作进展","已作决定","遇到的阻碍","下一步及负责人"]');
    expect(prompts[0]).toContain("Write the notes in Simplified Chinese, whatever language");
  } finally {
    started.core.close();
  }
});
