import { expect, test } from "@playwright/test";
import { SHOW_AGENT_CONNECTION } from "../../src/shared/agentConnection";
import { runAgentFilm } from "../demo/agentFilmRun";
import { runMeetingFilm } from "../demo/meetingFilmRun";

/*
 * Records full EN and ZH rehearsal takes into Playwright's test output folder so `specs.yml`
 * uploads the raw frames, streams, and take.json files for cutting with `e2e/demo/cutFilm.mjs`.
 * Placed under `e2e/audit/` so regular CI smoke shards ignore it unless explicitly named.
 */

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
test.describe.configure({ mode: "serial" });

for (const language of ["en", "zh-CN"] as const) {
  test(`records the full ${language} rehearsal take (agent + meeting)`, async () => {
    test.setTimeout(600_000);
    const agentOut = test.info().outputPath("rehearsal", language, "agent");
    const meetingOut = test.info().outputPath("rehearsal", language, "meeting");

    const agent = await runAgentFilm({
      language,
      outDir: agentOut,
      rehearse: true,
      recordFilm: true,
    });
    expect(agent.outcome).toBe("exported");

    const meeting = await runMeetingFilm({
      language,
      outDir: meetingOut,
      rehearse: true,
      recordFilm: true,
    });
    expect(meeting.outcome).toBe("notes written, quote opened");
  });
}
