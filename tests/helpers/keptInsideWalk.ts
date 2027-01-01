/**
 * Seeded random walk over the work-wall promise ("Keep this Folder's work inside it"):
 * exercises all ways out (sent files, copied text, built-in check, edit with AI, file check,
 * connected check, Note conversation, MCP tools, meeting notes) across random Library/Note
 * mutations, plus reverse checks inside own walls and open Documents.
 */
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { JSONContent } from "@tiptap/core";
import type { Pictures, SystemCalendarEvent } from "../../src/core/adapters";
import {
  ALL_SHARED_ID,
  CITATION_NODE,
  DOCUMENT_CHIP_NODE,
  INCLUDE_IN_CONTEXT_ATTRIBUTE,
  type NoteTurnEvent,
  type SearchScope,
} from "../../src/core/api";
import { createFakeSystemCalendar } from "../../src/core/calendars/fakeSystem";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { createScrubber } from "../../src/main/crashScrubber";
import { createFileLogger, createLogFile } from "../../src/main/log";
import { setMindScope } from "../../src/shared/mindScope";
import { NO_SCOPE } from "../../src/shared/searchScope";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "./agents";
import { isCheckRun, sentenceOf, unsupportedReply } from "./checks";
import { shownPassages, transcriptCitations } from "./citations";
import { type Agent, makeRunner } from "./conversationFiles";
import { createTempDataFolder, manualClock, NO_MODEL_FILES } from "./core";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "./documents";
import {
  auditLogAndProblemReport,
  createSecretPictureRecognizer,
  runConversationFilesWallAudit,
} from "./keptInsideConversationFiles";
import {
  findSecretHit,
  type LeakFinding,
  runWaysOut,
  type WaysOutContext,
} from "./keptInsideWaysOut";
import {
  citationAttrs,
  type DocKey,
  docContent,
  KeptInsideWorld,
  type TrackedDoc,
  type TrackedNote,
} from "./keptInsideWorld";
import { connectToMind } from "./mindClient";
import { readMind, writeMind } from "./minds";
import { judgesNothing, type ModelCall, scriptedModel } from "./models";
import { fakePrinter } from "./printer";
import { random } from "./random";
import {
  inProcessTranscriber,
  NO_TRANSCRIPTION_FILES,
  transcriptRead,
  until,
} from "./transcription";

export type { LeakFinding };

export interface KeptInsideWalkResult {
  seed: number;
  nested: boolean;
  steps: string[];
  leaks: LeakFinding[];
  reverseFaults: string[];
}

const TINY_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);

export async function walkKeptInside(seed: number): Promise<KeptInsideWalkResult> {
  await buildAgentShim();
  const rng = random(seed);
  const steps: string[] = [];
  const leaks: LeakFinding[] = [];
  const reverseFaults: string[] = [];

  const modelPayloads: string[] = [];
  let probeTerms: string[] = [];
  let onCheckCall: (() => void) | null = null;
  let activeMemoHeading = "";
  let activeMemoQuote = "";
  const model = scriptedModel(
    (call: ModelCall) => {
      modelPayloads.push(JSON.stringify({ system: call.system, prompt: call.options.prompt }));
      if (isCheckRun(call)) {
        if (onCheckCall) {
          const hook = onCheckCall;
          onCheckCall = null;
          hook();
        }
        if (call.results.length === 0) {
          const query = probeTerms.join(" ") || sentenceOf(call);
          return { calls: [{ tool: "search_documents", input: { query } }] };
        }
        return { text: unsupportedReply(call) };
      }
      if (call.prompt.includes("voice memo the User just recorded") && activeMemoHeading) {
        const blockMatch = /<live-transcript>\n([\s\S]*?)\n<\/live-transcript>/.exec(call.prompt);
        const shown = shownPassages(blockMatch?.[1] ?? "");
        const cited = transcriptCitations(call, shown, { 1: activeMemoQuote });
        if (cited) return cited;
        return { text: `# ${activeMemoHeading}\n\n${activeMemoQuote} [^1]` };
      }
      const nums = [...call.prompt.matchAll(/^(\d+)\.\s/gm)].map((m) => `${m[1]}: check`);
      if (nums.length > 0) return { text: nums.join("\n") };
      return { text: "<why>Nothing needed changing.</why>" };
    },
    {
      generate: (call) => {
        modelPayloads.push(JSON.stringify({ system: call.system, prompt: call.options.prompt }));
        if (call.system.includes("Prepare three distinct")) {
          return {
            text: JSON.stringify([
              { question: "First check?", source: null, quote: null },
              { question: "Second check?", source: null, quote: null },
              { question: "Third check?", source: null, quote: null },
            ]),
          };
        }
        if (call.question === undefined) {
          return { text: JSON.stringify({ text: "", passage: "", quote: "" }) };
        }
        return judgesNothing(call);
      },
    },
  );

  let conversationAction: ((agent: Agent, prompt: string, folder: string) => Promise<void>) | null =
    null;
  const conversationsDir = await createSourceFolder();
  const { adapter: ownAi, folderFor } = makeRunner(
    conversationsDir,
    async (agent, request, folder) => {
      const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
      if (conversationAction) await conversationAction(agent, prompt, folder);
      return { kind: "finished", reply: "Reviewed." };
    },
  );
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
  });

  const { printed, printer } = fakePrinter();
  const pictures: Pictures = { png: async () => TINY_PNG };
  const clock = manualClock();
  const briefOrigin = clock.now().getTime();
  const briefEvent = (title: string, offsetMinutes: number): SystemCalendarEvent => ({
    calendarId: "work",
    id: `${title}-${seed}`,
    externalId: `${title}-${seed}`,
    occurrence: null,
    title,
    start: new Date(briefOrigin + offsetMinutes * 60_000).toISOString(),
    end: new Date(briefOrigin + (offsetMinutes + 20) * 60_000).toISOString(),
    status: "confirmed",
    allDay: false,
    organizer: null,
    attendees: [{ name: "Lee", email: "lee@example.test", self: false, status: "accepted" }],
    url: null,
    notes: null,
    location: null,
  });
  const briefEvents = [briefEvent("Walk Earlier Sync", -60), briefEvent("Walk Upcoming Sync", 60)];
  const systemCalendar = createFakeSystemCalendar({
    access: "allowed",
    calendars: [{ id: "work", title: "Work", source: "Local", kind: "local" }],
    events: briefEvents,
  });
  const capture = createFakeCapture({ now: () => clock.now().getTime() });
  const meetingSecretA = `ZQXVM1S${seed}SPEECH`;
  const meetingOpenText = `OPENMEETINGS${seed}SPEECH`;
  const micLines = [`Private discussion ${meetingSecretA}.`];
  const theirLines = [`Counterparty line ${meetingSecretA}.`];
  const engine = inProcessTranscriber({
    lines: micLines,
    theirLines,
  });

  const dataDir = await createTempDataFolder();
  const logsDir = join(dataDir, "logs");
  const scrubber = createScrubber({ homeDir: dataDir, dataDir });
  const fileLogger = createFileLogger({ file: createLogFile({ directory: logsDir }), scrubber });
  const canvasFiles = createCanvasFiles(join(dataDir, "Canvases"));
  const pictureRecognizer = createSecretPictureRecognizer(seed);

  const { core } = await startAgentsCore(
    model,
    {
      ownAi,
      conversationFilesStore: store,
      canvasFiles,
      log: fileLogger,
      textRecognizer: pictureRecognizer,
      textRecognitionModelSource: NO_MODEL_FILES,
      printer,
      pictures,
      audioCapture: capture,
      systemCalendar,
      transcriber: engine.transcriber,
      transcriptionModelSource: NO_TRANSCRIPTION_FILES,
      transcriptionKeyFetch: async () => new Response(null, { status: 200 }),
      now: clock.now,
    },
    { dataDir, modelSetUp: true },
  );

  let directAgent: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
  try {
    core.on("consent.requested", (request) => {
      void core.respondToConsent(request.requestId, true);
    });
    const outDir = await createTempDataFolder();
    await mkdir(outDir, { recursive: true });
    await core.setOutputLocation(outDir);
    await core.updateSettings({
      device: { meetingNoticeAccepted: true },
      user: { suggestWhileWriting: true },
    });
    await core.setAgentsEnabled(true);

    const events: NoteTurnEvent[] = [];
    core.on("agents.noteTurn", (event) => events.push(event));

    const { pairing } = await core.connectAgent({
      name: "WalkConversationAi",
      client: "claude-code",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    const directConn = await core.connectAgent({
      name: "DirectWallProbe",
      folderIds: [ALL_SHARED_ID],
      propose: true,
    });
    directAgent = await connectLegacyAgent(directConn.launch);

    const sourcesDir = await createSourceFolder();
    const world = new KeptInsideWorld(seed, rng, core, sourcesDir);
    await world.init();

    // Record one Meeting inside wallA and one in openFolder.
    const hear = (ms: number, speaking: "microphone" | "system" | null) => {
      for (let at = 0; at < ms; at += 500) {
        clock.advance(500);
        capture.push("microphone", 500, speaking !== "microphone");
        capture.push("system", 500, speaking !== "system");
      }
    };
    const recordMeetingIn = async (
      key: "meetingA" | "meetingOpen",
      folderKey: "wallA" | "openFolder",
      title: string,
      speechSecret: string,
    ) => {
      micLines[0] = `Private discussion ${speechSecret}.`;
      theirLines[0] = `Counterparty line ${speechSecret}.`;
      const folderId = world.folders.get(folderKey)?.id ?? null;
      const meeting = await core.createMeeting({ folderId });
      await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      hear(2000, "microphone");
      hear(1000, null);
      hear(2000, "system");
      hear(1000, null);
      await until(core, meeting.id, (t) => t.lines >= 2);
      await core.stopMeeting(meeting.id);
      const saved = await until(core, meeting.id, (t) => t.state === "saved");
      const doc = await transcriptRead(core, dataDir, meeting.id, saved.documentId as string);
      await core.renameMind(meeting.mindId, title);
      world.meetings.set(key, {
        id: meeting.id,
        mindId: meeting.mindId,
        transcriptId: doc.id,
        folderKey,
        speechSecret,
      });
    };
    await recordMeetingIn("meetingA", "wallA", "Wall A Sync", meetingSecretA);
    await recordMeetingIn("meetingOpen", "openFolder", "Open Sync", meetingOpenText);

    // Record one voice memo inside wallA and one in openFolder (checking memo heading & tidying).
    const memoSecretA = `ZQXVMEMO1S${seed}SPEECH`;
    const memoHeadingA = `ZQXVMEMOHDR${seed}`;
    const memoOpenText = `OPENMEMO1S${seed}SPEECH`;
    const waitMemoFill = async (meetingId: string) => {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const fill = (await core.listMeetings()).find((each) => each.id === meetingId)?.fill;
        if (fill && fill.state !== "waiting" && fill.state !== "filling") return fill;
        await new Promise((r) => setTimeout(r, 25));
      }
      return undefined;
    };
    const recordMemoIn = async (
      key: string,
      folderKey: "wallA" | "openFolder",
      speechSecret: string,
      headingSecret: string,
    ) => {
      const line = `Private memo ${headingSecret} ${speechSecret}.`;
      micLines[0] = line;
      theirLines[0] = line;
      activeMemoHeading = headingSecret;
      activeMemoQuote = line;
      const folderId = world.folders.get(folderKey)?.id ?? null;
      let memoMindId: string | undefined;
      const memoLeftOutPhrase = `LEFTOUTMEMOS${seed}PRIVATE`;
      if (folderKey === "openFolder") {
        const preMind = await core.createMind({ ...(folderId ? { folderId } : {}) });
        const preClient = await connectToMind(core, preMind.id);
        writeMind(preClient, [
          {
            type: "paragraph",
            attrs: { id: randomUUID(), [INCLUDE_IN_CONTEXT_ATTRIBUTE]: false },
            content: [{ type: "text", text: `Private switched-off note ${memoLeftOutPhrase}.` }],
          },
        ]);
        await preClient.settled();
        memoMindId = preMind.id;
      }
      modelPayloads.length = 0;
      const memo = await core.recordMemo(memoMindId ? { mindId: memoMindId } : { folderId });
      hear(2000, "microphone");
      hear(1000, null);
      await until(core, memo.id, (t) => t.lines >= 1);
      await core.stopMeeting(memo.id);
      const saved = await until(core, memo.id, (t) => t.state === "saved");
      const doc = await transcriptRead(core, dataDir, memo.id, saved.documentId as string);
      await waitMemoFill(memo.id);
      activeMemoHeading = "";
      activeMemoQuote = "";
      if (folderKey === "wallA") {
        const mind = (await core.listMinds()).find((m) => m.id === memo.mindId);
        if (!mind?.autoTitle.includes(headingSecret)) {
          reverseFaults.push(
            `voiceMemoA did not get tidied heading (${mind?.autoTitle ?? "none"})`,
          );
        }
      }
      if (folderKey === "openFolder") {
        const noteOpen = world.notes.get("noteOpen") as TrackedNote;
        const forbidden = [
          ...world.forbiddenFor(noteOpen),
          { token: memoLeftOutPhrase, kind: "left-out" as const, source: "voiceMemoOpen" },
        ];
        for (const f of forbidden) {
          const joined = modelPayloads.join("\n---\n");
          const at = findSecretHit(joined, f);
          if (at >= 0) {
            leaks.push({
              seed,
              step: "voice-memo-open",
              note: "noteOpen",
              surface: "voice-memo.tidy-model",
              token: f.token,
              kind: f.kind,
              source: f.source,
              excerpt: joined.slice(Math.max(0, at - 60), at + f.token.length + 60),
            });
          }
        }
        // Also put a walled Document chip on the first line of the untitled open voice memo
        // to test whether its heading / Transcript rename (`givenMindName`) withholds the chip!
        const a1 = world.docs.get("a1") as TrackedDoc;
        const memoClient = await connectToMind(core, memo.mindId);
        const existing = (readMind(memoClient).toJSON().content ?? []) as JSONContent[];
        writeMind(memoClient, [
          {
            type: "heading",
            attrs: { id: randomUUID(), level: 1 },
            content: [
              { type: "text", text: "Memo ref " },
              { type: DOCUMENT_CHIP_NODE, attrs: { documentId: a1.id, name: a1.name } },
            ],
          },
          ...existing.slice(1),
        ]);
        await memoClient.settled();
        const openTranscript = (await core.listDocuments()).find((d) => d.id === doc.id);
        if (openTranscript) {
          const forbidden2 = world.forbiddenFor(noteOpen);
          for (const f of forbidden2) {
            if (findSecretHit(openTranscript.name, f) >= 0) {
              leaks.push({
                seed,
                step: "voice-memo-open-heading",
                note: "noteOpen",
                surface: "voice-memo.transcript-name",
                token: f.token,
                kind: f.kind,
                source: f.source,
                excerpt: openTranscript.name,
              });
            }
          }
        }
        // Restore clean heading on open memo so it does not pollute later probes.
        writeMind(memoClient, existing);
        await memoClient.settled();
      }
      world.meetings.set(key, {
        id: memo.id,
        mindId: memo.mindId,
        transcriptId: doc.id,
        folderKey,
        speechSecret,
        headingSecret,
      });
    };
    await recordMemoIn("voiceMemoA", "wallA", memoSecretA, memoHeadingA);
    await recordMemoIn("voiceMemoOpen", "openFolder", memoOpenText, `OPENMEMOHDR${seed}`);

    // Set up an earlier untitled open Meeting (first line with a walled chip) + upcoming Meeting for brief checks.
    let briefMindId: string | null = null;
    await core.connectCalendar("mac");
    const calEvents = await core.listCalendarEvents({
      from: briefEvents[0]?.start ?? "",
      to: briefEvents.at(-1)?.end ?? "",
    });
    const earlierEv = calEvents.find((e) => e.title === "Walk Earlier Sync");
    const upcomingEv = calEvents.find((e) => e.title === "Walk Upcoming Sync");
    if (earlierEv && upcomingEv) {
      const earlierMindId = (await core.takeEventNotes(earlierEv.id)).mindId;
      briefMindId = (await core.takeEventNotes(upcomingEv.id)).mindId;
      const openFolderId = world.folders.get("openFolder")?.id ?? null;
      if (openFolderId) {
        await core.moveToFolder({ mindIds: [earlierMindId, briefMindId], folderId: openFolderId });
      }
      micLines[0] = `Earlier open discussion ${meetingOpenText}.`;
      theirLines[0] = `Earlier open follow-up ${meetingOpenText}.`;
      const earlierMeeting = await core.createMeeting({ mindId: earlierMindId });
      await core.startMeeting({ meetingId: earlierMeeting.id, systemAudio: true });
      hear(2000, "microphone");
      hear(1000, null);
      await until(core, earlierMeeting.id, (t) => t.lines >= 1);
      await core.stopMeeting(earlierMeeting.id);
      const savedEarlier = await until(core, earlierMeeting.id, (t) => t.state === "saved");
      await transcriptRead(core, dataDir, earlierMeeting.id, savedEarlier.documentId as string);
      await core.renameMind(earlierMindId, "");
      const a1 = world.docs.get("a1") as TrackedDoc;
      const earlierClient = await connectToMind(core, earlierMindId);
      writeMind(earlierClient, [
        {
          type: "paragraph",
          attrs: { id: randomUUID() },
          content: [
            { type: "text", text: "Earlier ref " },
            { type: DOCUMENT_CHIP_NODE, attrs: { documentId: a1.id, name: a1.name } },
          ],
        },
      ]);
      await earlierClient.settled();
    }

    const ctx: WaysOutContext = {
      seed,
      core,
      world,
      pairing,
      directPairing: directConn.pairing,
      directAgent,
      briefMindId,
      events,
      printed,
      modelPayloads,
      setProbeTerms: (terms) => {
        probeTerms = terms;
      },
      setOnCheckCall: (hook) => {
        onCheckCall = hook;
      },
      setConversationAction: (action) => {
        conversationAction = action;
      },
      seenInConversation: new Map(),
      savedAsSource: new Set(),
      leaks,
      reverseFaults,
    };

    const initialOutside = world.notes.get("noteOpen") as TrackedNote;
    await runConversationFilesWallAudit({
      seed,
      core,
      world,
      pairing,
      sourcesDir,
      conversationsDir,
      events,
      modelPayloads,
      setConversationAction: (action) => {
        conversationAction = action;
      },
      seenInConversation: ctx.seenInConversation,
      leaks,
      reverseFaults,
    });
    await runWaysOut(ctx, "initial", initialOutside, { full: true, includeReverse: true });
    const plainOpen = world.notes.get("notePlainOpen") as TrackedNote;
    await runWaysOut(ctx, "initial-plain-open", plainOpen, { full: true, includeReverse: false });
    const untitled = world.notes.get("noteUntitled") as TrackedNote;
    await runWaysOut(ctx, "initial-untitled", untitled, { full: false, includeReverse: false });
    const noteB = world.notes.get("noteB") as TrackedNote;
    await runWaysOut(ctx, "initial-wallB", noteB, { full: false, includeReverse: false });

    const stepKinds = [
      "newer-version",
      "rename-doc",
      "move-doc",
      "delete-restore-doc",
      "toggle-wall",
      "move-note",
      "add-mixed-sentence",
      "change-scope",
    ] as const;

    const pickDoc = (keys: readonly DocKey[]): TrackedDoc =>
      world.docs.get(rng.pick(keys)) as TrackedDoc;

    for (let i = 0; i < 3; i++) {
      const kind = rng.pick(stepKinds);
      let label: string = kind;

      if (kind === "newer-version") {
        const doc = pickDoc(["a1", "a2", "b1", "b2"]);
        if (!doc.deleted) {
          doc.version++;
          const newText = `${doc.textSecrets[0]}V${doc.version}`;
          const newNum = String(Number(doc.quoteNums[0]) + doc.version * 1000);
          await writeSourceFile(
            sourcesDir,
            doc.path.split("/").at(-1) ?? `${doc.key}.${doc.ext}`,
            docContent(doc.ext, newText, newNum),
          );
          await core.reconcileDocuments();
          await waitForProcessing(core, [doc.id]);
          const refreshed = (await core.listDocuments()).find((d) => d.id === doc.id);
          if (refreshed?.contentHash) doc.contentHash = refreshed.contentHash;
          const found = await core.searchPassages(newText, { documentIds: [doc.id] });
          if (found[0]?.passageId) doc.passageId = found[0].passageId;
          doc.textSecrets.push(newText);
          doc.quoteNums.push(newNum);
          label = `newer-version(${doc.key}:v${doc.version})`;
        }
      } else if (kind === "rename-doc") {
        const doc = pickDoc(["a1", "a2", "b1", "b2", "open"]);
        if (!doc.deleted) {
          const stem = `Renamed${doc.key.toUpperCase()}s${seed}r${i}`;
          const renamed = await core.renameDocument(doc.id, `${stem}.${doc.ext}`);
          doc.name = renamed.name;
          doc.nameSecrets.push(stem);
          label = `rename-doc(${doc.key})`;
        }
      } else if (kind === "move-doc") {
        const doc = pickDoc(["a1", "a2", "b1", "b2", "open", "unfiled"]);
        if (!doc.deleted) {
          const target = rng.pick([
            world.folders.get("wallA")?.id ?? null,
            world.folders.get("wallB")?.id ?? null,
            world.folders.get("openFolder")?.id ?? null,
            null,
          ]);
          await core.assignDocumentGroup(doc.id, target);
          doc.folderId = target;
          doc.lastWallId = world.wallOfFolder(target);
          label = `move-doc(${doc.key}->${world.folderById(target)?.key ?? "unfiled"})`;
        }
      } else if (kind === "delete-restore-doc") {
        const doc = pickDoc(["a1", "b1"]);
        if (!doc.deleted) {
          doc.lastWallId = world.wallOfFolder(doc.folderId);
          await core.deleteDocument(doc.id);
          doc.deleted = true;
          label = `delete-doc(${doc.key})`;
          if (rng.next() < 0.5) {
            await runWaysOut(ctx, `${label}-while-deleted`, initialOutside, { full: false });
            await core.restore([{ kind: "document", id: doc.id }]);
            doc.deleted = false;
            label = `delete-restore-doc(${doc.key})`;
          }
        } else {
          await core.restore([{ kind: "document", id: doc.id }]);
          doc.deleted = false;
          label = `restore-doc(${doc.key})`;
        }
      } else if (kind === "toggle-wall") {
        const wallKey = rng.pick(["wallA", "wallB"] as const);
        const folder = world.folders.get(wallKey);
        if (folder) {
          await world.setWall(wallKey, !folder.keepInside);
          if (!folder.keepInside && rng.next() < 0.6) {
            await world.setWall(wallKey, true);
            label = `toggle-wall(${wallKey}:off-on)`;
          } else {
            label = `toggle-wall(${wallKey}:${folder.keepInside ? "on" : "off"})`;
          }
        }
      } else if (kind === "move-note") {
        const note = world.notes.get(
          rng.pick(["noteOpen", "noteUnfiled", "noteB"] as const),
        ) as TrackedNote;
        const target = rng.pick([
          world.folders.get("wallA")?.id ?? null,
          world.folders.get("wallB")?.id ?? null,
          world.folders.get("openFolder")?.id ?? null,
          null,
        ]);
        await core.moveToFolder({ mindIds: [note.id], folderId: target });
        note.folderId = target;
        label = `move-note(${note.key}->${world.folderById(target)?.key ?? "unfiled"})`;
      } else if (kind === "add-mixed-sentence") {
        const note = world.notes.get(rng.pick(["noteOpen", "noteUnfiled"] as const)) as TrackedNote;
        const walled = pickDoc(["a1", "b1"]);
        const open = world.docs.get("open") as TrackedDoc;
        const client = await connectToMind(core, note.id);
        const blocks = (readMind(client).toJSON().content ?? []) as JSONContent[];
        blocks.push({
          type: "paragraph",
          attrs: { id: randomUUID() },
          content: [
            { type: "text", text: "Mixed check sentence citing two files." },
            {
              type: CITATION_NODE,
              attrs: citationAttrs(
                walled,
                `Record ${walled.textSecrets.at(-1)} reports ${walled.quoteNums.at(-1)} units on schedule.`,
              ),
            },
            {
              type: CITATION_NODE,
              attrs: citationAttrs(
                open,
                `Record ${open.textSecrets.at(-1)} reports ${open.quoteNums.at(-1)} units on schedule.`,
              ),
            },
          ],
        });
        writeMind(client, blocks);
        await client.settled();
        label = `add-mixed-sentence(${note.key}:${walled.key}+open)`;
      } else if (kind === "change-scope") {
        const note = world.notes.get(
          rng.pick(["noteOpen", "noteUnfiled", "noteA"] as const),
        ) as TrackedNote;
        const wallAId = world.folders.get("wallA")?.id ?? "";
        const openId = world.folders.get("openFolder")?.id ?? "";
        const a1 = world.docs.get("a1") as TrackedDoc;
        const open = world.docs.get("open") as TrackedDoc;
        const scopeChoice: SearchScope = rng.pick([
          NO_SCOPE,
          { folderIds: [openId], tagIds: [], documentIds: [] },
          { folderIds: [wallAId], tagIds: [], documentIds: [] },
          { folderIds: [], tagIds: [], documentIds: [a1.id, open.id] },
        ]);
        const client = await connectToMind(core, note.id);
        setMindScope(client.doc, scopeChoice);
        await client.settled();
        label = `change-scope(${note.key})`;
      }

      steps.push(label);
      const targetNote =
        [...world.notes.values()].find((n) => world.wallOfNote(n) === null) ??
        (world.notes.get("noteOpen") as TrackedNote);
      await runWaysOut(ctx, label, targetNote, { full: i === 2 });
    }
    await auditLogAndProblemReport({ seed, logsDir, scrubber, world, leaks });
    return { seed, nested: world.nested, steps, leaks, reverseFaults };
  } finally {
    await directAgent?.close();
    core.close();
    await rm(conversationsDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
