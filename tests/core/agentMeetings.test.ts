/**
 * A meeting the User shared, as an outside agent reaches it (#3384): through the shim the app
 * ships, with the MCP SDK's own client. A Meeting is one item, its Note with its Transcript: the
 * agent finds it on its Note's row, and searches, reads and cites its Transcript as any Document.
 * A meeting whose Note the agent may not read is never listed, searched, cited or counted, and
 * nothing of it comes back in a refusal. Meetings are recorded with the fake capture and engine.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { Core } from "../../src/core";
import { createFakeAnalysisRuntime } from "../../src/core/analysis/fake";
import { NOT_IN_A_FOLDER_ID } from "../../src/core/api";
import type { AnalysisJob } from "../../src/shared/analysis";
import { formatFullDateTime } from "../../src/shared/dates";
import {
  agentsAdapter,
  buildAgentShim,
  connectLegacyAgent,
  type RecordedMeeting,
  resultText,
  startMeetingAgentsCore,
} from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import {
  addAndProcess,
  createSourceFolder,
  waitForProcessing,
  writeSourceFile,
} from "../helpers/documents";
import { until } from "../helpers/transcription";

type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

/** Each meeting says one line on each side: the User's, then the other side's. */
const MEETINGS = {
  harbour: [
    "We'll move the first North crossing to ten past seven.",
    "The harbour can open the slipway earlier.",
  ],
  sale: [
    "The board agreed to sell the Tern for a million pounds.",
    "Penhallow Shipping signs on the thirtieth of April.",
  ],
  party: ["Book the Ship Inn for the staff party.", "The Ship Inn can take forty people."],
  refit: [
    "The Puffin's refit moves to Falmouth Yard.",
    "Falmouth Yard confirmed the slot for January.",
  ],
  claim: [
    "The claim against Gwavas Marine settles out of court.",
    "The settlement papers arrive next week.",
  ],
} as const;
type Key = keyof typeof MEETINGS;

const ORDER: readonly Key[] = ["harbour", "sale", "party", "refit", "claim"];

interface Listed {
  folders: {
    id: string;
    name: string;
    documents: number;
    documentList: { id: string; name: string }[];
    minds: {
      id: string;
      title: string;
      meeting?: { started: string | null; transcript: string };
    }[];
  }[];
}

interface Found {
  passages: {
    passageId: string;
    documentId: string;
    location: string | null;
    timedText?: string;
  }[];
}

function structured<T>(result: unknown): T {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
}

/** The rows the code was given of each list, as text: what it could count, and nothing else. */
const listsGiven = (job: AnalysisJob | undefined) =>
  (job?.inputs ?? []).map((input) =>
    input.kind === "table" ? input.rows.map((row) => row.join(" | ")) : [],
  );

/**
 * Coast (a timetable Document, the harbour meeting, and a sub-Folder Engineering holding the
 * refit meeting), Private (the sale meeting), Legal behind a wall (the claim meeting), and the
 * party meeting in no Folder. Each meeting's Note is named for it.
 */
async function library() {
  const runtime = createFakeAnalysisRuntime();
  const { core, recordMeeting } = await startMeetingAgentsCore(
    { mine: ORDER.map((key) => MEETINGS[key][0]), theirs: ORDER.map((key) => MEETINGS[key][1]) },
    { analysisRuntime: runtime },
  );
  const [timetable] = await addAndProcess(core, [
    await writeSourceFile(
      await createSourceFolder(),
      "Timetable.md",
      "# Timetable\n\nThe first North crossing leaves at half past seven.\n",
    ),
  ]);
  if (!timetable) throw new Error("The timetable wasn't added.");
  const coast = await core.createLibraryGroup({ name: "Coast", description: "" });
  const engineering = await core.createLibraryGroup({
    name: "Engineering",
    description: "",
    parentId: coast.id,
  });
  const hidden = await core.createLibraryGroup({ name: "Private", description: "" });
  const legal = await core.createLibraryGroup({ name: "Legal", description: "", keepInside: true });
  await core.assignDocumentGroup(timetable.id, coast.id);
  const folderOf: Record<Key, string | null> = {
    harbour: coast.id,
    sale: hidden.id,
    party: null,
    refit: engineering.id,
    claim: legal.id,
  };
  const recorded = {} as Record<Key, RecordedMeeting>;
  for (const key of ORDER) {
    recorded[key] = await recordMeeting(folderOf[key], `Meeting about the ${key}`);
  }
  await core.setTranscriptSpeakers({
    documentId: recorded.harbour.transcriptId,
    speakers: { labels: { Them: "Morwenna Pascoe" }, lines: {} },
  });
  await core.setAgentsEnabled(true);
  const connect = async (name: string, folderIds: string[]) =>
    connectLegacyAgent((await core.connectAgent({ name, folderIds })).launch);
  return { core, runtime, recorded, coast, legal, timetable, connect };
}

/** A Passage of a meeting's Transcript, as the User's own search finds it. */
async function passageOf(core: Core, transcriptId: string, words: string) {
  const found = await core.searchPassages(words, { mode: "keyword" });
  const passage = found.find((each) => each.documentId === transcriptId);
  if (!passage) throw new Error(`The User's search found no Passage for “${words}”.`);
  return passage.passageId;
}

const listMinds = async (agent: Agent) =>
  structured<Listed>(await agent.callTool({ name: "list_minds", arguments: {} }));

const search = async (agent: Agent, query: string) =>
  structured<Found>(await agent.callTool({ name: "search", arguments: { query } })).passages;

const countLists = (agent: Agent) =>
  agent.callTool({
    name: "run_analysis",
    arguments: {
      title: "Count",
      inputs: [
        { name: "documents", library: "documents" },
        { name: "notes", library: "notes" },
      ],
      code: 'result("documents", len(inputs["documents"]))',
    },
  });

describe("an outside agent and the User's meetings", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=an agent can read and search words just confirmed in a shared call; fails_when=it sees only the last scheduled index
  it("reads and searches the latest confirmed speech during a shared meeting", async () => {
    const opening = "The workshop is open.";
    const decision = "The cobalt delivery arrives on Tuesday.";
    const owner = "Morwenna will collect the marigolds.";
    const { core, hear } = await startMeetingAgentsCore({
      mine: [opening, owner],
      theirs: [decision],
    });
    const folder = await core.createLibraryGroup({ name: "Workshop", description: "" });
    const meeting = await core.createMeeting({ folderId: folder.id });
    await core.setAgentsEnabled(true);
    const agent = await connectLegacyAgent(
      (await core.connectAgent({ name: "Claude Desktop", folderIds: [folder.id] })).launch,
    );
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    const speak = (source: "microphone" | "system") => {
      hear(2000, source);
      hear(1000, null);
    };
    speak("microphone");
    const { documentId } = await until(core, meeting.id, (transcript) => transcript.lines === 1);
    if (!documentId) throw new Error("The first confirmed line has no Transcript.");
    await waitForProcessing(core, [documentId]);
    speak("system");
    await until(core, meeting.id, (transcript) => transcript.lines === 2);
    const read = structured<{ passages: { text: string; timedText?: string }[] }>(
      await agent.callTool({ name: "read_passages", arguments: { documentId } }),
    );
    expect(read.passages.map((passage) => passage.timedText).join("\n")).toContain(decision);

    speak("microphone");
    await until(core, meeting.id, (transcript) => transcript.lines === 3);
    const found = await search(agent, "marigolds");
    expect(found).toContainEqual(
      expect.objectContaining({ documentId, timedText: expect.stringContaining(owner) }),
    );
    await core.stopMeeting(meeting.id);
  });

  // protects=an agent finds a shared meeting on its Note, with its date, and quotes and cites its Transcript, who said it included; fails_when=a meeting's Note looks like any Note, its Transcript is a second item of its own, or its Passages can't be searched, read or cited
  it("finds a shared meeting on its Note, with when it started, and searches, reads and cites its Transcript", async () => {
    const { runtime, recorded, coast, timetable, connect } = await library();
    const agent = await connect("Claude Code", [coast.id]);
    const { harbour } = recorded;

    const [listed] = (await listMinds(agent)).folders;
    expect(listed?.id).toBe(coast.id);
    // One item: the Transcript is no Document of its own, in the list or its count.
    expect(listed?.documentList.map((each) => each.id)).toEqual([timetable.id]);
    expect(listed?.documents).toBe(1);
    expect(listed?.minds).toEqual([
      expect.objectContaining({
        id: harbour.mindId,
        meeting: {
          started: formatFullDateTime(harbour.startedAt, "en"),
          transcript: harbour.transcriptId,
        },
      }),
    ]);

    const [said] = (await search(agent, "first North crossing ten past seven")).filter(
      (each) => each.documentId === harbour.transcriptId,
    );
    expect(said?.location).toMatch(/^Me · 0:0\d$/);

    const cited = structured<{
      citations: { check: string; cite: string | null; location: string | null }[];
    }>(
      await agent.callTool({
        name: "cite",
        arguments: {
          citations: [
            {
              passageId: said?.passageId,
              quote: "The harbour can open the slipway earlier.",
            },
          ],
        },
      }),
    ).citations;
    expect(cited).toEqual([
      expect.objectContaining({
        check: "found",
        location: expect.stringMatching(/^Morwenna Pascoe · 0:0\d$/),
      }),
    ]);
    const checked = structured<{ citations: { check: string }[] }>(
      await agent.callTool({
        name: "check_citations",
        arguments: { text: `The slipway can open earlier ${cited[0]?.cite}.` },
      }),
    ).citations;
    expect(checked.map((each) => each.check)).toEqual(["found"]);

    const read = structured<{
      passages: { text: string; location: string | null; timedText?: string }[];
    }>(
      await agent.callTool({
        name: "read_passages",
        arguments: { documentId: harbour.transcriptId },
      }),
    );
    expect(read.passages.map((each) => each.text).join("\n")).toContain(MEETINGS.harbour[0]);
    const spoken = read.passages[0]?.timedText;
    expect(spoken).toContain(`[0:00 Me] ${MEETINGS.harbour[0]}`);
    expect(spoken).toMatch(/\[0:0\d Morwenna Pascoe\] The harbour can open the slipway earlier\./);
    expect(said?.timedText).toBe(spoken);
    const [first] = structured<{ citations: { location: string | null }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: { citations: [{ passageId: said?.passageId, quote: MEETINGS.harbour[0] }] },
      }),
    ).citations;
    expect(first?.location).toMatch(/^Me · 0:00$/);
    expect(read.passages[0]?.location).toContain("0:00");
    expect(read.passages[0]?.location).not.toContain("Me");

    // The Library's lists count the meeting once, as its Note.
    structured(await countLists(agent));
    const [documents, notes] = listsGiven(runtime.jobs[0]);
    expect(documents).toEqual([expect.stringMatching(/^Timetable \| markdown \| Coast/)]);
    // The refit meeting is in Engineering, a Folder inside Coast, which shares it (#3394).
    expect([...(notes ?? [])].sort()).toEqual([
      "Meeting about the harbour | Coast | Coast",
      "Meeting about the refit | Engineering | Coast / Engineering",
    ]);
  });

  it("reads, searches and cites the same speaker words as the Chinese Transcript", async () => {
    const { core, recorded, coast, connect } = await library();
    const agent = await connect("Claude Code", [coast.id]);
    await core.updateSettings({ user: { language: "zh-CN" } });
    const read = async (documentId: string) =>
      structured<{ passages: { text: string; timedText: string; passageId: string }[] }>(
        await agent.callTool({ name: "read_passages", arguments: { documentId } }),
      ).passages[0];
    const refit = await read(recorded.refit.transcriptId);
    expect(refit?.timedText).toContain(`[0:00 我] ${MEETINGS.refit[0]}`);
    expect(refit?.timedText).toContain(` 对方] ${MEETINGS.refit[1]}`);
    expect(refit?.text).toBe(MEETINGS.refit.join("\n"));
    const hits = await search(agent, "Falmouth Yard January");
    expect(hits.find((hit) => hit.passageId === refit?.passageId)?.timedText).toBe(
      refit?.timedText,
    );
    const cited = structured<{ citations: { check: string; location: string }[] }>(
      await agent.callTool({
        name: "cite",
        arguments: { citations: [{ passageId: refit?.passageId, quote: MEETINGS.refit[1] }] },
      }),
    );
    expect(cited.citations[0]).toEqual(
      expect.objectContaining({
        check: "found",
        location: expect.stringMatching(/^对方 · 0:0\d$/),
      }),
    );
    const harbour = await read(recorded.harbour.transcriptId);
    expect(harbour?.timedText).toContain(` Morwenna Pascoe] ${MEETINGS.harbour[1]}`);
  });

  // protects=only a Transcript's Passage is placed as a Citation of it is; any other Document's keeps the place it had before (#3384); fails_when=read_passages narrows a web page's or a text file's Location to what its whole text covers
  it("places any other Document's Passage where it was placed before", async () => {
    const dataDir = await createTempDataFolder();
    const core = startCore(dataDir, { agents: await agentsAdapter(dataDir) });
    const page = await core.saveWebPage({
      address: "https://reader.example/tea",
      html: readFileSync(new URL("../fixtures/web/article.html", import.meta.url), "utf8"),
    });
    if (page.outcome !== "saved") throw new Error("The web page wasn't saved.");
    await waitForProcessing(core, [page.document.id]);
    const [log] = await addAndProcess(core, [
      await writeSourceFile(
        await createSourceFolder(),
        "Log.txt",
        Array.from(
          { length: 400 },
          (_, at) => `Line ${at + 1}: the ferry crossed in calm water.`,
        ).join("\n"),
      ),
    ]);
    if (!log) throw new Error("The log wasn't added.");
    const coast = await core.createLibraryGroup({ name: "Coast", description: "" });
    for (const id of [page.document.id, log.id]) await core.assignDocumentGroup(id, coast.id);
    await core.setAgentsEnabled(true);
    const agent = await connectLegacyAgent(
      (await core.connectAgent({ name: "Claude Code", folderIds: [coast.id] })).launch,
    );
    const placed = async (documentId: string) =>
      structured<{ passages: { location: string | null }[] }>(
        await agent.callTool({ name: "read_passages", arguments: { documentId } }),
      ).passages.map((each) => each.location);
    // As before: a web page's section, and the lines of each Passage's Units.
    expect(await placed(page.document.id)).toEqual(["§ Start"]);
    expect((await placed(log.id)).slice(0, 2)).toEqual(["lines 1–50", "lines 1–100"]);
  });

  // protects=a meeting goes where its Note goes: one whose Note the agent can't read, in a Folder not shared, in no Folder or behind a wall, is never listed, searched, cited or counted, and the refusal says nothing of it; fails_when=Not in a Folder or a shared Folder's tree hands the agent a Transcript whose Note it may not read, or a refusal tells such a meeting apart from an id that never was
  it("never lists, searches, cites or counts a meeting whose Note it may not read", async () => {
    const { core, runtime, recorded, coast, connect } = await library();
    const agent = await connect("Claude Code", [coast.id, NOT_IN_A_FOLDER_ID]);
    const outOfReach: Key[] = ["sale", "party", "claim"];
    const forbidden = new RegExp(
      outOfReach
        .flatMap((key) => [
          recorded[key].mindId,
          recorded[key].transcriptId,
          `the ${key}`,
          ...MEETINGS[key].map((line) => line.split(" ").slice(-3).join(" ").replace(/\.$/, "")),
        ])
        .join("|"),
    );
    const nowhere = resultText(
      await agent.callTool({
        name: "read_passages",
        arguments: { documentId: "00000000-0000-4000-8000-000000000000" },
      }),
    );
    const unknownName = resultText(
      await agent.callTool({ name: "read_passages", arguments: { documentId: "no-such-name" } }),
    );
    const said: string[] = [JSON.stringify(await listMinds(agent)), unknownName];
    for (const key of outOfReach) {
      const words = MEETINGS[key].join(" ");
      const found = await search(agent, words);
      expect(found.map((each) => each.documentId)).not.toContain(recorded[key].transcriptId);
      said.push(JSON.stringify(found));
      const refusals = [
        await agent.callTool({
          name: "read_passages",
          arguments: { documentId: recorded[key].transcriptId },
        }),
        await agent.callTool({ name: "read_mind", arguments: { mindId: recorded[key].mindId } }),
      ];
      for (const refusal of refusals) {
        expect(refusal.isError).toBe(true);
        expect(resultText(refusal)).toBe(nowhere);
      }
      const byName = await agent.callTool({
        name: "read_passages",
        arguments: { documentId: `Transcript · Meeting about the ${key}` },
      });
      expect(byName.isError).toBe(true);
      expect(resultText(byName)).toBe(unknownName);
      // A cite names the Passage it was given, as it names one that never was.
      const cite = (passageId: string) =>
        agent.callTool({
          name: "cite",
          arguments: { citations: [{ passageId, quote: MEETINGS[key][0] }] },
        });
      const passageId = await passageOf(core, recorded[key].transcriptId, MEETINGS[key][0]);
      const cited = await cite(passageId);
      expect(cited.isError ?? false).toBe(false);
      expect(
        (cited.structuredContent as { citations: { check: string; cite: string | null }[] })
          .citations,
      ).toEqual([expect.objectContaining({ check: "not-found", cite: null })]);
      expect(resultText(cited)).toBe(
        resultText(await cite("no-such-passage")).replaceAll("no-such-passage", passageId),
      );
    }
    said.push(resultText(await countLists(agent)));
    for (const text of said) expect(text).not.toMatch(forbidden);
    const [documents, notes] = listsGiven(runtime.jobs[0]);
    expect([documents?.length, notes?.length]).toEqual([1, 2]);
    expect([...(documents ?? []), ...(notes ?? [])].join("\n")).not.toMatch(forbidden);
    const listed = await listMinds(agent);
    expect(listed.folders.map((folder) => [folder.name, folder.documents])).toEqual([
      ["Coast", 1],
      ["Engineering", 0],
      ["", 0],
    ]);
  });

  // protects=a meeting behind a wall is read by an agent given that Folder alone, and its Note brings it into and out of an agent's reach as it moves; fails_when=the wall keeps its own agent from the meeting, or a Transcript stays where its Note was
  it("follows its Note: behind a wall, and into and out of a shared Folder", async () => {
    const { core, recorded, coast, legal, connect } = await library();
    const walled = await connect("Codex", [legal.id]);
    expect((await listMinds(walled)).folders[0]?.minds).toEqual([
      expect.objectContaining({
        id: recorded.claim.mindId,
        meeting: expect.objectContaining({ transcript: recorded.claim.transcriptId }),
      }),
    ]);
    expect((await search(walled, "Gwavas Marine settles")).map((each) => each.documentId)).toEqual([
      recorded.claim.transcriptId,
    ]);

    const agent = await connect("Claude Code", [coast.id]);
    const partyFound = async () =>
      (await search(agent, "Ship Inn staff party")).map((each) => each.documentId);
    expect(await partyFound()).toEqual([]);
    await core.moveToFolder({ mindIds: [recorded.party.mindId], folderId: coast.id });
    expect(await partyFound()).toEqual([recorded.party.transcriptId]);
    expect(
      (await listMinds(agent)).folders[0]?.minds.map((each) => each.meeting?.transcript),
    ).toContain(recorded.party.transcriptId);
    await core.moveToFolder({ mindIds: [recorded.party.mindId], folderId: null });
    expect(await partyFound()).toEqual([]);
  });

  it("shows the matched speaker's turn in timedText when a long Transcript Passage matches only by speaker name", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const filler =
      "The committee reviewed the routine harbour dredging timetable and quay maintenance checklist in detail.";
    const cues: string[] = ["WEBVTT", ""];
    for (let i = 0; i < 15; i++) {
      const start = String(i * 4).padStart(2, "0");
      const end = String(i * 4 + 3).padStart(2, "0");
      cues.push(`00:00:${start}.000 --> 00:00:${end}.000`, `<v Speaker 1>${filler} (${i + 1})`, "");
    }
    cues.push(
      "00:01:00.000 --> 00:01:04.000",
      "<v Speaker 2>We approve the slipway reopening on Friday.",
      "",
    );
    const vtt = await writeSourceFile(sources, "LongBoardCall.vtt", cues.join("\n"));
    const core = startCore(dataDir, { agents: await agentsAdapter(dataDir) });
    const folder = await core.createLibraryGroup({ name: "Board", description: "" });
    const [transcript] = await addAndProcess(core, [vtt]);
    if (!transcript) throw new Error("No Transcript");
    await core.assignDocumentGroup(transcript.id, folder.id);
    await core.setTranscriptSpeakers({
      documentId: transcript.id,
      speakers: {
        labels: { "Speaker 1": "Chair", "Speaker 2": "Morwenna Pascoe" },
        lines: {},
      },
    });
    await core.setAgentsEnabled(true);
    const agent = await connectLegacyAgent(
      (await core.connectAgent({ name: "Claude Code", folderIds: [folder.id] })).launch,
    );

    const result = structured<{
      passages: { passageId: string; location: string | null; text: string; timedText?: string }[];
      matched?: { passages: number; documents: number };
    }>(await agent.callTool({ name: "search", arguments: { query: "Morwenna Pascoe" } }));
    expect(result.passages).toHaveLength(1);
    expect(result.passages[0]?.timedText).toContain("Morwenna Pascoe]");
    expect(result.passages[0]?.timedText).toContain("We approve the slipway reopening on Friday.");
  });

  it("places a speaker-only citation at the matched speaker's turn when the same short line was said earlier", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const vtt = await writeSourceFile(
      sources,
      "RepeatedLineCall.vtt",
      [
        "WEBVTT",
        "",
        "00:00:02.000 --> 00:00:05.000",
        "<v Speaker 1>Agreed, we ship on Friday.",
        "",
        "00:00:10.000 --> 00:00:15.000",
        "<v Speaker 1>Let us review the remaining quay maintenance checklist.",
        "",
        "00:00:22.000 --> 00:00:25.000",
        "<v Speaker 2>Agreed, we ship on Friday.",
        "",
      ].join("\n"),
    );
    const core = startCore(dataDir, { agents: await agentsAdapter(dataDir) });
    const folder = await core.createLibraryGroup({ name: "Board", description: "" });
    const [transcript] = await addAndProcess(core, [vtt]);
    if (!transcript) throw new Error("No Transcript");
    await core.assignDocumentGroup(transcript.id, folder.id);
    await core.setTranscriptSpeakers({
      documentId: transcript.id,
      speakers: {
        labels: { "Speaker 1": "Chair", "Speaker 2": "Morwenna Pascoe" },
        lines: {},
      },
    });
    await core.setAgentsEnabled(true);
    const agent = await connectLegacyAgent(
      (await core.connectAgent({ name: "Claude Code", folderIds: [folder.id] })).launch,
    );

    const result = structured<{
      passages: { passageId: string; location: string | null; text: string; timedText?: string }[];
    }>(await agent.callTool({ name: "search", arguments: { query: "Morwenna Pascoe" } }));
    expect(result.passages).toHaveLength(1);
    expect(result.passages[0]?.location).toContain("Morwenna Pascoe");
    expect(result.passages[0]?.location).toContain("0:22");
  });
});
