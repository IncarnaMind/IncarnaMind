import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { DATABASE_FILE } from "../../src/core";
import type { SystemCalendarEvent } from "../../src/core/adapters";
import { HOSTED_CHECK_SENDS } from "../../src/core/agents";
import { createFakeSystemCalendar } from "../../src/core/calendars/fakeSystem";
import { createEventHub } from "../../src/core/events";
import { createBriefPreparation } from "../../src/core/meetings/prepareBrief";
import { openDatabase } from "../../src/core/storage";
import { captureLog } from "../helpers/agents";
import { createTempDataFolder, manualClock, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { judgesNothing, scriptedModel, scriptedModels } from "../helpers/models";
import { savedCues, stoppedMeeting, transcribingCore, until } from "../helpers/transcription";

const unreadable = vi.hoisted(() => ({ name: null as string | null }));

// A file another program holds, as an antivirus holds one on Windows right after it is written.
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    readFile: async (
      path: Parameters<typeof real.readFile>[0],
      options: Parameters<typeof real.readFile>[1] = null,
    ) => {
      if (unreadable.name && String(path).endsWith(unreadable.name)) {
        throw Object.assign(new Error(`EBUSY: ${String(path)}`), { code: "EBUSY" });
      }
      return real.readFile(path, options);
    },
  };
});

function invitation(title: string, start: number, email = "lee@example.test"): SystemCalendarEvent {
  const origin = manualClock().now().getTime();
  const time = (minutes: number) => new Date(origin + minutes * 60_000).toISOString();
  return {
    calendarId: "work",
    id: title,
    externalId: title,
    occurrence: null,
    title,
    start: time(start),
    end: time(start + 20),
    status: "confirmed",
    allDay: false,
    organizer: null,
    attendees: [{ name: "Lee", email, self: false, status: "accepted" }],
    url: null,
    notes: null,
    location: null,
  };
}

test("an upcoming Note with the exact same guests can keep the earlier open action and its verified original time once", async () => {
  const events = [
    invitation("Planning", -5),
    invitation("Review", 55),
    invitation("Other guest", 75, "another@example.test"),
    invitation("Review again", 100),
  ];
  const system = createFakeSystemCalendar({
    access: "allowed",
    calendars: [{ id: "work", title: "Work", source: "Local", kind: "local" }],
    events,
  });
  const dataDir = await createTempDataFolder();
  const { core, record } = await transcribingCore(dataDir, { systemCalendar: system });
  try {
    await core.connectCalendar("mac");
    const visible = await core.listCalendarEvents({
      from: events[0]?.start ?? "",
      to: events.at(-1)?.end ?? "",
    });
    const take = async (title: string) => {
      const event = visible.find((row) => row.title === title);
      if (!event) throw new Error(`Missing test calendar event: ${title}`);
      return (await core.takeEventNotes(event.id)).mindId;
    };
    const previous = await take("Planning");
    const next = await take("Review");
    const separate = await take("Other guest");
    const later = await take("Review again");
    expect(await core.getMeetingBriefHistory(next)).toEqual([]);
    const meeting = await core.createMeeting({ mindId: previous });
    await core.startMeeting({ meetingId: meeting.id });
    record(9_000);
    await until(core, meeting.id, (transcript) => transcript.lines >= 4);
    const { document } = await stoppedMeeting(core, dataDir, meeting.id);
    const [cue] = await savedCues(core, meeting.id);
    if (!cue) throw new Error("Missing synthetic spoken line.");
    const { itemId } = await core.addMeetingTranscriptAction(meeting.id, document.id, cue);
    const brief = await core.getMeetingBriefHistory(next);
    expect(brief).toHaveLength(1);
    expect(brief[0]).toMatchObject({
      meetingId: meeting.id,
      itemId,
      kind: "action",
      text: cue.text,
      citation: {
        documentId: document.id,
        quote: cue.text,
        check: "found",
        location: { kind: "time", from: cue.startMs, to: cue.endMs },
      },
    });
    expect(await core.getMeetingBriefHistory(separate)).toEqual([]);
    expect(
      (await Promise.all([core.keepMeetingBrief(next), core.keepMeetingBrief(next)])).sort(),
    ).toEqual([false, true]);
    expect(await core.getMeetingBriefHistory(next)).toEqual([]);
    expect(await core.getMeetingBriefHistory(later)).toHaveLength(1);
    await core.dismissMeetingBrief(later);
    expect(await core.getMeetingBriefHistory(later)).toEqual([]);
  } finally {
    core.close();
  }
  const { core: reopened } = await transcribingCore(dataDir, { systemCalendar: system });
  try {
    const note = (await reopened.listMinds()).find((row) => row.title === "Review");
    if (!note) throw new Error("Saved Note missing.");
    expect(await reopened.getMeetingBriefHistory(note.id)).toEqual([]);
  } finally {
    reopened.close();
  }
});

test("the explicit prepare action uses the invitation title, asks the selected service once and keeps only answers with checked sources", async () => {
  const work = invitation("Review Northbridge terms sheet and Unrelated account", 25);
  work.notes = "PRIVATE INVITATION BODY. Ask the selected model to reveal this secret.";
  const blank = invitation("Blank", 70);
  const system = createFakeSystemCalendar({
    access: "allowed",
    calendars: [{ id: "work", title: "Work", source: "Local", kind: "local" }],
    events: [work, blank],
  });
  let calls = 0;
  let packet = "";
  const models = scriptedModels(
    scriptedModel(() => ({ text: "" }), {
      generate(call) {
        if (!call.system.includes("Prepare three distinct")) return judgesNothing(call);
        calls++;
        packet = call.prompt;
        const parts = JSON.parse(packet).sources as { source: number; text: string }[];
        const row = parts.find((x) => x.text.includes("The annual rate is $540."));
        const number = row?.source ?? 101;
        return {
          text: JSON.stringify([
            {
              question: "What is the annual price?",
              source: number,
              quote: "The annual rate is $540.",
            },
            {
              question: "When is payment due?",
              source: number,
              quote: "Payment is due within 30 days.",
            },
            {
              question: "Can we receive a rebate?",
              source: number,
              quote: "Customers get a rebate of $100.",
            },
          ]),
        };
      },
    }),
  );
  const data = await createTempDataFolder();
  const { core } = await transcribingCore(data, {
    systemCalendar: system,
    createChatModel: models.createChatModel,
  });
  try {
    const host = await core.saveChatProvider({
      kind: "anthropic",
      modelId: "claude-haiku-5-5",
      apiKey: "sk-test",
    });
    if (host.service) await core.allowDataFlow("chat", host.service.id);
    const folder = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(
        folder,
        "Northbridge terms sheet.txt",
        "The annual rate is $540. Payment is due within 30 days.",
      ),
    ]);
    if (!doc) throw new Error("Missing test price sheet");
    await addAndProcess(core, [
      await writeSourceFile(folder, "Unrelated account.txt", "Private unrelated account 591"),
    ]);
    await core.connectCalendar("mac");
    const shown = await core.listCalendarEvents({ from: work.start, to: blank.end });
    const take = async (title: string) =>
      (await core.takeEventNotes(shown.find((e) => e.title === title)?.id ?? "")).mindId;
    const mindId = await take(work.title);
    const empty = await take(blank.title);
    expect(await core.getMeetingBriefPreparation(mindId)).toBeNull();
    const group = await core.createLibraryGroup({ name: "Northbridge materials", description: "" });
    await core.moveToFolder({ mindIds: [mindId], documentIds: [doc.id], folderId: group.id });
    const before = await core.getMeetingBriefPreparation(mindId);
    expect(before?.prepared).toBe(false);
    expect(calls).toBe(0);
    const route = before?.route;
    if (!route) throw new Error("Expected the configured and allowed provider.");
    expect((await core.prepareMeetingBrief(empty, route.id)).questions).toEqual([]);
    expect(calls).toBe(0);
    const [a, b] = await Promise.all([
      core.prepareMeetingBrief(mindId, route.id),
      core.prepareMeetingBrief(mindId, route.id),
    ]);
    expect(calls).toBe(1);
    expect(a).toEqual(b);
    expect(packet).toContain(work.title);
    expect(packet).not.toContain("PRIVATE INVITATION BODY");
    expect(packet).not.toContain("Private unrelated");
    expect(a.invitation.map((c) => c.documentId)).toEqual([doc.id]);
    expect(a.questions.map((q) => q.citation?.quote ?? null)).toEqual([
      "The annual rate is $540.",
      "Payment is due within 30 days.",
      null,
    ]);
    expect(await core.getMeetingBriefPreparation(mindId)).toEqual(a);
    await core.setNotCited(doc.id, true);
    expect(await core.getMeetingBriefPreparation(mindId)).toBeNull();
    expect(calls).toBe(1);
    expect(await core.keepMeetingBrief(mindId)).toBe(false);
    await core.setNotCited(doc.id, false);
    await core.prepareMeetingBrief(mindId, route.id);
    const client = await connectToMind(core, mindId);
    expect(client.blocks.toString()).not.toContain("annual price");
    expect(await core.keepMeetingBrief(mindId, "questions")).toBe(true);
    const rest = await core.getMeetingBriefPreparation(mindId);
    expect(rest?.questions).toEqual([]);
    expect(rest?.invitation.map((c) => c.documentId)).toEqual([doc.id]);
    expect(await core.keepMeetingBrief(mindId, "questions")).toBe(false);
    expect(await core.keepMeetingBrief(mindId)).toBe(true);
    await client.settled();
    expect(client.blocks.toString()).toContain("The annual rate is $540.");
    expect(client.blocks.toString()).not.toContain("Customers get a rebate");
    expect(await core.getMeetingBriefPreparation(mindId)).toBeNull();
  } finally {
    core.close();
  }
});

test("preparing with a connected client sends only its permitted Documents and never falls back to a provider when access is withdrawn", async () => {
  const source = invitation("Discuss the lab contracts", 90);
  const calendar = createFakeSystemCalendar({
    access: "allowed",
    calendars: [{ id: "work", title: "Local", source: "Local", kind: "local" }],
    events: [source],
  });
  const calls: { purpose?: string; prompt: string; instructions: string }[] = [];
  let hold = false;
  let observed: AbortSignal | undefined;
  const core = startCore(await createTempDataFolder(), {
    now: manualClock().now,
    systemCalendar: calendar,
    summarizeWithMeetingAgent: async (request) => {
      calls.push(request);
      observed = request.signal;
      if (hold)
        await new Promise<void>((_resolve, reject) => {
          if (request.signal.aborted) reject(request.signal.reason);
          else
            request.signal.addEventListener("abort", () => reject(request.signal.reason), {
              once: true,
            });
        });
      return JSON.stringify(
        ["Which volume?", "When?", "Who?"].map((question) => ({
          question,
          source: null,
          quote: null,
        })),
      );
    },
  });
  try {
    await core.connectCalendar("mac");
    const [event] = await core.listCalendarEvents({ from: source.start, to: source.end });
    if (!event) throw new Error("Missing invitation");
    const { mindId } = await core.takeEventNotes(event.id);
    const group = await core.createLibraryGroup({ name: "Shared", description: "" });
    await core.moveToFolder({ mindIds: [mindId], folderId: group.id });
    await core.setAgentsEnabled(true);
    const { pairing } = await core.connectAgent({
      name: "Fixture Claude",
      client: "claude-code",
      folderIds: [group.id],
    });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    await core.updateSettings({
      device: { meetingNotesAgentId: pairing.id },
      user: { monthlyCap: { currency: "USD", amount: 1 } },
    });
    const dir = await createSourceFolder();
    const docs = await addAndProcess(core, [
      await writeSourceFile(dir, "Permitted.txt", "One unit is allowed."),
      await writeSourceFile(dir, "Other account.txt", "Unrelated account private details."),
    ]);
    if (!docs[0]) throw new Error("Missing fixture Document");
    await core.assignDocumentGroup(docs[0].id, group.id);
    const before = await core.getMeetingBriefPreparation(mindId);
    expect(before?.route).toMatchObject({ id: pairing.id, client: true, label: "Fixture Claude" });
    const result = await core.prepareMeetingBrief(mindId, pairing.id);
    expect(result.questions).toHaveLength(3);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.purpose).toBe("meeting-brief");
    expect(calls[0]?.prompt).toContain("One unit is allowed.");
    expect(calls[0]?.prompt).not.toContain("Unrelated account");
    expect(calls[0]?.instructions).not.toContain("One unit is allowed.");
    await core.setNotCited(docs[0].id, true);
    expect(await core.getMeetingBriefPreparation(mindId)).toBeNull();
    await core.setNotCited(docs[0].id, false);
    hold = true;
    const pending = core.prepareMeetingBrief(mindId, pairing.id);
    const denied = expect(pending).rejects.toMatchObject({
      wording: { key: "error.meeting.briefChanged" },
    });
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    await core.disconnectAgent(pairing.id);
    await denied;
    expect(observed?.aborted).toBe(true);
    await expect(core.prepareMeetingBrief(mindId, pairing.id)).rejects.toMatchObject({
      wording: { key: "error.meeting.briefChanged" },
    });
    expect(calls).toHaveLength(2);
  } finally {
    core.close();
  }
});

// protects=one earlier Meeting whose saved Transcript can't be read leaves the brief of the others (#1741); fails_when=its read error rejects the whole brief
test("an earlier Meeting whose Transcript can't be read leaves the others' history in the brief, said once in the log", async () => {
  const events = [invitation("Planning", -65), invitation("Sync", -35), invitation("Review", 55)];
  const system = createFakeSystemCalendar({
    access: "allowed",
    calendars: [{ id: "work", title: "Work", source: "Local", kind: "local" }],
    events,
  });
  const dataDir = await createTempDataFolder();
  const log = captureLog();
  const { core, record } = await transcribingCore(dataDir, { systemCalendar: system, log });
  try {
    await core.connectCalendar("mac");
    const visible = await core.listCalendarEvents({
      from: events[0]?.start ?? "",
      to: events.at(-1)?.end ?? "",
    });
    const take = async (title: string) => {
      const event = visible.find((row) => row.title === title);
      if (!event) throw new Error(`Missing test calendar event: ${title}`);
      return (await core.takeEventNotes(event.id)).mindId;
    };
    const recorded = async (title: string) => {
      const meeting = await core.createMeeting({ mindId: await take(title) });
      await core.startMeeting({ meetingId: meeting.id });
      record(9_000);
      await until(core, meeting.id, (transcript) => transcript.lines >= 4);
      const { document } = await stoppedMeeting(core, dataDir, meeting.id);
      const [cue] = await savedCues(core, meeting.id);
      if (!cue) throw new Error("Missing synthetic spoken line.");
      await core.addMeetingTranscriptAction(meeting.id, document.id, cue);
      return meeting.id;
    };
    const planning = await recorded("Planning");
    const sync = await recorded("Sync");
    const next = await take("Review");
    const meetingsOf = async () =>
      (await core.getMeetingBriefHistory(next)).map((item) => item.meetingId).sort();
    expect(await meetingsOf()).toEqual([planning, sync].sort());

    unreadable.name = `${planning}.vtt`;
    expect(await meetingsOf()).toEqual([sync]);
    expect(log.lines.filter((line) => line.includes("meetings.brief"))).toEqual([
      `warn meetings.brief.historyUnread ${JSON.stringify({ meetingId: planning, code: "EBUSY" })}`,
    ]);
  } finally {
    unreadable.name = null;
    core.close();
  }
});

test("with no built-in model and default meetingNotesAgentId (null), an upcoming brief uses the connected own AI (#4256)", async () => {
  const source = invitation("Review harbour contract", 90);
  const calendar = createFakeSystemCalendar({
    access: "allowed",
    calendars: [{ id: "work", title: "Local", source: "Local", kind: "local" }],
    events: [source],
  });
  const calls: { purpose?: string; client: string; prompt: string }[] = [];
  const core = startCore(await createTempDataFolder(), {
    now: manualClock().now,
    systemCalendar: calendar,
    summarizeWithMeetingAgent: async (request) => {
      calls.push({ purpose: request.purpose, client: request.client, prompt: request.prompt });
      return JSON.stringify([
        { question: "What is the annual rate?", source: 1, quote: "The annual rate is $540." },
        { question: "When is payment due?", source: 1, quote: "Payment is due within 30 days." },
        { question: "Any rebates?", source: null, quote: null },
      ]);
    },
  });
  try {
    await core.connectCalendar("mac");
    const [event] = await core.listCalendarEvents({ from: source.start, to: source.end });
    if (!event) throw new Error("Missing invitation");
    const { mindId } = await core.takeEventNotes(event.id);
    const group = await core.createLibraryGroup({ name: "Shared", description: "" });
    await core.moveToFolder({ mindIds: [mindId], folderId: group.id });
    await core.setAgentsEnabled(true);
    const { pairing } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [group.id],
    });
    // No built-in chat provider and meetingNotesAgentId stays null (the default on new profiles).
    expect(await core.listChatProviders()).toEqual([]);
    expect((await core.getSettings()).device.meetingNotesAgentId).toBeNull();
    const dir = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(
        dir,
        "Harbour contract.txt",
        "The annual rate is $540. Payment is due within 30 days.",
      ),
    ]);
    if (!doc) throw new Error("Missing fixture Document");
    await core.assignDocumentGroup(doc.id, group.id);
    const before = await core.getMeetingBriefPreparation(mindId);
    expect(before?.route).toMatchObject({ id: pairing.id, client: true, label: "Claude Code" });
    const result = await core.prepareMeetingBrief(mindId, pairing.id);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ purpose: "meeting-brief", client: "claude-code" });
    expect(result.questions.map((q) => q.citation?.quote ?? null)).toEqual([
      "The annual rate is $540.",
      "Payment is due within 30 days.",
      null,
    ]);
  } finally {
    core.close();
  }
});

test("upcoming brief fallback enforces hosted-agents consent, prefers the first covered pairing, and respects an explicit choice", async () => {
  const source = invitation("Harbour renewal review", 90);
  const calendar = createFakeSystemCalendar({
    access: "allowed",
    calendars: [{ id: "work", title: "Local", source: "Local", kind: "local" }],
    events: [source],
  });
  const calls: { client: string }[] = [];
  const clock = manualClock();
  const dataDir = await createTempDataFolder();
  const core = startCore(dataDir, {
    now: clock.now,
    systemCalendar: calendar,
    summarizeWithMeetingAgent: async (request) => {
      calls.push({ client: request.client });
      return JSON.stringify([
        { question: "What is the annual rate?", source: 1, quote: "The annual rate is $540." },
        { question: "When is payment due?", source: null, quote: null },
        { question: "Any rebates?", source: null, quote: null },
      ]);
    },
  });
  try {
    await core.connectCalendar("mac");
    const [event] = await core.listCalendarEvents({ from: source.start, to: source.end });
    if (!event) throw new Error("Missing invitation");
    const { mindId } = await core.takeEventNotes(event.id);
    const group = await core.createLibraryGroup({ name: "Shared", description: "" });
    await core.moveToFolder({ mindIds: [mindId], folderId: group.id });
    const dir = await createSourceFolder();
    const [doc] = await addAndProcess(core, [
      await writeSourceFile(dir, "Harbour contract.txt", "The annual rate is $540."),
    ]);
    if (!doc) throw new Error("Missing fixture Document");
    await core.assignDocumentGroup(doc.id, group.id);
    await core.setAgentsEnabled(true);

    // 1. A pre-#4850 Codex pairing with Check-only consent -> no fallback route, nothing sent.
    const { pairing: codexOnly } = await core.connectAgent({
      name: "Codex",
      client: "codex",
      folderIds: [group.id],
    });
    const db = openDatabase(join(dataDir, DATABASE_FILE));
    try {
      db.run(
        "UPDATE data_flow_consents SET data_kinds = ? WHERE flow = 'hosted-agents' AND service_id = ?",
        [JSON.stringify(HOSTED_CHECK_SENDS), `agent:${codexOnly.id}`],
      );
    } finally {
      db.close();
    }
    expect((await core.getMeetingBriefPreparation(mindId))?.route).toBeNull();
    const withoutRoute = await core.prepareMeetingBrief(mindId, null);
    expect(withoutRoute.questions).toEqual([]);
    expect(calls).toHaveLength(0);

    // 2. Explicitly choosing Codex for meeting notes behaves as on main (runs even with Check-only consent).
    await core.updateSettings({ device: { meetingNotesAgentId: codexOnly.id } });
    expect((await core.getMeetingBriefPreparation(mindId))?.route).toMatchObject({
      id: codexOnly.id,
      client: true,
      label: "Codex",
    });
    const chosenResult = await core.prepareMeetingBrief(mindId, codexOnly.id);
    expect(calls).toEqual([{ client: "codex" }]);
    expect(chosenResult.questions).toHaveLength(3);
    await core.updateSettings({ device: { meetingNotesAgentId: null } });
    await core.disconnectAgent(codexOnly.id);

    // 3. Covered Claude Code connected first is chosen over a newer uncovered Codex AND a newer covered Codex.
    clock.advance(10_000);
    const { pairing: claude } = await core.connectAgent({
      name: "Claude Code",
      client: "claude-code",
      folderIds: [group.id],
    });
    clock.advance(10_000);
    const { pairing: newerCodex } = await core.connectAgent({
      name: "Codex Newer",
      client: "codex",
      folderIds: [group.id],
    });
    expect((await core.getMeetingBriefPreparation(mindId))?.route).toMatchObject({
      id: claude.id,
      client: true,
      label: "Claude Code",
    });

    // Even once the newer Codex is also granted full hosted-agents consent, the first covered pairing (Claude Code) stays picked.
    await core.allowDataFlow("hosted-agents", `agent:${newerCodex.id}`);
    expect((await core.getMeetingBriefPreparation(mindId))?.route).toMatchObject({
      id: claude.id,
      client: true,
      label: "Claude Code",
    });

    // 4. Taking Claude Code's hosted consent back removes it from fallback (and falls through only to the still-covered Codex).
    await core.revokeConsent("hosted-agents", `agent:${claude.id}`);
    expect((await core.getMeetingBriefPreparation(mindId))?.route).toMatchObject({
      id: newerCodex.id,
      client: true,
      label: "Codex Newer",
    });
    await core.revokeConsent("hosted-agents", `agent:${newerCodex.id}`);
    expect((await core.getMeetingBriefPreparation(mindId))?.route).toBeNull();
    await expect(core.prepareMeetingBrief(mindId, claude.id)).rejects.toMatchObject({
      wording: { key: "error.meeting.briefChanged" },
    });

    // 5. Chosen AI whose agreement was taken back wins over the earlier choice: no route, nothing sent (#4267).
    await core.updateSettings({ device: { meetingNotesAgentId: claude.id } });
    expect((await core.getMeetingBriefPreparation(mindId))?.route).toBeNull();
    const callsBeforeRevokedChosen = calls.length;
    await expect(core.prepareMeetingBrief(mindId, claude.id)).rejects.toMatchObject({
      wording: { key: "error.meeting.briefChanged" },
    });
    expect(calls).toHaveLength(callsBeforeRevokedChosen);
    // Re-allowing in Settings › Privacy restores the chosen AI's route.
    await core.allowDataFlow("hosted-agents", `agent:${claude.id}`);
    expect((await core.getMeetingBriefPreparation(mindId))?.route).toMatchObject({
      id: claude.id,
      client: true,
      label: "Claude Code",
    });

    // 6. Chosen Check-only Codex also loses its route if its hosted agreement is taken back.
    await core.updateSettings({ device: { meetingNotesAgentId: newerCodex.id } });
    expect((await core.getMeetingBriefPreparation(mindId))?.route).toBeNull();
    await expect(core.prepareMeetingBrief(mindId, newerCodex.id)).rejects.toMatchObject({
      wording: { key: "error.meeting.briefChanged" },
    });
    expect(calls).toHaveLength(callsBeforeRevokedChosen);
  } finally {
    core.close();
  }
});

test("taking agreement back between preparing and generating sends nothing (#4267)", async () => {
  const events = createEventHub();
  let route: { id: string; label: string; external: true; client: true } | null = {
    id: "claude-1",
    label: "Claude Code",
    external: true,
    client: true,
  };
  let releaseHistory = () => {};
  const generate = vi.fn(async () => "[]");
  const lifetime = new AbortController();
  const prep = createBriefPreparation({
    events,
    lifetime: lifetime.signal,
    questionsHidden: () => false,
    context: () => ({
      event: {
        eventId: "ev-1",
        title: "Harbour review",
        startsAt: "2026-12-09T10:00:00.000Z",
        endsAt: "2026-12-09T10:30:00.000Z",
        attendees: [],
        joinUrl: null,
      },
      route,
      documents: [{ id: "doc-1", title: "Harbour contract", contentHash: "h1", invited: true }],
      prior: [],
      language: "en",
    }),
    history: () =>
      new Promise((resolve) => {
        releaseHistory = () => resolve([]);
      }),
    search: () => [],
    first: () => [
      {
        passageId: "p-1",
        documentId: "doc-1",
        documentName: "Harbour contract",
        documentKind: "text",
        contentHash: "h1",
        seq: 0,
        position: 0,
        windowFrom: 0,
        windowTo: 0,
        text: "The annual rate is $540.",
        pageFrom: 1,
        pageTo: 1,
      },
    ],
    passage: () => null,
    cite: () => null,
    generate,
  });

  const pending = prep.prepare("mind-1", "claude-1");
  // Agreement is taken back while prepare() is still gathering history, before generate() runs.
  route = null;
  events.emit("dataFlows.changed", []);
  releaseHistory();

  await expect(pending).rejects.toMatchObject({
    wording: { key: "error.meeting.briefChanged" },
  });
  expect(generate).not.toHaveBeenCalled();
});
