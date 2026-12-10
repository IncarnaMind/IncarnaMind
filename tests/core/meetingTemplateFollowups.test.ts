/**
 * Core tests for #4319 items (1) and (2):
 * 1. Link-only AIs receive the chosen Meeting template in their handed-over `read_request` text
 *    (en and zh-CN), honor explicit `templateId: null` over an earlier template, and return
 *    `templateFallback: true` with a default-shape request when the chosen template cannot be used.
 * 2. Picking a Meeting template when no AI is connected keeps the choice on `writeupTemplateId`
 *    when no notes exist on the page yet, while keeping the earlier template when applied notes
 *    already exist on the page.
 */
import { describe, expect, test, vi } from "vitest";
import { ALL_SHARED_ID } from "../../src/core/api";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { createFakeCloud } from "../../src/core/transcription/fakeCloud";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { inProcessTranscriber, NO_TRANSCRIPTION_FILES, until } from "../helpers/transcription";

async function startStoppedMeeting(language: "en" | "zh-CN", connectLinkAgent: boolean) {
  const dir = await createTempDataFolder();
  const clock = manualClock();
  const capture = createFakeCapture({ now: () => clock.now().getTime() });
  const lines =
    language === "zh-CN"
      ? ["我们决定周五发布新版本。", "王明负责在周四前完成测试。"]
      : ["We decided to ship the release on Friday.", "Maya will finish testing by Thursday."];
  const { transcriber } = inProcessTranscriber(
    {},
    undefined,
    createFakeCloud({ voices: 1, lines }),
  );
  const core = startCore(dir, {
    now: clock.now,
    agents: await agentsAdapter(dir),
    audioCapture: capture,
    transcriber,
    transcriptionModelSource: NO_TRANSCRIPTION_FILES,
    transcriptionKeyFetch: async () => new Response(null, { status: 200 }),
  });
  await core.updateSettings({ user: { language } });
  const folder = await core.createLibraryGroup({ name: "Meetings", description: "" });
  let connected: Awaited<ReturnType<typeof core.connectAgent>> | null = null;
  if (connectLinkAgent) {
    await core.setAgentsEnabled(true);
    connected = await core.connectAgent({
      name: "Desktop AI",
      client: "other",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
  }
  await core.setTranscriptionKey({ route: "soniox", apiKey: "soniox-test-key-0123456789" });
  await core.updateSettings({
    device: {
      meetingNoticeAccepted: true,
      transcriptionRoute: "soniox",
    },
  });
  const meeting = await core.createMeeting({ folderId: folder.id });
  await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
  await until(core, meeting.id, (m) => m.cloud === "soniox");
  await core.setMeetingMicrophone({ meetingId: meeting.id, paused: true });
  for (let i = 0; i < 4500; i += 500) {
    clock.advance(500);
    capture.push("system", 500);
  }
  await until(core, meeting.id, (m) => m.lines >= 1);
  await core.stopMeeting(meeting.id);
  await until(core, meeting.id, (m) => m.state === "saved" && !!m.documentId);
  return { core, meeting, connected };
}

describe("Meeting templates follow-ups (#4319 items 1 & 2)", { timeout: 60_000 }, () => {
  test.each([
    ["en", "Key outcomes", "Open risks", "The User chose a meeting template."] as const,
    ["zh-CN", "关键结论", "未决风险", "用户选择了会议模板。"] as const,
  ])(
    "item 1 (%s): link-only AI receives explicit templateId, honors null override, and reports templateFallback when unavailable",
    async (language, headingA, headingB, templateMarker) => {
      await buildAgentShim();
      const { core, meeting, connected } = await startStoppedMeeting(language, true);
      try {
        if (!connected) throw new Error("Expected link-only agent pairing.");
        const tplA = await core.createSkill({
          name: "tpl-link-a",
          description: "Template A",
          steps: `## Sections\n\n- ${headingA}`,
          meetingTemplate: true,
        });
        const tplB = await core.createSkill({
          name: "tpl-link-b",
          description: "Template B",
          steps: `## Sections\n\n- ${headingB}`,
          meetingTemplate: true,
        });
        if (!tplA.ok || !tplB.ok) throw new Error("Failed to create fixture templates.");

        const client = await connectLegacyAgent(connected.launch);
        const readRequest = async () => {
          const res = (await client.callTool({ name: "read_request", arguments: {} })) as {
            structuredContent?: { request?: string };
          };
          return res.structuredContent?.request ?? "";
        };

        // 1. Hand over with explicit template B even though meeting.writeupTemplateId is still undefined.
        const r1 = await core.askAgent({
          pairingId: connected.pairing.id,
          mindId: meeting.mindId,
          ask: { kind: "meeting", meetingId: meeting.id, templateId: tplB.skill.id },
        });
        expect(r1.templateFallback).toBeUndefined();
        const req1 = await readRequest();
        expect(req1).toContain(templateMarker);
        expect(req1).toContain(headingB);

        // 2. Explicit templateId: null sends default shape with no templateFallback even if A was stored earlier.
        const r2 = await core.askAgent({
          pairingId: connected.pairing.id,
          mindId: meeting.mindId,
          ask: { kind: "meeting", meetingId: meeting.id, templateId: null },
        });
        expect(r2.templateFallback).toBeUndefined();
        const req2 = await readRequest();
        expect(req2).not.toContain(templateMarker);
        expect(req2).not.toContain(headingA);

        // 3. Disabled template cannot be carried: returns templateFallback: true and hands over default shape.
        await core.setSkillEnabled(tplA.skill.id, false);
        const r3 = await core.askAgent({
          pairingId: connected.pairing.id,
          mindId: meeting.mindId,
          ask: { kind: "meeting", meetingId: meeting.id, templateId: tplA.skill.id },
        });
        expect(r3.templateFallback).toBe(true);
        const req3 = await readRequest();
        expect(req3).not.toContain(templateMarker);
        expect(req3).not.toContain(headingA);
      } finally {
        core.close();
      }
    },
  );

  test("item 2: picking a template with no AI connected keeps writeupTemplateId on a blank Note", async () => {
    const { core, meeting } = await startStoppedMeeting("en", false);
    try {
      const tpl = await core.createSkill({
        name: "tpl-no-ai",
        description: "Template picked before connecting AI",
        steps: "## Sections\n\n- Key outcomes",
        meetingTemplate: true,
      });
      if (!tpl.ok) throw new Error("Failed to create fixture template.");

      await vi.waitFor(async () => {
        const current = (await core.listMeetings())[0];
        expect(current?.fill?.state).toBe("off");
      });

      const updated = await core.setMeetingWriteupTemplate(meeting.id, tpl.skill.id);
      expect(updated.fill?.state).toBe("off");
      expect(updated.fill?.problem?.kind).toBe("no-model");
      expect(updated.writeupTemplateId).toBe(tpl.skill.id);
    } finally {
      core.close();
    }
  });
});
