import { expect, test } from "@playwright/test";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import { runAgentFilm } from "./demo/agentFilmRun";
import { runMeetingFilm } from "./demo/meetingFilmRun";

/*
 * Proves the README film rehearsals (`agentFilm.demo.ts`, `meetingFilm.demo.ts`) run to their end
 * on the Note's own conversation with the scripted stand-in for the User's own AI, without
 * producing film files.
 */

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

test("the agent film runs to its end on the Note's own conversation", async () => {
  test.setTimeout(240_000);
  const result = await runAgentFilm({ language: "en", rehearse: true, recordFilm: false });
  expect(result.outcome).toBe("fixed in note");
});

test("the meeting film runs to its end on the Note's own conversation", async () => {
  test.setTimeout(240_000);
  const result = await runMeetingFilm({ language: "en", rehearse: true, recordFilm: false });
  expect(result.outcome).toBe("notes written, quote opened");
});
