/**
 * Live recording Meeting Transcript tests for the conversation-files path (#4392):
 * - Switch-off vs switch-on parity on "What did they just say about the price?"
 * - Whole confirmed lines only (partials stay out of the file), per-line timestamps and speakers,
 *   live status + clock time in INDEX.txt, refresh on each request and on follow-ups sent while
 *   another request runs, zero timer writes, and exact same file path before and after Stop.
 * - All 6 required scenarios: no words yet, pause/resume, recording ending between two requests,
 *   meeting in a Folder, unfiled meeting, and walled Folder (with zero outside leak).
 */

import { existsSync } from "node:fs";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { Core } from "../../src/core";
import type { OwnAiPrompt, OwnAiRunner } from "../../src/core/adapters";
import {
  CONVERSATION_INDEX_FILE,
  CONVERSATION_LIBRARY_DIR,
} from "../../src/core/agents/conversationFilesFormat";
import { ALL_SHARED_ID, type NoteRequestStart, type NoteTurnEvent } from "../../src/core/api";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { createFakeCloud } from "../../src/core/transcription/fakeCloud";
import { createConversationFilesStore } from "../../src/main/conversationFiles";
import { connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createTempDataFolder, manualClock } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import {
  inProcessTranscriber,
  NO_TRANSCRIPTION_FILES,
  transcriptRead,
  until,
} from "../helpers/transcription";

async function stopAndReadTranscript(core: Core, dataDir: string, meetingId: string) {
  await core.stopMeeting(meetingId);
  const { documentId } = await until(core, meetingId, (t) => t.documentId !== null);
  if (!documentId) throw new Error("Missing transcript documentId");
  await transcriptRead(core, dataDir, meetingId, documentId);
}

type RunRequest = Parameters<OwnAiRunner["run"]>[0];

async function waitTurnEnded(
  core: Core,
  start: NoteRequestStart,
  events: NoteTurnEvent[],
): Promise<NoteTurnEvent> {
  expect(start.kind === "started" || start.kind === "sent").toBe(true);
  if (start.kind !== "started" && start.kind !== "sent") {
    throw new Error(`Expected started/sent, got ${start.kind}`);
  }
  const { turnId } = start;
  const done = () =>
    events.find(
      (each) =>
        each.turnId === turnId &&
        (each.state === "landed" || each.state === "failed" || each.state === "stopped"),
    );
  const existing = done();
  if (existing) return existing;
  return new Promise<NoteTurnEvent>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`Turn ${turnId} did not end in time`));
    }, 20_000);
    const off = core.on("agents.noteTurn", (event) => {
      if (
        event.turnId === turnId &&
        (event.state === "landed" || event.state === "failed" || event.state === "stopped")
      ) {
        clearTimeout(timer);
        off();
        resolve(event);
      }
    });
  });
}

async function listRelFiles(dir: string, prefix = ""): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listRelFiles(join(dir, entry.name), rel)));
    else if (entry.isFile()) out.push(rel);
  }
  return out.sort();
}

async function readLibrarySnapshot(conversationDir: string) {
  const libDir = join(conversationDir, CONVERSATION_LIBRARY_DIR);
  const indexPath = join(libDir, CONVERSATION_INDEX_FILE);
  const index = existsSync(indexPath) ? await readFile(indexPath, "utf8") : "";
  const files = (await listRelFiles(libDir)).filter((f) => f !== CONVERSATION_INDEX_FILE);
  const contents: Record<string, string> = {};
  for (const rel of files) {
    contents[rel] = await readFile(join(libDir, rel), "utf8");
  }
  return { libDir, index, files, contents };
}

async function addDoc(core: Core, filePath: string, folderId: string | null) {
  const [doc] = await addAndProcess(core, [filePath]);
  if (!doc) throw new Error(`Failed to process ${filePath}`);
  if (folderId !== null) await core.assignDocumentGroup(doc.id, folderId);
  return doc;
}

interface TurnCapture {
  readonly prompt: string;
  readonly index: string;
  readonly files: string[];
  readonly contents: Record<string, string>;
  readonly libraryDir: string;
  readonly readPassagesText: string;
}

async function setupMeetingHarness(options: {
  conversationFiles: boolean;
  lines: readonly string[];
  onRun?: (
    request: RunRequest,
    dir: string,
    defaultCapture: () => Promise<TurnCapture>,
  ) => Promise<{ kind: "finished"; reply: string }>;
}) {
  const conversationsDir = await createTempDataFolder();
  const stateFile = join(await createTempDataFolder(), "state.json");
  const folderFor = async (key: string) => {
    const dir = join(conversationsDir, key);
    await mkdir(dir, { recursive: true });
    return dir;
  };
  const clock = manualClock();
  const capture = createFakeCapture({ now: () => clock.now().getTime() });
  const { transcriber } = inProcessTranscriber(
    {},
    undefined,
    createFakeCloud({ voices: 1, lines: options.lines }),
  );
  const captures: TurnCapture[] = [];
  let docIdForOff: string | null = null;
  const runner: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    folder: folderFor,
    purge: async () => true,
    async run(request: RunRequest) {
      const dir = request.conversation
        ? await folderFor(request.conversation.key)
        : conversationsDir;
      const captureDefault = async (): Promise<TurnCapture> => {
        const snap = await readLibrarySnapshot(dir);
        let readPassagesText = "";
        if (!options.conversationFiles && docIdForOff) {
          const agent = await connectLegacyAgent(request.server);
          try {
            const raw = (await agent.callTool({
              name: "read_passages",
              arguments: { documentIds: [docIdForOff], part: 1, cited: true },
            })) as {
              structuredContent?: { documents?: { text?: string }[] };
            };
            readPassagesText = raw.structuredContent?.documents?.[0]?.text ?? "";
          } finally {
            await agent.close();
          }
        }
        const entry: TurnCapture = {
          prompt: request.deliverPrompt ? request.deliverPrompt() : request.prompt,
          index: snap.index,
          files: snap.files,
          contents: snap.contents,
          libraryDir: snap.libDir,
          readPassagesText,
        };
        captures.push(entry);
        return entry;
      };
      if (options.onRun) return options.onRun(request, dir, captureDefault);
      await captureDefault();
      return { kind: "finished", reply: "Answered." };
    },
  };
  const store = createConversationFilesStore({
    folderOf: folderFor,
    conversationsRoot: () => conversationsDir,
    stateFile,
  });
  const started = await startAgentsCore(
    checkingModel({}),
    {
      now: clock.now,
      ownAi: runner,
      audioCapture: capture,
      transcriber,
      transcriptionModelSource: NO_TRANSCRIPTION_FILES,
      transcriptionKeyFetch: async () => new Response(null, { status: 200 }),
      ...(options.conversationFiles && { conversationFiles: true }),
      conversationFilesStore: store,
    },
    { modelSetUp: false },
  );
  started.core.on(
    "consent.requested",
    (req) => void started.core.respondToConsent(req.requestId, true),
  );
  await started.core.setAgentsEnabled(true);
  await started.core.setTranscriptionKey({
    route: "soniox",
    apiKey: "soniox-test-key-0123456789",
  });
  await started.core.updateSettings({
    device: { meetingNoticeAccepted: true, transcriptionRoute: "soniox" },
  });
  const events: NoteTurnEvent[] = [];
  started.core.on("agents.noteTurn", (e) => events.push(e));

  const pushSystem = (ms: number) => {
    for (let i = 0; i < ms; i += 500) {
      clock.advance(500);
      capture.push("system", 500, false);
    }
  };

  const ask = async (mindId: string, pairingId: string, words: string, conversationId?: string) => {
    const before = captures.length;
    const start = await started.core.askInNote({
      mindId,
      pairingId,
      ...(conversationId && { conversationId }),
      words,
    });
    const ended = await waitTurnEnded(started.core, start, events);
    expect(ended.state).toBe("landed");
    const convId = start.kind === "started" || start.kind === "sent" ? start.conversationId : "";
    return {
      conversationId: convId,
      capture: captures[captures.length - 1] ?? captures[before],
    };
  };

  return {
    ...started,
    clock,
    capture,
    events,
    captures,
    pushSystem,
    ask,
    setDocIdForOff: (id: string | null) => {
      docIdForOff = id;
    },
  };
}

describe("live recording Meeting Transcript on the conversation-files path (#4392)", () => {
  // protects=asking "What did they just say about the price?" while recording reaches the latest confirmed lines with speaker/time on switch-on just as on switch-off, while keeping unconfirmed partials out of the laid-out file (#4392); fails_when=switch-on misses fresh confirmed lines inside the periodic index window, drops speakers/times, writes unconfirmed partials into the file, or lists the Transcript under Unfiled
  it("matches switch-off parity for 'What did they just say about the price?' during a live call", async () => {
    const lines = [
      "We start with the rollout schedule.",
      "Our updated price is sixty-two dollars per seat.",
      "And we can waive onboarding fees if signed this week.",
    ];
    const runSide = async (conversationFiles: boolean) => {
      const env = await setupMeetingHarness({ conversationFiles, lines });
      try {
        const meeting = await env.core.createMeeting({ folderId: null });
        await env.core.renameMind(meeting.mindId, "Pricing call");
        await env.core.startMeeting({ meetingId: meeting.id, systemAudio: true });
        await until(env.core, meeting.id, (t) => t.cloud === "soniox");
        await env.core.setMeetingMicrophone({ meetingId: meeting.id, paused: true });

        // Confirm line 1 and wait for initial extraction so status is "ready".
        env.pushSystem(2_500);
        const first = await until(
          env.core,
          meeting.id,
          (t) => t.lines >= 1 && t.documentId !== null,
        );
        if (!first.documentId) throw new Error("Missing transcript documentId");
        env.setDocIdForOff(first.documentId);
        await transcriptRead(env.core, env.dataDir, meeting.id, first.documentId);

        // Confirm line 2 (about the price) 2.5 s later (well inside the 20 s periodic index window)
        // plus an unconfirmed partial of line 3.
        env.pushSystem(3_000);
        await until(
          env.core,
          meeting.id,
          (t) =>
            t.lines >= 2 && t.partials.some((partial) => partial.text.includes("And we can waive")),
        );

        const { pairing } = await env.core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [ALL_SHARED_ID],
        });
        const asked = await env.ask(
          meeting.mindId,
          pairing.id,
          "What did they just say about the price?",
        );
        return asked.capture;
      } finally {
        await env.core.close();
      }
    };

    const off = await runSide(false);
    const on = await runSide(true);

    // Switch OFF: read_passages has both confirmed lines with [time speaker], prompt has partial.
    expect(off?.readPassagesText).toContain("[0:00 Them] We start with the rollout schedule.");
    expect(off?.readPassagesText).toContain(
      "[0:02 Them] Our updated price is sixty-two dollars per seat.",
    );
    expect(off?.prompt).toContain("And we can waive");

    // Switch ON: laid-out file has BOTH confirmed lines with [time speaker], excludes unconfirmed partial,
    // sits under Meetings/ (never Unfiled), and INDEX.txt notes still recording + up to time.
    expect(on?.files).toEqual(["Meetings/Transcript · Pricing call.txt"]);
    const text = on?.contents["Meetings/Transcript · Pricing call.txt"] ?? "";
    expect(text).toContain("[0:00 Them] We start with the rollout schedule.");
    expect(text).toContain("[0:02 Them] Our updated price is sixty-two dollars per seat.");
    expect(text).not.toContain("And we can waive");
    expect(on?.prompt).toContain("And we can waive");
    expect(on?.index).toContain("This meeting's Transcript:");
    expect(on?.index).toContain(
      "- library/Meetings/Transcript · Pricing call.txt | Transcript · Pricing call | transcript | Meeting: Pricing call | still recording, up to 0:04 |",
    );
    expect(on?.index).not.toContain("Unfiled");
    expect(on?.index).not.toContain("Not in a Folder");
    expect(on?.index).not.toContain("Not ready yet");
  });

  // protects=the files laid out while the User types follow a recording Meeting's Transcript as a Send's do: a line confirmed after the typing is in the Send's file, and Stop keeps the same path (#4392); fails_when=the Send reuses the typed layout without the new line, or the path changes after Stop
  it("typing's layout during a recording: the Send has the line confirmed since, and Stop keeps the path", async () => {
    const env = await setupMeetingHarness({
      conversationFiles: true,
      lines: [
        "We start with the rollout schedule.",
        "Our updated price is sixty-two dollars per seat.",
      ],
    });
    try {
      const meeting = await env.core.createMeeting({ folderId: null });
      await env.core.renameMind(meeting.mindId, "Pricing call");
      await env.core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      await until(env.core, meeting.id, (t) => t.cloud === "soniox");
      await env.core.setMeetingMicrophone({ meetingId: meeting.id, paused: true });
      env.pushSystem(2_500);
      const first = await until(env.core, meeting.id, (t) => t.lines >= 1 && t.documentId !== null);
      if (!first.documentId) throw new Error("Missing transcript documentId");
      await transcriptRead(env.core, env.dataDir, meeting.id, first.documentId);
      const { pairing } = await env.core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });
      const path = "Meetings/Transcript · Pricing call.txt";

      await env.core.typedInNote({ mindId: meeting.mindId, pairingId: pairing.id });
      env.pushSystem(3_000);
      await until(env.core, meeting.id, (t) => t.lines >= 2);
      const during = await env.ask(meeting.mindId, pairing.id, "What did they just say?");
      expect(during.capture?.files).toEqual([path]);
      expect(during.capture?.contents[path]).toContain(
        "Our updated price is sixty-two dollars per seat.",
      );
      expect(during.capture?.index).toContain("still recording");

      await stopAndReadTranscript(env.core, env.dataDir, meeting.id);
      const { conversationId } = during;
      await env.core.typedInNote({ mindId: meeting.mindId, pairingId: pairing.id, conversationId });
      const after = await env.ask(
        meeting.mindId,
        pairing.id,
        "And after the call?",
        conversationId,
      );
      expect(after.capture?.files).toEqual([path]);
      expect(after.capture?.contents[path]).toContain(
        "Our updated price is sixty-two dollars per seat.",
      );
      expect(after.capture?.index).not.toContain("still recording");
    } finally {
      await env.core.close();
    }
  });

  // protects=covers no words yet, no timer writes, pause/resume, recording ending between requests at the same path, and report_check quoting on formatted Transcript files (#4392); fails_when=no-words-yet is missing, lines write on a timer without a request, path changes after Stop, or still-recording text lingers after Stop
  it("handles no words yet, no timer writes, pause/resume, Stop at the same path, and report_check quotes", async () => {
    const lines = [
      "First line sets the baseline budget.",
      "Second line raises the price to sixty-two dollars.",
      "Interim remark before pause.",
      "Third line confirms delivery on Thursday.",
    ];
    let runCount = 0;
    let targetMindId = "";
    const env = await setupMeetingHarness({
      conversationFiles: true,
      lines,
      async onRun(request, _dir, captureDefault) {
        runCount += 1;
        const cap = await captureDefault();
        const prompt = request.deliverPrompt ? request.deliverPrompt() : request.prompt;
        if (prompt.includes("Check the sentence")) {
          const rel = cap.files.find((f) => f.includes("Transcript · Pricing call"));
          if (!rel) throw new Error(`Missing Transcript file in ${JSON.stringify(cap.files)}`);
          const agent = await connectLegacyAgent(request.server);
          try {
            const drawn = (await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: targetMindId },
            })) as {
              structuredContent?: { task: string; sentences: { n: number; text: string }[] };
            };
            const task = drawn.structuredContent;
            if (!task?.sentences.length) throw new Error(`No sentences: ${JSON.stringify(drawn)}`);
            const raw = (await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: targetMindId,
                task: task.task,
                results: task.sentences.map((s) => ({
                  n: s.n,
                  verdict: "supported",
                  cites: [
                    {
                      file: `library/${rel}`,
                      quote: "[0:02 Them] Second line raises the price to sixty-two dollars.",
                    },
                  ],
                })),
              },
            })) as { isError?: boolean; content?: { text?: string }[] };
            expect(raw.isError ?? false, raw.content?.[0]?.text).toBe(false);
          } finally {
            await agent.close();
          }
        }
        return { kind: "finished", reply: `Turn ${runCount}` };
      },
    });
    try {
      const meeting = await env.core.createMeeting({ folderId: null });
      targetMindId = meeting.mindId;
      await env.core.renameMind(meeting.mindId, "Pricing call");
      await env.core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      await until(env.core, meeting.id, (t) => t.cloud === "soniox");
      await env.core.setMeetingMicrophone({ meetingId: meeting.id, paused: true });

      const { pairing } = await env.core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });

      // 1. No words yet: INDEX.txt shows still recording, no words yet; no Transcript file laid out.
      const turn0 = await env.ask(meeting.mindId, pairing.id, "Anything yet?");
      expect(turn0.capture?.files).toEqual([]);
      expect(turn0.capture?.index).toContain("This meeting's Transcript:");
      expect(turn0.capture?.index).toContain(
        "- Transcript · Pricing call | transcript | Meeting: Pricing call | still recording, no words yet",
      );
      expect(turn0.capture?.index).not.toContain("Not ready yet");
      expect(turn0.capture?.index).not.toContain("Unfiled");

      // 2. First confirmed line arrives -> Turn 1 lays out the file at Meetings/Transcript · Pricing call.txt.
      env.pushSystem(2_500);
      await until(env.core, meeting.id, (t) => t.lines >= 1);
      const turn1 = await env.ask(
        meeting.mindId,
        pairing.id,
        "What did they say first?",
        turn0.conversationId,
      );
      expect(turn1.capture?.files).toEqual(["Meetings/Transcript · Pricing call.txt"]);
      const livePath = turn1.capture?.files[0] ?? "";
      expect(turn1.capture?.contents[livePath]).toContain(
        "[0:00 Them] First line sets the baseline budget.",
      );
      expect(turn1.capture?.index).toContain("still recording, up to 0:02");

      // 3. Second confirmed line arrives -> WITHOUT a new request, nothing is written on a timer.
      env.pushSystem(2_500);
      await until(env.core, meeting.id, (t) => t.lines >= 2);
      await new Promise((resolve) => setTimeout(resolve, 150));
      const diskBeforeAsk = await readFile(join(turn1.capture?.libraryDir ?? "", livePath), "utf8");
      expect(diskBeforeAsk).toContain("First line sets the baseline budget.");
      expect(diskBeforeAsk).not.toContain("Second line raises the price");

      // 4. Pause the meeting -> Turn 2 refreshes with line 2 and says still recording (paused).
      await env.core.pauseMeeting(meeting.id);
      const turn2 = await env.ask(
        meeting.mindId,
        pairing.id,
        "What did they just say about the price?",
        turn0.conversationId,
      );
      expect(turn2.capture?.files).toEqual([livePath]);
      expect(turn2.capture?.contents[livePath]).toContain(
        "[0:02 Them] Second line raises the price to sixty-two dollars.",
      );
      expect(turn2.capture?.index).toContain("still recording (paused), up to 0:04");

      // 5. Resume, emit line 3, then Stop between two requests -> Turn 3 keeps exact same path,
      // includes line 3, and drops "still recording".
      await env.core.resumeMeeting(meeting.id);
      await until(env.core, meeting.id, (t) => t.cloud === "soniox");
      await env.core.setMeetingMicrophone({ meetingId: meeting.id, paused: true });
      env.pushSystem(2_500);
      await until(env.core, meeting.id, (t) => t.lines >= 3);
      await stopAndReadTranscript(env.core, env.dataDir, meeting.id);

      const turn3 = await env.ask(
        meeting.mindId,
        pairing.id,
        "Confirm delivery day.",
        turn0.conversationId,
      );
      expect(turn3.capture?.files).toEqual([livePath]);
      expect(turn3.capture?.contents[livePath]).toContain(
        "Third line confirms delivery on Thursday.",
      );
      expect(turn3.capture?.index).not.toContain("still recording");
      expect(turn3.capture?.index).toContain(
        `- library/${livePath} | Transcript · Pricing call | transcript | Meeting: Pricing call |`,
      );

      // 6. Verify report_check resolves a [0:02 Them]-prefixed quote from the laid-out Transcript file.
      const client = await connectToMind(env.core, meeting.mindId);
      writeMind(client, [note("The price was raised to sixty-two dollars.")]);
      await client.settled();
      await env.ask(meeting.mindId, pairing.id, "Check the sentence.", turn0.conversationId);
      const reopened = await env.core.openMind(meeting.mindId);
      const ydoc = new Y.Doc();
      Y.applyUpdate(ydoc, reopened.state);
      expect(ydoc.getXmlFragment("blocks").toString()).toContain("supported");
    } finally {
      await env.core.close();
    }
  });

  // protects=during the call, a Check, a question answered with a worked figure and a change written with a quote each confirm a { file, quote } of a line confirmed after the Transcript's last index, while a line the recording doesn't hold stays unconfirmed (#4392); fails_when=report_check resolves a recording Meeting's file quote without indexing its Transcript again first, or confirms it against the Transcript as laid out instead of as indexed now
  it("confirms a file quote of a line confirmed after the last index during the call", async () => {
    const lines = [
      "We start with the rollout schedule.",
      "Our updated price is 62 dollars per seat.",
      "And we can waive onboarding fees if signed this week.",
    ];
    const rel = "library/Meetings/Transcript · Pricing call.txt";
    const priceLine = "[0:02 Them] Our updated price is 62 dollars per seat.";
    const shapes = [
      {
        words: "Check the Note.",
        sentence: "The updated price is 62 dollars per seat.",
        result: (n: number) => ({
          n,
          verdict: "supported",
          cites: [{ file: rel, quote: priceLine }],
        }),
      },
      {
        words: "What would two seats cost at the new price?",
        sentence: "Two seats cost 124 dollars at the new price.",
        result: (n: number) => ({
          n,
          verdict: "supported",
          working: {
            inputs: [{ name: "price", value: 62, cite: { file: rel, quote: priceLine } }],
            expression: "price * 2",
            figure: "124 dollars",
          },
        }),
      },
      {
        words: "Fix the price in the Note.",
        sentence: "The updated price is 50 dollars per seat.",
        result: (n: number) => ({
          n,
          verdict: "contradicted",
          cites: [{ file: rel, quote: priceLine }],
          explanation: "They said 62 dollars per seat.",
          change: { replace: "50 dollars", with: "62 dollars" },
        }),
      },
      {
        words: "Check the Note.",
        sentence: "They can waive onboarding fees if signed this week.",
        result: (n: number) => ({
          n,
          verdict: "supported",
          cites: [
            {
              file: rel,
              quote: "[0:04 Them] And we can waive onboarding fees if signed this week.",
            },
          ],
        }),
      },
    ];
    const reported: { marked: number; unconfirmed: number[] }[] = [];
    for (const shape of shapes) {
      let mindId = "";
      let laidOut = "";
      const env = await setupMeetingHarness({
        conversationFiles: true,
        lines,
        async onRun(request, _dir, captureDefault) {
          const cap = await captureDefault();
          laidOut = cap.contents["Meetings/Transcript · Pricing call.txt"] ?? "";
          const agent = await connectLegacyAgent(request.server);
          try {
            const drawn = (await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId },
            })) as {
              structuredContent?: { task: string; sentences: { n: number; text: string }[] };
            };
            const task = drawn.structuredContent;
            const target = task?.sentences[0];
            if (!task || !target) throw new Error(`No sentences: ${JSON.stringify(drawn)}`);
            const raw = (await agent.callTool({
              name: "report_check",
              arguments: { mindId, task: task.task, results: [shape.result(target.n)] },
            })) as {
              isError?: boolean;
              content?: { text?: string }[];
              structuredContent?: { marked: number; unconfirmed: number[] };
            };
            expect(raw.isError ?? false, raw.content?.[0]?.text).toBe(false);
            const counts = raw.structuredContent;
            if (counts) {
              reported.push({
                marked: counts.marked,
                unconfirmed: counts.unconfirmed.map((n) => (n === target.n ? 1 : n)),
              });
            }
          } finally {
            await agent.close();
          }
          return { kind: "finished", reply: "Done." };
        },
      });
      try {
        const meeting = await env.core.createMeeting({ folderId: null });
        mindId = meeting.mindId;
        await env.core.renameMind(meeting.mindId, "Pricing call");
        await env.core.startMeeting({ meetingId: meeting.id, systemAudio: true });
        await until(env.core, meeting.id, (t) => t.cloud === "soniox");
        await env.core.setMeetingMicrophone({ meetingId: meeting.id, paused: true });
        env.pushSystem(2_500);
        const first = await until(
          env.core,
          meeting.id,
          (t) => t.lines >= 1 && t.documentId !== null,
        );
        if (!first.documentId) throw new Error("Missing transcript documentId");
        await transcriptRead(env.core, env.dataDir, meeting.id, first.documentId);
        env.pushSystem(3_000);
        await until(
          env.core,
          meeting.id,
          (t) =>
            t.lines >= 2 && t.partials.some((partial) => partial.text.includes("And we can waive")),
        );

        const client = await connectToMind(env.core, meeting.mindId);
        writeMind(client, [note(shape.sentence)]);
        await client.settled();
        const { pairing } = await env.core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [ALL_SHARED_ID],
        });
        await env.ask(meeting.mindId, pairing.id, shape.words);
        expect(laidOut).toContain(priceLine);
        expect(laidOut).not.toContain("And we can waive");
      } finally {
        await env.core.close();
      }
    }
    expect(reported).toEqual([
      { marked: 1, unconfirmed: [] },
      { marked: 1, unconfirmed: [] },
      { marked: 1, unconfirmed: [] },
      { marked: 1, unconfirmed: [1] },
    ]);
  });

  // protects=a follow-up request sent while another request is running refreshes the live Transcript file and INDEX.txt before delivery (#4392); fails_when=sentFilesHooks.beforeSend skips refreshing the live Transcript or serves stale lines to the steered request
  it("refreshes the live Transcript when a follow-up request is sent while another request runs", async () => {
    const lines = ["Opening agenda covers hiring.", "They quoted eighty-five dollars per seat."];
    let releaseFirstRun: (() => void) | null = null;
    let firstRunReady: (() => void) | null = null;
    const waitFirstRunReady = new Promise<void>((resolve) => {
      firstRunReady = resolve;
    });
    const steeredSnaps: { index: string; text: string }[] = [];
    const env = await setupMeetingHarness({
      conversationFiles: true,
      lines,
      async onRun(request, dir, captureDefault) {
        await captureDefault();
        request.own?.meanwhile?.((id: string, prompt: OwnAiPrompt) => {
          void (typeof prompt === "function" ? prompt() : prompt);
          void readLibrarySnapshot(dir).then((snap) => {
            const rel = snap.files[0] ?? "";
            steeredSnaps.push({ index: snap.index, text: snap.contents[rel] ?? "" });
            request.progress?.({ kind: "taken", id });
            releaseFirstRun?.();
          });
        });
        firstRunReady?.();
        await new Promise<void>((resolve) => {
          releaseFirstRun = resolve;
        });
        return { kind: "finished", reply: "Handled both." };
      },
    });
    try {
      const meeting = await env.core.createMeeting({ folderId: null });
      await env.core.renameMind(meeting.mindId, "Steered call");
      await env.core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      await until(env.core, meeting.id, (t) => t.cloud === "soniox");
      await env.core.setMeetingMicrophone({ meetingId: meeting.id, paused: true });

      env.pushSystem(2_500);
      await until(env.core, meeting.id, (t) => t.lines >= 1);

      const { pairing } = await env.core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });

      // Start Request 1 (sees only line 1).
      const start1 = await env.core.askInNote({
        mindId: meeting.mindId,
        pairingId: pairing.id,
        words: "What is on the agenda?",
      });
      expect(start1.kind).toBe("started");
      if (start1.kind !== "started") throw new Error("Expected started");
      await waitFirstRunReady;
      expect(env.captures[0]?.contents["Meetings/Transcript · Steered call.txt"]).toContain(
        "Opening agenda covers hiring.",
      );
      expect(env.captures[0]?.contents["Meetings/Transcript · Steered call.txt"]).not.toContain(
        "eighty-five dollars",
      );

      // While Request 1 is still running, line 2 arrives and the User sends a follow-up.
      env.pushSystem(2_500);
      await until(env.core, meeting.id, (t) => t.lines >= 2);
      const start2 = await env.core.askInNote({
        mindId: meeting.mindId,
        pairingId: pairing.id,
        conversationId: start1.conversationId,
        words: "What did they just say about the price?",
      });
      expect(start2.kind).toBe("sent");
      if (start2.kind !== "sent") throw new Error("Expected sent");
      await env.core.sendNowInNote(start1.conversationId, start2.turnId);
      await waitTurnEnded(env.core, start2, env.events);

      expect(steeredSnaps).toHaveLength(1);
      expect(steeredSnaps[0]?.text).toContain(
        "[0:02 Them] They quoted eighty-five dollars per seat.",
      );
      expect(steeredSnaps[0]?.index).toContain("still recording, up to 0:04");
    } finally {
      await env.core.close();
    }
  });

  // protects=a meeting in a Folder and a meeting in a walled Folder keep their Transcript in their own Folder (never Unfiled), keep the same path across Stop, and never leak a walled live Transcript outside the wall (#4392); fails_when=a Folder or walled meeting lands under Unfiled, path shifts after Stop, or an outside pairing sees a walled live Transcript
  it("keeps live and stopped Transcripts in their Folder and behind a work wall without leaking outside", async () => {
    const lines = [
      "Harbor dredging quote is twelve million.",
      "Harbor trailing partial.",
      "Board review price floor is fifty million.",
    ];
    const env = await setupMeetingHarness({ conversationFiles: true, lines });
    try {
      const sources = await createSourceFolder();
      const harbor = await env.core.createLibraryGroup({ name: "Harbor", description: "" });
      const desert = await env.core.createLibraryGroup({ name: "Desert", description: "" });
      const wall = await env.core.createLibraryGroup({
        name: "Client Wall",
        description: "",
        keepInside: true,
      });
      const wallSub = await env.core.createLibraryGroup({
        name: "Wall Sub",
        description: "",
        parentId: wall.id,
      });
      await addDoc(
        env.core,
        await writeSourceFile(sources, "Harbor-log.txt", "Harbor depth is twelve metres."),
        harbor.id,
      );
      await addDoc(
        env.core,
        await writeSourceFile(sources, "Desert-log.txt", "Desert relay runs on solar."),
        desert.id,
      );
      await addDoc(
        env.core,
        await writeSourceFile(sources, "WallBrief.txt", "Confidential client brief."),
        wall.id,
      );
      const outsideNote = await env.core.createMind({
        title: "Outside Note",
        folderId: desert.id,
      });

      const { pairing: allPairing } = await env.core.connectAgent({
        name: "Outside AI",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });
      const { pairing: wallPairing } = await env.core.connectAgent({
        name: "Wall AI",
        client: "claude-code",
        folderIds: [wall.id],
      });

      // Part A: Meeting in Folder "Harbor" (no words yet -> recording -> stopped).
      const harborMeeting = await env.core.createMeeting({ folderId: harbor.id });
      await env.core.renameMind(harborMeeting.mindId, "Dredging sync");
      await env.core.startMeeting({ meetingId: harborMeeting.id, systemAudio: true });
      await until(env.core, harborMeeting.id, (t) => t.cloud === "soniox");
      await env.core.setMeetingMicrophone({ meetingId: harborMeeting.id, paused: true });

      const h0 = await env.ask(harborMeeting.mindId, allPairing.id, "Status?");
      expect(h0.capture?.index).toContain("Scope: Folder “Harbor”");
      expect(h0.capture?.index).toContain(
        "- Transcript · Dredging sync | transcript | Folder: Harbor | still recording, no words yet",
      );
      expect(h0.capture?.files).toEqual(["Harbor/Harbor-log.txt"]);

      env.pushSystem(2_500);
      await until(env.core, harborMeeting.id, (t) => t.lines >= 1);
      const h1 = await env.ask(
        harborMeeting.mindId,
        allPairing.id,
        "What did they say about the quote?",
        h0.conversationId,
      );
      expect(h1.capture?.files).toContain("Harbor/Transcript · Dredging sync.txt");
      expect(h1.capture?.files).toContain("Harbor/Harbor-log.txt");
      expect(h1.capture?.files.join("\n")).not.toContain("Unfiled");
      expect(h1.capture?.files.join("\n")).not.toContain("Desert-log");
      expect(h1.capture?.contents["Harbor/Transcript · Dredging sync.txt"]).toContain(
        "[0:00 Them] Harbor dredging quote is twelve million.",
      );
      expect(h1.capture?.index).toContain(
        "- library/Harbor/Transcript · Dredging sync.txt | Transcript · Dredging sync | transcript | Folder: Harbor | still recording, up to 0:02 |",
      );

      await stopAndReadTranscript(env.core, env.dataDir, harborMeeting.id);
      const h2 = await env.ask(
        harborMeeting.mindId,
        allPairing.id,
        "Final quote?",
        h0.conversationId,
      );
      expect(h2.capture?.files).toContain("Harbor/Transcript · Dredging sync.txt");
      expect(h2.capture?.index).not.toContain("still recording");
      expect(h2.capture?.index).toContain("Folder: Harbor");

      // Part B: Meeting in walled sub-Folder "Client Wall / Wall Sub".
      const wallMeeting = await env.core.createMeeting({ folderId: wallSub.id });
      await env.core.renameMind(wallMeeting.mindId, "Board review");
      await env.core.startMeeting({ meetingId: wallMeeting.id, systemAudio: true });
      await until(env.core, wallMeeting.id, (t) => t.cloud === "soniox");
      await env.core.setMeetingMicrophone({ meetingId: wallMeeting.id, paused: true });

      const w0 = await env.ask(wallMeeting.mindId, wallPairing.id, "Anything yet?");
      expect(w0.capture?.index).toContain(
        "Scope: Folder “Client Wall” (kept inside this Folder; only its files are laid out here).",
      );
      expect(w0.capture?.index).toContain(
        "- Transcript · Board review | transcript | Folder: Client Wall / Wall Sub | still recording, no words yet",
      );
      expect(w0.capture?.files).toEqual(["Client Wall/WallBrief.txt"]);

      env.pushSystem(2_500);
      await until(env.core, wallMeeting.id, (t) => t.lines >= 1);
      const w1 = await env.ask(
        wallMeeting.mindId,
        wallPairing.id,
        "What did they say about the price floor?",
        w0.conversationId,
      );
      const wallTranscriptRel = "Client Wall/Wall Sub/Transcript · Board review.txt";
      expect(w1.capture?.files).toContain(wallTranscriptRel);
      expect(w1.capture?.files).toContain("Client Wall/WallBrief.txt");
      expect(w1.capture?.files.join("\n")).not.toContain("Harbor");
      expect(w1.capture?.files.join("\n")).not.toContain("Desert");
      expect(w1.capture?.contents[wallTranscriptRel]).toContain(
        "Board review price floor is fifty million.",
      );
      expect(w1.capture?.index).toContain(
        `- library/${wallTranscriptRel} | Transcript · Board review | transcript | Folder: Client Wall / Wall Sub | still recording, up to 0:02 |`,
      );

      // Outside pairing must see ZERO trace of the walled recording meeting.
      const outCheck = await env.ask(outsideNote.id, allPairing.id, "Check outside reach.");
      expect(outCheck.capture?.index).not.toContain("Board review");
      expect(outCheck.capture?.index).not.toContain("Client Wall");
      expect(outCheck.capture?.files.join("\n")).not.toContain("Board review");

      // After Stop, walled Transcript keeps the exact same path and drops "still recording".
      await stopAndReadTranscript(env.core, env.dataDir, wallMeeting.id);
      const w2 = await env.ask(wallMeeting.mindId, wallPairing.id, "Summary?", w0.conversationId);
      expect(w2.capture?.files).toContain(wallTranscriptRel);
      expect(w2.capture?.index).not.toContain("still recording");
      expect(w2.capture?.index).toContain("Folder: Client Wall / Wall Sub");
    } finally {
      await env.core.close();
    }
  });

  // protects=a meeting stopped between the AI's read of its live Transcript and its Check: with the same words, the Check confirms the quote at once; with words added after the read, or a speaker named after Stop, it lays the stopped Transcript out again and names its file, and the next report confirms (#4392); fails_when=the Check tells the AI to read with read_passages, which a Note's conversation doesn't offer, or refuses a quote whose words the stopped Transcript still holds as read
  it.each([
    { name: "with the same words", moreAfterRead: false, named: false },
    { name: "with words added after the read", moreAfterRead: true, named: false },
    { name: "then its speaker named", moreAfterRead: false, named: true },
  ])(
    "confirms a quote of a meeting stopped between the read and the Check, $name",
    async ({ moreAfterRead, named }) => {
      const lines = [
        "We start with the rollout schedule.",
        "Our updated price is 62 dollars per seat.",
        "And we can waive onboarding fees if signed this week.",
      ];
      const rel = "library/Meetings/Transcript · Pricing call.txt";
      const priceLine = "[0:02 Them] Our updated price is 62 dollars per seat.";
      let mindId = "";
      let meetingId = "";
      let env: Awaited<ReturnType<typeof setupMeetingHarness>> | null = null;
      const seen: {
        read: string;
        readAgain: string;
        reports: { marked: number; unconfirmed: number[]; next?: string; task?: string }[];
      } = { read: "", readAgain: "", reports: [] };
      env = await setupMeetingHarness({
        conversationFiles: true,
        lines,
        async onRun(request, dir) {
          seen.read = await readFile(join(dir, rel), "utf8");
          if (!env) throw new Error("No harness");
          if (moreAfterRead) {
            await env.core.setMeetingMicrophone({ meetingId, paused: true });
            env.pushSystem(2_500);
            await until(env.core, meetingId, (t) => t.lines >= 3);
          }
          await stopAndReadTranscript(env.core, env.dataDir, meetingId);
          if (named) {
            const { documentId } = await until(env.core, meetingId, (t) => t.documentId !== null);
            if (!documentId) throw new Error("No Transcript");
            await env.core.setTranscriptSpeakers({
              documentId,
              speakers: { labels: { Them: "Morwenna" }, lines: {} },
            });
          }
          const agent = await connectLegacyAgent(request.server);
          try {
            const drawn = (await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId },
            })) as {
              structuredContent?: { task: string; sentences: { n: number; text: string }[] };
            };
            const task = drawn.structuredContent;
            const target = task?.sentences[0];
            if (!task || !target) throw new Error(`No sentences: ${JSON.stringify(drawn)}`);
            const report = async (taskId: string, quote = priceLine) => {
              const raw = (await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId,
                  task: taskId,
                  results: [{ n: target.n, verdict: "supported", cites: [{ file: rel, quote }] }],
                },
              })) as {
                isError?: boolean;
                content?: { text?: string }[];
                structuredContent?: {
                  marked: number;
                  unconfirmed: number[];
                  next?: string;
                  task?: string;
                };
              };
              expect(raw.isError ?? false, raw.content?.[0]?.text).toBe(false);
              const result = raw.structuredContent ?? { marked: 0, unconfirmed: [] };
              seen.reports.push(result);
              return result;
            };
            const first = await report(task.task);
            if (first.marked === 0) {
              seen.readAgain = await readFile(join(dir, rel), "utf8");
              const line = seen.readAgain.split("\n").find((each) => each.includes("Our updated"));
              await report(first.task ?? task.task, line);
            }
          } finally {
            await agent.close();
          }
          return { kind: "finished", reply: "Done." };
        },
      });
      try {
        const meeting = await env.core.createMeeting({ folderId: null });
        mindId = meeting.mindId;
        meetingId = meeting.id;
        await env.core.renameMind(meeting.mindId, "Pricing call");
        await env.core.startMeeting({ meetingId: meeting.id, systemAudio: true });
        await until(env.core, meeting.id, (t) => t.cloud === "soniox");
        await env.core.setMeetingMicrophone({ meetingId: meeting.id, paused: true });
        env.pushSystem(4_500);
        await until(env.core, meeting.id, (t) => t.lines >= 2);
        const client = await connectToMind(env.core, meeting.mindId);
        writeMind(client, [note("The updated price is 62 dollars per seat.")]);
        await client.settled();
        const { pairing } = await env.core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [ALL_SHARED_ID],
        });
        await env.ask(meeting.mindId, pairing.id, "Check the Note.");
        expect(seen.read).toContain(priceLine);
        expect(seen.read).not.toContain("waive onboarding");
        if (moreAfterRead || named) {
          const [moved, again] = seen.reports;
          expect(moved?.marked).toBe(0);
          expect(moved?.next ?? "").toContain(rel);
          expect(moved?.next ?? "").not.toContain("cited: true");
          expect(seen.readAgain).toContain(
            named ? "[0:02 Morwenna] Our updated price" : "waive onboarding",
          );
          expect(again).toMatchObject({ marked: 1, unconfirmed: [] });
        } else {
          expect(seen.reports).toEqual([expect.objectContaining({ marked: 1, unconfirmed: [] })]);
        }
      } finally {
        await env.core.close();
      }
    },
  );
});

describe("a meeting's Note deleted while a request runs (#4392)", () => {
  // protects=when the meeting's Note is deleted between the AI's read of its Transcript and the Check of another Note, and the Transcript was the only Document in reach, the Check says the Transcript was deleted rather than that there are no Documents yet (#4392); fails_when=the refusal says there are no Documents to check this note against yet
  it("says the Transcript was deleted, not that there are no Documents yet", async () => {
    const lines = [
      "We start with the rollout schedule.",
      "Our updated price is 62 dollars per seat.",
    ];
    const rel = "library/Meetings/Transcript · Pricing call.txt";
    let checkedMindId = "";
    let meetingMindId = "";
    let env: Awaited<ReturnType<typeof setupMeetingHarness>> | null = null;
    const seen = { read: "", refusal: "" };
    env = await setupMeetingHarness({
      conversationFiles: true,
      lines,
      async onRun(request, dir) {
        seen.read = await readFile(join(dir, rel), "utf8");
        if (!env) throw new Error("No harness");
        const agent = await connectLegacyAgent(request.server);
        try {
          const drawn = (await agent.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: checkedMindId },
          })) as {
            structuredContent?: { task: string; sentences: { n: number; text: string }[] };
          };
          const task = drawn.structuredContent;
          const target = task?.sentences[0];
          if (!task || !target) throw new Error(`No sentences: ${JSON.stringify(drawn)}`);
          await env.core.deleteMind(meetingMindId);
          const raw = (await agent.callTool({
            name: "report_check",
            arguments: {
              mindId: checkedMindId,
              task: task.task,
              results: [
                {
                  n: target.n,
                  verdict: "supported",
                  cites: [
                    { file: rel, quote: "[0:02 Them] Our updated price is 62 dollars per seat." },
                  ],
                },
              ],
            },
          })) as { isError?: boolean; content?: { text?: string }[] };
          if (raw.isError) seen.refusal = raw.content?.[0]?.text ?? "";
        } finally {
          await agent.close();
        }
        return { kind: "finished", reply: "Done." };
      },
    });
    try {
      const meeting = await env.core.createMeeting({ folderId: null });
      meetingMindId = meeting.mindId;
      await env.core.renameMind(meeting.mindId, "Pricing call");
      await env.core.startMeeting({ meetingId: meeting.id, systemAudio: true });
      await until(env.core, meeting.id, (t) => t.cloud === "soniox");
      await env.core.setMeetingMicrophone({ meetingId: meeting.id, paused: true });
      env.pushSystem(4_500);
      await until(env.core, meeting.id, (t) => t.lines >= 2);
      await stopAndReadTranscript(env.core, env.dataDir, meeting.id);
      const checked = await env.core.createMind({ title: "Price" });
      checkedMindId = checked.id;
      const client = await connectToMind(env.core, checked.id);
      writeMind(client, [note("The updated price is 62 dollars per seat.")]);
      await client.settled();
      const { pairing } = await env.core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [ALL_SHARED_ID],
      });
      await env.ask(checked.id, pairing.id, "Check the Note.");
      expect(seen.read).toContain("Our updated price is 62 dollars per seat.");
      expect(seen.refusal).toContain("Deleted while you worked: “Transcript · Pricing call”.");
      expect(seen.refusal).not.toContain("no Documents to check this note against yet");
    } finally {
      await env.core.close();
    }
  });
});
