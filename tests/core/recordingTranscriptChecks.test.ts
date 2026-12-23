/** A Note checked against its own Transcript while the meeting records on (#5048). */
import { beforeAll, expect, test, vi } from "vitest";
import type { CoreAdapters } from "../../src/core/adapters";
import type { OwnAiCheckEnd } from "../../src/core/api";
import { claimCheckShown } from "../../src/shared/claimChecks";
import { versionsNow } from "../../src/shared/readAlike";
import { buildAgentShim } from "../helpers/agents";
import { reading } from "../helpers/changingSources";
import { resultsIn } from "../helpers/checkedFiles";
import { startLiveAgentMeeting } from "../helpers/liveAgentMeeting";
import { typeLine } from "../helpers/meetingOwnAi";
import { connectToMind } from "../helpers/mindClient";
import { runner } from "../helpers/ownRunShared";
import { until } from "../helpers/transcription";

const SAID = "The launch is on Friday.";
const NEVER_SAID = "The budget is approved.";
const LATER = ["Ana books the room.", "Press waits for the date.", "We meet again next week."];

beforeAll(buildAgentShim, 60_000);

// protects=while a meeting records, a result with a quote from its Transcript stays however its newest lines are taken in (the quote opened, the AI searching for a second check as for a second question, the end), and a sentence found nowhere is out of date only once the recording ends; fails_when=a line said after the check marks its results, or the end leaves a sentence found nowhere as it was
test("a check of a Note stands while its meeting records on", { timeout: 60_000 }, async () => {
  const asked: string[] = [];
  const own = runner(async (agent, request) => {
    await agent.callTool({ name: "search", arguments: { query: "launch" } });
    return reading(asked)(agent, request);
  });
  const { core, meeting, push } = await startLiveAgentMeeting(
    vi.fn<NonNullable<CoreAdapters["summarizeWithMeetingAgent"]>>(),
    false,
    [SAID, ...LATER],
    "claude-code",
    { ownAi: own.adapter },
  );
  const { mindId } = meeting;
  const ends: OwnAiCheckEnd[] = [];
  core.on("agents.ownCheck", (end) => ends.push(end));
  // The Documents as the window has them: told of each change, never asking again.
  const held = new Map((await core.listDocuments()).map((each) => [each.id, each]));
  core.on("document.status", (document) => held.set(document.id, document));
  const check = async () => {
    const before = ends.length;
    expect(await core.checkWithOwnAi(mindId)).toMatchObject({ kind: "started" });
    await vi.waitFor(() => expect(ends.length).toBeGreaterThan(before), { timeout: 20_000 });
  };
  const transcript = async () => {
    const id = (await core.listMeetings())[0]?.transcript?.documentId;
    const document = (await core.listDocuments()).find((each) => each.id === id);
    if (document?.status !== "ready") throw new Error(`Not read: ${document?.status}`);
    return document;
  };
  const says = async (lines: number) => {
    push(2500);
    await until(core, meeting.id, (each) => each.lines >= lines);
  };
  /** Each checked sentence as the Note shows it. */
  const shown = async () => {
    const versions = versionsNow([...held.values()]);
    const client = await connectToMind(core, mindId);
    const { folderId } = (await core.listMinds()).find((each) => each.id === mindId) ?? {};
    return Object.fromEntries(
      resultsIn(client).map(({ sentence, check: each }) => [
        sentence,
        claimCheckShown(each as Parameters<typeof claimCheckShown>[0], {
          text: sentence,
          versions,
          folderId: folderId ?? null,
          scope: null,
          footing: new Map(),
        }).state,
      ]),
    );
  };
  /** Has the newest lines taken in one way, and waits until they are. */
  const takesIn = async (take: () => Promise<unknown>) => {
    const { contentHash } = await transcript();
    await take();
    await vi.waitFor(async () => expect((await transcript()).contentHash).not.toBe(contentHash), {
      timeout: 10_000,
    });
  };
  try {
    await says(1);
    await vi.waitFor(transcript);
    await typeLine(core, mindId, SAID);
    await typeLine(core, mindId, NEVER_SAID);
    await check();
    const standing = { [SAID]: "supported", [NEVER_SAID]: "unsupported" };
    expect(await shown()).toEqual(standing);
    expect(asked).toEqual([SAID, NEVER_SAID]);

    await says(2);
    await takesIn(async () => core.openDocumentFile((await transcript()).id));
    expect(await shown()).toEqual(standing);
    expect(await core.documentsAddedSinceChecks(mindId)).toEqual([]);

    await typeLine(core, mindId, "Ana books the room.");
    await says(3);
    await takesIn(check);
    expect(await shown()).toEqual({ ...standing, "Ana books the room.": "supported" });

    asked.length = 0;
    await core.stopMeeting(meeting.id);
    await until(core, meeting.id, (each) => each.state === "saved");
    await vi.waitFor(async () =>
      expect(await shown()).toEqual({
        [SAID]: "supported",
        [NEVER_SAID]: "needs-recheck",
        "Ana books the room.": "supported",
      }),
    );
    await check();
    expect(asked).toEqual([NEVER_SAID]);
    expect(await shown()).toMatchObject({ [NEVER_SAID]: "unsupported" });
  } finally {
    core.close();
  }
});
