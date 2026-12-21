import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import type { CoreAdapters } from "../../src/core/adapters";
import { prepareCallHelp } from "../../src/core/meetings/agentHelp";
import { asOlderHostedConnection } from "../helpers/agents";
import { startLiveAgentMeeting } from "../helpers/liveAgentMeeting";
import { until } from "../helpers/transcription";

const monday = "The launch is on Monday.";
const corrections = "We changed it to Friday.";
type Run = NonNullable<CoreAdapters["summarizeWithMeetingAgent"]>;
const response = JSON.stringify({
  lines: [
    { text: "Friday.", source: 2 },
    { text: "Invented.", source: 99 },
  ],
});

async function pressSelectedAgent(
  client: "claude-code" | "codex",
  after?: (
    core: Awaited<ReturnType<typeof startLiveAgentMeeting>>["core"],
    ids: { conversationId: string; answerId: string },
    run: ReturnType<typeof vi.fn<Run>>,
  ) => Promise<void>,
) {
  const run = vi.fn<Run>(async () => response);
  const { core, pairing, meeting, push } = await startLiveAgentMeeting(
    run,
    false,
    [monday, corrections],
    client,
  );
  try {
    expect(await core.listChatProviders()).toHaveLength(0);
    await core.updateSettings({
      device: { meetingNotesAgentId: null, meetingCallHelpAgentId: pairing.id },
    });
    push(4500);
    await until(core, meeting.id, (state) => state.lines >= 2);
    expect(run).not.toHaveBeenCalled();
    const press = await core.askMeetingQuestion({
      meetingId: meeting.id,
      text: "What was decided?",
    });
    expect(press.asked).toBe(true);
    if (!press.asked) throw Error("missing answer");
    expect(run).toHaveBeenCalledTimes(1);
    const request = run.mock.calls[0]?.[0];
    expect(request).toMatchObject({ client, purpose: "call-help" });
    expect(JSON.parse(request?.prompt ?? "{}")).toEqual({
      question: "What was decided?",
      speech: [
        { source: 1, speaker: expect.any(String), text: monday },
        { source: 2, speaker: expect.any(String), text: corrections },
      ],
    });
    const { messages } = await core.getConversation(press.conversation.id);
    expect(messages.find((each) => each.id === press.answerId)).toMatchObject({
      status: "done",
      text: "Friday. [^1]",
      steps: { meetingHelpAgent: { pairingId: pairing.id, meetingId: meeting.id } },
      citations: [{ marker: 1, check: "found", quote: corrections, location: { kind: "time" } }],
    });
    await after?.(core, { conversationId: press.conversation.id, answerId: press.answerId }, run);
  } finally {
    core.close();
  }
}

test.each(["claude-code", "codex"] as const)(
  "a panel press uses only the selected %s and verifies its cited speech",
  async (client) => {
    await pressSelectedAgent(client);
  },
);

test("revoking access during an external answer cancels it before it reaches the thread", async () => {
  const delayed = Promise.withResolvers<string>();
  const run = vi.fn<Run>(() => delayed.promise);
  const { core, pairing, meeting, push } = await startLiveAgentMeeting(run, false, [monday]);
  try {
    await core.updateSettings({ device: { meetingCallHelpAgentId: pairing.id } });
    push(2500);
    await until(core, meeting.id, (state) => state.lines > 0);
    const answer = core.askMeetingHelp({ meetingId: meeting.id, kind: "sum" });
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    const queued = core.askMeetingQuestion({ meetingId: meeting.id, text: "What was decided?" });
    await core.updateSettings({ device: { meetingCallHelpAgentId: null } });
    await core.updateSettings({ device: { meetingCallHelpAgentId: pairing.id } });
    expect(run.mock.calls[0]?.[0].signal.aborted).toBe(true);
    delayed.resolve(response);
    await expect(answer).rejects.toThrow();
    await expect(queued).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
    expect(await core.listConversations()).toHaveLength(0);
  } finally {
    delayed.resolve(response);
    core.close();
  }
});

test("summary consent does not enable Call Help, and an explicit press with no speech uses no AI", async () => {
  const run = vi.fn<Run>(async () => response);
  const { dir, core, pairing, meeting } = await startLiveAgentMeeting(run, true, [monday]);
  try {
    asOlderHostedConnection(dir, pairing.id, "check-only");
    expect(
      await core.askMeetingQuestion({ meetingId: meeting.id, text: "What did we decide?" }),
    ).toMatchObject({ asked: false });
    await core.updateSettings({ device: { meetingCallHelpAgentId: pairing.id } });
    const press = await core.askMeetingQuestion({
      meetingId: meeting.id,
      text: "What did we decide?",
    });
    if (!press.asked) throw Error("missing answer");
    expect((await core.getConversation(press.conversation.id)).messages.at(-1)).toMatchObject({
      text: expect.stringContaining("not contain enough information"),
      steps: { sentAt: null },
      citations: [],
    });
    expect(run).not.toHaveBeenCalled();
  } finally {
    core.close();
  }
});

test("a new Codex connection answers a typed Call Help question without asking, while nothing in a meeting starts by itself (#4850)", async () => {
  const run = vi.fn<Run>(async () => response);
  const { core, pairing, meeting, push, summary } = await startLiveAgentMeeting(
    run,
    false,
    [monday, corrections],
    "codex",
  );
  try {
    const consents: string[] = [];
    core.on("consent.requested", (req) => consents.push(`${req.flow.id}:${req.flow.service.id}`));

    // Pushing speech during the call starts nothing on its own (meetingSummaryRoute is null).
    push(4500);
    await until(core, meeting.id, (state) => state.lines >= 2);
    expect(run).not.toHaveBeenCalled();
    expect(await summary()).toBeUndefined();

    // A typed Call Help question uses the new Codex connection with no consent dialog.
    const press = await core.askMeetingQuestion({
      meetingId: meeting.id,
      text: "What was decided?",
    });
    expect(press.asked).toBe(true);
    if (!press.asked) throw Error("missing answer");
    expect(consents).toEqual([]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).toMatchObject({ client: "codex", purpose: "call-help" });
    const { messages } = await core.getConversation(press.conversation.id);
    expect(messages.find((each) => each.id === press.answerId)).toMatchObject({
      status: "done",
      steps: { meetingHelpAgent: { pairingId: pairing.id, meetingId: meeting.id } },
    });

    // Stopping the meeting starts no summary or notes fill on its own because of connecting.
    await core.stopMeeting(meeting.id);
    await until(core, meeting.id, (state) => state.state === "saved");
    await vi.waitFor(async () => {
      const fill = (await core.listMeetings()).find((each) => each.id === meeting.id)?.fill;
      expect(fill?.state).toBe("own-ai");
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(await summary()).toBeUndefined();
  } finally {
    core.close();
  }
});

test("a document-only button never invents a library check and excluding the transcript prevents further use", async () => {
  const run = vi.fn<Run>(async () => response);
  const { core, pairing, meeting, push } = await startLiveAgentMeeting(run, false, [monday]);
  try {
    await core.updateSettings({ device: { meetingCallHelpAgentId: pairing.id } });
    push(2500);
    await until(core, meeting.id, (state) => state.lines > 0 && !!state.documentId);
    const press = await core.askMeetingHelp({ meetingId: meeting.id, kind: "check" });
    if (!press.asked) throw Error("missing answer");
    expect((await core.getConversation(press.conversation.id)).messages.at(-1)).toMatchObject({
      citations: [],
      steps: { sentAt: null },
    });
    const transcript = (await core.listMeetings())[0]?.transcript?.documentId;
    if (!transcript) throw Error("missing transcript");
    await core.setNotCited(transcript, true);
    await expect(
      core.askMeetingQuestion({ meetingId: meeting.id, text: "When is the launch?" }),
    ).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  } finally {
    core.close();
  }
});

test("a press excludes older transcript matches and unrelated speech outside the matching exchange", () => {
  const cues = [
    [1000, "Original launch was Sunday."],
    [700000, "We need a new launch date."],
    [702000, "Friday works."],
    [704000, "The meeting room is available."],
    [706000, "My personal email changed."],
  ] as const;
  const request = prepareCallHelp(
    cues.map(([startMs, text]) => ({ startMs, endMs: startMs + 1000, text, speaker: null })),
    "launch",
    "question",
    [],
  );
  expect(JSON.parse(request.prompt).speech.map((row: { text: string }) => row.text)).toEqual([
    "We need a new launch date.",
    "Friday works.",
  ]);
  expect(request.notFinal).toBe(false);
});

// protects=the ten minutes of speech call help sends the User's own AI end with the latest confirmed line, so after a long silence the speech before it goes, and the privacy pages say so in both languages (#3762); fails_when=a page says the last ten minutes as if counted from the moment of asking, or the window moves without the pages
test("the ten minutes sent end with the latest confirmed line, as the privacy pages say", () => {
  const minute = 60_000;
  const sent = (lines: readonly (readonly [number, string])[]) =>
    JSON.parse(
      prepareCallHelp(
        lines.map(([startMs, text]) => ({ startMs, endMs: startMs + 1000, text, speaker: null })),
        "What did we decide?",
        "sum",
        [],
      ).prompt,
    ).speech.map((row: { text: string }) => row.text);
  const beforeSilence = [
    [0, "We agreed the budget."],
    [9 * minute, "Ship it on Friday."],
  ] as const;
  // Asked half an hour into a silence: the speech before it still goes.
  expect(sent(beforeSilence)).toEqual(["We agreed the budget.", "Ship it on Friday."]);
  expect(sent([...beforeSilence, [40 * minute, "Sorry, I was muted."]])).toEqual([
    "Sorry, I was muted.",
  ]);
  const page = (path: string) =>
    readFileSync(join(fileURLToPath(new URL("../../", import.meta.url)), path), "utf8");
  expect(page("docs/privacy.md")).toContain(
    "the ten minutes of the Transcript that end with its latest confirmed line, however long ago that was said",
  );
  expect(page("docs/where-your-data-goes.md")).toContain(
    "the ten minutes that end with its latest confirmed line, however long ago that was said",
  );
  expect(page("docs/where-your-data-goes.zh-CN.md")).toContain(
    "到最后一行已定稿的话为止十分钟内最多 60 行已定稿的话（不论最后一行是多久以前说的",
  );
});

// protects=call help through the User's own AI gets the words on screen not yet final, after the confirmed speech, each with no source number, and a line can only cite confirmed speech; the newest of them come first into the room left, never more than half of it (#3762); fails_when=the AI sees only confirmed lines, a word not yet final gets a source number, or they crowd out the speech lines cite
test("the words not yet final go with the speech, unnumbered, in at most half the room", () => {
  const cues = [{ startMs: 0, endMs: 2000, text: monday, speaker: "Them" }];
  const request = prepareCallHelp(cues, "What did they just say?", "question", [
    { startMs: 2000, text: "  ", speaker: "Me" },
    { startMs: 2100, text: "We changed it ", speaker: "Them" },
  ]);
  expect(JSON.parse(request.prompt)).toEqual({
    question: "What did they just say?",
    speech: [{ source: 1, speaker: "Them", text: monday }],
    notFinal: [{ speaker: "Them", text: "We changed it" }],
  });
  expect(request.sources).toEqual(cues);
  expect(request.notFinal).toBe(true);

  const long = { startMs: 2000, text: "word ".repeat(400), speaker: "Them" };
  const crowded = prepareCallHelp(cues, "What now?", "question", [
    long,
    { startMs: 9000, text: "Friday then.", speaker: "Me" },
  ]);
  expect(JSON.parse(crowded.prompt)).toMatchObject({
    speech: [{ source: 1, text: monday }],
    notFinal: [{ speaker: "Me", text: "Friday then." }],
  });
  expect(new TextEncoder().encode(crowded.prompt).length).toBeLessThanOrEqual(3960);
});

// protects=a press during a call sends the User's own AI the words on screen not yet final and tells it never to give one as a line's source; a line that names a number past the confirmed speech is dropped, so nothing not final is cited (#3762); fails_when=the AI isn't given what is being said, isn't told the words can't be cited, or a line resting on them reaches the answer
test("a press sends the words not yet final, and a line can't rest on them", async () => {
  const friday = "We changed it to Friday after the review.";
  const run = vi.fn<Run>(async () => JSON.stringify({ lines: [{ text: "Friday.", source: 2 }] }));
  const { core, pairing, meeting, push } = await startLiveAgentMeeting(run, false, [
    monday,
    friday,
  ]);
  try {
    await core.updateSettings({ device: { meetingCallHelpAgentId: pairing.id } });
    push(3200);
    const live = await until(
      core,
      meeting.id,
      (state) => state.lines >= 1 && state.partials.some((each) => each.text.trim() !== ""),
    );
    const press = await core.askMeetingQuestion({
      meetingId: meeting.id,
      text: "What did they just say?",
    });
    if (!press.asked) throw Error("missing answer");
    const request = run.mock.calls[0]?.[0];
    const sent = JSON.parse(request?.prompt ?? "{}");
    expect(sent).toEqual({
      question: "What did they just say?",
      speech: [{ source: 1, speaker: expect.any(String), text: monday }],
      notFinal: live.partials
        .filter((each) => each.text.trim() !== "")
        .map((each) => ({ speaker: each.speaker, text: each.text.trim() })),
    });
    expect(friday.startsWith(sent.notFinal.at(-1)?.text)).toBe(true);
    expect(request?.instructions).toContain(
      "not final and with no source number: read them for what is being said now, never give one as a line's source",
    );
    const { messages } = await core.getConversation(press.conversation.id);
    expect(messages.find((each) => each.id === press.answerId)).toMatchObject({
      status: "done",
      text: expect.stringContaining("not contain enough information"),
      citations: [],
    });
  } finally {
    core.close();
  }
});

// protects=an agreement taken back wins over an earlier Call Help AI choice (before and during an ask): nothing is sent and the error explains how to re-allow in Settings › Privacy; giving agreement again restores Call Help (#4267); fails_when=a chosen AI still receives speech after its hosted-agents consent was taken back
test("taking back hosted-agents agreement stops Call Help for a chosen AI before and during an ask, and re-allowing restores it", async () => {
  let active = Promise.withResolvers<string>();
  const run = vi.fn<Run>(() => active.promise);
  const { core, pairing, meeting, push } = await startLiveAgentMeeting(run, false, [
    monday,
    corrections,
  ]);
  try {
    await core.updateSettings({ device: { meetingCallHelpAgentId: pairing.id } });
    push(4500);
    await until(core, meeting.id, (state) => state.lines >= 2);

    // 1. Agreement taken back before the ask: neither question nor button sends speech, with Privacy guidance.
    await core.revokeConsent("hosted-agents", `agent:${pairing.id}`);
    await expect(
      core.askMeetingQuestion({ meetingId: meeting.id, text: "What was decided?" }),
    ).rejects.toThrow(/Settings › Privacy/);
    await expect(core.askMeetingHelp({ meetingId: meeting.id, kind: "sum" })).rejects.toThrow(
      /Settings › Privacy/,
    );
    expect(run).not.toHaveBeenCalled();
    expect(await core.listConversations()).toHaveLength(0);

    // 2. Agreement given again: the chosen AI answers as before.
    await core.allowDataFlow("hosted-agents", `agent:${pairing.id}`);
    active.resolve(response);
    const allowedPress = await core.askMeetingQuestion({
      meetingId: meeting.id,
      text: "What was decided?",
    });
    expect(allowedPress.asked).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);

    // 3. Agreement taken back while an ask is in flight: aborts with Privacy guidance and stores nothing.
    active = Promise.withResolvers<string>();
    const inFlight = core.askMeetingQuestion({ meetingId: meeting.id, text: "Who owns it?" });
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    await core.revokeConsent("hosted-agents", `agent:${pairing.id}`);
    expect(run.mock.calls[1]?.[0].signal.aborted).toBe(true);
    active.resolve(response);
    await expect(inFlight).rejects.toThrow(/Settings › Privacy/);
  } finally {
    active.resolve(response);
    core.close();
  }
});
