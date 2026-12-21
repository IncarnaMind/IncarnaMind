/**
 * How much of a stopped meeting goes into a Write notes request on each program (#4341): the
 * Transcript only whole and under the program's limit in UTF-8 bytes, and on Antigravity the whole
 * request under what it takes, the Transcript left out first and then the Check offer.
 */

import { beforeAll, describe, expect, test, vi } from "vitest";
import { longMeetingTranscript } from "../../eval/ownAiLive/longMeetingTranscript";
import type { CoreAdapters, OwnAiRunner } from "../../src/core/adapters";
import { formatAcpFirstPrompt } from "../../src/core/agents/acpFirstPrompt";
import { NOTE_CONVERSATION_CLIENTS } from "../../src/core/agents/clients";
import type { NoteTurnEvent } from "../../src/core/api";
import { translate } from "../../src/shared/i18n";
import { buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { drawPastRuleParts } from "../helpers/checkRuleParts";
import { fileCitation, filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { startLiveAgentMeeting } from "../helpers/liveAgentMeeting";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { noteCheckView } from "../helpers/noteCheckView";
import { until } from "../helpers/transcription";

const limits = vi.hoisted(() => ({
  transcript: new Map<string, number>(),
  request: new Map<string, number>(),
}));

// A limit set here stands in for a program's own, so a Transcript can sit exactly at it.
vi.mock("../../src/core/agents/hostResultLimits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/core/agents/hostResultLimits")>();
  const set = (kept: Map<string, number>, client: string | null | undefined) =>
    client !== null && client !== undefined && kept.has(client);
  return {
    ...actual,
    transcriptPreloadBytesFor: (client: string | null | undefined) =>
      set(limits.transcript, client)
        ? limits.transcript.get(client ?? "")
        : actual.transcriptPreloadBytesFor(client),
    requestBytesFor: (client: string | null | undefined) =>
      set(limits.request, client)
        ? limits.request.get(client ?? "")
        : actual.requestBytesFor(client),
  };
});

type Summarize = NonNullable<CoreAdapters["summarizeWithMeetingAgent"]>;
type Meeting = Awaited<ReturnType<typeof startLiveAgentMeeting>>;

interface Agent {
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<{
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  }>;
}

interface Sent {
  client: string;
  instructions: string;
  prompt: string;
  plainPrompt: string | undefined;
  /** The conversation's own folder, where its files are laid out when they are on. */
  folder: string | null;
  progress?: Parameters<OwnAiRunner["run"]>[0]["progress"];
}

type Act = (agent: () => Promise<Agent>, sent: Sent) => Promise<{ reply: string }>;

const WRITE_NOTES = translate("en", "meetings.foot.writeNotesRequest");
const CHECK_NOTE = "Check this note against the documents.";
/** The line that has the AI read the Transcript itself, on each path (#4392). */
const readTranscriptFirst = (files: boolean) =>
  files
    ? "Read its text file in"
    : "Read it with read_passages (cited: true) before writing notes.";
const utf8 = new TextEncoder();
const bytes = (text: string) => utf8.encode(text).length;

const structured = <T>(result: Awaited<ReturnType<Agent["callTool"]>>): T => {
  expect(result.isError ?? false, result.content?.[0]?.text).toBe(false);
  return result.structuredContent as T;
};

function block(prompt: string, tag: string): string | null {
  return prompt.match(new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`))?.[1] ?? null;
}

const transcriptOf = (prompt: string) => block(prompt, "preloaded-transcript-data");
const offerOf = (prompt: string) => block(prompt, "preloaded-check-data");
/** A request as Antigravity is first sent it, its instructions wrapped in. */
const requestBytes = (sent: Sent) => bytes(formatAcpFirstPrompt(sent.instructions, sent.prompt));
/** A Transcript as the request carries it, between its tags. */
const taggedBytes = (transcript: string) =>
  bytes(`<preloaded-transcript-data>\n${transcript}\n</preloaded-transcript-data>`);
/** Each request names a read plan of its own for the Folder's parts. */
const plansAside = (prompt: string | undefined) => prompt?.replace(/\bplan [a-z0-9]+\b/g, "plan …");

function programs() {
  const runs: Sent[] = [];
  let act: Act = async () => ({ reply: "Wrote the meeting notes." });
  let failure: unknown = null;
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    purge: async () => true,
    choosesModes: () => false,
    async run(request) {
      const sent: Sent = {
        client: request.client,
        instructions: request.instructions,
        prompt: request.deliverPrompt ? request.deliverPrompt() : request.prompt,
        plainPrompt: request.deliverPrompt?.plain,
        folder: filesFolderOf(request),
        progress: request.progress,
      };
      runs.push(sent);
      request.started?.();
      try {
        const agent = async () => (await connectLegacyAgent(request.server)) as unknown as Agent;
        return { kind: "finished", reply: (await act(agent, sent)).reply };
      } catch (error) {
        failure = error;
        throw error;
      }
    },
  };
  return {
    adapter,
    runs,
    acting: (next: Act) => {
      act = next;
    },
    rethrowIfFailed: () => {
      if (failure) throw failure;
    },
  };
}

/**
 * Records `lines` the way a meeting is heard and stops it. A long one goes a line every two
 * seconds, a few lines behind at most; a short one waits for each line to be heard.
 */
async function stoppedMeeting(
  lines: readonly string[],
  runner: ReturnType<typeof programs>,
  files: boolean,
  client: "antigravity" | "claude-code" = "antigravity",
) {
  const meeting = await startLiveAgentMeeting(
    vi.fn<Summarize>(),
    false,
    [...lines],
    client,
    await ownAiWithFiles(runner.adapter, files),
  );
  const id = meeting.meeting.id;
  if (lines.length <= 20) {
    for (let at = 1; at <= lines.length; at += 1) {
      meeting.push(3000);
      await until(meeting.core, id, (state) => state.lines >= at);
    }
  } else {
    const heard = async () =>
      (await meeting.core.listMeetings()).find((each) => each.id === id)?.transcript?.lines ?? 0;
    for (let at = 1; at <= lines.length; at += 1) {
      meeting.push(2000);
      if (at % 5 !== 0) continue;
      let last = -1;
      let still = 0;
      await vi.waitFor(
        async () => {
          const now = await heard();
          if (now >= at - 4) return;
          // More sound only once nothing new is heard: a busy machine is slow, not short of audio.
          still = now === last ? still + 1 : 0;
          last = now;
          if (still >= 10) {
            meeting.push(500);
            still = 0;
          }
          throw new Error("The Transcript is behind the recording.");
        },
        { timeout: 60_000, interval: 100 },
      );
    }
    meeting.push(2000, "system", true);
  }
  await meeting.core.stopMeeting(id);
  const saved = await until(
    meeting.core,
    id,
    (state) => state.state === "saved" && !!state.documentId,
  );
  const transcriptId = saved.documentId ?? "";
  await vi.waitFor(
    async () => {
      const stopped = (await meeting.core.listMeetings()).find((each) => each.id === id);
      expect(stopped?.fill?.state).not.toBe("waiting");
      expect(stopped?.fill?.state).not.toBe("filling");
      const doc = (await meeting.core.listDocuments()).find((each) => each.id === transcriptId);
      expect(doc?.status).toBe("ready");
    },
    { timeout: 60_000 },
  );
  const turns: NoteTurnEvent[] = [];
  meeting.core.on("agents.noteTurn", (turn) => turns.push(turn));
  meeting.core.on("consent.requested", (request) => {
    void meeting.core.respondToConsent(request.requestId, true);
  });
  return { ...meeting, transcriptId, turns };
}

async function ask(
  meeting: Awaited<ReturnType<typeof stoppedMeeting>>,
  pairingId: string,
  words = WRITE_NOTES,
) {
  const asked = await meeting.core.askInNote({
    mindId: meeting.meeting.mindId,
    words,
    purpose: { kind: "meeting-notes" },
    pairingId,
    conversationId: null,
  });
  if (asked.kind !== "started") throw new Error(`The request didn't start: ${asked.kind}.`);
  return vi.waitFor(
    () => {
      const end = meeting.turns.find(
        (turn) => turn.turnId === asked.turnId && turn.state !== "working",
      );
      if (!end) throw new Error("Still working.");
      return end;
    },
    { timeout: 60_000 },
  );
}

async function pairingFor(meeting: Meeting, client: string): Promise<string> {
  if (meeting.pairing.client === client) return meeting.pairing.id;
  const { pairing } = await meeting.core.connectAgent({
    name: `${client} program`,
    client,
    folderIds: meeting.pairing.folderIds,
    propose: true,
  });
  return pairing.id;
}

async function transcriptReads(meeting: Meeting, pairingId: string, transcriptId: string) {
  return (await meeting.core.listAgentActivity(pairingId)).filter(
    (row) => row.tool === "read_passages" && row.documentIds.includes(transcriptId),
  ).length;
}

describe("the Transcript put into a Write notes request, by program (#4341)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=each program that holds a Note's conversation gets a 10-, 30- and 60-minute meeting's Transcript in the Write notes request exactly as its limit says, and otherwise the plain request that reads it with read_passages, never a part (#4341); fails_when=a program's limit moves, a Transcript over it goes in part, or one under it is left out
  test.each([true])(
    "puts the 10-, 30- and 60-minute Transcripts into each program's request as its limit says, conversation files %s",
    async (files) => {
      limits.transcript.clear();
      limits.request.clear();
      const fullLimit = new Set(["claude-code", "antigravity"]);
      const seenBytes: number[] = [];
      for (const minutes of [10, 30, 60]) {
        const runner = programs();
        const meeting = await stoppedMeeting(longMeetingTranscript(minutes).lines, runner, files);
        try {
          for (const client of NOTE_CONVERSATION_CLIENTS) {
            const pairingId = await pairingFor(meeting, client);
            const end = await ask(meeting, pairingId);
            runner.rethrowIfFailed();
            expect(end.state, client).toBe("landed");
            const sent = runner.runs.at(-1);
            expect(sent?.client).toBe(client);
            const transcript = transcriptOf(sent?.prompt ?? "");
            const preloaded = fullLimit.has(client) || minutes === 10;
            expect(transcript !== null, `${client}, ${minutes} minutes`).toBe(preloaded);
            if (transcript === null) {
              expect(sent?.prompt).toContain(readTranscriptFirst(files));
            } else {
              expect(JSON.parse(transcript).next).toBeNull();
              seenBytes[minutes] = taggedBytes(transcript);
            }
            if (client === "antigravity") expect(requestBytes(sent as Sent)).toBeLessThan(160_000);
          }
        } finally {
          meeting.core.close();
        }
      }
      expect(seenBytes[10]).toBeLessThan(32_000);
      expect(seenBytes[30]).toBeGreaterThan(32_000);
      expect(seenBytes[60]).toBeGreaterThan(100_000);
      expect(seenBytes[60]).toBeLessThan(120_000);
    },
    300_000,
  );

  // protects=a Transcript whose bytes between its tags reach the program's limit is not put into the request, nothing of it goes in part, the request is the one built without it, and no read of it is recorded; one byte under the limit it goes whole (#4341); fails_when=the limit counts anything but the Transcript as sent, lets one reach it, or a Transcript over it goes in part
  test.each([true])(
    "leaves out a Transcript that reaches the limit, the request then byte-equal to the plain one, conversation files %s",
    async (files) => {
      limits.transcript.clear();
      limits.request.clear();
      const runner = programs();
      const meeting = await stoppedMeeting(
        longMeetingTranscript(10).lines,
        runner,
        files,
        "claude-code",
      );
      try {
        const pairingId = meeting.pairing.id;
        limits.transcript.set("claude-code", 10_000_000);
        await ask(meeting, pairingId);
        const whole = runner.runs.at(-1);
        const sentWhole = transcriptOf(whole?.prompt ?? "") ?? "";
        expect(sentWhole).not.toBe("");
        const most = taggedBytes(sentWhole);

        limits.transcript.set("claude-code", most + 1);
        await ask(meeting, pairingId);
        expect(transcriptOf(runner.runs.at(-1)?.prompt ?? "")).toBe(sentWhole);

        const readsBefore = await transcriptReads(meeting, pairingId, meeting.transcriptId);
        limits.transcript.set("claude-code", most);
        await ask(meeting, pairingId);
        runner.rethrowIfFailed();
        const over = runner.runs.at(-1);
        expect(over?.prompt).not.toContain("<preloaded-transcript-data>");
        expect(plansAside(over?.prompt)).toBe(plansAside(whole?.plainPrompt));
        expect(over?.prompt).toContain(readTranscriptFirst(files));
        expect(await transcriptReads(meeting, pairingId, meeting.transcriptId)).toBe(readsBefore);
      } finally {
        limits.transcript.clear();
        meeting.core.close();
      }
    },
    120_000,
  );

  // protects=the limit counts a Chinese Transcript's UTF-8 bytes, three to a character, not its characters (#4341); fails_when=a Chinese Transcript over the limit in bytes but under it in characters goes into the request
  test.each([true])(
    "counts a Chinese Transcript in bytes, not characters, conversation files %s",
    async (files) => {
      limits.transcript.clear();
      limits.request.clear();
      const lines = [
        "我们决定把发布日期从周一改到周五，等质量检查签字以后再上线。",
        "玛雅负责最后的预发布检查清单，周四下午之前发给大家。",
        "第三季度的招聘计划已经批准，新增两名后端工程师。",
        "客户支持团队下周开始轮班，周末也有人值守。",
      ];
      const runner = programs();
      const meeting = await stoppedMeeting(lines, runner, files, "claude-code");
      try {
        const pairingId = meeting.pairing.id;
        limits.transcript.set("claude-code", 10_000_000);
        await ask(meeting, pairingId);
        const sent = transcriptOf(runner.runs.at(-1)?.prompt ?? "") ?? "";
        expect(sent).toContain("周五");
        expect(bytes(sent)).toBeGreaterThan(sent.length + 200);

        limits.transcript.set("claude-code", sent.length);
        await ask(meeting, pairingId);
        expect(runner.runs.at(-1)?.prompt).not.toContain("<preloaded-transcript-data>");

        limits.transcript.set("claude-code", taggedBytes(sent) + 1);
        await ask(meeting, pairingId);
        runner.rethrowIfFailed();
        expect(transcriptOf(runner.runs.at(-1)?.prompt ?? "")).toBe(sent);
      } finally {
        limits.transcript.clear();
        meeting.core.close();
      }
    },
    120_000,
  );
});

const crossing = (n: number) =>
  `Harbour crossing ${n} carried ${10_000 + n} passengers in 2025, with berth ${(n % 12) + 1} cleared before the tide turned and the ferry log signed by the duty officer on the morning shift.`;
const LONG_NOTE_SENTENCES = 120;

/** A stopped meeting whose Note is long: a whole-Note Check offer for it is as large as one gets. */
async function meetingWithLongNote(
  files: boolean,
  client: "antigravity" | "claude-code" = "antigravity",
) {
  const runner = programs();
  const meeting = await stoppedMeeting(longMeetingTranscript(10).lines, runner, files, client);
  const sentences = Array.from({ length: LONG_NOTE_SENTENCES }, (_, at) => crossing(at + 1));
  const sources = await createSourceFolder();
  const [report] = await addAndProcess(meeting.core, [
    await writeSourceFile(
      sources,
      "Harbour report.md",
      `# Harbour report\n\n${sentences.join("\n\n")}\n`,
    ),
  ]);
  if (!report) throw new Error("Expected the harbour report.");
  const [folderId] = meeting.pairing.folderIds;
  if (folderId) await meeting.core.assignDocumentGroup(report.id, folderId);
  const mind = await connectToMind(meeting.core, meeting.meeting.mindId);
  writeMind(
    mind,
    sentences.map((each) => note(each)),
  );
  await mind.settled();
  return { meeting, runner, mind };
}

/** The sizes of a request carrying both a 10-minute Transcript and a long Note's Check offer. */
async function measureBothPreloads(files: boolean) {
  limits.request.set("antigravity", 1);
  const { meeting, runner, mind } = await meetingWithLongNote(files);
  try {
    const pairingId = await pairingFor(meeting, "gemini-cli");
    await ask(meeting, pairingId, CHECK_NOTE);
    runner.rethrowIfFailed();
    const sent = runner.runs.at(-1) as Sent;
    const transcript = transcriptOf(sent.prompt);
    const offer = offerOf(sent.prompt);
    expect(transcript, "a program with no request bound keeps both").not.toBeNull();
    expect(offer).not.toBeNull();
    return {
      whole: requestBytes(sent),
      transcript: bytes(transcript ?? ""),
      offer: bytes(offer ?? ""),
    };
  } finally {
    limits.request.clear();
    mind.doc.destroy();
    meeting.core.close();
  }
}

describe("an Antigravity request kept under what it takes whole (#4341)", () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  // protects=the bound counts the request as Antigravity is first sent it, its instructions wrapped in: a Transcript whose request reaches the bound only with that wrapper is left out whole, and one byte more of room lets it in (#4341); fails_when=a request reaches the bound once its instructions are wrapped in
  test.each([true])(
    "leaves the Transcript out of a request that fits only without the instructions' wrapper, conversation files %s",
    async (files) => {
      limits.transcript.clear();
      limits.request.clear();
      const runner = programs();
      const meeting = await stoppedMeeting(longMeetingTranscript(10).lines, runner, files);
      try {
        const pairingId = meeting.pairing.id;
        limits.request.set("antigravity", 10_000_000);
        await ask(meeting, pairingId);
        const whole = runner.runs.at(-1) as Sent;
        expect(transcriptOf(whole.prompt)).not.toBeNull();
        const asSent = requestBytes(whole);
        expect(bytes(whole.instructions) + bytes(whole.prompt)).toBeLessThan(asSent);

        limits.request.set("antigravity", asSent);
        await ask(meeting, pairingId);
        const atBound = runner.runs.at(-1) as Sent;
        expect(atBound.prompt).not.toContain("<preloaded-transcript-data>");
        expect(atBound.prompt).toContain(readTranscriptFirst(files));
        expect(requestBytes(atBound)).toBeLessThan(asSent);

        limits.request.set("antigravity", asSent + 1);
        await ask(meeting, pairingId);
        runner.rethrowIfFailed();
        expect(transcriptOf(runner.runs.at(-1)?.prompt ?? "")).not.toBeNull();
      } finally {
        limits.request.clear();
        meeting.core.close();
      }
    },
    120_000,
  );

  // protects=when a Write notes request with the Transcript and a long Note's Check offer would pass what Antigravity takes whole, the Transcript is left out whole and read with read_passages, the offer still goes, and no read of the Transcript is recorded; another program's request is not touched (#4341); fails_when=Antigravity is sent a request it would cut, the Transcript goes in part, or its read is recorded though it wasn't sent
  test.each([true])(
    "leaves the Transcript out first when a long Note's Check offer would push the request past it, conversation files %s",
    async (files) => {
      const sizes = await measureBothPreloads(files);
      expect(sizes.whole).toBeLessThan(160_000);
      expect(sizes.offer).toBeGreaterThan(10_000);
      const most = sizes.whole - Math.floor(sizes.transcript / 2);
      limits.request.set("antigravity", most);
      const { meeting, runner, mind } = await meetingWithLongNote(files);
      try {
        const pairingId = meeting.pairing.id;
        await ask(meeting, pairingId, CHECK_NOTE);
        runner.rethrowIfFailed();
        const sent = runner.runs.at(-1) as Sent;
        expect(requestBytes(sent)).toBeLessThan(most);
        expect(sent.prompt).not.toContain("<preloaded-transcript-data>");
        expect(sent.prompt).toContain(readTranscriptFirst(files));
        expect(offerOf(sent.prompt)).not.toBeNull();
        expect(await transcriptReads(meeting, pairingId, meeting.transcriptId)).toBe(0);
      } finally {
        limits.request.clear();
        mind.doc.destroy();
        meeting.core.close();
      }
    },
    180_000,
  );

  // protects=when even the Check offer alone would pass what Antigravity takes whole, the request goes with neither preload and the whole-Note Check still completes through check_mind_yourself and report_check (#4341); fails_when=the offer is sent in a request Antigravity would cut, or the Check can't complete by the tool path
  test.each([true])(
    "leaves the Check offer out too when it alone is too much, and the Check completes through the tools, conversation files %s",
    async (files) => {
      const sizes = await measureBothPreloads(files);
      const most = sizes.whole - sizes.transcript - Math.floor(sizes.offer / 2);
      limits.request.set("antigravity", most);
      const { meeting, runner, mind } = await meetingWithLongNote(files);
      let checked = 0;
      runner.acting(async (agent, sent) => {
        expect(offerOf(sent.prompt)).toBeNull();
        const connected = await agent();
        const mindId = meeting.meeting.mindId;
        const draw = async (task: string | undefined) =>
          structured<{
            task: string;
            sentences: { n: number; text: string }[];
            how?: string;
            more?: string;
          }>(
            await connected.callTool({
              name: "check_mind_yourself",
              arguments: { mindId, ...(task && { task }) },
            }),
          );
        let { page } = await drawPastRuleParts(draw, sent);
        while (page.sentences.length > 0) {
          const results = [];
          for (const sentence of page.sentences) {
            const fromFile = sent.folder ? await fileCitation(sent.folder, sentence.text) : null;
            if (fromFile) {
              results.push({ n: sentence.n, verdict: "supported", cites: [fromFile] });
              continue;
            }
            const found = structured<{ passages: { passageId: string }[] }>(
              await connected.callTool({ name: "search", arguments: { query: sentence.text } }),
            ).passages[0];
            const cite = structured<{ citations: { cite: string | null }[] }>(
              await connected.callTool({
                name: "cite",
                arguments: {
                  citations: [{ passageId: found?.passageId ?? "", quote: sentence.text }],
                },
              }),
            ).citations[0]?.cite;
            results.push({ n: sentence.n, verdict: "supported", cites: [cite] });
          }
          checked += results.length;
          const reported = structured<{ task?: string; sentences?: { n: number; text: string }[] }>(
            await connected.callTool({
              name: "report_check",
              arguments: { mindId, task: page.task, results },
            }),
          );
          page = { ...page, task: reported.task ?? "", sentences: reported.sentences ?? [] };
        }
        return { reply: `Checked ${checked} sentences.` };
      });
      try {
        const pairingId = meeting.pairing.id;
        const end = await ask(meeting, pairingId, CHECK_NOTE);
        runner.rethrowIfFailed();
        expect(end.state).toBe("landed");
        const sent = runner.runs.at(-1) as Sent;
        expect(requestBytes(sent)).toBeLessThan(most);
        expect(sent.prompt).not.toContain("<preloaded-transcript-data>");
        expect(plansAside(sent.prompt)).toBe(plansAside(sent.plainPrompt));
        expect(checked).toBe(LONG_NOTE_SENTENCES);
        expect(await transcriptReads(meeting, pairingId, meeting.transcriptId)).toBe(0);
        const view = await noteCheckView(meeting.core, meeting.meeting.mindId);
        view.client.doc.destroy();
        expect(view.health.supported).toBe(LONG_NOTE_SENTENCES);
      } finally {
        limits.request.clear();
        mind.doc.destroy();
        meeting.core.close();
      }
    },
    180_000,
  );
});
