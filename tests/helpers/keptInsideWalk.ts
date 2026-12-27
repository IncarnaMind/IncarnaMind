/**
 * Seeded random walk over the work-wall promise ("Keep this Folder's work inside it"):
 * exercises all ways out (sent files, copied text, built-in check, edit with AI, file check,
 * connected check, Note conversation, MCP tools, meeting notes) across random Library/Note
 * mutations, plus reverse checks inside own walls and open Documents.
 */
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import type { JSONContent } from "@tiptap/core";
import type { Pictures } from "../../src/core/adapters";
import {
  ALL_SHARED_ID,
  CITATION_NODE,
  type NoteTurnEvent,
  type SearchScope,
} from "../../src/core/api";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { setMindScope } from "../../src/shared/mindScope";
import { NO_SCOPE } from "../../src/shared/searchScope";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "./agents";
import { isCheckRun, sentenceOf, unsupportedReply } from "./checks";
import { type Agent, makeRunner } from "./conversationFiles";
import { createTempDataFolder, manualClock } from "./core";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "./documents";
import { type LeakFinding, runWaysOut, type WaysOutContext } from "./keptInsideWaysOut";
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
  const model = scriptedModel(
    (call: ModelCall) => {
      modelPayloads.push(JSON.stringify({ system: call.system, prompt: call.options.prompt }));
      if (isCheckRun(call)) {
        if (call.results.length === 0) {
          const query = probeTerms.join(" ") || sentenceOf(call);
          return { calls: [{ tool: "search_documents", input: { query } }] };
        }
        return { text: unsupportedReply(call) };
      }
      const nums = [...call.prompt.matchAll(/^(\d+)\.\s/gm)].map((m) => `${m[1]}: check`);
      if (nums.length > 0) return { text: nums.join("\n") };
      return { text: "<why>Nothing needed changing.</why>" };
    },
    {
      generate: (call) => {
        modelPayloads.push(JSON.stringify({ system: call.system, prompt: call.options.prompt }));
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
  const capture = createFakeCapture({ now: () => clock.now().getTime() });
  const meetingSecretA = `ZQXVM1S${seed}SPEECH`;
  const meetingOpenText = `OPENMEETINGS${seed}SPEECH`;
  const micLines = [`Private discussion ${meetingSecretA}.`];
  const theirLines = [`Counterparty line ${meetingSecretA}.`];
  const engine = inProcessTranscriber({
    lines: micLines,
    theirLines,
  });

  const { core, dataDir } = await startAgentsCore(
    model,
    {
      ownAi,
      conversationFilesStore: store,
      printer,
      pictures,
      audioCapture: capture,
      transcriber: engine.transcriber,
      transcriptionModelSource: NO_TRANSCRIPTION_FILES,
      transcriptionKeyFetch: async () => new Response(null, { status: 200 }),
      now: clock.now,
    },
    { modelSetUp: true },
  );

  let directAgent: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
  try {
    core.on("consent.requested", (request) => {
      void core.respondToConsent(request.requestId, true);
    });
    const outDir = await createTempDataFolder();
    await mkdir(outDir, { recursive: true });
    await core.setOutputLocation(outDir);
    await core.updateSettings({ device: { meetingNoticeAccepted: true } });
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

    const ctx: WaysOutContext = {
      seed,
      core,
      world,
      pairing,
      directPairing: directConn.pairing,
      directAgent,
      events,
      printed,
      modelPayloads,
      setProbeTerms: (terms) => {
        probeTerms = terms;
      },
      setConversationAction: (action) => {
        conversationAction = action;
      },
      seenInConversation: new Map(),
      leaks,
      reverseFaults,
    };

    const initialOutside = world.notes.get("noteOpen") as TrackedNote;
    await runWaysOut(ctx, "initial", initialOutside, { full: true, includeReverse: true });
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
    return { seed, nested: world.nested, steps, leaks, reverseFaults };
  } finally {
    await directAgent?.close();
    core.close();
  }
}
